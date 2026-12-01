import React, { useState, useEffect, useMemo, useRef } from "react";
import { ItemManifest } from "@televault/crypto";
import { DriveBreadcrumbRow } from "./DriveBreadcrumbRow";
import { DriveSelectionToolbar } from "./DriveSelectionToolbar";
import {
  DriveFilterChips,
  FilterCategory,
  FilterModified,
  FilterRating,
} from "./DriveFilterChips";
import { DriveFolderCard } from "./DriveFolderCard";
import { DriveFileCard } from "./DriveFileCard";
import { DriveListView, SortField, SortOrder } from "./DriveListView";
import { DriveEmptyState } from "./DriveEmptyState";
import { NavRoute } from "./DriveSidebar";
import { videoThumbnailRepairManager } from "../utils/repairThumbnails";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import { UploadQueueItem, uploadManager } from "../upload/uploader";
import { scanDropDataTransfer, ScannedUploadFile } from "../upload/folderUpload";
import { getFileTypeMeta } from "../utils/fileType";
import { api } from "../api";
import { formatBytes } from "../utils/folderTree";
import { Pagination } from "./Pagination";
import { Menu, MenuItemProps } from "./ui/Menu";
import { toast } from "./ui/Toaster";

interface DriveMainViewProps {
  currentRoute: NavRoute;
  currentFolder: ItemManifest | null;
  breadcrumbs: ItemManifest[];
  folders: ItemManifest[];
  files: ItemManifest[];
  allItems: ItemManifest[];
  uploadQueue?: UploadQueueItem[];
  onCancelUpload?: (id: string) => void;
  onOpenCleanup?: () => void;
  selectedIds: Set<string>;
  onSetSelection?: (ids: Set<string>) => void;
  onToggleSelect: (id: string, e?: React.MouseEvent) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onNavigateFolder: (folderId: string | null) => void;
  onOpenFile: (item: ItemManifest) => void;
  onDownloadItem: (item: ItemManifest) => void;
  onBulkDownloadZip: () => void;
  onRenameItem: (item: ItemManifest) => void;
  onMoveItems: (items: ItemManifest[]) => void;
  onToggleStarItems: (items: ItemManifest[]) => void;
  onRateItems?: (items: ItemManifest[], rating: number) => void;
  onTrashItems: (items: ItemManifest[]) => void;
  onRestoreItems: (items: ItemManifest[]) => void;
  onDeleteForeverItems: (items: ItemManifest[]) => void;
  onEmptyTrash: () => void;
  thumbKey: CryptoKey | null;
  masterKey?: CryptoKey | null;
  isDetailsOpen: boolean;
  onToggleDetails: () => void;
  onOpenNewFolderDialog: () => void;
  onTriggerFileUpload: () => void;
  onTriggerFolderUpload: () => void;
  onDropFilesToUpload: (
    files: FileList | File[] | ScannedUploadFile[] | Promise<ScannedUploadFile[]>,
    originCoords?: { x: number; y: number },
  ) => void;
  onDropMoveToFolder: (sourceFolderId: string, itemIds: string[]) => void;
  categoryFilter: FilterCategory;
  onCategoryFilterChange: (cat: FilterCategory) => void;
  modifiedFilter: FilterModified;
  onModifiedFilterChange: (mod: FilterModified) => void;
  ratingFilter?: FilterRating;
  onRatingFilterChange?: (rating: FilterRating) => void;
  searchQuery: string;
  onSearchChange?: (q: string) => void;
}

export const isMediaUpload = (item: { name: string; file?: File }): boolean => {
  const type = item.file?.type || "";
  if (type.startsWith("image/") || type.startsWith("video/")) return true;
  return /\.(jpe?g|png|gif|webp|heic|heif|dng|mp4|mov|webm|mkv|m4v|avi)$/i.test(
    item.name,
  );
};

const EMPTY_SELECTED_IDS: string[] = [];
const MAX_UPLOADING_THUMB_CACHE = 24;
const MAX_UPLOADING_IMAGE_DECODE_BYTES = 25 * 1024 * 1024;
const uploadingThumbCache = new Map<string, string>();
const uploadingThumbPending = new Map<string, Promise<string | null>>();

function getUploadingThumbCacheKey(file: File): string {
  return `${file.name}:${file.size}:${file.lastModified}`;
}

function setBoundedUploadingThumb(key: string, url: string) {
  if (uploadingThumbCache.has(key)) {
    uploadingThumbCache.delete(key);
  }
  uploadingThumbCache.set(key, url);
  while (uploadingThumbCache.size > MAX_UPLOADING_THUMB_CACHE) {
    const oldestKey = uploadingThumbCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = uploadingThumbCache.get(oldestKey);
    uploadingThumbCache.delete(oldestKey);
    if (oldestUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(oldestUrl);
      } catch {}
    }
  }
}

async function getOrCreateUploadingThumbUrl(file: File): Promise<string | null> {
  const key = getUploadingThumbCacheKey(file);
  const cached = uploadingThumbCache.get(key);
  if (cached) return cached;

  // Skip heavy multi-megapixel bitmap decoding on very large images during upload
  if (file.size > MAX_UPLOADING_IMAGE_DECODE_BYTES) {
    return null;
  }

  const inflight = uploadingThumbPending.get(key);
  if (inflight) return inflight;

  const job = (async (): Promise<string | null> => {
    try {
      if (
        typeof createImageBitmap === "function" &&
        typeof document !== "undefined"
      ) {
        const bitmap = await createImageBitmap(file, {
          resizeWidth: 320,
          resizeQuality: "low",
        });
        try {
          const maxDim = 320;
          const scale =
            bitmap.width > maxDim ? maxDim / bitmap.width : 1;
          const width = Math.max(1, Math.round(bitmap.width * scale));
          const height = Math.max(1, Math.round(bitmap.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(bitmap, 0, 0, width, height);
            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, "image/webp", 0.72),
            );
            if (blob) {
              const url = URL.createObjectURL(blob);
              setBoundedUploadingThumb(key, url);
              return url;
            }
          }
        } finally {
          if (typeof bitmap.close === "function") {
            bitmap.close();
          }
        }
      }

      // Only fall back to direct ObjectURL for small images (<= 2 MB)
      if (
        file.size <= 2 * 1024 * 1024 &&
        typeof URL !== "undefined" &&
        typeof URL.createObjectURL === "function"
      ) {
        const url = URL.createObjectURL(file);
        setBoundedUploadingThumb(key, url);
        return url;
      }
      return null;
    } catch {
      return null;
    } finally {
      uploadingThumbPending.delete(key);
    }
  })();

  uploadingThumbPending.set(key, job);
  return job;
}

