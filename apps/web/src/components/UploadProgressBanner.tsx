import React, { useRef, useEffect, useState } from "react";
import { uploadManager, UploadQueueItem } from "../upload/uploader";
import { Icon } from "./ui/Icon";
import { formatBytes } from "../utils/folderTree";

interface UploadProgressBannerProps {
  queue?: UploadQueueItem[];
  onOpenUploadCenter: () => void;
}

function formatEta(seconds?: number): string {
  if (!seconds || seconds <= 0 || !isFinite(seconds)) return "";
  if (seconds < 60) return `~${Math.round(seconds)}s remaining`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) return `~${mins}m ${secs}s remaining`;
  const hours = Math.floor(mins / 60);
  return `~${hours}h ${mins % 60}m remaining`;
}

function formatSpeed(bytesPerSec?: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return "";
  return `${formatBytes(bytesPerSec)}/s`;
}

const UploadProgressBannerComponent: React.FC<UploadProgressBannerProps> = ({
  queue: propQueue,
  onOpenUploadCenter,
}) => {
  const [liveQueue, setLiveQueue] = useState<UploadQueueItem[]>(() =>
    propQueue ?? uploadManager.getQueue(),
  );

  useEffect(() => {
    if (propQueue !== undefined) {
      setLiveQueue(propQueue);
      return;
    }

    let lastUpdate = 0;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    setLiveQueue(uploadManager.getQueue());
    const unsubscribe = uploadManager.subscribe((q) => {
      const now = Date.now();
      const isIdleOrTerminal =
        q.length === 0 ||
        q.every(
          (item) =>
            item.status === "verified" ||
            item.status === "failed" ||
            item.status === "error" ||
            item.status === "cancelled" ||
            item.status === "skipped",
        );
      if (isIdleOrTerminal || now - lastUpdate >= 200) {
        lastUpdate = now;
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        setLiveQueue(q);
      } else if (!pendingTimer) {
        pendingTimer = setTimeout(() => {
          lastUpdate = Date.now();
          pendingTimer = null;
          setLiveQueue(uploadManager.getQueue());
        }, 200);
      }
    });

    return () => {
      unsubscribe();
      if (pendingTimer) {
        clearTimeout(pendingTimer);
      }
    };
  }, [propQueue]);

  const queue = propQueue ?? liveQueue;
  const failedItems = queue.filter(
    (q) => q.status === "failed" || q.status === "error",
  );
  const inProgressItems = queue.filter(
    (q) =>
      q.status === "uploading" ||
      q.status === "hashing" ||
      q.status === "committing" ||
      q.status === "verifying" ||
      q.status === "queued",
  );

  const failedCount = failedItems.length;
  const inProgressCount = inProgressItems.length;

  const totalBytes = inProgressItems.reduce((acc, q) => acc + (q.size || 0), 0);
  const uploadedBytes = inProgressItems.reduce(
    (acc, q) => acc + (q.bytesUploaded || 0),
    0,
  );
  const overallPct =
    totalBytes > 0
      ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100))
      : 0;

  const lastProgressRef = useRef<{ bytes: number; timestamp: number }>({
    bytes: 0,
    timestamp: Date.now(),
  });
  const [smoothedSpeed, setSmoothedSpeed] = useState<number>(0);

  useEffect(() => {
    if (inProgressCount === 0) {
      lastProgressRef.current = { bytes: 0, timestamp: Date.now() };
      setSmoothedSpeed(0);
      return;
    }
    const now = Date.now();
    const dt = (now - lastProgressRef.current.timestamp) / 1000;
    if (dt >= 0.5) {
      const dBytes = uploadedBytes - lastProgressRef.current.bytes;
      if (dBytes > 0) {
        const instantSpeed = dBytes / dt;
        setSmoothedSpeed((prev) =>
          prev === 0 ? instantSpeed : prev * 0.7 + instantSpeed * 0.3,
        );
      }
      lastProgressRef.current = { bytes: uploadedBytes, timestamp: now };
    }
  }, [uploadedBytes, inProgressCount]);

  // Hidden when nothing is uploading and nothing has failed
  if (failedCount === 0 && inProgressCount === 0) {
    return null;
  }

  // Case 1: Failure present -> turns red with failure message
  if (failedCount > 0) {
    return (
      <div
        onClick={onOpenUploadCenter}
        role="button"
        tabIndex={0}
        aria-label="View failed uploads in Upload Center"
        className="w-full bg-red-500/10 dark:bg-red-950/40 border-b border-red-500/30 px-4 py-1.5 flex items-center justify-between text-xs text-red-700 dark:text-red-400 cursor-pointer select-none hover:bg-red-500/15 transition-colors z-20 shrink-0"
      >
        <div className="flex items-center gap-2 font-medium">
          <Icon name="error" size={15} className="text-red-500 shrink-0" />
          <span>
            {failedCount} upload{failedCount === 1 ? "" : "s"} failed
          </span>
          <span className="text-red-600/70 dark:text-red-400/70 hidden sm:inline">
            — Click to review and retry in Upload Center
          </span>
        </div>
        <div className="flex items-center gap-1 font-semibold text-[11px] underline">
          <span>Review</span>
          <Icon name="chevron_right" size={14} />
        </div>
      </div>
    );
  }

  // Case 2: Uploading -> quiet, thin total-upload progress line

  const currentSpeed = inProgressItems.reduce(
    (acc, q) => acc + (q.speed || 0),
    0,
  );
  const effectiveSpeed = currentSpeed > 0 ? currentSpeed : smoothedSpeed;
  const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
  const activeEta =
    effectiveSpeed > 0
      ? Math.round(remainingBytes / effectiveSpeed)
      : undefined;

  return (
    <div
      onClick={onOpenUploadCenter}
      role="button"
      tabIndex={0}
      aria-label="View active uploads in Upload Center"
      className="w-full bg-surface-secondary/40 border-b border-divider/20 relative cursor-pointer select-none hover:bg-surface-secondary/60 transition-colors z-20 shrink-0"
    >
      <div className="px-4 py-1.5 flex items-center justify-between text-xs text-text-secondary font-medium">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-accent animate-pulse shrink-0" />
          <span className="text-text-primary">
            Uploading {inProgressCount} file{inProgressCount === 1 ? "" : "s"} —{" "}
            {overallPct}%
          </span>
          {effectiveSpeed > 0 && (
            <span className="hidden sm:inline text-text-secondary font-mono text-[11px]">
              • {formatSpeed(effectiveSpeed)}
            </span>
          )}
          {activeEta && activeEta > 0 && (
            <span className="hidden md:inline text-text-secondary font-normal">
              • {formatEta(activeEta)}
            </span>
          )}
        </div>
        <div className="text-[11px] text-accent font-medium flex items-center gap-1">
          <span>Upload Center</span>
          <Icon name="chevron_right" size={14} />
        </div>
      </div>

      {/* Thin 2px progress bar */}
      <div className="h-0.5 w-full bg-divider/20 overflow-hidden">
        <div
          style={{ width: `${overallPct}%` }}
          className="h-full bg-accent transition-all duration-300 ease-out"
        />
      </div>
    </div>
  );
};

export const UploadProgressBanner = React.memo(UploadProgressBannerComponent);
