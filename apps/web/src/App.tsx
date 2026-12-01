import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from "react";
import {
  VaultHeader,
  ItemManifest,
  deriveSubkey,
  decryptManifest,
  encryptManifest,
  hexToBytes,
  bytesToHex,
} from "@televault/crypto";

import { api, ApiItem } from "./api";
import { idb } from "./db";
import { uploadManager, UploadQueueItem } from "./upload/uploader";
import {
  uploadFilesWithStructure,
  scanDropDataTransfer,
  ScannedUploadFile,
} from "./upload/folderUpload";
import {
  getBreadcrumbs,
  getFolderContents,
  getDescendantIds,
  getUniqueName,
  computeDeleteTargetStats,
} from "./utils/folderTree";
import { getFileTypeMeta } from "./utils/fileType";
import { matchItemSearch } from "./utils/searchFilter";
import { videoThumbnailRepairManager } from "./utils/repairThumbnails";
import { thumbnailQueue } from "./utils/thumbnailQueue";
import { downloadItemFile } from "./utils/streamDownload";

const LoginScreen = React.lazy(() =>
  import("./components/LoginScreen").then((m) => ({ default: m.LoginScreen })),
);
const SetupWizard = React.lazy(() =>
  import("./components/SetupWizard").then((m) => ({ default: m.SetupWizard })),
);
const UnlockScreen = React.lazy(() =>
  import("./components/UnlockScreen").then((m) => ({ default: m.UnlockScreen })),
);
import { DriveHeader } from "./components/DriveHeader";
import { DriveSidebar, NavRoute } from "./components/DriveSidebar";
import {
  DriveMainView,
  detectDuplicatesInView,
} from "./components/DriveMainView";
import { TimelineGrid } from "./components/TimelineGrid";
import { DriveDetailsPanel } from "./components/DriveDetailsPanel";
import { MultiSelectActionDock } from "./components/MultiSelectActionDock";
import { UploadProgressBanner } from "./components/UploadProgressBanner";
import {
  FlyUploadAnimation,
  FlyAnimationPayload,
} from "./components/FlyUploadAnimation";
import {
  calculateStorageBreakdown,
  StorageBreakdown,
  isPhotoItem,
  isVideoItem,
} from "./utils/storageBreakdown";
const StorageDetailsModal = React.lazy(() =>
  import("./components/StorageDetailsModal").then((m) => ({
    default: m.StorageDetailsModal,
  })),
);
import {
  RenameDialog,
  NewFolderDialog,
  MoveDialog,
  ConfirmDeleteDialog,
} from "./components/DriveDialogs";
const ShortcutsDialog = React.lazy(() =>
  import("./components/ShortcutsDialog").then((m) => ({
    default: m.ShortcutsDialog,
  })),
);
import {
  FilterCategory,
  FilterModified,
  FilterRating,
} from "./components/DriveFilterChips";
import { Icon } from "./components/ui/Icon";
import { BrandLogo } from "./components/ui/BrandLogo";
import { Toaster, toast } from "./components/ui/Toaster";

