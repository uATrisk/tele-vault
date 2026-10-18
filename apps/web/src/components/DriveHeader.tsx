import React, { useRef, useEffect, useState } from "react";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Tooltip } from "./ui/Tooltip";
import { BrandLogo } from "./ui/BrandLogo";
import { ThemeSwitch } from "./ui/ThemeSwitch";
import { FilterCategory, FilterModified } from "./DriveFilterChips";
import { uploadManager, UploadQueueItem } from "../upload/uploader";

export type SettingsTabName = "general" | "wipe_check" | "doctor" | "storage" | "passphrase";

interface DriveHeaderProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  categoryFilter?: FilterCategory;
  onCategoryFilterChange?: (cat: FilterCategory) => void;
  modifiedFilter?: FilterModified;
  onModifiedFilterChange?: (mod: FilterModified) => void;
  onOpenSettings: (tab?: SettingsTabName) => void;
  onLock: () => void;
  onLogout: () => void;
  currentTheme: "light" | "dark" | "system";
  onThemeChange: (theme: "light" | "dark" | "system") => void;
  onToggleSidebar?: () => void;
  onOpenUploadCenter?: () => void;
  onOpenCheckFiles?: () => void;
  onOpenReadyToWipe?: () => void;
  uploadQueue?: UploadQueueItem[];
}

