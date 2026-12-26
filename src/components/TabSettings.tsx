import React, { useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Lock,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import type { AppSettings, LicenseState } from '../types';

interface TabSettingsProps {
  license: LicenseState;
  onActivateLicense: (key: string) => Promise<{ ok: boolean; message: string }>;
  onDeactivateLicense: () => void;
  settings: AppSettings;
  onSettingsChange: (settings: AppSettings) => void;
}

const DEV_BYPASS_KEY = 'LIPIFIX-DEV-2026-PRO';

export const TabSettings: React.FC<TabSettingsProps> = ({
  license,
  onActivateLicense,
  onDeactivateLicense,
  settings,
  onSettingsChange,
}) => {
  const [keyInput, setKeyInput] = useState(license.licenseKey || '');
  const [copiedId, setCopiedId] = useState(false);
  const [feedback, setFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const handleCopyMachineId = async () => {
    try {
      await navigator.clipboard.writeText(license.machineId);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await onActivateLicense(keyInput.trim());
    setFeedback(res);
  };

  return (
    <div className="grid h-full grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Left: Offline Licensing */}
      <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-semibold text-slate-800">
              Offline License Activation
            </h3>
          </div>
          <span
            className={`rounded px-2 py-0.5 text-xs font-semibold ${
              license.isActivated
                ? 'bg-emerald-100 text-emerald-800'
                : 'bg-amber-100 text-amber-800'
            }`}
          >
            {license.edition}
          </span>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">
            Machine Hardware ID (SHA-256 Local Fingerprint)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={license.machineId}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-700 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCopyMachineId}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {copiedId ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </>
              )}
            </button>
          </div>
        </div>

        <form onSubmit={handleActivate} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">
              Offline License Key
            </label>
            <textarea
              rows={3}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Paste offline signed license key or dev key..."
              className="w-full resize-none rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-emerald-700"
            >
              <Lock className="h-3.5 w-3.5" />
              Activate License
            </button>
            <button
              type="button"
              onClick={() => setKeyInput(DEV_BYPASS_KEY)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Use Test/Dev Key
            </button>
            {license.isActivated && (
              <button
                type="button"
                onClick={() => {
                  onDeactivateLicense();
                  setFeedback({ ok: true, message: 'License deactivated locally.' });
                }}
                className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
              >
                Deactivate
              </button>
            )}
          </div>

          {feedback && (
            <p
              className={`rounded-md px-3 py-2 text-xs font-medium ${
                feedback.ok
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {feedback.message}
            </p>
          )}
        </form>

        {/* Zero-Network Telemetry Verified Security Badge */}
        <div className="mt-auto flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          <div>
            <p className="text-xs font-semibold text-emerald-900">
              Zero-Network Telemetry Verified
            </p>
            <p className="mt-0.5 text-xs text-emerald-800">
              All text transliteration, Mojibake recovery, and OpenXML document
              processing execute 100% locally in memory. Zero external API calls.
            </p>
          </div>
        </div>
      </div>

      {/* Right: Application & Startup Preferences */}
      <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Settings2 className="h-4 w-4 text-emerald-600" />
          <h3 className="text-sm font-semibold text-slate-800">
            Startup & Engine Settings
          </h3>
        </div>

        <div className="space-y-3 text-sm">
          <label className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3 hover:bg-slate-50">
            <input
              type="checkbox"
              checked={settings.startMinimizedToTray}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  startMinimizedToTray: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <p className="font-medium text-slate-800">
                Start with Windows (Minimized to Tray)
              </p>
              <p className="text-xs text-slate-500">
                Desktop preference stored locally (tray autostart applies in Windows
                Tauri executable builds).
              </p>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3 hover:bg-slate-50">
            <input
              type="checkbox"
              checked={settings.rememberLastTab}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  rememberLastTab: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <p className="font-medium text-slate-800">Remember Last Active Tab</p>
              <p className="text-xs text-slate-500">
                Re-open the last used workspace tab when launching LipiFix Pro.
              </p>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3 hover:bg-slate-50">
            <input
              type="checkbox"
              checked={settings.defaultKeepEnglishIntact}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  defaultKeepEnglishIntact: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <p className="font-medium text-slate-800">
                Keep English Words, URLs & Emails Intact by Default
              </p>
              <p className="text-xs text-slate-500">
                Tokenizes Latin words, web links, and emails before conversion.
              </p>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3 hover:bg-slate-50">
            <input
              type="checkbox"
              checked={settings.defaultAutoCleaner}
              onChange={(e) =>
                onSettingsChange({
                  ...settings,
                  defaultAutoCleaner: e.target.checked,
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <div>
              <p className="font-medium text-slate-800">
                Enable Post-Conversion Bangla Cleaner
              </p>
              <p className="text-xs text-slate-500">
                Repairs broken nuktas (য়, ড়, ঢ়), misplaced vowel signs, and Visarga
                confusion automatically.
              </p>
            </div>
          </label>
        </div>
      </div>
    </div>
  );
};
