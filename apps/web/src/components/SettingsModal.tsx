import React, { useState, useEffect } from "react";
import {
  VaultHeader,
  rewrapVault,
  changeVaultPassphrase,
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  encryptThumbnail,
  hexToBytes,
  bytesToHex,
  createIncrementalSha256,
  encryptManifest,
} from "@televault/crypto";
import { api, ApiStatsResponse, ApiDoctorResponse } from "../api";
import { idb } from "../db";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { Dialog } from "./ui/Dialog";
import { toast } from "./ui/Toaster";
import { formatBytes } from "../utils/folderTree";
import { getFileTypeMeta } from "../utils/fileType";
import { processMediaFile } from "../upload/media";
import {
  isRealVideoItem,
  calculatePreviewBatchCost,
  processSingleVideoPreview,
  backgroundPreviewManager,
} from "../utils/previewBatchService";
import {
  verifyLibraryIntegrity,
  IntegrityResult,
  runCryptoSelfTests,
  CryptoSelfTestResult,
} from "../utils/integrity";
import { budgetGuard, CloudflarePlan } from "../utils/budgetGuard";
import { recoveryFileManager } from "../utils/recoveryFile";

interface SettingsModalProps {
  header: VaultHeader;
  masterKey: CryptoKey;
  allItems?: ItemManifest[];
  thumbKey?: CryptoKey | null;
  onClose: () => void;
  onLock: () => void;
  onLogout: () => void;
  autoLockMinutes: number;
  onSetAutoLockMinutes: (mins: number) => void;
  onVaultUpdated: (newHeader: VaultHeader) => void;
  theme?: "light" | "dark" | "system";
  onSetTheme?: (theme: "light" | "dark" | "system") => void;
  initialTab?: SettingsTab;
}

export type SettingsTab =
  | "general"
  | "doctor"
  | "storage"
  | "passphrase";

