import React, { useCallback, useEffect, useState } from 'react';
import {
  FileStack,
  Keyboard,
  Languages,
  Settings,
  Type,
} from 'lucide-react';
import { TabQuickText } from './components/TabQuickText';
import { TabBatchFiles } from './components/TabBatchFiles';
import { TabShortcuts } from './components/TabShortcuts';
import { TabSettings } from './components/TabSettings';
import { StatusBar } from './components/StatusBar';
import {
  invokeActivateLicense,
  invokeConvertText,
  invokeGetMachineId,
  invokeRepairMojibake,
  invokeSavePresets,
  invokeSetAutostart,
  invokeUpdateHotkeys,
} from './services/ipc';
import type {
  ActiveTab,
  AppSettings,
  BatchConfig,
  ConversionMode,
  ConversionOptions,
  FontSizePreset,
  HotkeyConfig,
  LicenseState,
} from './types';

const STORAGE_KEYS = {
  hotkeys: 'lipifix_hotkeys_v1',
  presets: 'lipifix_presets_v1',
  settings: 'lipifix_settings_v1',
  license: 'lipifix_license_v1',
  machineId: 'lipifix_machine_id_v1',
  lastTab: 'lipifix_last_tab_v1',
};

const DEFAULT_HOTKEYS: HotkeyConfig = {
  enabled: true,
  bijoyToUnicode: 'Ctrl+Alt+U',
  unicodeToBijoy: 'Ctrl+Alt+B',
  repairMojibake: 'Ctrl+Alt+F',
  autoCopyOutput: true,
};

const DEFAULT_PRESETS: FontSizePreset[] = [
  {
    id: 'govt-letter',
    name: 'Govt Letter',
    description: 'SutonnyMJ 14pt ➔ Nikosh 12pt (Official Secretariat)',
    direction: 'bijoy-to-unicode',
    targetFont: 'Nikosh',
    sourceSizePt: 14,
    targetSizePt: 12,
    isBuiltIn: true,
  },
  {
    id: 'court-doc',
    name: 'Court Document',
    description: 'SutonnyMJ 13pt ➔ Kalpurush 11pt (Legal Brief)',
    direction: 'bijoy-to-unicode',
    targetFont: 'Kalpurush',
    sourceSizePt: 13,
    targetSizePt: 11,
    isBuiltIn: true,
  },
  {
    id: 'press-notice',
    name: 'Press / Circular',
    description: 'SutonnyMJ 14pt ➔ SolaimanLipi 12pt',
    direction: 'bijoy-to-unicode',
    targetFont: 'SolaimanLipi',
    sourceSizePt: 14,
    targetSizePt: 12,
    isBuiltIn: true,
  },
];

const DEFAULT_SETTINGS: AppSettings = {
  startMinimizedToTray: false,
  rememberLastTab: true,
  defaultKeepEnglishIntact: true,
  defaultAutoCleaner: true,
};

