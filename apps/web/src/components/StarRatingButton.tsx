import React, { useState, useEffect } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import {
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuSeparator,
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
      <DropdownMenuRoot open={isOpen} onOpenChange={setIsOpen}>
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
          className="z-[9999] min-w-[175px] bg-neutral-900/95 dark:bg-neutral-900/95 border border-white/15 text-white shadow-2xl backdrop-blur-md rounded-xl p-1.5"
        >
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/50 border-b border-white/10 mb-1 select-none">
            Star Rating
          </div>

          {[5, 4, 3, 2, 1].map((stars) => (
            <DropdownMenuPrimitive.Item
              key={stars}
              onSelect={() => {
                handleSelectRating(stars);
              }}
              className={`relative flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium cursor-pointer outline-none transition-colors select-none ${
                currentRating === stars
                  ? "bg-amber-500/25 text-amber-300 font-semibold focus:bg-amber-500/30 focus:text-amber-200"
                  : "text-white/90 hover:text-white hover:bg-white/15 focus:bg-white/15 focus:text-white data-[highlighted]:bg-white/15 data-[highlighted]:text-white"
              }`}
            >
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-0.5 text-amber-400">
                  {Array.from({ length: stars }).map((_, i) => (
                    <Icon
                      key={i}
                      name="star_filled"
                      size={13}
                      className="text-amber-400 shrink-0"
                    />
                  ))}
                </div>
                <span className="font-medium text-white/95">
                  {stars} {stars === 1 ? "Star" : "Stars"}
                </span>
              </div>
              {currentRating === stars && (
                <Icon
                  name="check"
                  size={14}
                  className="text-amber-400 shrink-0"
                />
              )}
            </DropdownMenuPrimitive.Item>
          ))}

          {isStarred && (
            <>
              <DropdownMenuSeparator className="my-1 border-white/10" />
              <DropdownMenuPrimitive.Item
                onSelect={() => {
                  handleSelectRating(0);
                }}
                className="relative flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-red-400 hover:text-red-300 hover:bg-red-500/20 focus:bg-red-500/20 focus:text-red-300 data-[highlighted]:bg-red-500/20 data-[highlighted]:text-red-300 cursor-pointer outline-none transition-colors select-none font-medium"
              >
                <Icon
                  name="close"
                  size={14}
                  className="text-red-400 shrink-0"
                />
                <span>Remove star</span>
              </DropdownMenuPrimitive.Item>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenuRoot>
    </div>
  );
};
