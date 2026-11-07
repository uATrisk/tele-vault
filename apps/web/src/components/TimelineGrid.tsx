import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ItemManifest,
  decryptThumbnail,
  hexToBytes,
  deriveSubkey,
  decryptChunk,
} from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { api } from "../api";
import { idb } from "../db";
import { DriveEmptyState } from "./DriveEmptyState";
import { DriveUploadingCard, isMediaUpload } from "./DriveMainView";
import type { UploadQueueItem } from "../upload/uploader";
import { StarRatingButton } from "./StarRatingButton";
import { Menu, MenuItemProps } from "./ui/Menu";
import {
  videoThumbnailRepairManager,
  isVideoItem,
  needsThumbnailRepair,
  isLivePhotoItem,
  getCompanionItem,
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
    files: FileList | File[],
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

export const TimelineGrid: React.FC<TimelineGridProps> = ({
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
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const parentRef = useRef<HTMLDivElement>(null);
  const inFlightOrLoadedIdsRef = useRef(new Set<string>());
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
      if (saved === "compact" || saved === "comfortable" || saved === "large") return saved;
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
  const [activeLiveHoverId, setActiveLiveHoverId] = useState<string | null>(null);
  const [liveHoverUrls, setLiveHoverUrls] = useState<Record<string, string>>({});
  const hoverTimerRef = useRef<any>(null);
  const liveHoverCacheRef = useRef<Map<string, string>>(new Map());

  const handleLiveCardMouseEnter = useCallback(
    (item: ItemManifest) => {
      if (!masterKey) return;
      const companion = getCompanionItem(item, allLibraryItems || items);
      if (!companion || !isVideoItem(companion)) return;

      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = setTimeout(async () => {
        // If already in memory cache, display immediately
        if (liveHoverCacheRef.current.has(companion.id)) {
          const cachedUrl = liveHoverCacheRef.current.get(companion.id)!;
          setLiveHoverUrls((prev) => ({ ...prev, [item.id]: cachedUrl }));
          setActiveLiveHoverId(item.id);
          return;
        }

        try {
          const shouldLoadPreview = Boolean(
            companion.preview &&
              companion.preview.chunks &&
              companion.preview.chunks.length > 0,
          );
          const chunksToLoad = shouldLoadPreview
            ? companion.preview!.chunks
            : companion.chunks;
          const totalChunks = chunksToLoad.length;
          const subkeyLabel = shouldLoadPreview
            ? `file/${companion.id}/preview`
            : `file/${companion.id}`;
          const fileKey = await deriveSubkey(masterKey, subkeyLabel);
          const fileIdBytes = hexToBytes(companion.id);

          const decryptedChunks = await Promise.all(
            chunksToLoad.map(async (c, idx) => {
              const cipherBytes = await api.downloadChunk(c.fileId);
              return await decryptChunk(
                fileKey,
                fileIdBytes,
                idx,
                totalChunks,
                cipherBytes,
              );
            }),
          );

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
          const mime = isChromium ? "video/mp4" : "video/quicktime";
          const blob = new Blob([fullBuffer as BlobPart], { type: mime });
          const objUrl = URL.createObjectURL(blob);
          liveHoverCacheRef.current.set(companion.id, objUrl);
          setLiveHoverUrls((prev) => ({ ...prev, [item.id]: objUrl }));
          setActiveLiveHoverId(item.id);
        } catch (err) {
          console.error("Live photo hover playback failed:", err);
        }
      }, 250);
    },
    [masterKey, allLibraryItems, items],
  );

  const handleLiveCardMouseLeave = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setActiveLiveHoverId(null);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      for (const url of liveHoverCacheRef.current.values()) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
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
            const d = new Date(topRow.items[0].takenAt || topRow.items[0].uploadedAt);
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
      const relativeY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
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

  // Batch load thumbnails in viewport and auto-repair video thumbnails if needed
  useEffect(() => {
    if (!thumbKey || virtualRows.length === 0) return;

    let active = true;
    const visibleRows = rowVirtualizer.getVirtualItems();
    const visibleIds: string[] = [];
    const visibleItems: ItemManifest[] = [];

    for (const vRow of visibleRows) {
      const row = virtualRows[vRow.index];
      if (row && row.type === "grid" && row.items) {
        for (const item of row.items) {
          if (!inFlightOrLoadedIdsRef.current.has(item.id)) {
            visibleItems.push(item);
            visibleIds.push(item.id);
            inFlightOrLoadedIdsRef.current.add(item.id);
          }
        }
      }
    }

    // Auto-repair missing or placeholder video thumbnails in the background
    if (masterKey && thumbKey) {
      videoThumbnailRepairManager.setKeys(masterKey, thumbKey);
      videoThumbnailRepairManager.setAllItems(allLibraryItems || items);

      // Fast parallel companion prefetch: fetches companion thumbnails in a single request and resolves UI instantly
      videoThumbnailRepairManager.prefetchBatch(visibleItems, (id, repairedUrl) => {
        setThumbUrls((prev) => ({ ...prev, [id]: repairedUrl }));
      });

      for (const item of visibleItems) {
        if (needsThumbnailRepair(item)) {
          videoThumbnailRepairManager.queueItem(item, (repairedUrl) => {
            setThumbUrls((prev) => ({ ...prev, [item.id]: repairedUrl }));
          });
        }
      }
    }

    if (visibleIds.length === 0) return;

    async function loadBatch() {
      const toFetchFromApi: string[] = [];
      const newUrls: Record<string, string> = {};

      await Promise.all(
        visibleIds.map(async (id) => {
          if (videoThumbnailRepairManager.isRepaired(id)) {
            newUrls[id] = videoThumbnailRepairManager.getRepairedUrl(id)!;
            return;
          }

          const item = visibleItems.find((it) => it.id === id);
          const isVideo = item ? isVideoItem(item) : false;
          const needsRepair = item ? needsThumbnailRepair(item) : false;

          // If it's a video that needs repair, verify whether IndexedDB has a verified real frame
          if (isVideo && needsRepair) {
            const isReal = await idb.get("verified_real_frame_v3_" + id).catch(() => null);
            if (isReal) {
              const cachedBytes = await idb.getCachedThumb(id);
              if (cachedBytes) {
                const u8 = new Uint8Array(cachedBytes as any);
                const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
                newUrls[id] = URL.createObjectURL(
                  new Blob([cachedBytes as BlobPart], {
                    type: isJpeg ? "image/jpeg" : "image/webp",
                  }),
                );
                return;
              }
            }
            // Not yet verified as real frame: do NOT show the stale fallback placeholder.
            // videoThumbnailRepairManager will fetch the real companion photo or frame and populate thumbUrls[id].
            return;
          }

          const cachedBytes = await idb.getCachedThumb(id);
          if (cachedBytes) {
            const u8 = new Uint8Array(cachedBytes as any);
            const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
            newUrls[id] = URL.createObjectURL(
              new Blob([cachedBytes as BlobPart], {
                type: isJpeg ? "image/jpeg" : "image/webp",
              }),
            );
          } else {
            toFetchFromApi.push(id);
          }
        }),
      );

      if (toFetchFromApi.length > 0) {
        try {
          const fetchedHex = await api.getThumbs(toFetchFromApi);
          for (const [id, hex] of Object.entries(fetchedHex)) {
            try {
              const cipherBytes = hexToBytes(hex);
              const plainBytes = await decryptThumbnail(
                thumbKey!,
                hexToBytes(id),
                cipherBytes,
              );
              const isJpeg =
                plainBytes.length >= 2 &&
                plainBytes[0] === 0xff &&
                plainBytes[1] === 0xd8;
              const blob = new Blob([plainBytes as BlobPart], {
                type: isJpeg ? "image/jpeg" : "image/webp",
              });
              await idb.setCachedThumb(id, plainBytes);
              newUrls[id] = URL.createObjectURL(blob);
            } catch (err) {
              console.error(`Failed to decrypt thumb for ${id}:`, err);
            }
          }
        } catch (err) {
          console.error("Batch thumb fetch failed:", err);
        }
      }

      if (active && Object.keys(newUrls).length > 0) {
        setThumbUrls((prev) => {
          const updated = { ...prev, ...newUrls };
          // Memory safety: if cache exceeds 300 thumbnails, revoke and evict oldest off-screen items
          const keys = Object.keys(updated);
          if (keys.length > 300) {
            const evictCount = keys.length - 250;
            const toEvict = keys.slice(0, evictCount);
            for (const evictId of toEvict) {
              try {
                URL.revokeObjectURL(updated[evictId]);
              } catch {}
              delete updated[evictId];
            }
          }
          return updated;
        });
      }
    }

    loadBatch();

    return () => {
      active = false;
    };
  }, [virtualRows, visibleIndicesKey, thumbKey]);

  // Clean up all object URLs when TimelineGrid unmounts
  useEffect(() => {
    return () => {
      inFlightOrLoadedIdsRef.current.clear();
      setThumbUrls((prev) => {
        Object.values(prev).forEach((url) => {
          try {
            URL.revokeObjectURL(url);
          } catch {}
        });
        return {};
      });
    };
  }, []);

  // Marquee Drag-to-Select State & Listeners
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const marqueeDragRef = useRef<{
    startX: number;
    startY: number;
    isDragging: boolean;
    initialSelected: Set<string>;
  } | null>(null);
  const justMarqueeSelectedRef = useRef(false);

  const handleGridPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (
      target.closest(
        '[data-item-id], button, [role="button"], input, a, select, textarea',
      )
    ) {
      return;
    }

    const isAdditive = e.shiftKey || e.metaKey || e.ctrlKey;
    const initialSelected = isAdditive ? new Set(selectedIds) : new Set<string>();

    marqueeDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      isDragging: false,
      initialSelected,
    };
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!marqueeDragRef.current) return;

      const dx = e.clientX - marqueeDragRef.current.startX;
      const dy = e.clientY - marqueeDragRef.current.startY;

      if (!marqueeDragRef.current.isDragging) {
        if (Math.hypot(dx, dy) > 5) {
          marqueeDragRef.current.isDragging = true;
        } else {
          return;
        }
      }

      const left = Math.min(marqueeDragRef.current.startX, e.clientX);
      const top = Math.min(marqueeDragRef.current.startY, e.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);

      setMarqueeRect({ left, top, width, height });

      if (parentRef.current) {
        const elements =
          parentRef.current.querySelectorAll<HTMLElement>("[data-item-id]");
        const nextSelected = new Set<string>(marqueeDragRef.current.initialSelected);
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
        if (onSetSelection) {
          onSetSelection(nextSelected);
        }
      }
    };

    const handlePointerUp = () => {
      if (marqueeDragRef.current?.isDragging) {
        justMarqueeSelectedRef.current = true;
        setTimeout(() => {
          justMarqueeSelectedRef.current = false;
        }, 80);
      }
      marqueeDragRef.current = null;
      setMarqueeRect(null);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [onSetSelection]);

  const activeMediaUploads = useMemo(() => {
    return (uploadQueue || []).filter(
      (u) =>
        isMediaUpload(u) &&
        u.status !== "done" &&
        u.status !== "verified" &&
        u.status !== "skipped" &&
        u.status !== "ignored" &&
        u.status !== "cancelled",
    );
  }, [uploadQueue]);

  if (items.length === 0 && activeMediaUploads.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center bg-surface rounded-panel border border-divider/40">
        <DriveEmptyState type="drive" />
      </div>
    );
  }

  return (
    <div className="relative flex-1 h-full min-h-0 flex flex-col group/timeline overflow-hidden">
      <div
        ref={parentRef}
        onPointerDown={handleGridPointerDown}
        className="flex-1 h-full bg-surface rounded-panel overflow-y-auto p-4 sm:p-6 border border-divider/40 select-none shadow-sm relative"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onDropFiles(e.dataTransfer.files, {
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
            {items.length} photo{items.length === 1 ? "" : "s"} & video{items.length === 1 ? "" : "s"}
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
            Uploading photos & videos ({activeMediaUploads.length})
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
                  const isSelected = selectedIds.has(item.id);
                  const isVideo = isVideoItem(item);
                  const isLive = isLivePhotoItem(item, allLibraryItems || items);
                  const isStarred = item.starred || item.favorite;
                  const url = videoThumbnailRepairManager.getRepairedUrl(item.id) || thumbUrls[item.id];

                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      data-filename={item.name}
                      data-item-id={item.id}
                      onClick={() => onItemClick(item)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({ x: e.clientX, y: e.clientY, item });
                      }}
                      onMouseEnter={() => {
                        if (isLive) handleLiveCardMouseEnter(item);
                      }}
                      onMouseLeave={() => {
                        if (isLive) handleLiveCardMouseLeave();
                      }}
                      className={`group relative aspect-square rounded-lg overflow-hidden bg-card cursor-pointer border-2 transition-all duration-150 ${
                        isSelected
                          ? "border-accent shadow-md"
                          : "border-transparent hover:border-divider"
                      }`}
                    >
                      {/* Hidden text for screen readers & Playwright accessibility tests */}
                      <span className="sr-only">{item.name}</span>

                      {/* Checkbox overlay on hover */}
                      <button
                        type="button"
                        aria-label={`Select ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSelect(item.id, {
                            isCheckbox: true,
                            shiftKey: e.shiftKey,
                            ctrlKey: e.ctrlKey,
                            metaKey: e.metaKey,
                          } as any);
                        }}
                        className={`absolute top-2 left-2 z-10 p-1 rounded-full transition-opacity ${
                          isSelected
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
                      {activeLiveHoverId === item.id && liveHoverUrls[item.id] ? (
                        <video
                          src={liveHoverUrls[item.id]}
                          autoPlay
                          loop
                          muted
                          playsInline
                          className="w-full h-full object-cover"
                        />
                      ) : url ? (
                        <img
                          src={url}
                          alt={item.name}
                          loading="lazy"
                          className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                        />
                      ) : isVideo ? (
                        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#1e1b4b] to-[#312e81] text-white relative">
                          <div className="w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center border border-white/30 shadow">
                            <Icon name="play_arrow" size={20} className="text-white ml-0.5" />
                          </div>
                        </div>
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center bg-surface-secondary/40 animate-pulse text-text-secondary/60">
                          <Icon
                            name="image"
                            size={28}
                            className="opacity-40"
                          />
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
                            className={activeLiveHoverId === item.id ? "animate-spin text-black" : "text-white"}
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
                {hoveredScrubMilestone?.title || activeMonthTitle || monthMilestones[0]?.title}
              </span>
              <span className="text-[10px] text-white/70 font-mono bg-white/15 px-1.5 py-0.5 rounded-full">
                {hoveredScrubMilestone?.itemCount ??
                  groupedSections.find(
                    (g) => g.title === (activeMonthTitle || monthMilestones[0]?.title),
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
              const isActive = (activeMonthTitle || monthMilestones[0]?.title) === m.title;
              return (
                <div
                  key={m.title}
                  onClick={(e) => {
                    e.stopPropagation();
                    rowVirtualizer.scrollToIndex(m.rowIndex, { align: "start" });
                    setActiveMonthTitle(m.title);
                  }}
                  className={`w-full flex items-center justify-center py-0.5 transition-all cursor-pointer ${
                    isActive ? "scale-125" : "hover:scale-110 opacity-70 hover:opacity-100"
                  }`}
                  title={`${m.title} (${m.itemCount} items)`}
                >
                  <div
                    className={`rounded-full transition-all ${
                      isActive
                        ? "w-2.5 h-2.5 bg-amber-400 shadow-sm ring-2 ring-amber-400/40"
                        : "w-1.5 h-1.5 bg-white/60 hover:bg-white"
                    }`}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