const DrivePreview = React.lazy(() =>
  import("./components/DrivePreview").then((m) => ({
    default: m.DrivePreview,
  })),
);
const SettingsModal = React.lazy(() =>
  import("./components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  })),
);
const CommandPaletteModal = React.lazy(() =>
  import("./components/CommandPaletteModal").then((m) => ({
    default: m.CommandPaletteModal,
  })),
);
const UploadCenterModal = React.lazy(() =>
  import("./components/UploadCenterModal").then((m) => ({
    default: m.UploadCenterModal,
  })),
);
import { InterruptedBanner } from "./components/InterruptedBanner";

type AppState = "loading" | "login" | "setup" | "unlock" | "unlocked";

export const App: React.FC = () => {
  const [appState, setAppState] = useState<AppState>("loading");
  const [isSlowLoading, setIsSlowLoading] = useState(false);
  const [header, setHeader] = useState<VaultHeader | null>(null);
  const [masterKey, setMasterKey] = useState<CryptoKey | null>(null);
  const [manifestKey, setManifestKey] = useState<CryptoKey | null>(null);
  const [thumbKey, setThumbKey] = useState<CryptoKey | null>(null);

  // Library items & revisions
  const [items, setItems] = useState<ItemManifest[]>([]);
  const [itemRevs, setItemRevs] = useState<Record<string, number>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Per-item promise chain for serialized manifest updates (prevents 409 conflicts & races)
  const inFlightUpdatePromises = useRef<Map<string, Promise<void>>>(new Map());
  const latestRevsRef = useRef<Record<string, number>>({});

  useEffect(() => {
    latestRevsRef.current = { ...latestRevsRef.current, ...itemRevs };
  }, [itemRevs]);

  // Routing state
  const [currentRoute, setCurrentRoute] = useState<NavRoute>("drive");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Filters
  const [categoryFilter, setCategoryFilter] = useState<FilterCategory>("all");
  const [modifiedFilter, setModifiedFilter] = useState<FilterModified>("all");
  const [ratingFilter, setRatingFilter] = useState<FilterRating>("all");

  // Modals & Panels
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<ItemManifest | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isCommandOpen, setIsCommandOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isUploadCenterOpen, setIsUploadCenterOpen] = useState(false);

  // Dialogs state
  const [renameTarget, setRenameTarget] = useState<ItemManifest | null>(null);
  const [isNewFolderOpen, setIsNewFolderOpen] = useState(false);
  const [moveTargets, setMoveTargets] = useState<ItemManifest[] | null>(null);
  const [confirmDeleteTargets, setConfirmDeleteTargets] = useState<{
    items: ItemManifest[];
    isEmptyTrash?: boolean;
  } | null>(null);
  const [deleteProgress, setDeleteProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [failedTelegramDeletes, setFailedTelegramDeletes] = useState<
    Array<{ messageId: number; error: string; itemId?: string }>
  >(() => {
    try {
      const saved = localStorage.getItem("tv_failed_tg_deletes");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(
        "tv_failed_tg_deletes",
        JSON.stringify(failedTelegramDeletes),
      );
    } catch {}
  }, [failedTelegramDeletes]);

  // Snackbar state
  const [snackbar, setSnackbar] = useState<{
    message: string;
    isOpen: boolean;
    actionLabel?: string;
    onAction?: () => void;
  }>({ message: "", isOpen: false });

  // Upload & Export state
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [usedBytes, setUsedBytes] = useState(0);
  const [zipProgress, setZipProgress] = useState<string | null>(null);
  const zipAbortRef = useRef<AbortController | null>(null);

  // Settings initial tab & Storage Modal & Fly Animation
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "general" | "doctor" | "storage" | "passphrase"
  >("general");
  const [isStorageDetailsOpen, setIsStorageDetailsOpen] = useState(false);
  const [flyPayload, setFlyPayload] = useState<FlyAnimationPayload | null>(
    null,
  );
  const [isWindowDragging, setIsWindowDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const isInternalDragRef = useRef(false);

  const storageBreakdown: StorageBreakdown = useMemo(
    () => calculateStorageBreakdown(items),
    [items],
  );
  const duplicateItemsCount = useMemo(
    () => detectDuplicatesInView(items).length,
    [items],
  );

  const selectedTotalBytes = useMemo(() => {
    let total = 0;
    for (const item of items) {
      if (selectedIds.has(item.id)) {
        total += item.size || 0;
      }
    }
    return total;
  }, [items, selectedIds]);

  // Hidden File Inputs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  // Theme state
  const [theme, setTheme] = useState<"light" | "dark" | "system">(() => {
    return (localStorage.getItem("tv_theme") as any) || "light";
  });

  // Auto-lock idle timer
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(() => {
    const saved = localStorage.getItem("tv_autolock");
    return saved ? parseInt(saved, 10) : 15;
  });
  const lastActivityRef = useRef<number>(Date.now());

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  // 1. Theme handler
  useEffect(() => {
    localStorage.setItem("tv_theme", theme);
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme, isDark]);

  // Server Build Version Synchronization
  const [newVersionAvailable, setNewVersionAvailable] = useState<string | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    const checkVersion = async () => {
      try {
        const res = await fetch("/api/version");
        if (!res.ok) return;
        const data = await res.json();
        if (
          active &&
          data.ok &&
          data.version &&
          typeof __APP_VERSION__ !== "undefined" &&
          data.version !== __APP_VERSION__
        ) {
          setNewVersionAvailable(data.version);
        }
      } catch {}
    };

    checkVersion();
    const interval = setInterval(checkVersion, 60000);
    const onFocus = () => checkVersion();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);

    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);

  // 2. Hash Routing synchronization
  const parseHash = useCallback(() => {
    const hash = window.location.hash || "#/drive";
    React.startTransition(() => {
      if (hash === "#/photos") {
        setCurrentRoute("photos");
        setCurrentFolderId(null);
      } else if (hash === "#/videos") {
        setCurrentRoute("videos");
        setCurrentFolderId(null);
      } else if (hash === "#/recent") {
        setCurrentRoute("recent");
        setCurrentFolderId(null);
      } else if (hash === "#/starred") {
        setCurrentRoute("starred");
        setCurrentFolderId(null);
      } else if (hash === "#/trash") {
        setCurrentRoute("trash");
        setCurrentFolderId(null);
      } else if (hash.startsWith("#/drive/")) {
        setCurrentRoute("drive");
        setCurrentFolderId(hash.replace("#/drive/", ""));
      } else if (hash.startsWith("#/search?q=")) {
        let q = "";
        try {
          q = decodeURIComponent(hash.replace("#/search?q=", ""));
        } catch {
          q = hash.replace("#/search?q=", "");
        }
        setCurrentRoute("drive");
        setCurrentFolderId(null);
        setSearchQuery(q);
      } else {
        setCurrentRoute("drive");
        setCurrentFolderId(null);
      }
    });
  }, []);

  useEffect(() => {
    parseHash();
    window.addEventListener("hashchange", parseHash);
    return () => window.removeEventListener("hashchange", parseHash);
  }, [parseHash]);

  const updateRoute = (route: NavRoute, folderId: string | null = null) => {
    setSelectedIds(new Set());
    React.startTransition(() => {
      setCurrentRoute(route);
      setCurrentFolderId(folderId);
    });
    const nextHash =
      route === "drive"
        ? folderId
          ? `#/drive/${folderId}`
          : "#/drive"
        : `#/${route}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  // 3. Initial Auth & Vault Check
  const checkVaultStatus = useCallback(async () => {
    try {
      const res = await api.getVault();
      if (res.status === 401) {
        setAppState("login");
        return;
      }
      if (res.status === 404 || !res.header) {
        setAppState("setup");
        return;
      }

      // Fresh Start / Reset Epoch detection: flush client cache if server epoch advanced
      const serverEpoch = res.resetEpoch || 0;
      const localEpoch = parseInt(
        localStorage.getItem("tv_reset_epoch") || "0",
        10,
      );
      if (serverEpoch > localEpoch) {
        await idb.clearAllCaches().catch(() => {});
        uploadManager.cancelAll();
        localStorage.removeItem("tv_failed_tg_deletes");
        localStorage.removeItem("tv_cleanup_notice_dismissed");
        localStorage.setItem("tv_reset_epoch", serverEpoch.toString());
      }

      setHeader(res.header);
      const remembered = await idb.getRememberedKey();
      if (remembered) {
        await activateKeys(remembered, res.header);
      } else {
        setAppState("unlock");
      }
    } catch {
      setAppState("login");
    }
  }, []);

  useEffect(() => {
    checkVaultStatus();
  }, [checkVaultStatus]);

  useEffect(() => {
    if (appState === "loading") {
      const timer = setTimeout(() => setIsSlowLoading(true), 4000);
      return () => clearTimeout(timer);
    } else {
      setIsSlowLoading(false);
    }
  }, [appState]);

  // 4. Activate keys & sync items
  const activateKeys = async (mKey: CryptoKey, vHeader?: VaultHeader) => {
    try {
      setMasterKey(mKey);
      if (vHeader) setHeader(vHeader);

      const mfk = await deriveSubkey(mKey, "manifest");
      const thk = await deriveSubkey(mKey, "thumb");
      setManifestKey(mfk);
      setThumbKey(thk);

      uploadManager.setMasterKey(mKey);
      // Immediately unlock UI so user never gets stuck on the loading screen
      setAppState("unlocked");
      await syncItems(mfk);
    } catch (err) {
      console.error("Failed to activate keys:", err);
      setAppState("unlock");
    }
  };

  const syncItems = async (mfk: CryptoKey) => {
    try {
      const allApiItems: ApiItem[] = [];
      let currentSince = 0;
      let hasMore = true;

      while (hasMore) {
        const res = await api.getItems(currentSince, 500);
        if (!res.ok) {
          break;
        }
        if (res.items && res.items.length > 0) {
          allApiItems.push(...res.items);
        }
        const tombCount = Array.isArray(res.tombstones)
          ? res.tombstones.length
          : 0;
        const serverHasMore =
          typeof (res as any).hasMore === "boolean"
            ? (res as any).hasMore
            : (res.items?.length || 0) >= 500 || tombCount >= 500;
        if (
          !serverHasMore ||
          typeof res.nextSeq !== "number" ||
          res.nextSeq <= currentSince
        ) {
          hasMore = false;
        } else {
          currentSince = res.nextSeq;
        }
      }

      const decryptedItems: ItemManifest[] = [];
      const revs: Record<string, number> = {};
      let totalBytes = 0;

      // Parallelize manifest decryption in batches of 16 for high performance
      const CHUNK_SIZE = 16;
      for (let i = 0; i < allApiItems.length; i += CHUNK_SIZE) {
        const batch = allApiItems.slice(i, i + CHUNK_SIZE);
        const batchResults = await Promise.all(
          batch.map(async (item) => {
            try {
              const cipherBytes = hexToBytes(item.manifest);
              const manifest = await decryptManifest(
                mfk,
                hexToBytes(item.id),
                item.rev,
                cipherBytes,
              );
              manifest.rev = item.rev;
              return { manifest, rev: item.rev, id: item.id };
            } catch (e) {
              console.error(`Failed to decrypt item ${item.id}:`, e);
              return null;
            }
          }),
        );

        for (const r of batchResults) {
          if (r) {
            decryptedItems.push(r.manifest);
            revs[r.id] = r.rev;
            totalBytes += r.manifest.size || 0;
          }
        }
      }

      latestRevsRef.current = { ...latestRevsRef.current, ...revs };
      setItems(decryptedItems);
      setItemRevs(revs);
      setUsedBytes(totalBytes);
      uploadManager.setExistingItems(decryptedItems);
    } catch (err) {
      console.error("Failed to sync items:", err);
    }
  };

  // 5. Upload Manager subscriptions & callbacks
  const getUploadQueueStructureKey = (list: UploadQueueItem[]): string =>
    list.map((u) => `${u.id}:${u.status}:${u.parentId ?? ""}`).join("|");

  useEffect(() => {
    if (typeof window !== "undefined")
      (window as any).uploadManager = uploadManager;

    let lastStructureKey = getUploadQueueStructureKey(uploadManager.getQueue());

    const unsubscribe = uploadManager.subscribe((q) => {
      // Only re-render the root App & grid views when upload membership, status, or target folder changes.
      // Byte-level progress ticks are consumed locally by UploadProgressBanner & DriveUploadingCard.
      const nextStructureKey = getUploadQueueStructureKey(q);
      if (nextStructureKey !== lastStructureKey) {
        lastStructureKey = nextStructureKey;
        setUploadQueue(q);
      }
    });

    uploadManager.setOnItemCommitted((newManifest, rev = 2) => {
      newManifest.rev = rev;
      const isNewItem = !(newManifest.id in latestRevsRef.current);
      setItems((prev) => {
        const exists = prev.some((i) => i.id === newManifest.id);
        if (exists) {
          return prev.map((i) => (i.id === newManifest.id ? newManifest : i));
        }
        return [newManifest, ...prev];
      });
      latestRevsRef.current[newManifest.id] = rev;
      setItemRevs((prev) => ({ ...prev, [newManifest.id]: rev }));
      if (isNewItem) {
        setUsedBytes((prev) => prev + (newManifest.size || 0));
        toast.success(`${newManifest.name} upload complete`);
      }
    });

    return () => {
      unsubscribe();
    };
  }, []);

  // Keep uploadManager existing items continuously synchronized for zero-duplicate uploads
  useEffect(() => {
    uploadManager.setExistingItems(items);
  }, [items]);

  // Synchronize keys and vault items with videoThumbnailRepairManager across all routes
  useEffect(() => {
    if (masterKey && thumbKey) {
      videoThumbnailRepairManager.setKeys(masterKey, thumbKey);
    }
  }, [masterKey, thumbKey]);

  useEffect(() => {
    if (items.length > 0) {
      videoThumbnailRepairManager.setAllItems(items);
    }
  }, [items]);

  // 6. Auto-lock Idle Timer
  useEffect(() => {
    if (appState !== "unlocked" || autoLockMinutes <= 0) return;

    const handleUserActivity = () => {
      lastActivityRef.current = Date.now();
    };

    window.addEventListener("mousemove", handleUserActivity);
    window.addEventListener("keydown", handleUserActivity);
    window.addEventListener("touchstart", handleUserActivity);
    window.addEventListener("click", handleUserActivity);

    const interval = setInterval(() => {
      if (uploadManager.hasActiveUploads()) {
        lastActivityRef.current = Date.now();
        return;
      }
      const idleTime = Date.now() - lastActivityRef.current;
      if (idleTime >= autoLockMinutes * 60 * 1000) {
        handleLock();
      }
    }, 10_000);

    return () => {
      window.removeEventListener("mousemove", handleUserActivity);
      window.removeEventListener("keydown", handleUserActivity);
      window.removeEventListener("touchstart", handleUserActivity);
      window.removeEventListener("click", handleUserActivity);
      clearInterval(interval);
    };
  }, [appState, autoLockMinutes]);

  const handleLock = () => {
    idb.clearRememberedKey().catch(() => {});
    uploadManager.clearMasterKey();
    thumbnailQueue.clear();
    setMasterKey(null);
    setManifestKey(null);
    setThumbKey(null);
    setSelectedIds(new Set());
    setPreviewItem(null);
    setIsDetailsOpen(false);
    setIsSettingsOpen(false);
    setAppState("unlock");
  };

  const handleLogout = async () => {
    uploadManager.clearMasterKey();
    thumbnailQueue.clear();
    await idb.clearRememberedKey().catch(() => {});
    await idb.clearAllCaches().catch(() => {});
    await api.logout().catch(() => {});
    latestRevsRef.current = {};
    setItemRevs({});
    setMasterKey(null);
    setManifestKey(null);
    setThumbKey(null);
    setHeader(null);
    setItems([]);
    setSelectedIds(new Set());
    setPreviewItem(null);
    setAppState("login");
  };

  // 8. Navigation & Breadcrumb derivation
  const currentFolder = useMemo(() => {
    if (!currentFolderId) return null;
    return (
      items.find((i) => i.id === currentFolderId && i.kind === "folder") || null
    );
  }, [items, currentFolderId]);

  const breadcrumbs = useMemo(() => {
    return getBreadcrumbs(items, currentFolderId);
  }, [items, currentFolderId]);

  // 9. Filtered Items Calculation
  const filteredViewItems = useMemo(() => {
    let result = items;

    // Filter by Route
    if (currentRoute === "trash") {
      result = result.filter((i) => i.trashed);
    } else {
      result = result.filter((i) => !i.trashed);

      if (currentRoute === "starred") {
        result = result.filter(
          (i) => i.starred || i.favorite || (i.rating && i.rating > 0),
        );
      } else if (currentRoute === "recent") {
        // Last 30 days or up to 200 items, sorted by uploadedAt descending
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
        result = result
          .filter((i) => new Date(i.uploadedAt).getTime() >= cutoff)
          .sort(
            (a, b) =>
              new Date(b.uploadedAt).getTime() -
              new Date(a.uploadedAt).getTime(),
          )
          .slice(0, 200);
      } else if (currentRoute === "photos") {
        // Photos view shows all images regardless of folder
        result = result.filter(
          (i) => i.kind !== "folder" && isPhotoItem(i.mime, i.name),
        );
      } else if (currentRoute === "videos") {
        // Videos view shows only videos regardless of folder
        result = result.filter(
          (i) => i.kind !== "folder" && isVideoItem(i.mime, i.name),
        );
      } else if (currentRoute === "drive") {
        // Only items in current folder unless searching or filtering
        const isFiltering = Boolean(
          searchQuery.trim() ||
          categoryFilter !== "all" ||
          modifiedFilter !== "all" ||
          ratingFilter !== "all",
        );
        if (!isFiltering) {
          result = result.filter(
            (i) => (i.parentId ?? null) === currentFolderId,
          );
        }
      }
    }

    // Filter by Search Query (with power search token support: is:starred, is:duplicate, ext:pdf, rating:5, size:>10mb)
    if (searchQuery.trim()) {
      let duplicateIds: Set<string> | undefined;
      if (/\bis:(?:duplicate|dup)\b/i.test(searchQuery)) {
        const dups = detectDuplicatesInView(items);
        duplicateIds = new Set(dups.map((d) => d.id));
      }
      result = result.filter((i) =>
        matchItemSearch(i, searchQuery, { duplicateIds }),
      );
    }

    // Filter by Category Chip
    if (categoryFilter !== "all") {
      if (categoryFilter === "folders") {
        result = result.filter((i) => i.kind === "folder");
      } else {
        result = result.filter((i) => {
          if (i.kind === "folder") return false;
          const meta = getFileTypeMeta(i.mime, i.kind, i.name);
          if (categoryFilter === "images") return meta.category === "image";
          if (categoryFilter === "videos") return meta.category === "video";
          if (categoryFilter === "pdfs") return meta.category === "pdf";
          if (categoryFilter === "docs") return meta.category === "doc";
          if (categoryFilter === "audio") return meta.category === "audio";
          if (categoryFilter === "archives") return meta.category === "archive";
          return true;
        });
      }
    }

    // Filter by Modified Date Chip
    if (modifiedFilter !== "all") {
      const now = Date.now();
      let limitMs = 0;
      if (modifiedFilter === "today") limitMs = 24 * 60 * 60 * 1000;
      if (modifiedFilter === "7days") limitMs = 7 * 24 * 60 * 60 * 1000;
      if (modifiedFilter === "30days") limitMs = 30 * 24 * 60 * 60 * 1000;
      if (modifiedFilter === "this_year") limitMs = 365 * 24 * 60 * 60 * 1000;

      if (limitMs > 0) {
        result = result.filter(
          (i) => now - new Date(i.uploadedAt).getTime() <= limitMs,
        );
      }
    }

    // Filter by Rating Chip
    if (ratingFilter !== "all") {
      result = result.filter((item) => {
        if (item.kind === "folder") return false;
        const isStarred = Boolean(
          item.starred || item.favorite || (item.rating && item.rating > 0),
        );
        const rating = item.rating || (isStarred ? 5 : 0);
        if (ratingFilter === "5") return rating === 5;
        if (ratingFilter === "4_plus") return rating >= 4;
        if (ratingFilter === "3_plus") return rating >= 3;
        if (ratingFilter === "starred") return isStarred;
        if (ratingFilter === "unrated")
          return !isStarred && (!item.rating || item.rating === 0);
        return true;
      });
    }

    return result;
  }, [
    items,
    currentRoute,
    currentFolderId,
    searchQuery,
    categoryFilter,
    modifiedFilter,
    ratingFilter,
  ]);

  // Partition into folders and files
  const viewFolders = useMemo(() => {
    return filteredViewItems.filter((i) => i.kind === "folder");
  }, [filteredViewItems]);

  const viewFiles = useMemo(() => {
    return filteredViewItems.filter((i) => i.kind !== "folder");
  }, [filteredViewItems]);

  const [sortVersion, setSortVersion] = useState(0);
  useEffect(() => {
    const onSortChanged = () => setSortVersion((v) => v + 1);
    window.addEventListener("tv:sort-changed", onSortChanged);
    window.addEventListener("storage", onSortChanged);
    return () => {
      window.removeEventListener("tv:sort-changed", onSortChanged);
      window.removeEventListener("storage", onSortChanged);
    };
  }, []);

  const previewItemsList = useMemo(() => {
    if (currentRoute === "photos" || currentRoute === "videos") {
      return [...filteredViewItems]
        .filter((i) => i.kind !== "folder")
        .sort((a, b) => {
          const timeA = new Date(a.takenAt || a.uploadedAt).getTime();
          const timeB = new Date(b.takenAt || b.uploadedAt).getTime();
          return timeB - timeA;
        });
    }
    const sortField =
      (typeof localStorage !== "undefined" &&
        localStorage.getItem("tv_sort_field")) ||
      "name";
    const sortOrder =
      (typeof localStorage !== "undefined" &&
        localStorage.getItem("tv_sort_order")) ||
      "asc";
    return [...viewFiles].sort((a, b) => {
      let cmp = 0;
      if (sortField === "name") {
        cmp = a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: "base",
        });
      } else if (sortField === "size") {
        cmp = (a.size || 0) - (b.size || 0);
      } else {
        const timeA = new Date(a.uploadedAt).getTime();
        const timeB = new Date(b.uploadedAt).getTime();
        cmp = timeA - timeB;
      }
      return sortOrder === "asc" ? cmp : -cmp;
    });
  }, [currentRoute, filteredViewItems, viewFiles, sortVersion]);

  const activePreviewList = useMemo(() => {
    if (!previewItem) return previewItemsList;
    if (previewItemsList.some((i) => i.id === previewItem.id)) {
      return previewItemsList;
    }
    return [previewItem, ...previewItemsList];
  }, [previewItem, previewItemsList]);

  const lastSelectedIdRef = useRef<string | null>(null);

  // 10. Selection Handlers
  const handleToggleSelect = (
    id: string,
    e?:
      | React.MouseEvent
      | {
          isCheckbox?: boolean;
          shiftKey?: boolean;
          ctrlKey?: boolean;
          metaKey?: boolean;
        },
  ) => {
    const isShift = Boolean(e?.shiftKey);
    const isModifier = Boolean(e?.ctrlKey || e?.metaKey);
    const isCheckbox = Boolean((e as any)?.isCheckbox);

    setSelectedIds((prev) => {
      const next = new Set(prev);

      if (isShift && lastSelectedIdRef.current) {
        const allList =
          currentRoute === "photos" || currentRoute === "videos"
            ? filteredViewItems
            : [...viewFolders, ...viewFiles];
        const idxA = allList.findIndex(
          (i) => i.id === lastSelectedIdRef.current,
        );
        const idxB = allList.findIndex((i) => i.id === id);
        if (idxA !== -1 && idxB !== -1) {
          const start = Math.min(idxA, idxB);
          const end = Math.max(idxA, idxB);
          for (let i = start; i <= end; i++) {
            next.add(allList[i].id);
          }
        } else {
          next.add(id);
        }
      } else if (isModifier || isCheckbox) {
        // Toggle specific item without clearing selection
        if (next.has(id)) {
          next.delete(id);
          if (lastSelectedIdRef.current === id)
            lastSelectedIdRef.current = null;
        } else {
          next.add(id);
          lastSelectedIdRef.current = id;
        }
      } else {
        // Plain click on card body: single-select or toggle if already only one
        if (next.has(id) && next.size === 1) {
          next.delete(id);
          lastSelectedIdRef.current = null;
        } else {
          next.clear();
          next.add(id);
          lastSelectedIdRef.current = id;
        }
      }
      return next;
    });
  };

  const handleSelectAll = () => {
    const all = [...viewFolders, ...viewFiles];
    setSelectedIds(new Set(all.map((i) => i.id)));
  };

  // Global Keyboard Shortcuts & Arrow Grid Navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (appState !== "unlocked") return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCommandOpen((prev) => !prev);
        return;
      }

      if (
        document.activeElement?.tagName === "INPUT" ||
        document.activeElement?.tagName === "TEXTAREA" ||
        document.activeElement?.tagName === "SELECT" ||
        (document.activeElement as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      // Never trigger background workspace shortcuts when preview or a modal dialog is open
      if (previewItem || document.querySelector('[role="dialog"]')) {
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setIsShortcutsOpen(true);
      } else if (e.key === "Escape") {
        setSelectedIds(new Set());
      } else if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
        e.preventDefault();
        handleSelectAll();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedIds.size > 0 && currentRoute !== "trash") {
          const targets = items.filter((i) => selectedIds.has(i.id));
          handleTrashItems(targets);
        }
      } else if (e.key === "s" || e.key === "S") {
        if (selectedIds.size > 0 && currentRoute !== "trash") {
          e.preventDefault();
          const targets = items.filter((i) => selectedIds.has(i.id));
          handleToggleStarItems(targets);
        }
      } else if (["1", "2", "3", "4", "5"].includes(e.key)) {
        if (selectedIds.size > 0 && currentRoute !== "trash") {
          e.preventDefault();
          const targets = items.filter((i) => selectedIds.has(i.id));
          handleRateItems(targets, parseInt(e.key, 10));
        }
      } else if (e.key === "0") {
        if (selectedIds.size > 0 && currentRoute !== "trash") {
          e.preventDefault();
          const targets = items.filter((i) => selectedIds.has(i.id));
          handleRateItems(targets, 0);
        }
      } else if (e.key === "d" || e.key === "D") {
        if (selectedIds.size > 0 && currentRoute !== "trash") {
          e.preventDefault();
          handleBulkDownloadZip();
        }
      } else if (e.key === "F2") {
        if (selectedIds.size === 1) {
          const target = items.find((i) => selectedIds.has(i.id));
          if (target) setRenameTarget(target);
        }
      } else if (e.key === " ") {
        if (previewItem) {
          // DrivePreview manages its own Spacebar Quick Look close and media play/pause
          return;
        } else if (selectedIds.size === 1) {
          e.preventDefault();
          const target = items.find((i) => selectedIds.has(i.id));
          if (target && target.kind !== "folder") {
            setPreviewItem(target);
            return;
          }
        }
      } else if (e.key === "Enter") {
        if (selectedIds.size === 1) {
          e.preventDefault();
          const target = items.find((i) => selectedIds.has(i.id));
          if (target) {
            if (target.kind === "folder") {
              updateRoute("drive", target.id);
            } else {
              setPreviewItem(target);
            }
          }
        }
      } else if (
        [
          "ArrowRight",
          "ArrowLeft",
          "ArrowDown",
          "ArrowUp",
          "Home",
          "End",
        ].includes(e.key)
      ) {
        if (
          previewItem ||
          isCommandOpen ||
          isSettingsOpen ||
          isUploadCenterOpen ||
          isShortcutsOpen ||
          renameTarget ||
          (moveTargets && moveTargets.length > 0) ||
          confirmDeleteTargets !== null
        ) {
          return;
        }

        const visibleItems =
          currentRoute === "photos" || currentRoute === "videos"
            ? filteredViewItems
            : [...viewFolders, ...viewFiles];

        if (visibleItems.length === 0) return;

        e.preventDefault();

        const isGrid =
          currentRoute === "photos" ||
          currentRoute === "videos" ||
          (localStorage.getItem("tv_view_mode") ||
            localStorage.getItem("televault_view_mode")) !== "list";

        let cols = 1;
        if (isGrid) {
          const w = window.innerWidth;
          if (currentRoute === "photos") {
            const density =
              localStorage.getItem("tv_photos_density") || "comfortable";
            if (density === "compact") {
              cols = w < 480 ? 3 : w < 720 ? 4 : w < 960 ? 6 : w < 1280 ? 7 : 8;
            } else if (density === "large") {
              cols = w < 480 ? 1 : w < 720 ? 2 : w < 960 ? 3 : 4;
            } else {
              cols = w < 480 ? 2 : w < 720 ? 3 : w < 960 ? 4 : w < 1280 ? 5 : 6;
            }
          } else {
            if (w >= 1280) cols = 5;
            else if (w >= 1024) cols = 4;
            else if (w >= 640) cols = 3;
            else cols = 2;
          }
        }

        const activeId =
          lastSelectedIdRef.current || Array.from(selectedIds)[0];
        const currentIdx = activeId
          ? visibleItems.findIndex((i) => i.id === activeId)
          : -1;

        let targetIdx = 0;
        if (e.key === "Home") {
          targetIdx = 0;
        } else if (e.key === "End") {
          targetIdx = visibleItems.length - 1;
        } else if (currentIdx === -1) {
          targetIdx =
            e.key === "ArrowUp" || e.key === "ArrowLeft"
              ? visibleItems.length - 1
              : 0;
        } else {
          switch (e.key) {
            case "ArrowRight":
              targetIdx = Math.min(visibleItems.length - 1, currentIdx + 1);
              break;
            case "ArrowLeft":
              targetIdx = Math.max(0, currentIdx - 1);
              break;
            case "ArrowDown":
              targetIdx = Math.min(visibleItems.length - 1, currentIdx + cols);
              break;
            case "ArrowUp":
              targetIdx = Math.max(0, currentIdx - cols);
              break;
          }
        }

        const targetItem = visibleItems[targetIdx];
        if (!targetItem) return;

        if (e.shiftKey) {
          const anchorId = lastSelectedIdRef.current || targetItem.id;
          const anchorIdx = visibleItems.findIndex((i) => i.id === anchorId);
          const start = Math.min(
            anchorIdx !== -1 ? anchorIdx : targetIdx,
            targetIdx,
          );
          const end = Math.max(
            anchorIdx !== -1 ? anchorIdx : targetIdx,
            targetIdx,
          );
          const nextSet = new Set<string>();
          for (let idx = start; idx <= end; idx++) {
            nextSet.add(visibleItems[idx].id);
          }
          setSelectedIds(nextSet);
        } else {
          setSelectedIds(new Set([targetItem.id]));
          lastSelectedIdRef.current = targetItem.id;
        }

        const el = document.querySelector(
          `[data-filename="${CSS.escape(targetItem.name)}"]`,
        );
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    items,
    selectedIds,
    currentRoute,
    previewItem,
    isCommandOpen,
    isSettingsOpen,
    isUploadCenterOpen,
    isShortcutsOpen,
    renameTarget,
    moveTargets,
    confirmDeleteTargets,
    filteredViewItems,
    viewFolders,
    viewFiles,
  ]);

  // 11. Folder Operations
  const handleCreateFolder = async (
    name: string,
    targetParentId: string | null = currentFolderId,
  ) => {
    if (!manifestKey) return null;
    try {
      const newFolderId = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      const folderManifest: ItemManifest = {
        v: 2,
        id: newFolderId,
        kind: "folder",
        parentId: targetParentId,
        name,
        mime: "application/x-directory",
        size: 0,
        sha256: "",
        chunkSize: 0,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
      };

      const cipher = await encryptManifest(
        manifestKey,
        hexToBytes(newFolderId),
        1,
        folderManifest,
      );

      await api.commitItem({
        id: newFolderId,
        manifest: bytesToHex(cipher),
        chunks: [],
        sizeBytes: 0,
        chunkCount: 0,
      });

      setItems((prev) => [folderManifest, ...prev]);
      setItemRevs((prev) => ({ ...prev, [newFolderId]: 1 }));
      setSnackbar({
        message: `Created folder "${name}"`,
        isOpen: true,
      });
      return newFolderId;
    } catch (err) {
      console.error("Failed to create folder:", err);
      alert("Failed to create folder");
      return null;
    }
  };

  const updateSingleItemManifest = async (
    target: ItemManifest,
    customKey?: CryptoKey,
  ): Promise<number> => {
    const key = customKey || manifestKey;
    if (!key) throw new Error("Manifest key not available");
    const itemId = target.id;

    let currentRev =
      latestRevsRef.current[itemId] || itemRevs[itemId] || target.rev || 1;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const nextRev = currentRev + 1;
        const manifestToEncrypt: ItemManifest = {
          ...target,
          rev: nextRev,
        };

        const cipher = await encryptManifest(
          key,
          hexToBytes(itemId),
          nextRev,
          manifestToEncrypt,
        );

        const res = await api.updateItem(
          itemId,
          bytesToHex(cipher),
          currentRev,
        );

        latestRevsRef.current[itemId] = res.rev;
        setItemRevs((prev) => ({ ...prev, [itemId]: res.rev }));
        return res.rev;
      } catch (err: any) {
        if (err?.status === 409 || err?.currentRev) {
          currentRev =
            typeof err.currentRev === "number"
              ? err.currentRev
              : currentRev + 1;
          latestRevsRef.current[itemId] = currentRev;
          setItemRevs((prev) => ({ ...prev, [itemId]: currentRev }));
          continue;
        }
        throw err;
      }
    }
    throw new Error(
      `Failed to update item manifest for ${itemId} after conflict retries`,
    );
  };

  const persistItemManifest = async (target: ItemManifest): Promise<void> => {
    if (!manifestKey) return;
    const itemId = target.id;
    const prev =
      inFlightUpdatePromises.current.get(itemId) || Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        await updateSingleItemManifest(target);
      });

    const tracked = run.finally(() => {
      if (inFlightUpdatePromises.current.get(itemId) === tracked) {
        inFlightUpdatePromises.current.delete(itemId);
      }
    });

    inFlightUpdatePromises.current.set(itemId, tracked);
    return tracked;
  };

  const handleRenameConfirm = async (newName: string) => {
    if (!manifestKey || !renameTarget) return;
    try {
      const updated: ItemManifest = { ...renameTarget, name: newName };
      await persistItemManifest(updated);
      setItems((prev) =>
        prev.map((i) => (i.id === renameTarget.id ? updated : i)),
      );
      setPreviewItem((prev) =>
        prev && prev.id === renameTarget.id ? updated : prev,
      );
      toast.success(`Renamed to "${newName}"`);
    } catch (err: any) {
      console.error("Rename failed:", err);
      toast.error(`Failed to rename: ${err?.message || String(err)}`);
    } finally {
      setRenameTarget(null);
    }
  };

  const handleMoveConfirm = async (targetFolderId: string | null) => {
    if (!manifestKey || !moveTargets || moveTargets.length === 0) return;
    const targetName =
      targetFolderId === null
        ? "My Drive"
        : items.find((i) => i.id === targetFolderId)?.name || "folder";

    const failedTargets: ItemManifest[] = [];
    for (const item of moveTargets) {
      const updated: ItemManifest = { ...item, parentId: targetFolderId };
      try {
        await persistItemManifest(updated);
        setItems((prev) => prev.map((i) => (i.id === item.id ? updated : i)));
      } catch (err) {
        console.error("Move failed for item:", item.id, err);
        failedTargets.push(item);
      }
    }

    setSelectedIds(new Set());
    if (failedTargets.length === 0) {
      setSnackbar({
        message: `Moved ${moveTargets.length} item(s) to "${targetName}"`,
        isOpen: true,
      });
    } else {
      toast.error(
        `Failed to move ${failedTargets.length} item(s) to "${targetName}"`,
      );
    }
    setMoveTargets(null);
  };

  const handleToggleStarItems = async (targets: ItemManifest[]) => {
    if (!manifestKey || targets.length === 0) return;
    const allStarred = targets.every(
      (i) => i.starred || i.favorite || (i.rating && i.rating > 0),
    );
    const nextStar = !allStarred;

    const originalMap = new Map(targets.map((t) => [t.id, t]));
    const updatedMap = new Map<string, ItemManifest>();
    for (const item of targets) {
      const updated: ItemManifest = {
        ...item,
        starred: nextStar,
        favorite: nextStar,
        rating: nextStar ? item.rating || 5 : undefined,
      };
      updatedMap.set(item.id, updated);
    }

    // 1. Instant 0ms optimistic UI update across grid, list, preview & sidebar
    setItems((prev) => prev.map((i) => updatedMap.get(i.id) || i));
    setPreviewItem((prev) =>
      prev && updatedMap.has(prev.id) ? updatedMap.get(prev.id)! : prev,
    );

    setSnackbar({
      message: nextStar ? "Added to Starred" : "Removed from Starred",
      isOpen: true,
    });

    // 2. Serialized background persistence with targeted rollback on network error
    const results = await Promise.allSettled(
      targets.map((item) => persistItemManifest(updatedMap.get(item.id)!)),
    );
    const failedTargets = targets.filter(
      (_, idx) => results[idx].status === "rejected",
    );
    if (failedTargets.length > 0) {
      const failedIds = new Set(failedTargets.map((f) => f.id));
      setItems((prev) =>
        prev.map((i) =>
          failedIds.has(i.id) ? originalMap.get(i.id) || i : i,
        ),
      );
      setPreviewItem((prev) =>
        prev && failedIds.has(prev.id)
          ? originalMap.get(prev.id) || prev
          : prev,
      );
      setSnackbar({
        message: "Failed to update star rating",
        isOpen: true,
      });
    }
  };

  const handleRateItems = async (targets: ItemManifest[], rating: number) => {
    if (!manifestKey || targets.length === 0) return;
    const isStarred = rating > 0;

    const originalMap = new Map(targets.map((t) => [t.id, t]));
    const updatedMap = new Map<string, ItemManifest>();
    for (const item of targets) {
      const updated: ItemManifest = {
        ...item,
        starred: isStarred,
        favorite: isStarred,
        rating: rating > 0 ? rating : undefined,
      };
      updatedMap.set(item.id, updated);
    }

    // 1. Instant 0ms optimistic UI update across grid, list, preview & sidebar
    setItems((prev) => prev.map((i) => updatedMap.get(i.id) || i));
    setPreviewItem((prev) =>
      prev && updatedMap.has(prev.id) ? updatedMap.get(prev.id)! : prev,
    );

    setSnackbar({
      message:
        rating > 0
          ? `Rated ${rating} star${rating > 1 ? "s" : ""}`
          : "Removed from Starred",
      isOpen: true,
    });

    // 2. Serialized background persistence with targeted rollback on network error
    const results = await Promise.allSettled(
      targets.map((item) => persistItemManifest(updatedMap.get(item.id)!)),
    );
    const failedTargets = targets.filter(
      (_, idx) => results[idx].status === "rejected",
    );
    if (failedTargets.length > 0) {
      const failedIds = new Set(failedTargets.map((f) => f.id));
      setItems((prev) =>
        prev.map((i) =>
          failedIds.has(i.id) ? originalMap.get(i.id) || i : i,
        ),
      );
      setPreviewItem((prev) =>
        prev && failedIds.has(prev.id)
          ? originalMap.get(prev.id) || prev
          : prev,
      );
      setSnackbar({
        message: "Failed to update rating",
        isOpen: true,
      });
    }
  };

  const handleTrashItems = async (targets: ItemManifest[]) => {
    if (!manifestKey || targets.length === 0) return;

    // Gather all target items plus all their recursive descendants
    const idsToTrash = new Set<string>();
    for (const t of targets) {
      idsToTrash.add(t.id);
      if (t.kind === "folder") {
        const desc = getDescendantIds(items, t.id);
        desc.forEach((d) => idsToTrash.add(d));
      }
    }

    const previousItems = items;
    const nowIso = new Date().toISOString();
    // Optimistic UI update: mark as trashed immediately
    setItems((prev) =>
      prev.map((i) =>
        idsToTrash.has(i.id) ? { ...i, trashed: true, trashedAt: nowIso } : i,
      ),
    );
    setSelectedIds(new Set());
    uploadManager.setExistingHashes(
      new Set(
        items
          .filter((i) => !idsToTrash.has(i.id) && !i.trashed)
          .map((i) => i.sha256)
          .filter(Boolean),
      ),
    );

    const count = targets.length;
    const label =
      count === 1
        ? `"${targets[0].name}" moved to trash`
        : `${count} items moved to trash`;
    toast(label, {
      action: {
        label: "Undo",
        onClick: () => handleRestoreItems(targets),
      },
    });

    const itemsToUpdate = previousItems.filter(
      (i) => idsToTrash.has(i.id) && !i.trashed,
    );
    const originalMap = new Map(itemsToUpdate.map((i) => [i.id, i]));

    const failedTargets: ItemManifest[] = [];

    for (const item of itemsToUpdate) {
      const updated: ItemManifest = {
        ...item,
        trashed: true,
        trashedAt: nowIso,
      };
      try {
        await persistItemManifest(updated);
      } catch (err) {
        console.error(`Trash item failed for ${item.id}:`, err);
        failedTargets.push(item);
      }
    }

    if (failedTargets.length > 0) {
      const failedIds = new Set(failedTargets.map((f) => f.id));
      // Revert ONLY the items that failed, keep the succeeded ones trashed!
      setItems((prev) =>
        prev.map((i) =>
          failedIds.has(i.id) ? originalMap.get(i.id) || i : i,
        ),
      );
      toast.error(
        failedTargets.length === 1
          ? `Failed to move "${failedTargets[0].name}" to trash`
          : `Failed to move ${failedTargets.length} items to trash`,
        {
          action: {
            label: "Retry",
            onClick: () => handleTrashItems(failedTargets),
          },
        },
      );
    }
  };

  const handleRestoreItems = async (targets: ItemManifest[]) => {
    if (!manifestKey || targets.length === 0) return;

    const idsToRestore = new Set<string>();
    for (const t of targets) {
      idsToRestore.add(t.id);
      if (t.kind === "folder") {
        const desc = getDescendantIds(items, t.id);
        desc.forEach((d) => idsToRestore.add(d));
      }
    }

    const previousItems = items;
    // Optimistic restore
    setItems((prev) =>
      prev.map((i) =>
        idsToRestore.has(i.id) ? { ...i, trashed: false, trashedAt: null } : i,
      ),
    );
    setSelectedIds(new Set());
    uploadManager.setExistingHashes(
      new Set(
        items
          .map((i) =>
            idsToRestore.has(i.id)
              ? { ...i, trashed: false, trashedAt: null }
              : i,
          )
          .filter((i) => !i.trashed)
          .map((i) => i.sha256)
          .filter(Boolean),
      ),
    );

    const count = targets.length;
    toast(`Restored ${count} item${count === 1 ? "" : "s"}`, {
      action: {
        label: "Show in Drive",
        onClick: () => updateRoute("drive"),
      },
    });

    const itemsToUpdate = previousItems.filter(
      (i) => idsToRestore.has(i.id) && i.trashed,
    );
    const originalMap = new Map(itemsToUpdate.map((i) => [i.id, i]));

    const failedTargets: ItemManifest[] = [];

    for (const item of itemsToUpdate) {
      const updated: ItemManifest = {
        ...item,
        trashed: false,
        trashedAt: null,
      };
      try {
        await persistItemManifest(updated);
      } catch (err) {
        console.error(`Restore item failed for ${item.id}:`, err);
        failedTargets.push(item);
      }
    }

    if (failedTargets.length > 0) {
      const failedIds = new Set(failedTargets.map((f) => f.id));
      setItems((prev) =>
        prev.map((i) =>
          failedIds.has(i.id) ? originalMap.get(i.id) || i : i,
        ),
      );
      toast.error(
        failedTargets.length === 1
          ? `Failed to restore "${failedTargets[0].name}"`
          : `Failed to restore ${failedTargets.length} items`,
        {
          action: {
            label: "Retry",
            onClick: () => handleRestoreItems(failedTargets),
          },
        },
      );
    }
  };

  const handleDeleteForeverConfirm = async (
    targets: ItemManifest[],
    isEmptyTrash = false,
  ) => {
    const stats = computeDeleteTargetStats(targets, items, isEmptyTrash);
    const toDelete = stats.toDelete;

    if (toDelete.length === 0) {
      setConfirmDeleteTargets(null);
      return;
    }

    setIsDeleting(true);
    setDeleteProgress({ current: 0, total: toDelete.length });

    const newFailedMessages: Array<{
      messageId: number;
      error: string;
      itemId?: string;
    }> = [];
    let successfullyDeletedBytes = 0;

    try {
      // Delete with concurrency (up to 3 parallel requests) for fast throughput
      const CONCURRENCY = 3;
      let currentIndex = 0;
      let completedCount = 0;

      const deleteWorker = async () => {
        while (currentIndex < toDelete.length) {
          const idx = currentIndex++;
          const item = toDelete[idx];
          try {
            const res = await api.deleteItem(item.id);
            if (res.failedMessages && res.failedMessages.length > 0) {
              for (const fm of res.failedMessages) {
                newFailedMessages.push({ ...fm, itemId: item.id });
              }
            }
            if (item.kind !== "folder") {
              successfullyDeletedBytes += item.size || 0;
            }
            setItems((prev) => prev.filter((it) => it.id !== item.id));
          } catch (itemErr: any) {
            console.error(`Failed to delete item ${item.name}:`, itemErr);
          } finally {
            completedCount++;
            setDeleteProgress({
              current: completedCount,
              total: toDelete.length,
            });
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(CONCURRENCY, toDelete.length) },
        () => deleteWorker(),
      );
      await Promise.all(workers);

      uploadManager.setExistingHashes(
        new Set(
          items
            .filter(
              (it) => !toDelete.some((d) => d.id === it.id) && !it.trashed,
            )
            .map((i) => i.sha256)
            .filter(Boolean),
        ),
      );

      // Update usedBytes in state
      setUsedBytes((prev) => Math.max(0, prev - successfullyDeletedBytes));
      setSelectedIds(new Set());

      // Close the modal immediately so the user doesn't wait
      setIsDeleting(false);
      setDeleteProgress(null);
      setConfirmDeleteTargets(null);

      // Refresh disaster recovery snapshot in background
      api.createSnapshot().catch((snapErr) => {
        console.warn(
          "Failed to refresh snapshot after permanent delete:",
          snapErr,
        );
      });

      // Handle Telegram deletion failures without pretending success
      if (newFailedMessages.length > 0) {
        setFailedTelegramDeletes((prev) => [...prev, ...newFailedMessages]);
        setSnackbar({
          message: `Removed from vault, but ${newFailedMessages.length} Telegram message(s) failed to delete (e.g. 48-hour limit). Kept in retry list.`,
          isOpen: true,
        });
      } else {
        setSnackbar({
          message: isEmptyTrash
            ? "Trash permanently emptied"
            : `${toDelete.length} item(s) permanently deleted`,
          isOpen: true,
        });
      }
    } catch (err: any) {
      console.error("Delete forever failed:", err);
      toast.error(`Failed to delete items: ${err.message || String(err)}`);
    } finally {
      setIsDeleting(false);
      setDeleteProgress(null);
      setConfirmDeleteTargets(null);
    }
  };

  // 12. Bulk ZIP Export
  const handleBulkDownloadZip = async () => {
    if (!masterKey) return;
    const targets =
      selectedIds.size > 0
        ? items.filter((i) => selectedIds.has(i.id))
        : currentFolder
          ? [currentFolder]
          : [];

    if (targets.length === 0) return;

    if (targets.length === 1 && targets[0].kind !== "folder") {
      handleDownloadItem(targets[0]);
      return;
    }

    try {
      zipAbortRef.current?.abort();
      const ac = new AbortController();
      zipAbortRef.current = ac;

      setZipProgress(`Preparing export...`);
      const { exportItemsAsZip } = await import("./utils/zipExport");
      const filename = `televault-export-${new Date().toISOString().slice(0, 10)}.zip`;
      const result = await exportItemsAsZip({
        targets,
        allItems: items,
        masterKey,
        suggestedFilename: filename,
        signal: ac.signal,
        onProgress: (p) => {
          setZipProgress(`${p.currentName} (${p.current}/${p.total})`);
        },
      });

      if (!result || ac.signal.aborted) return;

      if (result instanceof Blob) {
        const url = URL.createObjectURL(result);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      }

      setSelectedIds(new Set());
    } catch (err: any) {
      if (err?.name === "AbortError" || zipAbortRef.current?.signal.aborted) {
        toast.info("ZIP export cancelled");
        return;
      }
      toast.error(`ZIP Download failed: ${err?.message || "Unknown error"}`);
    } finally {
      zipAbortRef.current = null;
      setZipProgress(null);
    }
  };

  const handleDownloadItem = async (item: ItemManifest) => {
    if (!masterKey) return;
    const toastId = `dl-${item.id}`;
    const ac = new AbortController();
    const cancelAction = {
      label: "Cancel",
      onClick: () => {
        ac.abort();
        toast.dismiss(toastId);
      },
    };
    try {
      if (item.kind === "folder") {
        toast.loading(`Preparing ${item.name}...`, {
          id: toastId,
          action: cancelAction,
        });
        const { exportItemsAsZip } = await import("./utils/zipExport");
        const filename = `${item.name}.zip`;
        const result = await exportItemsAsZip({
          targets: [item],
          allItems: items,
          masterKey,
          suggestedFilename: filename,
          signal: ac.signal,
          onProgress: (p) => {
            toast.loading(
              `Downloading ${item.name}: ${p.currentName} (${p.current}/${p.total})...`,
              { id: toastId, action: cancelAction },
            );
          },
        });
        if (!result || ac.signal.aborted) {
          toast.dismiss(toastId);
          return;
        }
        if (result instanceof Blob) {
          const url = URL.createObjectURL(result);
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 2000);
        }
        toast.success(`Exported ${item.name}`, { id: toastId });
        return;
      }

      toast.loading(`Downloading ${item.name}...`, {
        id: toastId,
        action: cancelAction,
      });
      const res = await downloadItemFile({
        item,
        masterKey,
        signal: ac.signal,
        onProgress: (part, total) => {
          toast.loading(`Downloading ${item.name} (${part}/${total})...`, {
            id: toastId,
            action: cancelAction,
          });
        },
      });
      if (res.cancelled || ac.signal.aborted) {
        toast.dismiss(toastId);
        return;
      }
      toast.success(`Downloaded ${item.name}`, { id: toastId });
    } catch (err: any) {
      if (err?.name === "AbortError" || ac.signal.aborted) {
        toast.dismiss(toastId);
        return;
      }
      toast.error(
        `Download failed: ${item.name}${err?.message ? ` (${err.message})` : ""}`,
        { id: toastId },
      );
    }
  };

  // 13. Drag & Drop Upload
  const handleDropFiles = async (
    droppedFiles:
      | FileList
      | File[]
      | ScannedUploadFile[]
      | Promise<ScannedUploadFile[]>,
    originCoords?: { x: number; y: number },
  ) => {
    dragCounterRef.current = 0;
    setIsWindowDragging(false);
    if (!manifestKey) return;

    const resolved =
      droppedFiles instanceof Promise ? await droppedFiles : droppedFiles;

    let filesWithPaths: ScannedUploadFile[];
    if (
      Array.isArray(resolved) &&
      resolved.length > 0 &&
      "file" in resolved[0] &&
      "relativePath" in resolved[0]
    ) {
      filesWithPaths = resolved as ScannedUploadFile[];
    } else {
      filesWithPaths = Array.from(resolved as FileList | File[]).map((f) => ({
        file: f,
        relativePath: (f as any).webkitRelativePath || f.name,
      }));
    }

    if (filesWithPaths.length === 0) return;

    // Trigger snappy Fly Animation to Header Upload Icon (Part C)
    setFlyPayload({
      id: "fly-" + Date.now(),
      count: filesWithPaths.length,
      firstFileName: filesWithPaths[0].file.name,
      mime: filesWithPaths[0].file.type,
      originX: originCoords?.x,
      originY: originCoords?.y,
    });

    // Check if any file has relative directory path (webkitdirectory or folder drop)
    const hasRelativePaths = filesWithPaths.some((f) =>
      f.relativePath.includes("/"),
    );

    if (hasRelativePaths) {
      await uploadFilesWithStructure({
        filesWithPaths,
        rootParentId: currentFolderId,
        allItems: items,
        manifestKey,
        onFolderCreated: (newFolder) => {
          setItems((prev) => [newFolder, ...prev]);
          setItemRevs((prev) => ({ ...prev, [newFolder.id]: 1 }));
        },
      });
    } else {
      const fileArray = filesWithPaths.map((f) => f.file);
      const existingInFolder = items
        .filter(
          (i) =>
            !i.trashed &&
            i.kind !== "folder" &&
            (i.parentId || null) === (currentFolderId || null),
        )
        .map((f) => ({
          name: f.name,
          size: f.size,
          parentId: f.parentId || null,
        }));
      const hasInterrupted = uploadManager.getQueue().some((q) => !q.file);
      if (hasInterrupted) {
        await uploadManager.matchAndResumeFiles(
          fileArray,
          currentFolderId,
          existingInFolder,
        );
      } else {
        uploadManager.enqueueFiles(
          fileArray,
          currentFolderId,
          existingInFolder,
        );
      }
    }
  };

  // Window-wide drag and drop listener when vault is unlocked
  useEffect(() => {
    if (!manifestKey || appState !== "unlocked") return;

    const handleDragStart = () => {
      isInternalDragRef.current = true;
    };

    const handleDragEnd = () => {
      isInternalDragRef.current = false;
      dragCounterRef.current = 0;
      setIsWindowDragging(false);
    };

    const handleDragEnter = (e: DragEvent) => {
      if (isInternalDragRef.current) return;
      if (e.dataTransfer?.types.includes("Files")) {
        dragCounterRef.current++;
        setIsWindowDragging(true);
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (isInternalDragRef.current) return;
      dragCounterRef.current--;
      if (dragCounterRef.current <= 0) {
        dragCounterRef.current = 0;
        setIsWindowDragging(false);
      }
    };

    const handleDragOver = (e: DragEvent) => {
      if (isInternalDragRef.current) return;
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    };

    const handleDrop = (e: DragEvent) => {
      if (isInternalDragRef.current) {
        isInternalDragRef.current = false;
        dragCounterRef.current = 0;
        setIsWindowDragging(false);
        return;
      }
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        const scan = scanDropDataTransfer(e.dataTransfer);
        if (scan) {
          handleDropFiles(scan, { x: e.clientX, y: e.clientY });
        } else {
          dragCounterRef.current = 0;
          setIsWindowDragging(false);
        }
      }
    };

    window.addEventListener("dragstart", handleDragStart);
    window.addEventListener("dragend", handleDragEnd);
    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("drop", handleDrop);

    return () => {
      window.removeEventListener("dragstart", handleDragStart);
      window.removeEventListener("dragend", handleDragEnd);
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("drop", handleDrop);
    };
  }, [manifestKey, appState, handleDropFiles]);

  // Stable action refs for React.memo grid views (TimelineGrid / DriveMainView)
  // so route switches, upload ticks, and unrelated state never thrash card closures.
  const gridActionsRef = React.useRef({
    setSelectedIds,
    handleToggleSelect,
    setPreviewItem,
    handleDropFiles,
    handleToggleStarItems,
    handleRateItems,
    setRenameTarget,
    handleDownloadItem,
    handleTrashItems,
    setIsUploadCenterOpen,
    setSettingsInitialTab,
    setIsSettingsOpen,
    handleSelectAll,
    updateRoute,
    handleBulkDownloadZip,
    setMoveTargets,
    handleRestoreItems,
    setConfirmDeleteTargets,
    items,
    setIsDetailsOpen,
    isDetailsOpen,
    setIsNewFolderOpen,
    fileInputRef,
    folderInputRef,
    handleMoveConfirm,
  });
  gridActionsRef.current = {
    setSelectedIds,
    handleToggleSelect,
    setPreviewItem,
    handleDropFiles,
    handleToggleStarItems,
    handleRateItems,
    setRenameTarget,
    handleDownloadItem,
    handleTrashItems,
    setIsUploadCenterOpen,
    setSettingsInitialTab,
    setIsSettingsOpen,
    handleSelectAll,
    updateRoute,
    handleBulkDownloadZip,
    setMoveTargets,
    handleRestoreItems,
    setConfirmDeleteTargets,
    items,
    setIsDetailsOpen,
    isDetailsOpen,
    setIsNewFolderOpen,
    fileInputRef,
    folderInputRef,
    handleMoveConfirm,
  };

  const handleOpenUploadCenterStable = React.useCallback(() => {
    gridActionsRef.current.setIsUploadCenterOpen(true);
  }, []);
  const handleToggleSelectStable = React.useCallback(
    (id: string, e?: React.MouseEvent | { isCheckbox?: boolean; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }) => {
      gridActionsRef.current.handleToggleSelect(id, e);
    },
    [],
  );
  const handleOpenPreviewItemStable = React.useCallback((item: ItemManifest) => {
    gridActionsRef.current.setPreviewItem(item);
  }, []);
  const handleDropFilesStable = React.useCallback(
    (
      droppedFiles: FileList | File[] | ScannedUploadFile[] | Promise<ScannedUploadFile[]>,
      originCoords?: { x: number; y: number },
    ) => gridActionsRef.current.handleDropFiles(droppedFiles, originCoords),
    [],
  );
  const handleCancelUploadStable = React.useCallback((id: string) => {
    uploadManager.cancel(id);
  }, []);
  const handleToggleStarSingleStable = React.useCallback((item: ItemManifest) => {
    gridActionsRef.current.handleToggleStarItems([item]);
  }, []);
  const handleRateSingleStable = React.useCallback((item: ItemManifest, rating: number) => {
    gridActionsRef.current.handleRateItems([item], rating);
  }, []);
  const handleRenameItemStable = React.useCallback((item: ItemManifest) => {
    gridActionsRef.current.setRenameTarget(item);
  }, []);
  const handleDownloadItemStable = React.useCallback((item: ItemManifest) => {
    gridActionsRef.current.handleDownloadItem(item);
  }, []);
  const handleTrashItemsStable = React.useCallback((targets: ItemManifest[]) => {
    gridActionsRef.current.handleTrashItems(targets);
  }, []);
  const handleToggleStarItemsStable = React.useCallback((targets: ItemManifest[]) => {
    gridActionsRef.current.handleToggleStarItems(targets);
  }, []);
  const handleRateItemsStable = React.useCallback((targets: ItemManifest[], rating: number) => {
    gridActionsRef.current.handleRateItems(targets, rating);
  }, []);
  const handleRestoreItemsStable = React.useCallback((targets: ItemManifest[]) => {
    gridActionsRef.current.handleRestoreItems(targets);
  }, []);
  const handleOpenCleanupStable = React.useCallback(() => {
    gridActionsRef.current.setSettingsInitialTab("storage");
    gridActionsRef.current.setIsSettingsOpen(true);
  }, []);
  const handleSelectAllStable = React.useCallback(() => {
    gridActionsRef.current.handleSelectAll();
  }, []);
  const handleClearSelectionStable = React.useCallback(() => {
    gridActionsRef.current.setSelectedIds(new Set());
  }, []);
  const handleNavigateFolderStable = React.useCallback((fId: string | null) => {
    gridActionsRef.current.updateRoute("drive", fId);
  }, []);
  const handleBulkDownloadZipStable = React.useCallback(() => {
    gridActionsRef.current.handleBulkDownloadZip();
  }, []);
  const handleMoveItemsStable = React.useCallback((targets: ItemManifest[]) => {
    gridActionsRef.current.setMoveTargets(targets);
  }, []);
  const handleDeleteForeverItemsStable = React.useCallback((targets: ItemManifest[]) => {
    gridActionsRef.current.setConfirmDeleteTargets({ items: targets });
  }, []);
  const handleEmptyTrashStable = React.useCallback(() => {
    const trashed = gridActionsRef.current.items.filter((i) => i.trashed);
    if (trashed.length > 0) {
      gridActionsRef.current.setConfirmDeleteTargets({
        items: trashed,
        isEmptyTrash: true,
      });
    }
  }, []);
  const handleToggleDetailsStable = React.useCallback(() => {
    gridActionsRef.current.setIsDetailsOpen(!gridActionsRef.current.isDetailsOpen);
  }, []);
  const handleOpenNewFolderDialogStable = React.useCallback(() => {
    gridActionsRef.current.setIsNewFolderOpen(true);
  }, []);
  const handleTriggerFileUploadStable = React.useCallback(() => {
    gridActionsRef.current.fileInputRef.current?.click();
  }, []);
  const handleTriggerFolderUploadStable = React.useCallback(() => {
    gridActionsRef.current.folderInputRef.current?.click();
  }, []);
  const handleDropMoveToFolderStable = React.useCallback(
    (targetFolderId: string | null, droppedIds: string[]) => {
      const targets = gridActionsRef.current.items.filter((i) => droppedIds.includes(i.id));
      gridActionsRef.current.setMoveTargets(targets);
      gridActionsRef.current.handleMoveConfirm(targetFolderId);
    },
    [],
  );

  // 15. Render Views based on AppState
  if (appState === "loading") {
    return (
      <div className="relative min-h-screen w-full bg-page flex flex-col items-center justify-center p-4 overflow-hidden select-none">
        {/* Dynamic Atmospheric Background */}
        <div className="pointer-events-none absolute inset-0 z-0 bg-[radial-gradient(ellipse_80%_60%_at_50%_-10%,rgba(11,87,208,0.14),transparent_60%)] dark:bg-[radial-gradient(ellipse_80%_60%_at_50%_-10%,rgba(168,199,250,0.09),transparent_60%)]" />
        <div className="pointer-events-none absolute inset-0 z-0 opacity-45 dark:opacity-20 [background-image:radial-gradient(rgba(11,87,208,0.22)_1px,transparent_1px)] [background-size:24px_24px]" />
        <div className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[540px] h-[320px] bg-accent/15 blur-[100px] rounded-full" />

        <div className="relative z-10 flex flex-col items-center gap-5 text-text-secondary">
          <div className="relative p-3.5 rounded-2xl bg-gradient-to-b from-accent/12 to-accent/4 border border-accent/25 shadow-xs">
            <BrandLogo size={52} />
          </div>
          <div className="flex items-center gap-2.5 text-xs font-medium text-text-primary">
            <svg
              className="animate-spin h-3.5 w-3.5 text-accent"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="3"
              />
              <path
                className="opacity-90"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
              />
            </svg>
            <span className="tracking-wide">Connecting to TeleVault...</span>
          </div>

          {/* Fallback actions if connection takes longer than 4 seconds */}
          {isSlowLoading && (
            <div className="flex items-center gap-2 mt-2 animate-in fade-in duration-300">
              <button
                type="button"
                onClick={() => checkVaultStatus()}
                className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-surface text-text-primary border border-divider/60 hover:bg-hover transition-colors shadow-xs cursor-pointer"
              >
                Retry connection
              </button>
              <button
                type="button"
                onClick={() => setAppState("unlock")}
                className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-accent text-white hover:bg-accent/90 transition-colors shadow-xs cursor-pointer"
              >
                Enter passphrase
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (appState === "login") {
    return (
      <React.Suspense fallback={null}>
        <LoginScreen onLoginSuccess={checkVaultStatus} />
      </React.Suspense>
    );
  }

  if (appState === "setup") {
    return (
      <React.Suspense fallback={null}>
        <SetupWizard
          onSetupComplete={async (newMasterKey, newHeader) => {
            try {
              await idb.saveRememberedKey(newMasterKey, 30, true);
            } catch (err) {
              console.warn("Failed to persist remembered key on setup:", err);
            }
            activateKeys(newMasterKey, newHeader);
          }}
        />
      </React.Suspense>
    );
  }

  if (appState === "unlock") {
    return (
      <React.Suspense fallback={null}>
        <UnlockScreen
          header={header!}
          onUnlockSuccess={(unlockedMasterKey) => {
            activateKeys(unlockedMasterKey, header!);
          }}
          onLogout={handleLogout}
        />
      </React.Suspense>
    );
  }

  return (
    <div className="flex flex-col h-screen w-screen bg-page text-text-primary overflow-hidden font-sans">
      {/* New Version Available Reload Banner */}
      {newVersionAvailable && (
        <div
          data-testid="new-version-banner"
          className="w-full bg-accent text-white px-4 py-2 text-xs font-medium flex items-center justify-between shadow-md z-50 shrink-0"
        >
          <div className="flex items-center gap-2">
            <Icon name="info" size={16} />
            <span>
              A new update is available. Please reload to apply updates.
            </span>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-3 py-1 bg-white text-accent font-semibold rounded-full hover:bg-white/90 text-xs cursor-pointer shadow-sm transition-colors"
          >
            Reload
          </button>
        </div>
      )}

      {/* 1. Header (64px) */}
      <DriveHeader
        searchQuery={searchQuery}
        onSearchChange={(q) => {
          setSearchQuery(q);
          if (q.trim()) {
            window.location.hash = `#/search?q=${encodeURIComponent(q.trim())}`;
          } else {
            window.location.hash =
              currentRoute === "drive"
                ? currentFolderId
                  ? `#/drive/${currentFolderId}`
                  : "#/drive"
                : `#/${currentRoute}`;
          }
        }}
        categoryFilter={categoryFilter}
        onCategoryFilterChange={setCategoryFilter}
        modifiedFilter={modifiedFilter}
        onModifiedFilterChange={setModifiedFilter}
        ratingFilter={ratingFilter}
        onRatingFilterChange={setRatingFilter}
        onOpenSettings={(tab) => {
          if (tab) setSettingsInitialTab(tab);
          setIsSettingsOpen(true);
        }}
        onLock={handleLock}
        onLogout={handleLogout}
        currentTheme={theme}
        onThemeChange={setTheme}
        onToggleSidebar={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
        onOpenUploadCenter={() => setIsUploadCenterOpen((prev) => !prev)}
      />

      {/* 2. Middle Body: Sidebar + Main Panel + Details Panel */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Sidebar (256px on desktop) */}
        <DriveSidebar
          currentRoute={currentRoute}
          onRouteChange={(r) => updateRoute(r)}
          onNewFolder={() => setIsNewFolderOpen(true)}
          onUploadFiles={() => fileInputRef.current?.click()}
          onUploadPhotos={() => mediaInputRef.current?.click()}
          onUploadFolder={() => folderInputRef.current?.click()}
          usedBytes={usedBytes}
          storageBreakdown={storageBreakdown}
          onOpenStorageDetails={() => setIsStorageDetailsOpen(true)}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
        />

        {/* Main Panel (Google Drive style: flush with viewport right/bottom, rounded-tl-2xl) */}
        <main className="flex-1 flex flex-col min-w-0 pb-20 md:pb-0 overflow-hidden bg-white dark:bg-[#131314] rounded-tl-2xl border-t border-l border-divider/30 shadow-xs">
          {/* Active Upload Indicator (flush at top of main canvas, never cutting sidebar) */}
          <UploadProgressBanner
            onOpenUploadCenter={handleOpenUploadCenterStable}
          />

          {/* Interrupted Uploads Banner (flush notice inside main canvas, hidden while actively uploading) */}
          <InterruptedBanner
            onOpenUploadCenter={() => setIsUploadCenterOpen(true)}
            onOpenFolderPicker={() => folderInputRef.current?.click()}
          />
          {currentRoute === "photos" || currentRoute === "videos" ? (
            <TimelineGrid
              items={filteredViewItems}
              allLibraryItems={items}
              thumbKey={thumbKey}
              masterKey={masterKey}
              selectedIds={selectedIds}
              onSetSelection={setSelectedIds}
              onToggleSelect={handleToggleSelectStable}
              onItemClick={handleOpenPreviewItemStable}
              onDropFiles={handleDropFilesStable}
              filterLabel={currentRoute === "photos" ? "Photos" : "Videos"}
              uploadQueue={uploadQueue}
              onCancelUpload={handleCancelUploadStable}
              onToggleStarItem={handleToggleStarSingleStable}
              onRateItem={handleRateSingleStable}
              onRenameItem={handleRenameItemStable}
              onDownloadItem={handleDownloadItemStable}
              onTrashItem={handleTrashItemsStable}
            />
          ) : (
            <DriveMainView
              currentRoute={currentRoute}
              currentFolder={currentFolder}
              breadcrumbs={breadcrumbs}
              folders={viewFolders}
              files={viewFiles}
              allItems={items}
              uploadQueue={uploadQueue}
              onCancelUpload={handleCancelUploadStable}
              onOpenCleanup={handleOpenCleanupStable}
              selectedIds={selectedIds}
              onSetSelection={setSelectedIds}
              onToggleSelect={handleToggleSelectStable}
              onSelectAll={handleSelectAllStable}
              onClearSelection={handleClearSelectionStable}
              onNavigateFolder={handleNavigateFolderStable}
              onOpenFile={handleOpenPreviewItemStable}
              onDownloadItem={handleDownloadItemStable}
              onBulkDownloadZip={handleBulkDownloadZipStable}
              onRenameItem={handleRenameItemStable}
              onMoveItems={handleMoveItemsStable}
              onToggleStarItems={handleToggleStarItemsStable}
              onRateItems={handleRateItemsStable}
              onTrashItems={handleTrashItemsStable}
              onRestoreItems={handleRestoreItemsStable}
              onDeleteForeverItems={handleDeleteForeverItemsStable}
              onEmptyTrash={handleEmptyTrashStable}
              thumbKey={thumbKey}
              masterKey={masterKey}
              isDetailsOpen={isDetailsOpen}
              onToggleDetails={handleToggleDetailsStable}
              onOpenNewFolderDialog={handleOpenNewFolderDialogStable}
              onTriggerFileUpload={handleTriggerFileUploadStable}
              onTriggerFolderUpload={handleTriggerFolderUploadStable}
              onDropFilesToUpload={handleDropFilesStable}
              onDropMoveToFolder={handleDropMoveToFolderStable}
              categoryFilter={categoryFilter}
              onCategoryFilterChange={setCategoryFilter}
              modifiedFilter={modifiedFilter}
              onModifiedFilterChange={setModifiedFilter}
              ratingFilter={ratingFilter}
              onRatingFilterChange={setRatingFilter}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
            />
          )}
        </main>

        {/* Details Panel (360px on right on desktop, modal drawer on mobile) */}
        {isDetailsOpen && (
          <div className="fixed inset-0 z-50 md:relative md:inset-auto md:z-auto bg-black/40 md:bg-transparent backdrop-blur-sm md:backdrop-blur-none flex justify-end">
            <DriveDetailsPanel
              isOpen={isDetailsOpen}
              onClose={() => setIsDetailsOpen(false)}
              selectedItems={items.filter((i) => selectedIds.has(i.id))}
              currentFolder={currentFolder}
              allItems={items}
              thumbKey={thumbKey}
              masterKey={masterKey}
            />
          </div>
        )}
      </div>

      {/* Floating Multi-Select Action Dock (Visible across Photos, Videos, Drive, Recent, Starred) */}
      {!previewItem &&
        (selectedIds.size >= 2 ||
          ((currentRoute === "photos" || currentRoute === "videos") &&
            selectedIds.size >= 1)) && (
          <MultiSelectActionDock
            selectedCount={selectedIds.size}
            selectedTotalBytes={selectedTotalBytes}
            onClearSelection={() => setSelectedIds(new Set())}
            onDownloadZip={handleBulkDownloadZip}
            isStarred={
              items.filter((i) => selectedIds.has(i.id)).length > 0 &&
              items
                .filter((i) => selectedIds.has(i.id))
                .every((i) => i.starred || i.favorite)
            }
            onToggleStar={() =>
              handleToggleStarItems(items.filter((i) => selectedIds.has(i.id)))
            }
            onRate={(rating) =>
              handleRateItems(
                items.filter((i) => selectedIds.has(i.id)),
                rating,
              )
            }
            onMoveTo={
              currentRoute !== "trash"
                ? () =>
                    setMoveTargets(items.filter((i) => selectedIds.has(i.id)))
                : undefined
            }
            onTrash={
              currentRoute !== "trash"
                ? () =>
                    handleTrashItems(items.filter((i) => selectedIds.has(i.id)))
                : undefined
            }
            onRestore={
              currentRoute === "trash"
                ? () =>
                    handleRestoreItems(
                      items.filter((i) => selectedIds.has(i.id)),
                    )
                : undefined
            }
            onDeleteForever={
              currentRoute === "trash"
                ? () =>
                    setConfirmDeleteTargets({
                      items: items.filter((i) => selectedIds.has(i.id)),
                    })
                : undefined
            }
            onOpenDetails={() => setIsDetailsOpen((prev) => !prev)}
            isTrashView={currentRoute === "trash"}
          />
        )}

      {/* 3. Full-Screen Preview Viewer */}
      {previewItem && masterKey && (
        <React.Suspense fallback={null}>
          <DrivePreview
            item={items.find((i) => i.id === previewItem.id) || previewItem}
            allItems={activePreviewList}
            allLibraryItems={items}
            masterKey={masterKey}
            onClose={() => setPreviewItem(null)}
            onSelectItem={(target) => setPreviewItem(target)}
            onNext={() => {
              if (activePreviewList.length <= 1) return;
              const idx = activePreviewList.findIndex(
                (i) => i.id === previewItem.id,
              );
              if (idx !== -1) {
                const nextIdx = (idx + 1) % activePreviewList.length;
                setPreviewItem(activePreviewList[nextIdx]);
              }
            }}
            onPrev={() => {
              if (activePreviewList.length <= 1) return;
              const idx = activePreviewList.findIndex(
                (i) => i.id === previewItem.id,
              );
              if (idx !== -1) {
                const prevIdx =
                  (idx - 1 + activePreviewList.length) %
                  activePreviewList.length;
                setPreviewItem(activePreviewList[prevIdx]);
              }
            }}
            isTrashView={currentRoute === "trash"}
            onRestore={(it) => {
              handleRestoreItems([it]);
              setPreviewItem(null);
            }}
            onDeleteForever={(it) => {
              setConfirmDeleteTargets({ items: [it] });
              setPreviewItem(null);
            }}
            onToggleStar={(it) => handleToggleStarItems([it])}
            onRate={(it, rating) => handleRateItems([it], rating)}
            onRename={(it) => setRenameTarget(it)}
            onItemUpdated={(updated) => {
              setItems((prev) =>
                prev.map((i) => (i.id === updated.id ? updated : i)),
              );
              if (typeof updated.rev === "number") {
                latestRevsRef.current[updated.id] = updated.rev;
                setItemRevs((prev) => ({ ...prev, [updated.id]: updated.rev! }));
              }
            }}
            onTrash={(it) => {
              handleTrashItems([it]);
              setPreviewItem(null);
            }}
            onOpenDetails={() => setIsDetailsOpen(true)}
          />
        </React.Suspense>
      )}

      {/* 4. Storage Details Modal (Part E) */}
      {isStorageDetailsOpen && (
        <React.Suspense fallback={null}>
          <StorageDetailsModal
            isOpen={isStorageDetailsOpen}
            onClose={() => setIsStorageDetailsOpen(false)}
            breakdown={storageBreakdown}
            duplicatesCount={duplicateItemsCount}
            onOpenCleanup={() => {
              setSettingsInitialTab("storage");
              setIsSettingsOpen(true);
            }}
            onEmptyTrash={() => {
              const trashed = items.filter((i) => i.trashed);
              if (trashed.length > 0) {
                setConfirmDeleteTargets({ items: trashed, isEmptyTrash: true });
              }
            }}
          />
        </React.Suspense>
      )}

      {/* Fly Animation on file selection (Part C) */}
      <FlyUploadAnimation
        payload={flyPayload}
        onComplete={() => setFlyPayload(null)}
      />

      {/* 5. Dialogs */}
      <RenameDialog
        isOpen={!!renameTarget}
        onClose={() => setRenameTarget(null)}
        item={renameTarget}
        onRename={handleRenameConfirm}
      />

      <NewFolderDialog
        isOpen={isNewFolderOpen}
        onClose={() => setIsNewFolderOpen(false)}
        onCreateFolder={handleCreateFolder}
      />

      {moveTargets && (
        <MoveDialog
          isOpen={!!moveTargets}
          onClose={() => setMoveTargets(null)}
          itemsToMove={moveTargets}
          allItems={items}
          onMoveConfirm={handleMoveConfirm}
          onCreateFolderInTarget={handleCreateFolder}
        />
      )}

      {confirmDeleteTargets && (
        <ConfirmDeleteDialog
          isOpen={!!confirmDeleteTargets}
          onClose={() => {
            if (!isDeleting) setConfirmDeleteTargets(null);
          }}
          targets={confirmDeleteTargets.items}
          allItems={items}
          isEmptyTrash={confirmDeleteTargets.isEmptyTrash}
          onConfirm={() =>
            handleDeleteForeverConfirm(
              confirmDeleteTargets.items,
              confirmDeleteTargets.isEmptyTrash,
            )
          }
          isDeleting={isDeleting}
          deleteProgress={deleteProgress}
        />
      )}

      {isShortcutsOpen && (
        <React.Suspense fallback={null}>
          <ShortcutsDialog
            isOpen={isShortcutsOpen}
            onClose={() => setIsShortcutsOpen(false)}
          />
        </React.Suspense>
      )}

      {isSettingsOpen && header && masterKey && (
        <React.Suspense fallback={null}>
          <SettingsModal
            header={header}
            masterKey={masterKey}
            allItems={items}
            thumbKey={thumbKey}
            onClose={() => setIsSettingsOpen(false)}
            onLock={handleLock}
            onLogout={handleLogout}
            autoLockMinutes={autoLockMinutes}
            onSetAutoLockMinutes={(mins) => {
              setAutoLockMinutes(mins);
              localStorage.setItem("tv_autolock", mins.toString());
            }}
            onVaultUpdated={(newHeader) => {
              setHeader(newHeader);
            }}
            onItemUpdated={(updated) => {
              setItems((prev) =>
                prev.map((i) => (i.id === updated.id ? updated : i)),
              );
              if (typeof updated.rev === "number") {
                latestRevsRef.current[updated.id] = updated.rev;
                setItemRevs((prev) => ({ ...prev, [updated.id]: updated.rev! }));
              }
            }}
            theme={theme}
            onSetTheme={setTheme}
            initialTab={settingsInitialTab}
          />
        </React.Suspense>
      )}

      {/* 8. Off-Screen File Inputs (Must NOT be display:none for iOS Safari & Mobile WebKit support) */}
      <input
        ref={fileInputRef}
        id="televault-file-input"
        type="file"
        multiple
        style={{
          position: "fixed",
          top: "-1000px",
          left: "-1000px",
          opacity: 0,
          width: "1px",
          height: "1px",
          pointerEvents: "none",
        }}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          if (e.target.files) handleDropFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={mediaInputRef}
        id="televault-media-input"
        type="file"
        accept="image/*,video/*"
        multiple
        style={{
          position: "fixed",
          top: "-1000px",
          left: "-1000px",
          opacity: 0,
          width: "1px",
          height: "1px",
          pointerEvents: "none",
        }}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          if (e.target.files) handleDropFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={folderInputRef}
        id="televault-folder-input"
        type="file"
        // @ts-ignore
        webkitdirectory="true"
        directory="true"
        multiple
        style={{
          position: "fixed",
          top: "-1000px",
          left: "-1000px",
          opacity: 0,
          width: "1px",
          height: "1px",
          pointerEvents: "none",
        }}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          if (e.target.files) handleDropFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {/* 9. ZIP Export Progress Overlay */}
      {zipProgress && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface border border-divider/40 rounded-dialog p-6 max-w-sm w-full text-center space-y-3 shadow-dialog text-text-primary">
            <Icon
              name="refresh"
              size={32}
              className="animate-spin mx-auto text-accent"
            />
            <h3 className="text-base font-medium">Exporting ZIP Archive</h3>
            <p className="text-xs text-text-secondary font-mono">
              {zipProgress}
            </p>
            <button
              type="button"
              onClick={() => zipAbortRef.current?.abort()}
              className="px-4 py-1.5 rounded-full border border-divider/50 hover:bg-hover text-xs font-medium text-text-primary cursor-pointer transition-colors"
            >
              Cancel export
            </button>
          </div>
        </div>
      )}
      {/* 10. Command Palette (Cmd+K / Ctrl+K) */}
      {isCommandOpen && (
        <React.Suspense fallback={null}>
          <CommandPaletteModal
            isOpen={isCommandOpen}
            onClose={() => setIsCommandOpen(false)}
            items={items}
            onNewFolder={() => {
              setIsCommandOpen(false);
              setIsNewFolderOpen(true);
            }}
            onUploadFiles={() => {
              setIsCommandOpen(false);
              fileInputRef.current?.click();
            }}
            onUploadFolder={() => {
              setIsCommandOpen(false);
              folderInputRef.current?.click();
            }}
            onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
            onOpenSettings={() => {
              setIsCommandOpen(false);
              setIsSettingsOpen(true);
            }}
            onLockVault={() => {
              setIsCommandOpen(false);
              handleLock();
            }}
            onNavigateRoute={(route) => updateRoute(route)}
            onSelectItem={(item) => {
              if (item.kind === "folder") {
                updateRoute("drive", item.id);
              } else {
                setPreviewItem(item);
              }
            }}
            isDark={isDark}
          />
        </React.Suspense>
      )}

      {/* Migration Modals (Section 6 & 7) */}
      <React.Suspense fallback={null}>
        {isUploadCenterOpen && (
          <UploadCenterModal
            isOpen={isUploadCenterOpen}
            onClose={() => setIsUploadCenterOpen(false)}
            onUploadFiles={() => fileInputRef.current?.click()}
          />
        )}
      </React.Suspense>

      {/* Window-wide Drag and Drop Scrim */}
      {isWindowDragging && (
        <div className="fixed inset-0 z-[9999] pointer-events-none flex items-center justify-center p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-150">
          <div className="max-w-md w-full p-8 rounded-3xl border-2 border-dashed border-accent bg-surface dark:bg-[#1E1F20] shadow-2xl flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-2xl bg-accent/15 text-accent flex items-center justify-center mb-4 transition-transform duration-200 scale-105 shadow-inner">
              <Icon name="upload" size={32} />
            </div>
            <h3 className="text-xl font-bold text-text-primary tracking-tight">
              Drop files anywhere to upload
            </h3>
            <p className="text-sm text-text-secondary mt-1.5">
              Uploading to:{" "}
              <strong className="text-accent font-semibold">
                {currentFolder
                  ? currentFolder.name
                  : currentRoute === "photos"
                    ? "Photos"
                    : currentRoute === "videos"
                      ? "Videos"
                      : "My Drive"}
              </strong>
            </p>
          </div>
        </div>
      )}

      {/* 11. Sonner Toaster */}
      <Toaster />
    </div>
  );
};
