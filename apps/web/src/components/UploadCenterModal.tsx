// Upload Center Modal & Control Hub (Minimal & Calm UI)

import React, { useState, useEffect } from "react";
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
import {
  uploadManager,
  UploadQueueItem,
  UploadStatus,
} from "../upload/uploader";
import { budgetGuard, BudgetStatus } from "../utils/budgetGuard";
import { formatBytes } from "../utils/folderTree";

interface UploadCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploadFiles?: () => void;
  onOpenCheckFiles?: () => void;
  onOpenReadyToWipe?: () => void;
}

export const UploadCenterModal: React.FC<UploadCenterModalProps> = ({
  isOpen,
  onClose,
  onUploadFiles,
}) => {
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [budget, setBudget] = useState<BudgetStatus>(budgetGuard.getStatus());
  const [filter, setFilter] = useState<UploadStatus | "all">("all");
  const [cleanupNotice, setCleanupNotice] = useState(uploadManager.cleanupNotice);

  useEffect(() => {
    setQueue(uploadManager.getQueue());
    setCleanupNotice(uploadManager.cleanupNotice);
    const unsubsUpload = uploadManager.subscribe((items) => {
      setQueue(items);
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

  const verifiedCount = queue.filter(
    (i) => i.status === "verified" || i.status === "done",
  ).length;
  const uploadingCount = queue.filter(
    (i) =>
      i.status === "uploading" ||
      i.status === "committing" ||
      i.status === "verifying",
  ).length;
  const waitingCount = queue.filter(
    (i) => i.status === "queued" || i.status === "paused",
  ).length;
  const failedCount = queue.filter(
    (i) => i.status === "failed" || i.status === "error",
  ).length;
  const skippedCount = queue.filter((i) => i.status === "skipped").length;
  const ignoredCount = queue.filter((i) => i.status === "ignored").length;

  const totalBytes = queue.reduce((acc, i) => acc + (i.size || 0), 0);
  const uploadedBytes = queue.reduce(
    (acc, i) => acc + (i.bytesUploaded || 0),
    0,
  );
  const currentSpeed = queue.find((i) => i.status === "uploading")?.speed || 0;
  const activeEta = queue.find((i) => i.status === "uploading")?.etaSeconds;

  const filteredQueue =
    filter === "all"
      ? queue
      : queue.filter((i) => {
          if (filter === "verified")
            return i.status === "verified" || i.status === "done";
          if (filter === "failed")
            return i.status === "failed" || i.status === "error";
          if (filter === "uploading")
            return (
              i.status === "uploading" ||
              i.status === "committing" ||
              i.status === "verifying"
            );
          if (filter === "paused")
            return i.status === "paused" || i.status === "queued";
          return i.status === filter;
        });

  const handleExportReport = () => {
    const headers = [
      "ID",
      "File Name",
      "Size (bytes)",
      "Status",
      "SubStatus",
      "Progress %",
      "Error",
      "Verified At",
    ];
    const rows = queue.map((q) => [
      q.id,
      `"${q.name.replace(/"/g, '""')}"`,
      q.size,
      q.status,
      q.subStatus || "",
      q.progress,
      `"${(q.error || q.ignoredReason || "").replace(/"/g, '""')}"`,
      q.verifiedAt || "",
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `televault-upload-session-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isQueueEmpty = queue.length === 0;

  return (
    <DialogRoot
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col p-6 overflow-hidden">
          {/* Header: Clean title, no duplicate migration tool buttons */}
          <DialogHeader className="shrink-0 pb-3 border-b border-divider/20">
            <DialogTitle className="text-lg font-semibold text-text-primary flex items-center justify-between">
              <span className="flex items-center gap-2.5">
                <Icon name="upload" size={22} className="text-accent" />
                Upload Center
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto py-4 space-y-4">
            {cleanupNotice && (
              <div
                className={`p-3 rounded-xl border flex items-center justify-between gap-3 text-xs ${
                  cleanupNotice.type === "success"
                    ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                    : "bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-800 text-red-800 dark:text-red-300"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Icon
                    name={
                      cleanupNotice.type === "success"
                        ? "check_circle"
                        : "warning"
                    }
                    size={16}
                    className="shrink-0"
                  />
                  <span>{cleanupNotice.message}</span>
                </div>
                <div className="flex items-center gap-2">
                  {cleanupNotice.failedUploadId && (
                    <button
                      type="button"
                      onClick={() =>
                        uploadManager.retryCleanup(
                          cleanupNotice.failedUploadId!,
                        )
                      }
                      className="px-2.5 py-1 rounded bg-red-600 text-white font-medium hover:bg-red-700 cursor-pointer text-[11px]"
                    >
                      Retry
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
                    <Icon name="close" size={14} />
                  </button>
                </div>
              </div>
            )}

            {isQueueEmpty ? (
              /* Problem 8: Empty state drop zone / upload button instead of "No items matching current view" */
              <div className="flex flex-col items-center justify-center py-12 px-6 text-center border-2 border-dashed border-divider/40 rounded-2xl bg-surface-secondary/20 space-y-3">
                <div className="w-12 h-12 rounded-full bg-accent/10 flex items-center justify-center text-accent">
                  <Icon name="upload" size={26} />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-text-primary">
                    No active uploads
                  </div>
                  <div className="text-xs text-text-secondary max-w-xs leading-relaxed">
                    Drag and drop photos, videos, or folders here, or click
                    below to select files from your computer.
                  </div>
                </div>
                {onUploadFiles && (
                  <Button
                    size="sm"
                    onClick={() => {
                      onClose();
                      onUploadFiles();
                    }}
                    className="mt-2 px-5 font-medium rounded-full cursor-pointer shadow-xs"
                  >
                    Upload files
                  </Button>
                )}
              </div>
            ) : (
              <>
                {/* Problem 4: Simple progress line instead of 6 big stat cards */}
                <div className="p-3.5 rounded-xl bg-surface-secondary/40 border border-divider/20 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-text-primary font-medium">
                    {uploadingCount > 0 ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse shrink-0" />
                        <span>
                          Uploading {verifiedCount + failedCount + 1} of{" "}
                          {queue.length} • {verifiedCount} verified
                        </span>
                      </>
                    ) : failedCount > 0 ? (
                      <>
                        <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />
                        <span>
                          {verifiedCount} of {queue.length} verified
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span>All {queue.length} files verified</span>
                      </>
                    )}
                    {totalBytes > 0 && uploadingCount > 0 && (
                      <span className="text-text-secondary font-normal">
                        ({formatBytes(uploadedBytes)} of{" "}
                        {formatBytes(totalBytes)})
                      </span>
                    )}
                    {currentSpeed > 0 && (
                      <span className="text-text-secondary font-normal">
                        • {formatBytes(currentSpeed)}/s
                      </span>
                    )}
                    {activeEta !== undefined && activeEta > 0 && (
                      <span className="text-text-secondary font-normal">
                        • {Math.floor(activeEta / 60)}m {activeEta % 60}s left
                      </span>
                    )}
                  </div>

                  {/* Problem 4: Show Failed only when at least 1 failure, in red, with retry button */}
                  {failedCount > 0 && (
                    <div className="flex items-center gap-2">
                      <span className="text-red-500 font-semibold flex items-center gap-1">
                        <Icon name="error" size={14} />
                        {failedCount} failed
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => uploadManager.retryFailed()}
                        className="h-7 text-xs text-red-500 border-red-500/30 hover:bg-red-500/10 cursor-pointer"
                      >
                        Retry failed
                      </Button>
                    </div>
                  )}
                </div>

                {/* Plain sentence explanations for skipped / ignored if present */}
                {(skippedCount > 0 || ignoredCount > 0) && (
                  <div className="space-y-1 px-1 text-[11px] text-text-secondary">
                    {skippedCount > 0 && (
                      <div>
                        Skipped ({skippedCount}): Already safely stored in your
                        vault.
                      </div>
                    )}
                    {ignoredCount > 0 && (
                      <div>
                        Ignored ({ignoredCount}): System temporary or
                        unsupported file.
                      </div>
                    )}
                  </div>
                )}

                {/* Problem 7: Daily Budget - Show only when above 70%, in plain words */}
                {budget.percentageUsed >= 70 && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
                    <Icon name="info" size={16} className="shrink-0" />
                    <span>
                      {budget.isPaused
                        ? "Daily limit reached — uploads will continue automatically at 5:30 AM"
                        : "Daily limit almost reached — uploads will continue automatically at 5:30 AM"}
                    </span>
                  </div>
                )}

                {/* Problem 6: Action toolbar only shown when uploads exist */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => uploadManager.pauseAll()}
                      className="h-8 text-xs cursor-pointer"
                    >
                      <Icon name="pause" size={14} className="mr-1" />
                      Pause all
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => uploadManager.resumeAll()}
                      className="h-8 text-xs cursor-pointer"
                    >
                      <Icon name="play_arrow" size={14} className="mr-1" />
                      Resume
                    </Button>
                    <Button
                      size="sm"
                      variant="text"
                      onClick={() => uploadManager.clearFinished()}
                      className="h-8 text-xs text-text-secondary cursor-pointer"
                    >
                      Clear finished
                    </Button>
                  </div>

                  <div className="flex items-center gap-2">
                    {failedCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setFilter(filter === "failed" ? "all" : "failed")
                        }
                        className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                          filter === "failed"
                            ? "bg-red-500 text-white"
                            : "bg-surface-secondary text-text-secondary hover:text-text-primary"
                        }`}
                      >
                        Failed ({failedCount})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setFilter("all")}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                        filter === "all"
                          ? "bg-text-primary text-surface"
                          : "bg-surface-secondary text-text-secondary hover:text-text-primary"
                      }`}
                    >
                      All ({queue.length})
                    </button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleExportReport}
                      className="h-8 text-xs cursor-pointer"
                    >
                      <Icon name="download" size={14} className="mr-1" />
                      Export report
                    </Button>
                  </div>
                </div>

                {/* Per-File List */}
                <div className="border border-divider/20 rounded-xl divide-y divide-divider/15 overflow-hidden text-xs">
                  {filteredQueue.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 flex items-center justify-between gap-3 hover:bg-hover/50 transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div
                          className="font-medium text-text-primary truncate"
                          title={item.name}
                        >
                          {item.name}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-text-secondary">
                          <span>{formatBytes(item.size)}</span>
                          {item.totalChunks ? (
                            <span>
                              {item.uploadedChunks || 0}/{item.totalChunks}{" "}
                              chunks
                            </span>
                          ) : null}
                          {item.error && (
                            <span className="text-red-500 font-medium">
                              {item.error}
                            </span>
                          )}
                          {item.ignoredReason && (
                            <span className="text-amber-500 font-medium">
                              {item.ignoredReason}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Progress & Status Badges */}
                      <div className="shrink-0 flex items-center gap-2">
                        {item.status === "uploading" ||
                        item.status === "committing" ||
                        item.status === "verifying" ? (
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-text-secondary">
                              {item.progress}%
                            </span>
                            <div className="w-16 h-1.5 bg-divider/40 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-accent transition-all duration-150"
                                style={{ width: `${item.progress}%` }}
                              />
                            </div>
                          </div>
                        ) : null}

                        {/* Preview Status Badge with Retry */}
                        {item.previewStatus === "ready" && (
                          <span
                            data-testid={`preview-status-${item.id}`}
                            className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium text-[11px]"
                          >
                            Preview ready
                          </span>
                        )}
                        {item.previewStatus === "missing" && (
                          <span
                            data-testid={`preview-status-${item.id}`}
                            className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 font-medium text-[11px] flex items-center gap-1"
                          >
                            <span>Preview missing</span>
                            <button
                              type="button"
                              data-testid={`retry-preview-${item.id}`}
                              onClick={() =>
                                uploadManager.retryPreview(item.id)
                              }
                              className="underline font-semibold hover:text-amber-700 dark:hover:text-amber-300 ml-1 cursor-pointer"
                            >
                              Retry
                            </button>
                          </span>
                        )}
                        {item.previewStatus === "failed" && (
                          <span
                            data-testid={`preview-status-${item.id}`}
                            className="px-2 py-0.5 rounded-md bg-red-500/10 text-red-600 dark:text-red-400 font-medium text-[11px] flex items-center gap-1"
                          >
                            <span>Preview failed</span>
                            <button
                              type="button"
                              data-testid={`retry-preview-${item.id}`}
                              onClick={() =>
                                uploadManager.retryPreview(item.id)
                              }
                              className="underline font-semibold hover:text-red-700 dark:hover:text-red-300 ml-1 cursor-pointer"
                            >
                              Retry
                            </button>
                          </span>
                        )}

                        {item.status === "verified" && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
                            Verified
                          </span>
                        )}
                        {item.status === "skipped" && (
                          <span className="px-2 py-0.5 rounded-md bg-gray-500/10 text-text-secondary font-medium">
                            Skipped
                          </span>
                        )}
                        {item.status === "ignored" && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-600 dark:text-amber-400 font-medium">
                            Ignored
                          </span>
                        )}
                        {item.status === "failed" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 text-[11px] text-red-500 border-red-500/30 cursor-pointer"
                            onClick={() => uploadManager.resume(item.id)}
                          >
                            Retry
                          </Button>
                        )}
                        {item.status === "paused" && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 text-[11px] cursor-pointer"
                            onClick={() => uploadManager.resume(item.id)}
                          >
                            Resume
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Problem 5: Removed developer footer text */}
          <DialogFooter className="shrink-0 pt-3 border-t border-divider/20 flex items-center justify-end">
            <Button variant="text" onClick={onClose} className="cursor-pointer">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  );
};
