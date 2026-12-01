import React, { useState, useEffect, useMemo, useRef } from "react";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { toast } from "./ui/Toaster";
import { copyToClipboard } from "../lib/utils";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import {
  uploadManager,
  UploadQueueItem,
  UploadStatus,
} from "../upload/uploader";
import { budgetGuard, BudgetStatus } from "../utils/budgetGuard";
import { CHUNK_PLAIN } from "@televault/crypto";
import { formatBytes } from "../utils/folderTree";
import { getFileTypeMeta } from "../utils/fileType";

interface UploadCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploadFiles?: () => void;
}

type UploadSectionTab =
  | "all"
  | "uploading"
  | "waiting"
  | "failed"
  | "verified"
  | "skipped"
  | "cancelled";

function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

function formatEta(seconds?: number): string {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return "";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return `${mins}m ${secs}s`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ${mins % 60}m`;
}

function formatTimeAgo(timestamp?: number): string {
  if (!timestamp) return "just now";
  const diffMs = Date.now() - timestamp;
  const mins = Math.max(1, Math.floor(diffMs / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function getPlainStageText(item: UploadQueueItem): string {
  if (item.status === "failed" || item.status === "error") return "Failed";

  if (item.status === "verified" || item.status === "done") {
    if (item.previewStatus === "ready") {
      return "Preview ready";
    }
    if (
      item.subStatus === "making_preview" ||
      item.previewStatus === "making"
    ) {
      return "Making preview…";
    }
    if (item.previewStatus === "missing" || item.previewStatus === "failed") {
      if (
        !item.previewReason ||
        item.previewReason.includes("generated automatically")
      ) {
        return "Preview not possible: Not generated yet";
      }
      return item.previewReason.startsWith("Preview not possible")
        ? item.previewReason
        : `Preview not possible: ${item.previewReason}`;
    }
    return "Verified";
  }
  if (item.subStatus === "budget_paused")
    return "Waiting (Daily limit reset at 5:30 AM)";
  if ((item.subStatus as string) === "waiting_tab")
    return "Waiting (another tab uploading…)";

  if (item.subStatus === "rate_limited") {
    const sec = item.cooldownEndsAt
      ? Math.max(1, Math.ceil((item.cooldownEndsAt - Date.now()) / 1000))
      : 5;
    return `Telegram cooling down — resuming in ${sec}s`;
  }
  if (item.subStatus === "server_busy") return "Server busy — retrying";
  if (item.subStatus === "waiting_connection") return "Waiting for connection…";
  if (item.status === "paused") return "Paused";

  if (item.subStatus === "hashing" || item.status === "hashing")
    return "Preparing";
  if (item.subStatus === "encrypting") return "Encrypting";
  if (item.subStatus === "uploading" || item.status === "uploading") {
    return `Uploading (${item.progress}%)`;
  }
  if (item.subStatus === "making_preview") return "Generating preview…";
  if (item.subStatus === "committing") return "Saving to Telegram…";
  if (item.subStatus === "verifying" || item.status === "verifying")
    return "Verifying…";

  if (item.status === "queued") return "Waiting";
  if (item.status === "skipped") return "Skipped";
  if (item.status === "cancelled") return "Cancelled";
  if (item.status === "ignored") return "Ignored";
  return "Preparing";
}

export function generateCsvReport(queue: UploadQueueItem[]): string {
  const headers = [
    "Upload ID",
    "File Name",
    "Size (bytes)",
    "Status",
    "Plain Reason / Stage",
    "Retries",
    "Failed At",
    "Verified At",
    "Technical Error",
  ];
  const rows = queue.map((q) => [
    q.id,
    `"${q.name.replace(/"/g, '""')}"`,
    q.size,
    q.status,
    `"${(q.error || q.ignoredReason || getPlainStageText(q)).replace(/"/g, '""')}"`,
    q.retryCount || 0,
    q.failedAt ? new Date(q.failedAt).toISOString() : "",
    q.verifiedAt || "",
    `"${(q.technicalError || "").replace(/"/g, '""')}"`,
  ]);
  return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
}