export const DriveHeader: React.FC<DriveHeaderProps> = ({
  searchQuery,
  onSearchChange,
  categoryFilter = "all",
  onCategoryFilterChange,
  modifiedFilter = "all",
  onModifiedFilterChange,
  onOpenSettings,
  onLock,
  onLogout,
  currentTheme,
  onThemeChange,
  onToggleSidebar,
  onOpenUploadCenter,
  onOpenCheckFiles,
  onOpenReadyToWipe,
  uploadQueue,
}) => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const avatarButtonRef = useRef<HTMLButtonElement>(null);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [isSearchOptionsOpen, setIsSearchOptionsOpen] = useState(false);

  // Upload progress tracking for header button (Part B)
  const [queue, setQueue] = useState<UploadQueueItem[]>(uploadQueue || []);

  useEffect(() => {
    if (uploadQueue) {
      setQueue(uploadQueue);
    } else {
      const unsub = uploadManager.subscribe((q: UploadQueueItem[]) => setQueue(q));
      return unsub;
    }
  }, [uploadQueue]);

  const failedCount = queue.filter(
    (q) => q.status === "failed" || q.status === "error",
  ).length;

  const inProgressItems = queue.filter(
    (q) =>
      q.status === "uploading" ||
      q.status === "hashing" ||
      q.status === "committing" ||
      q.status === "verifying" ||
      q.status === "queued",
  );
  const isUploading = inProgressItems.length > 0;
  const remainingCount = inProgressItems.length;

  const totalBytes = inProgressItems.reduce((acc, q) => acc + (q.size || 0), 0);
  const uploadedBytes = inProgressItems.reduce(
    (acc, q) => acc + (q.bytesUploaded || 0),
    0,
  );
  const uploadPct =
    totalBytes > 0
      ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100))
      : 0;

  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (uploadPct / 100) * circumference;

  const [showFinishedCheck, setShowFinishedCheck] = useState(false);
  const wasUploadingRef = useRef(false);

  useEffect(() => {
    if (wasUploadingRef.current && !isUploading && failedCount === 0) {
      setShowFinishedCheck(true);
      const timer = setTimeout(() => setShowFinishedCheck(false), 3000);
      return () => clearTimeout(timer);
    }
    wasUploadingRef.current = isUploading;
  }, [isUploading, failedCount]);

  // Keyboard shortcut '/' focuses search box
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Close search options popover when clicking outside
  useEffect(() => {
    if (!isSearchOptionsOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setIsSearchOptionsOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isSearchOptionsOpen]);

  const accountItemsRef = useRef<(HTMLButtonElement | HTMLDivElement | null)[]>([]);
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 640;
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const checkMobile = () => setIsMobile(window.innerWidth < 640);
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // Close account menu popover when clicking outside or pressing Escape, plus keyboard navigation
  useEffect(() => {
    if (!isAccountMenuOpen) return;

    // Focus first actionable item on open
    const focusTimer = setTimeout(() => {
      accountItemsRef.current[0]?.focus();
    }, 50);

    const handleOutside = (e: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(e.target as Node) &&
        avatarButtonRef.current &&
        !avatarButtonRef.current.contains(e.target as Node)
      ) {
        setIsAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsAccountMenuOpen(false);
        avatarButtonRef.current?.focus();
        return;
      }

      const actionable = accountItemsRef.current.filter(Boolean) as (HTMLButtonElement | HTMLDivElement)[];
      if (actionable.length === 0) return;

      const currentIdx = actionable.findIndex((el) => el === document.activeElement);

      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (currentIdx === -1) {
          actionable[0]?.focus();
        } else {
          actionable[(currentIdx + 1) % actionable.length]?.focus();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (currentIdx === -1) {
          actionable[actionable.length - 1]?.focus();
        } else {
          actionable[(currentIdx - 1 + actionable.length) % actionable.length]?.focus();
        }
      } else if (e.key === "Home") {
        e.preventDefault();
        actionable[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        actionable[actionable.length - 1]?.focus();
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isAccountMenuOpen]);

  const hasActiveFilters =
    categoryFilter !== "all" ||
    modifiedFilter !== "all" ||
    Boolean(searchQuery.trim());

  const handleResetFilters = () => {
    onCategoryFilterChange?.("all");
    onModifiedFilterChange?.("all");
    onSearchChange("");
  };

  const isDark =
    currentTheme === "dark" ||
    (currentTheme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <header className="h-16 px-4 flex items-center justify-between gap-4 bg-page select-none shrink-0 border-b border-divider/20 sm:border-none relative z-30">
      {/* Left: Hamburger (mobile), Google Drive-styled logo + TeleVault wordmark */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 sm:min-w-[240px] shrink-0">
        {onToggleSidebar && (
          <IconButton
            size="md"
            aria-label="Navigation menu"
            onClick={onToggleSidebar}
            className="md:hidden"
          >
            <Icon name="menu" size={20} />
          </IconButton>
        )}
        <div
          className="flex items-center gap-2.5 cursor-pointer select-none group"
          onClick={() => (window.location.hash = "#/drive")}
        >
          <BrandLogo
            size={32}
            className="transition-transform duration-200 group-hover:scale-105"
          />
          <span className="text-[22px] font-normal tracking-tight text-[#444746] dark:text-[#E3E3E3] hidden sm:inline">
            TeleVault
          </span>
        </div>
      </div>

      {/* Center: Google Drive Search Pill */}
      <div
        ref={searchContainerRef}
        className="flex-1 max-w-[720px] min-w-[120px] relative"
      >
        <div className="relative flex items-center w-full h-12 rounded-full bg-[#E9EEF6] dark:bg-[#282A2C] focus-within:bg-white dark:focus-within:bg-[#1E1F20] focus-within:shadow-[0_1px_3px_0_rgba(60,64,67,0.3),0_4px_8px_3px_rgba(60,64,67,0.15)] transition-all duration-200 ease-out px-4">
          <Icon
            name="search"
            size={20}
            className="text-[#444746] dark:text-[#C4C7C5] shrink-0 mr-3"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search in TeleVault"
            className="w-full bg-transparent text-[15px] text-text-primary placeholder:text-text-secondary/70 focus:outline-none"
          />

          {searchQuery && (
            <IconButton
              size="sm"
              aria-label="Clear search"
              onClick={() => onSearchChange("")}
              className="text-text-secondary hover:text-text-primary shrink-0 mr-1"
            >
              <Icon name="close" size={18} />
            </IconButton>
          )}

          <Tooltip text="Search options">
            <IconButton
              size="sm"
              aria-label="Search filters"
              onClick={() => setIsSearchOptionsOpen((prev) => !prev)}
              className={`shrink-0 ml-1 transition-colors ${
                categoryFilter !== "all" || modifiedFilter !== "all"
                  ? "text-accent bg-accent/15 hover:bg-accent/25"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Icon name="tune" size={18} />
            </IconButton>
          </Tooltip>
        </div>

        {/* Google Drive-style Search Options Popover */}
        {isSearchOptionsOpen && (
          <div className="absolute top-full left-0 right-0 mt-2 p-5 bg-surface rounded-2xl shadow-dialog border border-divider/40 text-text-primary text-sm z-50 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-divider/30 mb-4">
              <span className="font-semibold text-text-primary">
                Search options
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="text-xs text-accent hover:underline font-medium"
                >
                  Reset all
                </button>
              )}
            </div>

            {/* Type Filter */}
            <div className="space-y-2 mb-4">
              <label className="block text-xs font-medium text-text-secondary">
                Type
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: "all" as FilterCategory, label: "Any type" },
                  { id: "images" as FilterCategory, label: "Photos & images" },
                  { id: "videos" as FilterCategory, label: "Videos" },
                  { id: "pdfs" as FilterCategory, label: "PDFs" },
                  { id: "docs" as FilterCategory, label: "Documents" },
                  { id: "audio" as FilterCategory, label: "Audio" },
                  { id: "archives" as FilterCategory, label: "Archives" },
                  { id: "folders" as FilterCategory, label: "Folders" },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onCategoryFilterChange?.(t.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      categoryFilter === t.id
                        ? "bg-selected text-text-on-selected font-semibold shadow-xs"
                        : "bg-card text-text-secondary hover:bg-hover hover:text-text-primary"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Date Modified Filter */}
            <div className="space-y-2 mb-4">
              <label className="block text-xs font-medium text-text-secondary">
                Date modified
              </label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: "all" as FilterModified, label: "Any time" },
                  { id: "today" as FilterModified, label: "Today" },
                  { id: "7days" as FilterModified, label: "Last 7 days" },
                  { id: "30days" as FilterModified, label: "Last 30 days" },
                  { id: "this_year" as FilterModified, label: "This year" },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onModifiedFilterChange?.(m.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      modifiedFilter === m.id
                        ? "bg-selected text-text-on-selected font-semibold shadow-xs"
                        : "bg-card text-text-secondary hover:bg-hover hover:text-text-primary"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Words / Item name */}
            <div className="space-y-1.5 mb-5">
              <label className="block text-xs font-medium text-text-secondary">
                Item name contains
              </label>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search by name or extension"
                className="w-full bg-card border border-divider/40 rounded-lg px-3 py-2 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-divider/30">
              <button
                type="button"
                onClick={() => setIsSearchOptionsOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-text-secondary hover:bg-hover hover:text-text-primary"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsSearchOptionsOpen(false);
                  searchInputRef.current?.focus();
                }}
                className="px-5 py-2 rounded-lg text-xs font-semibold bg-accent text-white hover:opacity-90 shadow-sm"
              >
                Apply Filters
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Right: Upload Center Button & Account Profile */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 justify-end relative">
        {/* Upload Center Button with Animated Ring / Badges (B2) */}
        {onOpenUploadCenter && (
          <Tooltip text="Upload Center">
            <button
              id="header-upload-btn"
              type="button"
              onClick={onOpenUploadCenter}
              aria-label="Upload Center"
              title="Upload Center"
              className="relative w-9 h-9 rounded-full flex items-center justify-center text-text-primary hover:bg-hover active:bg-hover transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent cursor-pointer"
            >
              {/* Circular Progress Ring while uploading */}
              {isUploading && (
                <svg
                  className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
                  viewBox="0 0 36 36"
                >
                  <circle
                    cx="18"
                    cy="18"
                    r="15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    className="text-divider/30"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r="15"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    strokeLinecap="round"
                    className="text-accent transition-all duration-300 ease-out"
                  />
                </svg>
              )}

              {/* Main Icon: Green check when briefly finished, else upload icon */}
              {showFinishedCheck ? (
                <Icon
                  name="check"
                  size={20}
                  className="text-emerald-500 animate-in zoom-in-75 duration-200"
                />
              ) : (
                <Icon
                  name="upload"
                  size={20}
                  className={
                    failedCount > 0
                      ? "text-red-500"
                      : isUploading
                      ? "text-accent"
                      : "text-text-secondary"
                  }
                />
              )}

              {/* Failure Badge (Stays red until resolved / dismissed) */}
              {failedCount > 0 ? (
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center shadow-xs animate-in zoom-in-75 duration-150">
                  {failedCount}
                </span>
              ) : isUploading && remainingCount > 0 ? (
                /* Remaining files badge while uploading */
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-accent text-white text-[10px] font-bold flex items-center justify-center shadow-xs">
                  {remainingCount}
                </span>
              ) : null}
            </button>
          </Tooltip>
        )}

        {/* Circular Avatar */}
        <button
          ref={avatarButtonRef}
          type="button"
          aria-label="Account options"
          aria-expanded={isAccountMenuOpen}
          onClick={() => setIsAccountMenuOpen((prev) => !prev)}
          className="w-9 h-9 ml-1 sm:ml-1.5 rounded-full bg-accent text-white font-medium text-sm flex items-center justify-center hover:shadow transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-accent cursor-pointer"
        >
          T
        </button>

        {/* Account Profile Popover / Mobile Bottom Sheet */}
        {isAccountMenuOpen && (
          isMobile ? (
            <div className="fixed inset-0 z-50 flex flex-col justify-end">
              {/* Backdrop */}
              <div
                className="fixed inset-0 bg-black/50 backdrop-blur-xs animate-in fade-in-0 duration-200 motion-reduce:animate-none"
                onClick={() => setIsAccountMenuOpen(false)}
                aria-hidden="true"
              />
              {/* Bottom Sheet */}
              <div
                ref={accountMenuRef}
                role="menu"
                tabIndex={-1}
                className="relative z-10 w-full max-h-[85vh] bg-surface dark:bg-[#1E1F20] text-text-primary rounded-t-3xl shadow-[0_-8px_32px_rgba(0,0,0,0.25)] border-t border-divider/40 p-4 pb-8 space-y-1 overflow-y-auto animate-in slide-in-from-bottom duration-200 motion-reduce:animate-none"
              >
                {/* Drag pill indicator */}
                <div className="w-10 h-1 rounded-full bg-divider/60 mx-auto mb-3 shrink-0" />

                {/* Account Identity Header */}
                <div className="flex flex-col items-center pt-1 pb-3 px-2 text-center">
                  <div className="w-14 h-14 rounded-full bg-accent text-white font-medium text-xl flex items-center justify-center shadow-xs select-none mb-2.5">
                    T
                  </div>
                  <div className="text-[15px] font-semibold text-text-primary tracking-tight">
                    TeleVault
                  </div>
                  <div className="text-[12px] text-text-secondary mt-0.5">
                    Private Telegram Cloud
                  </div>
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 mt-2.5 rounded-full text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    <span>Session Active &amp; Encrypted</span>
                  </div>
                </div>

                <div className="my-2 border-t border-divider/30" />

                {/* Menu Action Items */}
                <div className="space-y-1">
                  <div
                    ref={(el) => { accountItemsRef.current[0] = el; }}
                    tabIndex={0}
                    role="menuitem"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onThemeChange(isDark ? "light" : "dark");
                      }
                    }}
                    onClick={() => onThemeChange(isDark ? "light" : "dark")}
                    className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center justify-between text-[15px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <div className="flex items-center gap-3.5">
                      <span className="w-6 h-6 flex items-center justify-center shrink-0">
                        <Icon
                          name={isDark ? "dark_mode" : "light_mode"}
                          size={20}
                          className={isDark ? "text-sky-400" : "text-amber-500"}
                        />
                      </span>
                      <span>Dark theme</span>
                    </div>
                    <ThemeSwitch
                      isDark={isDark}
                      onToggle={() => onThemeChange(isDark ? "light" : "dark")}
                    />
                  </div>

                  {onOpenUploadCenter && (
                    <button
                      ref={(el) => { accountItemsRef.current[1] = el; }}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsAccountMenuOpen(false);
                        onOpenUploadCenter();
                      }}
                      className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    >
                      <span className="w-6 h-6 flex items-center justify-center text-accent shrink-0">
                        <Icon name="upload" size={20} />
                      </span>
                      <span>Upload Center</span>
                    </button>
                  )}

                  <button
                    ref={(el) => { accountItemsRef.current[2] = el; }}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsAccountMenuOpen(false);
                      onOpenSettings("general");
                    }}
                    className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <span className="w-6 h-6 flex items-center justify-center text-text-secondary shrink-0">
                      <Icon name="settings" size={20} />
                    </span>
                    <span>Settings</span>
                  </button>

                  <button
                    ref={(el) => { accountItemsRef.current[3] = el; }}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsAccountMenuOpen(false);
                      onOpenSettings("wipe_check");
                    }}
                    className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <span className="w-6 h-6 flex items-center justify-center text-amber-500 shrink-0">
                      <Icon name="checklist" size={20} />
                    </span>
                    <span>Before resetting your phone</span>
                  </button>

                  <button
                    ref={(el) => { accountItemsRef.current[4] = el; }}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsAccountMenuOpen(false);
                      onLock();
                    }}
                    className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <span className="w-6 h-6 flex items-center justify-center text-text-secondary shrink-0">
                      <Icon name="lock" size={20} />
                    </span>
                    <span>Lock Vault</span>
                  </button>
                </div>

                <div className="my-2 border-t border-divider/30" />

                <button
                  ref={(el) => { accountItemsRef.current[5] = el; }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full min-h-[48px] h-12 px-4 rounded-xl flex items-center gap-3.5 text-[15px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 active:bg-red-500/15 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-red-500/30"
                >
                  <span className="w-6 h-6 flex items-center justify-center text-red-500 shrink-0">
                    <Icon name="logout" size={20} />
                  </span>
                  <span>Log out</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              ref={accountMenuRef}
              role="menu"
              tabIndex={-1}
              className="absolute right-0 top-12 mt-2 w-80 p-3 bg-surface/98 dark:bg-[#1E1F20]/98 backdrop-blur-md text-text-primary rounded-2xl shadow-[0_12px_40px_rgba(0,0,0,0.14),0_2px_10px_rgba(0,0,0,0.06)] dark:shadow-[0_12px_40px_rgba(0,0,0,0.55),0_2px_10px_rgba(0,0,0,0.3)] border border-divider/40 select-none animate-in fade-in-0 zoom-in-95 duration-150 motion-reduce:animate-none motion-reduce:transition-none z-50 outline-none"
            >
              {/* Account Identity Header */}
              <div className="flex flex-col items-center pt-2 pb-3 px-2 text-center">
                <div className="w-12 h-12 rounded-full bg-accent text-white font-medium text-lg flex items-center justify-center shadow-xs select-none mb-2">
                  T
                </div>
                <div className="text-[14.5px] font-semibold text-text-primary tracking-tight">
                  TeleVault
                </div>
                <div className="text-[12px] text-text-secondary mt-0.5">
                  Private Telegram Cloud
                </div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 mt-2 rounded-full text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/20">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span>Session Active &amp; Encrypted</span>
                </div>
              </div>

              {/* Clean Divider */}
              <div className="my-1.5 mx-1 border-t border-divider/30" />

              {/* Menu Action Items */}
              <div className="space-y-0.5">
                {/* Day / Night Theme Switch Row */}
                <div
                  ref={(el) => { accountItemsRef.current[0] = el; }}
                  tabIndex={0}
                  role="menuitem"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onThemeChange(isDark ? "light" : "dark");
                    }
                  }}
                  onClick={() => onThemeChange(isDark ? "light" : "dark")}
                  className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center justify-between text-[13.5px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-5 h-5 flex items-center justify-center text-text-secondary shrink-0">
                      <Icon
                        name={isDark ? "dark_mode" : "light_mode"}
                        size={18}
                        className={isDark ? "text-sky-400" : "text-amber-500"}
                      />
                    </span>
                    <span>Dark theme</span>
                  </div>
                  <ThemeSwitch
                    isDark={isDark}
                    onToggle={() => onThemeChange(isDark ? "light" : "dark")}
                  />
                </div>

                {onOpenUploadCenter && (
                  <button
                    ref={(el) => { accountItemsRef.current[1] = el; }}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setIsAccountMenuOpen(false);
                      onOpenUploadCenter();
                    }}
                    className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <span className="w-5 h-5 flex items-center justify-center text-accent shrink-0">
                      <Icon name="upload" size={18} />
                    </span>
                    <span>Upload Center</span>
                  </button>
                )}

                <button
                  ref={(el) => { accountItemsRef.current[2] = el; }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    onOpenSettings("general");
                  }}
                  className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <span className="w-5 h-5 flex items-center justify-center text-text-secondary shrink-0">
                    <Icon name="settings" size={18} />
                  </span>
                  <span>Settings</span>
                </button>

                <button
                  ref={(el) => { accountItemsRef.current[3] = el; }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    onOpenSettings("wipe_check");
                  }}
                  className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <span className="w-5 h-5 flex items-center justify-center text-amber-500 shrink-0">
                    <Icon name="checklist" size={18} />
                  </span>
                  <span>Before resetting your phone</span>
                </button>

                {/* Lock Vault in Menu */}
                <button
                  ref={(el) => { accountItemsRef.current[4] = el; }}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsAccountMenuOpen(false);
                    onLock();
                  }}
                  className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-text-primary hover:bg-hover active:bg-hover/80 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <span className="w-5 h-5 flex items-center justify-center text-text-secondary shrink-0">
                    <Icon name="lock" size={18} />
                  </span>
                  <span>Lock Vault</span>
                </button>
              </div>

              {/* Clean Divider */}
              <div className="my-1.5 mx-1 border-t border-divider/30" />

              {/* Log out Button */}
              <button
                ref={(el) => { accountItemsRef.current[5] = el; }}
                type="button"
                role="menuitem"
                onClick={() => {
                  setIsAccountMenuOpen(false);
                  onLogout();
                }}
                className="w-full min-h-[40px] h-10 px-3.5 rounded-xl flex items-center gap-3 text-[13.5px] font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 active:bg-red-500/15 transition-colors cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-red-500/30"
              >
                <span className="w-5 h-5 flex items-center justify-center text-red-500 shrink-0">
                  <Icon name="logout" size={18} />
                </span>
                <span>Log out</span>
              </button>
            </div>
          )
        )}
      </div>
    </header>
  );
};
