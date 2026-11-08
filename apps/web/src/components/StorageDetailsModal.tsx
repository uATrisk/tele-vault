import React from "react";
import {
  DialogRoot,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogPortal,
  DialogOverlay,
} from "./ui/Dialog";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { StorageBreakdown } from "../utils/storageBreakdown";
import { formatBytes } from "../utils/folderTree";

interface StorageDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  breakdown: StorageBreakdown;
  onEmptyTrash?: () => void;
  onOpenCleanup?: () => void;
  duplicatesCount?: number;
}

export const StorageDetailsModal: React.FC<StorageDetailsModalProps> = ({
  isOpen,
  onClose,
  breakdown,
  onEmptyTrash,
  onOpenCleanup,
  duplicatesCount,
}) => {
  const { photos, videos, others, trash, totalUsed } = breakdown;

  // Percentage calculations
  const photoPct = totalUsed > 0 ? (photos.bytes / totalUsed) * 100 : 0;
  const videoPct = totalUsed > 0 ? (videos.bytes / totalUsed) * 100 : 0;
  const otherPct = totalUsed > 0 ? (others.bytes / totalUsed) * 100 : 0;
  const trashPct = totalUsed > 0 ? (trash.bytes / totalUsed) * 100 : 0;

  return (
    <DialogRoot
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogContent className="max-w-md p-6 overflow-hidden">
          <DialogHeader className="pb-3 border-b border-divider/20">
            <DialogTitle className="text-base font-semibold text-text-primary flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Icon name="cloud" size={20} className="text-accent" />
                Storage Details
              </span>
            </DialogTitle>
          </DialogHeader>

          <div className="py-4 space-y-5">
            {/* Headline Total */}
            <div className="text-center space-y-1">
              <div className="text-2xl font-bold tracking-tight text-text-primary">
                {formatBytes(totalUsed)}
              </div>
              <div className="text-xs text-text-secondary font-medium">
                {totalUsed.toLocaleString()} B • Unlimited Telegram Storage
              </div>
              <div className="text-[11px] text-text-secondary/80 pt-1">
                Original files: {formatBytes(breakdown.originalsBytes || 0)} •
                Thumbnails &amp; previews:{" "}
                {formatBytes(breakdown.previewsBytes || 0)}
              </div>
            </div>

            {/* Visual Split Bar */}
            <div className="h-3 w-full rounded-full bg-divider/20 flex overflow-hidden">
              {totalUsed === 0 ? (
                <div className="h-full w-full bg-slate-200 dark:bg-zinc-700" />
              ) : (
                <>
                  {photoPct > 0 && (
                    <div
                      style={{ width: `${photoPct}%` }}
                      className="h-full bg-blue-500 transition-all duration-300"
                      title={`Photos: ${formatBytes(photos.bytes)} (${photoPct.toFixed(1)}%)`}
                    />
                  )}
                  {videoPct > 0 && (
                    <div
                      style={{ width: `${videoPct}%` }}
                      className="h-full bg-purple-500 transition-all duration-300"
                      title={`Videos: ${formatBytes(videos.bytes)} (${videoPct.toFixed(1)}%)`}
                    />
                  )}
                  {otherPct > 0 && (
                    <div
                      style={{ width: `${otherPct}%` }}
                      className="h-full bg-amber-500 transition-all duration-300"
                      title={`Other files: ${formatBytes(others.bytes)} (${otherPct.toFixed(1)}%)`}
                    />
                  )}
                  {trashPct > 0 && (
                    <div
                      style={{ width: `${trashPct}%` }}
                      className="h-full bg-red-500 transition-all duration-300"
                      title={`Trash: ${formatBytes(trash.bytes)} (${trashPct.toFixed(1)}%)`}
                    />
                  )}
                </>
              )}
            </div>

            {/* Category Rows */}
            <div className="space-y-2 text-xs">
              {/* Photos */}
              <div className="p-2.5 rounded-xl bg-surface-secondary/40 border border-divider/20 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0" />
                  <span className="font-medium text-text-primary">Photos</span>
                  {totalUsed > 0 && (
                    <span className="text-[11px] text-text-secondary">
                      ({photoPct.toFixed(1)}%)
                    </span>
                  )}
                </div>
                <div className="text-text-secondary font-medium">
                  {formatBytes(photos.bytes)} • {photos.count} file
                  {photos.count === 1 ? "" : "s"}
                </div>
              </div>

              {/* Videos */}
              <div className="p-2.5 rounded-xl bg-surface-secondary/40 border border-divider/20 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shrink-0" />
                  <span className="font-medium text-text-primary">Videos</span>
                  {totalUsed > 0 && (
                    <span className="text-[11px] text-text-secondary">
                      ({videoPct.toFixed(1)}%)
                    </span>
                  )}
                </div>
                <div className="text-text-secondary font-medium">
                  {formatBytes(videos.bytes)} • {videos.count} file
                  {videos.count === 1 ? "" : "s"}
                </div>
              </div>

              {/* Other files */}
              <div className="p-2.5 rounded-xl bg-surface-secondary/40 border border-divider/20 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                  <span className="font-medium text-text-primary">
                    Other files
                  </span>
                  {totalUsed > 0 && (
                    <span className="text-[11px] text-text-secondary">
                      ({otherPct.toFixed(1)}%)
                    </span>
                  )}
                </div>
                <div className="text-text-secondary font-medium">
                  {formatBytes(others.bytes)} • {others.count} file
                  {others.count === 1 ? "" : "s"}
                </div>
              </div>

              {/* Trash */}
              <div className="p-2.5 rounded-xl bg-surface-secondary/40 border border-divider/20 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                  <span className="font-medium text-text-primary">Trash</span>
                  {totalUsed > 0 && (
                    <span className="text-[11px] text-text-secondary">
                      ({trashPct.toFixed(1)}%)
                    </span>
                  )}
                </div>
                <div className="text-text-secondary font-medium">
                  {formatBytes(trash.bytes)} • {trash.count} file
                  {trash.count === 1 ? "" : "s"}
                </div>
              </div>
            </div>

            {/* Duplicates notice & 1-click review action */}
            {duplicatesCount !== undefined &&
              duplicatesCount > 0 &&
              onOpenCleanup && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-medium">
                    <Icon
                      name="warning"
                      size={16}
                      className="shrink-0 text-amber-500"
                    />
                    <span>
                      {duplicatesCount} duplicate file
                      {duplicatesCount === 1 ? "" : "s"} detected
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onClose();
                      onOpenCleanup();
                    }}
                    className="text-xs h-7 px-2.5 font-medium border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 cursor-pointer shrink-0"
                  >
                    Review duplicates
                  </Button>
                </div>
              )}

            {/* Empty Trash Button if trash is not empty */}
            {trash.count > 0 && onEmptyTrash && (
              <div className="pt-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onEmptyTrash();
                  }}
                  className="w-full text-xs font-semibold py-2 cursor-pointer shadow-xs"
                >
                  <Icon name="delete_forever" size={15} className="mr-1.5" />
                  Empty trash to free {formatBytes(trash.bytes)}
                </Button>
              </div>
            )}
          </div>

          <DialogFooter className="pt-2 border-t border-divider/20">
            <Button
              size="sm"
              variant="outline"
              onClick={onClose}
              className="text-xs cursor-pointer"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  );
};
