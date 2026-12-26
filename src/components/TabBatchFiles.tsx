import React, { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import { readDir } from '@tauri-apps/plugin-fs';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  CheckCircle2,
  Download,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderPlus,
  Loader2,
  Play,
  Presentation,
  Trash2,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import {
  createSampleDocxFile,
  createSampleXlsxFile,
  processOfficeDocument,
} from '../engine/docProcessor';
import {
  invokeOpenFolder,
  invokeProcessBatchFiles,
  isTauriRuntime,
  pickOfficeFilesNative,
  pickOfficeFolderNative,
} from '../services/ipc';
import type {
  BatchConfig,
  BatchFileItem,
  FileExtension,
  TargetFont,
} from '../types';

interface QueuedDocItem extends Omit<BatchFileItem, 'file'> {
  file?: File;
  nativePath?: string;
  outputDir?: string;
}

interface TabBatchFilesProps {
  config: BatchConfig;
  onConfigChange: (config: BatchConfig) => void;
}

function getExtension(filename: string): FileExtension | null {
  const match = /\.(docx|xlsx|pptx)$/i.exec(filename);
  if (!match) return null;
  return match[1].toLowerCase() as FileExtension;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const TabBatchFiles: React.FC<TabBatchFilesProps> = ({
  config,
  onConfigChange,
}) => {
  const [queue, setQueue] = useState<QueuedDocItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [outputFolderName, setOutputFolderName] = useState<string | null>(null);
  const [nativeOutputDir, setNativeOutputDir] = useState<string | null>(null);
  const [showOutputSummary, setShowOutputSummary] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const addNativePathsToQueue = (paths: string[]) => {
    setQueue((prev) => {
      const additions: QueuedDocItem[] = [];
      for (const fullPath of paths) {
        const name = fullPath.split(/[/\\]/).pop() || fullPath;
        const ext = getExtension(name);
        if (!ext) continue;
        if (prev.some((q) => q.nativePath === fullPath)) continue;
        if (additions.some((q) => q.nativePath === fullPath)) continue;
        additions.push({
          id: `${fullPath}-${crypto.randomUUID().slice(0, 6)}`,
          nativePath: fullPath,
          name,
          type: ext,
          sizeBytes: 0,
          status: 'queued',
        });
      }
      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setIsDragging(true);
        } else if (event.payload.type === 'leave') {
          setIsDragging(false);
        } else if (event.payload.type === 'drop') {
          setIsDragging(false);
          addNativePathsToQueue(event.payload.paths);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  const addFilesToQueue = (files: FileList | File[]) => {
    const newItems: QueuedDocItem[] = [];
    for (const file of Array.from(files)) {
      const ext = getExtension(file.name);
      if (!ext) continue;
      // Avoid duplicate same-name + same-size entries
      const alreadyQueued = queue.some(
        (q) => q.name === file.name && q.sizeBytes === file.size
      );
      if (alreadyQueued) continue;

      newItems.push({
        id: `${file.name}-${file.size}-${crypto.randomUUID().slice(0, 6)}`,
        file,
        name: file.name,
        type: ext,
        sizeBytes: file.size,
        status: 'queued',
      });
    }
    if (newItems.length > 0) {
      setQueue((prev) => [...prev, ...newItems]);
    }
  };

  const handleAddFilesClick = async () => {
    if (isTauriRuntime()) {
      const paths = await pickOfficeFilesNative();
      if (paths.length > 0) addNativePathsToQueue(paths);
      return;
    }
    fileInputRef.current?.click();
  };

  const handleAddFolderClick = async () => {
    if (isTauriRuntime()) {
      const dir = await pickOfficeFolderNative();
      if (!dir) return;
      try {
        const entries = await readDir(dir);
        const sep = dir.includes('\\') ? '\\' : '/';
        const paths = entries
          .filter((entry) => entry.isFile && entry.name && getExtension(entry.name))
          .map((entry) => `${dir}${dir.endsWith(sep) ? '' : sep}${entry.name}`);
        if (paths.length > 0) addNativePathsToQueue(paths);
      } catch {
        // Ignore unreadable folder entries
      }
      return;
    }
    folderInputRef.current?.click();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (isTauriRuntime()) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      addFilesToQueue(e.dataTransfer.files);
    }
  };

  const handleLoadSampleDocx = async () => {
    const file = await createSampleDocxFile();
    addFilesToQueue([file]);
  };

  const handleLoadSampleXlsx = async () => {
    const file = await createSampleXlsxFile();
    addFilesToQueue([file]);
  };

  const handleStartBatch = async () => {
    if (queue.length === 0 || isRunning) return;
    setIsRunning(true);

    const timestamp = new Date()
      .toISOString()
      .replace(/[:T]/g, '-')
      .slice(0, 16);
    setOutputFolderName(`Converted_Output_${timestamp}`);

    const nativeItems = queue.filter((q) => Boolean(q.nativePath));
    if (isTauriRuntime() && nativeItems.length > 0) {
      setQueue((prev) =>
        prev.map((q) =>
          q.nativePath
            ? { ...q, status: 'processing', errorMessage: undefined }
            : q
        )
      );
      try {
        const results = await invokeProcessBatchFiles(
          nativeItems.map((q) => q.nativePath!),
          config
        );
        const resultMap = new Map(results.map((r) => [r.path, r]));
        const firstDir = results.find((r) => r.outputDir)?.outputDir ?? null;
        if (firstDir) setNativeOutputDir(firstDir);

        setQueue((prev) =>
          prev.map((item) => {
            if (!item.nativePath) return item;
            const res = resultMap.get(item.nativePath);
            if (!res) return item;
            return {
              ...item,
              status: res.status === 'done' ? 'done' : 'error',
              errorMessage: res.status === 'error' ? res.message : undefined,
              convertedName: res.outputPath ?? undefined,
              outputDir: res.outputDir ?? undefined,
              report: res.report ?? undefined,
            };
          })
        );
      } catch (err) {
        setQueue((prev) =>
          prev.map((q) =>
            q.nativePath
              ? {
                  ...q,
                  status: 'error',
                  errorMessage:
                    err instanceof Error ? err.message : 'Native batch IPC failed',
                }
              : q
          )
        );
      }
      setIsRunning(false);
      return;
    }

    const updated = [...queue];
    for (let i = 0; i < updated.length; i++) {
      const item = updated[i];
      if (!item.file) continue;
      updated[i] = { ...item, status: 'processing', errorMessage: undefined };
      setQueue([...updated]);

      try {
        const result = await processOfficeDocument(item.file, item.type, config);
        updated[i] = {
          ...item,
          status: 'done',
          convertedBlob: result.blob,
          convertedName: result.outputName,
          report: result.report,
        };
      } catch (err) {
        updated[i] = {
          ...item,
          status: 'error',
          errorMessage:
            err instanceof Error ? err.message : 'Failed to parse OpenXML archive',
        };
      }
      setQueue([...updated]);
    }

    setIsRunning(false);
  };

  const handleOpenOutputFolder = async () => {
    if (isTauriRuntime() && nativeOutputDir) {
      await invokeOpenFolder(nativeOutputDir);
      setShowOutputSummary(true);
      return;
    }
    const doneItems = queue.filter((q) => q.status === 'done' && q.convertedBlob);
    if (doneItems.length === 0) return;

    const bundle = new JSZip();
    const folder = bundle.folder(outputFolderName || 'Converted_Output');
    for (const item of doneItems) {
      if (item.convertedBlob && item.convertedName) {
        folder?.file(item.convertedName, item.convertedBlob);
      }
    }
    const zipBlob = await bundle.generateAsync({ type: 'blob' });
    triggerBlobDownload(
      zipBlob,
      `${outputFolderName || 'Converted_Output'}.zip`
    );
    setShowOutputSummary((s) => !s);
  };

  const scaleRatio =
    config.sourceSizePt > 0
      ? (config.targetSizePt / config.sourceSizePt).toFixed(3)
      : '1.000';

  const completedCount = queue.filter((q) => q.status === 'done').length;

  const renderTypeIcon = (ext: FileExtension) => {
    if (ext === 'docx') return <FileText className="h-4 w-4 text-blue-600" />;
    if (ext === 'xlsx')
      return <FileSpreadsheet className="h-4 w-4 text-emerald-600" />;
    return <Presentation className="h-4 w-4 text-amber-600" />;
  };

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Left: Drop Zone & Queue (2 cols) */}
        <div className="flex flex-col gap-3 lg:col-span-2">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-5 text-center transition ${
              isDragging
                ? 'border-emerald-500 bg-emerald-50'
                : 'border-slate-300 bg-white hover:border-slate-400'
            }`}
          >
            <UploadCloud className="mb-2 h-8 w-8 text-emerald-600" />
            <p className="text-sm font-medium text-slate-800">
              Drag & drop <span className="font-semibold">.docx</span>,{' '}
              <span className="font-semibold">.xlsx</span>, or{' '}
              <span className="font-semibold">.pptx</span> files here
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              Processed locally in browser memory — originals are never overwritten
            </p>

            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleAddFilesClick}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                + Add Files
              </button>
              <button
                type="button"
                onClick={handleAddFolderClick}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                + Add Folder
              </button>
              <button
                type="button"
                onClick={handleLoadSampleDocx}
                className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
              >
                + Sample .docx
              </button>
              <button
                type="button"
                onClick={handleLoadSampleXlsx}
                className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
              >
                + Sample .xlsx
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".docx,.xlsx,.pptx"
              onChange={(e) => e.target.files && addFilesToQueue(e.target.files)}
              className="hidden"
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              onChange={(e) => e.target.files && addFilesToQueue(e.target.files)}
              className="hidden"
            />
          </div>

          {/* File Queue Table */}
          <div className="flex flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
              <span className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
                File Queue ({queue.length})
              </span>
              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQueue([]);
                    setOutputFolderName(null);
                    setNativeOutputDir(null);
                    setShowOutputSummary(false);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:text-rose-700"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Queue
                </button>
              )}
            </div>

            <div className="max-h-[270px] flex-1 overflow-y-auto">
              {queue.length === 0 ? (
                <div className="flex h-44 items-center justify-center text-sm text-slate-400">
                  No documents queued yet. Add files or load a sample document above.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-2 font-semibold">Name</th>
                      <th className="px-3 py-2 font-semibold">Type</th>
                      <th className="px-3 py-2 font-semibold">Status & Integrity</th>
                      <th className="px-3 py-2 text-right font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {queue.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2 font-medium text-slate-800">
                          <div className="flex items-center gap-2">
                            {renderTypeIcon(item.type)}
                            <span className="truncate max-w-[200px]" title={item.name}>
                              {item.name}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 uppercase text-slate-500">
                          .{item.type}
                        </td>
                        <td className="px-3 py-2">
                          {item.status === 'queued' && (
                            <span className="text-slate-500">Queued</span>
                          )}
                          {item.status === 'processing' && (
                            <span className="inline-flex items-center gap-1 text-blue-600">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Converting...
                            </span>
                          )}
                          {item.status === 'done' && item.report && (
                            <div className="flex flex-col gap-0.5 text-emerald-700">
                              <span className="inline-flex items-center gap-1 font-medium">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Done ({item.report.runsConverted} runs converted)
                              </span>
                              <span className="text-[11px] text-slate-500">
                                English kept: {item.report.englishRunsPreserved}
                                {item.report.formulasPreserved > 0 &&
                                  ` • Formulas intact: ${item.report.formulasPreserved}`}
                                {item.report.tablesPreserved > 0 &&
                                  ` • Tables intact: ${item.report.tablesPreserved}`}
                              </span>
                            </div>
                          )}
                          {item.status === 'error' && (
                            <span className="inline-flex items-center gap-1 text-rose-600">
                              <XCircle className="h-3.5 w-3.5" />
                              {item.errorMessage || 'Error'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {item.status === 'done' && item.convertedBlob && item.convertedName ? (
                            <button
                              type="button"
                              onClick={() =>
                                triggerBlobDownload(
                                  item.convertedBlob!,
                                  item.convertedName!
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                            >
                              <Download className="h-3 w-3" />
                              Save
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setQueue((prev) => prev.filter((q) => q.id !== item.id))
                              }
                              className="text-slate-400 hover:text-rose-600"
                              title="Remove"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {/* Right: Conversion Settings Panel */}
        <div className="flex flex-col justify-between gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
          <div className="space-y-4">
            <h3 className="border-b border-slate-100 pb-2 text-sm font-semibold text-slate-800">
              Document Conversion Rules
            </h3>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                Conversion Direction
              </label>
              <select
                value={config.direction}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    direction: e.target.value as BatchConfig['direction'],
                  })
                }
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none"
              >
                <option value="bijoy-to-unicode">Bijoy ANSI ➔ Unicode</option>
                <option value="unicode-to-bijoy">Unicode ➔ Bijoy ANSI</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">
                Target Font
              </label>
              <select
                value={config.targetFont}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    targetFont: e.target.value as TargetFont,
                  })
                }
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none"
              >
                <option value="Nikosh">Nikosh</option>
                <option value="Kalpurush">Kalpurush</option>
                <option value="SolaimanLipi">SolaimanLipi</option>
                <option value="SutonnyMJ">SutonnyMJ</option>
              </select>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600">
                  Font Size Mapping
                </label>
                <span className="text-[11px] font-medium text-emerald-700">
                  Ratio: {scaleRatio}x
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="mb-0.5 block text-[11px] text-slate-500">
                    Source (pt)
                  </span>
                  <input
                    type="number"
                    min={6}
                    max={72}
                    value={config.sourceSizePt}
                    onChange={(e) =>
                      onConfigChange({
                        ...config,
                        sourceSizePt: Math.max(1, Number(e.target.value) || 14),
                      })
                    }
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <span className="mb-0.5 block text-[11px] text-slate-500">
                    Target (pt)
                  </span>
                  <input
                    type="number"
                    min={6}
                    max={72}
                    value={config.targetSizePt}
                    onChange={(e) =>
                      onConfigChange({
                        ...config,
                        targetSizePt: Math.max(1, Number(e.target.value) || 12),
                      })
                    }
                    className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3 text-sm">
              <label className="flex cursor-pointer items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={config.preserveTablesFormulas}
                  onChange={(e) =>
                    onConfigChange({
                      ...config,
                      preserveTablesFormulas: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Preserve Tables/Formulas</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={config.saveToBackupFolder}
                  onChange={(e) =>
                    onConfigChange({
                      ...config,
                      saveToBackupFolder: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Save to Backup Folder</span>
              </label>
            </div>
          </div>

          <div className="space-y-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={handleStartBatch}
              disabled={queue.length === 0 || isRunning}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Processing Batch...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  Start Batch Conversion
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleOpenOutputFolder}
              disabled={completedCount === 0}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FolderOpen className="h-4 w-4 text-slate-600" />
              Open Output Folder ({completedCount})
            </button>

            {showOutputSummary && completedCount > 0 && (
              <p className="rounded bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-800">
                {nativeOutputDir ? (
                  <>
                    Opened <strong>{nativeOutputDir}</strong> with {completedCount}{' '}
                    converted file(s).
                  </>
                ) : (
                  <>
                    Exported archive <strong>{outputFolderName}.zip</strong> with{' '}
                    {completedCount} converted file(s).
                  </>
                )}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
