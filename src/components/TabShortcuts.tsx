import React, { useState } from 'react';
import {
  Check,
  Keyboard,
  Plus,
  Sliders,
  Trash2,
} from 'lucide-react';
import type {
  BatchConfig,
  FontSizePreset,
  HotkeyConfig,
  TargetFont,
} from '../types';

interface TabShortcutsProps {
  hotkeys: HotkeyConfig;
  onHotkeysChange: (config: HotkeyConfig) => void;
  presets: FontSizePreset[];
  onPresetsChange: (presets: FontSizePreset[]) => void;
  onApplyPresetToBatch: (preset: FontSizePreset) => void;
}

type RecorderTarget = 'bijoyToUnicode' | 'unicodeToBijoy' | 'repairMojibake' | null;

export const TabShortcuts: React.FC<TabShortcutsProps> = ({
  hotkeys,
  onHotkeysChange,
  presets,
  onPresetsChange,
  onApplyPresetToBatch,
}) => {
  const [recordingFor, setRecordingFor] = useState<RecorderTarget>(null);
  const [appliedPresetId, setAppliedPresetId] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newDirection, setNewDirection] =
    useState<BatchConfig['direction']>('bijoy-to-unicode');
  const [newTargetFont, setNewTargetFont] = useState<TargetFont>('Nikosh');
  const [newSourcePt, setNewSourcePt] = useState(14);
  const [newTargetPt, setNewTargetPt] = useState(12);

  const handleKeyDownRecord = (
    target: Exclude<RecorderTarget, null>,
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    e.preventDefault();
    if (e.key === 'Escape') {
      setRecordingFor(null);
      return;
    }
    const keyUpper = e.key.toUpperCase();
    if (['CONTROL', 'ALT', 'SHIFT', 'META'].includes(keyUpper)) {
      return;
    }
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (parts.length === 0) {
      parts.push('Ctrl', 'Alt');
    }
    parts.push(keyUpper.length === 1 ? keyUpper : e.key);
    onHotkeysChange({ ...hotkeys, [target]: parts.join('+') });
    setRecordingFor(null);
  };

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const preset: FontSizePreset = {
      id: `custom-${crypto.randomUUID().slice(0, 8)}`,
      name: newName.trim(),
      description: `${newTargetFont} • ${newSourcePt}pt ➔ ${newTargetPt}pt`,
      direction: newDirection,
      targetFont: newTargetFont,
      sourceSizePt: newSourcePt,
      targetSizePt: newTargetPt,
    };
    onPresetsChange([...presets, preset]);
    setNewName('');
  };

  const handleApplyPreset = (preset: FontSizePreset) => {
    onApplyPresetToBatch(preset);
    setAppliedPresetId(preset.id);
    setTimeout(() => setAppliedPresetId(null), 1800);
  };

  return (
    <div className="grid h-full grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Left: Hotkey Configuration */}
      <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-semibold text-slate-800">
              In-Place Hotkey Configuration
            </h3>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={hotkeys.enabled}
            onClick={() =>
              onHotkeysChange({ ...hotkeys, enabled: !hotkeys.enabled })
            }
            className={`inline-flex items-center gap-2 rounded-md px-3 py-1 text-xs font-semibold transition ${
              hotkeys.enabled
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-200 text-slate-700'
            }`}
          >
            <span>Global Hotkey: {hotkeys.enabled ? 'ON' : 'OFF'}</span>
          </button>
        </div>

        <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          Press any configured shortcut inside LipiFix Pro to convert the Quick Text
          input buffer or selected text in-place. System-wide background hooking across
          external Windows apps (MS Word, Notepad) applies to the desktop Tauri binary.
        </p>

        <div className="space-y-3">
          {(
            [
              {
                key: 'bijoyToUnicode',
                label: 'Bijoy ➔ Unicode',
                hint: 'Converts active buffer from SutonnyMJ to Unicode',
              },
              {
                key: 'unicodeToBijoy',
                label: 'Unicode ➔ Bijoy',
                hint: 'Converts active buffer from Unicode to Bijoy ANSI',
              },
              {
                key: 'repairMojibake',
                label: 'Broken Text Repair',
                hint: 'Recovers UTF-8 / Windows-1252 Mojibake strings',
              },
            ] as const
          ).map((item) => {
            const isRecording = recordingFor === item.key;
            return (
              <div
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-md border border-slate-200 px-3 py-2.5"
              >
                <div>
                  <p className="text-sm font-medium text-slate-800">{item.label}</p>
                  <p className="text-xs text-slate-500">{item.hint}</p>
                </div>
                <input
                  type="text"
                  readOnly
                  value={isRecording ? 'Press keys...' : hotkeys[item.key]}
                  onFocus={() => setRecordingFor(item.key)}
                  onBlur={() => setRecordingFor(null)}
                  onKeyDown={(e) => handleKeyDownRecord(item.key, e)}
                  className={`w-36 cursor-pointer rounded-md border px-2.5 py-1.5 text-center font-mono text-xs font-semibold focus:outline-none ${
                    isRecording
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                      : 'border-slate-300 bg-slate-50 text-slate-800 hover:border-slate-400'
                  }`}
                />
              </div>
            );
          })}
        </div>

        <label className="mt-auto flex cursor-pointer items-center gap-2 border-t border-slate-100 pt-3 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={hotkeys.autoCopyOutput}
            onChange={(e) =>
              onHotkeysChange({ ...hotkeys, autoCopyOutput: e.target.checked })
            }
            className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
          />
          <span>Copy converted output to clipboard when hotkey fires</span>
        </label>
      </div>

      {/* Right: Preset Manager */}
      <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Sliders className="h-4 w-4 text-emerald-600" />
          <h3 className="text-sm font-semibold text-slate-800">
            Font-Size Preset Manager
          </h3>
        </div>

        <div className="max-h-[220px] space-y-2 overflow-y-auto pr-1">
          {presets.map((preset) => (
            <div
              key={preset.id}
              className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 hover:bg-slate-50"
            >
              <div>
                <p className="text-sm font-medium text-slate-800">{preset.name}</p>
                <p className="text-xs text-slate-500">
                  {preset.targetFont} • {preset.sourceSizePt}pt ➔ {preset.targetSizePt}pt (
                  {(preset.targetSizePt / preset.sourceSizePt).toFixed(3)}x)
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleApplyPreset(preset)}
                  className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
                >
                  {appliedPresetId === preset.id ? (
                    <>
                      <Check className="h-3 w-3" />
                      Applied
                    </>
                  ) : (
                    'Apply to Batch'
                  )}
                </button>
                {!preset.isBuiltIn && (
                  <button
                    type="button"
                    onClick={() =>
                      onPresetsChange(presets.filter((p) => p.id !== preset.id))
                    }
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    title="Delete preset"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <form
          onSubmit={handleSavePreset}
          className="mt-auto space-y-2.5 border-t border-slate-100 pt-3"
        >
          <p className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
            Save New Custom Preset
          </p>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Preset name (e.g. Tender Doc)"
              className="col-span-2 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none sm:col-span-1"
            />
            <select
              value={newTargetFont}
              onChange={(e) => setNewTargetFont(e.target.value as TargetFont)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none"
            >
              <option value="Nikosh">Nikosh</option>
              <option value="Kalpurush">Kalpurush</option>
              <option value="SolaimanLipi">SolaimanLipi</option>
              <option value="SutonnyMJ">SutonnyMJ</option>
            </select>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <select
              value={newDirection}
              onChange={(e) =>
                setNewDirection(e.target.value as BatchConfig['direction'])
              }
              className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
            >
              <option value="bijoy-to-unicode">Bijoy ➔ Unicode</option>
              <option value="unicode-to-bijoy">Unicode ➔ Bijoy</option>
            </select>
            <input
              type="number"
              min={6}
              max={72}
              value={newSourcePt}
              onChange={(e) => setNewSourcePt(Number(e.target.value) || 14)}
              placeholder="Source pt"
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
            />
            <input
              type="number"
              min={6}
              max={72}
              value={newTargetPt}
              onChange={(e) => setNewTargetPt(Number(e.target.value) || 12)}
              placeholder="Target pt"
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={!newName.trim()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Save Custom Preset
          </button>
        </form>
      </div>
    </div>
  );
};
