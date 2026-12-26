# Building LipiFix Pro for Windows (`.exe` / `.msi` / NSIS Installer)

This guide explains how to compile, test, and package the standalone **LipiFix Pro** Windows 10/11 desktop executable and installers on a Windows machine.

---

## 1. Prerequisites on Windows 10 / 11

Install the following tools before building:

1. **Node.js 22 LTS** (with `npm`): <https://nodejs.org/>
2. **Rust Toolchain (MSVC target)**: Install via `rustup-init.exe` (<https://rustup.rs/>) and select the default `x86_64-pc-windows-msvc` host triple.
3. **Microsoft C++ Build Tools**: Visual Studio Build Tools with the **"Desktop development with C++"** workload selected (includes MSVC compiler & Windows 10/11 SDK).
4. **WebView2 Runtime**: Pre-installed on Windows 11 and modern Windows 10. Download the Evergreen Bootstrapper from Microsoft if targeting older Windows 10 builds.

Verify your environment in PowerShell:

```powershell
node -v
npm -v
rustc --version
cargo --version
```

---

## 2. Production Preparation Checklist

### A. Embed Production RSA-2048 Public Key

Before creating a commercial release build, replace the placeholder public key in `src-tauri/src/license_manager.rs`:

```rust
pub const EMBEDDED_RSA_PUBLIC_KEY_PEM: &str = "\
-----BEGIN PUBLIC KEY-----
<YOUR REAL RSA-2048 SPKI PUBLIC KEY>
-----END PUBLIC KEY-----";
```

*(During development, `LIPIFIX-DEV-2026` and `LIPIFIX-DEV-2026-PRO` activate offline without a production key.)*

### B. Optional: Replace Placeholder App Icons

The repo includes valid starter icons in `src-tauri/icons/` (`32x32.png`, `128x128.png`, `icon.ico`). You can regenerate full multi-resolution icons from your brand SVG/PNG using:

```powershell
npx tauri icon path\to\lipifix-logo.png
```

---

## 3. Install Dependencies & Run Tests

From the repository root in PowerShell:

```powershell
npm install
cargo test --manifest-path src-tauri\Cargo.toml
```

Confirm all unit tests pass:
- **`bangla_engine::tests`** — 61 tests covering conjuncts, vowel reordering, Reph/Phala, English isolation, cleaner, Mojibake recovery, and digits.
- **`doc_processor::tests`** — 4 tests verifying `.docx` layout/table/Arial preservation, `.xlsx` `=SUM()` formula preservation, `.pptx` processing, and non-destructive `Converted_Output/` output.
- **`hotkey_service::tests`** — shortcut resolution, disabled toggle, and transform accuracy.
- **`license_manager::tests`** — SHA-256 hardware fingerprint determinism, dev keys, and invalid key rejection.

---

## 4. Build the Frontend & Windows Installer

Verify the TypeScript/Vite build first:

```powershell
npm run build
```

Then build the standalone Windows executable and MSI / NSIS installers:

```powershell
npm run tauri build
```

---

## 5. Build Artifacts

After `npm run tauri build` completes cleanly, the installers and binary are located at:

- **Standalone Executable**:
  `src-tauri\target\release\lipifix-pro.exe`
- **NSIS Setup Installer (`.exe`)**:
  `src-tauri\target\release\bundle\nsis\LipiFix Pro_1.0.0_x64-setup.exe`
- **Windows Installer (`.msi`)**:
  `src-tauri\target\release\bundle\msi\LipiFix Pro_1.0.0_x64_en-US.msi`

---

## 6. Runtime Verification on Windows

1. Launch `LipiFix Pro` and confirm the status bar shows **100% Offline • Local Processing**.
2. Test global hotkeys in **MS Word** or **Notepad**:
   - `Ctrl+Alt+U` — Bijoy ANSI → Bangla Unicode (restores clipboard after 150ms)
   - `Ctrl+Alt+B` — Bangla Unicode → Bijoy ANSI
   - `Ctrl+Alt+F` — Broken Mojibake repair
3. Click the window close button (`×`) and verify the app minimizes to the system tray instead of exiting; use the tray menu → **Quit** to exit.
4. Enable **Start with Windows (Minimized to Tray)** in Tab 4 and verify the `LipiFix Pro` entry under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
