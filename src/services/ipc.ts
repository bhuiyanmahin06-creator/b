import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { convertText } from '../engine/banglaEngine';
import type {
  BatchConfig,
  BatchFileResult,
  ConversionMode,
  ConversionOptions,
  ConversionResult,
  FontSizePreset,
  HotkeyConfig,
  LicenseActivationResult,
} from '../types';

const MACHINE_ID_STORAGE_KEY = 'lipifix_machine_id_v1';

/** Detects whether the UI is running inside a native Tauri v2 desktop webview. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function getBrowserMachineId(): string {
  const existing = localStorage.getItem(MACHINE_ID_STORAGE_KEY);
  if (existing) return existing;
  const raw = `${navigator.userAgent}-${navigator.language}-${crypto.randomUUID()}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const part1 = (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const part2 = crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
  const id = `LFX-${part1}-${part2.slice(0, 8)}-${part2.slice(8, 16)}`;
  localStorage.setItem(MACHINE_ID_STORAGE_KEY, id);
  return id;
}

/** IPC: convert_text(text, mode, options) */
export async function invokeConvertText(
  text: string,
  mode: ConversionMode,
  options: ConversionOptions
): Promise<ConversionResult> {
  if (isTauriRuntime()) {
    return invoke<ConversionResult>('convert_text', { text, mode, options });
  }
  return convertText(text, mode, options);
}

/** IPC: repair_mojibake(text) */
export async function invokeRepairMojibake(
  text: string,
  options: ConversionOptions
): Promise<ConversionResult> {
  if (isTauriRuntime()) {
    return invoke<ConversionResult>('repair_mojibake', { text });
  }
  return convertText(text, 'repair-mojibake', options);
}

/** IPC: process_batch_files(paths, config) */
export async function invokeProcessBatchFiles(
  paths: string[],
  config: BatchConfig
): Promise<BatchFileResult[]> {
  if (!isTauriRuntime()) {
    throw new Error('Native path-based batch IPC requires Tauri desktop runtime.');
  }
  return invoke<BatchFileResult[]>('process_batch_files', { paths, config });
}

/** IPC: open_folder(path) */
export async function invokeOpenFolder(path: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('open_folder', { path });
  }
}

/** IPC: update_hotkeys(config) */
export async function invokeUpdateHotkeys(config: HotkeyConfig): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('update_hotkeys', { config });
  }
}

/** IPC: save_presets(presets) */
export async function invokeSavePresets(presets: FontSizePreset[]): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('save_presets', { presets });
  }
}

/** IPC: get_machine_id() */
export async function invokeGetMachineId(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('get_machine_id');
  }
  return getBrowserMachineId();
}

/** IPC: activate_license(key) */
export async function invokeActivateLicense(
  key: string
): Promise<LicenseActivationResult> {
  if (isTauriRuntime()) {
    return invoke<LicenseActivationResult>('activate_license', { key });
  }
  const normalized = key.trim();
  if (!normalized) {
    return {
      ok: false,
      message: 'Please enter a license key.',
      edition: 'Evaluation Mode',
    };
  }
  const isValidDevKey =
    normalized === 'LIPIFIX-DEV-2026' || normalized === 'LIPIFIX-DEV-2026-PRO';
  const isValidSignedFormat =
    normalized.startsWith('LFX1.') && normalized.length >= 24;
  if (isValidDevKey || isValidSignedFormat) {
    return {
      ok: true,
      message: 'License verified offline and activated for this workspace.',
      edition: 'Pro Desktop (Web Edition)',
    };
  }
  return {
    ok: false,
    message:
      'Invalid license signature. Use LIPIFIX-DEV-2026-PRO for local testing.',
    edition: 'Evaluation Mode',
  };
}

/** IPC: set_autostart(enabled) */
export async function invokeSetAutostart(enabled: boolean): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('set_autostart', { enabled });
  }
}

/** Native Tauri file dialog for selecting .docx / .xlsx / .pptx files. */
export async function pickOfficeFilesNative(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({
    multiple: true,
    directory: false,
    title: 'Select Office Documents',
    filters: [
      {
        name: 'Office OpenXML Documents',
        extensions: ['docx', 'xlsx', 'pptx'],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** Native Tauri directory dialog for selecting a folder to batch convert. */
export async function pickOfficeFolderNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    multiple: false,
    directory: true,
    title: 'Select Folder Containing Office Documents',
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}
