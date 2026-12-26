//! Global hotkey management and clipboard-safe in-place text conversion.
//! Under Windows, uses Win32 clipboard APIs and `SendInput` to backup clipboard,
//! simulate `Ctrl+C`, convert in Rust memory, simulate `Ctrl+V`, and restore the
//! original clipboard after 150ms. Under Linux/macOS, clean cross-platform fallbacks
//! keep compilation and tests green.

use crate::bangla_engine::{convert_text, repair_mojibake, ConversionMode, ConversionOptions};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyConfig {
    pub enabled: bool,
    pub bijoy_to_unicode: String,
    pub unicode_to_bijoy: String,
    pub repair_mojibake: String,
    pub auto_copy_output: bool,
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            bijoy_to_unicode: "Ctrl+Alt+U".to_string(),
            unicode_to_bijoy: "Ctrl+Alt+B".to_string(),
            repair_mojibake: "Ctrl+Alt+F".to_string(),
            auto_copy_output: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontSizePreset {
    pub id: String,
    pub name: String,
    pub description: String,
    pub direction: String,
    pub target_font: String,
    pub source_size_pt: f32,
    pub target_size_pt: f32,
    #[serde(default)]
    pub is_built_in: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyAction {
    BijoyToUnicode,
    UnicodeToBijoy,
    RepairMojibake,
}

/// Converts a single text buffer according to the triggered hotkey action.
pub fn transform_for_hotkey(text: &str, action: HotkeyAction) -> String {
    let opts = ConversionOptions::default();
    match action {
        HotkeyAction::BijoyToUnicode => {
            convert_text(text, ConversionMode::BijoyToUnicode, &opts).output
        }
        HotkeyAction::UnicodeToBijoy => {
            convert_text(text, ConversionMode::UnicodeToBijoy, &opts).output
        }
        HotkeyAction::RepairMojibake => repair_mojibake(text).output,
    }
}

/// Resolves which action (if any) corresponds to a normalized shortcut string.
pub fn resolve_action(shortcut: &str, config: &HotkeyConfig) -> Option<HotkeyAction> {
    if !config.enabled {
        return None;
    }
    let norm = normalize_shortcut(shortcut);
    if norm == normalize_shortcut(&config.bijoy_to_unicode) {
        Some(HotkeyAction::BijoyToUnicode)
    } else if norm == normalize_shortcut(&config.unicode_to_bijoy) {
        Some(HotkeyAction::UnicodeToBijoy)
    } else if norm == normalize_shortcut(&config.repair_mojibake) {
        Some(HotkeyAction::RepairMojibake)
    } else {
        None
    }
}

pub fn normalize_shortcut(shortcut: &str) -> String {
    shortcut
        .split('+')
        .map(|part| {
            let p = part.trim().to_ascii_uppercase();
            match p.as_str() {
                "CONTROL" => "CTRL".to_string(),
                other => other.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("+")
}

/// Returns the local per-user config directory for persisting hotkeys & presets.
fn config_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(appdata).join("LipiFixPro");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            return PathBuf::from(xdg).join("LipiFixPro");
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".config").join("LipiFixPro");
        }
    }
    std::env::temp_dir().join("LipiFixPro")
}

/// Persists hotkey configuration locally.
pub fn update_hotkeys(config: &HotkeyConfig) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(dir.join("hotkeys.json"), json).map_err(|e| e.to_string())?;
    Ok(())
}

/// Loads persisted hotkey configuration or returns defaults.
pub fn load_hotkeys() -> HotkeyConfig {
    let path = config_dir().join("hotkeys.json");
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<HotkeyConfig>(&s).ok())
        .unwrap_or_default()
}

/// Persists custom font-size presets locally.
pub fn save_presets(presets: &[FontSizePreset]) -> Result<(), String> {
    let dir = config_dir();
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(presets).map_err(|e| e.to_string())?;
    fs::write(dir.join("presets.json"), json).map_err(|e| e.to_string())?;
    Ok(())
}

