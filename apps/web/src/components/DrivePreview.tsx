import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import { createPortal } from "react-dom";
import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  decryptThumbnail,
  hexToBytes,
  sha256Sync,
} from "@televault/crypto";
import { idb } from "../db";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Button } from "./ui/Button";
import { Tooltip } from "./ui/Tooltip";
import { toast } from "./ui/Toaster";
import { downloadItemFile } from "../utils/streamDownload";
import { VideoPlayer } from "./VideoPlayer";
import { AudioPlayer } from "./AudioPlayer";
import { PdfViewer } from "./PdfViewer";
import { TextViewer } from "./TextViewer";
import { StarRatingButton } from "./StarRatingButton";
import { getFileTypeMeta, isTextFile } from "../utils/fileType";
import {
  formatBytes,
  formatRecordedAndUploadedDates,
} from "../utils/folderTree";
import { parseExifFromBuffer, ExifData } from "../utils/exifParser";
import {
  videoThumbnailRepairManager,
  isLivePhotoItem,
  getCompanionItem,
  isVideoItem,
} from "../utils/repairThumbnails";
import {
  calculateZoomFactor,
  clampZoom,
  calculatePointerCenteredPan,
  clampPanToViewport,
} from "../utils/imageZoom";
import { thumbnailQueue } from "../utils/thumbnailQueue";
import { createVideoStreamSession } from "../utils/videoStream";
import { copyToClipboard } from "../lib/utils";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";
import { api } from "../api";
import { motion } from "motion/react";
import { useDrag, usePinch } from "@use-gesture/react";

interface DrivePreviewProps {
  item: ItemManifest;
  allItems: ItemManifest[];
  allLibraryItems?: ItemManifest[];
  masterKey: CryptoKey;
  onClose: () => void;
  onNext: () => void;
  onPrev: () => void;
  onToggleStar: (item: ItemManifest) => void;
  onRate?: (item: ItemManifest, rating: number) => void;
  onTrash: (item: ItemManifest) => void;
  onOpenDetails?: () => void;
  onRename?: (item: ItemManifest) => void;
  onItemUpdated?: (item: ItemManifest) => void;
  isTrashView?: boolean;
  onRestore?: (item: ItemManifest) => void;
  onDeleteForever?: (item: ItemManifest) => void;
  onSelectItem?: (item: ItemManifest) => void;
}

/**
 * Downloads and decrypts an array of chunks in parallel with a bounded concurrency pool.
 * Significantly faster than serial chunk downloading for multi-chunk media.
 */
async function fetchAndDecryptChunksParallel(
  chunks: Array<{ fileId: string; size: number }>,
  fileKey: CryptoKey,
  fileIdBytes: Uint8Array,
  isActive: () => boolean,
  onProgress?: (completed: number, total: number) => void,
  concurrency = 3,
): Promise<Uint8Array | null> {
  const total = chunks.length;
  if (total === 0) return new Uint8Array(0);

  const plainChunks: Uint8Array[] = new Array(total);
  let completed = 0;
  let nextIdx = 0;

  const workers = Array.from(
    { length: Math.min(concurrency, total) },
    async () => {
      while (nextIdx < total) {
        if (!isActive()) return;
        const idx = nextIdx++;
        const c = chunks[idx];
        const cipherBytes = await api.downloadChunk(c.fileId);
        if (!isActive()) return;
        const plainBytes = await decryptChunk(
          fileKey,
          fileIdBytes,
          idx,
          total,
          cipherBytes,
        );
        plainChunks[idx] = plainBytes;
        completed++;
        onProgress?.(completed, total);
      }
    },
  );

  await Promise.all(workers);
  if (!isActive()) return null;

  let totalLength = 0;
  for (let i = 0; i < total; i++) {
    if (!plainChunks[i]) return null;
    totalLength += plainChunks[i].byteLength;
  }

  const fullBuffer = new Uint8Array(totalLength);
  let offset = 0;
  for (let i = 0; i < total; i++) {
    fullBuffer.set(plainChunks[i], offset);
    offset += plainChunks[i].byteLength;
  }
  return fullBuffer;
}