function getOrCreateMachineId(): string {
  const existing = localStorage.getItem(STORAGE_KEYS.machineId);
  if (existing) return existing;
  // Deterministic hex fingerprint seeded locally
  const raw = `${navigator.userAgent}-${navigator.language}-${crypto.randomUUID()}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const part1 = (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const part2 = crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
  const id = `LFX-${part1}-${part2.slice(0, 8)}-${part2.slice(8, 16)}`;
  localStorage.setItem(STORAGE_KEYS.machineId, id);
  return id;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  if (!shortcut) return false;
  const parts = shortcut
    .split('+')
    .map((p) => p.trim().toUpperCase());
  const needsCtrl = parts.includes('CTRL');
  const needsAlt = parts.includes('ALT');
  const needsShift = parts.includes('SHIFT');
  const targetKey = parts.find(
    (p) => p !== 'CTRL' && p !== 'ALT' && p !== 'SHIFT'
  );
  if (!targetKey) return false;

  return (
    e.ctrlKey === needsCtrl &&
    e.altKey === needsAlt &&
    e.shiftKey === needsShift &&
    e.key.toUpperCase() === targetKey
  );
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(() =>
    loadJson(STORAGE_KEYS.settings, DEFAULT_SETTINGS)
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    if (settings.rememberLastTab) {
      const saved = localStorage.getItem(STORAGE_KEYS.lastTab) as ActiveTab | null;
      if (
        saved === 'quick-text' ||
        saved === 'batch-files' ||
        saved === 'shortcuts' ||
        saved === 'settings'
      ) {
        return saved;
      }
    }
    return 'quick-text';
  });

  const [inputText, setInputText] = useState('');
  const [outputText, setOutputText] = useState('');
  const [conversionOptions, setConversionOptions] = useState<ConversionOptions>(() => ({
    keepEnglishIntact: settings.defaultKeepEnglishIntact,
    autoCleaner: settings.defaultAutoCleaner,
    convertDigits: false,
  }));

  const [batchConfig, setBatchConfig] = useState<BatchConfig>({
    direction: 'bijoy-to-unicode',
    targetFont: 'Nikosh',
    sourceSizePt: 14,
    targetSizePt: 12,
    preserveTablesFormulas: true,
    saveToBackupFolder: true,
    keepEnglishIntact: true,
    autoCleaner: true,
    convertDigits: false,
  });

  const [hotkeys, setHotkeys] = useState<HotkeyConfig>(() =>
    loadJson(STORAGE_KEYS.hotkeys, DEFAULT_HOTKEYS)
  );
  const [presets, setPresets] = useState<FontSizePreset[]>(() =>
    loadJson(STORAGE_KEYS.presets, DEFAULT_PRESETS)
  );
  const [license, setLicense] = useState<LicenseState>(() => {
    const machineId = getOrCreateMachineId();
    return loadJson<LicenseState>(STORAGE_KEYS.license, {
      isActivated: true, // Dev/evaluation flag ready per spec
      machineId,
      licenseKey: 'LIPIFIX-DEV-2026-PRO',
      edition: 'Pro Desktop (Web Edition)',
      activatedAt: new Date().toISOString(),
    });
  });

  const [hotkeyNotice, setHotkeyNotice] = useState<string | null>(null);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.hotkeys, JSON.stringify(hotkeys));
    invokeUpdateHotkeys(hotkeys).catch(() => {});
  }, [hotkeys]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.presets, JSON.stringify(presets));
    invokeSavePresets(presets).catch(() => {});
  }, [presets]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
    invokeSetAutostart(settings.startMinimizedToTray).catch(() => {});
  }, [settings]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.license, JSON.stringify(license));
  }, [license]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.lastTab, activeTab);
  }, [activeTab]);

  useEffect(() => {
    let cancelled = false;
    invokeGetMachineId()
      .then((id) => {
        if (!cancelled && id && id !== license.machineId) {
          setLicense((prev) => ({ ...prev, machineId: id }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const executeHotkeyAction = useCallback(
    async (mode: ConversionMode, label: string) => {
      if (!inputText.trim()) {
        setHotkeyNotice(`${label}: Quick Text input is empty`);
        setTimeout(() => setHotkeyNotice(null), 2000);
        return;
      }
      const res =
        mode === 'repair-mojibake'
          ? await invokeRepairMojibake(inputText, conversionOptions)
          : await invokeConvertText(inputText, mode, conversionOptions);
      setOutputText(res.output);
      setActiveTab('quick-text');
      if (hotkeys.autoCopyOutput && res.output) {
        navigator.clipboard?.writeText(res.output).catch(() => {});
      }
      setHotkeyNotice(`Hotkey executed: ${label}`);
      setTimeout(() => setHotkeyNotice(null), 2200);
    },
    [inputText, conversionOptions, hotkeys.autoCopyOutput]
  );

  useEffect(() => {
    if (!hotkeys.enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (matchesShortcut(e, hotkeys.bijoyToUnicode)) {
        e.preventDefault();
        executeHotkeyAction('bijoy-to-unicode', 'Bijoy ➔ Unicode');
      } else if (matchesShortcut(e, hotkeys.unicodeToBijoy)) {
        e.preventDefault();
        executeHotkeyAction('unicode-to-bijoy', 'Unicode ➔ Bijoy');
      } else if (matchesShortcut(e, hotkeys.repairMojibake)) {
        e.preventDefault();
        executeHotkeyAction('repair-mojibake', 'Broken Text Repair');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hotkeys, executeHotkeyAction]);

  const handleActivateLicense = async (
    key: string
  ): Promise<{ ok: boolean; message: string }> => {
    const res = await invokeActivateLicense(key);
    if (res.ok) {
      setLicense((prev) => ({
        ...prev,
        isActivated: true,
        licenseKey: key.trim(),
        edition: 'Pro Desktop (Web Edition)',
        activatedAt: new Date().toISOString(),
      }));
    }
    return { ok: res.ok, message: res.message };
  };

  const handleDeactivateLicense = () => {
    setLicense({
      ...license,
      isActivated: false,
      licenseKey: '',
      edition: 'Evaluation Mode',
    });
  };

  const handleApplyPresetToBatch = (preset: FontSizePreset) => {
    setBatchConfig((prev) => ({
      ...prev,
      direction: preset.direction,
      targetFont: preset.targetFont,
      sourceSizePt: preset.sourceSizePt,
      targetSizePt: preset.targetSizePt,
    }));
  };

  const navTabs: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: 'quick-text',
      label: 'Quick Text & Repair',
      icon: <Type className="h-4 w-4" />,
    },
    {
      id: 'batch-files',
      label: 'File & Batch Converter',
      icon: <FileStack className="h-4 w-4" />,
    },
    {
      id: 'shortcuts',
      label: 'Shortcuts & Presets',
      icon: <Keyboard className="h-4 w-4" />,
    },
    {
      id: 'settings',
      label: 'License & Settings',
      icon: <Settings className="h-4 w-4" />,
    },
  ];

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-200/80 p-2 sm:p-4">
      <div className="flex min-h-[680px] w-full max-w-[1120px] flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-100 shadow-xl">
        {/* Top Application Bar + 4-Tab Navigation */}
        <header className="border-b border-slate-800 bg-slate-900 px-4 pt-3 text-white">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500 text-slate-950 shadow-xs">
                <Languages className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-bold tracking-tight text-white">
                  LipiFix Pro
                </h1>
                <p className="text-[11px] text-slate-400">
                  Offline Bangla-English Document & Encoding Utility
                </p>
              </div>
            </div>

            {hotkeyNotice && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-950/90 px-3 py-1 text-xs font-medium text-emerald-300">
                {hotkeyNotice}
              </div>
            )}
          </div>

          <nav className="-mb-px flex gap-1 overflow-x-auto">
            {navTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                    isActive
                      ? 'border-emerald-400 bg-slate-100 text-slate-900'
                      : 'border-transparent text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </header>

        {/* Active Tab Workspace */}
        <main className="flex-1 overflow-y-auto p-4">
          {activeTab === 'quick-text' && (
            <TabQuickText
              inputText={inputText}
              outputText={outputText}
              onInputChange={setInputText}
              onOutputChange={setOutputText}
              options={conversionOptions}
              onOptionsChange={setConversionOptions}
            />
          )}
          {activeTab === 'batch-files' && (
            <TabBatchFiles
              config={batchConfig}
              onConfigChange={setBatchConfig}
            />
          )}
          {activeTab === 'shortcuts' && (
            <TabShortcuts
              hotkeys={hotkeys}
              onHotkeysChange={setHotkeys}
              presets={presets}
              onPresetsChange={setPresets}
              onApplyPresetToBatch={handleApplyPresetToBatch}
            />
          )}
          {activeTab === 'settings' && (
            <TabSettings
              license={license}
              onActivateLicense={handleActivateLicense}
              onDeactivateLicense={handleDeactivateLicense}
              settings={settings}
              onSettingsChange={setSettings}
            />
          )}
        </main>

        {/* Persistent Bottom Status Bar */}
        <StatusBar hotkeys={hotkeys} license={license} />
      </div>
    </div>
  );
}

export default App;
