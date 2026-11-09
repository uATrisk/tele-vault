import React, { useState, useEffect } from "react";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";

export interface StarRatingButtonProps {
  item: ItemManifest;
  onToggleStar?: () => void;
  onRate?: (rating: number) => void;
  className?: string;
  size?: "mini" | "sm" | "md";
  alwaysVisible?: boolean;
}

export const StarRatingButton: React.FC<StarRatingButtonProps> = ({
  item,
  onToggleStar,
  onRate,
  className = "",
  size = "mini",
  alwaysVisible = false,
}) => {
  const [optimisticStarred, setOptimisticStarred] = useState<boolean | null>(
    null,
  );

  // Sync / clear optimistic override when upstream item prop changes
  useEffect(() => {
    setOptimisticStarred(null);
  }, [item.starred, item.favorite, item.rating]);

  const isStarred =
    optimisticStarred !== null
      ? optimisticStarred
      : Boolean(
          item.starred || item.favorite || (item.rating && item.rating > 0),
        );

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const next = !isStarred;
    // 0ms instant micro-feedback
    setOptimisticStarred(next);
    if (onRate) {
      onRate(next ? 5 : 0);
    } else if (onToggleStar) {
      onToggleStar();
    }
  };

  // Determine appearance based on size / surface
  if (size === "md") {
    // Toolbar / lightbox button (e.g. DrivePreview)
    return (
      <button
        type="button"
        data-interactive-action="true"
        aria-label={isStarred ? "Remove from starred" : "Add to starred"}
        title={isStarred ? "Starred (click to unstar)" : "Add to starred"}
        onClick={handleToggle}
        className={`w-9 h-9 rounded-full flex items-center justify-center transition-all duration-150 active:scale-90 cursor-pointer ${
          isStarred
            ? "text-amber-400 hover:text-amber-300 hover:bg-white/10"
            : "text-white/80 hover:text-amber-300 hover:bg-white/10"
        } ${className}`}
      >
        <Icon
          name={isStarred ? "star_filled" : "star"}
          size={18}
          className={isStarred ? "text-amber-400" : "text-white/80"}
        />
      </button>
    );
  }

  if (size === "sm") {
    // Table row button (e.g. DriveListView)
    return (
      <button
        type="button"
        data-interactive-action="true"
        aria-label={isStarred ? "Remove from starred" : "Add to starred"}
        title={isStarred ? "Starred (click to unstar)" : "Add to starred"}
        onClick={handleToggle}
        className={`p-1.5 rounded-full transition-all duration-150 active:scale-90 cursor-pointer ${
          isStarred
            ? "text-amber-400 hover:bg-hover"
            : "text-text-secondary/70 hover:text-amber-400 hover:bg-hover"
        } ${className}`}
      >
        <Icon name={isStarred ? "star_filled" : "star"} size={16} />
      </button>
    );
  }

  // "mini" default: Photo Grid & File Cards (e.g. TimelinePhotoCard, DriveFileCard)
  return (
    <button
      type="button"
      data-interactive-action="true"
      aria-label={isStarred ? "Remove from starred" : "Add to starred"}
      title={isStarred ? "Starred (click to unstar)" : "Star this item"}
      onClick={handleToggle}
      className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center transition-all duration-150 active:scale-90 cursor-pointer select-none ${
        alwaysVisible || isStarred
          ? "opacity-100 bg-black/45 backdrop-blur-md text-amber-400 border border-amber-400/30 shadow-xs hover:scale-105 hover:bg-black/60"
          : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 bg-black/40 hover:bg-black/65 backdrop-blur-md text-white/85 hover:text-amber-300 shadow-xs hover:scale-105"
      } ${className}`}
    >
      <Icon
        name={isStarred ? "star_filled" : "star"}
        size={15}
        className={isStarred ? "text-amber-400" : "text-white/90"}
      />
    </button>
  );
};
