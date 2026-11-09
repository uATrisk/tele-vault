import React, { useState, useEffect } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuContent,
} from "./ui/DropdownMenu";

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
  const [isOpen, setIsOpen] = useState(false);
  const [optimisticRating, setOptimisticRating] = useState<number | null>(null);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [isButtonHovered, setIsButtonHovered] = useState(false);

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

  // Only show the dropdown chevron when actively hovering the star button or when menu is open!
  const showDropdownArrow = isButtonHovered || isOpen;

  const iconSize = size === "md" ? 18 : size === "sm" ? 16 : 15;
  const starPadding =
    size === "md"
      ? showDropdownArrow
        ? "py-1.5 pl-2.5 pr-1"
        : "p-2"
      : size === "sm"
        ? showDropdownArrow
          ? "py-1 pl-2 pr-0.5"
          : "p-1.5"
        : showDropdownArrow
          ? "py-1 pl-2 pr-0.5"
          : isStarred && currentRating > 0 && currentRating < 5
            ? "py-1 px-2"
            : "p-1.5";

  return (
    <div
      data-interactive-action="true"
      onMouseEnter={() => setIsButtonHovered(true)}
      onMouseLeave={() => setIsButtonHovered(false)}
      className={`group/star relative inline-flex items-center rounded-full transition-all duration-150 select-none ${
        size === "md"
          ? "hover:bg-white/10 text-white/90"
          : size === "sm"
            ? isStarred
              ? "text-amber-400 hover:bg-hover"
              : "text-text-secondary/70 hover:text-amber-400 hover:bg-hover"
            : alwaysVisible || isStarred
              ? "opacity-100 bg-black/45 backdrop-blur-md text-amber-400 border border-amber-400/30 shadow-xs"
              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 bg-black/40 hover:bg-black/60 text-white/85 hover:text-amber-300 backdrop-blur-md shadow-xs"
      } ${isOpen ? "!opacity-100 ring-1 ring-amber-400/50" : ""} ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 1-Click Star Toggle Button */}
      <button
        type="button"
        aria-label={isStarred ? "Remove from starred" : "Add to starred"}
        title={
          isStarred
            ? currentRating > 0 && currentRating < 5
              ? `Starred (${currentRating}★) - Click to unstar`
              : "Starred - Click to unstar"
            : "Star this item"
        }
        onClick={handleQuickStar}
        className={`flex items-center gap-1 rounded-full transition-all active:scale-90 cursor-pointer ${starPadding}`}
      >
        <Icon
          name={isStarred ? "star_filled" : "star"}
          size={iconSize}
          className={
            isStarred ? "text-amber-400" : "text-white/90 hover:text-amber-300"
          }
        />
        {isStarred && currentRating > 0 && currentRating < 5 && (
          <span className="text-[11px] font-bold font-mono tracking-tight text-amber-300 leading-none">
            {currentRating}
          </span>
        )}
      </button>

      {/* Dropdown Menu Trigger: ONLY visible when hovering the star button or open! */}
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
            title="Choose rating"
            onClick={(e) => e.stopPropagation()}
            className={`transition-all duration-150 overflow-hidden flex items-center justify-center cursor-pointer text-white/60 hover:text-amber-300 focus:outline-none ${
              showDropdownArrow
                ? "max-w-[18px] opacity-100 pr-1.5 pl-0.5 py-1"
                : "max-w-0 opacity-0 p-0 pointer-events-none"
            }`}
          >
            <svg
              className={`w-2.5 h-2.5 transition-transform duration-150 ${
                isOpen ? "rotate-180 text-amber-400" : "text-white/70"
              }`}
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

        {/* Minimal 5-Star Capsule Pill Popover (No AI slop, no nested cards, no labels) */}
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="z-[9999] bg-neutral-950/95 dark:bg-neutral-950/95 border border-white/15 text-white shadow-2xl backdrop-blur-xl rounded-full px-2 py-1 flex items-center gap-0.5 select-none animate-in fade-in zoom-in-95 duration-150"
        >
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
                className="p-1 rounded-full transition-transform duration-100 hover:scale-125 focus:scale-125 active:scale-95 cursor-pointer outline-none"
                aria-label={`Rate ${stars} star${stars > 1 ? "s" : ""}`}
              >
                <Icon
                  name={isFilled ? "star_filled" : "star"}
                  size={18}
                  className={
                    isFilled
                      ? "text-amber-400 drop-shadow-[0_0_5px_rgba(251,191,36,0.6)]"
                      : "text-white/25 hover:text-amber-300/80 transition-colors"
                  }
                />
              </DropdownMenuPrimitive.Item>
            );
          })}
          {isStarred && (
            <>
              <div className="w-[1px] h-3.5 bg-white/20 mx-0.5" />
              <DropdownMenuPrimitive.Item
                onSelect={() => handleSelectRating(0)}
                className="p-1 rounded-full text-white/50 hover:text-red-400 hover:bg-white/10 transition-colors cursor-pointer outline-none"
                aria-label="Remove star"
                title="Remove star"
              >
                <Icon name="close" size={13} />
              </DropdownMenuPrimitive.Item>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
};
