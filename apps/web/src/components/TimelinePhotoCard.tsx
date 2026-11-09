import React, { useState, useEffect, useMemo } from "react";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { StarRatingButton } from "./StarRatingButton";
import { thumbnailQueue } from "../utils/thumbnailQueue";
import {
  videoThumbnailRepairManager,
  isVideoItem,
  isLivePhotoItem,
  getCompanionItem,
} from "../utils/repairThumbnails";

export interface TimelinePhotoCardProps {
  item: ItemManifest;
  companionItem?: ItemManifest;
  isLive?: boolean;
  allLibraryItems?: ItemManifest[];
  thumbKey: CryptoKey | null;
  isSelected: boolean;
  isSelectionActive?: boolean;
  onItemClick: (item: ItemManifest) => void;
  onContextMenu: (e: React.MouseEvent, item: ItemManifest) => void;
  onToggleSelect: (id: string, e: React.MouseEvent) => void;
  onToggleStarItem?: (item: ItemManifest) => void;
  onRateItem?: (item: ItemManifest, rating: number) => void;
  activeLiveHoverId: string | null;
  liveHoverUrl?: string;
  onMouseEnterLive: (item: ItemManifest) => void;
  onMouseLeaveLive: () => void;
}

export const TimelinePhotoCard: React.FC<TimelinePhotoCardProps> = React.memo(
  ({
    item,
    companionItem: companionProp,
    isLive: isLiveProp,
    allLibraryItems,
    thumbKey,
    isSelected,
    isSelectionActive,
    onItemClick,
    onContextMenu,
    onToggleSelect,
    onToggleStarItem,
    onRateItem,
    activeLiveHoverId,
    liveHoverUrl,
    onMouseEnterLive,
    onMouseLeaveLive,
  }) => {
    const isVideo = isVideoItem(item);
    const companionItem = useMemo(() => {
      if (companionProp !== undefined) return companionProp;
      return allLibraryItems ? getCompanionItem(item, allLibraryItems) : undefined;
    }, [companionProp, item, allLibraryItems]);

    const isLive = Boolean(
      isLiveProp !== undefined
        ? isLiveProp
        : companionItem || (allLibraryItems && isLivePhotoItem(item, allLibraryItems)),
    );

    // 1. Instant ThumbHash blur placeholder
    const blurPlaceholder = useMemo(() => {
      return thumbnailQueue.getBlurPlaceholder(item.id, item.thumbHash);
    }, [item.id, item.thumbHash]);

    // 2. Synchronous cached URL if already in memory
    const [thumbUrl, setThumbUrl] = useState<string | null>(() => {
      if (videoThumbnailRepairManager.isRepaired(item.id)) {
        return videoThumbnailRepairManager.getRepairedUrl(item.id) || null;
      }
      const memCached = thumbnailQueue.getCachedUrl(item.id);
      if (memCached) return memCached;
      if (companionItem) {
        const compCached = thumbnailQueue.getCachedUrl(companionItem.id);
        if (compCached) return compCached;
      }
      return null;
    });

    // 3. Request thumbnail via thumbnailQueue with companion and video repair support
    useEffect(() => {
      if (!thumbKey) return;

      // Check if video is already repaired
      if (isVideo && videoThumbnailRepairManager.isRepaired(item.id)) {
        setThumbUrl(videoThumbnailRepairManager.getRepairedUrl(item.id)!);
        return;
      }

      // Subscribe to video repair updates if video
      const unsubRepair = isVideo
        ? videoThumbnailRepairManager.subscribe(item.id, (repairedUrl) => {
            if (repairedUrl) setThumbUrl(repairedUrl);
          })
        : undefined;

      // Request primary thumbnail
      const cancel = thumbnailQueue.request(item.id, thumbKey, (url) => {
        if (url) setThumbUrl(url);
      });

      // If Live Photo video with companion photo, request companion thumbnail as well
      let cancelComp: (() => void) | undefined;
      if (isVideo && companionItem) {
        cancelComp = thumbnailQueue.request(
          companionItem.id,
          thumbKey,
          (compUrl) => {
            if (compUrl) {
              setThumbUrl((curr) => curr || compUrl);
            }
          },
        );
      }

      return () => {
        cancel();
        cancelComp?.();
        unsubRepair?.();
      };
    }, [item.id, thumbKey, isVideo, companionItem]);

    return (
      <div
        role="button"
        tabIndex={0}
        data-filename={item.name}
        data-item-id={item.id}
        onClick={(e) => {
          if (e.shiftKey || e.metaKey || e.ctrlKey) {
            e.stopPropagation();
            onToggleSelect(item.id, e);
          } else {
            onItemClick(item);
          }
        }}
        onContextMenu={(e) => onContextMenu(e, item)}
        onMouseEnter={() => {
          if (isLive) onMouseEnterLive(item);
        }}
        onMouseLeave={() => {
          if (isLive) onMouseLeaveLive();
        }}
        className={`group relative aspect-square rounded-lg overflow-hidden bg-card cursor-pointer border-2 transition-all duration-150 ${
          isSelected
            ? "border-accent shadow-md"
            : "border-transparent hover:border-divider"
        }`}
      >
        {/* Hidden text for screen readers & Playwright accessibility tests */}
        <span className="sr-only">{item.name}</span>

        {/* Checkbox overlay on hover / active selection */}
        <button
          type="button"
          data-selection-checkbox="true"
          aria-label={`Select ${item.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(item.id, e);
          }}
          className={`absolute top-2 left-2 z-10 p-1 rounded-full transition-opacity ${
            isSelected || isSelectionActive
              ? "opacity-100 text-accent bg-surface shadow"
              : "opacity-0 group-hover:opacity-100 text-white bg-black/40 hover:bg-black/60"
          }`}
        >
          <Icon
            name={isSelected ? "check_circle" : ("circle" as any)}
            size={20}
          />
        </button>

        {/* Star Rating on Corner */}
        <div
          className="absolute top-2 right-2 z-10"
          onClick={(e) => e.stopPropagation()}
        >
          <StarRatingButton
            item={item}
            onToggleStar={() => onToggleStarItem?.(item)}
            onRate={(rating) => onRateItem?.(item, rating)}
          />
        </div>

        {/* Image / Video thumbnail or Live motion loop on hover */}
        {activeLiveHoverId === item.id && liveHoverUrl ? (
          <video
            src={liveHoverUrl}
            autoPlay
            loop
            muted
            playsInline
            className="w-full h-full object-cover"
          />
        ) : thumbUrl ? (
          <img
            src={thumbUrl}
            alt={item.name}
            loading="lazy"
            draggable={false}
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105 pointer-events-none"
          />
        ) : blurPlaceholder ? (
          <img
            src={blurPlaceholder}
            alt={item.name}
            draggable={false}
            className="w-full h-full object-cover filter blur-[2px] scale-105 opacity-80 pointer-events-none"
          />
        ) : isVideo ? (
          <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#1e1b4b] to-[#312e81] text-white relative">
            <div className="w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center border border-white/30 shadow">
              <Icon name="play_arrow" size={20} className="text-white ml-0.5" />
            </div>
          </div>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center bg-surface-secondary/40 animate-pulse text-text-secondary/60">
            <Icon name="image" size={28} className="opacity-40" />
          </div>
        )}

        {/* Live Photo badge or Video duration badge - clean & anchored at bottom-right */}
        {isLive ? (
          <div
            className={`absolute bottom-2 right-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full backdrop-blur-md text-[10px] font-medium tracking-wide shadow-sm pointer-events-none border transition-all ${
              activeLiveHoverId === item.id
                ? "bg-amber-400 text-black border-amber-300 scale-105 font-semibold"
                : "bg-black/60 text-white border-white/15"
            }`}
            title="Apple Live Photo"
          >
            <Icon
              name="live_photo"
              size={11}
              className={
                activeLiveHoverId === item.id
                  ? "animate-spin text-black"
                  : "text-white"
              }
            />
            <span>LIVE</span>
          </div>
        ) : isVideo ? (
          <div className="absolute bottom-2 right-2 z-10 flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-mono pointer-events-none shadow-sm">
            <Icon name="play_arrow" size={11} />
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
    );
  },
);
TimelinePhotoCard.displayName = "TimelinePhotoCard";