function useLiveUploadItem(initialItem: UploadQueueItem): UploadQueueItem {
  const [liveItem, setLiveItem] = useState<UploadQueueItem>(initialItem);

  useEffect(() => {
    setLiveItem(initialItem);
  }, [initialItem]);

  useEffect(() => {
    let lastUpdate = 0;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const syncFromQueue = () => {
      const match = uploadManager.getQueue().find((q) => q.id === initialItem.id);
      if (match) {
        setLiveItem(match);
      }
    };

    const unsubscribe = uploadManager.subscribe((q) => {
      const match = q.find((entry) => entry.id === initialItem.id);
      if (!match) return;
      const now = Date.now();
      const isTerminal =
        match.status === "verified" ||
        match.status === "failed" ||
        match.status === "error" ||
        match.status === "cancelled" ||
        match.status === "skipped";
      if (isTerminal || match.status !== initialItem.status || now - lastUpdate >= 250) {
        lastUpdate = now;
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        setLiveItem(match);
      } else if (!pendingTimer) {
        pendingTimer = setTimeout(() => {
          lastUpdate = Date.now();
          pendingTimer = null;
          syncFromQueue();
        }, 250);
      }
    });

    return () => {
      unsubscribe();
      if (pendingTimer) {
        clearTimeout(pendingTimer);
      }
    };
  }, [initialItem.id, initialItem.status]);

  return liveItem;
}

