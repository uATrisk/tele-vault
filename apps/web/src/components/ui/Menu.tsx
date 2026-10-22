import React, { useEffect, useRef, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import { Icon, IconName } from "./Icon";

export interface MenuItemProps {
  label: string;
  icon?: IconName;
  iconColor?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  dividerAbove?: boolean;
  rightElement?: React.ReactNode;
  closeOnClick?: boolean;
}

export interface MenuProps {
  items: MenuItemProps[];
  isOpen: boolean;
  onClose: () => void;
  anchorPoint?: { x: number; y: number } | null;
  className?: string;
  headerContent?: React.ReactNode;
}

export const Menu: React.FC<MenuProps> = ({
  items,
  isOpen,
  onClose,
  anchorPoint,
  className = "",
  headerContent,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 640;
  });

  // Track window resize to detect mobile viewport vs desktop
  useEffect(() => {
    if (typeof window === "undefined") return;
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 640);
    };
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // Keyboard navigation & outside click handling
  useEffect(() => {
    if (!isOpen) return;

    // Auto-focus first non-disabled item on open
    const focusTimer = setTimeout(() => {
      const firstActive = items.findIndex((i) => !i.disabled);
      if (firstActive !== -1 && itemRefs.current[firstActive]) {
        itemRefs.current[firstActive]?.focus();
      }
    }, 50);

    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      const activeIndices = items
        .map((item, idx) => (!item.disabled ? idx : -1))
        .filter((idx) => idx !== -1);

      if (activeIndices.length === 0) return;

      const currentFocused = itemRefs.current.findIndex(
        (el) => el === document.activeElement,
      );

      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (currentFocused === -1) {
          itemRefs.current[activeIndices[0]]?.focus();
        } else {
          const currentPos = activeIndices.indexOf(currentFocused);
          const nextPos = (currentPos + 1) % activeIndices.length;
          itemRefs.current[activeIndices[nextPos]]?.focus();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (currentFocused === -1) {
          itemRefs.current[activeIndices[activeIndices.length - 1]]?.focus();
        } else {
          const currentPos = activeIndices.indexOf(currentFocused);
          const prevPos =
            (currentPos - 1 + activeIndices.length) % activeIndices.length;
          itemRefs.current[activeIndices[prevPos]]?.focus();
        }
      } else if (e.key === "Home") {
        e.preventDefault();
        itemRefs.current[activeIndices[0]]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        itemRefs.current[activeIndices[activeIndices.length - 1]]?.focus();
      } else if (e.key === "Tab") {
        // Trap tab navigation inside menu
        e.preventDefault();
        if (e.shiftKey) {
          const currentPos = activeIndices.indexOf(currentFocused);
          const prevPos =
            currentPos <= 0 ? activeIndices.length - 1 : currentPos - 1;
          itemRefs.current[activeIndices[prevPos]]?.focus();
        } else {
          const currentPos = activeIndices.indexOf(currentFocused);
          const nextPos = (currentPos + 1) % activeIndices.length;
          itemRefs.current[activeIndices[nextPos]]?.focus();
        }
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose, items]);

  if (!isOpen) return null;

  // Render Mobile Bottom Sheet
  if (isMobile) {
    const mobileSheet = (
      <div className="fixed inset-0 z-50 flex flex-col justify-end">
        {/* Backdrop overlay */}
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-xs animate-in fade-in-0 duration-200 motion-reduce:animate-none"
          onClick={onClose}
          aria-hidden="true"
        />

        {/* Bottom Sheet Drawer */}
        <div
          ref={menuRef}
          role="menu"
          tabIndex={-1}
          className={`relative z-10 w-full max-h-[85vh] bg-surface dark:bg-[#1E1F20] text-text-primary rounded-t-3xl shadow-[0_-8px_32px_rgba(0,0,0,0.25)] border-t border-divider/40 p-4 pb-8 space-y-1 overflow-y-auto animate-in slide-in-from-bottom duration-200 motion-reduce:animate-none ${className}`}
        >
          {/* Drag pill indicator */}
          <div className="w-10 h-1 rounded-full bg-divider/60 mx-auto mb-3 shrink-0" />

          {headerContent}

          {items.map((item, idx) => (
            <React.Fragment key={idx}>
              {item.dividerAbove && (
                <div className="my-2 mx-1 border-t border-divider/30" />
              )}
              <button
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  if (item.disabled) return;
                  item.onClick?.();
                  if (item.closeOnClick !== false) {
                    onClose();
                  }
                }}
                className={`w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-left transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                  item.disabled
                    ? "opacity-40 cursor-not-allowed"
                    : item.danger
                      ? "text-red-600 dark:text-red-400 hover:bg-red-500/10 active:bg-red-500/15 focus:bg-red-500/10 focus-visible:ring-red-500/30"
                      : "text-text-primary hover:bg-hover active:bg-hover/80 focus:bg-hover"
                }`}
              >
                {item.icon && (
                  <span
                    className={`w-6 h-6 flex items-center justify-center shrink-0 ${
                      item.iconColor ||
                      (item.danger ? "text-red-500" : "text-text-secondary")
                    }`}
                  >
                    <Icon name={item.icon} size={20} />
                  </span>
                )}
                <span className="flex-1 truncate">{item.label}</span>
                {item.shortcut && (
                  <kbd className="ml-auto pl-2 text-xs font-mono tracking-tight text-text-secondary/70 bg-divider/20 px-1.5 py-0.5 rounded border border-divider/30">
                    {item.shortcut}
                  </kbd>
                )}
                {item.rightElement && (
                  <span className="shrink-0 flex items-center">
                    {item.rightElement}
                  </span>
                )}
              </button>
            </React.Fragment>
          ))}
        </div>
      </div>
    );

    return typeof document !== "undefined"
      ? createPortal(mobileSheet, document.body)
      : mobileSheet;
  }

  // Desktop Menu: compute bounds & position
  let style: React.CSSProperties = {};
  if (anchorPoint) {
    const estimatedHeight = items.length * 42 + (headerContent ? 70 : 20);
    const estimatedWidth = 230;

    let x = Math.min(
      Math.max(8, anchorPoint.x),
      window.innerWidth - estimatedWidth - 16,
    );
    let y = anchorPoint.y;

    // Flip upward if overflowing bottom
    if (y + estimatedHeight > window.innerHeight - 16) {
      y = Math.max(8, window.innerHeight - estimatedHeight - 16);
    }

    style = {
      position: "fixed",
      left: `${x}px`,
      top: `${y}px`,
    };
  }

  const desktopMenu = (
    <div
      ref={menuRef}
      style={style}
      role="menu"
      tabIndex={-1}
      className={`z-50 min-w-[220px] p-2 bg-surface/98 dark:bg-[#1E1F20]/98 backdrop-blur-md text-text-primary rounded-2xl shadow-[0_12px_40px_rgba(0,0,0,0.14),0_2px_10px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_40px_rgba(0,0,0,0.55),0_2px_10px_rgba(0,0,0,0.3)] border border-divider/40 select-none outline-none animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none motion-reduce:transition-none ${className}`}
    >
      {headerContent}
      {items.map((item, idx) => (
        <React.Fragment key={idx}>
          {item.dividerAbove && (
            <div className="my-1.5 mx-1 border-t border-divider/30" />
          )}
          <button
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={(e) => {
              e.stopPropagation();
              if (item.disabled) return;
              item.onClick?.();
              if (item.closeOnClick !== false) {
                onClose();
              }
            }}
            className={`w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-left transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              item.disabled
                ? "opacity-40 cursor-not-allowed"
                : item.danger
                  ? "text-red-600 dark:text-red-400 hover:bg-red-500/10 active:bg-red-500/15 focus:bg-red-500/10 focus-visible:ring-red-500/30"
                  : "text-text-primary hover:bg-hover active:bg-hover/80 focus:bg-hover"
            }`}
          >
            {item.icon && (
              <span
                className={`w-5 h-5 flex items-center justify-center shrink-0 ${
                  item.iconColor ||
                  (item.danger ? "text-red-500" : "text-text-secondary")
                }`}
              >
                <Icon name={item.icon} size={18} />
              </span>
            )}
            <span className="flex-1 truncate">{item.label}</span>
            {item.shortcut && (
              <kbd className="ml-auto pl-2 text-[11px] font-mono tracking-tight text-text-secondary/70 bg-divider/20 px-1.5 py-0.5 rounded border border-divider/30">
                {item.shortcut}
              </kbd>
            )}
            {item.rightElement && (
              <span className="shrink-0 flex items-center">
                {item.rightElement}
              </span>
            )}
          </button>
        </React.Fragment>
      ))}
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(desktopMenu, document.body)
    : desktopMenu;
};
