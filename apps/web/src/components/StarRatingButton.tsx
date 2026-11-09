import React, { useState, useEffect } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuContent,
} from "./ui/DropdownMenu";

interface StarRatingButtonProps {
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
  const [isOpen, setIsOpen] = useState(false);
  const [optimisticRating, setOptimisticRating] = useState<number | null>(null);
  const [hoverRating, setHoverRating] = useState<number | null>(null);

  // Sync / clear optimistic override when upstream item prop changes
  useEffect(() => {
    setOptimisticRating(null);
  }, [item.starred, item.favorite, item.rating]);

  const effectiveRating =
    optimisticRating !== null
      ? optimisticRating
      : item.rating || (item.starred || item.favorite ? 5 : 0);

  const isStarred = effectiveRating > 0;
  const currentRating = effectiveRating;

  const handleQuickStar = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const nextRating = isStarred ? 0 : 5;
    // 0ms instant micro-feedback
    setOptimisticRating(nextRating);
    if (onRate) {
      onRate(nextRating);
    } else if (onToggleStar) {
      onToggleStar();
    }
  };

  const handleSelectRating = (rating: number) => {
    setIsOpen(false);
    setHoverRating(null);
    // 0ms instant micro-feedback
    setOptimisticRating(rating);
    if (onRate) {
      onRate(rating);
    } else if (onToggleStar) {
      if ((rating > 0 && !isStarred) || (rating === 0 && isStarred)) {
        onToggleStar();
      }
    }
  };

  return (
    <div
      data-interactive-action="true"
      className={`relative inline-flex items-center rounded-full transition-all duration-150 select-none ${
        alwaysVisible
          ? isStarred
            ? "opacity-100 bg-neutral-950/70 text-amber-400 border border-amber-400/30 shadow-xs backdrop-blur-md"
            : "opacity-100 bg-neutral-950/50 hover:bg-neutral-950/80 text-white/80 border border-white/15 backdrop-blur-md shadow-xs hover:scale-105"
          : isStarred
            ? "opacity-100 bg-neutral-950/70 text-amber-400 border border-amber-400/30 shadow-xs backdrop-blur-md"
            : "opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 bg-neutral-950/50 hover:bg-neutral-950/80 text-white/80 border border-white/15 backdrop-blur-md shadow-xs hover:scale-105"
      } ${isOpen ? "!opacity-100 ring-1 ring-amber-400/50" : ""} ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 1-Click Quick Toggle Star */}
      <button
        type="button"
        aria-label={isStarred ? "Remove from starred" : "Add to starred"}
        title={
          isStarred
            ? currentRating > 0
              ? `Starred (${currentRating}★) - Click to unstar`
              : "Starred - Click to unstar"
            : "Click to star (5★)"
        }
        onClick={handleQuickStar}
        className={`flex items-center gap-1 rounded-l-full transition-all active:scale-95 hover:bg-white/15 focus:outline-none cursor-pointer ${
          size === "mini"
            ? isStarred
              ? "py-1 pl-2 pr-1"
              : "py-1 px-2"
            : size === "sm"
              ? "p-1.5 pl-2.5"
              : "p-2 pl-3"
        }`}
      >
        <Icon
          name={isStarred ? "star_filled" : "star"}
          size={size === "mini" ? 14 : size === "sm" ? 16 : 19}
          className={
            isStarred ? "text-amber-400" : "text-white/85 hover:text-amber-300"
          }
        />
        {isStarred && currentRating > 0 && (
          <span
            className={`font-bold font-mono tracking-tight text-amber-300 leading-none ${
              size === "mini" ? "text-[10px]" : "text-xs"
            }`}
          >
            {currentRating}
          </span>
        )}
      </button>

      {/* Dropdown Menu for 1 to 5 Stars */}
      <DropdownMenuRoot
        open={isOpen}
        onOpenChange={(open) => {
          setIsOpen(open);
          if (!open) setHoverRating(null);
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Star rating options"
            title="Choose 1-5 star rating"
            onClick={(e) => e.stopPropagation()}
            className={`rounded-r-full text-white/60 hover:text-white hover:bg-white/15 transition-all focus:outline-none cursor-pointer ${
              size === "mini"
                ? "py-1 pr-1.5 pl-0.5"
                : size === "sm"
                  ? "p-1.5 pr-2 pl-1"
                  : "p-2 pr-2.5 pl-1"
            }`}
          >
            <svg
              className={`transition-transform duration-150 ${
                size === "mini" ? "w-2.5 h-2.5" : "w-3 h-3"
              } ${isOpen ? "rotate-180 text-amber-400" : "text-white/60"}`}
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="z-[9999] min-w-[190px] bg-neutral-900/95 dark:bg-neutral-900/95 border border-white/10 text-white shadow-2xl backdrop-blur-xl rounded-2xl p-2.5 select-none"
        >
          {/* Header row with rating label & live preview */}
          <div className="flex items-center justify-between px-1 pb-2 mb-1.5 border-b border-white/[0.08]">
            <span className="text-[11px] font-semibold text-white/50 uppercase tracking-wider">
              Rating
            </span>
            <span className="text-xs font-medium text-amber-300">
              {hoverRating !== null && hoverRating > 0
                ? `${hoverRating} Star${hoverRating > 1 ? "s" : ""}`
                : currentRating > 0
                  ? `${currentRating} Star${currentRating > 1 ? "s" : ""}`
                  : "Unrated"}
            </span>
          </div>

          {/* Interactive Horizontal 5-Star Row */}
          <div className="flex items-center justify-between gap-1 p-1 bg-white/[0.04] rounded-xl border border-white/[0.06]">
            {[1, 2, 3, 4, 5].map((stars) => {
              const activeCount =
                hoverRating !== null ? hoverRating : currentRating;
              const isFilled = stars <= activeCount;
              return (
                <DropdownMenuPrimitive.Item
                  key={stars}
                  onSelect={() => handleSelectRating(stars)}
                  onMouseEnter={() => setHoverRating(stars)}
                  onMouseLeave={() => setHoverRating(null)}
                  className="p-1.5 rounded-lg transition-transform duration-150 hover:scale-125 focus:scale-125 active:scale-95 cursor-pointer outline-none select-none"
                  aria-label={`Rate ${stars} star${stars > 1 ? "s" : ""}`}
                >
                  <Icon
                    name={isFilled ? "star_filled" : "star"}
                    size={22}
                    className={
                      isFilled
                        ? "text-amber-400 drop-shadow-[0_0_6px_rgba(251,191,36,0.6)]"
                        : "text-white/20 hover:text-amber-300/80 transition-colors"
                    }
                  />
                </DropdownMenuPrimitive.Item>
              );
            })}
          </div>

          {/* Clean Remove Star action */}
          {isStarred && (
            <DropdownMenuPrimitive.Item
              onSelect={() => handleSelectRating(0)}
              className="mt-2 flex items-center justify-center gap-1.5 w-full py-1.5 px-2 rounded-lg text-xs font-medium text-white/60 hover:text-red-400 hover:bg-red-500/10 focus:text-red-400 focus:bg-red-500/10 data-[highlighted]:text-red-400 data-[highlighted]:bg-red-500/10 cursor-pointer outline-none transition-colors select-none"
            >
              <Icon name="close" size={13} className="text-current" />
              <span>Remove star</span>
            </DropdownMenuPrimitive.Item>
          )}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
};