export const SettingsModal: React.FC<SettingsModalProps> = ({
  header,
  masterKey,
  allItems,
  thumbKey,
  onClose,
  onLock,
  onLogout,
  autoLockMinutes,
  onSetAutoLockMinutes,
  onVaultUpdated,
  theme = "system",
  onSetTheme,
  initialTab = "general",
}) => {
  // Collapsed Advanced section state (auto-expanded if opened with an advanced tab)
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(
    initialTab !== "general",
  );
  // In-app help disclosure state (Part C.2)
  const [isHelpOpen, setIsHelpOpen] = useState(false);

  // Stats state
  const [stats, setStats] = useState<ApiStatsResponse["stats"] | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);

  // Doctor state
  const [doctorReport, setDoctorReport] = useState<
    ApiDoctorResponse["report"] | null
  >(null);
  const [loadingDoctor, setLoadingDoctor] = useState(false);

  // Snapshot backup state
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotSuccess, setSnapshotSuccess] = useState(false);

  // Remembered keys feedback
  const [clearedDeviceFeedback, setClearedDeviceFeedback] = useState(false);

  // Change passphrase state
  const [currentPassphrase, setCurrentPassphrase] = useState("");
  const [newPassphrase, setNewPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [passphraseLoading, setPassphraseLoading] = useState(false);
  const [passphraseError, setPassphraseError] = useState<string | null>(null);
  const [passphraseSuccess, setPassphraseSuccess] = useState(false);
  const [plan, setPlanState] = useState<CloudflarePlan>(budgetGuard.getPlan());

  // Part C: Interrupted uploads automatic cleanup state
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanScanned, setOrphanScanned] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [orphanSizeBytes, setOrphanSizeBytes] = useState(0);
  const [over48HoursCount, setOver48HoursCount] = useState(0);
  const [over48HoursBytes, setOver48HoursBytes] = useState(0);
  const removableCount = Math.max(0, orphanCount - over48HoursCount);
  const removableBytes = Math.max(0, orphanSizeBytes - over48HoursBytes);
  const [cleanConfirmOpen, setCleanConfirmOpen] = useState(false);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [cleanResult, setCleanResult] = useState<{
    deletedCount: number;
    deletedBytes: number;
    failedCount: number;
    failedList: Array<{
      messageId: number;
      error: string;
      over48Hours: boolean;
    }>;
    over48HoursList?: Array<{
      messageId: number;
      error: string;
      over48Hours: boolean;
    }>;
    notice: string | null;
  } | null>(null);

  // Load stats
  const loadStats = async () => {
    setLoadingStats(true);
    try {
      const res = await api.getStats();
      setStats(res.stats);
    } catch (err) {
      console.error("Failed to load stats:", err);
    } finally {
      setLoadingStats(false);
    }
  };

  // Load doctor
  const loadDoctor = async () => {
    setLoadingDoctor(true);
    try {
      const res = await api.getDoctor();
      setDoctorReport(res.report);
    } catch (err) {
      console.error("Failed to run doctor:", err);
    } finally {
      setLoadingDoctor(false);
    }
  };

  useEffect(() => {
    loadStats();
    handleScanOrphans();
    if (isAdvancedOpen) {
      loadDoctor();
    }
  }, [isAdvancedOpen]);

  const handleCreateSnapshot = async () => {
    setSnapshotLoading(true);
    setSnapshotSuccess(false);
    try {
      await api.createSnapshot();
      setSnapshotSuccess(true);
      loadStats();
      setTimeout(() => setSnapshotSuccess(false), 4000);
    } catch {
      alert("Snapshot creation failed. Please verify Telegram bot admin permissions.");
    } finally {
      setSnapshotLoading(false);
    }
  };

  // Rebuild missing thumbnails state & handler
  const [rebuildingThumbs, setRebuildingThumbs] = useState(false);
  const [rebuildProgress, setRebuildProgress] = useState<string | null>(null);
  const [rebuildResult, setRebuildResult] = useState<string | null>(null);

  const handleRebuildThumbnails = async () => {
    setRebuildingThumbs(true);
    setRebuildProgress("Scanning for missing thumbnails...");
    setRebuildResult(null);

    try {
      const effectiveThumbKey =
        thumbKey || (await deriveSubkey(masterKey, "thumb"));
      const items = allItems || [];
      const previewable = items.filter(
        (i) =>
          getFileTypeMeta(i.mime, i.kind, i.name).previewable &&
          i.chunks &&
          i.chunks.length > 0,
      );

      if (previewable.length === 0) {
        setRebuildResult("No previewable media files found.");
        setRebuildingThumbs(false);
        return;
      }

      const existingMap: Record<string, string> = {};
      for (let i = 0; i < previewable.length; i += 50) {
        const slice = previewable.slice(i, i + 50);
        const thumbs = await api.getThumbs(slice.map((s) => s.id));
        Object.assign(existingMap, thumbs);
      }

      const missing = previewable.filter((p) => !existingMap[p.id]);

      if (missing.length === 0) {
        setRebuildResult("All thumbnails are already present!");
        setRebuildingThumbs(false);
        return;
      }

      let rebuiltCount = 0;
      for (let idx = 0; idx < missing.length; idx++) {
        const item = missing[idx];
        setRebuildProgress(
          `Rebuilding thumbnail ${idx + 1} of ${missing.length}: ${item.name}...`,
        );

        try {
          const chunk0 = item.chunks[0];
          const cipherBytes = await api.downloadChunk(chunk0.fileId);
          const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
          const plainBytes = await decryptChunk(
            fileKey,
            hexToBytes(item.id),
            0,
            item.chunks.length,
            cipherBytes,
          );

          const fileObj = new File([plainBytes as BlobPart], item.name, {
            type: item.mime,
          });
          const mediaMeta = await processMediaFile(fileObj);

          if (mediaMeta.thumbnailBytes && mediaMeta.thumbnailBytes.length > 0) {
            const cipherThumb = await encryptThumbnail(
              effectiveThumbKey,
              hexToBytes(item.id),
              mediaMeta.thumbnailBytes,
            );
            await api.uploadThumb(item.id, bytesToHex(cipherThumb));
            rebuiltCount++;
          }
        } catch (err) {
          console.error(`Failed to rebuild thumbnail for ${item.name}:`, err);
        }
      }

      setRebuildResult(
        `Successfully rebuilt ${rebuiltCount} of ${missing.length} missing thumbnail(s).`,
      );
    } catch (err: any) {
      setRebuildResult(`Thumbnail rebuild error: ${err.message || String(err)}`);
    } finally {
      setRebuildingThumbs(false);
      setRebuildProgress(null);
    }
  };

  // Integrity verification state & handlers
  const [integrityMode, setIntegrityMode] = useState<"sample" | "all">("sample");
  const [verifyingIntegrity, setVerifyingIntegrity] = useState(false);
  const [integrityProgress, setIntegrityProgress] = useState<{
    checked: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [integrityResult, setIntegrityResult] = useState<IntegrityResult | null>(null);
  const [integrityCancelController, setIntegrityCancelController] =
    useState<AbortController | null>(null);

  const handleVerifyIntegrity = async () => {
    setVerifyingIntegrity(true);
    setIntegrityResult(null);
    const controller = new AbortController();
    setIntegrityCancelController(controller);

    try {
      const items = allItems || [];
      // Query thumbs for all items in batches of 50
      const thumbsMap: Record<string, string> = {};
      for (let i = 0; i < items.length; i += 50) {
        if (controller.signal.aborted) break;
        const slice = items.slice(i, i + 50);
        const thumbs = await api.getThumbs(slice.map((s) => s.id));
        Object.assign(thumbsMap, thumbs);
      }

      const effectiveThumbKey =
        thumbKey || (await deriveSubkey(masterKey, "thumb"));
      const result = await verifyLibraryIntegrity(items, {
        mode: integrityMode,
        masterKey,
        thumbKey: effectiveThumbKey,
        thumbsMap,
        signal: controller.signal,
        onProgress: (checked, total, currentName) => {
          setIntegrityProgress({ checked, total, currentName });
        },
      });
      setIntegrityResult(result);
    } catch (err: any) {
      console.error("Integrity verification error:", err);
    } finally {
      setVerifyingIntegrity(false);
      setIntegrityProgress(null);
      setIntegrityCancelController(null);
    }
  };

  const handleCancelIntegrity = () => {
    if (integrityCancelController) {
      integrityCancelController.abort();
    }
  };

  // Cryptographic self-tests state & handler
  const [runningSelfTest, setRunningSelfTest] = useState(false);
  const [selfTestResult, setSelfTestResult] = useState<CryptoSelfTestResult | null>(null);

  const handleRunSelfTest = async () => {
    setRunningSelfTest(true);
    setSelfTestResult(null);
    try {
      const result = await runCryptoSelfTests();
      setSelfTestResult(result);
    } catch (err: any) {
      console.error("Self-test error:", err);
    } finally {
      setRunningSelfTest(false);
    }
  };

  // Download .tvbackup handler
  const [downloadingTvBackup, setDownloadingTvBackup] = useState(false);
  const handleDownloadTvBackup = async () => {
    setDownloadingTvBackup(true);
    try {
      await recoveryFileManager.downloadRecoveryFile(
        header,
        masterKey,
        allItems || [],
      );
    } catch (err: any) {
      alert("Failed to create .tvbackup file: " + (err.message || String(err)));
    } finally {
      setDownloadingTvBackup(false);
    }
  };

  // Orphan cleanup handlers (Part C & Fix 5, Fix 6)
  const [over48HoursMessageIds, setOver48HoursMessageIds] = useState<number[]>([]);
  const [cleanupProgress, setCleanupProgress] = useState<{
    deleted: number;
    total: number;
  } | null>(null);
  const [confirmPruneStaleOpen, setConfirmPruneStaleOpen] = useState(false);
  const [pruningStale, setPruningStale] = useState(false);

  const handleScanOrphans = async () => {
    setOrphanLoading(true);
    setCleanResult(null);
    try {
      const res = await api.getOrphanUploads([], false);
      if (res.ok) {
        setOrphanCount(res.orphanCount);
        setOrphanSizeBytes(res.orphanSizeBytes);
        setOver48HoursCount(res.over48HoursCount);
        setOver48HoursBytes(res.over48HoursBytes || 0);
        setOver48HoursMessageIds(res.over48HoursMessageIds || []);
        setOrphanScanned(true);
      }
    } catch (err) {
      console.error("Failed to scan orphans:", err);
    } finally {
      setOrphanLoading(false);
    }
  };

  const handleExecuteCleanup = async () => {
    setCleaningOrphans(true);
    setCleanResult(null);
    const initialTotal = removableCount;
    let totalDeleted = 0;
    let totalBytes = 0;
    const allFailed: any[] = [];
    const allOver48: any[] = [];
    let remaining = 1;

    try {
      while (remaining > 0) {
        const res = await api.cleanupOrphanUploads([], false, 15);
        totalDeleted += res.deletedCount || 0;
        totalBytes += res.deletedBytes || 0;
        if (res.failedList) allFailed.push(...res.failedList);
        if (res.over48HoursList) allOver48.push(...res.over48HoursList);
        remaining = res.remainingCount ?? 0;
        setCleanupProgress({
          deleted: totalDeleted,
          total: initialTotal || totalDeleted + remaining,
        });
        if ((res.deletedCount || 0) === 0) {
          break;
        }
      }

      setCleanResult({
        deletedCount: totalDeleted,
        deletedBytes: totalBytes,
        failedCount: allFailed.length,
        failedList: allFailed,
        over48HoursList: allOver48,
        notice:
          allFailed.length > 0
            ? "Telegram Bot API prevents deleting messages older than 48 hours."
            : null,
      });
      setCleanConfirmOpen(false);
      await handleScanOrphans();
      loadStats();
    } catch (err: any) {
      alert(`Cleanup failed: ${err.message || String(err)}`);
    } finally {
      setCleaningOrphans(false);
      setCleanupProgress(null);
    }
  };

  const handlePruneStaleRecords = async () => {
    setPruningStale(true);
    try {
      const res = await api.pruneStalePendingChunks(over48HoursMessageIds);
      if (res.ok) {
        setConfirmPruneStaleOpen(false);
        await handleScanOrphans();
        loadStats();
      } else {
        alert("Failed to prune stale database records");
      }
    } catch (err: any) {
      alert(`Failed to prune records: ${err.message || String(err)}`);
    } finally {
      setPruningStale(false);
    }
  };

  // Clear remembered key handler
  const handleClearRememberedKey = async () => {
    try {
      await idb.clearRememberedKey();
      setClearedDeviceFeedback(true);
      setTimeout(() => setClearedDeviceFeedback(false), 4000);
    } catch (err) {
      console.error("Failed to clear remembered key:", err);
    }
  };

  // Change passphrase handler
  const handleChangePassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassphraseError(null);
    setPassphraseSuccess(false);

    if (newPassphrase !== confirmPassphrase) {
      setPassphraseError("New passphrases do not match.");
      return;
    }
    if (newPassphrase.length < 14) {
      setPassphraseError("New passphrase must be at least 14 characters.");
      return;
    }

    setPassphraseLoading(true);
    try {
      const { header: updatedHeader } = await changeVaultPassphrase(
        currentPassphrase,
        newPassphrase,
        header,
      );

      const res = await api.rewrapVault(updatedHeader, header.rev);
      if (!res.ok) {
        throw new Error(res.error || "Failed to update vault header on server");
      }

      onVaultUpdated({
        ...updatedHeader,
        rev: res.rev || updatedHeader.rev + 1,
      });
      setPassphraseSuccess(true);
      setCurrentPassphrase("");
      setNewPassphrase("");
      setConfirmPassphrase("");
      setTimeout(() => setPassphraseSuccess(false), 5000);
    } catch (err: any) {
      setPassphraseError(err.message || "Failed to change passphrase.");
    } finally {
      setPassphraseLoading(false);
    }
  };



  // Part C: Storage calculation showing only what is used (Photos, Videos, Other, Trash)
  const storageBreakdown = React.useMemo(() => {
    let photosBytes = 0;
    let videosBytes = 0;
    let otherBytes = 0;
    let trashBytes = 0;

    for (const item of allItems || []) {
      const size = item.size || 0;
      if (item.trashed) {
        trashBytes += size;
      } else if (item.kind === "folder") {
        continue;
      } else {
        const meta = getFileTypeMeta(item.mime, item.kind, item.name);
        if (meta.category === "image") {
          photosBytes += size;
        } else if (meta.category === "video") {
          videosBytes += size;
        } else {
          otherBytes += size;
        }
      }
    }

    const totalUsed = photosBytes + videosBytes + otherBytes + trashBytes;
    const photoPct = totalUsed > 0 ? (photosBytes / totalUsed) * 100 : 0;
    const videoPct = totalUsed > 0 ? (videosBytes / totalUsed) * 100 : 0;
    const otherPct = totalUsed > 0 ? (otherBytes / totalUsed) * 100 : 0;
    const trashPct = totalUsed > 0 ? (trashBytes / totalUsed) * 100 : 0;

    return {
      photosBytes,
      videosBytes,
      otherBytes,
      trashBytes,
      totalUsed,
      photoPct,
      videoPct,
      otherPct,
      trashPct,
    };
  }, [allItems]);

  // Requirement 3: Re-check unverified files state and handler
  const unverifiedItems = React.useMemo(() => {
    return (allItems || []).filter(
      (item) => item.kind === "file" && (!item.verifiedAt || item.verifyMethod !== "readback"),
    );
  }, [allItems]);

  const [rechecking, setRechecking] = useState(false);
  const [recheckProgress, setRecheckProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [recheckResult, setRecheckResult] = useState<{
    verified: number;
    failed: number;
    errors: Array<{ name: string; error: string }>;
  } | null>(null);

  const handleRecheckUnverified = async () => {
    if (!masterKey || unverifiedItems.length === 0) return;
    setRechecking(true);
    setRecheckResult(null);

    let verifiedCount = 0;
    let failedCount = 0;
    const errors: Array<{ name: string; error: string }> = [];

    try {
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      for (let idx = 0; idx < unverifiedItems.length; idx++) {
        const item = unverifiedItems[idx];
        setRecheckProgress({
          current: idx + 1,
          total: unverifiedItems.length,
          currentName: item.name,
        });

        try {
          if (!item.chunks || item.chunks.length === 0) {
            throw new Error("No chunks found in file record");
          }

          const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
          const hasher = createIncrementalSha256();

          for (let cIdx = 0; cIdx < item.chunks.length; cIdx++) {
            const c = item.chunks[cIdx];
            const downloadedBytes = await api.downloadChunk(c.fileId);
            const decryptedChunk = await decryptChunk(
              fileKey,
              hexToBytes(item.id),
              cIdx,
              item.chunks.length,
              downloadedBytes,
            );
            hasher.update(decryptedChunk);
          }

          const readbackSha256 = hasher.digestHex();
          if (readbackSha256 !== item.sha256) {
            throw new Error(
              `SHA-256 mismatch: readback (${readbackSha256.slice(0, 8)}...) did not match source (${item.sha256.slice(0, 8)}...)`,
            );
          }

          // Mark verified with readback method (never changes or deletes file data)
          const updatedManifest: ItemManifest = {
            ...item,
            verifiedAt: new Date().toISOString(),
            verifyMethod: "readback",
          };

          const currentRev = 1;
          const encManifest = await encryptManifest(
            manifestKey,
            hexToBytes(item.id),
            currentRev + 1,
            updatedManifest,
          );

          await api.updateItem(
            item.id,
            bytesToHex(encManifest),
            currentRev,
          );

          verifiedCount++;
        } catch (err: any) {
          failedCount++;
          errors.push({
            name: item.name,
            error: err.message || "Failed to download or verify chunk",
          });
        }
      }

      setRecheckResult({
        verified: verifiedCount,
        failed: failedCount,
        errors,
      });
      onVaultUpdated(header);
    } catch (err: any) {
      toast.error(`Re-check failed: ${err.message || String(err)}`);
    } finally {
      setRechecking(false);
      setRecheckProgress(null);
    }
  };

  // Requirement 3: Batch video previews for existing videos
  const { eligibleVideos, cost: previewBatchCost } = React.useMemo(() => {
    return calculatePreviewBatchCost(allItems || []);
  }, [allItems]);

  const [bgPreviewsStatus, setBgPreviewsStatus] = useState(() =>
    backgroundPreviewManager.getStatus(),
  );

  useEffect(() => {
    return backgroundPreviewManager.subscribe(() => {
      setBgPreviewsStatus(backgroundPreviewManager.getStatus());
    });
  }, []);

  const handleToggleBackgroundPreviews = (enabled: boolean) => {
    backgroundPreviewManager.setEnabled(enabled, allItems || [], masterKey);
  };

  const [showPreviewCostModal, setShowPreviewCostModal] = useState(false);
  const [isBatchPreviewing, setIsBatchPreviewing] = useState(false);
  const [isBatchPreviewPaused, setIsBatchPreviewPaused] = useState(false);
  const [batchPreviewProgress, setBatchPreviewProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
    stage: string;
    percent: number;
  } | null>(null);
  const [batchPreviewResult, setBatchPreviewResult] = useState<{
    processed: number;
    failed: number;
    errors: Array<{ name: string; error: string }>;
  } | null>(null);
  const batchPreviewAbortRef = React.useRef<AbortController | null>(null);
  const batchPreviewPauseRef = React.useRef(false);

  const handleStartBatchPreviews = async () => {
    setShowPreviewCostModal(false);
    if (!masterKey || eligibleVideos.length === 0) return;
    setIsBatchPreviewing(true);
    setIsBatchPreviewPaused(false);
    batchPreviewPauseRef.current = false;
    setBatchPreviewResult(null);

    const abortController = new AbortController();
    batchPreviewAbortRef.current = abortController;

    let processed = 0;
    let failed = 0;
    const errors: Array<{ name: string; error: string }> = [];

    try {
      for (let idx = 0; idx < eligibleVideos.length; idx++) {
        if (abortController.signal.aborted) break;

        // Handle pause
        while (batchPreviewPauseRef.current) {
          if (abortController.signal.aborted) break;
          await new Promise((r) => setTimeout(r, 300));
        }
        if (abortController.signal.aborted) break;

        const item = eligibleVideos[idx];
        setBatchPreviewProgress({
          current: idx + 1,
          total: eligibleVideos.length,
          currentName: item.name,
          stage: "Starting...",
          percent: Math.round((idx / eligibleVideos.length) * 100),
        });

        try {
          const updated = await processSingleVideoPreview(
            item,
            masterKey,
            (stage, pct) => {
              setBatchPreviewProgress({
                current: idx + 1,
                total: eligibleVideos.length,
                currentName: item.name,
                stage,
                percent: Math.round(
                  ((idx + (pct || 0) / 100) / eligibleVideos.length) * 100,
                ),
              });
            },
            abortController.signal,
          );
          Object.assign(item, updated);
          processed++;
        } catch (err: any) {
          if (abortController.signal.aborted) break;
          failed++;
          errors.push({ name: item.name, error: err?.message || String(err) });
        }
      }

      setBatchPreviewResult({ processed, failed, errors });
      onVaultUpdated(header);
    } catch (err: any) {
      console.error("Batch preview error:", err);
    } finally {
      setIsBatchPreviewing(false);
      setIsBatchPreviewPaused(false);
      setBatchPreviewProgress(null);
      batchPreviewAbortRef.current = null;
    }
  };

  const handlePauseBatchPreviews = () => {
    batchPreviewPauseRef.current = !batchPreviewPauseRef.current;
    setIsBatchPreviewPaused(batchPreviewPauseRef.current);
  };

  const handleCancelBatchPreviews = () => {
    if (batchPreviewAbortRef.current) {
      batchPreviewAbortRef.current.abort();
    }
    batchPreviewPauseRef.current = false;
    setIsBatchPreviewing(false);
    setIsBatchPreviewPaused(false);
    setBatchPreviewProgress(null);
  };

  // Duplicate items detection and safe trash flow (Requirement 7)
  const duplicateGroups = React.useMemo(() => {
    const groups = new Map<string, ItemManifest[]>();
    for (const item of allItems || []) {
      if (item.kind === "folder" || item.trashed || !item.sha256) continue;
      const list = groups.get(item.sha256) || [];
      list.push(item);
      groups.set(item.sha256, list);
    }
    return Array.from(groups.entries())
      .filter(([_, list]) => list.length > 1)
      .map(([sha256, list]) => {
        const sorted = [...list].sort(
          (a, b) =>
            new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime(),
        );
        return {
          sha256,
          original: sorted[0],
          duplicates: sorted.slice(1),
        };
      });
  }, [allItems]);

  const totalDuplicatesCount = React.useMemo(() => {
    return duplicateGroups.reduce((acc, g) => acc + g.duplicates.length, 0);
  }, [duplicateGroups]);

  const [trashingDuplicates, setTrashingDuplicates] = useState(false);
  const handleTrashDuplicates = async () => {
    if (duplicateGroups.length === 0) return;
    setTrashingDuplicates(true);
    try {
      const manifestKey = await deriveSubkey(masterKey, "manifest");
      let movedCount = 0;
      for (const group of duplicateGroups) {
        for (const dup of group.duplicates) {
          const updatedManifest: ItemManifest = {
            ...dup,
            trashed: true,
          };
          const encManifest = await encryptManifest(
            manifestKey,
            hexToBytes(dup.id),
            (dup as any).rev ? (dup as any).rev + 1 : 2,
            updatedManifest,
          );
          await api.updateItem(
            dup.id,
            bytesToHex(encManifest),
            (dup as any).rev || 1,
          );
          movedCount++;
        }
      }
      toast.success(`Safely moved ${movedCount} duplicate copies to Trash`);
      onVaultUpdated(header);
    } catch (err: any) {
      toast.error(`Failed to move duplicates: ${err.message || String(err)}`);
    } finally {
      setTrashingDuplicates(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-150 select-none"
    >
      <div className="w-full max-w-2xl bg-surface border border-divider/40 rounded-3xl shadow-[0_24px_48px_rgba(0,0,0,0.18)] flex flex-col h-[640px] max-h-[92vh] overflow-hidden animate-in zoom-in-95 duration-150 text-text-primary">
        {/* Modal Header */}
        <div className="flex items-center justify-between h-16 px-6 sm:px-8 border-b border-divider/30 shrink-0">
          <div className="flex items-center gap-2.5">
            <Icon name="tune" size={20} className="text-accent" />
            <h2
              id="settings-dialog-title"
              className="text-[20px] font-medium tracking-tight text-text-primary"
            >
              Settings
            </h2>
            <span
              data-testid="app-version-badge"
              className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-surface-secondary border border-divider/40 text-text-secondary font-medium select-all"
            >
              {typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "v1.0.0"}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              size="sm"
              onClick={onClose}
              className="px-5 font-medium rounded-full cursor-pointer h-9 text-xs"
            >
              Done
            </Button>
            <IconButton size="sm" aria-label="Close settings" onClick={onClose}>
              <Icon name="close" size={18} />
            </IconButton>
          </div>
        </div>

        {/* Roomy Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-8 space-y-6 text-sm">
          {/* Version Info Card */}
          <div className="p-4 rounded-2xl border border-divider/40 bg-surface shadow-xs flex items-center justify-between">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-text-primary flex items-center gap-1.5">
                <Icon name="info" size={16} className="text-accent" />
                <span>TeleVault App Version</span>
              </div>
              <p className="text-xs text-text-secondary">
                Active build version
              </p>
            </div>
            <span className="font-mono text-xs px-3 py-1 rounded-full bg-surface-secondary border border-divider/40 text-text-primary font-semibold select-all">
              {typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "v1.0.0"}
            </span>
          </div>

          {/* ========================================================= */}
          {/* 1. THEME / APPEARANCE                                     */}
          {/* ========================================================= */}
          {onSetTheme && (
            <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-3.5">
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  Appearance
                </h3>
                <p className="text-xs text-text-secondary mt-0.5">
                  Choose your preferred appearance or match your device.
                </p>
              </div>
              <div className="inline-flex p-1 bg-[#F0F4F9] dark:bg-[#282A2C] rounded-full border border-divider/30 gap-1">
                {[
                  { id: "light" as const, label: "Light", icon: "light_mode" as const },
                  { id: "dark" as const, label: "Dark", icon: "dark_mode" as const },
                  { id: "system" as const, label: "Device default", icon: "settings" as const },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSetTheme(t.id)}
                    className={`flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                      theme === t.id
                        ? "bg-surface text-text-primary font-semibold shadow-xs"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    <Icon name={t.icon} size={15} />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ========================================================= */}
          {/* 2. STORAGE SUMMARY                                        */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  Storage
                </h3>
                <p className="text-xs text-text-secondary mt-0.5">
                  Unlimited encrypted cloud storage powered by Telegram.
                </p>
              </div>
              <span className="text-sm font-semibold text-text-primary">
                {formatBytes(storageBreakdown.totalUsed)} used
              </span>
            </div>

            {/* Visual Split Storage Bar (Photos, Videos, Other, Trash) */}
            <div className="w-full h-3 bg-surface-secondary rounded-full overflow-hidden border border-divider/20 flex">
              {storageBreakdown.totalUsed === 0 ? (
                <div className="h-full w-full bg-divider/40" />
              ) : (
                <>
                  {storageBreakdown.photoPct > 0 && (
                    <div
                      style={{ width: `${storageBreakdown.photoPct}%` }}
                      className="h-full bg-blue-500 transition-all duration-300"
                      title={`Photos: ${formatBytes(storageBreakdown.photosBytes)}`}
                    />
                  )}
                  {storageBreakdown.videoPct > 0 && (
                    <div
                      style={{ width: `${storageBreakdown.videoPct}%` }}
                      className="h-full bg-purple-500 transition-all duration-300"
                      title={`Videos: ${formatBytes(storageBreakdown.videosBytes)}`}
                    />
                  )}
                  {storageBreakdown.otherPct > 0 && (
                    <div
                      style={{ width: `${storageBreakdown.otherPct}%` }}
                      className="h-full bg-amber-500 transition-all duration-300"
                      title={`Other: ${formatBytes(storageBreakdown.otherBytes)}`}
                    />
                  )}
                  {storageBreakdown.trashPct > 0 && (
                    <div
                      style={{ width: `${storageBreakdown.trashPct}%` }}
                      className="h-full bg-red-500 transition-all duration-300"
                      title={`Trash: ${formatBytes(storageBreakdown.trashBytes)}`}
                    />
                  )}
                </>
              )}
            </div>

            {/* Category Breakdown Badges */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs">
              <div className="flex items-center gap-2 p-2 rounded-xl bg-surface-secondary/40 border border-divider/20">
                <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] text-text-secondary">Photos</div>
                  <div className="font-semibold text-text-primary truncate">{formatBytes(storageBreakdown.photosBytes)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-xl bg-surface-secondary/40 border border-divider/20">
                <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] text-text-secondary">Videos</div>
                  <div className="font-semibold text-text-primary truncate">{formatBytes(storageBreakdown.videosBytes)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-xl bg-surface-secondary/40 border border-divider/20">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] text-text-secondary">Other</div>
                  <div className="font-semibold text-text-primary truncate">{formatBytes(storageBreakdown.otherBytes)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 p-2 rounded-xl bg-surface-secondary/40 border border-divider/20">
                <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] text-text-secondary">Trash</div>
                  <div className="font-semibold text-text-primary truncate">{formatBytes(storageBreakdown.trashBytes)}</div>
                </div>
              </div>
            </div>
          </div>

          {/* ========================================================= */}
          {/* 2b. FILE VERIFICATION & INTEGRITY (RE-CHECK UNVERIFIED)   */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-text-primary">
                    File verification
                  </h3>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-medium border border-emerald-500/20">
                    <Icon name="verified" size={11} /> Read-back SHA-256
                  </span>
                </div>
                <p className="text-xs text-text-secondary leading-relaxed">
                  Every file is verified byte-identical by downloading from Telegram and checking SHA-256.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={rechecking || unverifiedItems.length === 0}
                onClick={handleRecheckUnverified}
                className="text-xs shrink-0 cursor-pointer h-9 px-3.5 font-medium"
              >
                {rechecking
                  ? "Re-checking..."
                  : unverifiedItems.length > 0
                  ? `Re-check unverified files (${unverifiedItems.length})`
                  : "All files verified"}
              </Button>
            </div>

            {/* Status Info */}
            <div className="text-xs">
              {unverifiedItems.length === 0 && !recheckResult ? (
                <div className="text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  <span>All files in vault are verified with read-back verification.</span>
                </div>
              ) : (
                <div className="text-text-secondary text-xs">
                  {unverifiedItems.length > 0
                    ? `${unverifiedItems.length} file${unverifiedItems.length === 1 ? "" : "s"} found without confirmed read-back verification.`
                    : "No unverified files found."}
                </div>
              )}
            </div>

            {/* Live Progress Bar during Re-check */}
            {rechecking && recheckProgress && (
              <div className="space-y-1.5 p-3 rounded-xl bg-surface-secondary border border-divider/30 text-xs">
                <div className="flex justify-between text-[11px] font-medium text-text-primary">
                  <span className="truncate max-w-[280px]">
                    Re-checking {recheckProgress.current} of {recheckProgress.total}: {recheckProgress.currentName}
                  </span>
                  <span>
                    {Math.round((recheckProgress.current / Math.max(1, recheckProgress.total)) * 100)}%
                  </span>
                </div>
                <div className="w-full bg-divider/30 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-accent h-1.5 transition-all duration-200"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (recheckProgress.current / Math.max(1, recheckProgress.total)) * 100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Final Summary Card */}
            {recheckResult && (
              <div className="p-3.5 rounded-xl bg-surface-secondary border border-divider/30 text-xs space-y-2 animate-in fade-in">
                <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  <span>
                    Re-check complete: {recheckResult.verified} verified, {recheckResult.failed} failed.
                  </span>
                </div>
                {recheckResult.errors.length > 0 && (
                  <div className="text-red-600 dark:text-red-400 text-[11px] space-y-1 pt-1">
                    <div className="font-medium">Failed files:</div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {recheckResult.errors.map((e, i) => (
                        <li key={i}>
                          <span className="font-semibold">{e.name}</span>: {e.error}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* Duplicate Files Section (Requirement 7) */}
            <div className="pt-4 border-t border-divider/20 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-semibold text-text-primary">
                      Duplicate files
                    </h3>
                    {totalDuplicatesCount > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 text-[10px] font-medium border border-amber-500/20">
                        {totalDuplicatesCount} duplicate{totalDuplicatesCount === 1 ? "" : "s"} found
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-medium border border-emerald-500/20">
                        <Icon name="check_circle" size={11} /> All unique
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    Identifies files with matching SHA-256 checksums and allows safely moving extra copies to Trash.
                  </p>
                </div>
                {totalDuplicatesCount > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={trashingDuplicates}
                    onClick={handleTrashDuplicates}
                    className="text-xs shrink-0 cursor-pointer h-9 px-3.5 font-medium border-amber-500/30 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                  >
                    {trashingDuplicates
                      ? "Moving to Trash..."
                      : `Move ${totalDuplicatesCount} duplicates to Trash`}
                  </Button>
                )}
              </div>

              {totalDuplicatesCount === 0 ? (
                <div className="text-xs text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  <span>No duplicate files found in vault (all items have unique checksums).</span>
                </div>
              ) : (
                <div className="space-y-2 p-3 rounded-xl bg-surface-secondary border border-divider/30 text-xs">
                  {duplicateGroups.map((g, idx) => (
                    <div
                      key={g.sha256}
                      className="space-y-1 border-b border-divider/20 pb-2 last:border-b-0 last:pb-0"
                    >
                      <div className="text-text-primary font-medium flex items-center justify-between">
                        <span>
                          Original: {g.original.name} ({formatBytes(g.original.size)})
                        </span>
                        <span className="text-text-secondary text-[11px] font-mono">
                          {g.duplicates.length} extra cop{g.duplicates.length === 1 ? "y" : "ies"}
                        </span>
                      </div>
                      <div className="text-text-secondary text-[11px] pl-2 space-y-0.5">
                        {g.duplicates.map((dup) => (
                          <div key={dup.id}>
                            • Duplicate: {dup.name} (uploaded{" "}
                            {new Date(dup.uploadedAt).toLocaleDateString()})
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* ========================================================= */}
          {/* 2d. VIDEO PREVIEWS (BACKGROUND CATCH-UP)                  */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-semibold text-text-primary">
                    Video previews
                  </h3>
                  {eligibleVideos.length > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 text-[10px] font-medium border border-blue-500/20">
                      {eligibleVideos.length} video{eligibleVideos.length === 1 ? "" : "s"} need preview
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] font-medium border border-emerald-500/20">
                      <Icon name="check_circle" size={11} /> All videos ready
                    </span>
                  )}
                </div>
                <p className="text-xs text-text-secondary leading-relaxed">
                  Generate fast 360p previews directly in your browser. Plays in seconds without downloading full originals.
                </p>
              </div>

              {/* Phase 2.1 Switch */}
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-medium text-text-primary max-w-[200px] text-right">
                  Make previews for older videos in the background
                </span>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bgPreviewsStatus.isEnabled}
                    onChange={(e) => handleToggleBackgroundPreviews(e.target.checked)}
                    data-testid="bg-previews-switch"
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-divider/40 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-accent"></div>
                </label>
              </div>
            </div>

            {/* Upfront Cost Breakdown & Time Estimate (Phase 2.1) */}
            <div className="p-4 rounded-xl bg-blue-500/5 border border-blue-500/20 space-y-3">
              <div className="font-semibold text-xs text-blue-600 dark:text-blue-400 flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Icon name="info" size={14} />
                  <span>Preview catch-up cost & details</span>
                </div>
                <span className="font-normal text-[11px] text-text-secondary">
                  Est. time: ~{previewBatchCost.estimatedMinutes || 1} min (at ~5 MB/s)
                </span>
              </div>
              <p className="text-[11px] text-text-secondary">
                Processes older videos one by one when idle. Pauses automatically if an upload starts. Photos, DNG, HEIC, and documents are strictly excluded.
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div className="p-2 rounded-lg bg-surface border border-divider/20">
                  <span className="text-text-secondary block">Videos</span>
                  <span className="font-semibold text-text-primary">{previewBatchCost.videoCount}</span>
                </div>
                <div className="p-2 rounded-lg bg-surface border border-divider/20">
                  <span className="text-text-secondary block">Download</span>
                  <span className="font-semibold text-text-primary">{formatBytes(previewBatchCost.totalDownloadBytes)}</span>
                </div>
                <div className="p-2 rounded-lg bg-surface border border-divider/20">
                  <span className="text-text-secondary block">Telegram msgs</span>
                  <span className="font-semibold text-text-primary">+{previewBatchCost.telegramMessages}</span>
                </div>
                <div className="p-2 rounded-lg bg-surface border border-divider/20">
                  <span className="text-text-secondary block">D1 writes</span>
                  <span className="font-semibold text-text-primary">+{previewBatchCost.d1Writes}</span>
                </div>
              </div>

              {bgPreviewsStatus.isEnabled && (
                <div className="flex items-center justify-between pt-2 border-t border-divider/20 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-accent opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-accent"></span>
                    </span>
                    <span className="text-text-secondary text-[11px]">
                      {bgPreviewsStatus.isPausedByUpload
                        ? "Paused (upload in progress)"
                        : bgPreviewsStatus.isPaused
                        ? "Paused by user"
                        : bgPreviewsStatus.currentItemId
                        ? "Processing next video in background..."
                        : "Waiting for idle..."}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (bgPreviewsStatus.isPaused) {
                          backgroundPreviewManager.resume(allItems || [], masterKey);
                        } else {
                          backgroundPreviewManager.pause();
                        }
                      }}
                      className="text-[11px] h-7 px-2.5"
                    >
                      {bgPreviewsStatus.isPaused ? "Resume" : "Pause"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        backgroundPreviewManager.cancel();
                        backgroundPreviewManager.setEnabled(false, allItems || [], masterKey);
                      }}
                      className="text-[11px] h-7 px-2.5 text-red-500 border-red-500/30 hover:bg-red-500/10"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Live Progress Bar during Batch Previews */}
            {isBatchPreviewing && batchPreviewProgress && (
              <div className="space-y-2 p-3.5 rounded-xl bg-surface-secondary border border-divider/30 text-xs">
                <div className="flex items-center justify-between text-[11px] font-medium text-text-primary">
                  <span className="truncate max-w-[260px] sm:max-w-[340px]">
                    [{batchPreviewProgress.current}/{batchPreviewProgress.total}] {batchPreviewProgress.currentName} — {batchPreviewProgress.stage}
                  </span>
                  <span>{batchPreviewProgress.percent}%</span>
                </div>

                <div className="w-full bg-divider/30 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-accent h-1.5 transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(0, batchPreviewProgress.percent))}%` }}
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handlePauseBatchPreviews}
                    className="text-[11px] h-7 px-2.5"
                  >
                    {isBatchPreviewPaused ? "Resume" : "Pause"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleCancelBatchPreviews}
                    className="text-[11px] h-7 px-2.5 text-red-500 hover:text-red-600 border-red-500/20"
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Final Batch Preview Result Card */}
            {batchPreviewResult && (
              <div className="p-3.5 rounded-xl bg-surface-secondary border border-divider/30 text-xs space-y-2 animate-in fade-in">
                <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  <span>
                    Preview generation finished: {batchPreviewResult.processed} created, {batchPreviewResult.failed} failed.
                  </span>
                </div>
                {batchPreviewResult.errors.length > 0 && (
                  <div className="text-red-600 dark:text-red-400 text-[11px] space-y-1 pt-1">
                    <div className="font-medium">Errors:</div>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {batchPreviewResult.errors.map((e, i) => (
                        <li key={i}>
                          <span className="font-semibold">{e.name}</span>: {e.error}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ========================================================= */}
          {/* 3. UNFINISHED UPLOADS (AUTOMATIC CLEANUP)                 */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-text-primary">
                  Unfinished uploads
                </h3>
                <p className="text-xs text-text-secondary leading-relaxed">
                  Unfinished uploads are removed automatically within 2 days.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={orphanLoading || cleaningOrphans || (removableCount === 0 && over48HoursCount === 0)}
                onClick={() => setCleanConfirmOpen(true)}
                className="text-xs shrink-0 cursor-pointer h-9 px-3.5 font-medium"
              >
                {cleaningOrphans ? "Removing..." : "Remove now"}
              </Button>
            </div>

            <div className="text-xs text-text-secondary pt-0.5 space-y-2">
              {orphanLoading && !orphanScanned ? (
                <span className="text-text-secondary/60">Checking unfinished uploads...</span>
              ) : removableCount === 0 && over48HoursCount === 0 ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  No unfinished uploads
                </span>
              ) : (
                <div className="space-y-2">
                  {removableCount > 0 && (
                    <div className="text-text-primary font-medium">
                      {formatBytes(removableBytes)} of unfinished uploads ({removableCount} piece{removableCount === 1 ? "" : "s"})
                    </div>
                  )}

                  {/* Progress bar during automatic batch deletion (Fix 5) */}
                  {cleaningOrphans && cleanupProgress && (
                    <div className="space-y-1.5 p-3 rounded-xl bg-surface-secondary border border-divider/30">
                      <div className="flex justify-between text-[11px] font-medium text-text-primary">
                        <span>Deleting unfinished pieces from Telegram...</span>
                        <span>
                          {cleanupProgress.deleted} of {cleanupProgress.total} deleted
                        </span>
                      </div>
                      <div className="w-full bg-divider/30 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-accent h-1.5 transition-all duration-200"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                (cleanupProgress.deleted /
                                  Math.max(1, cleanupProgress.total)) *
                                  100,
                              ),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {over48HoursCount > 0 && (
                    <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs space-y-2">
                      <div className="text-amber-700 dark:text-amber-400 font-medium flex items-center gap-1.5">
                        <Icon name="warning" size={15} />
                        <span>
                          {over48HoursCount} piece{over48HoursCount === 1 ? "" : "s"} ({formatBytes(over48HoursBytes)}) cannot be removed by Telegram bot (older than 2 days).
                        </span>
                      </div>
                      <p className="text-[11px] text-text-secondary leading-relaxed">
                        Telegram prohibits bots from deleting messages after 48 hours. You can copy the message IDs below and delete them manually from your channel.
                      </p>
                      {over48HoursMessageIds.length > 0 && (
                        <div className="p-2 rounded-lg bg-surface border border-divider/30 font-mono text-[11px] break-all select-all text-text-primary max-h-24 overflow-y-auto">
                          Telegram Message IDs: {over48HoursMessageIds.join(", ")}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {over48HoursMessageIds.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              navigator.clipboard.writeText(over48HoursMessageIds.join(", "));
                              toast.success("Copied Telegram message IDs to clipboard");
                            }}
                            className="text-[11px] h-7 px-2.5 font-medium cursor-pointer"
                          >
                            Copy Message IDs
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => setConfirmPruneStaleOpen(true)}
                          className="text-[11px] h-7 px-2.5 font-medium cursor-pointer"
                        >
                          Remove records from database
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {cleanResult && (
              <div className="p-3 rounded-xl bg-surface-secondary border border-divider/30 text-xs space-y-1.5 animate-in fade-in">
                <div className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <Icon name="check_circle" size={15} />
                  <span>
                    Removed {cleanResult.deletedCount} piece(s) ({formatBytes(cleanResult.deletedBytes)}) from Telegram.
                  </span>
                </div>
                {cleanResult.failedCount > 0 && (
                  <div className="text-danger pt-1 text-[11px] space-y-1">
                    <div>
                      {cleanResult.failedCount} piece(s) could not be removed automatically from Telegram.
                    </div>
                    {cleanResult.failedList && cleanResult.failedList.length > 0 && (
                      <div className="p-1.5 rounded bg-surface border border-divider/20 font-mono text-[10px] select-all break-all text-text-primary max-h-20 overflow-y-auto">
                        Failed IDs: {cleanResult.failedList.map((f: any) => f.messageId).join(", ")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <Dialog
              isOpen={cleanConfirmOpen}
              onClose={() => setCleanConfirmOpen(false)}
              title="Delete forever?"
              actions={
                <>
                  <Button
                    variant="text"
                    disabled={cleaningOrphans}
                    onClick={() => setCleanConfirmOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    disabled={cleaningOrphans}
                    onClick={handleExecuteCleanup}
                  >
                    {cleaningOrphans ? "Deleting..." : "Delete forever"}
                  </Button>
                </>
              }
            >
              <div className="space-y-2 text-sm">
                <p className="text-[14px] text-text-primary font-normal leading-relaxed">
                  {removableCount} unfinished {removableCount === 1 ? "piece" : "pieces"} ({formatBytes(removableBytes)}) will be deleted forever.
                </p>
                <p className="text-xs text-text-secondary/80">
                  This can't be undone. The app will automatically clean all pieces in batches.
                </p>
              </div>
            </Dialog>

            {/* Dialog for pruning stale >48h records (Fix 6) */}
            <Dialog
              isOpen={confirmPruneStaleOpen}
              onClose={() => setConfirmPruneStaleOpen(false)}
              title="Remove stale database records?"
              actions={
                <>
                  <Button
                    variant="text"
                    disabled={pruningStale}
                    onClick={() => setConfirmPruneStaleOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    disabled={pruningStale}
                    onClick={handlePruneStaleRecords}
                  >
                    {pruningStale ? "Removing..." : "Remove records"}
                  </Button>
                </>
              }
            >
              <div className="space-y-2 text-sm">
                <p className="text-[14px] text-text-primary font-normal leading-relaxed">
                  Are you sure you want to remove {over48HoursCount} stale record{over48HoursCount === 1 ? "" : "s"} from the database?
                </p>
                <p className="text-xs text-text-secondary/80">
                  Telegram Bot API cannot delete messages older than 48 hours. Please make sure you have copied the Telegram Message IDs to delete them manually from your channel if desired.
                </p>
              </div>
            </Dialog>
          </div>

          {/* ========================================================= */}
          {/* 3. AUTO-LOCK & SECURITY                                   */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div>
              <h3 className="text-base font-semibold text-text-primary">
                Vault Security & Auto-Lock
              </h3>
              <p className="text-xs text-text-secondary mt-0.5">
                Choose how long before your vault automatically locks itself.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {[5, 15, 30, 60].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => onSetAutoLockMinutes(mins)}
                  className={`h-10 px-4 rounded-full border text-xs font-medium transition-all cursor-pointer ${
                    autoLockMinutes === mins
                      ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                      : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                  }`}
                >
                  {mins === 60 ? "1 hour" : `${mins} minutes`}
                </button>
              ))}
            </div>
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={onLock}
                icon={<Icon name="lock" size={15} />}
                className="h-10 px-4 text-xs font-medium cursor-pointer"
              >
                Lock Vault Now
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearRememberedKey}
                className="h-10 px-4 text-xs font-medium cursor-pointer"
              >
                Clear Remembered Device
              </Button>
            </div>
            {clearedDeviceFeedback && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 animate-in fade-in">
                <Icon name="check_circle" size={14} />
                Remembered device key cleared. Passphrase will be required next time.
              </p>
            )}
          </div>

          {/* ========================================================= */}
          {/* 4. CHANGE PASSPHRASE                                      */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div>
              <h3 className="text-base font-semibold text-text-primary">
                Change Passphrase
              </h3>
              <p className="text-xs text-text-secondary mt-0.5">
                Update the passphrase used to unlock and decrypt your vault.
              </p>
            </div>

            {passphraseError && (
              <div className="p-3 rounded-xl bg-danger/10 border border-danger/20 text-danger text-xs flex items-center gap-2">
                <Icon name="error" size={16} className="shrink-0" />
                <span>{passphraseError}</span>
              </div>
            )}
            {passphraseSuccess && (
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2">
                <Icon name="check_circle" size={16} className="shrink-0" />
                <span>Passphrase updated successfully!</span>
              </div>
            )}

            <form onSubmit={handleChangePassphrase} className="space-y-3.5 max-w-lg">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Current Master Passphrase
                </label>
                <input
                  type={showPassphrase ? "text" : "password"}
                  value={currentPassphrase}
                  onChange={(e) => setCurrentPassphrase(e.target.value)}
                  placeholder="Enter current passphrase"
                  className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2.5 text-xs text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  New Master Passphrase
                </label>
                <div className="relative">
                  <input
                    type={showPassphrase ? "text" : "password"}
                    value={newPassphrase}
                    onChange={(e) => setNewPassphrase(e.target.value)}
                    placeholder="Min 14 characters or 5 words"
                    className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2.5 text-xs text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassphrase(!showPassphrase)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-secondary hover:text-text-primary focus:outline-none cursor-pointer"
                    aria-label={showPassphrase ? "Hide passphrase" : "Show passphrase"}
                  >
                    <Icon
                      name={showPassphrase ? "visibility_off" : "visibility"}
                      size={16}
                    />
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-text-secondary">
                  Confirm New Passphrase
                </label>
                <input
                  type={showPassphrase ? "text" : "password"}
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Re-type new passphrase"
                  className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2.5 text-xs text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                />
              </div>

              <div className="pt-1">
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={
                    passphraseLoading ||
                    !currentPassphrase ||
                    !newPassphrase
                  }
                  icon={
                    passphraseLoading ? (
                      <Icon name="refresh" size={14} className="animate-spin" />
                    ) : undefined
                  }
                  className="h-10 px-5 text-xs font-medium cursor-pointer"
                >
                  {passphraseLoading ? "Updating..." : "Update Passphrase"}
                </Button>
              </div>
            </form>
          </div>

          {/* ========================================================= */}
          {/* 5. HELP & ABOUT TELEVAULT                                 */}
          {/* ========================================================= */}
          <div className="p-5 sm:p-6 rounded-2xl border border-divider/40 bg-surface shadow-xs space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-text-primary">
                  Help & About
                </h3>
                <p className="text-xs text-text-secondary mt-0.5">
                  Private, end-to-end encrypted cloud storage powered by Telegram.
                </p>
              </div>
              <Button
                variant="danger"
                size="sm"
                onClick={onLogout}
                icon={<Icon name="logout" size={15} />}
                className="h-9 px-3.5 text-xs font-medium cursor-pointer shrink-0"
              >
                Log Out
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 text-[11px] text-text-secondary">
              <span className="px-3 py-1 rounded-full bg-surface-secondary border border-divider/20 font-medium">
                Version 1.0.0
              </span>
              <span className="px-3 py-1 rounded-full bg-surface-secondary border border-divider/20 font-medium">
                Zero-Knowledge AES-256-GCM
              </span>
              <span className="px-3 py-1 rounded-full bg-surface-secondary border border-divider/20 font-medium">
                Private Telegram Channel Storage
              </span>
            </div>

            {/* In-app Quick Help Guide (Part C.2: zero external links) */}
            <div className="pt-2 border-t border-divider/30">
              <button
                type="button"
                onClick={() => setIsHelpOpen(!isHelpOpen)}
                className="w-full flex items-center justify-between py-1.5 text-xs font-semibold text-accent hover:underline cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Icon name="info" size={15} />
                  In-App Help & Frequently Asked Questions
                </span>
                <Icon
                  name="chevron_down"
                  size={18}
                  className={isHelpOpen ? "rotate-180 transition-transform duration-200" : "transition-transform duration-200"}
                />
              </button>
              {isHelpOpen && (
                <div className="mt-3 space-y-2.5 text-xs text-text-secondary bg-surface-secondary/50 p-4 rounded-xl border border-divider/20 animate-in fade-in duration-150">
                  <div>
                    <h4 className="font-semibold text-text-primary">How does encryption work?</h4>
                    <p className="mt-0.5 leading-relaxed">
                      Files are split and encrypted on your device with AES-256-GCM before uploading. Telegram only sees encrypted ciphertext chunks.
                    </p>
                  </div>
                  <div>
                    <h4 className="font-semibold text-text-primary">What happens if I forget my passphrase?</h4>
                    <p className="mt-0.5 leading-relaxed">
                      TeleVault has zero knowledge of your passphrase and cannot recover it. We strongly recommend saving your passphrase in a secure password manager.
                    </p>
                  </div>
                  <div>
                    <h4 className="font-semibold text-text-primary">What is the Telegram 48-hour limit?</h4>
                    <p className="mt-0.5 leading-relaxed">
                      Telegram only allows bot deletion of messages sent within the last 48 hours. When you cancel uploads, clean them up within 2 days to reclaim channel space.
                    </p>
                  </div>
                  <div>
                    <h4 className="font-semibold text-text-primary">Lock Vault vs Log Out</h4>
                    <p className="mt-0.5 leading-relaxed">
                      Locking clears encryption keys from memory while keeping your device authenticated. Logging out destroys this device's session completely.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ========================================================= */}
          {/* 6. COLLAPSED ADVANCED SECTION                             */}
          {/* ========================================================= */}
          <div className="rounded-2xl border border-divider/40 bg-surface shadow-xs overflow-hidden transition-all duration-200">
            {/* Advanced Section Header Toggle */}
            <button
              type="button"
              onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}
              className="w-full p-5 sm:p-6 flex items-center justify-between text-left hover:bg-hover transition-colors cursor-pointer"
              aria-expanded={isAdvancedOpen}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-accent/10 text-accent flex items-center justify-center shrink-0">
                  <Icon name="tune" size={20} />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-semibold text-text-primary">
                      Advanced
                    </h3>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-surface-secondary border border-divider/30 text-text-secondary">
                      Technical Tools
                    </span>
                  </div>
                  <p className="text-xs text-text-secondary mt-0.5 truncate">
                    Technical diagnostics, Telegram health, backup tools, and device reset checks.
                  </p>
                </div>
              </div>
              <Icon
                name="chevron_down"
                size={20}
                className={`text-text-secondary shrink-0 ml-3 transition-transform duration-200 ${
                  isAdvancedOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {/* Advanced Body */}
            {isAdvancedOpen && (
              <div className="border-t border-divider/30 p-5 sm:p-6 space-y-6 divide-y divide-divider/25 animate-in fade-in duration-150">
                {/* ADVANCED 1: TELEGRAM HEALTH */}
                <div className="space-y-4 pt-1">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-semibold text-text-primary">
                        Telegram Health
                      </h4>
                      <p className="text-xs text-text-secondary mt-0.5">
                        Test your bot connection, channel privacy, and administrator rights.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={loadDoctor}
                      disabled={loadingDoctor}
                      icon={
                        <Icon
                          name="refresh"
                          size={14}
                          className={loadingDoctor ? "animate-spin" : ""}
                        />
                      }
                      className="h-9 px-3.5 text-xs font-medium cursor-pointer shrink-0"
                    >
                      {loadingDoctor ? "Checking..." : "Check connection"}
                    </Button>
                  </div>

                  {doctorReport && (
                    <div className="space-y-2 pt-1">
                      {doctorReport.checks.map((chk) => {
                        const isPass = chk.status === "pass";
                        const isWarn = chk.status === "warn";
                        return (
                          <div
                            key={chk.name}
                            className="p-3 rounded-xl bg-surface-secondary border border-divider/20 flex items-center justify-between text-xs"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Icon
                                name={isPass ? "check_circle" : isWarn ? "warning" : "cancel"}
                                size={16}
                                className={isPass ? "text-emerald-500 shrink-0" : isWarn ? "text-amber-500 shrink-0" : "text-danger shrink-0"}
                              />
                              <span className="font-medium text-text-primary capitalize truncate">
                                {chk.name.replace(/_/g, " ")}
                              </span>
                            </div>
                            <span
                              className={`text-[11px] font-semibold shrink-0 uppercase ${
                                isPass
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : isWarn
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-danger"
                              }`}
                            >
                              {chk.detail || chk.status}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* ADVANCED 2: STORAGE & BACKUP DETAILS */}
                <div className="pt-6 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-text-primary">
                      Storage & Backup Details
                    </h4>
                    <p className="text-xs text-text-secondary mt-0.5">
                      Inspect chunk counts, database sequences, and thumbnail cache.
                    </p>
                  </div>

                  {stats && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20">
                        <span className="text-[11px] text-text-secondary block">
                          Total Chunks
                        </span>
                        <span className="text-sm font-bold text-text-primary">
                          {stats.totalChunks}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20">
                        <span className="text-[11px] text-text-secondary block">
                          Total Files
                        </span>
                        <span className="text-sm font-bold text-text-primary">
                          {stats.itemCount}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20">
                        <span className="text-[11px] text-text-secondary block">
                          Tombstones
                        </span>
                        <span className="text-sm font-bold text-text-primary">
                          {stats.tombstonesCount}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20">
                        <span className="text-[11px] text-text-secondary block">
                          Total Vault Size
                        </span>
                        <span className="text-sm font-bold text-text-primary">
                          {formatBytes(stats.totalBytes)}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="pt-1 flex flex-wrap items-center gap-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRebuildThumbnails}
                      disabled={rebuildingThumbs}
                      icon={
                        rebuildingThumbs ? (
                          <Icon name="refresh" size={14} className="animate-spin" />
                        ) : undefined
                      }
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {rebuildingThumbs ? "Rebuilding..." : "Rebuild missing thumbnails"}
                    </Button>
                  </div>
                  {rebuildProgress && (
                    <p className="text-xs text-accent">{rebuildProgress}</p>
                  )}
                  {rebuildResult && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      {rebuildResult}
                    </p>
                  )}
                </div>

                {/* ADVANCED 3: SNAPSHOTS & .TVBACKUP */}
                <div className="pt-6 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-text-primary">
                      Snapshots & Offline Backup
                    </h4>
                    <p className="text-xs text-text-secondary mt-0.5">
                      Save an encrypted cloud snapshot or download a .tvbackup file for offline recovery.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleCreateSnapshot}
                      disabled={snapshotLoading}
                      icon={
                        snapshotLoading ? (
                          <Icon name="refresh" size={14} className="animate-spin" />
                        ) : undefined
                      }
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {snapshotLoading ? "Creating..." : "Create snapshot now"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleDownloadTvBackup}
                      disabled={downloadingTvBackup}
                      icon={<Icon name="download" size={14} />}
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {downloadingTvBackup ? "Generating..." : "Download .tvbackup file"}
                    </Button>
                  </div>
                  {snapshotSuccess && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={14} />
                      Snapshot manifest pinned to Telegram channel!
                    </p>
                  )}
                </div>

                {/* ADVANCED 4: RECOVERY & INTEGRITY TOOLS */}
                <div className="pt-6 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-text-primary">
                      Recovery & Integrity Tools
                    </h4>
                    <p className="text-xs text-text-secondary mt-0.5">
                      Verify vault file integrity and run cryptographic self-tests.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleVerifyIntegrity}
                      disabled={verifyingIntegrity}
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {verifyingIntegrity ? "Verifying..." : "Verify library integrity"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRunSelfTest}
                      disabled={runningSelfTest}
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {runningSelfTest ? "Testing..." : "Run crypto self-tests"}
                    </Button>
                  </div>

                  {selfTestResult && (
                    <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20 text-xs">
                      {selfTestResult.passed ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                          ✓ All {selfTestResult.testsRun} RFC 5869 & NIST crypto tests passed!
                        </span>
                      ) : (
                        <span className="text-danger font-medium">
                          ✕ Crypto test failure: {selfTestResult.details.join(", ")}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* ADVANCED 5: DAILY BUDGET & CLOUDFLARE PLAN */}
                <div className="pt-6 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-text-primary">
                      Daily Budget & Cloudflare Plan
                    </h4>
                    <p className="text-xs text-text-secondary mt-0.5">
                      Select your Cloudflare plan to keep operations within safe limits.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        budgetGuard.setPlan("free");
                        setPlanState("free");
                      }}
                      className={`h-9 px-4 rounded-full border text-xs font-medium transition-all cursor-pointer ${
                        plan === "free"
                          ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                          : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                      }`}
                    >
                      Free tier (100k daily requests limit)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        budgetGuard.setPlan("paid");
                        setPlanState("paid");
                      }}
                      className={`h-9 px-4 rounded-full border text-xs font-medium transition-all cursor-pointer ${
                        plan === "paid"
                          ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                          : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                      }`}
                    >
                      Workers Paid (10M requests / month)
                    </button>
                  </div>
                </div>

              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
