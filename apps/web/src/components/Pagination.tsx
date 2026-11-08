import React from "react";
import { Icon } from "./ui/Icon";

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  className?: string;
}

export const Pagination: React.FC<PaginationProps> = ({
  currentPage,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  className = "",
}) => {
  if (totalItems <= 0) return null;

  const isAll = pageSize >= 10000;
  const startItem = isAll ? 1 : (currentPage - 1) * pageSize + 1;
  const endItem = isAll
    ? totalItems
    : Math.min(currentPage * pageSize, totalItems);

  // Generate page numbers with ellipses
  const getPageNumbers = () => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }

    const pages: (number | string)[] = [];
    if (currentPage <= 4) {
      for (let i = 1; i <= 5; i++) pages.push(i);
      pages.push("...");
      pages.push(totalPages);
    } else if (currentPage >= totalPages - 3) {
      pages.push(1);
      pages.push("...");
      for (let i = totalPages - 4; i <= totalPages; i++) pages.push(i);
    } else {
      pages.push(1);
      pages.push("...");
      for (let i = currentPage - 1; i <= currentPage + 1; i++) pages.push(i);
      pages.push("...");
      pages.push(totalPages);
    }
    return pages;
  };

  return (
    <div
      className={`flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 bg-surface/80 dark:bg-[#1E1F20]/80 backdrop-blur-md rounded-2xl border border-divider/40 text-xs shadow-sm select-none ${className}`}
      role="navigation"
      aria-label="Pagination"
    >
      {/* 1. Item Count Summary */}
      <div className="text-text-secondary font-mono text-[11px] tracking-tight">
        Showing{" "}
        <span className="font-semibold text-text-primary">{startItem}</span>–
        <span className="font-semibold text-text-primary">{endItem}</span> of{" "}
        <span className="font-semibold text-text-primary">{totalItems}</span>{" "}
        items
      </div>

      {/* 2. Page Navigation Buttons (Only if > 1 page) */}
      {!isAll && totalPages > 1 && (
        <div className="flex items-center gap-1">
          {/* Previous Button */}
          <button
            type="button"
            aria-label="Previous page"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(currentPage - 1)}
            className="p-1.5 rounded-lg border border-divider/40 text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Icon name="chevron_left" size={16} />
          </button>

          {/* Page Numbers on Desktop */}
          <div className="hidden sm:flex items-center gap-1">
            {getPageNumbers().map((p, idx) =>
              p === "..." ? (
                <span
                  key={`dots-${idx}`}
                  className="px-1.5 text-text-secondary/60"
                >
                  …
                </span>
              ) : (
                <button
                  key={`page-${p}`}
                  type="button"
                  aria-current={p === currentPage ? "page" : undefined}
                  onClick={() => onPageChange(p as number)}
                  className={`min-w-[28px] h-7 px-2 rounded-lg font-mono text-xs transition-colors ${
                    p === currentPage
                      ? "bg-accent text-white font-semibold shadow-sm"
                      : "text-text-secondary hover:text-text-primary hover:bg-hover"
                  }`}
                >
                  {p}
                </button>
              ),
            )}
          </div>

          {/* Mobile Current Page Indicator */}
          <span className="sm:hidden px-2 text-text-secondary font-mono text-xs">
            {currentPage} / {totalPages}
          </span>

          {/* Next Button */}
          <button
            type="button"
            aria-label="Next page"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(currentPage + 1)}
            className="p-1.5 rounded-lg border border-divider/40 text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Icon name="chevron_right" size={16} />
          </button>
        </div>
      )}

      {/* 3. Items Per Page Selector */}
      <div className="flex items-center gap-1.5 text-[11px] text-text-secondary">
        <span className="hidden sm:inline">Per page:</span>
        <div className="inline-flex items-center rounded-lg bg-surface-variant/50 p-0.5 border border-divider/30 font-mono">
          {[25, 50, 100].map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => onPageSizeChange(size)}
              className={`px-2 py-0.5 rounded-md transition-all font-medium ${
                pageSize === size && !isAll
                  ? "bg-surface text-text-primary shadow-xs font-semibold"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              {size}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onPageSizeChange(10000)}
            className={`px-2 py-0.5 rounded-md transition-all font-medium ${
              isAll
                ? "bg-surface text-text-primary shadow-xs font-semibold"
                : "text-text-secondary hover:text-text-primary"
            }`}
          >
            All
          </button>
        </div>
      </div>
    </div>
  );
};