export const DrivePreview: React.FC<DrivePreviewProps> = ({
  item,
  allItems,
  allLibraryItems,
  masterKey,
  onClose,
  onNext,
  onPrev,
  onToggleStar,
  onRate,
  onTrash,
  onOpenDetails,
  onRename,
  onItemUpdated,
  isTrashView,
  onRestore,
  onDeleteForever,
  onSelectItem,
}) => {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaBlob, setMediaBlob] = useState<Blob | null>(null);
  const [posterUrl, setPosterUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState<string>(
    "Decrypting media...",
  );
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const imageContainerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const isPointerDownRef = useRef(false);
  const pointerStartRef = useRef({ x: 0, y: 0 });
  const panStartRef = useRef({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const mediaBlobRef = useRef<Blob | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const [showCreatePreviewConfirm, setShowCreatePreviewConfirm] =
    useState(false);
  const [isGeneratingPreview, setIsGeneratingPreview] = useState(false);
  const [previewGenStage, setPreviewGenStage] = useState<string | null>(null);
  const [previewGenError, setPreviewGenError] = useState<string | null>(null);
  const [previewTrigger, setPreviewTrigger] = useState(0);
  const [forcePlayOriginal, setForcePlayOriginal] = useState(false);

  const meta = getFileTypeMeta(item.mime, item.kind, item.name);
  const isVid = meta.category === "video" || item.mime.startsWith("video/");
  const isRawImage =
    /\.(dng|raw|cr2|cr3|nef|arw|orf|rw2|pef|raf|srw|tiff?|heic|heif)$/i.test(
      item.name,
    ) ||
    item.mime.includes("raw") ||
    item.mime.includes("heic") ||
    item.mime.includes("heif") ||
    item.mime.includes("tiff") ||
    item.mime.includes("x-canon") ||
    item.mime.includes("x-nikon") ||
    item.mime.includes("x-sony") ||
    item.mime.includes("x-adobe-dng");
  const isImg =
    meta.category === "image" || item.mime.startsWith("image/") || isRawImage;
  const canStreamOriginalVideo =
    isVid &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    Boolean(navigator.serviceWorker.controller);
  const isPlayableVideo =
    isVid && (item.size <= 250 * 1024 * 1024 || canStreamOriginalVideo);
  const isSmallVideo = isVid && item.size <= 10 * 1024 * 1024;
  const currentIndex = allItems.findIndex((i) => i.id === item.id);
  const isStarred = Boolean(
    item.starred || item.favorite || (item.rating && item.rating > 0),
  );
  const itemRating = item.rating || (isStarred ? 5 : 0);
  const [showInfo, setShowInfo] = useState(false);
  const [exifData, setExifData] = useState<ExifData | null>(null);
  const [copiedExifField, setCopiedExifField] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const preloadedBlobsRef = useRef<
    Map<string, { url: string; blob?: Blob; viewerBlob?: Blob }>
  >(new Map());
  const streamSessionRef = useRef<{
    streamUrl: string;
    cleanup: () => void;
  } | null>(null);
  const [viewOriginalImage, setViewOriginalImage] = useState(false);
  const [originalLoadFailed, setOriginalLoadFailed] = useState(false);

  const libraryItems = allLibraryItems || allItems;
  const companionItem = useMemo(
    () => getCompanionItem(item, libraryItems),
    [item, libraryItems],
  );
  const isLive = Boolean(companionItem || isLivePhotoItem(item, libraryItems));
  const isLiveVid = isLive && isVid;
  const canRenderOriginal = isImg && !isRawImage && !originalLoadFailed;
  const hasPreviewToSwitch = Boolean(
    item.preview?.chunks && item.preview.chunks.length > 0,
  );
  const canSwitchVideoOriginal =
    isVid &&
    !isLiveVid &&
    (item.size <= 250 * 1024 * 1024 || canStreamOriginalVideo);
  const shouldShowResolutionSwitcher =
    (canRenderOriginal || canSwitchVideoOriginal) &&
    hasPreviewToSwitch &&
    item.size > (item.preview?.size || 0);
  const isViewingOriginal = isImg ? viewOriginalImage : forcePlayOriginal;

  const handleSelectOriginalMode = useCallback(
    (useOriginal: boolean) => {
      if (isImg) {
        setViewOriginalImage(useOriginal);
        return;
      }
      setForcePlayOriginal(useOriginal);
      setIsLoading(true);
    },
    [isImg],
  );

  // Ensure we never stay in original view mode if original cannot be rendered
  useEffect(() => {
    if (isImg && !canRenderOriginal && viewOriginalImage) {
      setViewOriginalImage(false);
    }
  }, [isImg, canRenderOriginal, viewOriginalImage]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);

  const blurPlaceholder = useMemo(() => {
    return thumbnailQueue.getBlurPlaceholder(item.id, item.thumbHash);
  }, [item.id, item.thumbHash]);

  const cachedThumbUrl = useMemo(() => {
    return thumbnailQueue.getCachedUrl(item.id);
  }, [item.id]);

  const [isImgLoaded, setIsImgLoaded] = useState(false);
  const [dismissDragY, setDismissDragY] = useState(0);
  const [isDismissDragging, setIsDismissDragging] = useState(false);

  const [isPlayingLiveMotion, setIsPlayingLiveMotion] = useState(false);
  const [liveMotionUrl, setLiveMotionUrl] = useState<string | null>(null);
  const [isLoadingLiveMotion, setIsLoadingLiveMotion] = useState(false);

  // Instant visual poster for Live Photos & videos
  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!isVid && !isLive) return;

    const targetId = companionItem?.id || item.id;

    // 1. Check in-memory thumbnail cache synchronously
    const memCached = thumbnailQueue.getCachedUrl(targetId);
    if (memCached) {
      setPosterUrl(memCached);
      return;
    }

    // 2. Check IndexedDB cached thumbnail
    (async () => {
      try {
        const cached = await idb.getCachedThumb(targetId);
        if (cached && active) {
          const u8 = new Uint8Array(cached as any);
          const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
          const blob = new Blob([cached as BlobPart], {
            type: isJpeg ? "image/jpeg" : "image/webp",
          });
          createdUrl = URL.createObjectURL(blob);
          setPosterUrl(createdUrl);
          return;
        }

        // 3. Fallback: Request via thumbnailQueue / API
        if (active && masterKey) {
          const thumbKey = await deriveSubkey(masterKey, "thumb");
          if (!active) return;
          thumbnailQueue.request(targetId, thumbKey, (url) => {
            if (active && url) {
              setPosterUrl(url);
            }
          });
        }
      } catch {}
    })();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [item.id, isVid, isLive, companionItem?.id, masterKey]);

  const [isSlideshow, setIsSlideshow] = useState(false);
  const [slideshowSpeed, setSlideshowSpeed] = useState<number>(3.5);
  const [isChromeHidden, setIsChromeHidden] = useState(false);

  const handleCopyExif = (value: string, fieldName: string) => {
    try {
      navigator.clipboard?.writeText(value);
      setCopiedExifField(fieldName);
      setTimeout(() => setCopiedExifField(null), 1500);
    } catch {}
  };

  // Auto-hide chrome during slideshow on mouse inactivity
  useEffect(() => {
    if (!isSlideshow) {
      setIsChromeHidden(false);
      return;
    }
    let idleTimer: NodeJS.Timeout;
    const reportActivity = () => {
      setIsChromeHidden(false);
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        setIsChromeHidden(true);
      }, 2500);
    };

    window.addEventListener("pointermove", reportActivity);
    window.addEventListener("mousemove", reportActivity);
    window.addEventListener("keydown", reportActivity);
    idleTimer = setTimeout(() => {
      setIsChromeHidden(true);
    }, 2500);

    return () => {
      window.removeEventListener("pointermove", reportActivity);
      window.removeEventListener("mousemove", reportActivity);
      window.removeEventListener("keydown", reportActivity);
      clearTimeout(idleTimer);
    };
  }, [isSlideshow]);

  // Slideshow auto-advance interval
  useEffect(() => {
    if (!isSlideshow || allItems.length <= 1) return;
    const interval = setInterval(() => {
      onNext();
    }, slideshowSpeed * 1000);
    return () => clearInterval(interval);
  }, [isSlideshow, slideshowSpeed, onNext, allItems.length]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      previewContainerRef.current?.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }, []);

  useDialogFocusTrap(previewContainerRef, true);

  // Cleanup all preloaded blob URLs when DrivePreview unmounts
  useEffect(() => {
    return () => {
      preloadedBlobsRef.current.forEach((entry) => {
        try {
          URL.revokeObjectURL(entry.url);
        } catch {}
      });
      preloadedBlobsRef.current.clear();
    };
  }, []);

  const previewBadgeText = useMemo(() => {
    if (isImg) {
      if (isRawImage) {
        return null;
      }
      if (viewOriginalImage) {
        return `Original (${formatBytes(item.size)})`;
      }
      return item.preview ? "Preview" : null;
    }
    if (isLive && isVid) {
      if (item.preview) {
        return item.preview.isSampled
          ? "Live Motion (144p)"
          : "Live Motion Clip";
      }
      return "Live Motion Clip";
    }
    if (isVid && (forcePlayOriginal || (isSmallVideo && !item.preview))) {
      return `Original (${formatBytes(item.size)})`;
    }
    if (item.preview) {
      const p = item.preview;
      if (p.kind === "video") {
        const shortEdge = Math.min(p.width || 9999, p.height || 9999);
        const isLegacy144p =
          p.generator === "canvas-fallback" ||
          p.generator === "mediarecorder-144p" ||
          p.generator === "webcodecs-144p" ||
          shortEdge <= 180;
        const isSilent =
          p.hasAudio === false ||
          p.generator === "canvas-fallback" ||
          p.generator === "mediarecorder-144p" ||
          p.generator === "mediarecorder-canvas" ||
          p.generator === "webcodecs-canvas" ||
          p.generator === "webcodecs-144p" ||
          Boolean((p as any).isSilentFallback);

        if (isLegacy144p) {
          return isSilent ? "144p Preview (no sound)" : "144p Preview";
        }
        if (isSilent) {
          return "Preview (no sound)";
        }
        return p.isSampled ? "Sampled preview" : "360p Preview";
      }
      return `Preview JPEG (${p.width || 2560}×${p.height || 1440})`;
    }
    return null;
  }, [
    item.preview,
    item.name,
    forcePlayOriginal,
    isVid,
    isSmallVideo,
    item.size,
    isImg,
    isRawImage,
    viewOriginalImage,
  ]);

  const formattedDate = useMemo(() => {
    return formatRecordedAndUploadedDates(item);
  }, [item]);

  const formattedDuration = useMemo(() => {
    const durMs = item.durationMs || item.preview?.durationMs;
    if (!durMs) return null;
    const totalSec = Math.floor(durMs / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  }, [item]);

  // Decrypt media chunks into blob (plays preview if available; videos never auto-download original)
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    let tempThumbUrl: string | null = null;
    mediaBlobRef.current = null;
    setMediaBlob(null);
    const cacheKey = (id: string, isOriginal: boolean) =>
      `${id}:${isOriginal ? "orig" : "prev"}`;
    setIsLoading(true);
    setIsImgLoaded(false);
    setDismissDragY(0);
    setZoom(1);
    setPan({ x: 0, y: 0 });

    const triggerPreloadNearby = () => {
      // Preload next and previous items for instant 0ms browsing
      const targetsToPreload: ItemManifest[] = [];
      if (allItems.length > 1 && currentIndex !== -1) {
        const nextIdx = (currentIndex + 1) % allItems.length;
        const prevIdx = (currentIndex - 1 + allItems.length) % allItems.length;
        if (nextIdx !== currentIndex) targetsToPreload.push(allItems[nextIdx]);
        if (prevIdx !== currentIndex && prevIdx !== nextIdx)
          targetsToPreload.push(allItems[prevIdx]);
      }

      for (const targetItem of targetsToPreload) {
        if (!targetItem) continue;
        const targetCacheKey = cacheKey(targetItem.id, false);
        if (preloadedBlobsRef.current.has(targetCacheKey)) continue;

        (async () => {
          try {
            if (!active) return;

            // Keep preloaded cache size under 10 items to prevent memory bloat (never evict active entry)
            const activeEntryKey = cacheKey(
              item.id,
              !isRawImage &&
                (viewOriginalImage ||
                  forcePlayOriginal ||
                  !(item.preview?.chunks && item.preview.chunks.length > 0)),
            );
            if (preloadedBlobsRef.current.size > 10) {
              for (const [candidateKey, oldEntry] of preloadedBlobsRef.current.entries()) {
                if (candidateKey === activeEntryKey) continue;
                if (oldEntry?.url) URL.revokeObjectURL(oldEntry.url);
                preloadedBlobsRef.current.delete(candidateKey);
                break;
              }
            }

            // 1. If target item has a video/RAW preview, preload the preview chunks in parallel
            if (
              targetItem.preview &&
              targetItem.preview.chunks &&
              targetItem.preview.chunks.length > 0
            ) {
              const fileKey = await deriveSubkey(
                masterKey,
                `file/${targetItem.id}/preview`,
              );
              if (!active) return;
              const fileIdBytes = hexToBytes(targetItem.id);
              const fullBuffer = await fetchAndDecryptChunksParallel(
                targetItem.preview.chunks,
                fileKey,
                fileIdBytes,
                () => active,
                undefined,
                3,
              );
              if (!active || !fullBuffer) return;

              if (
                targetItem.preview.sha256 &&
                sha256Sync(fullBuffer) !== targetItem.preview.sha256
              ) {
                return;
              }

              const blob = new Blob([fullBuffer as BlobPart], {
                type: targetItem.preview.mime,
              });
              const u = URL.createObjectURL(blob);
              if (!active) {
                URL.revokeObjectURL(u);
                return;
              }
              preloadedBlobsRef.current.set(targetCacheKey, {
                url: u,
                viewerBlob: blob,
              });
              return;
            }

            // 2. If target item is a photo without a separate preview, warm the thumbnail cache
            const targetMeta = getFileTypeMeta(
              targetItem.mime,
              targetItem.kind,
              targetItem.name,
            );
            if (
              targetMeta.category === "image" ||
              targetItem.mime.startsWith("image/")
            ) {
              const cached = await idb.getCachedThumb(targetItem.id);
              if (!active) return;
              if (!cached) {
                const thumbKey = await deriveSubkey(masterKey, "thumb");
                if (!active) return;
                thumbnailQueue.request(targetItem.id, thumbKey, () => {});
              }
            }
          } catch {}
        })();
      }
    };

    async function loadFullMedia() {
      streamSessionRef.current?.cleanup();
      streamSessionRef.current = null;

      if (!meta.previewable) {
        setIsLoading(false);
        return;
      }

      const isVid = meta.category === "video" || item.mime.startsWith("video/");
      const isRawImage = /\.(dng|raw|cr2|nef|arw|tiff?|heic|heif)$/i.test(
        item.name,
      );
      const isImg =
        meta.category === "image" ||
        item.mime.startsWith("image/") ||
        isRawImage;
      const isPreviewAvailable = Boolean(
        item.preview && item.preview.chunks && item.preview.chunks.length > 0,
      );
      const wantOriginal =
        !isRawImage &&
        (viewOriginalImage || forcePlayOriginal || !isPreviewAvailable);
      const itemCacheKey = cacheKey(item.id, wantOriginal);

      // Check mode-matched preloaded cache first for instant playback
      const cachedEntry = preloadedBlobsRef.current.get(itemCacheKey);
      if (cachedEntry) {
        mediaBlobRef.current = cachedEntry.blob ?? null;
        setMediaBlob(cachedEntry.blob ?? cachedEntry.viewerBlob ?? null);
        objectUrl = cachedEntry.url;
        setMediaUrl(objectUrl);
        setIsLoading(false);
        triggerPreloadNearby();
        return;
      }

      // 1. Instant Image Preview (RAW/DNG & Photos):
      // Display the decrypted grid thumbnail immediately while higher-res media loads
      let thumbLoaded = false;
      if (isImg) {
        try {
          const cachedThumb = await idb.getCachedThumb(item.id);
          if (cachedThumb && active) {
            const u8 = new Uint8Array(cachedThumb as any);
            const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
            const parsed = parseExifFromBuffer(u8);
            if (parsed) setExifData(parsed);
            const thumbBlob = new Blob([cachedThumb as BlobPart], {
              type: isJpeg ? "image/jpeg" : "image/webp",
            });
            tempThumbUrl = URL.createObjectURL(thumbBlob);
            setMediaUrl(tempThumbUrl);
            setIsLoading(false);
            thumbLoaded = true;
          }
        } catch {}

        if (!thumbLoaded && active) {
          try {
            const thumbKey = await deriveSubkey(masterKey, "thumb");
            const thumbs = await api.getThumbs([item.id]);
            if (thumbs[item.id] && active) {
              const cipherBytes = hexToBytes(thumbs[item.id]);
              const decrypted = await decryptThumbnail(
                thumbKey,
                hexToBytes(item.id),
                cipherBytes,
              );
              const isJpeg =
                decrypted.length >= 2 &&
                decrypted[0] === 0xff &&
                decrypted[1] === 0xd8;
              const parsed = parseExifFromBuffer(new Uint8Array(decrypted));
              if (parsed) setExifData(parsed);
              const thumbBlob = new Blob([new Uint8Array(decrypted)], {
                type: isJpeg ? "image/jpeg" : "image/webp",
              });
              tempThumbUrl = URL.createObjectURL(thumbBlob);
              setMediaUrl(tempThumbUrl);
              setIsLoading(false);
              thumbLoaded = true;
              idb
                .setCachedThumb(item.id, new Uint8Array(decrypted))
                .catch(() => {});
            }
          } catch {}
        }

        // For RAW camera images (.dng, .raw, etc.), browsers cannot decode raw sensor streams in <img>.
        // Upgrade from grid thumbnail to the 2560px JPEG preview when available, and never load raw sensor bytes into <img>.
        if (isRawImage) {
          if (item.preview?.chunks && item.preview.chunks.length > 0) {
            try {
              const fileKey = await deriveSubkey(
                masterKey,
                `file/${item.id}/preview`,
              );
              const fileIdBytes = hexToBytes(item.id);
              const fullBuffer = await fetchAndDecryptChunksParallel(
                item.preview.chunks,
                fileKey,
                fileIdBytes,
                () => active,
                undefined,
                3,
              );
              if (!active || !fullBuffer) return;
              const blob = new Blob([fullBuffer as BlobPart], {
                type: item.preview.mime || "image/jpeg",
              });
              objectUrl = URL.createObjectURL(blob);
              preloadedBlobsRef.current.set(cacheKey(item.id, false), {
                url: objectUrl,
              });
              setMediaUrl(objectUrl);
              if (tempThumbUrl) {
                URL.revokeObjectURL(tempThumbUrl);
                tempThumbUrl = null;
              }
            } catch {}
          }
          setIsLoading(false);
          triggerPreloadNearby();
          return;
        }
      }

      // Tab Crash Prevention (Google Drive Pattern):
      // Only play preview if available, or if the user explicitly clicked "Play original",
      // or if this is a small video (<= 10 MB, e.g. iPhone Live Photos/short clips) which safely plays original.
      if (
        isVid &&
        !isPreviewAvailable &&
        !forcePlayOriginal &&
        !isSmallVideo &&
        !isLiveVid
      ) {
        setIsLoading(false);
        setMediaUrl(null);
        return;
      }

      try {
        const shouldLoadPreview =
          isPreviewAvailable && !forcePlayOriginal && !viewOriginalImage;

        if (
          isVid &&
          !shouldLoadPreview &&
          !isLiveVid &&
          item.size > 250 * 1024 * 1024
        ) {
          setLoadProgress("Starting encrypted video stream...");
          const session = await createVideoStreamSession(
            item,
            masterKey,
            false,
            (loaded, total) => {
              if (active) {
                setLoadProgress(`Streaming video part ${loaded}/${total}...`);
              }
            },
          );
          if (!active) {
            session?.cleanup();
            return;
          }
          if (session) {
            streamSessionRef.current = session;
            mediaBlobRef.current = null;
            setMediaBlob(null);
            setMediaUrl(session.streamUrl);
            setIsLoading(false);
            triggerPreloadNearby();
            return;
          }
          setForcePlayOriginal(false);
          setIsLoading(false);
          setLoadProgress(
            "Streaming requires Service Worker support. Download original to watch.",
          );
          return;
        }

        const chunksToLoad = shouldLoadPreview
          ? item.preview!.chunks
          : item.chunks;
        const totalChunks = chunksToLoad.length;
        const subkeyLabel = shouldLoadPreview
          ? `file/${item.id}/preview`
          : `file/${item.id}`;
        let targetMime = shouldLoadPreview ? item.preview!.mime : item.mime;
        const isChromium =
          typeof navigator !== "undefined" &&
          /Chrome|Chromium|Edg|Brave/i.test(navigator.userAgent);
        if (
          !targetMime ||
          targetMime === "application/octet-stream" ||
          targetMime === "video/quicktime"
        ) {
          const ext = item.name.split(".").pop()?.toLowerCase();
          if (ext === "mp4" || ext === "m4v") targetMime = "video/mp4";
          else if (ext === "webm") targetMime = "video/webm";
          else if (ext === "mov")
            targetMime = isChromium ? "video/mp4" : "video/quicktime";
          else if (ext === "mkv") targetMime = "video/x-matroska";
          else if (meta.category === "video") targetMime = "video/mp4";
          else if (ext === "mp3") targetMime = "audio/mpeg";
          else if (ext === "wav") targetMime = "audio/wav";
          else if (ext === "ogg") targetMime = "audio/ogg";
          else if (ext === "m4a" || ext === "aac") targetMime = "audio/mp4";
          else if (ext === "flac") targetMime = "audio/flac";
          else if (ext === "pdf") targetMime = "application/pdf";
          else if (isTextFile(item.mime, item.name)) targetMime = "text/plain";
        }
        if (meta.category === "pdf") targetMime = "application/pdf";
        else if (isTextFile(item.mime, item.name)) targetMime = "text/plain";

        const fileKey = await deriveSubkey(masterKey, subkeyLabel);
        const fileIdBytes = hexToBytes(item.id);

        const labelPrefix = shouldLoadPreview
          ? "Decrypting preview part"
          : "Decrypting part";

        let fullBuffer: Uint8Array | null = null;
        if (isLiveVid) {
          // Fast parallel chunk download for Live Photo motion clip (typically 1-3 chunks)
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
          if (!active) return;
          const totalBytes = decryptedChunks.reduce(
            (acc, c) => acc + c.byteLength,
            0,
          );
          fullBuffer = new Uint8Array(totalBytes);
          let offset = 0;
          for (const chunk of decryptedChunks) {
            fullBuffer.set(chunk, offset);
            offset += chunk.byteLength;
          }
        } else {
          fullBuffer = await fetchAndDecryptChunksParallel(
            chunksToLoad,
            fileKey,
            fileIdBytes,
            () => active,
            (completed, total) => {
              setLoadProgress(`${labelPrefix} ${completed}/${total}...`);
            },
            3,
          );
        }

        if (!active || !fullBuffer) return;

        // Integrity verification for preview chunk(s)
        if (shouldLoadPreview && item.preview?.sha256) {
          const actualSha = sha256Sync(fullBuffer);
          if (actualSha !== item.preview.sha256) {
            throw new Error(
              `Preview integrity check failed: expected ${item.preview.sha256.slice(0, 8)}..., got ${actualSha.slice(0, 8)}...`,
            );
          }
        }

        const parsed = parseExifFromBuffer(fullBuffer);
        if (parsed) setExifData(parsed);

        const blob = new Blob([fullBuffer as BlobPart], { type: targetMime });
        // Only set mediaBlobRef if this is the original file, so Download original never downloads the preview
        mediaBlobRef.current = shouldLoadPreview ? null : blob;
        objectUrl = URL.createObjectURL(blob);
        preloadedBlobsRef.current.set(cacheKey(item.id, !shouldLoadPreview), {
          url: objectUrl,
          blob: shouldLoadPreview ? undefined : blob,
          viewerBlob: blob,
        });
        if (active) {
          setMediaBlob(blob);
          setMediaUrl(objectUrl);
          if (tempThumbUrl) {
            URL.revokeObjectURL(tempThumbUrl);
            tempThumbUrl = null;
          }
          setIsLoading(false);
          triggerPreloadNearby();
        }
      } catch (err: any) {
        console.error("Failed to load media:", err);
        if (viewOriginalImage) {
          setOriginalLoadFailed(true);
          setViewOriginalImage(false);
        }
        if (active) {
          setIsLoading(false);
          if (!thumbLoaded) {
            setLoadProgress(
              `Decryption failed: ${err.message || "Unknown error"}`,
            );
          }
        }
      }
    }

    loadFullMedia();

    return () => {
      active = false;
      streamSessionRef.current?.cleanup();
      streamSessionRef.current = null;
      mediaBlobRef.current = null;
      if (tempThumbUrl) {
        URL.revokeObjectURL(tempThumbUrl);
      }
      if (
        objectUrl &&
        !Array.from(preloadedBlobsRef.current.values()).some(
          (entry) => entry.url === objectUrl,
        )
      ) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [
    item.id,
    item.preview,
    masterKey,
    meta.previewable,
    currentIndex,
    allItems,
    forcePlayOriginal,
    viewOriginalImage,
    previewTrigger,
  ]);

  useEffect(() => {
    setForcePlayOriginal(false);
    setViewOriginalImage(false);
    setOriginalLoadFailed(false);
    setExifData(null);
    setIsDownloading(false);
    setDownloadProgress(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsPlayingLiveMotion(false);
    setLiveMotionUrl(null);
    setIsLoadingLiveMotion(false);
    setPosterUrl(null);
  }, [item.id]);

  const playLiveMotion = useCallback(async () => {
    if (!companionItem || !masterKey) return;
    const liveCacheKey = `${companionItem.id}:live`;
    const cached = preloadedBlobsRef.current.get(liveCacheKey);
    if (cached) {
      setLiveMotionUrl(cached.url);
      setIsPlayingLiveMotion(true);
      return;
    }
    try {
      setIsLoadingLiveMotion(true);
      const shouldLoadPreview = Boolean(
        companionItem.preview &&
        companionItem.preview.chunks &&
        companionItem.preview.chunks.length > 0,
      );
      const chunksToLoad = shouldLoadPreview
        ? companionItem.preview!.chunks
        : companionItem.chunks;
      const totalChunks = chunksToLoad.length;
      const subkeyLabel = shouldLoadPreview
        ? `file/${companionItem.id}/preview`
        : `file/${companionItem.id}`;
      const fileKey = await deriveSubkey(masterKey, subkeyLabel);
      const fileIdBytes = hexToBytes(companionItem.id);

      // Fast parallel download across all companion chunks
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
      const blob = new Blob([fullBuffer], { type: mime });
      const objUrl = URL.createObjectURL(blob);
      preloadedBlobsRef.current.set(liveCacheKey, { url: objUrl, blob });
      setLiveMotionUrl(objUrl);
      setIsLoadingLiveMotion(false);
      setIsPlayingLiveMotion(true);
    } catch (err) {
      console.error("Failed to load Live Photo motion:", err);
      setIsLoadingLiveMotion(false);
    }
  }, [companionItem, masterKey]);

  // Silent background pre-fetch for companion Live Photo video for instant 0ms playback
  useEffect(() => {
    if (!companionItem || !isVideoItem(companionItem) || !masterKey) return;
    const liveCacheKey = `${companionItem.id}:live`;
    const cachedLive = preloadedBlobsRef.current.get(liveCacheKey);
    if (cachedLive) {
      setLiveMotionUrl(cachedLive.url);
      return;
    }

    let active = true;
    const timer = setTimeout(async () => {
      try {
        const shouldLoadPreview = Boolean(
          companionItem.preview &&
          companionItem.preview.chunks &&
          companionItem.preview.chunks.length > 0,
        );
        const chunksToLoad = shouldLoadPreview
          ? companionItem.preview!.chunks
          : companionItem.chunks;
        const totalChunks = chunksToLoad.length;
        const subkeyLabel = shouldLoadPreview
          ? `file/${companionItem.id}/preview`
          : `file/${companionItem.id}`;
        const fileKey = await deriveSubkey(masterKey, subkeyLabel);
        const fileIdBytes = hexToBytes(companionItem.id);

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

        if (!active) return;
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
        const blob = new Blob([fullBuffer], { type: mime });
        const objUrl = URL.createObjectURL(blob);
        preloadedBlobsRef.current.set(liveCacheKey, { url: objUrl, blob });
        if (active) {
          setLiveMotionUrl(objUrl);
        }
      } catch {
        // Silently handled, will retry on click
      }
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [companionItem, masterKey]);

  // Download Live Photo pair (photo + companion MOV) bundled in a zip
  const handleDownloadLiveBundle = useCallback(async () => {
    if (!companionItem || isDownloading) return;
    try {
      if (!masterKey) return;
      downloadAbortRef.current?.abort();
      const ac = new AbortController();
      downloadAbortRef.current = ac;

      setIsDownloading(true);
      setDownloadProgress("Bundling Live Photo...");

      const { exportItemsAsZip } = await import("../utils/zipExport");
      const dot = item.name.lastIndexOf(".");
      const baseName = dot > 0 ? item.name.slice(0, dot) : item.name;
      const cleanBase = baseName
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\s*-\s*copy$/i, "")
        .trim();
      const suggestedFilename = `${cleanBase}_LivePhoto.zip`;

      const res = await exportItemsAsZip({
        targets: [item, companionItem],
        allItems: allItems || [item, companionItem],
        masterKey,
        suggestedFilename,
        signal: ac.signal,
        onProgress: (p) => {
          setDownloadProgress(`Zipping ${p.current}/${p.total}`);
        },
      });

      if (res instanceof Blob) {
        const url = URL.createObjectURL(res);
        const a = document.createElement("a");
        a.href = url;
        a.download = suggestedFilename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err: any) {
      if (err?.name === "AbortError" || downloadAbortRef.current?.signal.aborted) {
        return;
      }
      toast.error(
        "Live Photo bundle download failed: " +
          (err?.message || "Unknown error"),
      );
    } finally {
      setIsDownloading(false);
      setDownloadProgress(null);
    }
  }, [item, companionItem, allItems, masterKey, isDownloading]);

  useEffect(() => {
    if (
      zoom > 1.2 &&
      !viewOriginalImage &&
      isImg &&
      !isRawImage &&
      !originalLoadFailed &&
      item.size <= 30 * 1024 * 1024
    ) {
      setViewOriginalImage(true);
    }
  }, [zoom, viewOriginalImage, isImg, isRawImage, originalLoadFailed, item.size]);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
    };
  }, []);

  // Download media file (click again while downloading to cancel)
  const handleDownload = useCallback(async () => {
    if (isDownloading) {
      downloadAbortRef.current?.abort();
      setIsDownloading(false);
      setDownloadProgress(null);
      toast.info("Download cancelled");
      return;
    }
    try {
      if (!masterKey) return;
      downloadAbortRef.current?.abort();
      const ac = new AbortController();
      downloadAbortRef.current = ac;

      setIsDownloading(true);
      setDownloadProgress(null);

      const isRawImage = /\.(dng|raw|cr2|nef|arw|tiff?|heic|heif)$/i.test(
        item.name,
      );
      // Only reuse the verified full original blob (never temporary thumbnails or previews)
      const existingBlob = isRawImage ? null : mediaBlobRef.current;
      const res = await downloadItemFile({
        item,
        masterKey,
        existingBlob,
        signal: ac.signal,
        onProgress: (part, total) => {
          setDownloadProgress(`${part}/${total}`);
        },
      });
      if (res.cancelled) return;
    } catch (err: any) {
      if (err?.name === "AbortError" || downloadAbortRef.current?.signal.aborted) {
        return;
      }
      toast.error("Download failed: " + (err?.message || "Unknown error"));
    } finally {
      setIsDownloading(false);
      setDownloadProgress(null);
    }
  }, [item, masterKey, mediaUrl, viewOriginalImage, isDownloading]);

  // Clamp pan offset so image cannot be dragged completely off-screen
  const clampPan = useCallback(
    (newPan: { x: number; y: number }, currentZoom: number) => {
      if (currentZoom <= 1.01) return { x: 0, y: 0 };
      const container = imageContainerRef.current;
      const img = imgRef.current;
      if (!container || !img) return newPan;

      const containerRect = container.getBoundingClientRect();
      const naturalW = img.naturalWidth || containerRect.width;
      const naturalH = img.naturalHeight || containerRect.height;

      return clampPanToViewport(
        newPan,
        currentZoom,
        { width: containerRect.width, height: containerRect.height },
        { width: naturalW, height: naturalH },
      );
    },
    [],
  );

  // Create preview for this video directly in the browser
  const handleConfirmAndStartPreview = useCallback(async () => {
    if (item.size > 250 * 1024 * 1024) {
      setShowCreatePreviewConfirm(false);
      setPreviewGenError(
        "Videos larger than 250 MB cannot be processed in-browser to prevent tab crashes. Please download the original file.",
      );
      return;
    }
    setShowCreatePreviewConfirm(false);
    setIsGeneratingPreview(true);
    setPreviewGenStage("Preparing video...");
    setPreviewGenError(null);
    try {
      const { processSingleVideoPreview } =
        await import("../utils/previewBatchService");
      const updated = await processSingleVideoPreview(
        item,
        masterKey,
        (stage) => setPreviewGenStage(stage),
      );
      if (onItemUpdated) {
        onItemUpdated(updated);
      } else {
        Object.assign(item, updated);
      }
      setIsGeneratingPreview(false);
      setPreviewGenStage(null);
      setPreviewTrigger((v) => v + 1);
    } catch (err: any) {
      setIsGeneratingPreview(false);
      setPreviewGenStage(null);
      setPreviewGenError(err?.message || "Preview generation failed");
    }
  }, [item, masterKey, onItemUpdated]);

  // Full keyboard navigation & power shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      const isVideoActive =
        meta.category === "video" || item.preview?.kind === "video";
      const isAudioActive = meta.category === "audio";
      const isMediaActive = isVideoActive || isAudioActive;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (isSlideshow) {
          setIsSlideshow(false);
        } else if (showInfo) {
          setShowInfo(false);
        } else if (zoom > 1.05) {
          // If zoomed in, first Escape resets zoom to 100%
          setZoom(1);
          setPan({ x: 0, y: 0 });
        } else {
          onClose();
        }
      } else if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        e.stopPropagation();
        setIsSlideshow((prev) => !prev);
      } else if (e.key === "0" && (e.metaKey || e.ctrlKey)) {
        // Cmd+0 / Ctrl+0 resets zoom
        e.preventDefault();
        e.stopPropagation();
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else if (e.key === "ArrowRight" || e.key === "j" || e.key === "J") {
        if (!isMediaActive || e.shiftKey) {
          if (zoom > 1) {
            e.preventDefault();
            e.stopPropagation();
            setPan((p) => clampPan({ x: p.x - 60, y: p.y }, zoom));
          } else {
            e.preventDefault();
            e.stopPropagation();
            onNext();
          }
        }
      } else if (e.key === "ArrowLeft" || e.key === "k" || e.key === "K") {
        if (!isMediaActive || e.shiftKey) {
          if (zoom > 1) {
            e.preventDefault();
            e.stopPropagation();
            setPan((p) => clampPan({ x: p.x + 60, y: p.y }, zoom));
          } else {
            e.preventDefault();
            e.stopPropagation();
            onPrev();
          }
        }
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        e.stopPropagation();
        setShowInfo((prev) => !prev);
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        e.stopPropagation();
        onToggleStar(item);
      } else if (e.key === "d" || e.key === "D") {
        e.preventDefault();
        e.stopPropagation();
        handleDownload();
      } else if (e.key === "f" || e.key === "F") {
        if (!isVideoActive || !mediaUrl) {
          e.preventDefault();
          e.stopPropagation();
          toggleFullscreen();
        }
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        e.stopPropagation();
        setZoom((z) => Math.min(6, parseFloat((z + 0.25).toFixed(2))));
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        e.stopPropagation();
        setZoom((z) => {
          const next = Math.max(1, parseFloat((z - 0.25).toFixed(2)));
          if (next <= 1.02) {
            setPan({ x: 0, y: 0 });
            return 1;
          }
          return next;
        });
      } else if (e.key === "z" || e.key === "Z") {
        e.preventDefault();
        e.stopPropagation();
        setZoom((prev) => (prev > 1.05 ? 1 : 2.5));
        setPan({ x: 0, y: 0 });
      } else if (
        (!isAudioActive && (e.key === "l" || e.key === "L")) ||
        (e.key === " " &&
          companionItem &&
          isVideoItem(companionItem) &&
          !isMediaActive)
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (isPlayingLiveMotion) setIsPlayingLiveMotion(false);
        else playLiveMotion();
      } else if (e.key === " " && isSlideshow) {
        e.preventDefault();
        e.stopPropagation();
        setIsSlideshow(false);
      } else if (e.key === " " && !isMediaActive) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (["1", "2", "3", "4", "5"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        const rating = parseInt(e.key, 10);
        if (onRate) onRate(item, rating);
        else onToggleStar(item);
      } else if (e.key === "0") {
        e.preventDefault();
        e.stopPropagation();
        if (onRate) onRate(item, 0);
        else onToggleStar(item);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (!isTrashView) {
          e.preventDefault();
          e.stopPropagation();
          onTrash(item);
        }
      } else if (e.key === "F2") {
        if (!isTrashView && onRename) {
          e.preventDefault();
          e.stopPropagation();
          onRename(item);
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    onClose,
    onNext,
    onPrev,
    onToggleStar,
    onRate,
    onTrash,
    onRename,
    item,
    meta.category,
    showInfo,
    handleDownload,
    isTrashView,
    zoom,
    clampPan,
    isSlideshow,
    mediaUrl,
    toggleFullscreen,
    playLiveMotion,
    isPlayingLiveMotion,
    companionItem,
  ]);

  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  useEffect(() => {
    zoomRef.current = zoom;
    panRef.current = pan;
  }, [zoom, pan]);

  // Lock background scrolling while preview is open
  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    const originalTouchAction = document.body.style.touchAction;
    document.body.style.overflow = "hidden";
    document.body.style.touchAction = "none";

    return () => {
      document.body.style.overflow = originalOverflow;
      document.body.style.touchAction = originalTouchAction;
    };
  }, []);

  // Safari WebKit trackpad pinch gesture handling (gesturestart, gesturechange, gestureend)
  // Prevents Safari browser page zoom while enabling smooth two-finger pinch-to-zoom
  const gestureStartZoomRef = useRef(1);
  const gestureStartPanRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const root = previewContainerRef.current;
    if (!root || !isImg) return;

    const handleGestureStart = (e: any) => {
      e.preventDefault();
      e.stopPropagation();
      gestureStartZoomRef.current = zoomRef.current;
      gestureStartPanRef.current = { ...panRef.current };
    };

    const handleGestureChange = (e: any) => {
      e.preventDefault();
      e.stopPropagation();

      const container = imageContainerRef.current;
      const rect = container
        ? container.getBoundingClientRect()
        : root.getBoundingClientRect();
      if (!rect) return;

      const clientX =
        typeof e.clientX === "number" ? e.clientX : rect.left + rect.width / 2;
      const clientY =
        typeof e.clientY === "number" ? e.clientY : rect.top + rect.height / 2;

      const cursorOffset = {
        x: clientX - rect.left - rect.width / 2,
        y: clientY - rect.top - rect.height / 2,
      };

      const scale = typeof e.scale === "number" ? e.scale : 1;
      const baseZoom = gestureStartZoomRef.current;
      const nextZoom = clampZoom(baseZoom * scale, 0.5, 6);

      setZoom(nextZoom);

      if (nextZoom <= 1) {
        setPan({ x: 0, y: 0 });
      } else {
        const basePan = gestureStartPanRef.current;
        const newPan = calculatePointerCenteredPan(
          basePan,
          cursorOffset,
          baseZoom,
          nextZoom,
        );
        setPan(clampPan(newPan, nextZoom));
      }
    };

    const handleGestureEnd = (e: any) => {
      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener("gesturestart", handleGestureStart, {
      passive: false,
    });
    window.addEventListener("gesturechange", handleGestureChange, {
      passive: false,
    });
    window.addEventListener("gestureend", handleGestureEnd, { passive: false });

    return () => {
      window.removeEventListener("gesturestart", handleGestureStart);
      window.removeEventListener("gesturechange", handleGestureChange);
      window.removeEventListener("gestureend", handleGestureEnd);
    };
  }, [isImg, clampPan]);

  // Native non-passive wheel event listener to support macOS trackpad pinch-to-zoom,
  // two-finger scroll, Magic Mouse, and physical mouse wheel
  useEffect(() => {
    const root = previewContainerRef.current;
    if (!root || !isImg) return;

    const handleWheel = (e: WheelEvent) => {
      // Must preventDefault to block browser pinch-to-zoom and browser page gestures
      e.preventDefault();
      e.stopPropagation();

      const container = imageContainerRef.current;
      const rect = container
        ? container.getBoundingClientRect()
        : root.getBoundingClientRect();
      const cursorOffset = {
        x: e.clientX - rect.left - rect.width / 2,
        y: e.clientY - rect.top - rect.height / 2,
      };

      const isPinch =
        e.ctrlKey ||
        e.metaKey ||
        Boolean((e as any).webkitDirectionInvertedFromDevice);

      const factor = calculateZoomFactor(e.deltaY, isPinch);

      setZoom((prevZoom) => {
        const nextZoom = clampZoom(prevZoom * factor, 0.5, 6);
        if (nextZoom <= 1) {
          setPan({ x: 0, y: 0 });
          return nextZoom;
        }

        setPan((prevPan) => {
          const newPan = calculatePointerCenteredPan(
            prevPan,
            cursorOffset,
            prevZoom,
            nextZoom,
          );
          return clampPan(newPan, nextZoom);
        });

        return nextZoom;
      });
    };

    root.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      root.removeEventListener("wheel", handleWheel);
    };
  }, [isImg, clampPan]);

  // Multi-touch pinch-to-zoom & single-touch swipe gestures for touchscreens
  useEffect(() => {
    const root = previewContainerRef.current;
    if (!root) return;

    let initialTouchDist = 0;
    let initialTouchZoom = 1;
    let initialTouchPan = { x: 0, y: 0 };
    let touchMidpoint = { x: 0, y: 0 };

    let singleTouchStartX = 0;
    let singleTouchStartY = 0;
    let singleTouchStartTime = 0;
    let isTrackingSwipe = false;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2 && isImg) {
        e.preventDefault();
        isTrackingSwipe = false;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        initialTouchDist = Math.hypot(
          t2.clientX - t1.clientX,
          t2.clientY - t1.clientY,
        );
        initialTouchZoom = zoomRef.current;
        initialTouchPan = { ...panRef.current };
        touchMidpoint = {
          x: (t1.clientX + t2.clientX) / 2,
          y: (t1.clientY + t2.clientY) / 2,
        };
      } else if (e.touches.length === 1 && zoomRef.current <= 1.05) {
        const t = e.touches[0];
        singleTouchStartX = t.clientX;
        singleTouchStartY = t.clientY;
        singleTouchStartTime = Date.now();
        isTrackingSwipe = true;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && initialTouchDist > 0 && isImg) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(
          t2.clientX - t1.clientX,
          t2.clientY - t1.clientY,
        );
        const scale = dist / initialTouchDist;

        const container = imageContainerRef.current;
        const rect = container
          ? container.getBoundingClientRect()
          : root.getBoundingClientRect();

        const cursorOffset = {
          x: touchMidpoint.x - rect.left - rect.width / 2,
          y: touchMidpoint.y - rect.top - rect.height / 2,
        };

        const nextZoom = clampZoom(initialTouchZoom * scale, 0.5, 6);
        setZoom(nextZoom);

        if (nextZoom <= 1) {
          setPan({ x: 0, y: 0 });
        } else {
          const newPan = calculatePointerCenteredPan(
            initialTouchPan,
            cursorOffset,
            initialTouchZoom,
            nextZoom,
          );
          setPan(clampPan(newPan, nextZoom));
        }
      } else if (
        e.touches.length === 1 &&
        isTrackingSwipe &&
        zoomRef.current <= 1.05
      ) {
        const t = e.touches[0];
        const dx = t.clientX - singleTouchStartX;
        const dy = t.clientY - singleTouchStartY;
        // Intercept horizontal swipe or downward pull
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 12) {
          e.preventDefault();
        } else if (dy > 15 && dy > Math.abs(dx)) {
          e.preventDefault();
        }
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        initialTouchDist = 0;
      }
      if (isTrackingSwipe && zoomRef.current <= 1.05) {
        const touch = e.changedTouches[0];
        if (touch) {
          const dx = touch.clientX - singleTouchStartX;
          const dy = touch.clientY - singleTouchStartY;
          const dt = Date.now() - singleTouchStartTime;

          // 1. Pull down to dismiss: dy > 85 and mostly vertical within 450ms
          if (dy > 85 && dy > Math.abs(dx) * 1.3 && dt < 450) {
            onClose();
          }
          // 2. Horizontal swipe left/right: |dx| > 50 and mostly horizontal within 500ms
          else if (
            Math.abs(dx) > 50 &&
            Math.abs(dx) > Math.abs(dy) * 1.3 &&
            dt < 500
          ) {
            if (dx < 0 && allItems.length > 1) {
              onNext();
            } else if (dx > 0 && allItems.length > 1) {
              onPrev();
            }
          }
        }
        isTrackingSwipe = false;
        singleTouchStartX = 0;
        singleTouchStartY = 0;
      }
    };

    root.addEventListener("touchstart", handleTouchStart, { passive: false });
    root.addEventListener("touchmove", handleTouchMove, { passive: false });
    root.addEventListener("touchend", handleTouchEnd, { passive: false });
    return () => {
      root.removeEventListener("touchstart", handleTouchStart);
      root.removeEventListener("touchmove", handleTouchMove);
      root.removeEventListener("touchend", handleTouchEnd);
    };
  }, [isImg, clampPan, allItems.length, onNext, onPrev, onClose]);

  const handleImagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (zoom > 1) {
      isPointerDownRef.current = true;
      pointerStartRef.current = { x: e.clientX, y: e.clientY };
      panStartRef.current = { ...pan };
      setIsPanning(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const handleImagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPointerDownRef.current || zoom <= 1) return;
    const dx = e.clientX - pointerStartRef.current.x;
    const dy = e.clientY - pointerStartRef.current.y;
    const candidatePan = {
      x: panStartRef.current.x + dx,
      y: panStartRef.current.y + dy,
    };
    setPan(clampPan(candidatePan, zoom));
  };

  const handleImagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isPointerDownRef.current) {
      isPointerDownRef.current = false;
      setIsPanning(false);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
    }
  };

  const handleImageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (Math.abs(zoom - 1) > 0.05) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else {
      const container = imageContainerRef.current;
      if (!container) {
        setZoom(2.5);
        return;
      }
      const rect = container.getBoundingClientRect();
      const clickX = e.clientX - rect.left - rect.width / 2;
      const clickY = e.clientY - rect.top - rect.height / 2;
      const nextZoom = 2.5;
      const newPanX = clickX - clickX * nextZoom;
      const newPanY = clickY - clickY * nextZoom;
      setZoom(nextZoom);
      setPan(clampPan({ x: newPanX, y: newPanY }, nextZoom));
    }
  };

  // Drag down to dismiss with dynamic rubber-band feedback, swipe left/right for next/prev (only active when not zoomed in)
  const bind = useDrag(
    ({ down, movement: [mx, my], velocity: [vx, vy], direction: [dx] }) => {
      // If a video is active or image is zoomed in, disable swipe gestures
      const isVideoActive =
        meta.category === "video" || item.preview?.kind === "video";
      const isMediaActive = isVideoActive || meta.category === "audio";
      if (isMediaActive || zoom > 1) return;

      if (down && my > 0) {
        setIsDismissDragging(true);
        setDismissDragY(my);
        return;
      }

      if (!down) {
        setIsDismissDragging(false);
        if (my > 90 && (vy > 0.35 || my > 150)) {
          setDismissDragY(0);
          onClose();
          return;
        }
        setDismissDragY(0);

        if (Math.abs(mx) > 80 && (vx > 0.4 || Math.abs(mx) > 150)) {
          if (dx < 0 && allItems.length > 1) {
            onNext();
          } else if (dx > 0 && allItems.length > 1) {
            onPrev();
          }
        }
      }
    },
    { enabled: zoom <= 1, filterTaps: true },
  );

  const content = (
    <div
      ref={previewContainerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview: ${item.name}`}
      tabIndex={0}
      className="fixed inset-0 z-[99999] flex flex-col text-white select-none w-screen h-screen overflow-hidden"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: "100vw",
        height: "100vh",
        backgroundColor:
          dismissDragY > 0
            ? `rgba(10, 10, 10, ${Math.max(0.35, 1 - dismissDragY / 500)})`
            : "#0a0a0a",
        zIndex: 99999,
        transition: isDismissDragging
          ? "none"
          : "background-color 200ms ease-out",
      }}
    >
      {/* Top Bar */}
      <header
        className={`flex items-center justify-between h-14 px-3 sm:px-5 bg-black/70 backdrop-blur-xl border-b border-white/[0.08] shrink-0 transition-all duration-300 z-30 select-none ${
          isSlideshow && isChromeHidden ? "-translate-y-full" : "translate-y-0"
        }`}
      >
        <div className="flex items-center gap-2 sm:gap-3 overflow-hidden min-w-0">
          <button
            type="button"
            aria-label="Back to drive"
            onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 active:bg-white/15 transition-colors cursor-pointer shrink-0"
          >
            <Icon name="arrow_back" size={20} />
          </button>
          <div className="flex items-center gap-2 overflow-hidden min-w-0">
            <Icon name={meta.icon} size={18} className={meta.color + " shrink-0 hidden sm:inline-block"} />
            {onRename && !isTrashView ? (
              <button
                type="button"
                onClick={() => onRename(item)}
                title="Click to rename photo (F2)"
                className="group/name flex items-center gap-1.5 font-medium text-sm truncate max-w-xs sm:max-w-md hover:text-accent dark:hover:text-amber-300 transition-colors cursor-pointer text-left focus:outline-none"
              >
                <span className="truncate text-white/95">{item.name}</span>
                <Icon
                  name="edit"
                  size={13}
                  className="opacity-0 group-hover/name:opacity-80 transition-opacity text-white/60 shrink-0"
                />
              </button>
            ) : (
              <span className="font-medium text-sm text-white/95 truncate max-w-xs sm:max-w-md">
                {item.name}
              </span>
            )}
            {previewBadgeText && (
              <span
                data-testid="preview-label"
                className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-white/10 text-white/80 border border-white/10 shrink-0 select-none"
              >
                {previewBadgeText}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* Segmented Preview / Original Switcher for images & videos with distinct previews */}
          {shouldShowResolutionSwitcher && (
            <div
              className="inline-flex items-center rounded-full bg-white/10 p-0.5 border border-white/10 shrink-0 select-none text-xs mr-1"
              role="group"
              aria-label={
                isVid ? "Video quality mode" : "Image resolution mode"
              }
            >
              <button
                type="button"
                onClick={() => handleSelectOriginalMode(false)}
                className={`px-2.5 py-1 rounded-full transition-all font-medium text-xs flex items-center gap-1.5 cursor-pointer ${
                  !isViewingOriginal
                    ? "bg-white/20 text-white shadow-xs"
                    : "text-white/60 hover:text-white"
                }`}
              >
                <span>Preview</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectOriginalMode(true)}
                className={`px-2.5 py-1 rounded-full transition-all font-medium text-xs flex items-center gap-1.5 cursor-pointer ${
                  isViewingOriginal
                    ? "bg-white/20 text-white shadow-xs"
                    : "text-white/60 hover:text-white"
                }`}
              >
                <span>Original</span>
                <span className="hidden sm:inline font-mono opacity-60 text-[10px]">
                  ({formatBytes(item.size)})
                </span>
              </button>
            </div>
          )}

          {/* Live Photo Motion Button for photos with companion MOV */}
          {companionItem && isVideoItem(companionItem) && (
            <button
              type="button"
              onClick={() => {
                if (isPlayingLiveMotion) setIsPlayingLiveMotion(false);
                else playLiveMotion();
              }}
              className={`px-2.5 py-1 rounded-full transition-all font-medium text-xs flex items-center gap-1.5 select-none shrink-0 cursor-pointer mr-1 ${
                isPlayingLiveMotion
                  ? "bg-amber-400 text-black font-semibold shadow-xs ring-1 ring-amber-300"
                  : "bg-white/10 hover:bg-white/15 text-white/90 border border-white/10"
              }`}
              title={
                isPlayingLiveMotion
                  ? "Stop Live Photo motion"
                  : "Play Live Photo motion"
              }
            >
              <Icon
                name="live_photo"
                size={13}
                className={isPlayingLiveMotion ? "animate-spin" : ""}
              />
              <span>LIVE</span>
              {isLoadingLiveMotion && (
                <Icon
                  name="spinner"
                  size={12}
                  className="animate-spin text-white"
                />
              )}
            </button>
          )}

          {/* Switch to Still Photo button for MOV companion clips */}
          {companionItem && !isVideoItem(companionItem) && onSelectItem && (
            <button
              type="button"
              onClick={() => onSelectItem(companionItem)}
              className="px-2.5 py-1 rounded-full transition-all font-medium text-xs flex items-center gap-1.5 select-none shrink-0 mr-1 bg-white/10 hover:bg-white/15 text-white/90 border border-white/10 cursor-pointer"
              title={`View paired still photo (${companionItem.name})`}
            >
              <Icon name="image" size={13} />
              <span>Still Photo</span>
            </button>
          )}

          {!(isVid && !mediaUrl) && (
            <button
              type="button"
              aria-label="Download"
              data-testid="download-original-btn"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-accent hover:bg-accent/90 active:bg-accent/80 text-white font-medium text-xs shadow-xs transition-colors cursor-pointer shrink-0"
              title={isDownloading ? "Click to cancel download" : "Download file"}
            >
              {isDownloading ? (
                <Icon name="spinner" className="animate-spin" size={14} />
              ) : (
                <Icon name="download" size={14} />
              )}
              <span>
                {isDownloading
                  ? downloadProgress
                    ? `Saving (${downloadProgress}) · Cancel`
                    : "Saving · Cancel"
                  : "Download"}
              </span>
            </button>
          )}

          {companionItem && (
            <button
              type="button"
              aria-label="Download Live Photo Bundle"
              onClick={handleDownloadLiveBundle}
              disabled={isDownloading}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs bg-white/10 hover:bg-white/15 text-white border border-white/15 shadow-xs shrink-0 font-medium cursor-pointer transition-colors"
              title="Download photo and motion video together as ZIP"
            >
              <Icon name="archive" size={14} />
              <span>Download Live Pair (ZIP)</span>
            </button>
          )}

          {allItems.length > 1 && (
            <Tooltip
              text={isSlideshow ? "Pause Slideshow (p)" : "Slideshow (p)"}
            >
              <button
                type="button"
                aria-label={isSlideshow ? "Pause Slideshow" : "Slideshow"}
                onClick={() => setIsSlideshow((prev) => !prev)}
                className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  isSlideshow
                    ? "bg-white/25 text-white ring-1 ring-white/30"
                    : "text-white/75 hover:text-white hover:bg-white/10"
                }`}
              >
                <Icon name={isSlideshow ? "pause" : "slideshow"} size={18} />
              </button>
            </Tooltip>
          )}

          <Tooltip
            text={isFullscreen ? "Exit full screen (f)" : "Full screen (f)"}
          >
            <button
              type="button"
              aria-label={isFullscreen ? "Exit full screen" : "Full screen"}
              onClick={toggleFullscreen}
              className="w-9 h-9 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <Icon
                name={isFullscreen ? "fullscreen_exit" : "fullscreen"}
                size={18}
              />
            </button>
          </Tooltip>

          <Tooltip text={showInfo ? "Hide details" : "File details"}>
            <button
              type="button"
              aria-label="File details"
              onClick={() => {
                setShowInfo((prev) => !prev);
                onOpenDetails?.();
              }}
              className={`w-9 h-9 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                showInfo
                  ? "bg-white/25 text-white ring-1 ring-white/30"
                  : "text-white/75 hover:text-white hover:bg-white/10"
              }`}
            >
              <Icon name="info" size={18} />
            </button>
          </Tooltip>

          {isTrashView || item.trashed ? (
            <>
              {onRestore && (
                <Tooltip text="Restore from trash">
                  <button
                    type="button"
                    aria-label="Restore from trash"
                    onClick={() => onRestore(item)}
                    className="w-9 h-9 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <Icon name="restore_from_trash" size={18} />
                  </button>
                </Tooltip>
              )}

              {onDeleteForever && (
                <Tooltip text="Delete permanently">
                  <button
                    type="button"
                    aria-label="Delete permanently"
                    onClick={() => onDeleteForever(item)}
                    className="w-9 h-9 rounded-full flex items-center justify-center text-red-400 hover:text-red-300 hover:bg-red-500/20 transition-colors cursor-pointer"
                  >
                    <Icon name="delete_forever" size={18} />
                  </button>
                </Tooltip>
              )}
            </>
          ) : (
            <>
              <StarRatingButton
                item={item}
                size="md"
                alwaysVisible
                onToggleStar={() => onToggleStar(item)}
                onRate={onRate ? (rating) => onRate(item, rating) : undefined}
              />

              <Tooltip text="Move to trash">
                <button
                  type="button"
                  aria-label="Move to trash"
                  onClick={() => onTrash(item)}
                  className="w-9 h-9 rounded-full flex items-center justify-center text-white/75 hover:text-red-400 hover:bg-red-500/20 transition-colors cursor-pointer"
                >
                  <Icon name="trash" size={18} />
                </button>
              </Tooltip>
            </>
          )}
        </div>
      </header>

      {/* Main Preview Area with Touch/Mouse Gestures */}
      <div
        {...(bind() as any)}
        className={`relative flex-1 flex items-center justify-center overflow-hidden p-4 ${
          meta.category === "video" ||
          item.preview?.kind === "video" ||
          meta.category === "audio" ||
          meta.category === "pdf" ||
          isTextFile(item.mime, item.name)
            ? ""
            : "touch-none"
        }`}
      >
        {/* Left Arrow */}
        {allItems.length > 1 && (
          <button
            type="button"
            aria-label="Previous item"
            onClick={onPrev}
            className={`absolute left-4 z-20 w-12 h-12 rounded-full bg-black/50 hover:bg-black/80 text-white flex items-center justify-center transition-all duration-200 hover:scale-110 focus:outline-none cursor-pointer ${
              isSlideshow && isChromeHidden
                ? "opacity-0 pointer-events-none"
                : "opacity-100"
            }`}
          >
            <Icon name="chevron_left" size={28} />
          </button>
        )}

        {/* Right Arrow */}
        {allItems.length > 1 && (
          <button
            type="button"
            aria-label="Next item"
            onClick={onNext}
            className={`absolute right-4 z-20 w-12 h-12 rounded-full bg-black/50 hover:bg-black/80 text-white flex items-center justify-center transition-all duration-200 hover:scale-110 focus:outline-none cursor-pointer ${
              isSlideshow && isChromeHidden
                ? "opacity-0 pointer-events-none"
                : "opacity-100"
            }`}
          >
            <Icon name="chevron_right" size={28} />
          </button>
        )}

        {/* Slideshow Active Countdown Hairline */}
        {isSlideshow && (
          <div className="absolute top-0 inset-x-0 h-1 bg-white/10 z-40 overflow-hidden pointer-events-none">
            <div
              key={`${item.id}-${slideshowSpeed}`}
              style={{
                animation: `slideshowProgress ${slideshowSpeed}s linear forwards`,
              }}
              className="h-full bg-amber-400 origin-left"
            />
          </div>
        )}

        {/* Floating Slideshow Controller */}
        {isSlideshow && (
          <div
            className={`absolute bottom-6 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2.5 px-4 py-2 rounded-full bg-neutral-900/90 dark:bg-black/90 text-white border border-white/20 shadow-2xl backdrop-blur-xl transition-all duration-300 ${
              isChromeHidden
                ? "opacity-0 pointer-events-none translate-y-4"
                : "opacity-100 translate-y-0"
            }`}
          >
            <button
              type="button"
              onClick={() => setIsSlideshow(false)}
              className="p-1 rounded-full hover:bg-white/15 text-amber-400 transition-colors cursor-pointer flex items-center justify-center"
              title="Pause Slideshow (p)"
            >
              <Icon name="pause" size={18} />
            </button>
            <div className="h-4 w-px bg-white/20" />
            <div className="flex items-center gap-1 text-[11px] font-mono text-white/80 select-none">
              <span className="font-semibold text-white">
                {currentIndex + 1}
              </span>
              <span className="opacity-50">/</span>
              <span>{allItems.length}</span>
            </div>
            <div className="h-4 w-px bg-white/20" />
            <div className="flex items-center gap-1">
              {[2, 3.5, 5, 8].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setSlideshowSpeed(sec)}
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-medium transition-all cursor-pointer ${
                    slideshowSpeed === sec
                      ? "bg-amber-400 text-black font-semibold shadow-xs"
                      : "text-white/70 hover:text-white hover:bg-white/10"
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
            <div className="h-4 w-px bg-white/20" />
            <button
              type="button"
              onClick={() => setIsSlideshow(false)}
              className="p-1 rounded-full hover:bg-white/15 text-white/70 hover:text-white transition-colors cursor-pointer flex items-center justify-center"
              title="Close Slideshow (Esc)"
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        {/* Content */}
        {isLoading ? (
          posterUrl ? (
            <div
              ref={imageContainerRef}
              className="relative flex items-center justify-center w-full h-full overflow-hidden select-none"
            >
              <img
                src={posterUrl}
                alt={item.name}
                className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl pointer-events-none select-none opacity-90 transition-opacity"
              />
              <div className="absolute bottom-6 left-6 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-md transition-all duration-200 shadow-lg select-none border bg-black/60 text-white border-white/20">
                <Icon
                  name="live_photo"
                  size={14}
                  className="animate-spin text-amber-400"
                />
                <span className="text-xs font-semibold tracking-wider">LIVE</span>
                <span className="text-[11px] text-white/70 ml-1">Loading motion…</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-4 text-white/80">
              <div className="relative w-12 h-12 flex items-center justify-center">
                <svg
                  className="w-12 h-12 -rotate-90 animate-spin"
                  viewBox="0 0 48 48"
                >
                  <circle
                    cx="24"
                    cy="24"
                    r="20"
                    fill="none"
                    stroke="rgba(255,255,255,0.15)"
                    strokeWidth="4"
                  />
                  <circle
                    cx="24"
                    cy="24"
                    r="20"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="4"
                    strokeDasharray="125.6"
                    strokeDashoffset="40"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <p className="text-xs font-mono tracking-tight">{loadProgress}</p>
            </div>
          )
        ) : meta.previewable && mediaUrl ? (
          isLiveVid ? (
            <div
              ref={imageContainerRef}
              className="relative flex items-center justify-center w-full h-full overflow-hidden select-none"
            >
              {posterUrl && (
                <img
                  src={posterUrl}
                  alt={item.name}
                  className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl pointer-events-none select-none"
                />
              )}
              <video
                src={mediaUrl}
                autoPlay
                loop
                playsInline
                muted
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  transformOrigin: "center center",
                }}
                className={`max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl z-20 cursor-pointer ${
                  posterUrl ? "absolute" : ""
                }`}
                onClick={(e) => {
                  const v = e.currentTarget;
                  if (v.paused) v.play().catch(() => {});
                  else v.pause();
                }}
              />
              <div className="absolute bottom-6 left-6 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-md transition-all duration-200 shadow-lg select-none border bg-black/60 text-white border-white/20">
                <Icon
                  name="live_photo"
                  size={14}
                  className="text-amber-400"
                />
                <span className="text-xs font-semibold tracking-wider">LIVE</span>
              </div>
            </div>
          ) : meta.category === "video" || item.preview?.kind === "video" ? (
            <VideoPlayer
              src={mediaUrl}
              poster={posterUrl || undefined}
              fileName={item.name}
              onDownload={handleDownload}
              autoPlay
              loop
            />
          ) : meta.category === "audio" ? (
            <AudioPlayer
              src={mediaUrl}
              name={item.name}
              size={item.size}
              autoPlay
            />
          ) : meta.category === "pdf" ? (
            <PdfViewer blobUrl={mediaUrl} name={item.name} size={item.size} />
          ) : isTextFile(item.mime, item.name) ? (
            <TextViewer
              blob={mediaBlob}
              blobUrl={mediaUrl}
              name={item.name}
              size={item.size}
            />
          ) : (
            <div
              ref={imageContainerRef}
              className={`relative flex items-center justify-center w-full h-full overflow-hidden select-none touch-none ${
                zoom > 1
                  ? isPanning
                    ? "cursor-grabbing"
                    : "cursor-grab"
                  : "cursor-zoom-in"
              }`}
              onPointerDown={handleImagePointerDown}
              onPointerMove={handleImagePointerMove}
              onPointerUp={handleImagePointerUp}
              onPointerCancel={handleImagePointerUp}
              onDoubleClick={handleImageDoubleClick}
            >
              {/* Cinema Ambient Background Glow */}
              {mediaUrl && zoom <= 1.05 && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden select-none"
                >
                  <img
                    src={cachedThumbUrl || mediaUrl}
                    alt=""
                    className="w-full h-full max-w-[85vw] max-h-[75vh] object-contain filter blur-3xl opacity-25 scale-110 select-none pointer-events-none transition-opacity duration-700"
                  />
                </div>
              )}

              {/* Smooth progressive blur placeholder underlay while full resolution loads */}
              {!isImgLoaded && (blurPlaceholder || cachedThumbUrl) && (
                <img
                  src={cachedThumbUrl || blurPlaceholder || undefined}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 m-auto max-h-[82vh] max-w-[92vw] object-contain rounded-lg filter blur-lg scale-95 opacity-60 transition-opacity duration-300 pointer-events-none select-none"
                />
              )}
              <img
                ref={imgRef}
                src={mediaUrl}
                alt={item.name}
                draggable={false}
                onLoad={() => setIsImgLoaded(true)}
                onError={() => {
                  if (viewOriginalImage) {
                    setOriginalLoadFailed(true);
                    setViewOriginalImage(false);
                  }
                }}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y + dismissDragY}px) scale(${zoom * (dismissDragY > 0 ? Math.max(0.82, 1 - dismissDragY / 1200) : 1)})`,
                  transformOrigin: "center center",
                  transition:
                    isPanning || isDismissDragging
                      ? "none"
                      : "transform 150ms cubic-bezier(0.2, 0, 0, 1), opacity 200ms ease-out",
                  willChange: "transform",
                  opacity: isImgLoaded ? 1 : 0.88,
                }}
                className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl pointer-events-none select-none"
              />

              {/* Apple-style floating LIVE badge overlay in photo - anchored at bottom */}
              {companionItem && isVideoItem(companionItem) && (
                <button
                  type="button"
                  aria-label={
                    isPlayingLiveMotion
                      ? "Stop Live Photo motion"
                      : "Play Live Photo motion"
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isPlayingLiveMotion) setIsPlayingLiveMotion(false);
                    else playLiveMotion();
                  }}
                  className={`absolute bottom-6 left-6 z-30 flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-md transition-all duration-200 cursor-pointer shadow-lg select-none border ${
                    isPlayingLiveMotion
                      ? "bg-amber-400 text-black border-amber-300 font-semibold scale-105"
                      : "bg-black/60 hover:bg-black/80 text-white border-white/20 hover:scale-105"
                  }`}
                  title="Play Live Photo motion"
                >
                  <Icon
                    name="live_photo"
                    size={14}
                    className={
                      isPlayingLiveMotion
                        ? "animate-spin text-black"
                        : "text-white"
                    }
                  />
                  <span className="text-xs font-semibold tracking-wider">
                    LIVE
                  </span>
                  {isLoadingLiveMotion && (
                    <Icon
                      name="spinner"
                      size={13}
                      className="animate-spin text-white"
                    />
                  )}
                </button>
              )}

              {/* Seamless Live Motion Video Player */}
              {isPlayingLiveMotion && liveMotionUrl && (
                <video
                  src={liveMotionUrl}
                  autoPlay
                  playsInline
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: "center center",
                  }}
                  className="absolute max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl z-20 cursor-pointer"
                  onEnded={() => setIsPlayingLiveMotion(false)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsPlayingLiveMotion(false);
                  }}
                />
              )}
            </div>
          )
        ) : (
          /* Non-previewable or missing video preview fallback */
          <div className="flex flex-col items-center gap-4 p-8 rounded-2xl bg-white/5 border border-white/10 text-center max-w-md">
            <Icon name={meta.icon} size={64} className={meta.color} />
            <div className="space-y-1">
              <h3 className="font-semibold text-base">{item.name}</h3>
              <div className="flex items-center justify-center gap-2 text-xs text-white/60">
                {formattedDate && <span>{formattedDate}</span>}
                <span>•</span>
                <span>{formatBytes(item.size)}</span>
                {formattedDuration && (
                  <>
                    <span>•</span>
                    <span>{formattedDuration}</span>
                  </>
                )}
              </div>
              <p className="text-xs text-white/70 pt-1 font-medium max-w-xs text-center">
                {isVid
                  ? isGeneratingPreview
                    ? "Generating lightweight preview to keep playback smooth and prevent crashes..."
                    : item.size > 250 * 1024 * 1024 && !item.preview
                      ? "This video is larger than 250 MB and was uploaded without a preview. Stream directly if supported or download original to watch without browser tab crashes."
                      : !item.preview
                        ? "Video preview not generated yet. Click 'Generate preview' below to create and watch it smoothly."
                        : "Preview ready."
                  : "Preview not available for this file type"}
              </p>
              {previewGenError && (
                <p className="text-xs text-red-400 font-mono max-w-xs text-center">
                  {previewGenError}
                </p>
              )}
            </div>

            {isVid ? (
              <div className="flex flex-col items-center gap-3 pt-2">
                {showCreatePreviewConfirm ? (
                  <div className="flex flex-col items-center gap-2 p-3.5 rounded-xl bg-white/10 border border-white/15 text-xs max-w-sm backdrop-blur-sm animate-in fade-in">
                    <p className="text-white/90 text-center font-medium leading-relaxed">
                      Generating a lightweight preview for{" "}
                      {formatBytes(item.size)} will process once in the
                      background. Continue?
                    </p>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowCreatePreviewConfirm(false)}
                        className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white/80 font-medium text-xs cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmAndStartPreview}
                        data-testid="confirm-create-preview-btn"
                        className="px-3.5 py-1.5 rounded-full bg-accent text-white font-medium text-xs hover:brightness-110 cursor-pointer shadow-sm transition-colors"
                      >
                        Continue
                      </button>
                    </div>
                  </div>
                ) : isGeneratingPreview ? (
                  <div className="flex items-center gap-2.5 px-5 py-2.5 rounded-full bg-accent/20 border border-accent/40 text-xs font-mono text-white/90 shadow-sm">
                    <svg
                      className="w-4 h-4 animate-spin text-accent"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        fill="none"
                        className="opacity-25"
                      />
                      <path
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        className="opacity-75"
                      />
                    </svg>
                    <span>{previewGenStage || "Making preview..."}</span>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row items-center gap-2.5">
                    {item.preview ? (
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewTrigger((v) => v + 1);
                          setIsLoading(true);
                        }}
                        data-testid="create-preview-now-btn"
                        className="w-full sm:w-auto px-5 py-2.5 rounded-full bg-accent text-white font-medium text-sm hover:brightness-110 transition-colors shadow-md flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Icon name="play_arrow" size={16} />
                        <span>Play preview</span>
                      </button>
                    ) : (
                      <>
                        {isPlayableVideo && !item.preview && (
                          <button
                            type="button"
                            onClick={() => {
                              setForcePlayOriginal(true);
                              setIsLoading(true);
                            }}
                            data-testid="play-original-btn"
                            className="w-full sm:w-auto px-5 py-2.5 rounded-full bg-accent text-white font-medium text-sm hover:brightness-110 transition-colors shadow-md flex items-center justify-center gap-2 cursor-pointer"
                          >
                            <Icon name="play_arrow" size={16} />
                            <span>Play video ({formatBytes(item.size)})</span>
                          </button>
                        )}
                        {item.size <= 250 * 1024 * 1024 && (
                          <button
                            type="button"
                            onClick={handleConfirmAndStartPreview}
                            data-testid="create-preview-now-btn"
                            className="w-full sm:w-auto px-4 py-2.5 rounded-full bg-white/10 hover:bg-white/15 text-white/90 font-medium text-xs transition-colors border border-white/10 flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Icon name="video" size={14} />
                            <span>Generate preview</span>
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={handleDownload}
                      data-testid="download-original-card-btn"
                      className="w-full sm:w-auto px-4 py-2.5 rounded-full bg-white/10 hover:bg-white/15 text-white/90 font-medium text-xs transition-colors border border-white/10 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isDownloading ? (
                        <Icon
                          name="spinner"
                          className="animate-spin"
                          size={14}
                        />
                      ) : (
                        <Icon name="download" size={14} />
                      )}
                      <span>
                        {isDownloading
                          ? downloadProgress
                            ? `Saving (${downloadProgress}) · Cancel`
                            : "Saving · Cancel"
                          : `Download original (${formatBytes(item.size)})`}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={handleDownload}
                className="px-5 py-2.5 rounded-full bg-accent text-white font-medium text-sm hover:brightness-110 transition-colors shadow-md flex items-center gap-2 cursor-pointer"
              >
                {isDownloading ? (
                  <Icon name="spinner" className="animate-spin" size={16} />
                ) : (
                  <Icon name="download" size={16} />
                )}
                <span>
                  {isDownloading
                    ? downloadProgress
                      ? `Saving (${downloadProgress}) · Cancel`
                      : "Saving · Cancel"
                    : "Download file"}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls Bar (Counter & Zoom & Date) */}
      <footer
        className={`flex items-center justify-between h-12 px-4 sm:px-6 bg-black/70 backdrop-blur-xl border-t border-white/[0.08] shrink-0 transition-all duration-300 z-30 select-none ${
          isSlideshow && isChromeHidden
            ? "translate-y-full opacity-0 pointer-events-none"
            : "translate-y-0 opacity-100"
        }`}
      >
        {/* Counter */}
        <div className="text-xs text-white/60 font-medium font-mono min-w-[60px]">
          {currentIndex !== -1
            ? `${currentIndex + 1} / ${allItems.length}`
            : ""}
        </div>

        {/* Center: Clean Date or Subtitle */}
        <div className="hidden sm:flex items-center justify-center text-xs text-white/50 truncate max-w-sm">
          {item.takenAt
            ? new Date(item.takenAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })
            : formattedDate || ""}
        </div>

        {/* Zoom Controls for Images or Spacer */}
        {isImg ? (
          <div className="flex items-center gap-1 bg-white/[0.08] hover:bg-white/[0.12] transition-colors backdrop-blur-md px-2 py-0.5 rounded-full border border-white/10 shadow-xs">
            <button
              type="button"
              aria-label="Zoom out"
              disabled={zoom <= 0.5}
              onClick={() => {
                setZoom((z) => {
                  const next = Math.max(0.5, parseFloat((z - 0.25).toFixed(2)));
                  if (Math.abs(next - 1) < 0.03 || next < 1) {
                    setPan({ x: 0, y: 0 });
                    return next < 1 ? next : 1;
                  }
                  return next;
                });
              }}
              className="w-6 h-6 rounded-full flex items-center justify-center text-white/70 hover:text-white hover:bg-white/15 disabled:opacity-30 transition-colors cursor-pointer"
            >
              <Icon name="zoom_out" size={15} />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setPan({ x: 0, y: 0 });
              }}
              title="Click to reset zoom to 100%"
              className="text-xs font-mono text-white/80 hover:text-white transition-colors cursor-pointer px-1 min-w-[38px] text-center"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={zoom >= 6}
              onClick={() =>
                setZoom((z) => {
                  const next = Math.min(6, parseFloat((z + 0.25).toFixed(2)));
                  if (Math.abs(next - 1) < 0.03) {
                    setPan({ x: 0, y: 0 });
                    return 1;
                  }
                  return next;
                })
              }
              className="w-6 h-6 rounded-full flex items-center justify-center text-white/70 hover:text-white hover:bg-white/15 disabled:opacity-30 transition-colors cursor-pointer"
            >
              <Icon name="zoom_in" size={15} />
            </button>
            {zoom !== 1 && (
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="text-[10px] font-medium text-white/70 hover:text-white px-1.5 py-0.5 rounded-full bg-white/10 hover:bg-white/20 transition-colors ml-0.5 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        ) : (
          <div className="min-w-[60px]" />
        )}
      </footer>

      {/* File Details Slide-Over Drawer with Interactive 5-Star Rating */}
      {showInfo && (
        <aside
          className="fixed top-0 right-0 bottom-0 w-80 sm:w-96 bg-neutral-900/95 border-l border-white/15 z-40 flex flex-col backdrop-blur-xl shadow-2xl text-white select-text animate-in slide-in-from-right duration-200"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between h-16 px-5 border-b border-white/10 shrink-0">
            <div className="flex items-center gap-2">
              <Icon name="info" size={18} className="text-amber-400" />
              <h3 className="text-sm font-semibold text-white tracking-wide">
                File Details
              </h3>
            </div>
            <IconButton
              variant="dark"
              size="sm"
              aria-label="Close details"
              onClick={() => setShowInfo(false)}
              className="text-white/70 hover:text-white hover:bg-white/10"
            >
              <Icon name="close" size={18} />
            </IconButton>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {/* File Name & Type */}
            <div>
              <h4 className="text-base font-semibold text-white break-words select-all">
                {item.name}
              </h4>
              <p className="text-xs text-white/50 mt-1 uppercase tracking-wider font-mono">
                {meta.label || item.mime}
              </p>
            </div>

            {/* 5-STAR RATING CONTROL */}
            <div className="p-4 rounded-xl bg-white/5 border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-white/60">
                  Star Rating
                </span>
                {itemRating > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onRate) onRate(item, 0);
                      else onToggleStar(item);
                    }}
                    className="text-[11px] text-red-400 hover:text-red-300 font-medium hover:underline focus:outline-none"
                  >
                    Remove star
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 py-1">
                {[1, 2, 3, 4, 5].map((stars) => (
                  <button
                    key={stars}
                    type="button"
                    onClick={() => {
                      const nextRating = itemRating === stars ? 0 : stars;
                      if (onRate) onRate(item, nextRating);
                      else if (
                        (nextRating > 0 && !isStarred) ||
                        (nextRating === 0 && isStarred)
                      ) {
                        onToggleStar(item);
                      }
                    }}
                    className="p-1 rounded-lg transition-transform hover:scale-125 active:scale-95 hover:bg-white/10 focus:outline-none"
                    title={`Rate ${stars} star${stars > 1 ? "s" : ""}`}
                  >
                    <Icon
                      name={stars <= itemRating ? "star_filled" : "star"}
                      size={26}
                      className={
                        stars <= itemRating
                          ? "text-amber-400"
                          : "text-white/30 hover:text-amber-300 transition-colors"
                      }
                    />
                  </button>
                ))}
                <span className="ml-2 font-mono text-xs font-semibold text-amber-300">
                  {itemRating > 0 ? `${itemRating}/5` : "0/5"}
                </span>
              </div>

              <p className="text-[11px] text-white/60">
                {itemRating > 0
                  ? `Rated ${itemRating} Star${itemRating > 1 ? "s" : ""} · Starred in vault`
                  : "Unrated · Click any star to rate and star"}
              </p>
            </div>

            {/* Camera & Lens Details (EXIF) */}
            {exifData &&
              (exifData.model || exifData.iso || exifData.fNumber) && (
                <div className="p-4 rounded-xl bg-white/5 border border-white/10 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/60">
                    <Icon name="camera" size={14} className="text-amber-400" />
                    <span>Camera & Settings</span>
                  </div>
                  {exifData.model && (
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyExif(
                          exifData.make &&
                            !exifData
                              .model!.toLowerCase()
                              .includes(exifData.make.toLowerCase())
                            ? `${exifData.make} ${exifData.model}`
                            : exifData.model!,
                          "model",
                        )
                      }
                      className="text-left text-sm font-medium text-white/95 hover:text-amber-300 transition-colors cursor-pointer group flex items-center gap-1.5"
                      title="Click to copy camera model"
                    >
                      <span>
                        {exifData.make &&
                        !exifData.model
                          .toLowerCase()
                          .includes(exifData.make.toLowerCase())
                          ? `${exifData.make} ${exifData.model}`
                          : exifData.model}
                      </span>
                      {copiedExifField === "model" && (
                        <span className="text-[10px] text-amber-300 font-mono bg-amber-400/20 px-1 rounded">
                          Copied!
                        </span>
                      )}
                    </button>
                  )}
                  {exifData.lensModel && (
                    <p className="text-xs text-white/60 font-mono">
                      {exifData.lensModel}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-mono text-white/80">
                    {exifData.fNumber && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyExif(`f/${exifData.fNumber}`, "fNumber")
                        }
                        className="bg-white/10 hover:bg-white/20 px-2 py-0.5 rounded transition-colors cursor-pointer"
                        title="Click to copy aperture"
                      >
                        {copiedExifField === "fNumber"
                          ? "Copied!"
                          : `f/${exifData.fNumber}`}
                      </button>
                    )}
                    {exifData.exposureTime && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyExif(
                            String(exifData.exposureTime),
                            "exposureTime",
                          )
                        }
                        className="bg-white/10 hover:bg-white/20 px-2 py-0.5 rounded transition-colors cursor-pointer"
                        title="Click to copy shutter speed"
                      >
                        {copiedExifField === "exposureTime"
                          ? "Copied!"
                          : exifData.exposureTime}
                      </button>
                    )}
                    {exifData.iso && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyExif(`ISO ${exifData.iso}`, "iso")
                        }
                        className="bg-white/10 hover:bg-white/20 px-2 py-0.5 rounded transition-colors cursor-pointer"
                        title="Click to copy ISO"
                      >
                        {copiedExifField === "iso"
                          ? "Copied!"
                          : `ISO ${exifData.iso}`}
                      </button>
                    )}
                    {exifData.focalLength && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyExif(
                            `${exifData.focalLength}mm`,
                            "focalLength",
                          )
                        }
                        className="bg-white/10 hover:bg-white/20 px-2 py-0.5 rounded transition-colors cursor-pointer"
                        title="Click to copy focal length"
                      >
                        {copiedExifField === "focalLength"
                          ? "Copied!"
                          : `${exifData.focalLength}mm`}
                      </button>
                    )}
                  </div>
                </div>
              )}

            {/* GPS Location & Maps */}
            {exifData &&
              typeof exifData.latitude === "number" &&
              typeof exifData.longitude === "number" && (
                <div className="p-4 rounded-xl bg-white/5 border border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-white/60">
                      <Icon
                        name="location_on"
                        size={14}
                        className="text-rose-400"
                      />
                      <span>Location</span>
                    </div>
                    {exifData.altitude !== undefined && (
                      <span className="text-[10px] text-white/50 font-mono">
                        {exifData.altitude}m alt
                      </span>
                    )}
                  </div>

                  {/* Embedded OpenStreetMap Preview */}
                  <div className="relative w-full h-32 rounded-lg overflow-hidden border border-white/15 bg-neutral-900 group select-none">
                    <iframe
                      title="Location preview"
                      width="100%"
                      height="100%"
                      loading="lazy"
                      className="border-0 pointer-events-none opacity-85 group-hover:opacity-100 transition-opacity"
                      src={`https://www.openstreetmap.org/export/embed.html?bbox=${exifData.longitude - 0.008}%2C${exifData.latitude - 0.005}%2C${exifData.longitude + 0.008}%2C${exifData.latitude + 0.005}&layer=mapnik&marker=${exifData.latitude}%2C${exifData.longitude}`}
                    />
                    <div className="absolute inset-0 pointer-events-none bg-gradient-to-t from-black/60 via-transparent to-transparent flex items-end p-2">
                      <span className="text-[10px] font-mono text-white/90 bg-black/60 backdrop-blur-sm px-1.5 py-0.5 rounded border border-white/20">
                        {exifData.latitude.toFixed(4)}°,{" "}
                        {exifData.longitude.toFixed(4)}°
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() =>
                        handleCopyExif(
                          `${exifData.latitude!.toFixed(6)}, ${exifData.longitude!.toFixed(6)}`,
                          "coords",
                        )
                      }
                      className="text-xs font-mono text-white/90 hover:text-amber-300 transition-colors cursor-pointer text-left flex items-center gap-1"
                      title="Click to copy coordinates"
                    >
                      <span>
                        {exifData.latitude.toFixed(6)}°,{" "}
                        {exifData.longitude.toFixed(6)}°
                      </span>
                      {copiedExifField === "coords" && (
                        <span className="text-[10px] text-amber-300 font-mono bg-amber-400/20 px-1 rounded">
                          Copied!
                        </span>
                      )}
                    </button>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <a
                      href={`https://www.google.com/maps?q=${exifData.latitude},${exifData.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium border border-white/10 transition-colors"
                    >
                      <span>Google Maps</span>
                      <Icon
                        name="open_in_new"
                        size={12}
                        className="text-white/60"
                      />
                    </a>
                    <a
                      href={`https://maps.apple.com/?q=${exifData.latitude},${exifData.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium border border-white/10 transition-colors"
                    >
                      <span>Apple Maps</span>
                      <Icon
                        name="open_in_new"
                        size={12}
                        className="text-white/60"
                      />
                    </a>
                  </div>
                </div>
              )}

            {/* Information List */}
            <div className="space-y-3.5 text-xs">
              {isLive && (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">Media Type</span>
                  <span className="font-medium text-amber-300 flex items-center gap-1.5">
                    <Icon name="live_photo" size={13} />
                    Apple Live Photo
                  </span>
                </div>
              )}

              {companionItem && (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">
                    {isVideoItem(companionItem)
                      ? "Paired Video"
                      : "Paired Photo"}
                  </span>
                  {onSelectItem ? (
                    <button
                      type="button"
                      onClick={() => onSelectItem(companionItem)}
                      className="font-mono text-amber-400 hover:text-amber-300 hover:underline truncate max-w-[180px] text-right cursor-pointer"
                      title={`Switch to ${companionItem.name}`}
                    >
                      {companionItem.name} ↗
                    </button>
                  ) : (
                    <span className="font-mono text-white/90 truncate max-w-[180px]">
                      {companionItem.name}
                    </span>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between py-1 border-b border-white/5">
                <span className="text-white/50">Size</span>
                <span className="font-mono text-white/90">
                  {formatBytes(item.size)}
                </span>
              </div>

              {item.width && item.height ? (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">Dimensions</span>
                  <span className="font-mono text-white/90">
                    {item.width} × {item.height}
                  </span>
                </div>
              ) : null}

              {item.durationMs ? (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">Duration</span>
                  <span className="font-mono text-white/90">
                    {Math.round(item.durationMs / 1000)}s
                  </span>
                </div>
              ) : null}

              <div className="flex items-center justify-between py-1 border-b border-white/5">
                <span className="text-white/50">Uploaded</span>
                <span className="text-white/90">
                  {new Date(item.uploadedAt).toLocaleString()}
                </span>
              </div>

              {item.modifiedAt && (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">Modified</span>
                  <span className="text-white/90">
                    {new Date(item.modifiedAt).toLocaleString()}
                  </span>
                </div>
              )}

              {item.takenAt && (
                <div className="flex items-center justify-between py-1 border-b border-white/5">
                  <span className="text-white/50">Captured</span>
                  <span className="text-white/90">
                    {new Date(item.takenAt).toLocaleString()}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between py-1 border-b border-white/5">
                <span className="text-white/50">Encrypted Chunks</span>
                <span className="font-mono text-white/90">
                  {item.chunks?.length || 1} chunk
                  {item.chunks?.length === 1 ? "" : "s"}
                </span>
              </div>

              {item.sha256 && (
                <div className="pt-2">
                  <div className="flex items-center justify-between text-white/50 mb-1">
                    <span>SHA-256 Checksum</span>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyToClipboard(item.sha256);
                        if (ok) {
                          alert("SHA-256 copied to clipboard");
                        }
                      }}
                      className="text-[11px] text-amber-400 hover:underline flex items-center gap-1"
                    >
                      <Icon name="copy" size={12} />
                      Copy
                    </button>
                  </div>
                  <p className="font-mono text-[10px] text-white/70 break-all bg-black/40 p-2 rounded-lg border border-white/5 select-all">
                    {item.sha256}
                  </p>
                </div>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(content, document.body)
    : content;
};
