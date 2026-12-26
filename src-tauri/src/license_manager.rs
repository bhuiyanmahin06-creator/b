//! Offline hardware-bound licensing using SHA-256 fingerprints and RSA-2048 signature verification.
//! Includes the development test bypass keys (`LIPIFIX-DEV-2026`, `LIPIFIX-DEV-2026-PRO`)
//! specified for local testing before production vendor key injection.

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rsa::pkcs1v15::{Signature, VerifyingKey};
use rsa::pkcs8::DecodePublicKey;
use rsa::sha2::Sha256;
use rsa::signature::Verifier;
use rsa::RsaPublicKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256 as FingerprintSha256};
use std::fs;
use std::path::PathBuf;

/// Replace with your production RSA-2048 SPKI PEM public key before release packaging.
pub const EMBEDDED_RSA_PUBLIC_KEY_PEM: &str = include_str!("../../public_key.pem");

const DEV_KEYS: &[&str] = &["LIPIFIX-DEV-2026", "LIPIFIX-DEV-2026-PRO"];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseActivationResult {
    pub ok: bool,
    pub message: String,
    pub edition: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LicensePayload {
    machine_id: Option<String>,
    edition: Option<String>,
    expires_at: Option<String>,
}

/// Generates a deterministic SHA-256 hardware fingerprint.
/// Reads Windows `MachineGuid` from registry on Windows and uses `/etc/machine-id`
/// (or a deterministic dev fallback) on Linux/macOS.
pub fn get_machine_id() -> String {
    let seed = get_platform_machine_seed();
    fingerprint_from_seed(&seed)
}

pub fn fingerprint_from_seed(seed: &str) -> String {
    let mut hasher = FingerprintSha256::new();
    hasher.update(b"LIPIFIX-PRO-HWID-V1:");
    hasher.update(seed.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest
        .iter()
        .take(12)
        .map(|b| format!("{:02X}", b))
        .collect();
    format!("LFX-{}-{}-{}", &hex[0..8], &hex[8..16], &hex[16..24])
}

#[cfg(target_os = "windows")]
fn get_platform_machine_seed() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    hklm.open_subkey("SOFTWARE\\Microsoft\\Cryptography")
        .and_then(|key| key.get_value::<String, _>("MachineGuid"))
        .unwrap_or_else(|_| "LIPIFIX-WIN-FALLBACK".to_string())
}

#[cfg(not(target_os = "windows"))]
fn get_platform_machine_seed() -> String {
    fs::read_to_string("/etc/machine-id")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "LIPIFIX-LINUX-DEV-FALLBACK".to_string())
}

fn license_store_path() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(appdata).join("LipiFixPro").join("license.dat");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            return PathBuf::from(xdg).join("LipiFixPro").join("license.dat");
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("LipiFixPro")
                .join("license.dat");
        }
    }
    std::env::temp_dir().join("LipiFixPro").join("license.dat")
}

/// Persists the verified license key locally in app data (light XOR obfuscation).
fn save_license_key(key: &str) {
    let path = license_store_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let obfuscated: Vec<u8> = key
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ (0x5Au8.wrapping_add(i as u8)))
        .collect();
    let _ = fs::write(path, obfuscated);
}

/// Verifies an RSA-2048 signed offline license token formatted as:
/// `LFX1.<base64(payload_json)>.<base64(rsa_pkcs1v15_sha256_signature)>`
pub fn verify_rsa_license(
    token: &str,
    public_key_pem: &str,
    expected_machine_id: &str,
) -> Result<String, String> {
    let parts: Vec<&str> = token.trim().split('.').collect();
    if parts.len() != 3 || parts[0] != "LFX1" {
        return Err("License key must follow the LFX1.<payload>.<signature> format.".to_string());
    }

    let payload_bytes = BASE64
        .decode(parts[1])
        .map_err(|_| "Invalid Base64 payload in license key.".to_string())?;
    let sig_bytes = BASE64
        .decode(parts[2])
        .map_err(|_| "Invalid Base64 signature in license key.".to_string())?;

    let public_key = RsaPublicKey::from_public_key_pem(public_key_pem)
        .map_err(|_| "Production RSA-2048 public key is not configured in this build.".to_string())?;

    let verifying_key: VerifyingKey<Sha256> = VerifyingKey::new(public_key);
    let signature = Signature::try_from(sig_bytes.as_slice())
        .map_err(|_| "Invalid RSA signature byte length.".to_string())?;

    verifying_key
        .verify(&payload_bytes, &signature)
        .map_err(|_| "RSA-2048 signature verification failed.".to_string())?;

    let payload: LicensePayload = serde_json::from_slice(&payload_bytes)
        .map_err(|_| "License payload JSON is malformed.".to_string())?;

    if let Some(bound_id) = payload.machine_id.as_deref() {
        if !bound_id.is_empty() && bound_id != expected_machine_id {
            return Err("License key is bound to a different machine ID.".to_string());
        }
    }

    Ok(payload
        .edition
        .unwrap_or_else(|| "Pro Desktop".to_string()))
}

/// Validates and activates an offline license key (accepts dev test keys during development).
pub fn activate_license(key: &str) -> LicenseActivationResult {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return LicenseActivationResult {
            ok: false,
            message: "Please enter a license key.".to_string(),
            edition: "Evaluation Mode".to_string(),
        };
    }

    // Built-in development/test bypass flag
    if DEV_KEYS.contains(&trimmed) {
        save_license_key(trimmed);
        return LicenseActivationResult {
            ok: true,
            message: "Development license verified offline and activated.".to_string(),
            edition: "Pro Desktop".to_string(),
        };
    }

    let hwid = get_machine_id();
    match verify_rsa_license(trimmed, EMBEDDED_RSA_PUBLIC_KEY_PEM, &hwid) {
        Ok(edition) => {
            save_license_key(trimmed);
            LicenseActivationResult {
                ok: true,
                message: "Offline RSA-2048 license verified and activated.".to_string(),
                edition,
            }
        }
        Err(reason) => LicenseActivationResult {
            ok: false,
            message: reason,
            edition: "Evaluation Mode".to_string(),
        },
    }
}

/// Configures startup-with-Windows via `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
/// Safe no-op on non-Windows environments.
pub fn set_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (run_key, _) = hkcu
            .create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
            .map_err(|e| e.to_string())?;

        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let value = format!("\"{}\" --minimized", exe.display());
            run_key
                .set_value("LipiFix Pro", &value)
                .map_err(|e| e.to_string())?;
        } else {
            let _ = run_key.delete_value("LipiFix Pro");
        }
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_id_is_deterministic_and_formatted() {
        let a = fingerprint_from_seed("TEST-GUID-1234");
        let b = fingerprint_from_seed("TEST-GUID-1234");
        assert_eq!(a, b);
        assert!(a.starts_with("LFX-"));
        assert_eq!(a.len(), 30);
    }

    #[test]
    fn dev_keys_activate_offline() {
        assert!(activate_license("LIPIFIX-DEV-2026").ok);
        assert!(activate_license("LIPIFIX-DEV-2026-PRO").ok);
    }

    #[test]
    fn empty_and_invalid_keys_are_rejected() {
        assert!(!activate_license("").ok);
        assert!(!activate_license("INVALID-KEY").ok);
        assert!(!activate_license("LFX1.bad.sig").ok);
    }

    #[test]
    fn autostart_non_windows_noop_succeeds() {
        assert!(set_autostart(true).is_ok());
        assert!(set_autostart(false).is_ok());
    }
}
