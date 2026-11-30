// "Check my files" Modal & Tool (Section 6.2 - Invariant I5)

import React, { useState, useRef } from "react";
import { Icon } from "./ui/Icon";
import {
  DialogRoot,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogPortal,
  DialogOverlay,
} from "./ui/Dialog";
import { Button } from "./ui/Button";
import { ItemManifest } from "@televault/crypto";
import {
  checkFilesEngine,
  FileCheckResult,
  FileCheckStatus,
  CheckFilesProgress,
  CheckFilesResult,
} from "../utils/checkFiles";
import { verifyItemReadback } from "../utils/readbackVerifier";
import { uploadManager } from "../upload/uploader";
import { formatBytes } from "../utils/folderTree";

interface CheckFilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  vaultItems: ItemManifest[];
  masterKey?: CryptoKey | null;
  onRestoreItem?: (id: string) => void;
  onItemUpdated?: (item: ItemManifest) => void;
  onCheckCompleted?: (results: FileCheckResult[]) => void;
  onRunComparison?: (results: CheckFilesResult) => void;
}

export const CheckFilesModal: React.FC<CheckFilesModalProps> = ({
  isOpen,
  onClose,
  vaultItems,
  masterKey = null,
  onRestoreItem,
  onItemUpdated,
  onCheckCompleted,
  onRunComparison,
}) => {
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<CheckFilesProgress | null>(null);
  const [results, setResults] = useState<FileCheckResult[]>([]);
  const [statusFilter, setStatusFilter] = useState<FileCheckStatus | "all">(
    "all",
  );
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handlePickFolder = async () => {
    // If showDirectoryPicker is supported (Chromium)
    if (typeof window !== "undefined" && "showDirectoryPicker" in window) {
      try {
        const dirHandle = await (window as any).showDirectoryPicker({
          mode: "read",
        });
        const files: File[] = [];

        async function walk(handle: any, path = "") {
          for await (const entry of handle.values()) {
            if (entry.kind === "file") {
              const file = await entry.getFile();
              (file as any).webkitRelativePath = path
                ? `${path}/${file.name}`
                : file.name;
              files.push(file);
            } else if (entry.kind === "directory") {
              await walk(entry, path ? `${path}/${entry.name}` : entry.name);
            }
          }
        }

        await walk(dirHandle);
        startCheck(files);
        return;
      } catch (err: any) {
        if (err.name === "AbortError") return;
      }
    }

    // Fallback to hidden directory file input
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) {
      e.target.value = "";
      return;
    }
    const pickedFiles = Array.from(fileList);
    e.target.value = "";
    startCheck(pickedFiles);
  };

  const startCheck = async (files: File[]) => {
    setIsRunning(true);
    setResults([]);
    setProgress({
      processed: 0,
      total: files.length,
      verifiedCount: 0,
      unverifiedCount: 0,
      trashedCount: 0,
      missingCount: 0,
      unreadableCount: 0,
    });

    try {
      const res = await checkFilesEngine.runCheck(files, vaultItems, (p) => {
        setProgress({ ...p });
      });
      setResults(res);
      onCheckCompleted?.(res);
      onRunComparison?.({
        totalFiles: files.length,
        verifiedCount: res.filter((r) => r.status === "verified").length,
        unverifiedCount: res.filter((r) => r.status === "unverified").length,
        missingCount: res.filter((r) => r.status === "missing").length,
        unreadableCount: res.filter((r) => r.status === "unreadable").length,
        trashedCount: res.filter((r) => r.status === "trashed").length,
        items: res,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Cancelled or errored
    } finally {
      setIsRunning(false);
    }
  };

  const handleCancelCheck = () => {
    checkFilesEngine.cancel();
    setIsRunning(false);
  };

  const handleExportCsv = () => {
    if (results.length === 0) return;
    const csvContent = checkFilesEngine.generateCsvReport(results);
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `televault-check-report-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleVerifyItem = async (vaultItemId: string) => {
    if (!masterKey) return;
    const item = vaultItems.find((i) => i.id === vaultItemId);
    if (!item) return;

    setVerifyingId(vaultItemId);
    setVerifyError(null);
    try {
      const res = await verifyItemReadback(item, masterKey);
      if (res.updatedItem) {
        onItemUpdated?.(res.updatedItem);
      }
      // Update local result status to verified
      setResults((prev) =>
        prev.map((r) =>
          r.vaultItemId === vaultItemId ? { ...r, status: "verified" } : r,
        ),
      );
    } catch (err: any) {
      setVerifyError(err?.message || "Read-back verification failed");
    } finally {
      setVerifyingId(null);
    }
  };

  const handleUploadMissing = (r: FileCheckResult) => {
    // Look up file by name/size from local list or trigger queue
    // Note: User can re-upload through file picker or Upload Center
  };

  const filteredResults =
    statusFilter === "all"
      ? results
      : results.filter((r) => r.status === statusFilter);

  const verifiedCount = results.filter((r) => r.status === "verified").length;
  const unverifiedCount = results.filter(
    (r) => r.status === "unverified",
  ).length;
  const trashedCount = results.filter((r) => r.status === "trashed").length;
  const missingCount = results.filter((r) => r.status === "missing").length;
  const unreadableCount = results.filter(
    (r) => r.status === "unreadable",
  ).length;

  return (
    <DialogRoot
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="shrink-0 pb-3 border-b border-divider/20">
            <DialogTitle className="text-xl font-semibold text-text-primary flex items-center justify-between">
              <span className="flex items-center gap-2.5">
                <Icon
                  name="check_circle"
                  size={24}
                  className="text-emerald-500"
                />
                Check my files (Completeness Proof)
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handlePickFolder}
                  disabled={isRunning}
                >
                  <Icon name="folder" size={16} className="mr-1.5" />
                  Select Folder
                </Button>
                {results.length > 0 && (
                  <Button variant="outline" size="sm" onClick={handleExportCsv}>
                    <Icon name="download" size={16} className="mr-1.5" />
                    Export CSV
                  </Button>
                )}
              </div>
            </DialogTitle>
          </DialogHeader>

          {/* Hidden directory file picker input fallback */}
          <input
            ref={fileInputRef}
            type="file"
            // @ts-expect-error webkitdirectory attribute
            webkitdirectory="true"
            multiple
            className="hidden"
            onChange={handleFileInputChange}
          />

          {/* Body Area */}
          <div className="flex-1 overflow-y-auto py-4 space-y-4 min-h-[300px]">
            {verifyError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
                {verifyError}
              </div>
            )}
            {isRunning && progress && (
              <div className="bg-surface-secondary/50 rounded-xl p-4 border border-divider/30 space-y-2">
                <div className="flex items-center justify-between text-xs text-text-secondary font-medium">
                  <span className="flex items-center gap-2">
                    <Icon
                      name="refresh"
                      size={14}
                      className="animate-spin text-accent"
                    />
                    Hashing & comparing:{" "}
                    {progress.currentFileName || "Scanning..."}
                  </span>
                  <span>
                    {progress.processed} of {progress.total} files (
                    {Math.round(
                      (progress.processed / Math.max(1, progress.total)) * 100,
                    )}
                    %)
                  </span>
                </div>
                <div className="w-full h-1.5 bg-divider/40 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-accent transition-all duration-150"
                    style={{
                      width: `${Math.round((progress.processed / Math.max(1, progress.total)) * 100)}%`,
                    }}
                  />
                </div>
                <div className="flex justify-end">
                  <Button
                    variant="text"
                    size="sm"
                    onClick={handleCancelCheck}
                    className="text-red-500 h-7 text-xs"
                  >
                    Cancel check
                  </Button>
                </div>
              </div>
            )}

            {results.length > 0 && (
              <>
                {/* Summary Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 select-none">
                  <button
                    type="button"
                    onClick={() => setStatusFilter("verified")}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      statusFilter === "verified"
                        ? "border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-divider/20 bg-surface hover:bg-hover text-text-secondary"
                    }`}
                  >
                    <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                      {verifiedCount}
                    </div>
                    <div className="text-xs font-medium truncate">
                      ✅ In vault (verified)
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter("unverified")}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      statusFilter === "unverified"
                        ? "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "border-divider/20 bg-surface hover:bg-hover text-text-secondary"
                    }`}
                  >
                    <div className="text-lg font-bold text-amber-600 dark:text-amber-400">
                      {unverifiedCount}
                    </div>
                    <div className="text-xs font-medium truncate">
                      ⚠️ Unverified
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter("missing")}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      statusFilter === "missing"
                        ? "border-red-500 bg-red-500/10 text-red-700 dark:text-red-300"
                        : "border-divider/20 bg-surface hover:bg-hover text-text-secondary"
                    }`}
                  >
                    <div className="text-lg font-bold text-red-600 dark:text-red-400">
                      {missingCount}
                    </div>
                    <div className="text-xs font-medium truncate">
                      ❌ Not in vault
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter("trashed")}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      statusFilter === "trashed"
                        ? "border-gray-500 bg-gray-500/10 text-text-primary"
                        : "border-divider/20 bg-surface hover:bg-hover text-text-secondary"
                    }`}
                  >
                    <div className="text-lg font-bold text-text-primary">
                      {trashedCount}
                    </div>
                    <div className="text-xs font-medium truncate flex items-center gap-1.5">
                      <Icon
                        name="trash"
                        size={13}
                        className="text-text-secondary shrink-0"
                      />
                      <span>In Trash</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter("unreadable")}
                    className={`p-2.5 rounded-xl border text-left transition-all ${
                      statusFilter === "unreadable"
                        ? "border-rose-500 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                        : "border-divider/20 bg-surface hover:bg-hover text-text-secondary"
                    }`}
                  >
                    <div className="text-lg font-bold text-rose-600 dark:text-rose-400">
                      {unreadableCount}
                    </div>
                    <div className="text-xs font-medium truncate">
                      ⛔ Unreadable
                    </div>
                  </button>
                </div>

                {/* Status Filter Tab Pills */}
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setStatusFilter("all")}
                    className={`px-2.5 py-1 rounded-full font-medium transition-colors ${
                      statusFilter === "all"
                        ? "bg-text-primary text-surface"
                        : "bg-surface-secondary text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    All ({results.length})
                  </button>
                </div>

                {/* Virtualized/Scrollable File Result List */}
                <div className="border border-divider/20 rounded-xl divide-y divide-divider/15 overflow-hidden text-xs">
                  {filteredResults.length === 0 ? (
                    <div className="p-8 text-center text-text-secondary">
                      No files found for selected filter.
                    </div>
                  ) : (
                    filteredResults.map((item, idx) => (
                      <div
                        key={idx}
                        className="p-3 flex items-center justify-between gap-3 hover:bg-hover/50 transition-colors"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div
                            className="font-medium text-text-primary truncate"
                            title={item.fileName}
                          >
                            {item.fileName}
                          </div>
                          <div className="text-[11px] text-text-secondary truncate flex items-center gap-2 font-mono">
                            <span>{formatBytes(item.size)}</span>
                            {item.sha256 && (
                              <span title={item.sha256}>
                                SHA: {item.sha256.slice(0, 10)}...
                                {item.sha256.slice(-6)}
                              </span>
                            )}
                            {item.error && (
                              <span className="text-red-500">{item.error}</span>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 flex items-center gap-2">
                          {item.status === "verified" && (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
                              Verified
                            </span>
                          )}
                          {item.status === "unverified" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs border-amber-500/40 text-amber-600 dark:text-amber-400"
                              disabled={verifyingId === item.vaultItemId}
                              onClick={() =>
                                item.vaultItemId &&
                                handleVerifyItem(item.vaultItemId)
                              }
                            >
                              {verifyingId === item.vaultItemId ? (
                                <Icon
                                  name="refresh"
                                  size={12}
                                  className="animate-spin mr-1"
                                />
                              ) : null}
                              Verify now
                            </Button>
                          )}
                          {item.status === "trashed" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() =>
                                item.vaultItemId &&
                                onRestoreItem?.(item.vaultItemId)
                              }
                            >
                              Restore
                            </Button>
                          )}
                          {item.status === "missing" && (
                            <span className="px-2 py-0.5 rounded-md bg-red-500/10 text-red-600 dark:text-red-400 font-medium">
                              Missing
                            </span>
                          )}
                          {item.status === "unreadable" && (
                            <span className="px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-400 font-medium">
                              Unreadable
                            </span>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {!isRunning && results.length === 0 && (
              <div className="flex flex-col items-center justify-center p-12 text-center text-text-secondary space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-black/[0.04] dark:bg-white/[0.06] flex items-center justify-center text-text-secondary">
                  <Icon name="folder_open" size={28} />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-text-primary">
                    Select your original photos or folder
                  </div>
                  <div className="text-xs max-w-sm text-text-secondary leading-relaxed">
                    TeleVault will compute full SHA-256 hashes of all your files
                    and prove that every single byte exists intact and verified
                    in your vault.
                  </div>
                </div>
                <Button onClick={handlePickFolder} className="mt-2">
                  <Icon name="folder" size={16} className="mr-2" />
                  Choose Folder to Check
                </Button>
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 pt-3 border-t border-divider/20 flex items-center justify-between">
            <div className="text-xs text-text-secondary font-medium">
              Invariant I5: Full cryptographic hash comparison. Reports are
              generated locally.
            </div>
            <Button variant="text" onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  );
};
