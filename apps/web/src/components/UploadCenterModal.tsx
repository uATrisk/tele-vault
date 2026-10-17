// Upload Center Modal & Control Hub (Section 10)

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
  items?: UploadQueueItem[];
  onRetryItem?: (id: string) => void;
  onCancelItem?: (id: string) => void;
  onPauseAll?: () => void;
  onResumeAll?: () => void;
  isPaused?: boolean;
  onExportCsv?: () => void;
  onOpenCheckFiles?: () => void;
  onOpenReadyToWipe?: () => void;
}

export const UploadCenterModal: React.FC<UploadCenterModalProps> = ({
  isOpen,
  onClose,
  onOpenCheckFiles,
  onOpenReadyToWipe,
}) => {
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [budget, setBudget] = useState<BudgetStatus>(budgetGuard.getStatus());
  const [filter, setFilter] = useState<UploadStatus | "all">("all");

  useEffect(() => {
    setQueue(uploadManager.getQueue());
    const unsubsUpload = uploadManager.subscribe((items) => {
      setQueue(items);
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

  return (
    <DialogRoot
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogContent className="max-w-4xl max-h-[92vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="shrink-0 pb-3 border-b border-divider/20">
            <DialogTitle className="text-xl font-semibold text-text-primary flex items-center justify-between">
              <span className="flex items-center gap-2.5">
                <Icon name="upload" size={24} className="text-accent" />
                Upload Center
              </span>
              <div className="flex items-center gap-2 text-xs">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onOpenCheckFiles}
                  className="h-8"
                >
                  <Icon
                    name="check_circle"
                    size={15}
                    className="mr-1.5 text-emerald-500"
                  />
                  Check my files
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onOpenReadyToWipe}
                  className="h-8 border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                >
                  <Icon name="verified" size={15} className="mr-1.5" />
                  Ready to wipe
                </Button>
              </div>
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto py-4 space-y-4">
            {/* Top Counters Hub */}
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center select-none">
              <button
                type="button"
                onClick={() => setFilter("verified")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "verified"
                    ? "border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                  {verifiedCount}
                </div>
                <div className="text-xs font-medium">Verified</div>
              </button>

              <button
                type="button"
                onClick={() => setFilter("uploading")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "uploading"
                    ? "border-blue-500 bg-blue-500/10 text-blue-700 dark:text-blue-300"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-blue-600 dark:text-blue-400">
                  {uploadingCount}
                </div>
                <div className="text-xs font-medium">Uploading</div>
              </button>

              <button
                type="button"
                onClick={() => setFilter("paused")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "paused"
                    ? "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-amber-600 dark:text-amber-400">
                  {waitingCount}
                </div>
                <div className="text-xs font-medium">Waiting</div>
              </button>

              <button
                type="button"
                onClick={() => setFilter("failed")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "failed"
                    ? "border-red-500 bg-red-500/10 text-red-700 dark:text-red-300"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-red-600 dark:text-red-400">
                  {failedCount}
                </div>
                <div className="text-xs font-medium">Failed</div>
              </button>

              <button
                type="button"
                onClick={() => setFilter("skipped")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "skipped"
                    ? "border-gray-500 bg-gray-500/10 text-text-primary"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-text-primary">
                  {skippedCount}
                </div>
                <div className="text-xs font-medium">Skipped</div>
              </button>

              <button
                type="button"
                onClick={() => setFilter("ignored")}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  filter === "ignored"
                    ? "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "border-divider/20 bg-surface text-text-secondary"
                }`}
              >
                <div className="text-lg font-bold text-amber-600 dark:text-amber-400">
                  {ignoredCount}
                </div>
                <div className="text-xs font-medium">Ignored</div>
              </button>
            </div>

            {/* Stats Bar (Speed, ETA, Free-tier Daily Budget) */}
            <div className="bg-surface-secondary/50 rounded-xl p-3.5 border border-divider/20 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-4 text-text-secondary font-medium">
                <span>
                  Total Size:{" "}
                  <strong className="text-text-primary">
                    {formatBytes(totalBytes)}
                  </strong>
                </span>
                {currentSpeed > 0 && (
                  <span>
                    Speed:{" "}
                    <strong className="text-text-primary">
                      {formatBytes(currentSpeed)}/s
                    </strong>
                  </span>
                )}
                {activeEta !== undefined && activeEta > 0 && (
                  <span>
                    ETA:{" "}
                    <strong className="text-text-primary">
                      {Math.floor(activeEta / 60)}m {activeEta % 60}s
                    </strong>
                  </span>
                )}
              </div>

              {/* Daily Cloudflare Budget Meter */}
              <div
                className="flex items-center gap-2.5"
                title={`${budget.requestsUsed.toLocaleString()} / ${budget.requestLimit.toLocaleString()} requests · ${budget.writesUsed.toLocaleString()} / ${budget.writesLimit.toLocaleString()} D1 writes`}
              >
                <span className="text-text-secondary font-medium">
                  Daily Budget: {budget.writesUsed.toLocaleString()} /{" "}
                  {budget.writesLimit.toLocaleString()} writes (
                  {budget.percentageUsed}%)
                </span>
                <div className="w-20 h-2 bg-divider/40 rounded-full overflow-hidden">
                  <div
                    className={`h-full ${
                      budget.isPaused ||
                      budget.percentageUsed >=
                        (budget.plan === "paid" ? 95 : 85)
                        ? "bg-red-500"
                        : budget.percentageUsed > 70
                          ? "bg-amber-500"
                          : "bg-emerald-500"
                    }`}
                    style={{
                      width: `${Math.min(100, budget.percentageUsed)}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Action Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => uploadManager.pauseAll()}
                  className="h-8 text-xs"
                >
                  <Icon name="pause" size={14} className="mr-1" />
                  Pause all
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => uploadManager.resumeAll()}
                  className="h-8 text-xs"
                >
                  <Icon name="play_arrow" size={14} className="mr-1" />
                  Resume
                </Button>
                {failedCount > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => uploadManager.retryFailed()}
                    className="h-8 text-xs text-red-500 border-red-500/30"
                  >
                    <Icon name="refresh" size={14} className="mr-1" />
                    Retry failed
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="text"
                  onClick={() => uploadManager.clearFinished()}
                  className="h-8 text-xs text-text-secondary"
                >
                  Clear finished
                </Button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                    filter === "all"
                      ? "bg-text-primary text-surface"
                      : "bg-surface-secondary text-text-secondary"
                  }`}
                >
                  All ({queue.length})
                </button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleExportReport}
                  className="h-8 text-xs"
                >
                  <Icon name="download" size={14} className="mr-1" />
                  Export report
                </Button>
              </div>
            </div>

            {/* Per-File List */}
            <div className="border border-divider/20 rounded-xl divide-y divide-divider/15 overflow-hidden text-xs">
              {filteredQueue.length === 0 ? (
                <div className="p-8 text-center text-text-secondary">
                  No items matching current view.
                </div>
              ) : (
                filteredQueue.map((item) => (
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
                            {item.uploadedChunks || 0}/{item.totalChunks} chunks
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

                    {/* Progress & Status Badge */}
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
                            onClick={() => uploadManager.retryPreview(item.id)}
                            className="underline font-semibold hover:text-amber-700 dark:hover:text-amber-300 ml-1"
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
                            onClick={() => uploadManager.retryPreview(item.id)}
                            className="underline font-semibold hover:text-red-700 dark:hover:text-red-300 ml-1"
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
                          className="h-6 text-[11px] text-red-500 border-red-500/30"
                          onClick={() => uploadManager.resume(item.id)}
                        >
                          Retry
                        </Button>
                      )}
                      {item.status === "paused" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 text-[11px]"
                          onClick={() => uploadManager.resume(item.id)}
                        >
                          Resume
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <DialogFooter className="shrink-0 pt-3 border-t border-divider/20 flex items-center justify-between">
            <div className="text-xs text-text-secondary font-medium">
              Invariants I1-I4: Zero silent drops. State persisted in IndexedDB
              &amp; D1.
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
