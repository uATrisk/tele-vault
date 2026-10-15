// Interrupted Uploads Banner (Section 4 & 10)

import React, { useState, useEffect } from "react";
import { Icon } from "./ui/Icon";
import { uploadManager, UploadQueueItem } from "../upload/uploader";

interface InterruptedBannerProps {
  onOpenUploadCenter: () => void;
  onOpenFolderPicker?: () => void;
}

export const InterruptedBanner: React.FC<InterruptedBannerProps> = ({
  onOpenUploadCenter,
  onOpenFolderPicker,
}) => {
  const [interruptedCount, setInterruptedCount] = useState(0);
  const [hasStoredHandles, setHasStoredHandles] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    // Check initial interrupted jobs from IDB
    uploadManager.loadInterruptedJobs().then((jobs) => {
      setInterruptedCount(jobs.length);
    });

    const unsubscribe = uploadManager.subscribe((items: UploadQueueItem[]) => {
      const pausedOrFailed = items.filter(
        (i) => (i.status === "paused" || i.status === "failed") && !i.file,
      );
      setInterruptedCount(pausedOrFailed.length);
      setHasStoredHandles(pausedOrFailed.some((i) => Boolean(i.fileHandle)));
    });

    return unsubscribe;
  }, []);

  if (dismissed || interruptedCount === 0) return null;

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
      className="bg-amber-500/10 dark:bg-amber-400/10 border-b border-amber-500/30 px-4 py-2.5 flex items-center justify-between gap-3 text-sm animate-in fade-in slide-in-from-top-1 duration-200 z-20"
    >
      <div className="flex items-center gap-2.5 text-amber-800 dark:text-amber-200 min-w-0">
        <Icon
          name="warning"
          size={18}
          className="text-amber-600 dark:text-amber-400 shrink-0"
        />
        <span className="font-medium truncate">
          {interruptedCount} upload{interruptedCount === 1 ? "" : "s"} were
          interrupted. Resume?
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleResumeClick}
          disabled={isResuming}
          className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 active:bg-amber-800 text-white font-medium text-xs shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          {isResuming ? (
            <Icon name="refresh" size={13} className="animate-spin" />
          ) : (
            <Icon name="upload" size={13} />
          )}
          {hasStoredHandles ? "Resume (1-click)" : "Select Folder to Resume"}
        </button>

        <button
          type="button"
          onClick={onOpenUploadCenter}
          className="px-2.5 py-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.1] text-text-primary text-xs font-medium transition-colors cursor-pointer"
        >
          Upload Center
        </button>

        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-black/[0.05] cursor-pointer"
          aria-label="Dismiss banner"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );
};
