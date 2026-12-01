import React, {
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
} from "react";
import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
} from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { Checkbox } from "./ui/Checkbox";
import { Menu, MenuItemProps } from "./ui/Menu";
import { getFileTypeMeta } from "../utils/fileType";
import { api } from "../api";
import { thumbnailQueue } from "../utils/thumbnailQueue";
import {
  videoThumbnailRepairManager,
  isLivePhotoItem,
  getCompanionItem,
  isVideoItem,
} from "../utils/repairThumbnails";
import { truncateMiddle } from "../lib/utils";
import { StarRatingButton } from "./StarRatingButton";

interface DriveFileCardProps {
  item: ItemManifest;
  allItems?: ItemManifest[];
  thumbKey: CryptoKey | null;
  masterKey?: CryptoKey | null;
  isSelected: boolean;
  onSelect: (e: React.MouseEvent) => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMoveTo: () => void;
  onTrash: () => void;
  onToggleStar: () => void;
  onRate?: (rating: number) => void;
  onOpenDetails: () => void;
  isTrashView?: boolean;
  selectedItemIds?: string[];
  onRestore?: () => void;
  onDeleteForever?: () => void;
}

const DriveFileCardComponent: React.FC<DriveFileCardProps> = ({
  item,
  allItems,
  thumbKey,
  masterKey,
  isSelected,
  selectedItemIds,
  onSelect,
  onOpen,
  onDownload,
  onRename,
  onMoveTo,
  onTrash,
  onToggleStar,
  onRate,
  onOpenDetails,
  isTrashView,
  onRestore,
  onDeleteForever,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [isPlayingLiveMotion, setIsPlayingLiveMotion] = useState(false);
  const [liveVideoUrl, setLiveVideoUrl] = useState<string | null>(null);
  const liveHoverTimerRef = useRef<NodeJS.Timeout | null>(null);
  const liveHoverAbortRef = useRef<AbortController | null>(null);
  const isHoveringRef = useRef(false);

  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const meta = getFileTypeMeta(item.mime, item.kind, item.name);
  const hasVisualThumb = meta.category === "image" || meta.category === "video";
  const isVideo = meta.category === "video" || item.mime.startsWith("video/");
  const isAudio = meta.category === "audio" || item.mime.startsWith("audio/");
  const isTrashed = !!(item.trashed || isTrashView);

  const companionItem = useMemo(() => {
    if (allItems && allItems.length > 0) {
      return getCompanionItem(item, allItems) ?? null;
    }
    return isVideo ? videoThumbnailRepairManager.findCompanion(item.name) ?? null : null;
  }, [item, allItems, isVideo]);

  const isLive = Boolean(companionItem || isLivePhotoItem(item, allItems));

  const blurPlaceholder = useMemo(() => {
    return hasVisualThumb
      ? thumbnailQueue.getBlurPlaceholder(item.id, item.thumbHash)
      : null;
  }, [item.id, item.thumbHash, hasVisualThumb]);

  useEffect(() => {
    setImgError(false);
  }, [item.id]);

  // Decrypt thumbnail if available via prioritized background queue
  useEffect(() => {
    if (!thumbKey || !hasVisualThumb) return;

    if (isVideo && videoThumbnailRepairManager.isRepaired(item.id)) {
      setThumbUrl(videoThumbnailRepairManager.getRepairedUrl(item.id)!);
    }

    const cancel = thumbnailQueue.request(item.id, thumbKey, (url) => {
      if (url) {
        setImgError(false);
        setThumbUrl(url);
      }
    });

    let cancelComp: (() => void) | undefined;
    if (isVideo && companionItem) {
      cancelComp = thumbnailQueue.request(
        companionItem.id,
        thumbKey,
        (compUrl) => {
          if (compUrl) {
            setThumbUrl((curr) => (curr && !imgError ? curr : compUrl));
          }
        },
      );
    }

    let unsubRepair: (() => void) | undefined;
    if (isVideo) {
      unsubRepair = videoThumbnailRepairManager.subscribe(
        item.id,
        (repairedUrl) => {
          if (repairedUrl) {
            setImgError(false);
            setThumbUrl(repairedUrl);
          }
        },
      );
      videoThumbnailRepairManager.queueItem(item, (repairedUrl) => {
        if (repairedUrl) {
          setImgError(false);
          setThumbUrl(repairedUrl);
        }
      });
    }

    return () => {
      cancel();
      if (cancelComp) cancelComp();
      if (unsubRepair) unsubRepair();
    };
  }, [item.id, thumbKey, hasVisualThumb, isVideo, companionItem, imgError]);

  // Target item for Live Photo motion playback
  const liveMotionTarget = useMemo(() => {
    if (isVideo) return item;
    if (companionItem && isVideoItem(companionItem)) return companionItem;
    return null;
  }, [isVideo, item, companionItem]);

  const handleLiveMouseEnter = useCallback(() => {
    if (!masterKey || !isLive || !liveMotionTarget) return;

    isHoveringRef.current = true;
    if (liveHoverTimerRef.current) clearTimeout(liveHoverTimerRef.current);
    liveHoverAbortRef.current?.abort();

    liveHoverTimerRef.current = setTimeout(async () => {
      const ac = new AbortController();
      liveHoverAbortRef.current = ac;
      try {
        const shouldLoadPreview = Boolean(
          liveMotionTarget.preview?.chunks &&
          liveMotionTarget.preview.chunks.length > 0,
        );
        const chunksToLoad = shouldLoadPreview
          ? liveMotionTarget.preview!.chunks
          : liveMotionTarget.chunks;
        if (!chunksToLoad || chunksToLoad.length === 0) return;

        const subkeyLabel = shouldLoadPreview
          ? `file/${liveMotionTarget.id}/preview`
          : `file/${liveMotionTarget.id}`;
        const fileKey = await deriveSubkey(masterKey, subkeyLabel);
        const fileIdBytes = hexToBytes(liveMotionTarget.id);
        const totalChunks = chunksToLoad.length;

        const decryptedChunks = await Promise.all(
          chunksToLoad.map(async (c, idx) => {
            const cipherBytes = await api.downloadChunk(c.fileId, ac.signal);
            return await decryptChunk(
              fileKey,
              fileIdBytes,
              idx,
              totalChunks,
              cipherBytes,
            );
          }),
        );

        if (ac.signal.aborted || !isHoveringRef.current) return;

        const totalBytes = decryptedChunks.reduce(
          (acc, c) => acc + c.byteLength,
          0,
        );
        const fullBuffer = new Uint8Array(totalBytes);
        let offset = 0;
        for (const c of decryptedChunks) {
          fullBuffer.set(c, offset);
          offset += c.byteLength;
        }

        const isChromium =
          typeof navigator !== "undefined" &&
          /Chrome|Chromium|Edg|Brave/i.test(navigator.userAgent);
        const mime = shouldLoadPreview
          ? liveMotionTarget.preview?.mime || "video/mp4"
          : isChromium
            ? "video/mp4"
            : liveMotionTarget.mime || "video/quicktime";
        const blob = new Blob([fullBuffer as BlobPart], { type: mime });
        const objUrl = URL.createObjectURL(blob);
        if (ac.signal.aborted || !isHoveringRef.current) {
          URL.revokeObjectURL(objUrl);
          return;
        }
        setLiveVideoUrl(objUrl);
        setIsPlayingLiveMotion(true);
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          console.debug("Live hover motion playback error:", err);
        }
      }
    }, 250);
  }, [masterKey, isLive, liveMotionTarget]);

  const handleLiveMouseLeave = useCallback(() => {
    isHoveringRef.current = false;
    if (liveHoverTimerRef.current) {
      clearTimeout(liveHoverTimerRef.current);
      liveHoverTimerRef.current = null;
    }
    liveHoverAbortRef.current?.abort();
    liveHoverAbortRef.current = null;
    setIsPlayingLiveMotion(false);
  }, []);

  useEffect(() => {
    return () => {
      if (liveVideoUrl) {
        URL.revokeObjectURL(liveVideoUrl);
      }
    };
  }, [liveVideoUrl]);

  useEffect(() => {
    return () => {
      isHoveringRef.current = false;
      if (liveHoverTimerRef.current) clearTimeout(liveHoverTimerRef.current);
      liveHoverAbortRef.current?.abort();
    };
  }, []);

  const previewLabel = isVideo
    ? "Play preview"
    : isAudio
      ? "Play audio"
      : "Preview";
  const previewIcon = isVideo
    ? ("play_arrow" as const)
    : isAudio
      ? ("audio" as const)
      : ("visibility" as const);
  const downloadLabel =
    item.preview || isVideo ? "Download original" : "Download";

  const menuItems: MenuItemProps[] = isTrashed
    ? [
        { label: previewLabel, icon: previewIcon, onClick: onOpen },
        { label: downloadLabel, icon: "download", onClick: onDownload },
        { label: "Details", icon: "info", onClick: onOpenDetails },
        ...(onRestore
          ? [
              {
                label: "Restore from trash",
                icon: "restore_from_trash" as const,
                onClick: onRestore,
                dividerAbove: true,
              },
            ]
          : []),
        ...(onDeleteForever
          ? [
              {
                label: "Delete permanently",
                icon: "delete_forever" as const,
                danger: true,
                onClick: onDeleteForever,
                dividerAbove: !onRestore,
              },
            ]
          : []),
      ]
    : [
        { label: previewLabel, icon: previewIcon, onClick: onOpen },
        { label: downloadLabel, icon: "download", onClick: onDownload },
        { label: "Rename", icon: "edit", shortcut: "F2", onClick: onRename },
        { label: "Move to", icon: "drive_file_move", onClick: onMoveTo },
        {
          label:
            item.starred || item.favorite
              ? "Remove from starred"
              : "Add to starred",
          icon: item.starred || item.favorite ? "star_filled" : "star",
          onClick: onToggleStar,
          dividerAbove: true,
        },
        { label: "Details", icon: "info", onClick: onOpenDetails },
        {
          label: "Move to trash",
          icon: "trash",
          danger: true,
          onClick: onTrash,
          dividerAbove: true,
        },
      ];

  const handleClick = (e: React.MouseEvent) => {
    // If clicking checkbox, more menu, or an interactive child, let their handler execute
    if (
      (e.target as HTMLElement).closest(
        'button, input, [role="checkbox"], [role="menuitem"]',
      )
    ) {
      return;
    }
    // If holding modifier keys, toggle selection
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      onSelect(e);
      return;
    }
    onOpen();
  };

  return (
    <div
      data-testid="drive-file-card"
      data-filename={item.name}
      data-item-id={item.id}
      draggable
      onDragStart={(e) => {
        const ids =
          isSelected && selectedItemIds && selectedItemIds.length > 0
            ? selectedItemIds
            : [item.id];
        e.dataTransfer.setData(
          "application/json",
          JSON.stringify({ itemIds: ids }),
        );
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={handleClick}
      onDoubleClick={onOpen}
      onMouseEnter={handleLiveMouseEnter}
      onMouseLeave={handleLiveMouseLeave}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(e);
        setIsMenuOpen(true);
      }}
      className={`group relative flex flex-col p-3 rounded-2xl select-none cursor-pointer border transition-all duration-200 ease-out ${
        isSelected
          ? "bg-[#C2E7FF] dark:bg-[#004A77]/40 border-[#0B57D0]/40 dark:border-[#A8C7FA]/40 ring-1 ring-[#0B57D0] dark:ring-[#A8C7FA]"
          : "bg-[#F0F4F9] dark:bg-[#1E1F20] border-transparent hover:bg-[#E9EEF6] dark:hover:bg-[#282A2C] hover:shadow-sm"
      }`}
    >
      {/* 1. Main Preview Area - Google Drive Canvas */}
      <div
        data-canvas="true"
        onClick={(e) => {
          e.stopPropagation();
          onOpen();
        }}
        className="relative w-full aspect-[16/10] bg-[#F8FAFD] dark:bg-[#131314] rounded-xl overflow-hidden flex items-center justify-center border border-black/[0.06] dark:border-white/[0.06] shadow-[inset_0_1px_2px_rgba(0,0,0,0.03)] cursor-pointer mb-2.5"
      >
        {/* Checkbox: absolute top-2 left-2 */}
        <div
          data-selection-checkbox="true"
          className={`absolute top-2 left-2 z-10 transition-all duration-150 ${
            isSelected
              ? "opacity-100 scale-100"
              : "opacity-0 sm:group-hover:opacity-100 scale-90 sm:group-hover:scale-100"
          }`}
          onClick={(e) => {
            e.stopPropagation();
            onSelect({
              isCheckbox: true,
              shiftKey: e.shiftKey,
              ctrlKey: e.ctrlKey,
              metaKey: e.metaKey,
            } as any);
          }}
        >
          <Checkbox
            checked={isSelected}
            onChange={(e) => {
              onSelect({
                isCheckbox: true,
                shiftKey: (e as any)?.shiftKey,
              } as any);
            }}
            ariaLabel={`Select ${item.name}`}
          />
        </div>

        {/* Star Rating on Corner: absolute top-2 right-2 */}
        <div
          className="absolute top-2 right-2 z-10"
          onClick={(e) => e.stopPropagation()}
        >
          <StarRatingButton
            item={item}
            onToggleStar={onToggleStar}
            onRate={onRate}
          />
        </div>

        {isPlayingLiveMotion && liveVideoUrl ? (
          <video
            src={liveVideoUrl}
            autoPlay
            loop
            muted
            playsInline
            className="w-full h-full object-cover"
          />
        ) : thumbUrl && !imgError ? (
          <img
            src={thumbUrl}
            alt={item.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => {
              setImgError(true);
              if (companionItem && thumbKey) {
                thumbnailQueue.request(companionItem.id, thumbKey, (cUrl) => {
                  if (cUrl) {
                    setImgError(false);
                    setThumbUrl(cUrl);
                  }
                });
              }
            }}
            className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-105 pointer-events-none"
          />
        ) : blurPlaceholder && !imgError ? (
          <img
            src={blurPlaceholder}
            alt={item.name}
            aria-hidden="true"
            draggable={false}
            onError={() => setImgError(true)}
            className="w-full h-full object-cover filter blur-[2px] scale-105 opacity-80 pointer-events-none"
          />
        ) : isVideo ? (
          <div className="flex flex-col items-center justify-center w-full h-full bg-gradient-to-br from-[#1e1b4b] to-[#312e81] text-white relative">
            <div className="w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center border border-white/30 shadow">
              <Icon name="play_arrow" size={20} className="text-white ml-0.5" />
            </div>
          </div>
        ) : hasVisualThumb ? (
          <div className="flex flex-col items-center justify-center p-3 w-full h-full bg-card animate-pulse">
            <Icon
              name={meta.icon}
              size={28}
              className={`${meta.color} opacity-40`}
            />
          </div>
        ) : (
          /* Realistic Document Preview Sheet */
          <div className="flex flex-col items-center justify-center p-3 w-full h-full">
            <div className="w-16 h-20 bg-white dark:bg-[#202124] rounded-lg shadow-sm border border-divider/60 flex flex-col items-center justify-center gap-1.5 p-2 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:shadow">
              <Icon name={meta.icon} size={26} className={meta.color} />
              <div className="w-8 h-1 bg-divider/60 rounded-full" />
              <div className="w-5 h-1 bg-divider/40 rounded-full" />
            </div>
          </div>
        )}

        {/* Live Photo badge or Video duration badge */}
        {isLive ? (
          <div
            className={`absolute bottom-2 right-2 flex items-center gap-1 px-2 py-0.5 rounded-full text-white text-[10px] font-medium tracking-wide shadow-sm border transition-all ${
              isPlayingLiveMotion
                ? "bg-amber-500/95 border-amber-300 text-black font-semibold ring-2 ring-amber-400/50 animate-pulse"
                : "bg-black/60 backdrop-blur-md border-white/15 group-hover:border-amber-400/50 group-hover:bg-black/80 group-hover:text-amber-300"
            }`}
            title="Apple Live Photo"
          >
            <Icon
              name="live_photo"
              size={11}
              className={
                isPlayingLiveMotion
                  ? "text-black"
                  : "text-white group-hover:text-amber-300 transition-colors"
              }
            />
            <span>LIVE</span>
          </div>
        ) : meta.category === "video" ? (
          <div className="absolute bottom-2 right-2 flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/75 backdrop-blur-[2px] text-white text-[10px] font-mono shadow-sm">
            <Icon name="play_arrow" size={12} />
            {item.durationMs
              ? `${Math.floor(item.durationMs / 60000)}:${Math.floor(
                  (item.durationMs % 60000) / 1000,
                )
                  .toString()
                  .padStart(2, "0")}`
              : "Video"}
          </div>
        ) : null}
      </div>

      {/* 2. File Name Row (Below Preview) */}
      <div className="flex items-center justify-between h-7 gap-1.5 min-w-0">
        <div className="flex items-center gap-2 overflow-hidden flex-1 min-w-0">
          {/* File Type Icon */}
          <Icon
            name={meta.icon}
            size={18}
            className={`${meta.color} shrink-0`}
          />

          {/* File Name */}
          <span
            title={item.name}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            className={`text-[13px] font-medium truncate tracking-tight cursor-pointer ${
              isSelected
                ? "text-[#001D35] dark:text-[#C2E7FF]"
                : "text-text-primary"
            }`}
          >
            {truncateMiddle(item.name, 28)}
          </span>

          {(item.starred ||
            item.favorite ||
            (item.rating && item.rating > 0)) && (
            <span
              title="Starred"
              className="inline-flex items-center text-amber-500 shrink-0"
            >
              <Icon name="star_filled" size={14} />
            </span>
          )}
        </div>

        {/* Hover ⋮ Menu Button */}
        <button
          ref={menuBtnRef}
          type="button"
          aria-label="File options"
          onClick={(e) => {
            e.stopPropagation();
            setIsMenuOpen(true);
          }}
          className={`p-1 rounded-full text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10 transition-opacity shrink-0 ${
            isMenuOpen || isSelected
              ? "opacity-100"
              : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
          }`}
        >
          <Icon name="more_vert" size={18} />
        </button>
      </div>

      {/* Context Menu */}
      {isMenuOpen && menuBtnRef.current && (
        <Menu
          items={menuItems}
          isOpen={isMenuOpen}
          onClose={() => setIsMenuOpen(false)}
          anchorPoint={{
            x: menuBtnRef.current.getBoundingClientRect().right - 200,
            y: menuBtnRef.current.getBoundingClientRect().bottom + 4,
          }}
        />
      )}
    </div>
  );
};

export const DriveFileCard = React.memo(DriveFileCardComponent);
