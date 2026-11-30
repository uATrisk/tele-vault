import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ItemManifest,
  hexToBytes,
  deriveSubkey,
  decryptChunk,
} from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { api } from "../api";
import { DriveEmptyState } from "./DriveEmptyState";
import { DriveUploadingCard, isMediaUpload } from "./DriveMainView";
import type { UploadQueueItem } from "../upload/uploader";
import {
  scanDropDataTransfer,
  ScannedUploadFile,
} from "../upload/folderUpload";
import { TimelinePhotoCard } from "./TimelinePhotoCard";
import { Menu, MenuItemProps } from "./ui/Menu";
import {
  videoThumbnailRepairManager,
  isVideoItem,
  needsThumbnailRepair,
  getCompanionItem,
  buildCompanionIndex,
  findCompanionFromIndex,
  isLivePhotoFast,
} from "../utils/repairThumbnails";

export type PhotosDensity = "compact" | "comfortable" | "large";

interface TimelineGridProps {
  items: ItemManifest[];
  allLibraryItems?: ItemManifest[];
  thumbKey: CryptoKey | null;
  masterKey?: CryptoKey | null;
  selectedIds: Set<string>;
  onSetSelection?: (ids: Set<string>) => void;
  onToggleSelect: (id: string, e?: React.MouseEvent) => void;
  onItemClick: (item: ItemManifest) => void;
  onDropFiles: (
    files: FileList | File[] | ScannedUploadFile[] | Promise<ScannedUploadFile[]>,
    originCoords?: { x: number; y: number },
  ) => void;
  filterLabel?: string;
  uploadQueue?: UploadQueueItem[];
  onCancelUpload?: (id: string) => void;
  onToggleStarItem?: (item: ItemManifest) => void;
  onRateItem?: (item: ItemManifest, rating: number) => void;
  onRenameItem?: (item: ItemManifest) => void;
  onDownloadItem?: (item: ItemManifest) => void;
  onTrashItem?: (items: ItemManifest[]) => void;
}

const GAP = 8; // px gap between items

