export type ConversionMode =
  | 'bijoy-to-unicode'
  | 'unicode-to-bijoy'
  | 'auto-detect'
  | 'repair-mojibake';

export interface ConversionOptions {
  keepEnglishIntact: boolean;
  autoCleaner: boolean;
  convertDigits: boolean;
}

export interface ConversionStats {
  charsProcessed: number;
  englishTokensPreserved: number;
  cleanupsApplied: number;
}

export interface ConversionResult {
  output: string;
  detectedMode: 'bijoy' | 'unicode' | 'mojibake' | 'mixed' | 'ascii';
  stats: ConversionStats;
}

export type TargetFont = 'Nikosh' | 'Kalpurush' | 'SolaimanLipi' | 'SutonnyMJ';

export type FileExtension = 'docx' | 'xlsx' | 'pptx';

export type FileProcessStatus = 'queued' | 'processing' | 'done' | 'error';

export interface BatchReport {
  runsConverted: number;
  englishRunsPreserved: number;
  formulasPreserved: number;
  tablesPreserved: number;
  fontScaleRatio: number;
}

export interface BatchFileResult {
  path: string;
  status: FileProcessStatus;
  message: string;
  outputPath: string | null;
  outputDir: string | null;
  report: BatchReport | null;
}

export interface BatchFileItem {
  id: string;
  file: File;
  name: string;
  type: FileExtension;
  sizeBytes: number;
  status: FileProcessStatus;
  errorMessage?: string;
  convertedBlob?: Blob;
  convertedName?: string;
  report?: BatchReport;
}

export interface BatchConfig {
  direction: 'bijoy-to-unicode' | 'unicode-to-bijoy';
  targetFont: TargetFont;
  sourceSizePt: number;
  targetSizePt: number;
  preserveTablesFormulas: boolean;
  saveToBackupFolder: boolean;
  keepEnglishIntact: boolean;
  autoCleaner: boolean;
  convertDigits: boolean;
}

export interface HotkeyConfig {
  enabled: boolean;
  bijoyToUnicode: string;
  unicodeToBijoy: string;
  repairMojibake: string;
  autoCopyOutput: boolean;
}

export interface FontSizePreset {
  id: string;
  name: string;
  description: string;
  direction: 'bijoy-to-unicode' | 'unicode-to-bijoy';
  targetFont: TargetFont;
  sourceSizePt: number;
  targetSizePt: number;
  isBuiltIn?: boolean;
}

export interface LicenseActivationResult {
  ok: boolean;
  message: string;
  edition: string;
}

export interface LicenseState {
  isActivated: boolean;
  machineId: string;
  licenseKey: string;
  edition: 'Pro Desktop (Web Edition)' | 'Evaluation Mode';
  activatedAt?: string;
}

export interface AppSettings {
  startMinimizedToTray: boolean;
  rememberLastTab: boolean;
  defaultKeepEnglishIntact: boolean;
  defaultAutoCleaner: boolean;
}

export type ActiveTab = 'quick-text' | 'batch-files' | 'shortcuts' | 'settings';

/** Shared IPC command contract matching #[tauri::command] handlers in src-tauri/src/lib.rs */
export interface TauriIpcCommands {
  convert_text: (args: {
    text: string;
    mode: ConversionMode;
    options: ConversionOptions;
  }) => Promise<ConversionResult>;
  repair_mojibake: (args: { text: string }) => Promise<ConversionResult>;
  process_batch_files: (args: {
    paths: string[];
    config: BatchConfig;
  }) => Promise<BatchFileResult[]>;
  open_folder: (args: { path: string }) => Promise<void>;
  update_hotkeys: (args: { config: HotkeyConfig }) => Promise<void>;
  save_presets: (args: { presets: FontSizePreset[] }) => Promise<void>;
  get_machine_id: () => Promise<string>;
  activate_license: (args: { key: string }) => Promise<LicenseActivationResult>;
  set_autostart: (args: { enabled: boolean }) => Promise<void>;
}
