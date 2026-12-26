import React from 'react';
import { Keyboard, ShieldCheck, KeyRound, WifiOff } from 'lucide-react';
import type { HotkeyConfig, LicenseState } from '../types';

interface StatusBarProps {
  hotkeys: HotkeyConfig;
  license: LicenseState;
}

export const StatusBar: React.FC<StatusBarProps> = ({ hotkeys, license }) => {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-900 px-4 py-2 text-xs text-slate-300">
      <div className="flex items-center gap-4">
        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
          <WifiOff className="h-3.5 w-3.5" />
          100% Offline • Local Processing
        </span>
        <span className="hidden h-3 w-px bg-slate-700 sm:inline-block" />
        <span className="inline-flex items-center gap-1.5 text-slate-300">
          <Keyboard className="h-3.5 w-3.5 text-slate-400" />
          Hotkeys:{' '}
          <strong className={hotkeys.enabled ? 'text-emerald-400' : 'text-amber-400'}>
            {hotkeys.enabled ? 'ON' : 'OFF'}
          </strong>
          {hotkeys.enabled && (
            <span className="hidden text-slate-400 md:inline">
              ({hotkeys.bijoyToUnicode} • {hotkeys.unicodeToBijoy} • {hotkeys.repairMojibake})
            </span>
          )}
        </span>
      </div>

      <div className="flex items-center gap-3">
        <span className="hidden items-center gap-1 text-slate-400 sm:inline-flex">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          Zero Telemetry
        </span>
        <span className="hidden h-3 w-px bg-slate-700 sm:inline-block" />
        <span
          className={`inline-flex items-center gap-1.5 font-medium ${
            license.isActivated ? 'text-emerald-400' : 'text-amber-300'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          {license.isActivated ? 'Licensed: Pro Edition' : 'Evaluation Mode'}
        </span>
      </div>
    </footer>
  );
};