export const UploadCenterModal: React.FC<UploadCenterModalProps> = ({
  isOpen,
  onClose,
  onUploadFiles,
}) => {
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [budget, setBudget] = useState<BudgetStatus>(budgetGuard.getStatus());
  const [activeTab, setActiveTab] = useState<UploadSectionTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedDetails, setExpandedDetails] = useState<
    Record<string, boolean>
  >({});
  const [confirmCancelAll, setConfirmCancelAll] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState(
    uploadManager.cleanupNotice,
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(dialogRef, isOpen);

  // Real-time tick for live countdowns (e.g. Telegram cooling down)
  const [, setTick] = useState(0);
  useEffect(() => {
    const hasRateLimited = queue.some(
      (i) => i.subStatus === "rate_limited" || Boolean(i.cooldownEndsAt),
    );
    if (!hasRateLimited) return;
    const interval = setInterval(() => {
      setTick((t) => t + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [queue]);

  useEffect(() => {
    setQueue(uploadManager.getQueue());
    setCleanupNotice(uploadManager.cleanupNotice);

    const unsubsUpload = uploadManager.subscribe((items) => {
      setQueue([...items]);
      setCleanupNotice(uploadManager.cleanupNotice);
    });
    const unsubsBudget = budgetGuard.subscribe((b) => {
      setBudget(b);
    });

    return () => {
      unsubsUpload();
      unsubsBudget();
    };
  }, []);

  // Categorize counts
  const uploadingItems = useMemo(
    () =>
      queue.filter(
        (i) =>
          i.status === "uploading" ||
          i.status === "hashing" ||
          i.status === "committing" ||
          i.status === "verifying",
      ),
    [queue],
  );

  const waitingItems = useMemo(
    () =>
      queue.filter(
        (i) =>
          i.status === "queued" ||
          i.status === "paused" ||
          i.subStatus === "budget_paused",
      ),
    [queue],
  );

  const failedItems = useMemo(
    () => queue.filter((i) => i.status === "failed" || i.status === "error"),
    [queue],
  );

  const verifiedItems = useMemo(
    () => queue.filter((i) => i.status === "verified" || i.status === "done"),
    [queue],
  );

  const skippedItems = useMemo(
    () => queue.filter((i) => i.status === "skipped" || i.status === "ignored"),
    [queue],
  );

  const cancelledItems = useMemo(
    () => queue.filter((i) => i.status === "cancelled"),
    [queue],
  );

  // Auto-switch away from tab if count drops to 0
  useEffect(() => {
    if (activeTab === "uploading" && uploadingItems.length === 0)
      setActiveTab("all");
    if (activeTab === "waiting" && waitingItems.length === 0)
      setActiveTab("all");
    if (activeTab === "failed" && failedItems.length === 0) setActiveTab("all");
    if (activeTab === "verified" && verifiedItems.length === 0)
      setActiveTab("all");
    if (activeTab === "skipped" && skippedItems.length === 0)
      setActiveTab("all");
    if (activeTab === "cancelled" && cancelledItems.length === 0)
      setActiveTab("all");
  }, [
    activeTab,
    uploadingItems.length,
    waitingItems.length,
    failedItems.length,
    verifiedItems.length,
    skippedItems.length,
    cancelledItems.length,
  ]);

  // Overall speed and ETA (Fix 8b & Fix 9: Aggregate active uploading speeds and composite remaining time)
  const currentSpeed = uploadingItems.reduce(
    (sum, i) => sum + (i.speed || 0),
    0,
  );
  const totalRemainingBytes = uploadingItems.reduce((sum, i) => {
    const uploaded = i.bytesUploaded ?? (i.size * (i.progress || 0)) / 100;
    return sum + Math.max(0, i.size - uploaded);
  }, 0);
  const activeEta =
    currentSpeed > 0 && totalRemainingBytes > 0
      ? Math.round(totalRemainingBytes / currentSpeed)
      : undefined;

  // Filtered queue based on active tab and search query
  const filteredQueue = useMemo(() => {
    let list: UploadQueueItem[] = queue;
    if (activeTab === "uploading") list = uploadingItems;
    else if (activeTab === "waiting") list = waitingItems;
    else if (activeTab === "failed") list = failedItems;
    else if (activeTab === "verified") list = verifiedItems;
    else if (activeTab === "skipped") list = skippedItems;
    else if (activeTab === "cancelled") list = cancelledItems;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter((item) => item.name.toLowerCase().includes(q));
    }
    return list;
  }, [
    queue,
    activeTab,
    searchQuery,
    uploadingItems,
    waitingItems,
    failedItems,
    verifiedItems,
    skippedItems,
    cancelledItems,
  ]);

  const totalBytes = useMemo(
    () => queue.reduce((acc, i) => acc + (i.size || 0), 0),
    [queue],
  );
  const totalBytesUploaded = useMemo(
    () => queue.reduce((acc, i) => acc + (i.bytesUploaded || 0), 0),
    [queue],
  );
  const remainingChunksCount = useMemo(() => {
    return queue
      .filter(
        (i) =>
          i.status !== "verified" &&
          i.status !== "skipped" &&
          i.status !== "ignored" &&
          i.status !== "cancelled",
      )
      .reduce((acc, i) => {
        const expectedTotal =
          i.totalChunks || Math.max(1, Math.ceil((i.size || 0) / CHUNK_PLAIN));
        return acc + Math.max(1, expectedTotal - (i.uploadedChunks || 0));
      }, 0);
  }, [queue]);

  // Summary line text (Requirement 12: Total progress in files and MB, total speed, honest ETA including Telegram pacing)
  const summaryLine = useMemo(() => {
    if (queue.length === 0) return "No uploads in queue";

    const parts: string[] = [];
    const isOngoing = uploadingItems.length > 0 || waitingItems.length > 0;

    if (isOngoing) {
      if (uploadingItems.length > 0) {
        parts.push(
          `Uploading ${uploadingItems.length} of ${queue.length} (${formatBytes(totalBytesUploaded)} of ${formatBytes(totalBytes)})`,
        );
      } else {
        parts.push(
          `${waitingItems.length} waiting of ${queue.length} (${formatBytes(totalBytesUploaded)} of ${formatBytes(totalBytes)})`,
        );
      }
      if (verifiedItems.length > 0) {
        parts.push(`${verifiedItems.length} verified`);
      }
      if (failedItems.length > 0) {
        parts.push(`${failedItems.length} failed`);
      }
      if (currentSpeed > 0) {
        parts.push(formatSpeed(currentSpeed));
      }

      if (uploadingItems.length > 0 || currentSpeed > 0) {
        // Honest ETA including Telegram 3.0s per-chunk pacing floor
        const minPacingSeconds = remainingChunksCount * 3;
        const bytesEta =
          currentSpeed > 0 ? (totalBytes - totalBytesUploaded) / currentSpeed : 0;
        const honestEta = Math.round(Math.max(bytesEta, minPacingSeconds));
        if (honestEta > 0) {
          parts.push(`about ${formatEta(honestEta)} left`);
        }
      }
    } else if (failedItems.length > 0) {
      parts.push(
        `${verifiedItems.length} verified, ${failedItems.length} failed`,
      );
    } else if (cancelledItems.length > 0) {
      parts.push(
        `${verifiedItems.length} verified, ${cancelledItems.length} cancelled`,
      );
    } else {
      parts.push(
        `All ${queue.length} files verified (${formatBytes(totalBytes)})`,
      );
    }

    return parts.join(" • ");
  }, [
    queue.length,
    uploadingItems.length,
    verifiedItems.length,
    failedItems.length,
    waitingItems.length,
    cancelledItems.length,
    totalBytes,
    totalBytesUploaded,
    remainingChunksCount,
    currentSpeed,
  ]);

  // Export report as CSV or JSON
  const handleExportReport = (format: "csv" | "json") => {
    if (format === "csv") {
      const csv = generateCsvReport(queue);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `televault-upload-report-${new Date().toISOString().slice(0, 10)}.csv`;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1000);
    } else {
      const report = queue.map((q) => ({
        id: q.id,
        name: q.name,
        size: q.size,
        status: q.status,
        stage: getPlainStageText(q),
        error: q.error || q.ignoredReason || null,
        technicalError: q.technicalError || null,
        retryCount: q.retryCount || 0,
        failedAt: q.failedAt ? new Date(q.failedAt).toISOString() : null,
        verifiedAt: q.verifiedAt || null,
        verifiedHash: Boolean(q.verifiedAt),
      }));
      const blob = new Blob([JSON.stringify(report, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `televault-upload-report-${new Date().toISOString().slice(0, 10)}.json`;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1000);
    }
  };

  // Close on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-end sm:pt-16 sm:pr-4 bg-black/40 sm:bg-transparent backdrop-blur-xs sm:backdrop-blur-none animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Upload Center"
        tabIndex={-1}
        className="w-full sm:w-[540px] max-w-full h-full sm:h-auto sm:max-h-[85vh] bg-surface text-text-primary rounded-t-3xl sm:rounded-3xl shadow-[0_16px_60px_rgba(0,0,0,0.2),0_4px_16px_rgba(0,0,0,0.08)] border border-divider/40 flex flex-col overflow-hidden animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-150 select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Panel Header */}
        <div className="px-5 pt-4 pb-2 flex items-center justify-between shrink-0 gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-full bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <Icon name="upload" size={18} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold tracking-tight text-text-primary">
                  Upload Center
                </span>
              </div>
              <div className="text-[11px] text-text-secondary truncate max-w-[320px]">
                {summaryLine}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Upload Center"
            className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-hover active:bg-hover transition-colors cursor-pointer shrink-0"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* Cleanup Notice Banner */}
        {cleanupNotice && (
          <div
            className={`px-4 py-2 border-b flex items-center justify-between gap-3 text-xs shrink-0 ${
              cleanupNotice.type === "success"
                ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                : "bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-800 text-red-800 dark:text-red-300"
            }`}
          >
            <div className="flex items-center gap-2 truncate">
              <Icon
                name={
                  cleanupNotice.type === "success" ? "check_circle" : "warning"
                }
                size={15}
                className="shrink-0"
              />
              <span className="truncate">{cleanupNotice.message}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {cleanupNotice.failedUploadId && (
                <button
                  type="button"
                  disabled={cleanupNotice.isRetrying}
                  onClick={() =>
                    uploadManager.retryCleanup(cleanupNotice.failedUploadId!)
                  }
                  className={`px-2 py-0.5 rounded font-medium text-[11px] cursor-pointer flex items-center gap-1 ${
                    cleanupNotice.isRetrying
                      ? "bg-red-400 text-white opacity-70 cursor-not-allowed"
                      : "bg-red-600 text-white hover:bg-red-700"
                  }`}
                >
                  {cleanupNotice.isRetrying ? (
                    <>
                      <Icon name="refresh" size={11} className="animate-spin" />
                      <span>Retrying...</span>
                    </>
                  ) : (
                    "Retry"
                  )}
                </button>
              )}
              {cleanupNotice.unremovableMessageIds &&
                cleanupNotice.unremovableMessageIds.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyToClipboard(
                        cleanupNotice.unremovableMessageIds!.join(", "),
                      );
                      if (ok) {
                        toast.success("Copied message IDs to clipboard");
                      } else {
                        toast.error("Failed to copy message IDs");
                      }
                    }}
                    className="px-2 py-0.5 rounded bg-surface-secondary border border-divider/40 text-text-primary hover:bg-hover text-[11px] cursor-pointer"
                    title="Copy Telegram message IDs"
                  >
                    Copy IDs
                  </button>
                )}
              <button
                type="button"
                onClick={() => {
                  uploadManager.clearCleanupNotice();
                  setCleanupNotice(null);
                }}
                className="p-1 hover:opacity-70 cursor-pointer"
                aria-label="Dismiss notice"
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          </div>
        )}

        {/* Daily limit pause alert banner */}
        {budget.isPaused && (
          <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs flex items-center gap-2 shrink-0">
            <Icon
              name="schedule"
              size={15}
              className="text-amber-500 shrink-0"
            />
            <span>
              Daily limit reached — uploads will continue automatically at 5:30
              AM
            </span>
          </div>
        )}

        {/* Section Tabs (Shown only when counts apply) */}
        {queue.length > 0 && (
          <div className="px-4 pb-2 flex items-center gap-1.5 overflow-x-auto shrink-0 scrollbar-none">
            <button
              type="button"
              onClick={() => setActiveTab("all")}
              className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "all"
                  ? "bg-accent text-white dark:text-[#001D35]"
                  : "bg-surface-secondary/70 text-text-secondary hover:text-text-primary"
              }`}
            >
              All ({queue.length})
            </button>

            {uploadingItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("uploading")}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeTab === "uploading"
                    ? "bg-accent text-white dark:text-[#001D35]"
                    : "bg-surface-secondary/70 text-text-secondary hover:text-text-primary"
                }`}
              >
                Uploading ({uploadingItems.length})
              </button>
            )}

            {waitingItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("waiting")}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeTab === "waiting"
                    ? "bg-accent text-white dark:text-[#001D35]"
                    : "bg-surface-secondary/70 text-text-secondary hover:text-text-primary"
                }`}
              >
                Waiting ({waitingItems.length})
              </button>
            )}

            {failedItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("failed")}
                className={`px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer shrink-0 flex items-center gap-1 ${
                  activeTab === "failed"
                    ? "bg-red-600 text-white"
                    : "bg-red-500/15 text-red-600 dark:text-red-400 hover:bg-red-500/25"
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                FAILED ({failedItems.length})
              </button>
            )}

            {verifiedItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("verified")}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeTab === "verified"
                    ? "bg-emerald-600 text-white"
                    : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20"
                }`}
              >
                Verified ({verifiedItems.length})
              </button>
            )}

            {skippedItems.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("skipped")}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeTab === "skipped"
                    ? "bg-slate-600 text-white"
                    : "bg-surface-secondary/70 text-text-secondary hover:text-text-primary"
                }`}
              >
                Skipped ({skippedItems.length})
              </button>
            )}

            {cancelledItems.length > 0 && (
              <button
                type="button"
                data-testid="tab-cancelled"
                onClick={() => setActiveTab("cancelled")}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  activeTab === "cancelled"
                    ? "bg-stone-600 text-white"
                    : "bg-surface-secondary/70 text-text-secondary hover:text-text-primary"
                }`}
              >
                Cancelled ({cancelledItems.length})
              </button>
            )}
          </div>
        )}

        {/* Search & Bulk Actions Toolbar */}
        {queue.length > 0 && (
          <div className="px-4 py-2 border-b border-divider/15 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            {/* Search Filter */}
            {queue.length > 4 ? (
              <div className="relative flex-1 min-w-[140px] max-w-xs">
                <Icon
                  name="search"
                  size={14}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-secondary"
                />
                <input
                  type="text"
                  placeholder="Filter by name..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-2 py-1 text-xs rounded-lg bg-surface-secondary/50 border border-divider/30 text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
            ) : (
              <div />
            )}

            {/* Applicable Bulk Actions */}
            <div className="flex items-center gap-1.5 ml-auto">
              {failedItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => uploadManager.retryFailed()}
                  className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 cursor-pointer flex items-center gap-1 text-[11px]"
                >
                  <Icon name="refresh" size={13} />
                  <span>Retry all failed</span>
                </button>
              )}

              {uploadingItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => uploadManager.pauseAll()}
                  className="px-2.5 py-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-hover cursor-pointer text-xs font-medium flex items-center gap-1 border border-divider/40 transition-colors"
                >
                  <Icon name="pause" size={13} />
                  <span>Pause all</span>
                </button>
              )}

              {waitingItems.some((w) => w.status === "paused") && (
                <button
                  type="button"
                  onClick={() => uploadManager.resumeAll()}
                  className="px-2.5 py-1 rounded-lg text-accent font-medium hover:bg-accent/10 cursor-pointer text-xs flex items-center gap-1 border border-accent/30 transition-colors"
                >
                  <Icon name="play_arrow" size={13} />
                  <span>Resume all</span>
                </button>
              )}

              {verifiedItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => uploadManager.clearFinished()}
                  className="px-2 py-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-hover cursor-pointer text-[11px]"
                >
                  Clear finished
                </button>
              )}

              {uploadingItems.length > 0 || waitingItems.length > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfirmCancelAll(true)}
                    className="px-2.5 py-1 rounded-lg text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer text-xs font-medium"
                  >
                    Cancel all
                  </button>

                  <Dialog
                    isOpen={confirmCancelAll}
                    onClose={() => setConfirmCancelAll(false)}
                    title="Cancel all uploads?"
                    actions={
                      <>
                        <Button
                          variant="text"
                          onClick={() => setConfirmCancelAll(false)}
                        >
                          Keep uploads
                        </Button>
                        <Button
                          variant="danger"
                          onClick={() => {
                            uploadManager.cancelAll();
                            setConfirmCancelAll(false);
                          }}
                        >
                          Cancel all uploads
                        </Button>
                      </>
                    }
                  >
                    <div className="space-y-2 text-sm">
                      <p className="text-[14px] text-text-primary font-normal leading-relaxed">
                        {uploadingItems.length + waitingItems.length} active{" "}
                        {uploadingItems.length + waitingItems.length === 1
                          ? "upload"
                          : "uploads"}{" "}
                        will be cancelled.
                      </p>
                      <p className="text-xs text-text-secondary/80">
                        This can't be undone.
                      </p>
                    </div>
                  </Dialog>
                </>
              ) : null}

              {/* Export report */}
              <div className="relative group">
                <button
                  type="button"
                  onClick={() => handleExportReport("csv")}
                  title="Export session report"
                  className="p-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-hover cursor-pointer"
                >
                  <Icon name="download" size={15} />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Content List / Empty State */}
        <div className="flex-1 overflow-y-auto p-3 space-y-1">
          {queue.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 px-6 text-center border-2 border-dashed border-divider/30 rounded-2xl bg-surface-secondary/20 space-y-3">
              <div className="w-12 h-12 rounded-full bg-accent/10 flex items-center justify-center text-accent">
                <Icon name="upload" size={24} />
              </div>
              <div className="space-y-1">
                <div className="text-sm font-semibold text-text-primary">
                  No active uploads
                </div>
                <div className="text-xs text-text-secondary max-w-xs leading-relaxed">
                  Drag and drop files or folders here, or click below to upload.
                </div>
              </div>
              {onUploadFiles && (
                <Button
                  size="sm"
                  onClick={() => {
                    onClose();
                    onUploadFiles();
                  }}
                  className="mt-1 px-4 font-medium rounded-full cursor-pointer shadow-xs"
                >
                  Upload files
                </Button>
              )}
            </div>
          ) : filteredQueue.length === 0 ? (
            <div className="py-8 text-center text-xs text-text-secondary">
              No files in this section.
            </div>
          ) : (
            filteredQueue.map((item) => {
              const meta = getFileTypeMeta(
                item.file?.type || "",
                "file",
                item.name,
              );
              const isFailed =
                item.status === "failed" || item.status === "error";
              const isUploading =
                item.status === "uploading" ||
                item.status === "hashing" ||
                item.status === "committing" ||
                item.status === "verifying";
              const isPaused = item.status === "paused";
              const isDetailsOpen = Boolean(expandedDetails[item.id]);

              return (
                <div
                  key={item.id}
                  data-testid="upload-queue-row"
                  className={`px-3.5 py-2.5 rounded-xl transition-colors text-xs ${
                    isFailed
                      ? "bg-red-500/10 text-red-700 dark:text-red-300"
                      : "hover:bg-hover active:bg-hover/80"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {/* Icon */}
                    <div
                      className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                        isFailed
                          ? "bg-red-500/15 text-red-500"
                          : "bg-accent/10 text-accent"
                      }`}
                    >
                      <Icon
                        name={isFailed ? "error" : (meta.icon as any)}
                        size={18}
                      />
                    </div>

                    {/* File Details */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-text-primary truncate">
                          {item.name}
                        </span>
                        <span className="text-[11px] text-text-secondary shrink-0">
                          {formatBytes(item.size)}
                        </span>
                      </div>

                      {/* Stage / Plain English Reason */}
                      <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px]">
                        <span
                          className={`font-medium truncate ${
                            isFailed
                              ? "text-red-600 dark:text-red-400"
                              : item.status === "skipped" ||
                                  item.status === "ignored"
                                ? "text-amber-600 dark:text-amber-400"
                                : "text-text-secondary"
                          }`}
                        >
                          {isFailed
                            ? item.error || "Upload failed"
                            : item.status === "skipped" ||
                                item.status === "ignored"
                              ? item.ignoredReason ||
                                (item.isDuplicate
                                  ? "Already in vault"
                                  : "Skipped")
                              : getPlainStageText(item)}
                        </span>

                        {isUploading && (
                          <span className="text-text-secondary font-normal shrink-0">
                            {item.speed > 0 ? formatSpeed(item.speed) : ""}{" "}
                            {item.etaSeconds
                              ? `• ${formatEta(item.etaSeconds)} left`
                              : ""}
                          </span>
                        )}

                        {isFailed && item.failedAt && (
                          <span className="text-text-secondary text-[10px] shrink-0">
                            {formatTimeAgo(item.failedAt)}
                          </span>
                        )}
                      </div>

                      {/* Diagnostic line for failed preview & Retry button */}
                      {item.previewDiagnostic &&
                        (item.previewStatus === "missing" ||
                          item.previewStatus === "failed") && (
                          <div className="flex items-center justify-between text-[11px] text-amber-600 dark:text-amber-400 font-mono mt-1 pt-0.5 border-t border-divider/20">
                            <span className="truncate">
                              Step: {item.previewDiagnostic.step} ·{" "}
                              {item.previewDiagnostic.error}
                            </span>
                            {item.file && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  uploadManager.retryPreview(item);
                                }}
                                className="ml-2 px-2 py-0.5 rounded bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-text-primary font-sans text-[10px] shrink-0 cursor-pointer shadow-xs"
                              >
                                Retry
                              </button>
                            )}
                          </div>
                        )}

                      {/* Part C.4 Warning: Paused uploads exceeding 48h Telegram limit */}
                      {(isPaused || item.subStatus === "budget_paused") &&
                        item.createdAt &&
                        Date.now() - item.createdAt >= 48 * 3600 * 1000 && (
                          <div className="mt-1.5 text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1.5">
                            <Icon
                              name="warning"
                              size={13}
                              className="shrink-0"
                            />
                            <span>
                              Some pieces can no longer be removed
                              automatically.
                            </span>
                          </div>
                        )}

                      {/* Progress Bar */}
                      {isUploading && (
                        <div className="h-1 w-full rounded-full bg-divider/20 mt-2 overflow-hidden">
                          <div
                            style={{ width: `${item.progress}%` }}
                            className="h-full bg-accent transition-all duration-300 ease-out"
                          />
                        </div>
                      )}
                    </div>

                    {/* Per-file Actions */}
                    <div className="flex items-center gap-1 shrink-0 ml-1">
                      {isUploading && (
                        <button
                          type="button"
                          onClick={() => uploadManager.pause(item.id)}
                          title="Pause upload"
                          className="p-1.5 rounded-lg text-text-secondary hover:text-text-primary hover:bg-hover cursor-pointer"
                        >
                          <Icon name="pause" size={16} />
                        </button>
                      )}

                      {isPaused && (
                        <button
                          type="button"
                          onClick={() => uploadManager.resume(item.id)}
                          title="Resume upload"
                          className="p-1.5 rounded-lg text-accent hover:bg-accent/10 cursor-pointer"
                        >
                          <Icon name="play_arrow" size={16} />
                        </button>
                      )}

                      {isFailed && (
                        <>
                          <button
                            type="button"
                            onClick={() => uploadManager.resume(item.id)}
                            title="Retry file"
                            className="px-2 py-1 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 cursor-pointer text-[11px] flex items-center gap-1"
                          >
                            <Icon name="refresh" size={12} />
                            <span>Retry</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => uploadManager.cancel(item.id)}
                            title="Cancel & clean uploaded pieces from Telegram"
                            className="p-1.5 rounded-lg text-text-secondary hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Icon name="close" size={16} />
                          </button>
                        </>
                      )}

                      {!isFailed &&
                        item.status !== "verified" &&
                        item.status !== "done" &&
                        item.status !== "cancelled" && (
                          <button
                            type="button"
                            onClick={() => uploadManager.cancel(item.id)}
                            title="Cancel upload"
                            className="p-1.5 rounded-lg text-text-secondary hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Icon name="close" size={16} />
                          </button>
                        )}

                      {item.status === "cancelled" && (
                        <button
                          type="button"
                          onClick={() => uploadManager.dismiss(item.id)}
                          title="Dismiss cancelled file"
                          className="p-1 rounded-lg text-text-secondary hover:text-text-primary hover:bg-hover cursor-pointer"
                        >
                          <Icon name="close" size={15} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* FAILED section extra details & technical toggle */}
                  {isFailed && (
                    <div className="mt-2.5 pt-2 border-t border-red-200 dark:border-red-900/40 text-[11px] space-y-1.5">
                      <div className="flex items-center justify-between text-text-secondary">
                        <span>
                          Retried {item.retryCount || 1} time
                          {(item.retryCount || 1) === 1 ? "" : "s"}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedDetails((prev) => ({
                              ...prev,
                              [item.id]: !prev[item.id],
                            }))
                          }
                          className="text-text-secondary hover:text-text-primary underline cursor-pointer text-[10px]"
                        >
                          {isDetailsOpen
                            ? "Hide technical details"
                            : "Show technical details"}
                        </button>
                      </div>

                      {isDetailsOpen && (
                        <div className="p-2 rounded-lg bg-black/10 dark:bg-black/40 font-mono text-[10px] text-text-primary break-all whitespace-pre-wrap select-text">
                          {item.technicalError ||
                            item.error ||
                            "No error details available"}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