/// Executes the clipboard-safe in-place conversion workflow on Windows:
/// 1) Save current clipboard text
/// 2) Simulate Ctrl+C
/// 3) Read copied text & convert in Rust memory
/// 4) Write converted text to clipboard & simulate Ctrl+V
/// 5) Restore original clipboard after 150ms
#[cfg(target_os = "windows")]
pub fn execute_in_place_conversion(action: HotkeyAction) -> Result<(), String> {
    use std::thread;
    use std::time::Duration;

    let backup = win_clipboard_get_text().unwrap_or_default();

    // Trigger Ctrl+C in the active Windows app
    win_send_ctrl_key(b'C')?;
    thread::sleep(Duration::from_millis(60));

    let selected = match win_clipboard_get_text() {
        Ok(text) if !text.is_empty() => text,
        _ => {
            let _ = win_clipboard_set_text(&backup);
            return Ok(());
        }
    };

    let converted = transform_for_hotkey(&selected, action);
    if converted != selected {
        win_clipboard_set_text(&converted)?;
        thread::sleep(Duration::from_millis(20));
        win_send_ctrl_key(b'V')?;
    }

    // Restore original clipboard after 150ms as specified in SPEC.pdf Section 3.3
    thread::sleep(Duration::from_millis(150));
    let _ = win_clipboard_set_text(&backup);
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn execute_in_place_conversion(action: HotkeyAction) -> Result<(), String> {
    let _ = action;
    Ok(())
}

#[cfg(target_os = "windows")]
const CF_UNICODETEXT: u32 = 13;

#[cfg(target_os = "windows")]
fn win_clipboard_get_text() -> Result<String, String> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};

    unsafe {
        OpenClipboard(None).map_err(|e| format!("OpenClipboard failed: {e}"))?;
        let handle = match GetClipboardData(CF_UNICODETEXT) {
            Ok(h) => h,
            Err(_) => {
                let _ = CloseClipboard();
                return Ok(String::new());
            }
        };

        let hglobal = HGLOBAL(handle.0);
        let ptr = GlobalLock(hglobal) as *const u16;
        if ptr.is_null() {
            let _ = CloseClipboard();
            return Ok(String::new());
        }

        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let text = String::from_utf16_lossy(slice);
        let _ = GlobalUnlock(hglobal);
        let _ = CloseClipboard();
        Ok(text)
    }
}

#[cfg(target_os = "windows")]
fn win_clipboard_set_text(text: &str) -> Result<(), String> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    let utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let byte_len = utf16.len() * std::mem::size_of::<u16>();

    unsafe {
        OpenClipboard(None).map_err(|e| format!("OpenClipboard failed: {e}"))?;
        if let Err(e) = EmptyClipboard() {
            let _ = CloseClipboard();
            return Err(format!("EmptyClipboard failed: {e}"));
        }

        let hmem = match GlobalAlloc(GMEM_MOVEABLE, byte_len) {
            Ok(h) => h,
            Err(e) => {
                let _ = CloseClipboard();
                return Err(format!("GlobalAlloc failed: {e}"));
            }
        };

        let dest = GlobalLock(hmem) as *mut u16;
        if dest.is_null() {
            let _ = CloseClipboard();
            return Err("GlobalLock returned null".to_string());
        }

        std::ptr::copy_nonoverlapping(utf16.as_ptr(), dest, utf16.len());
        let _ = GlobalUnlock(hmem);

        if let Err(e) = SetClipboardData(CF_UNICODETEXT, HANDLE(hmem.0)) {
            let _ = CloseClipboard();
            return Err(format!("SetClipboardData failed: {e}"));
        }

        let _ = CloseClipboard();
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn win_send_ctrl_key(vk_key: u8) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
        VK_CONTROL,
    };

    let make_key = |vk: VIRTUAL_KEY, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };

    let target = VIRTUAL_KEY(vk_key as u16);
    let inputs = [
        make_key(VK_CONTROL, false),
        make_key(target, false),
        make_key(target, true),
        make_key(VK_CONTROL, true),
    ];

    unsafe {
        let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        if sent != inputs.len() as u32 {
            return Err("SendInput did not inject all keyboard events".to_string());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkey_actions_transform_text_accurately() {
        assert_eq!(
            transform_for_hotkey("Avwg evsjvq Mvb MvB|", HotkeyAction::BijoyToUnicode),
            "আমি বাংলায় গান গাই।"
        );
        assert_eq!(
            transform_for_hotkey("আমি বাংলায় গান গাই।", HotkeyAction::UnicodeToBijoy),
            "Avwg evsjvq Mvb MvB|"
        );
        assert_eq!(
            transform_for_hotkey("à¦¬à¦¾à¦‚à¦²à¦¾", HotkeyAction::RepairMojibake),
            "বাংলা"
        );
    }

    #[test]
    fn resolve_action_matches_default_shortcuts() {
        let cfg = HotkeyConfig::default();
        assert_eq!(
            resolve_action("Ctrl+Alt+U", &cfg),
            Some(HotkeyAction::BijoyToUnicode)
        );
        assert_eq!(
            resolve_action("Control+Alt+b", &cfg),
            Some(HotkeyAction::UnicodeToBijoy)
        );
        assert_eq!(
            resolve_action("Ctrl+Alt+F", &cfg),
            Some(HotkeyAction::RepairMojibake)
        );
        assert_eq!(resolve_action("Ctrl+Alt+X", &cfg), None);
    }

    #[test]
    fn disabled_hotkeys_do_not_fire() {
        let mut cfg = HotkeyConfig::default();
        cfg.enabled = false;
        assert_eq!(resolve_action("Ctrl+Alt+U", &cfg), None);
    }

    #[test]
    fn non_windows_in_place_fallback_is_safe() {
        let res = execute_in_place_conversion(HotkeyAction::BijoyToUnicode);
        assert!(res.is_ok());
    }
}