export const DriveUploadingCard: React.FC<{
  item: UploadQueueItem;
  onCancel?: () => void;
}> = React.memo(({ item: initialItem, onCancel }) => {
  const item = useLiveUploadItem(initialItem);
  const itemName = item.file?.name || item.name;
  const itemType = item.file?.type || "";
  const meta = getFileTypeMeta(itemType, "file", itemName);
  const [localUrl, setLocalUrl] = useState<string | null>(() => {
    if (item.file && item.file.type.startsWith("image/")) {
      return uploadingThumbCache.get(getUploadingThumbCacheKey(item.file)) || null;
    }
    return null;
  });

  useEffect(() => {
    const file = item.file;
    if (!file || !file.type.startsWith("image/")) {
      setLocalUrl(null);
      return;
    }

    const cached = uploadingThumbCache.get(getUploadingThumbCacheKey(file));
    if (cached) {
      setLocalUrl(cached);
      return;
    }

    let cancelled = false;
    void getOrCreateUploadingThumbUrl(file).then((url) => {
      if (!cancelled) {
        setLocalUrl(url);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [item.file]);

  return (
    <div className="relative flex flex-col p-3 rounded-2xl bg-[#F0F4F9]/90 dark:bg-[#1E1F20]/90 border border-accent/40 shadow-sm animate-in fade-in zoom-in-95 duration-200 select-none">
      {/* 1. Main Canvas (On Top - Matches DriveFileCard) */}
      <div className="relative w-full aspect-[16/10] bg-[#F8FAFD] dark:bg-[#131314] rounded-xl overflow-hidden flex items-center justify-center border border-black/[0.06] dark:border-white/[0.06] shadow-[inset_0_1px_2px_rgba(0,0,0,0.03)] mb-2.5">
        {localUrl ? (
          <img
            src={localUrl}
            alt={item.name}
            className="w-full h-full object-cover filter brightness-[0.7] blur-[1px]"
          />
        ) : (
          <div className="w-full h-full bg-[#E9EEF6]/60 dark:bg-[#282A2C]/60" />
        )}

        {/* Floating Glassmorphic Progress Badge */}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-black/45 backdrop-blur-[2px] text-white p-2 text-center">
          <div className="w-9 h-9 relative flex items-center justify-center">
            <svg className="w-full h-full -rotate-90" viewBox="0 0 36 36">
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke="rgba(255,255,255,0.25)"
                strokeWidth="3.5"
              />
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke="#60A5FA"
                strokeWidth="3.5"
                strokeDasharray={87.96}
                strokeDashoffset={
                  87.96 - (87.96 * Math.max(5, item.progress)) / 100
                }
                className="transition-all duration-150 ease-out"
              />
            </svg>
            <span className="absolute text-[10px] font-mono font-bold tracking-tight">
              {item.progress}%
            </span>
          </div>

          <span className="text-[11px] font-medium tracking-tight text-white/95 drop-shadow-sm flex items-center gap-1">
            {item.subStatus === "encrypting" || item.subStatus === "hashing" ? (
              <>
                <Icon
                  name="lock"
                  size={11}
                  className="animate-spin text-accent"
                />
                {item.subStatus === "hashing" ? "Hashing..." : "Encrypting..."}
              </>
            ) : item.subStatus === "committing" ? (
              "Committing..."
            ) : item.subStatus === "verifying" ? (
              "Verifying (I1)..."
            ) : (
              "Uploading..."
            )}
          </span>
        </div>
      </div>

      {/* 2. File Name Row (Below Canvas - Matches DriveFileCard) */}
      <div className="flex items-center justify-between h-7 gap-1.5 min-w-0">
        <div className="flex items-center gap-2 overflow-hidden flex-1 min-w-0">
          <Icon
            name={meta.icon}
            size={18}
            className={`${meta.color} shrink-0`}
          />
          <span
            className="text-[13px] font-medium truncate tracking-tight text-text-primary"
            title={item.name}
          >
            {item.name}
          </span>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              onCancel();
            }}
            aria-label="Cancel upload"
            className="p-1 rounded-full text-text-secondary hover:text-danger hover:bg-danger/10 transition-colors shrink-0 cursor-pointer"
            title="Cancel upload"
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
    </div>
  );
});

// Detect duplicate files in current view (by hash or identical size + normalized base name)
export function detectDuplicatesInView(files: ItemManifest[]): ItemManifest[] {
  if (!files || files.length <= 1) return [];

  const sortOriginalFirst = (list: ItemManifest[]): ItemManifest[] => {
    return [...list].sort((a, b) => {
      const aDot = a.name.lastIndexOf(".");
      const bDot = b.name.lastIndexOf(".");
      const aName = aDot > 0 ? a.name.slice(0, aDot) : a.name;
      const bName = bDot > 0 ? b.name.slice(0, bDot) : b.name;
      const aHasCopy =
        /\s*\(\d+\)$/i.test(aName) || /\s*-\s*copy$/i.test(aName);
      const bHasCopy =
        /\s*\(\d+\)$/i.test(bName) || /\s*-\s*copy$/i.test(bName);
      if (aHasCopy && !bHasCopy) return 1;
      if (!aHasCopy && bHasCopy) return -1;
      return (
        new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime()
      );
    });
  };

  const bySha = new Map<string, ItemManifest[]>();
  const byName = new Map<string, ItemManifest[]>();

  for (const f of files) {
    if (f.kind === "folder" || f.trashed) continue;
    if (f.sha256) {
      const list = bySha.get(f.sha256) || [];
      list.push(f);
      bySha.set(f.sha256, list);
    }

    const dot = f.name.lastIndexOf(".");
    const ext = dot > 0 ? f.name.slice(dot).toLowerCase() : "";
    const base = (dot > 0 ? f.name.slice(0, dot) : f.name)
      .replace(/\s*\(\d+\)$/, "")
      .replace(/\s*-\s*copy$/i, "")
      .trim()
      .toLowerCase();
    const nameKey = `${base}:${ext}`;
    const nameList = byName.get(nameKey) || [];
    nameList.push(f);
    byName.set(nameKey, nameList);
  }

  const duplicatesToTrashMap = new Map<string, ItemManifest>();

  // Flag SHA-256 binary duplicates
  for (const [_, list] of bySha.entries()) {
    if (list.length > 1) {
      const sorted = sortOriginalFirst(list);
      for (const dup of sorted.slice(1)) {
        duplicatesToTrashMap.set(dup.id, dup);
      }
    }
  }

  // Flag normalized name copy duplicates (e.g. IMG_0051 (1).DNG vs IMG_0051.DNG)
  for (const [_, list] of byName.entries()) {
    if (list.length > 1) {
      const sorted = sortOriginalFirst(list);
      for (const dup of sorted.slice(1)) {
        duplicatesToTrashMap.set(dup.id, dup);
      }
    }
  }

  return Array.from(duplicatesToTrashMap.values());
}

export const DriveMainView: React.FC<DriveMainViewProps> = React.memo(({
  currentRoute,
  currentFolder,
  breadcrumbs,
  folders,
  files,
  allItems,
  uploadQueue,
  onCancelUpload,
  onOpenCleanup,
  selectedIds,
  onSetSelection,
  onToggleSelect,
  onSelectAll,
  onClearSelection,
  onNavigateFolder,
  onOpenFile,
  onDownloadItem,
  onBulkDownloadZip,
  onRenameItem,
  onMoveItems,
  onToggleStarItems,
  onRateItems,
  onTrashItems,
  onRestoreItems,
  onDeleteForeverItems,
  onEmptyTrash,
  thumbKey,
  masterKey,
  isDetailsOpen,
  onToggleDetails,
  onOpenNewFolderDialog,
  onTriggerFileUpload,
  onTriggerFolderUpload,
  onDropFilesToUpload,
  onDropMoveToFolder,
  categoryFilter,
  onCategoryFilterChange,
  modifiedFilter,
  onModifiedFilterChange,
  ratingFilter = "all",
  onRatingFilterChange,
  searchQuery,
  onSearchChange,
}) => {
  const [isGridView, setIsGridView] = useState<boolean>(() => {
    const saved = localStorage.getItem("tv_view_mode");
    return saved ? saved === "grid" : true;
  });
  const [sortField, setSortField] = useState<SortField>(() => {
    const saved = localStorage.getItem("tv_sort_field") as SortField;
    return saved || "name";
  });
  const [sortOrder, setSortOrder] = useState<SortOrder>(() => {
    const saved = localStorage.getItem("tv_sort_order") as SortOrder;
    return saved || "asc";
  });
  const [isDragOverOverlay, setIsDragOverOverlay] = useState(false);

  // Part D: Cleanup notice for unfinished uploads (>0 bytes)
  const [cleanupNotice, setCleanupNotice] = useState<{
    bytes: number;
    count: number;
    hoursRemaining?: number;
  } | null>(null);
  const [cleaningNotice, setCleaningNotice] = useState(false);

  useEffect(() => {
    const checkLeftoversNotice = async () => {
      try {
        const lastDismissedStr = localStorage.getItem(
          "tv_cleanup_notice_dismissed",
        );
        const lastDismissed = lastDismissedStr
          ? parseInt(lastDismissedStr, 10)
          : 0;
        // Show once a day at most if explicitly dismissed
        if (Date.now() - lastDismissed < 86400000) {
          return;
        }

        const res = await api.getStats();
        if (
          res.ok &&
          res.stats.leftoverChunksBytes &&
          res.stats.leftoverChunksBytes > 0
        ) {
          setCleanupNotice({
            bytes: res.stats.leftoverChunksBytes,
            count: res.stats.leftoverChunksCount || 1,
            hoursRemaining: res.stats.leftoverHoursRemaining ?? 48,
          });
        }
      } catch {
        // Silently ignore if offline
      }
    };
    checkLeftoversNotice();
  }, []);

  const handleBannerCleanup = async () => {
    setCleaningNotice(true);
    try {
      let totalDeleted = 0;
      let totalBytes = 0;
      let remaining = 1;

      while (remaining > 0) {
        const res = await api.cleanupOrphanUploads(
          uploadManager.getActiveOrPausedUploadIds(),
          false,
          25,
        );
        if (!res.ok) break;
        totalDeleted += res.deletedCount || 0;
        totalBytes += res.deletedBytes || 0;
        if (res.over48HoursList && res.over48HoursList.length > 0) {
          await api
            .pruneStalePendingChunks(
              res.over48HoursList.map((o) => o.messageId),
            )
            .catch(() => {});
        }
        remaining = res.remainingCount ?? 0;
        if ((res.deletedCount || 0) === 0 && (res.over48HoursCount || 0) === 0)
          break;
      }

      setCleanupNotice(null);
      localStorage.setItem(
        "tv_cleanup_notice_dismissed",
        Date.now().toString(),
      );
      if (totalBytes > 0 || totalDeleted > 0) {
        toast.success(
          `Cleaned up ${formatBytes(totalBytes)} of unfinished uploads`,
        );
      } else {
        toast.success("Storage cleaned up");
      }
    } catch (err: any) {
      toast.error(`Cleanup failed: ${err?.message || String(err)}`);
    } finally {
      setCleaningNotice(false);
    }
  };

  const handleToggleViewMode = (grid: boolean) => {
    setIsGridView(grid);
    localStorage.setItem("tv_view_mode", grid ? "grid" : "list");
  };

  const handleSortChange = (field: SortField) => {
    if (sortField === field) {
      const nextOrder = sortOrder === "asc" ? "desc" : "asc";
      setSortOrder(nextOrder);
      localStorage.setItem("tv_sort_order", nextOrder);
    } else {
      setSortField(field);
      setSortOrder("asc");
      localStorage.setItem("tv_sort_field", field);
      localStorage.setItem("tv_sort_order", "asc");
    }
    window.dispatchEvent(new Event("tv:sort-changed"));
  };

  const compareItems = React.useCallback(
    (a: ItemManifest, b: ItemManifest) => {
      let cmp = 0;
      if (sortField === "name") {
        cmp = a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      } else if (sortField === "modified") {
        cmp =
          new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime();
      } else if (sortField === "size") {
        cmp = a.size - b.size;
      }
      return sortOrder === "asc" ? cmp : -cmp;
    },
    [sortField, sortOrder],
  );

  const sortedFolders = useMemo(
    () => [...folders].sort(compareItems),
    [folders, compareItems],
  );

  const sortedFiles = useMemo(
    () => [...files].sort(compareItems),
    [files, compareItems],
  );

  // Prefetch companion thumbnails for visible video cards in batch
  useEffect(() => {
    if (thumbKey && files.length > 0) {
      if (videoThumbnailRepairManager.isUploadActive()) return;
      videoThumbnailRepairManager.prefetchBatch(files);
    }
  }, [thumbKey, currentFolder?.id, currentRoute, files]);

  // Detect duplicate files in current view (by hash or identical size + normalized base name)
  const viewDuplicates = useMemo(() => detectDuplicatesInView(files), [files]);

  // Pre-calculate non-trashed children counts for all folders
  const itemCountByFolderId = useMemo(() => {
    const map = new Map<string, number>();
    if (!allItems) return map;
    for (const it of allItems) {
      if (it.trashed || !it.parentId) continue;
      map.set(it.parentId, (map.get(it.parentId) || 0) + 1);
    }
    return map;
  }, [allItems]);

  // Group Starred items into separate sections by star rating (5★, 4★, 3★, 2★, 1★)
  const starredTierGroups = useMemo(() => {
    if (currentRoute !== "starred") return null;

    const groups: { rating: number; title: string; files: ItemManifest[] }[] = [
      { rating: 5, title: "5 Stars", files: [] },
      { rating: 4, title: "4 Stars", files: [] },
      { rating: 3, title: "3 Stars", files: [] },
      { rating: 2, title: "2 Stars", files: [] },
      { rating: 1, title: "1 Star", files: [] },
    ];

    for (const file of sortedFiles) {
      const r = file.rating || (file.starred || file.favorite ? 5 : 0);
      const targetGroup = groups.find((g) => g.rating === r) || groups[0];
      targetGroup.files.push(file);
    }

    return groups.filter((g) => g.files.length > 0);
  }, [currentRoute, sortedFiles]);

  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = localStorage.getItem("tv_page_size");
    return saved ? parseInt(saved, 10) : 50;
  });

  const handlePageSizeChange = (newSize: number) => {
    setPageSize(newSize);
    setCurrentPage(1);
    localStorage.setItem("tv_page_size", newSize.toString());
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [
    currentRoute,
    currentFolder?.id,
    searchQuery,
    categoryFilter,
    modifiedFilter,
    ratingFilter,
  ]);

  const isAll = pageSize >= 10000;

  // Grid view file pagination
  const totalFiles = sortedFiles.length;
  const totalFilePages = isAll
    ? 1
    : Math.max(1, Math.ceil(totalFiles / pageSize));
  const safeFilePage = Math.min(Math.max(1, currentPage), totalFilePages);
  const paginatedFiles = useMemo(() => {
    if (isAll) return sortedFiles;
    const start = (safeFilePage - 1) * pageSize;
    return sortedFiles.slice(start, start + pageSize);
  }, [sortedFiles, safeFilePage, pageSize, isAll]);

  // List view items pagination
  const allListItems = useMemo(
    () => [...sortedFolders, ...sortedFiles],
    [sortedFolders, sortedFiles],
  );
  const totalListItems = allListItems.length;
  const totalListPages = isAll
    ? 1
    : Math.max(1, Math.ceil(totalListItems / pageSize));
  const safeListPage = Math.min(Math.max(1, currentPage), totalListPages);
  const paginatedListItems = useMemo(() => {
    if (isAll) return allListItems;
    const start = (safeListPage - 1) * pageSize;
    return allListItems.slice(start, start + pageSize);
  }, [allListItems, safeListPage, pageSize, isAll]);

  const visibleGridItems = useMemo(
    () => [...sortedFolders, ...paginatedFiles],
    [sortedFolders, paginatedFiles],
  );

  const visibleActiveItems = useMemo(
    () => (isGridView ? visibleGridItems : paginatedListItems),
    [isGridView, visibleGridItems, paginatedListItems],
  );

  const allTrashedItems = useMemo(
    () => (allItems || []).filter((i) => i.trashed),
    [allItems],
  );
  const hasTrashItems =
    sortedFolders.length + sortedFiles.length > 0 || allTrashedItems.length > 0;
  const lastFocusedIdRef = useRef<string | null>(null);
  const totalItemsCount = folders.length + files.length;
  const activeFolderUploads = useMemo(() => {
    return (uploadQueue || [])
      .filter(
        (u) =>
          currentRoute === "drive" &&
          (u.parentId ?? null) === (currentFolder?.id ?? null) &&
          (u.status === "uploading" ||
            u.status === "hashing" ||
            u.status === "committing" ||
            u.status === "verifying"),
      )
      .slice(0, 3);
  }, [uploadQueue, currentRoute, currentFolder?.id]);

  const queuedFolderUploadsCount = useMemo(() => {
    return (uploadQueue || []).filter(
      (u) =>
        currentRoute === "drive" &&
        (u.parentId ?? null) === (currentFolder?.id ?? null) &&
        u.status === "queued",
    ).length;
  }, [uploadQueue, currentRoute, currentFolder?.id]);
  const hasContent = totalItemsCount > 0 || activeFolderUploads.length > 0;
  const selectedCount = selectedIds.size;
  const selectedItemIdsArray = useMemo(
    () => (selectedIds.size > 0 ? Array.from(selectedIds) : EMPTY_SELECTED_IDS),
    [selectedIds],
  );
  const selectedItems = useMemo(
    () => allItems.filter((i) => selectedIds.has(i.id)),
    [allItems, selectedIds],
  );
  const selectedTotalBytes = useMemo(
    () => selectedItems.reduce((acc, i) => acc + (i.size || 0), 0),
    [selectedItems],
  );

  const isFiltering = Boolean(
    searchQuery.trim() ||
    categoryFilter !== "all" ||
    modifiedFilter !== "all" ||
    (ratingFilter && ratingFilter !== "all"),
  );

  // Determine empty state type
  const getEmptyType = () => {
    if (isFiltering) return "search";
    if (currentRoute === "starred") return "starred";
    if (currentRoute === "trash") return "trash";
    if (currentRoute === "recent") return "recent";
    if (currentFolder) return "folder";
    return "drive";
  };

  const [contextMenuAnchor, setContextMenuAnchor] = useState<{
    x: number;
    y: number;
  } | null>(null);

  // Canvas Marquee Drag-to-Select State & Refs
  const contentContainerRef = useRef<HTMLDivElement>(null);
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const dragSelectionRef = useRef<{
    startX: number;
    startY: number;
    isDragging: boolean;
    initialSelected: Set<string>;
    startItemId: string | null;
    isTouch: boolean;
    longPressTimer?: any;
    draggedIds: Set<string>;
  } | null>(null);
  const justMarqueeSelectedRef = useRef(false);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Only primary button (left click) or touch
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;

    // Ignore interactive targets (menus, dialogs, inputs, buttons, star ratings)
    if (
      target.closest(
        '[role="menu"], [role="dialog"], input, a, select, textarea, [data-interactive-action="true"]',
      )
    ) {
      return;
    }

    const card = target.closest<HTMLElement>("[data-item-id]");
    const isCheckbox = Boolean(
      target.closest('[data-selection-checkbox="true"]'),
    );
    const isStar = Boolean(target.closest('[aria-label*="star" i]'));
    if (isStar) return;

    if (
      target.closest(
        'button[aria-label*="more" i], button[aria-label*="options" i]',
      )
    ) {
      return;
    }

    const itemId = card?.getAttribute("data-item-id") || null;
    const isAdditive = e.shiftKey || e.metaKey || e.ctrlKey;
    const isSelectionActive = selectedIds.size > 0;
    const isTouch = e.pointerType === "touch";

    const initialSelected = isAdditive
      ? new Set(selectedIds)
      : isSelectionActive
        ? new Set(selectedIds)
        : new Set<string>();

    const draggedIds = new Set<string>();

    // If starting on a checkbox, toggle it immediately and begin slide-selection!
    if (isCheckbox && itemId) {
      if (initialSelected.has(itemId)) {
        initialSelected.delete(itemId);
      } else {
        initialSelected.add(itemId);
        draggedIds.add(itemId);
      }
      onSetSelection?.(new Set(initialSelected));
    }

    let longPressTimer: any;
    if (isTouch && itemId && !isSelectionActive && !isCheckbox) {
      longPressTimer = setTimeout(() => {
        try {
          navigator.vibrate?.(10);
        } catch {}
        const next = new Set<string>();
        next.add(itemId);
        draggedIds.add(itemId);
        if (dragSelectionRef.current) {
          dragSelectionRef.current.isDragging = true;
          dragSelectionRef.current.initialSelected = next;
        }
        onSetSelection?.(next);
      }, 350);
    }

    dragSelectionRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      isDragging: isCheckbox,
      initialSelected,
      startItemId: itemId,
      isTouch,
      longPressTimer,
      draggedIds,
    };
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const state = dragSelectionRef.current;
      if (!state) return;

      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      const dist = Math.hypot(dx, dy);

      if (dist > (state.isTouch ? 8 : 6)) {
        if (state.longPressTimer) {
          clearTimeout(state.longPressTimer);
          state.longPressTimer = null;
        }
      }

      if (!state.isDragging) {
        if (state.isTouch && !state.startItemId) {
          if (dist > 8) {
            state.isDragging = true;
          } else {
            return;
          }
        } else if (
          state.isTouch &&
          state.startItemId &&
          state.initialSelected.size === 0
        ) {
          return;
        } else {
          if (dist > 6) {
            state.isDragging = true;
            if (
              state.startItemId &&
              !state.initialSelected.has(state.startItemId)
            ) {
              state.initialSelected.add(state.startItemId);
              state.draggedIds.add(state.startItemId);
            }
          } else {
            return;
          }
        }
      }

      if (e.cancelable && state.isDragging) {
        e.preventDefault();
      }

      const left = Math.min(state.startX, e.clientX);
      const top = Math.min(state.startY, e.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);

      if (!state.isTouch || width > 15 || height > 15) {
        setMarqueeRect({ left, top, width, height });
      }

      // 1. Sliding/Swiping hit test: element currently under cursor/finger
      const underEl = document.elementFromPoint(e.clientX, e.clientY);
      const underCard = underEl?.closest<HTMLElement>("[data-item-id]");
      const underId = underCard?.getAttribute("data-item-id");
      if (underId) {
        state.draggedIds.add(underId);
      }

      // 2. Marquee box intersection hit test
      const nextSelected = new Set<string>(state.initialSelected);
      state.draggedIds.forEach((id) => nextSelected.add(id));

      if (contentContainerRef.current && (width > 5 || height > 5)) {
        const elements =
          contentContainerRef.current.querySelectorAll<HTMLElement>(
            "[data-item-id]",
          );
        for (const el of elements) {
          const id = el.getAttribute("data-item-id");
          if (!id) continue;
          const rect = el.getBoundingClientRect();
          const hit = !(
            rect.right < left ||
            rect.left > left + width ||
            rect.bottom < top ||
            rect.top > top + height
          );
          if (hit) {
            nextSelected.add(id);
          }
        }
      }

      if (onSetSelection) {
        onSetSelection(nextSelected);
      }
    };

    const handlePointerUp = () => {
      const state = dragSelectionRef.current;
      if (state) {
        if (state.longPressTimer) {
          clearTimeout(state.longPressTimer);
          state.longPressTimer = null;
        }

        if (state.isDragging) {
          // Swallow any click event generated by the drag release
          const captureClick = (e: MouseEvent) => {
            e.stopPropagation();
            e.preventDefault();
          };
          window.addEventListener("click", captureClick, {
            capture: true,
            once: true,
          });
          setTimeout(() => {
            window.removeEventListener("click", captureClick, { capture: true });
          }, 150);

          justMarqueeSelectedRef.current = true;
          setTimeout(() => {
            justMarqueeSelectedRef.current = false;
          }, 150);
        }
      }

      dragSelectionRef.current = null;
      setMarqueeRect(null);
    };

    window.addEventListener("pointermove", handlePointerMove, {
      passive: false,
    });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handlePointerUp);
    };
  }, [onSetSelection]);

  const handleCanvasClick = (e: React.MouseEvent) => {
    if (justMarqueeSelectedRef.current) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '[data-testid="drive-file-card"], [data-testid="drive-folder-card"], [data-item-id], tr, button, [role="menu"], input, a',
      )
    ) {
      return;
    }
    onClearSelection();
  };

  const handleCanvasContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '[data-testid="drive-file-card"], [data-testid="drive-folder-card"], tr, button, [role="menu"], input, a',
      )
    ) {
      return;
    }
    e.preventDefault();
    setContextMenuAnchor({ x: e.clientX, y: e.clientY });
  };

  const canvasMenuItems: MenuItemProps[] = useMemo(() => {
    if (currentRoute === "trash") {
      return totalItemsCount > 0
        ? [
            {
              label: "Empty trash",
              icon: "delete_forever",
              danger: true,
              onClick: onEmptyTrash,
            },
          ]
        : [];
    }

    return [
      {
        label: "New folder",
        icon: "folder",
        shortcut: "Alt+N",
        onClick: onOpenNewFolderDialog,
      },
      {
        label: "Upload files",
        icon: "upload",
        shortcut: "Ctrl+U",
        onClick: onTriggerFileUpload,
      },
      {
        label: "Upload folder",
        icon: "folder_open",
        onClick: onTriggerFolderUpload,
      },
      {
        label: "Select all",
        icon: "checklist",
        shortcut: "Ctrl+A",
        onClick: onSelectAll,
        dividerAbove: true,
      },
      {
        label: isGridView ? "Switch to list view" : "Switch to grid view",
        icon: isGridView ? "list_view" : "grid_view",
        onClick: () => handleToggleViewMode(!isGridView),
        dividerAbove: true,
      },
    ];
  }, [
    currentRoute,
    totalItemsCount,
    onEmptyTrash,
    onOpenNewFolderDialog,
    onTriggerFileUpload,
    onTriggerFolderUpload,
    onSelectAll,
    isGridView,
  ]);

  // Desktop keyboard navigation (Delete/Backspace, F2 Rename, Enter, Space Quick Look, Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      // Yield when a modal dialog or preview overlay is open so background grid shortcuts never fire
      if (document.querySelector('[role="dialog"]')) {
        return;
      }

      // NOTE: Delete / Backspace, F2, Enter, Space, and Escape are handled centrally by App.tsx
      // Arrow Key Navigation for Drive Explorer cards and list rows (uses visual bounding rects)
      if (
        (e.key === "ArrowDown" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight") &&
        visibleActiveItems.length > 0
      ) {
        e.preventDefault();

        // 1. If nothing is selected, select the first visible item
        if (selectedCount === 0) {
          const firstItem = visibleActiveItems[0];
          lastFocusedIdRef.current = firstItem.id;
          if (onSetSelection) {
            onSetSelection(new Set([firstItem.id]));
          } else {
            onToggleSelect(firstItem.id);
          }
          const el = document.querySelector<HTMLElement>(
            `[data-item-id="${firstItem.id}"]`,
          );
          el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          return;
        }

        // 2. Find current selected index
        let currIdx = -1;
        if (lastFocusedIdRef.current) {
          currIdx = visibleActiveItems.findIndex(
            (it) => it.id === lastFocusedIdRef.current,
          );
        }
        if (currIdx === -1) {
          currIdx = visibleActiveItems.findIndex((it) =>
            selectedIds.has(it.id),
          );
        }
        if (currIdx === -1) {
          currIdx = 0;
        }

        let nextIdx = currIdx;

        if (!isGridView) {
          // List View: 1D vertical navigation
          if (e.key === "ArrowDown" || e.key === "ArrowRight") {
            nextIdx = Math.min(currIdx + 1, visibleActiveItems.length - 1);
          } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
            nextIdx = Math.max(currIdx - 1, 0);
          }
        } else {
          // Grid View: 2D spatial & sequential navigation
          if (e.key === "ArrowRight") {
            nextIdx = Math.min(currIdx + 1, visibleActiveItems.length - 1);
          } else if (e.key === "ArrowLeft") {
            nextIdx = Math.max(currIdx - 1, 0);
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            const currentId = visibleActiveItems[currIdx].id;
            const currentEl = document.querySelector<HTMLElement>(
              `[data-item-id="${currentId}"]`,
            );
            let targetCardId: string | null = null;

            if (currentEl) {
              const currentRect = currentEl.getBoundingClientRect();
              const allCardEls = Array.from(
                document.querySelectorAll<HTMLElement>("[data-item-id]"),
              ).filter((el) => el !== currentEl);

              if (e.key === "ArrowDown") {
                const below = allCardEls.filter(
                  (el) => el.getBoundingClientRect().top > currentRect.top + 15,
                );
                if (below.length > 0) {
                  const minTop = Math.min(
                    ...below.map((el) => el.getBoundingClientRect().top),
                  );
                  const nextRow = below.filter(
                    (el) =>
                      Math.abs(el.getBoundingClientRect().top - minTop) < 30,
                  );
                  nextRow.sort(
                    (a, b) =>
                      Math.abs(
                        a.getBoundingClientRect().left - currentRect.left,
                      ) -
                      Math.abs(
                        b.getBoundingClientRect().left - currentRect.left,
                      ),
                  );
                  targetCardId = nextRow[0].getAttribute("data-item-id");
                }
              } else {
                const above = allCardEls.filter(
                  (el) => el.getBoundingClientRect().top < currentRect.top - 15,
                );
                if (above.length > 0) {
                  const maxTop = Math.max(
                    ...above.map((el) => el.getBoundingClientRect().top),
                  );
                  const prevRow = above.filter(
                    (el) =>
                      Math.abs(el.getBoundingClientRect().top - maxTop) < 30,
                  );
                  prevRow.sort(
                    (a, b) =>
                      Math.abs(
                        a.getBoundingClientRect().left - currentRect.left,
                      ) -
                      Math.abs(
                        b.getBoundingClientRect().left - currentRect.left,
                      ),
                  );
                  targetCardId = prevRow[0].getAttribute("data-item-id");
                }
              }
            }

            if (targetCardId) {
              const foundIdx = visibleActiveItems.findIndex(
                (it) => it.id === targetCardId,
              );
              if (foundIdx !== -1) {
                nextIdx = foundIdx;
              } else {
                nextIdx =
                  e.key === "ArrowDown"
                    ? Math.min(currIdx + 4, visibleActiveItems.length - 1)
                    : Math.max(currIdx - 4, 0);
              }
            } else {
              nextIdx =
                e.key === "ArrowDown"
                  ? Math.min(currIdx + 4, visibleActiveItems.length - 1)
                  : Math.max(currIdx - 4, 0);
            }
          }
        }

        const nextItem = visibleActiveItems[nextIdx];
        if (nextItem) {
          lastFocusedIdRef.current = nextItem.id;
          if (e.shiftKey) {
            const nextSet = new Set(selectedIds);
            nextSet.add(nextItem.id);
            if (onSetSelection) {
              onSetSelection(nextSet);
            } else {
              onToggleSelect(nextItem.id);
            }
          } else {
            if (onSetSelection) {
              onSetSelection(new Set([nextItem.id]));
            } else {
              onToggleSelect(nextItem.id);
            }
          }
          const targetEl = document.querySelector<HTMLElement>(
            `[data-item-id="${nextItem.id}"]`,
          );
          targetEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    selectedItems,
    selectedCount,
    selectedIds,
    currentRoute,
    visibleActiveItems,
    isGridView,
    onSetSelection,
    onToggleSelect,
    onTrashItems,
    onDeleteForeverItems,
    onRenameItem,
    onNavigateFolder,
    onOpenFile,
    onClearSelection,
  ]);

  return (
    <div
      className="relative flex-1 flex flex-col h-full w-full overflow-hidden bg-transparent"
      onDragOver={(e) => {
        // Only trigger drop overlay if dragging external OS files
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setIsDragOverOverlay(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setIsDragOverOverlay(false);
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.types.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        setIsDragOverOverlay(false);
        const scan = scanDropDataTransfer(e.dataTransfer);
        if (scan) {
          onDropFilesToUpload(scan, {
            x: e.clientX,
            y: e.clientY,
          });
        }
      }}
    >
      {/* 1. Header Toolbar (Selection Mode vs Title Row) */}
      {selectedCount > 0 ? (
        <DriveSelectionToolbar
          selectedCount={selectedCount}
          selectedTotalBytes={selectedTotalBytes}
          onClearSelection={onClearSelection}
          onDownload={onBulkDownloadZip}
          onMoveTo={() => onMoveItems(selectedItems)}
          isStarred={
            selectedItems.length > 0 &&
            selectedItems.every((i) => i.starred || i.favorite)
          }
          onToggleStar={() => onToggleStarItems(selectedItems)}
          onRate={
            onRateItems
              ? (rating) => onRateItems(selectedItems, rating)
              : undefined
          }
          onTrash={() => onTrashItems(selectedItems)}
          onRestore={() => onRestoreItems(selectedItems)}
          onDeleteForever={() => onDeleteForeverItems(selectedItems)}
          isTrashView={currentRoute === "trash"}
          onRename={
            selectedCount === 1
              ? () => onRenameItem(selectedItems[0])
              : undefined
          }
          onOpenDetails={onToggleDetails}
        />
      ) : (
        <DriveBreadcrumbRow
          breadcrumbs={breadcrumbs}
          currentFolder={currentFolder}
          currentRoute={currentRoute}
          isFiltering={isFiltering}
          searchQuery={searchQuery}
          onClearSearch={() => {
            onCategoryFilterChange("all");
            onModifiedFilterChange("all");
            onRatingFilterChange?.("all");
            onSearchChange?.("");
          }}
          onNavigate={onNavigateFolder}
          isGridView={isGridView}
          onToggleViewMode={handleToggleViewMode}
          onNewFolder={onOpenNewFolderDialog}
          onUploadFile={onTriggerFileUpload}
          onUploadFolder={onTriggerFolderUpload}
          onDownloadFolder={currentFolder ? onBulkDownloadZip : undefined}
          onRenameFolder={
            currentFolder ? () => onRenameItem(currentFolder) : undefined
          }
          onTrashFolder={
            currentFolder ? () => onTrashItems([currentFolder]) : undefined
          }
          onCleanDuplicatesFolder={
            viewDuplicates.length > 0
              ? () => onTrashItems(viewDuplicates)
              : undefined
          }
          viewDuplicatesCount={viewDuplicates.length}
          onEmptyTrash={onEmptyTrash}
          hasTrashItems={hasTrashItems}
        />
      )}

      {/* 2. Filter Chips Row */}
      <DriveFilterChips
        categoryFilter={categoryFilter}
        onCategoryFilterChange={onCategoryFilterChange}
        modifiedFilter={modifiedFilter}
        onModifiedFilterChange={onModifiedFilterChange}
        ratingFilter={ratingFilter}
        onRatingFilterChange={onRatingFilterChange}
      />

      {/* 2b. Daily Leftover Cleanup Notice */}
      {cleanupNotice && cleanupNotice.bytes > 0 && (
        <div
          data-testid="cleanup-daily-notice"
          className="flex items-center justify-between gap-3 px-4 sm:px-6 py-2 bg-surface-secondary/80 border-b border-divider/40 text-xs text-text-primary shrink-0 transition-all"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex items-center justify-center w-5 h-5 rounded-full bg-accent/10 text-accent shrink-0">
              <Icon name="trash" size={13} />
            </span>
            <span className="truncate text-text-secondary text-[12px]">
              <strong className="font-semibold text-text-primary font-mono">
                {formatBytes(cleanupNotice.bytes)}
              </strong>{" "}
              of interrupted uploads in storage.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={cleaningNotice}
              onClick={handleBannerCleanup}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-accent text-white hover:bg-accent/90 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {cleaningNotice ? (
                <>
                  <Icon name="refresh" size={12} className="animate-spin" />
                  <span>Cleaning...</span>
                </>
              ) : (
                <span>Clean up</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(
                  "tv_cleanup_notice_dismissed",
                  Date.now().toString(),
                );
                setCleanupNotice(null);
              }}
              className="p-1 rounded-md text-text-secondary/70 hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
              aria-label="Dismiss notice"
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Duplicate Documents Alert Banner */}
      {viewDuplicates.length > 0 && currentRoute !== "trash" && (
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-text-primary shrink-0 transition-all">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex items-center justify-center w-5 h-5 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 shrink-0">
              <Icon name="info" size={13} />
            </span>
            <span className="truncate text-text-secondary text-[12px]">
              Found{" "}
              <strong className="font-semibold text-text-primary">
                {viewDuplicates.length}
              </strong>{" "}
              duplicate document{viewDuplicates.length === 1 ? "" : "s"} in{" "}
              {currentFolder ? currentFolder.name : "this view"}.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onTrashItems(viewDuplicates)}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold bg-amber-500 hover:bg-amber-400 text-black transition-colors cursor-pointer shrink-0 shadow-xs"
          >
            <Icon name="trash" size={13} />
            <span>
              Remove {viewDuplicates.length} duplicate
              {viewDuplicates.length === 1 ? "" : "s"}
            </span>
          </button>
        </div>
      )}

      {/* 4. Main Scrollable Content */}
      <div
        ref={contentContainerRef}
        onPointerDown={handleCanvasPointerDown}
        onClick={handleCanvasClick}
        onContextMenu={handleCanvasContextMenu}
        className="flex-1 overflow-y-auto p-4 pb-28 sm:p-6 lg:p-7 space-y-7 relative select-none"
      >
        {!hasContent ? (
          <DriveEmptyState
            type={getEmptyType()}
            searchQuery={searchQuery}
            onUpload={onTriggerFileUpload}
          />
        ) : isGridView ? (
          <div className="space-y-7">
            {/* Folders Section */}
            {sortedFolders.length > 0 && (
              <section className="space-y-3">
                <h3 className="text-sm font-semibold text-text-primary tracking-tight">
                  Folders
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                  {sortedFolders.map((folder) => (
                    <DriveFolderCard
                      key={folder.id}
                      folder={folder}
                      isSelected={selectedIds.has(folder.id)}
                      onSelect={(e) => onToggleSelect(folder.id, e)}
                      onOpen={() => onNavigateFolder(folder.id)}
                      onRename={() => onRenameItem(folder)}
                      onMoveTo={() => onMoveItems([folder])}
                      onTrash={() => onTrashItems([folder])}
                      onToggleStar={() => onToggleStarItems([folder])}
                      onDropMove={(droppedIds) =>
                        onDropMoveToFolder(folder.id, droppedIds)
                      }
                      isTrashView={currentRoute === "trash"}
                      onRestore={() => onRestoreItems([folder])}
                      onDeleteForever={() => onDeleteForeverItems([folder])}
                      onOpenDetails={onToggleDetails}
                      itemCount={itemCountByFolderId.get(folder.id) ?? 0}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Starred Rating Tier Sections (5★, 4★, 3★, 2★, 1★) */}
            {starredTierGroups && starredTierGroups.length > 0
              ? starredTierGroups.map((group) => (
                  <section key={group.rating} className="space-y-3">
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-0.5 text-amber-500">
                        {Array.from({ length: group.rating }).map((_, i) => (
                          <Icon
                            key={i}
                            name="star_filled"
                            size={13}
                            className="text-amber-400"
                          />
                        ))}
                      </div>
                      <h3 className="text-sm font-semibold text-text-primary tracking-tight">
                        {group.title}
                      </h3>
                      <span className="text-xs text-text-secondary font-mono">
                        ({group.files.length})
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 sm:gap-4.5">
                      {group.files.map((file) => (
                        <DriveFileCard
                          key={file.id}
                          item={file}
                          allItems={allItems}
                          thumbKey={thumbKey}
                          masterKey={masterKey}
                          isSelected={selectedIds.has(file.id)}
                          selectedItemIds={selectedItemIdsArray}
                          onSelect={(e) => onToggleSelect(file.id, e)}
                          onOpen={() => onOpenFile(file)}
                          onDownload={() => onDownloadItem(file)}
                          onRename={() => onRenameItem(file)}
                          onMoveTo={() => onMoveItems([file])}
                          onTrash={() => onTrashItems([file])}
                          onToggleStar={() => onToggleStarItems([file])}
                          onRate={
                            onRateItems
                              ? (rating) => onRateItems([file], rating)
                              : undefined
                          }
                          onOpenDetails={onToggleDetails}
                          isTrashView={false}
                          onRestore={() => onRestoreItems([file])}
                          onDeleteForever={() => onDeleteForeverItems([file])}
                        />
                      ))}
                    </div>
                  </section>
                ))
              : (sortedFiles.length > 0 || activeFolderUploads.length > 0) && (
                  <section className="space-y-3">
                    <h3 className="text-sm font-semibold text-text-primary tracking-tight">
                      Files
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5 sm:gap-4.5">
                      {/* Optimistic In-Grid Uploading Cards */}
                      {activeFolderUploads.map((item) => (
                        <DriveUploadingCard
                          key={item.id}
                          item={item}
                          onCancel={
                            onCancelUpload
                              ? () => onCancelUpload(item.id)
                              : undefined
                          }
                        />
                      ))}
                      {paginatedFiles.map((file) => (
                        <DriveFileCard
                          key={file.id}
                          item={file}
                          allItems={allItems}
                          thumbKey={thumbKey}
                          masterKey={masterKey}
                          isSelected={selectedIds.has(file.id)}
                          selectedItemIds={selectedItemIdsArray}
                          onSelect={(e) => onToggleSelect(file.id, e)}
                          onOpen={() => onOpenFile(file)}
                          onDownload={() => onDownloadItem(file)}
                          onRename={() => onRenameItem(file)}
                          onMoveTo={() => onMoveItems([file])}
                          onTrash={() => onTrashItems([file])}
                          onToggleStar={() => onToggleStarItems([file])}
                          onRate={
                            onRateItems
                              ? (rating) => onRateItems([file], rating)
                              : undefined
                          }
                          onOpenDetails={onToggleDetails}
                          isTrashView={currentRoute === "trash"}
                          onRestore={() => onRestoreItems([file])}
                          onDeleteForever={() => onDeleteForeverItems([file])}
                        />
                      ))}
                    </div>

                    {/* Pagination Bar for Grid View */}
                    {totalFiles > 25 && (
                      <div className="pt-2">
                        <Pagination
                          currentPage={safeFilePage}
                          totalPages={totalFilePages}
                          totalItems={totalFiles}
                          pageSize={pageSize}
                          onPageChange={setCurrentPage}
                          onPageSizeChange={handlePageSizeChange}
                        />
                      </div>
                    )}
                  </section>
                )}
          </div>
        ) : (
          /* List View */
          <div className="space-y-6">
            {starredTierGroups && starredTierGroups.length > 0 ? (
              starredTierGroups.map((group) => (
                <section key={group.rating} className="space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5 text-amber-500">
                      {Array.from({ length: group.rating }).map((_, i) => (
                        <Icon
                          key={i}
                          name="star_filled"
                          size={13}
                          className="text-amber-400"
                        />
                      ))}
                    </div>
                    <h3 className="text-sm font-semibold text-text-primary tracking-tight">
                      {group.title}
                    </h3>
                    <span className="text-xs text-text-secondary font-mono">
                      ({group.files.length})
                    </span>
                  </div>
                  <DriveListView
                    items={group.files}
                    allItems={allItems}
                    uploadingItems={[]}
                    selectedIds={selectedIds}
                    onToggleSelect={onToggleSelect}
                    onSelectAll={onSelectAll}
                    onClearSelection={onClearSelection}
                    onOpenItem={(item) =>
                      item.kind === "folder"
                        ? onNavigateFolder(item.id)
                        : onOpenFile(item)
                    }
                    onDownload={onDownloadItem}
                    onRename={onRenameItem}
                    onToggleStar={(item) => onToggleStarItems([item])}
                    onRateItem={(item, rating) => onRateItems?.([item], rating)}
                    onTrash={(item) => onTrashItems([item])}
                    isTrashView={false}
                    onRestoreItem={(item) => onRestoreItems([item])}
                    onDeleteForeverItem={(item) => onDeleteForeverItems([item])}
                    onDropMove={onDropMoveToFolder}
                    sortField={sortField}
                    sortOrder={sortOrder}
                    onSortChange={handleSortChange}
                  />
                </section>
              ))
            ) : (
              <div className="space-y-4">
                <DriveListView
                  items={paginatedListItems}
                  allItems={allItems}
                  uploadingItems={activeFolderUploads}
                  onCancelUpload={onCancelUpload}
                  selectedIds={selectedIds}
                  onToggleSelect={onToggleSelect}
                  onSelectAll={onSelectAll}
                  onClearSelection={onClearSelection}
                  onOpenItem={(item) =>
                    item.kind === "folder"
                      ? onNavigateFolder(item.id)
                      : onOpenFile(item)
                  }
                  onDownload={onDownloadItem}
                  onRename={onRenameItem}
                  onToggleStar={(item) => onToggleStarItems([item])}
                  onRateItem={(item, rating) => onRateItems?.([item], rating)}
                  onTrash={(item) => onTrashItems([item])}
                  isTrashView={currentRoute === "trash"}
                  onRestoreItem={(item) => onRestoreItems([item])}
                  onDeleteForeverItem={(item) => onDeleteForeverItems([item])}
                  onDropMove={onDropMoveToFolder}
                  sortField={sortField}
                  sortOrder={sortOrder}
                  onSortChange={handleSortChange}
                />

                {/* Pagination Bar for List View */}
                {totalListItems > 25 && (
                  <div className="pt-2">
                    <Pagination
                      currentPage={safeListPage}
                      totalPages={totalListPages}
                      totalItems={totalListItems}
                      pageSize={pageSize}
                      onPageChange={setCurrentPage}
                      onPageSizeChange={handlePageSizeChange}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 5. Drag-and-Drop Full-Panel Overlay */}
      {isDragOverOverlay && (
        <div className="absolute inset-3 sm:inset-5 z-40 bg-[#E8F0FE]/95 dark:bg-[#1A2733]/95 border-2 border-dashed border-[#1A73E8] dark:border-[#8AB4F8] rounded-3xl flex flex-col items-center justify-center p-8 backdrop-blur-md pointer-events-none animate-in fade-in zoom-in-95 duration-150 shadow-2xl">
          <div className="w-20 h-20 rounded-3xl bg-surface/90 dark:bg-[#1E1F20]/90 shadow-xl border border-[#1A73E8]/20 flex items-center justify-center text-[#1A73E8] dark:text-[#8AB4F8] mb-4 transition-transform duration-200">
            <Icon name="upload" size={40} />
          </div>
          <h3 className="text-xl font-semibold text-text-primary text-center">
            Drop files to upload to{" "}
            <strong className="text-[#1A73E8] dark:text-[#8AB4F8]">
              {currentFolder ? currentFolder.name : "My Drive"}
            </strong>
          </h3>
          <p className="text-xs text-text-secondary mt-1.5 text-center">
            Files will be securely stored in your private Telegram vault
          </p>
        </div>
      )}
      {/* Marquee Selection Box Overlay */}
      {marqueeRect && (
        <div
          className="fixed pointer-events-none z-50 bg-accent/20 border border-accent/60 rounded backdrop-blur-[0.5px]"
          style={{
            left: marqueeRect.left,
            top: marqueeRect.top,
            width: marqueeRect.width,
            height: marqueeRect.height,
          }}
        />
      )}

      {/* 6. Canvas Background Context Menu */}
      <Menu
        isOpen={Boolean(contextMenuAnchor)}
        onClose={() => setContextMenuAnchor(null)}
        anchorPoint={contextMenuAnchor}
        items={canvasMenuItems}
      />
    </div>
  );
});
