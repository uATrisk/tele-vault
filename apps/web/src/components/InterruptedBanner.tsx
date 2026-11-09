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
      className="mx-0 mb-3 bg-surface dark:bg-[#1E1F20] border border-divider/60 rounded-2xl px-4 sm:px-6 py-2.5 flex items-center justify-between gap-3 text-sm shadow-xs shrink-0 animate-in fade-in slide-in-from-top-1 duration-200 z-20"
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-full bg-accent/10 text-accent flex items-center justify-center shrink-0">
          <Icon name="upload" size={16} />
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center sm:gap-2 min-w-0">
          <span className="font-medium text-text-primary text-xs sm:text-sm truncate">
            {interruptedCount} upload{interruptedCount === 1 ? "" : "s"} were
            interrupted
          </span>
          <span className="text-text-secondary text-xs hidden md:inline">
            • Resume where you left off
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleResumeClick}
          disabled={isResuming}
          className="px-3.5 py-1.5 rounded-full bg-accent hover:bg-accent/90 active:bg-accent/80 text-white font-medium text-xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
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
          className="px-3 py-1.5 rounded-full border border-divider/60 text-text-secondary hover:text-text-primary hover:bg-hover text-xs font-medium transition-colors cursor-pointer"
        >
          Upload Center
        </button>

        <button
          type="button"
          onClick={() => setDismissed(true)}
          className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
          aria-label="Dismiss banner"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );
};
