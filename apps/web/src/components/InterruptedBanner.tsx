// Interrupted Uploads Banner (Section 4 & 10)

import React, { useState, useEffect } from "react";
import { Icon } from "./ui/Icon";
import { uploadManager, UploadQueueItem } from "../upload/uploader";

interface InterruptedBannerProps {
  onOpenUploadCenter: () => void;
  onOpenFolderPicker?: () => void;
}

const DISMISS_KEY = "tv_dismissed_interrupted";

function isAnyUploadActive(items: UploadQueueItem[]): boolean {
  return items.some(
    (i) =>
      i.status === "uploading" ||
      i.status === "hashing" ||
      i.status === "committing" ||
      i.status === "verifying",
  );
}

export const InterruptedBanner: React.FC<InterruptedBannerProps> = ({
  onOpenUploadCenter,
  onOpenFolderPicker,
}) => {
  const [interruptedCount, setInterruptedCount] = useState(0);
  const [hasStoredHandles, setHasStoredHandles] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === "true";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    // Check initial interrupted jobs from IDB only if not active
    uploadManager.loadInterruptedJobs().then((jobs) => {
      const currentQueue = uploadManager.getQueue();
      if (!isAnyUploadActive(currentQueue)) {
        setInterruptedCount(jobs.length);
      }
    });

    const unsubscribe = uploadManager.subscribe((items: UploadQueueItem[]) => {
      // Do not display interrupted warning while uploads are actively running
      if (isAnyUploadActive(items)) {
        setInterruptedCount(0);
        return;
      }

      const pausedOrFailed = items.filter(
        (i) => (i.status === "paused" || i.status === "failed") && !i.file,
      );
      setInterruptedCount(pausedOrFailed.length);
      setHasStoredHandles(pausedOrFailed.some((i) => Boolean(i.fileHandle)));
    });

    return unsubscribe;
  }, []);

  if (dismissed || interruptedCount === 0) return null;

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, "true");
    } catch {}
  };

  const handleResumeClick = async () => {
    setIsResuming(true);
    try {
      if (hasStoredHandles) {
        await uploadManager.resumeWithStoredHandles();
      } else {
        onOpenFolderPicker?.();
      }
    } finally {
      setIsResuming(false);
    }
  };

  return (
    <div
      role="alert"
      className="w-full bg-amber-500/10 dark:bg-amber-950/30 border-b border-amber-500/20 px-4 sm:px-6 py-2 flex items-center justify-between gap-3 text-xs shrink-0 z-20 animate-in fade-in slide-in-from-top-1 duration-200"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
          <Icon name="upload" size={14} />
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0">
          <span className="font-medium text-amber-900 dark:text-amber-200 truncate">
            {interruptedCount === 1
              ? "1 upload was interrupted"
              : `${interruptedCount} uploads were interrupted`}
          </span>
          <span className="text-amber-800/70 dark:text-amber-300/60 hidden md:inline">
            • Resume where you left off
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleResumeClick}
          disabled={isResuming}
          className="px-3 py-1 rounded-full bg-accent hover:bg-accent/90 active:bg-accent/80 text-white font-medium text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
        >
          {isResuming ? (
            <Icon name="refresh" size={13} className="animate-spin" />
          ) : (
            <Icon name="upload" size={13} />
          )}
          <span>
            {hasStoredHandles ? "Resume (1-click)" : "Select Folder to Resume"}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenUploadCenter}
          className="px-2.5 py-1 rounded-full border border-divider/50 text-text-secondary hover:text-text-primary hover:bg-hover text-xs font-medium transition-colors cursor-pointer"
        >
          Upload Center
        </button>

        <button
          type="button"
          onClick={handleDismiss}
          className="p-1 rounded-full text-text-secondary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
          aria-label="Dismiss banner"
        >
          <Icon name="close" size={15} />
        </button>
      </div>
    </div>
  );
};
