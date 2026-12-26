pub mod bangla_engine;
pub mod doc_processor;
pub mod hotkey_service;
pub mod license_manager;
pub mod mapping_tables;

use bangla_engine::{ConversionMode, ConversionOptions, ConversionResult};
use doc_processor::{BatchConfig, BatchFileResult};
use hotkey_service::{FontSizePreset, HotkeyConfig};
use license_manager::LicenseActivationResult;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct AppHotkeyState(Mutex<HotkeyConfig>);

#[tauri::command]
fn convert_text(
    text: String,
    mode: ConversionMode,
    options: ConversionOptions,
) -> ConversionResult {
    bangla_engine::convert_text(&text, mode, &options)
}

#[tauri::command]
fn repair_mojibake(text: String) -> ConversionResult {
    bangla_engine::repair_mojibake(&text)
}

#[tauri::command]
fn process_batch_files(paths: Vec<String>, config: BatchConfig) -> Vec<BatchFileResult> {
    doc_processor::process_batch(&paths, &config)
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    doc_processor::open_folder(&path)
}

#[tauri::command]
fn update_hotkeys(
    app: tauri::AppHandle,
    state: State<'_, AppHotkeyState>,
    config: HotkeyConfig,
) -> Result<(), String> {
    hotkey_service::update_hotkeys(&config)?;
    {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        *guard = config.clone();
    }
    register_global_hotkeys(&app, &config);
    Ok(())
}

#[tauri::command]
fn save_presets(presets: Vec<FontSizePreset>) -> Result<(), String> {
    hotkey_service::save_presets(&presets)
}

#[tauri::command]
fn get_machine_id() -> String {
    license_manager::get_machine_id()
}

#[tauri::command]
fn activate_license(key: String) -> LicenseActivationResult {
    license_manager::activate_license(&key)
}

#[tauri::command]
fn set_autostart(enabled: bool) -> Result<(), String> {
    license_manager::set_autostart(enabled)
}

fn register_global_hotkeys(app: &tauri::AppHandle, config: &HotkeyConfig) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if !config.enabled {
        return;
    }

    for shortcut in [
        config.bijoy_to_unicode.as_str(),
        config.unicode_to_bijoy.as_str(),
        config.repair_mojibake.as_str(),
    ] {
        let trimmed = shortcut.trim();
        if !trimmed.is_empty() {
            let _ = gs.register(trimmed);
        }
    }
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_hotkeys = hotkey_service::load_hotkeys();
    let start_minimized = std::env::args().any(|arg| arg == "--minimized");

    tauri::Builder::default()
        .manage(AppHotkeyState(Mutex::new(initial_hotkeys.clone())))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let cfg = app
                        .state::<AppHotkeyState>()
                        .0
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_default();
                    let combo = shortcut.to_string();
                    if let Some(action) = hotkey_service::resolve_action(&combo, &cfg) {
                        std::thread::spawn(move || {
                            let _ = hotkey_service::execute_in_place_conversion(action);
                        });
                    }
                })
                .build(),
        )
        .setup(move |app| {
            // System tray icon & menu
            let show_item =
                MenuItem::with_id(app, "show", "Show LipiFix Pro", true, None::<&str>)?;
            let toggle_item =
                MenuItem::with_id(app, "toggle_hotkeys", "Toggle Hotkeys", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &toggle_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "toggle_hotkeys" => {
                        let updated = {
                            let state = app.state::<AppHotkeyState>();
                            let res = state.0.lock().ok().map(|mut cfg| {
                                cfg.enabled = !cfg.enabled;
                                cfg.clone()
                            });
                            res
                        };
                        if let Some(cfg) = updated {
                            let _ = hotkey_service::update_hotkeys(&cfg);
                            register_global_hotkeys(app, &cfg);
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            // Register initial global hotkeys
            register_global_hotkeys(app.handle(), &initial_hotkeys);

            // Honor --minimized flag when started automatically by Windows
            if start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Minimize-to-tray when the user closes the main window
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            convert_text,
            repair_mojibake,
            process_batch_files,
            open_folder,
            update_hotkeys,
            save_presets,
            get_machine_id,
            activate_license,
            set_autostart,
        ])
        .run(tauri::generate_context!())
        .expect("error while running LipiFix Pro");
}
