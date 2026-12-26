import React, { useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Sparkles,
  Trash2,
  Wand2,
  Wrench,
} from 'lucide-react';
import { invokeConvertText, invokeRepairMojibake } from '../services/ipc';
import type { ConversionMode, ConversionOptions } from '../types';

interface TabQuickTextProps {
  inputText: string;
  outputText: string;
  onInputChange: (val: string) => void;
  onOutputChange: (val: string) => void;
  options: ConversionOptions;
  onOptionsChange: (opts: ConversionOptions) => void;
}

const SAMPLE_BIJOY =
  'Avwg evsjvq Mvb MvB| https://bangladesh.gov.bd Ges admin@lipifix.local AcwiewZ©Z _vK‡e| MYcÖRvZšÎx evsjv‡`k miKvi - wk¶v gšÎYvjq (2026)';
const SAMPLE_UNICODE =
  'আমি বাংলায় গান গাই। https://bangladesh.gov.bd এবং admin@lipifix.local অপরিবর্তিত থাকবে। গণপ্রজাতন্ত্রী বাংলাদেশ সরকার - শিক্ষা মন্ত্রণালয় (2026)';
const SAMPLE_MOJIBAKE =
  'à¦†à¦®à¦¿ à¦¬à¦¾à¦‚à¦²à¦¾à§Ÿ à¦—à¦¾à¦¨ à¦—à¦¾à¦‡à¥¤ à¦¶à¦¿à¦•à§ à¦·à¦¾ à¦®à¦¨à§ à¦¤à§ à¦°à¦£à¦¾à¦²à§Ÿ';

export const TabQuickText: React.FC<TabQuickTextProps> = ({
  inputText,
  outputText,
  onInputChange,
  onOutputChange,
  options,
  onOptionsChange,
}) => {
  const [copied, setCopied] = useState(false);
  const [lastStats, setLastStats] = useState<{
    modeLabel: string;
    detected: string;
    englishPreserved: number;
    cleanups: number;
  } | null>(null);

  const runConversion = async (mode: ConversionMode, label: string) => {
    const result =
      mode === 'repair-mojibake'
        ? await invokeRepairMojibake(inputText, options)
        : await invokeConvertText(inputText, mode, options);
    onOutputChange(result.output);
    setLastStats({
      modeLabel: label,
      detected: result.detectedMode,
      englishPreserved: result.stats.englishTokensPreserved,
      cleanups: result.stats.cleanupsApplied,
    });
  };

  const handleCopy = async () => {
    if (!outputText) return;
    try {
      await navigator.clipboard.writeText(outputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored if clipboard permissions are blocked
    }
  };

  const handleSwap = () => {
    const prevIn = inputText;
    onInputChange(outputText);
    onOutputChange(prevIn);
  };

  const handleClear = () => {
    onInputChange('');
    onOutputChange('');
    setLastStats(null);
  };

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Toolbar: Primary Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => runConversion('bijoy-to-unicode', 'Bijoy ➔ Unicode')}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white shadow-xs transition hover:bg-emerald-700 active:scale-[0.99]"
          >
            Bijoy ➔ Unicode
          </button>
          <button
            type="button"
            onClick={() => runConversion('unicode-to-bijoy', 'Unicode ➔ Bijoy')}
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-sm font-medium text-white shadow-xs transition hover:bg-slate-900 active:scale-[0.99]"
          >
            Unicode ➔ Bijoy
          </button>
          <button
            type="button"
            onClick={() => runConversion('auto-detect', 'Auto-Detect')}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <Wand2 className="h-3.5 w-3.5 text-emerald-600" />
            Auto-Detect
          </button>
          <button
            type="button"
            onClick={() => runConversion('repair-mojibake', 'Fix Garbled Text')}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-800 transition hover:bg-amber-100"
          >
            <Wrench className="h-3.5 w-3.5" />
            Fix Garbled Text
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            disabled={!outputText}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Output
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleSwap}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            Swap
          </button>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-sm font-medium text-rose-700 transition hover:bg-rose-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Options Row + Quick Sample Loaders */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 select-none">
            <input
              type="checkbox"
              checked={options.keepEnglishIntact}
              onChange={(e) =>
                onOptionsChange({ ...options, keepEnglishIntact: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Keep English Intact</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 select-none">
            <input
              type="checkbox"
              checked={options.autoCleaner}
              onChange={(e) =>
                onOptionsChange({ ...options, autoCleaner: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Auto-Cleaner</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-slate-700 select-none">
            <input
              type="checkbox"
              checked={options.convertDigits}
              onChange={(e) =>
                onOptionsChange({ ...options, convertDigits: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Convert Digits (123➔১২৩)</span>
          </label>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-500">Load Sample:</span>
          <button
            type="button"
            onClick={() => onInputChange(SAMPLE_BIJOY)}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
          >
            Bijoy
          </button>
          <button
            type="button"
            onClick={() => onInputChange(SAMPLE_UNICODE)}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
          >
            Unicode
          </button>
          <button
            type="button"
            onClick={() => onInputChange(SAMPLE_MOJIBAKE)}
            className="rounded border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-100"
          >
            Mojibake
          </button>
        </div>
      </div>

      {/* Dual-Pane Textareas */}
      <div className="grid min-h-[320px] flex-1 grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
            <span className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Source Input (Bijoy / Unicode / Garbled)
            </span>
            <span className="text-xs text-slate-500">{inputText.length} chars</span>
          </div>
          <textarea
            value={inputText}
            onChange={(e) => onInputChange(e.target.value)}
            placeholder="Paste Bijoy ANSI (SutonnyMJ), Bangla Unicode, or garbled Mojibake text here..."
            className="font-bangla h-full min-h-[260px] w-full flex-1 resize-none border-0 bg-white p-3.5 text-base leading-relaxed text-slate-900 placeholder:text-slate-400 focus:ring-0 focus:outline-none"
          />
        </div>

        <div className="flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
            <span className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
              Converted Output
            </span>
            <span className="text-xs text-slate-500">{outputText.length} chars</span>
          </div>
          <textarea
            value={outputText}
            onChange={(e) => onOutputChange(e.target.value)}
            placeholder="Converted result appears here..."
            className="font-bangla h-full min-h-[260px] w-full flex-1 resize-none border-0 bg-slate-50/40 p-3.5 text-base leading-relaxed text-slate-900 placeholder:text-slate-400 focus:ring-0 focus:outline-none"
          />
        </div>
      </div>

      {/* Conversion Feedback Summary */}
      {lastStats && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-xs text-emerald-900">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
            Executed: {lastStats.modeLabel} (Detected input: {lastStats.detected})
          </span>
          <span className="text-emerald-800">
            English/URLs isolated: {lastStats.englishPreserved} • Auto-cleaner fixes:{' '}
            {lastStats.cleanups}
          </span>
        </div>
      )}
    </div>
  );
};