const TimelineGridComponent: React.FC<TimelineGridProps> = ({
  items,
  allLibraryItems,
  thumbKey,
  masterKey,
  selectedIds,
  onSetSelection,
  onToggleSelect,
  onItemClick,
  onDropFiles,
  uploadQueue,
  onCancelUpload,
  onToggleStarItem,
  onRateItem,
  onRenameItem,
  onDownloadItem,
  onTrashItem,
}) => {
  const parentRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: ItemManifest;
  } | null>(null);

  // Density switcher state (compact / comfortable / large)
  const [density, setDensity] = useState<PhotosDensity>(() => {
    try {
      const saved = localStorage.getItem("tv_photos_density") as PhotosDensity;
      if (saved === "compact" || saved === "comfortable" || saved === "large")
        return saved;
    } catch {}
    return "comfortable";
  });

  const handleDensityChange = (newDensity: PhotosDensity) => {
    setDensity(newDensity);
    try {
      localStorage.setItem("tv_photos_density", newDensity);
    } catch {}
  };

  // Live Photo hover playback state
  const [activeLiveHoverId, setActiveLiveHoverId] = useState<string | null>(
    null,
  );
  const [liveHoverUrls, setLiveHoverUrls] = useState<Record<string, string>>(
    {},
  );
  const hoverTimerRef = useRef<any>(null);
  const liveHoverAbortRef = useRef<AbortController | null>(null);
  const activeHoverTargetRef = useRef<string | null>(null);
  const liveHoverCacheRef = useRef<Map<string, string>>(new Map());

  const handleLiveCardMouseEnter = useCallback(
    (item: ItemManifest) => {
      if (!masterKey) return;
      const companion = getCompanionItem(item, allLibraryItems || items);
      if (!companion || !isVideoItem(companion)) return;

      activeHoverTargetRef.current = item.id;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      liveHoverAbortRef.current?.abort();

      hoverTimerRef.current = setTimeout(async () => {
        if (activeHoverTargetRef.current !== item.id) return;

        // If already in memory cache, display immediately
        if (liveHoverCacheRef.current.has(companion.id)) {
          const cachedUrl = liveHoverCacheRef.current.get(companion.id)!;
          liveHoverCacheRef.current.delete(companion.id);
          liveHoverCacheRef.current.set(companion.id, cachedUrl);
          setLiveHoverUrls((prev) => ({ ...prev, [item.id]: cachedUrl }));
          setActiveLiveHoverId(item.id);
          return;
        }

        const ac = new AbortController();
        liveHoverAbortRef.current = ac;

        try {
          const shouldLoadPreview = Boolean(
            companion.preview &&
            companion.preview.chunks &&
            companion.preview.chunks.length > 0,
          );
          const chunksToLoad = shouldLoadPreview
            ? companion.preview!.chunks
            : companion.chunks;
          if (!chunksToLoad || chunksToLoad.length === 0) return;
          const totalChunks = chunksToLoad.length;
          const subkeyLabel = shouldLoadPreview
            ? `file/${companion.id}/preview`
            : `file/${companion.id}`;
          const fileKey = await deriveSubkey(masterKey, subkeyLabel);
          const fileIdBytes = hexToBytes(companion.id);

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

          if (ac.signal.aborted || activeHoverTargetRef.current !== item.id) {
            return;
          }

          const totalBytes = decryptedChunks.reduce(
            (acc, c) => acc + c.byteLength,
            0,
          );
          const fullBuffer = new Uint8Array(totalBytes);
          let offset = 0;
          for (const chunk of decryptedChunks) {
            fullBuffer.set(chunk, offset);
            offset += chunk.byteLength;
          }

          const isChromium =
            typeof navigator !== "undefined" &&
            /Chrome|Chromium|Edg|Brave/i.test(navigator.userAgent);
          const mime = shouldLoadPreview
            ? companion.preview?.mime || "video/mp4"
            : isChromium
              ? "video/mp4"
              : companion.mime || "video/quicktime";
          const blob = new Blob([fullBuffer as BlobPart], { type: mime });
          const objUrl = URL.createObjectURL(blob);

          if (liveHoverCacheRef.current.size >= 10) {
            const oldestId = liveHoverCacheRef.current.keys().next().value;
            if (oldestId !== undefined) {
              const oldUrl = liveHoverCacheRef.current.get(oldestId);
              liveHoverCacheRef.current.delete(oldestId);
              if (oldUrl) URL.revokeObjectURL(oldUrl);
            }
          }

          liveHoverCacheRef.current.set(companion.id, objUrl);
          if (ac.signal.aborted || activeHoverTargetRef.current !== item.id) {
            return;
          }
          setLiveHoverUrls((prev) => ({ ...prev, [item.id]: objUrl }));
          setActiveLiveHoverId(item.id);
        } catch (err: any) {
          if (err?.name !== "AbortError") {
            console.error("Live photo hover playback failed:", err);
          }
        }
      }, 250);
    },
    [masterKey, allLibraryItems, items],
  );

  const handleLiveCardMouseLeave = useCallback(() => {
    activeHoverTargetRef.current = null;
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    liveHoverAbortRef.current?.abort();
    liveHoverAbortRef.current = null;
    setActiveLiveHoverId(null);
  }, []);

  useEffect(() => {
    return () => {
      activeHoverTargetRef.current = null;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      liveHoverAbortRef.current?.abort();
      for (const url of liveHoverCacheRef.current.values()) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
      liveHoverCacheRef.current.clear();
    };
  }, []);

  // Update repair manager with full library items to enable Live Photo companion image pairing
  useEffect(() => {
    videoThumbnailRepairManager.setAllItems(allLibraryItems || items);
  }, [allLibraryItems, items]);

  const contextMenuItems: MenuItemProps[] = useMemo(() => {
    if (!contextMenu) return [];
    const item = contextMenu.item;
    const isStarred = Boolean(
      item.starred || item.favorite || (item.rating && item.rating > 0),
    );

    return [
      {
        label: "Open",
        icon: "visibility",
        onClick: () => onItemClick(item),
      },
      ...(onRenameItem
        ? [
            {
              label: "Rename",
              icon: "edit" as const,
              shortcut: "F2",
              onClick: () => onRenameItem(item),
            },
          ]
        : []),
      ...(onDownloadItem
        ? [
            {
              label: "Download",
              icon: "download" as const,
              onClick: () => onDownloadItem(item),
            },
          ]
        : []),
      ...(onToggleStarItem
        ? [
            {
              label: isStarred ? "Remove from starred" : "Add to starred",
              icon: isStarred ? ("star_filled" as const) : ("star" as const),
              onClick: () => onToggleStarItem(item),
              dividerAbove: true,
            },
          ]
        : []),
      ...(onTrashItem
        ? [
            {
              label: "Move to trash",
              icon: "trash" as const,
              danger: true,
              onClick: () => onTrashItem([item]),
              dividerAbove: true,
            },
          ]
        : []),
    ];
  }, [
    contextMenu,
    onItemClick,
    onRenameItem,
    onDownloadItem,
    onToggleStarItem,
    onTrashItem,
  ]);

  const handleCardContextMenu = useCallback(
    (e: React.MouseEvent, it: ItemManifest) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        item: it,
      });
    },
    [],
  );

  const companionIndex = useMemo(
    () => buildCompanionIndex(allLibraryItems || items),
    [allLibraryItems, items],
  );

  const handleItemClick = useCallback(
    (it: ItemManifest) => {
      if (justMarqueeSelectedRef.current) return;
      onItemClick(it);
    },
    [onItemClick],
  );

  // Monitor parent width for dynamic, pixel-perfect column calculation
  useEffect(() => {
    if (!parentRef.current) return;
    const updateWidth = () => {
      if (parentRef.current) {
        setContainerWidth(parentRef.current.clientWidth);
      }
    };
    updateWidth();
    const ro = new ResizeObserver(() => {
      updateWidth();
    });
    ro.observe(parentRef.current);
    return () => ro.disconnect();
  }, []);

  // Compute column count to match viewport width and density setting
  const columns = useMemo(() => {
    const w = containerWidth || 1000;
    if (density === "compact") {
      if (w < 480) return 3;
      if (w < 720) return 4;
      if (w < 960) return 6;
      if (w < 1280) return 7;
      return 8;
    }
    if (density === "large") {
      if (w < 480) return 1;
      if (w < 720) return 2;
      if (w < 960) return 3;
      if (w < 1280) return 4;
      return 4;
    }
    // "comfortable" (default)
    if (w < 480) return 2;
    if (w < 720) return 3;
    if (w < 960) return 4;
    if (w < 1280) return 5;
    return 6;
  }, [containerWidth, density]);

  // Compute row height for aspect-square items + gap
  const rowHeight = useMemo(() => {
    const w = containerWidth || 1000;
    const padding = 32; // 16px left + 16px right padding
    const availableWidth = Math.max(200, w - padding - (columns - 1) * GAP);
    const itemWidth = Math.floor(availableWidth / columns);
    return itemWidth + GAP;
  }, [containerWidth, columns]);

  // Group all photos and videos by month
  const groupedSections = useMemo(() => {
    const groups: Array<{ title: string; items: ItemManifest[] }> = [];
    const map = new Map<string, ItemManifest[]>();

    const sorted = [...items].sort((a, b) => {
      const da = new Date(a.takenAt || a.uploadedAt).getTime();
      const db = new Date(b.takenAt || b.uploadedAt).getTime();
      return db - da; // Newest first
    });

    for (const item of sorted) {
      const d = new Date(item.takenAt || item.uploadedAt);
      const title = d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
      });
      if (!map.has(title)) {
        map.set(title, []);
      }
      map.get(title)!.push(item);
    }

    for (const [title, list] of map.entries()) {
      groups.push({ title, items: list });
    }
    return groups;
  }, [items]);

  interface VirtualRow {
    type: "header" | "grid";
    title?: string;
    items?: ItemManifest[];
    startIndex?: number;
  }

  // Chunk items into rows strictly matching the responsive column count
  const virtualRows: VirtualRow[] = useMemo(() => {
    const rows: VirtualRow[] = [];
    for (const group of groupedSections) {
      rows.push({ type: "header", title: group.title });
      for (let i = 0; i < group.items.length; i += columns) {
        rows.push({
          type: "grid",
          items: group.items.slice(i, i + columns),
          startIndex: i,
        });
      }
    }
    return rows;
  }, [groupedSections, columns]);

  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => {
      const row = virtualRows[index];
      return row && row.type === "header" ? 44 : rowHeight;
    },
    overscan: 4,
  });

  // Distinct month milestones for timeline scrubbing & fast jumps
  const monthMilestones = useMemo(() => {
    const milestones: Array<{
      title: string;
      shortTitle: string;
      year: string;
      rowIndex: number;
      itemCount: number;
    }> = [];

    for (const group of groupedSections) {
      const rowIdx = virtualRows.findIndex(
        (r) => r.type === "header" && r.title === group.title,
      );
      if (rowIdx !== -1) {
        const parts = group.title.split(" ");
        const month = parts[0] || "";
        const year = parts[1] || "";
        milestones.push({
          title: group.title,
          shortTitle: month.slice(0, 3),
          year,
          rowIndex: rowIdx,
          itemCount: group.items.length,
        });
      }
    }
    return milestones;
  }, [groupedSections, virtualRows]);

  const [activeMonthTitle, setActiveMonthTitle] = useState<string>("");
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubberYPercent, setScrubberYPercent] = useState<number | null>(null);
  const [hoveredScrubMilestone, setHoveredScrubMilestone] = useState<{
    title: string;
    itemCount: number;
  } | null>(null);
  const [isScrollingFast, setIsScrollingFast] = useState(false);
  const [isScrubberHovered, setIsScrubberHovered] = useState(false);
  const scrollTimerRef = useRef<NodeJS.Timeout | null>(null);
  const scrubberTrackRef = useRef<HTMLDivElement>(null);
  const lastSelectedIdRef = useRef<string | null>(null);

  // Chronologically sorted items matching visual timeline sequence for continuous Shift-click range selection
  const chronoSortedItems = useMemo(() => {
    return [...items].sort((a, b) => {
      const da = new Date(a.takenAt || a.uploadedAt).getTime();
      const db = new Date(b.takenAt || b.uploadedAt).getTime();
      return db - da; // Newest first
    });
  }, [items]);

  const handleCardToggleSelect = useCallback(
    (id: string, e: React.MouseEvent) => {
      if (e.shiftKey && lastSelectedIdRef.current && onSetSelection) {
        const idxA = chronoSortedItems.findIndex(
          (it) => it.id === lastSelectedIdRef.current,
        );
        const idxB = chronoSortedItems.findIndex((it) => it.id === id);
        if (idxA !== -1 && idxB !== -1) {
          const start = Math.min(idxA, idxB);
          const end = Math.max(idxA, idxB);
          const next = new Set(selectedIds);
          for (let i = start; i <= end; i++) {
            next.add(chronoSortedItems[i].id);
          }
          onSetSelection(next);
          lastSelectedIdRef.current = id;
          return;
        }
      }
      lastSelectedIdRef.current = id;
      onToggleSelect(id, e);
    },
    [chronoSortedItems, selectedIds, onSetSelection, onToggleSelect],
  );

  useEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    const handleScroll = () => {
      setIsScrollingFast(true);
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = setTimeout(() => {
        setIsScrollingFast(false);
      }, 1500);

      const visibleItems = rowVirtualizer.getVirtualItems();
      if (visibleItems.length > 0) {
        const topRow = virtualRows[visibleItems[0].index];
        if (topRow) {
          if (topRow.type === "header" && topRow.title) {
            setActiveMonthTitle(topRow.title);
          } else if (topRow.items && topRow.items.length > 0) {
            const d = new Date(
              topRow.items[0].takenAt || topRow.items[0].uploadedAt,
            );
            const title = d.toLocaleDateString(undefined, {
              year: "numeric",
              month: "long",
            });
            setActiveMonthTitle(title);
          }
        }
      }
    };

    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    };
  }, [virtualRows, rowVirtualizer]);

  const handleScrubPointer = useCallback(
    (clientY: number) => {
      const track = scrubberTrackRef.current;
      if (!track || monthMilestones.length === 0) return;
      const rect = track.getBoundingClientRect();
      const relativeY = Math.max(
        0,
        Math.min(1, (clientY - rect.top) / rect.height),
      );
      setScrubberYPercent(relativeY);
      const targetIndex = Math.min(
        monthMilestones.length - 1,
        Math.floor(relativeY * monthMilestones.length),
      );
      const milestone = monthMilestones[targetIndex];
      if (milestone) {
        setHoveredScrubMilestone({
          title: milestone.title,
          itemCount: milestone.itemCount,
        });
        setActiveMonthTitle(milestone.title);
        rowVirtualizer.scrollToIndex(milestone.rowIndex, {
          align: "start",
          behavior: "auto",
        });
      }
    },
    [monthMilestones, rowVirtualizer],
  );

  const handleScrubberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsScrubbing(true);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    handleScrubPointer(e.clientY);
  };

  const handleScrubberPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isScrubbing) {
      handleScrubPointer(e.clientY);
    }
  };

  const handleScrubberPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isScrubbing) {
      setIsScrubbing(false);
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      setTimeout(() => {
        setHoveredScrubMilestone(null);
        setScrubberYPercent(null);
      }, 1200);
    }
  };

  const visibleIndicesKey = rowVirtualizer
    .getVirtualItems()
    .map((v) => v.index)
    .join(",");

  // Prefetch companion photos for items in the virtual viewport (Live Photo pairing)
  useEffect(() => {
    if (!masterKey || !thumbKey || virtualRows.length === 0) return;
    // Never run background prefetch/repairs while uploads are active to preserve 100% bandwidth and CPU
    if (videoThumbnailRepairManager.isUploadActive()) return;

    videoThumbnailRepairManager.setKeys(masterKey, thumbKey);
    videoThumbnailRepairManager.setAllItems(allLibraryItems || items);

    const visibleRows = rowVirtualizer.getVirtualItems();
    const visibleItems: ItemManifest[] = [];
    for (const vRow of visibleRows) {
      const row = virtualRows[vRow.index];
      if (row && row.type === "grid" && row.items) {
        for (const item of row.items) {
          visibleItems.push(item);
        }
      }
    }

    if (visibleItems.length > 0) {
      videoThumbnailRepairManager.prefetchBatch(visibleItems);
    }
  }, [visibleIndicesKey, masterKey, thumbKey]);

  // Marquee & Slide-to-Select State & Listeners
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

  const handleGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;

    // Ignore interactive elements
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
    // On mobile touch: if touching a card without selection active, start long-press timer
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

      if (parentRef.current && (width > 5 || height > 5)) {
        const elements =
          parentRef.current.querySelectorAll<HTMLElement>("[data-item-id]");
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

  // Only render active uploading cards (cap at 3) to prevent choking DOM when hundreds of files are queued
  const activeMediaUploads = useMemo(() => {
    return (uploadQueue || [])
      .filter(
        (u) =>
          isMediaUpload(u) &&
          (u.status === "uploading" ||
            u.status === "hashing" ||
            u.status === "committing" ||
            u.status === "verifying"),
      )
      .slice(0, 3);
  }, [uploadQueue]);

  const queuedMediaCount = useMemo(() => {
    return (uploadQueue || []).filter(
      (u) => isMediaUpload(u) && u.status === "queued",
    ).length;
  }, [uploadQueue]);

  if (items.length === 0 && activeMediaUploads.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-transparent">
        <DriveEmptyState type="drive" />
      </div>
    );
  }

  return (
    <div className="relative flex-1 h-full min-h-0 flex flex-col group/timeline overflow-hidden">
      <div
        ref={parentRef}
        onPointerDown={handleGridPointerDown}
        className="flex-1 h-full bg-transparent overflow-y-auto p-4 sm:p-6 select-none relative"
        onDragOver={(e) => {
          if (e.dataTransfer?.types.includes("Files")) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          if (!e.dataTransfer?.types.includes("Files")) return;
          e.preventDefault();
          e.stopPropagation();
          const scan = scanDropDataTransfer(e.dataTransfer);
          if (scan) {
            onDropFiles(scan, {
              x: e.clientX,
              y: e.clientY,
            });
          }
        }}
      >
        {/* Top Density Toolbar */}
        {items.length > 0 && (
          <div className="flex items-center justify-between px-2 pb-3 mb-2 border-b border-divider/40">
            <span className="text-xs text-text-secondary font-medium">
              {items.length} photo{items.length === 1 ? "" : "s"} & video
              {items.length === 1 ? "" : "s"}
            </span>
            <div
              className="flex items-center gap-1 bg-surface-secondary/70 p-0.5 rounded-lg border border-divider/40"
              role="group"
              aria-label="Grid layout density"
            >
              <button
                type="button"
                onClick={() => handleDensityChange("compact")}
                title="Compact Grid"
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-all cursor-pointer ${
                  density === "compact"
                    ? "bg-surface text-text-primary shadow-xs font-semibold"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                Compact
              </button>
              <button
                type="button"
                onClick={() => handleDensityChange("comfortable")}
                title="Comfortable Grid"
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-all cursor-pointer ${
                  density === "comfortable"
                    ? "bg-surface text-text-primary shadow-xs font-semibold"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                Normal
              </button>
              <button
                type="button"
                onClick={() => handleDensityChange("large")}
                title="Large Grid"
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-all cursor-pointer ${
                  density === "large"
                    ? "bg-surface text-text-primary shadow-xs font-semibold"
                    : "text-text-secondary hover:text-text-primary"
                }`}
              >
                Large
              </button>
            </div>
          </div>
        )}

        {activeMediaUploads.length > 0 && (
          <div className="mb-6 space-y-3">
            <h3 className="text-sm font-semibold text-text-primary px-1">
              Uploading photos & videos ({activeMediaUploads.length} active{queuedMediaCount > 0 ? `, ${queuedMediaCount} queued` : ""})
            </h3>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gap: `${GAP}px`,
              }}
              className="px-1"
            >
              {activeMediaUploads.map((u) => (
                <DriveUploadingCard
                  key={u.id}
                  item={u}
                  onCancel={
                    onCancelUpload ? () => onCancelUpload(u.id) : undefined
                  }
                />
              ))}
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const rowData = virtualRows[virtualRow.index];
              if (!rowData) return null;

              if (rowData.type === "header") {
                return (
                  <div
                    key={virtualRow.key}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="flex items-center text-sm font-semibold text-text-primary px-1 pt-3 pb-2"
                  >
                    {rowData.title}
                  </div>
                );
              }

              return (
                <div
                  key={virtualRow.key}
                  ref={rowVirtualizer.measureElement}
                  data-index={virtualRow.index}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                    paddingBottom: `${GAP}px`,
                  }}
                >
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                      gap: `${GAP}px`,
                    }}
                    className="px-1"
                  >
                    {rowData.items?.map((item) => {
                      const companion = companionIndex
                        ? findCompanionFromIndex(item, companionIndex)
                        : undefined;
                      const isLive = isLivePhotoFast(item, companionIndex);
                      return (
                        <TimelinePhotoCard
                          key={item.id}
                          item={item}
                          companionItem={companion}
                          isLive={isLive}
                          thumbKey={thumbKey}
                          isSelected={selectedIds.has(item.id)}
                          isSelectionActive={selectedIds.size > 0}
                          onItemClick={handleItemClick}
                          onContextMenu={handleCardContextMenu}
                          onToggleSelect={handleCardToggleSelect}
                          onToggleStarItem={onToggleStarItem}
                          onRateItem={onRateItem}
                          activeLiveHoverId={activeLiveHoverId}
                          liveHoverUrl={liveHoverUrls[item.id]}
                          onMouseEnterLive={handleLiveCardMouseEnter}
                          onMouseLeaveLive={handleLiveCardMouseLeave}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Marquee Selection Rectangle Overlay */}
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

        {contextMenu && (
          <Menu
            isOpen={!!contextMenu}
            onClose={() => setContextMenu(null)}
            items={contextMenuItems}
            anchorPoint={{ x: contextMenu.x, y: contextMenu.y }}
          />
        )}
      </div>

      {/* Floating Timeline Date Scrubber Track */}
      {monthMilestones.length > 1 && (
        <div
          className={`absolute right-3 top-1/2 -translate-y-1/2 z-30 flex items-center transition-all duration-300 pointer-events-auto ${
            isScrollingFast || isScrubbing || isScrubberHovered
              ? "opacity-100 translate-x-0"
              : "opacity-0 translate-x-3 pointer-events-none group-hover/timeline:opacity-40 group-hover/timeline:translate-x-0 group-hover/timeline:pointer-events-auto"
          }`}
          onMouseEnter={() => setIsScrubberHovered(true)}
          onMouseLeave={() => {
            setIsScrubberHovered(false);
            if (!isScrubbing) {
              setHoveredScrubMilestone(null);
              setScrubberYPercent(null);
            }
          }}
        >
          {/* Floating month bubble */}
          {(isScrubbing || hoveredScrubMilestone || isScrubberHovered) && (
            <div
              className="absolute right-9 flex items-center gap-2 px-3 py-1.5 rounded-full bg-neutral-900/90 dark:bg-neutral-800/95 text-white border border-white/20 shadow-2xl backdrop-blur-xl whitespace-nowrap select-none pointer-events-none transition-all duration-150"
              style={{
                top:
                  scrubberYPercent !== null
                    ? `${Math.round(scrubberYPercent * 100)}%`
                    : "50%",
                transform: "translateY(-50%)",
              }}
            >
              <Icon name="schedule" size={13} className="text-amber-400" />
              <span className="text-xs font-semibold">
                {hoveredScrubMilestone?.title ||
                  activeMonthTitle ||
                  monthMilestones[0]?.title}
              </span>
              <span className="text-[10px] text-white/70 font-mono bg-white/15 px-1.5 py-0.5 rounded-full">
                {hoveredScrubMilestone?.itemCount ??
                  groupedSections.find(
                    (g) =>
                      g.title ===
                      (activeMonthTitle || monthMilestones[0]?.title),
                  )?.items.length ??
                  0}
              </span>
            </div>
          )}

          {/* Vertical Track with Milestone dots */}
          <div
            ref={scrubberTrackRef}
            onPointerDown={handleScrubberPointerDown}
            onPointerMove={handleScrubberPointerMove}
            onPointerUp={handleScrubberPointerUp}
            onPointerCancel={handleScrubberPointerUp}
            className="w-5 py-3 px-1 flex flex-col justify-between items-center rounded-full bg-neutral-900/70 dark:bg-neutral-800/80 backdrop-blur-md border border-white/15 shadow-lg cursor-ns-resize transition-all hover:w-6 hover:bg-neutral-900/85 touch-none"
            style={{
              height: `${Math.min(360, Math.max(140, monthMilestones.length * 28))}px`,
            }}
            title="Drag or click to jump by month"
          >
            {monthMilestones.map((m) => {
              const isActive =
                (activeMonthTitle || monthMilestones[0]?.title) === m.title;
              return (
                <button
                  type="button"
                  key={m.title}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    rowVirtualizer.scrollToIndex(m.rowIndex, {
                      align: "start",
                    });
                    setActiveMonthTitle(m.title);
                    setHoveredScrubMilestone({
                      title: m.title,
                      itemCount: m.itemCount,
                    });
                    const track = scrubberTrackRef.current;
                    if (track) {
                      const rect = track.getBoundingClientRect();
                      const dotRect = (
                        e.currentTarget as HTMLElement
                      ).getBoundingClientRect();
                      const relY = Math.max(
                        0,
                        Math.min(
                          1,
                          (dotRect.top + dotRect.height / 2 - rect.top) /
                            rect.height,
                        ),
                      );
                      setScrubberYPercent(relY);
                    }
                  }}
                  onMouseEnter={(e) => {
                    setIsScrubberHovered(true);
                    setHoveredScrubMilestone({
                      title: m.title,
                      itemCount: m.itemCount,
                    });
                    const track = scrubberTrackRef.current;
                    if (track) {
                      const rect = track.getBoundingClientRect();
                      const dotRect = (
                        e.currentTarget as HTMLElement
                      ).getBoundingClientRect();
                      const relY = Math.max(
                        0,
                        Math.min(
                          1,
                          (dotRect.top + dotRect.height / 2 - rect.top) /
                            rect.height,
                        ),
                      );
                      setScrubberYPercent(relY);
                    }
                  }}
                  className={`w-full flex items-center justify-center py-1 transition-all cursor-pointer group/dot focus:outline-none ${
                    isActive
                      ? "scale-125"
                      : "hover:scale-125 opacity-70 hover:opacity-100"
                  }`}
                  aria-label={`Jump to ${m.title} (${m.itemCount} items)`}
                  title={`${m.title} (${m.itemCount} items)`}
                >
                  <div
                    className={`rounded-full transition-all ${
                      isActive
                        ? "w-2.5 h-2.5 bg-amber-400 shadow-sm ring-2 ring-amber-400/40"
                        : "w-1.5 h-1.5 bg-white/60 group-hover/dot:bg-white group-hover/dot:scale-125"
                    }`}
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const TimelineGrid = React.memo(TimelineGridComponent);
