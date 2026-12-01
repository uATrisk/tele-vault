import React, { useState, useEffect, useRef } from "react";
import {
  VaultHeader,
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
import { Icon, IconName } from "./ui/Icon";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { BrandLogo } from "./ui/BrandLogo";
import { Dialog } from "./ui/Dialog";
import { toast } from "./ui/Toaster";
import { formatBytes } from "../utils/folderTree";
import { getFileTypeMeta } from "../utils/fileType";
import { processMediaFile } from "../upload/media";
import {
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
import { areLivePhotoCompanions } from "../utils/repairThumbnails";
import { recoveryFileManager } from "../utils/recoveryFile";
import { uploadManager } from "../upload/uploader";
import { copyToClipboard } from "../lib/utils";
import { useDialogFocusTrap } from "../hooks/useDialogFocusTrap";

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
  onItemUpdated?: (updatedItem: ItemManifest) => void;
  theme?: "light" | "dark" | "system";
  onSetTheme?: (theme: "light" | "dark" | "system") => void;
  initialTab?: SettingsTab;
}

export type SettingsTab = "general" | "doctor" | "storage" | "passphrase";

const TABS: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
  { id: "general", label: "General", icon: "settings" },
  { id: "storage", label: "Storage & Media", icon: "cloud" },
  { id: "passphrase", label: "Security", icon: "lock" },
  { id: "doctor", label: "Diagnostics", icon: "checklist" },
];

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
  onItemUpdated,
  theme = "system",
  onSetTheme,
  initialTab = "general",
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // In-app help disclosure state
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

  // Interrupted uploads automatic cleanup state
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanScanned, setOrphanScanned] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [orphanSizeBytes, setOrphanSizeBytes] = useState(0);
  const [over48HoursCount, setOver48HoursCount] = useState(0);
  const [over48HoursBytes, setOver48HoursBytes] = useState(0);
  const removableCount = Math.max(0, orphanCount - over48HoursCount);
  const removableBytes = Math.max(0, orphanSizeBytes - over48HoursBytes);
  const [cleanConfirmOpen, setCleanConfirmOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(dialogRef, true);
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
  }, []);

  useEffect(() => {
    if (activeTab === "doctor" && !doctorReport && !loadingDoctor) {
      loadDoctor();
    }
  }, [activeTab]);

  const handleCreateSnapshot = async () => {
    setSnapshotLoading(true);
    setSnapshotSuccess(false);
    try {
      await api.createSnapshot();
      setSnapshotSuccess(true);
      loadStats();
      setTimeout(() => setSnapshotSuccess(false), 4000);
    } catch {
      alert(
        "Snapshot creation failed. Please verify Telegram bot admin permissions.",
      );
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
      const previewable = items.filter((i) => {
        const meta = getFileTypeMeta(i.mime, i.kind, i.name);
        return (
          (meta.category === "image" || meta.category === "video") &&
          i.chunks &&
          i.chunks.length > 0
        );
      });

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

      // Include both missing thumbnails and video thumbnails so video placeholders are upgraded to real frames
      const missing = previewable.filter(
        (p) =>
          !existingMap[p.id] ||
          getFileTypeMeta(p.mime, p.kind, p.name).category === "video",
      );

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
          let plainThumb: Uint8Array | null = null;
          let isReal = false;
          const isVideo =
            getFileTypeMeta(item.mime, item.kind, item.name).category ===
            "video";

          if (isVideo) {
            const companion = previewable.find(
              (p) =>
                p.id !== item.id &&
                getFileTypeMeta(p.mime, p.kind, p.name).category !== "video" &&
                areLivePhotoCompanions(item.name, p.name),
            );
            if (companion) {
              const cached = await idb
                .getCachedThumb(companion.id)
                .catch(() => null);
              if (
                cached &&
                cached.byteLength > 0 &&
                companion.thumbHash &&
                companion.thumbHash.length >= 10
              ) {
                plainThumb = new Uint8Array(cached as any);
                isReal = true;
              } else if (companion.chunks && companion.chunks.length > 0) {
                const compKey = await deriveSubkey(
                  masterKey,
                  `file/${companion.id}`,
                );
                const c0 = await api.downloadChunk(companion.chunks[0].fileId);
                const p0 = await decryptChunk(
                  compKey,
                  hexToBytes(companion.id),
                  0,
                  companion.chunks.length,
                  c0,
                );
                const compFile = new File([p0 as BlobPart], companion.name, {
                  type: companion.mime || "image/jpeg",
                });
                const meta = await processMediaFile(compFile);
                if (
                  meta.thumbnailBytes &&
                  meta.thumbnailBytes.length > 0 &&
                  meta.thumbHash
                ) {
                  plainThumb = meta.thumbnailBytes;
                  isReal = true;
                }
              }
            }
          }

          if (!plainThumb) {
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

            let plainLast: Uint8Array | undefined = undefined;
            let lastOffset = 0;
            if (isVideo && item.chunks.length > 1) {
              const lastIdx = item.chunks.length - 1;
              const cipherLast = await api.downloadChunk(
                item.chunks[lastIdx].fileId,
              );
              plainLast = await decryptChunk(
                fileKey,
                hexToBytes(item.id),
                lastIdx,
                item.chunks.length,
                cipherLast,
              );
              lastOffset = lastIdx * (16 * 1024 * 1024);
            }

            if (isVideo) {
              const { extractVideoFrameMultiChunk } =
                await import("../upload/media");
              const res = await extractVideoFrameMultiChunk(
                plainBytes,
                plainLast,
                lastOffset,
                item.name,
              );
              if (
                res.isRealFrame &&
                res.thumbnailBytes &&
                res.thumbnailBytes.length > 0
              ) {
                plainThumb = res.thumbnailBytes;
                isReal = true;
              }
            } else {
              const fileObj = new File([plainBytes as BlobPart], item.name, {
                type: item.mime,
              });
              const mediaMeta = await processMediaFile(fileObj);
              if (
                mediaMeta.thumbnailBytes &&
                mediaMeta.thumbnailBytes.length > 0 &&
                mediaMeta.thumbHash
              ) {
                plainThumb = mediaMeta.thumbnailBytes;
                isReal = true;
              }
            }
          }

          if (plainThumb && plainThumb.length > 0 && isReal) {
            const cipherThumb = await encryptThumbnail(
              effectiveThumbKey,
              hexToBytes(item.id),
              plainThumb,
            );
            await api.uploadThumb(item.id, bytesToHex(cipherThumb));
            await idb.setCachedThumb(item.id, plainThumb);
            await idb
              .set("verified_real_frame_v3_" + item.id, true)
              .catch(() => {});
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
      setRebuildResult(
        `Thumbnail rebuild error: ${err.message || String(err)}`,
      );
    } finally {
      setRebuildingThumbs(false);
      setRebuildProgress(null);
    }
  };

  // Integrity verification state & handlers
  const [integrityMode, setIntegrityMode] = useState<"sample" | "all">(
    "sample",
  );
  const [verifyingIntegrity, setVerifyingIntegrity] = useState(false);
  const [integrityProgress, setIntegrityProgress] = useState<{
    checked: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [integrityResult, setIntegrityResult] =
    useState<IntegrityResult | null>(null);
  const [integrityCancelController, setIntegrityCancelController] =
    useState<AbortController | null>(null);

  const handleVerifyIntegrity = async () => {
    setVerifyingIntegrity(true);
    setIntegrityResult(null);
    const controller = new AbortController();
    setIntegrityCancelController(controller);

    try {
      const items = allItems || [];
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
  const [selfTestResult, setSelfTestResult] =
    useState<CryptoSelfTestResult | null>(null);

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

  // Orphan cleanup handlers
  const [over48HoursMessageIds, setOver48HoursMessageIds] = useState<number[]>(
    [],
  );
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
      const res = await api.getOrphanUploads(
        uploadManager.getActiveOrPausedUploadIds(),
        false,
      );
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
        const res = await api.cleanupOrphanUploads(
          uploadManager.getActiveOrPausedUploadIds(),
          false,
          15,
        );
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
    const wordCount = newPassphrase.trim().split(/\s+/).filter(Boolean).length;
    if (newPassphrase.length < 14 && wordCount < 5) {
      setPassphraseError(
        "New passphrase must be at least 14 characters or 5 words.",
      );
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

  // Storage calculation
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

  // Re-check unverified files
  const unverifiedItems = React.useMemo(() => {
    return (allItems || []).filter(
      (item) =>
        item.kind === "file" &&
        (!item.verifiedAt || item.verifyMethod !== "readback"),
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

          const currentRev = item.rev || 1;
          const nextRev = currentRev + 1;
          const updatedManifest: ItemManifest = {
            ...item,
            rev: nextRev,
            verifiedAt: new Date().toISOString(),
            verifyMethod: "readback",
          };

          const encManifest = await encryptManifest(
            manifestKey,
            hexToBytes(item.id),
            nextRev,
            updatedManifest,
          );

          await api.updateItem(item.id, bytesToHex(encManifest), currentRev);
          onItemUpdated?.(updatedManifest);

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

  // Video previews catch-up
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
          if (onItemUpdated) {
            onItemUpdated(updated);
          } else {
            Object.assign(item, updated);
          }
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

  // Duplicate items detection (SHA-256 binary match + folder copy name match)
  const duplicateGroups = React.useMemo(() => {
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

    const byKey = new Map<string, ItemManifest[]>();
    for (const item of allItems || []) {
      if (item.kind === "folder" || item.trashed) continue;
      const dot = item.name.lastIndexOf(".");
      const ext = dot > 0 ? item.name.slice(dot).toLowerCase() : "";
      const base = (dot > 0 ? item.name.slice(0, dot) : item.name)
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\s*-\s*copy$/i, "")
        .trim()
        .toLowerCase();
      // Group by sha256 or folder + base + ext
      const key = item.sha256
        ? `sha:${item.sha256}`
        : `folder:${item.parentId || "root"}:${base}:${ext}`;
      const list = byKey.get(key) || [];
      list.push(item);
      byKey.set(key, list);
    }

    return Array.from(byKey.entries())
      .filter(([_, list]) => list.length > 1)
      .map(([key, list]) => {
        const sorted = sortOriginalFirst(list);
        return {
          sha256: key,
          original: sorted[0],
          duplicates: sorted.slice(1),
        };
      });
  }, [allItems]);

  const totalDuplicatesCount = React.useMemo(() => {
    return duplicateGroups.reduce((acc, g) => acc + g.duplicates.length, 0);
  }, [duplicateGroups]);

  const [trashingDuplicates, setTrashingDuplicates] = useState(false);
  const [trashingGroupKey, setTrashingGroupKey] = useState<string | null>(null);

  const handleTrashSingleDuplicateGroup = async (group: {
    sha256: string;
    original: ItemManifest;
    duplicates: ItemManifest[];
  }) => {
    setTrashingGroupKey(group.sha256);
    try {
      const manifestKey = await deriveSubkey(masterKey, "manifest");
      const nowIso = new Date().toISOString();
      for (const dup of group.duplicates) {
        const expectedRev = dup.rev || 1;
        const nextRev = expectedRev + 1;
        const updatedManifest: ItemManifest = {
          ...dup,
          rev: nextRev,
          trashed: true,
          trashedAt: nowIso,
        };
        const encManifest = await encryptManifest(
          manifestKey,
          hexToBytes(dup.id),
          nextRev,
          updatedManifest,
        );
        await api.updateItem(dup.id, bytesToHex(encManifest), expectedRev);
        onItemUpdated?.(updatedManifest);
      }
      toast.success(
        `Safely moved ${group.duplicates.length} duplicate cop${group.duplicates.length === 1 ? "y" : "ies"} of "${group.original.name}" to Trash`,
      );
      onVaultUpdated(header);
    } catch (err: any) {
      toast.error(`Failed to move duplicates: ${err.message || String(err)}`);
    } finally {
      setTrashingGroupKey(null);
    }
  };

  const handleTrashDuplicates = async () => {
    if (duplicateGroups.length === 0) return;
    setTrashingDuplicates(true);
    try {
      const manifestKey = await deriveSubkey(masterKey, "manifest");
      const nowIso = new Date().toISOString();
      let movedCount = 0;
      for (const group of duplicateGroups) {
        for (const dup of group.duplicates) {
          const expectedRev = dup.rev || 1;
          const nextRev = expectedRev + 1;
          const updatedManifest: ItemManifest = {
            ...dup,
            rev: nextRev,
            trashed: true,
            trashedAt: nowIso,
          };
          const encManifest = await encryptManifest(
            manifestKey,
            hexToBytes(dup.id),
            nextRev,
            updatedManifest,
          );
          await api.updateItem(dup.id, bytesToHex(encManifest), expectedRev);
          onItemUpdated?.(updatedManifest);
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
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-dialog-title"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/45 animate-in fade-in duration-150 select-none"
    >
      <div className="w-full max-w-[780px] bg-surface border border-divider rounded-2xl shadow-dialog flex flex-col h-[min(640px,90vh)] overflow-hidden animate-in zoom-in-95 duration-150 text-text-primary">
        {/* Modal Header */}
        <div className="flex items-center justify-between h-14 px-5 sm:px-6 border-b border-divider shrink-0 bg-surface">
          <h2
            id="settings-dialog-title"
            className="text-[17px] font-medium tracking-tight text-text-primary"
          >
            Settings
          </h2>
          <IconButton size="sm" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" size={18} />
          </IconButton>
        </div>

        {/* Two-pane Body (Sidebar on desktop, top pill bar on mobile) */}
        <div className="flex flex-col sm:flex-row flex-1 min-h-0">
          {/* Navigation Rail */}
          <div
            role="tablist"
            aria-label="Settings categories"
            className="flex sm:flex-col gap-1 px-4 py-2.5 sm:p-3 border-b sm:border-b-0 sm:border-r border-divider bg-page sm:w-52 shrink-0 overflow-x-auto no-scrollbar"
          >
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  id={`settings-tab-${tab.id}`}
                  aria-selected={isActive}
                  aria-controls={`settings-panel-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2.5 h-9 sm:h-10 px-3 sm:px-3.5 rounded-xl text-[13px] transition-colors shrink-0 cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    isActive
                      ? "bg-selected text-text-on-selected font-semibold"
                      : "text-text-secondary font-medium hover:bg-hover hover:text-text-primary"
                  }`}
                >
                  <Icon name={tab.icon} size={17} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Content Panel */}
          <div
            role="tabpanel"
            id={`settings-panel-${activeTab}`}
            aria-labelledby={`settings-tab-${activeTab}`}
            className="flex-1 overflow-y-auto px-5 py-5 sm:px-8 sm:py-6 bg-surface text-[13px]"
          >
            {/* ========================================================= */}
            {/* TAB 1: GENERAL                                            */}
            {/* ========================================================= */}
            {activeTab === "general" && (
              <div className="divide-y divide-divider/60">
                {/* Appearance */}
                {onSetTheme && (
                  <section className="pb-6 space-y-3.5">
                    <div>
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Appearance
                      </h3>
                      <p className="text-[13px] text-text-secondary mt-0.5 leading-relaxed">
                        Choose a color theme or follow your device setting.
                      </p>
                    </div>
                    <div className="inline-flex p-1 bg-page rounded-xl border border-divider gap-1">
                      {[
                        {
                          id: "light" as const,
                          label: "Light",
                          icon: "light_mode" as const,
                        },
                        {
                          id: "dark" as const,
                          label: "Dark",
                          icon: "dark_mode" as const,
                        },
                        {
                          id: "system" as const,
                          label: "Device default",
                          icon: "settings" as const,
                        },
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onSetTheme(t.id)}
                          className={`flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-[13px] transition-colors cursor-pointer ${
                            theme === t.id
                              ? "bg-surface text-text-primary font-semibold shadow-card"
                              : "text-text-secondary font-medium hover:text-text-primary"
                          }`}
                        >
                          <Icon name={t.icon} size={15} />
                          <span>{t.label}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {/* Auto-Lock & Session */}
                <section className="py-6 space-y-4">
                  <div>
                    <h3 className="text-[15px] font-medium text-text-primary">
                      Auto-Lock & Session
                    </h3>
                    <p className="text-[13px] text-text-secondary mt-0.5 leading-relaxed max-w-[52ch]">
                      Lock the vault automatically after inactivity to clear
                      encryption keys from browser memory.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {[5, 15, 30, 60].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => onSetAutoLockMinutes(mins)}
                        className={`h-9 px-3.5 rounded-lg border text-[13px] transition-colors cursor-pointer ${
                          autoLockMinutes === mins
                            ? "border-accent bg-selected text-text-on-selected font-semibold"
                            : "border-divider bg-surface text-text-secondary font-medium hover:bg-hover hover:text-text-primary"
                        }`}
                      >
                        {mins === 60 ? "1 hour" : `${mins} minutes`}
                      </button>
                    ))}
                  </div>
                  <div className="pt-1 flex flex-wrap items-center gap-2.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={onLock}
                      icon={<Icon name="lock" size={15} />}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer"
                    >
                      Lock Vault Now
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleClearRememberedKey}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer"
                    >
                      Clear Remembered Device
                    </Button>
                  </div>
                  {clearedDeviceFeedback && (
                    <p className="text-[13px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={15} />
                      Remembered device key cleared. Passphrase will be required
                      next time.
                    </p>
                  )}
                </section>

                {/* Session & Help */}
                <section className="pt-6 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <BrandLogo size={32} />
                      <div className="min-w-0">
                        <h3 className="text-[15px] font-medium text-text-primary">
                          TeleVault Session
                        </h3>
                        <p className="text-[13px] text-text-secondary mt-0.5">
                          Client-side encrypted storage on your private Telegram
                          channel.
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={onLogout}
                      icon={<Icon name="logout" size={15} />}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer shrink-0 self-start sm:self-auto"
                    >
                      Log Out
                    </Button>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setIsHelpOpen(!isHelpOpen)}
                      className="w-full flex items-center justify-between py-2 text-[13px] font-medium text-text-primary hover:text-accent transition-colors cursor-pointer"
                    >
                      <span>Frequently asked questions</span>
                      <Icon
                        name="chevron_down"
                        size={18}
                        className={`text-text-secondary transition-transform duration-150 ${
                          isHelpOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                    {isHelpOpen && (
                      <div className="mt-2 space-y-3.5 text-[13px] text-text-secondary bg-page p-4 rounded-xl border border-divider">
                        <div>
                          <h4 className="font-medium text-text-primary">
                            How does encryption work?
                          </h4>
                          <p className="mt-1 leading-relaxed">
                            Files are split into chunks and encrypted on your
                            device with AES-256-GCM before uploading. Telegram
                            only sees encrypted ciphertext chunks.
                          </p>
                        </div>
                        <div>
                          <h4 className="font-medium text-text-primary">
                            What happens if I forget my passphrase?
                          </h4>
                          <p className="mt-1 leading-relaxed">
                            TeleVault has zero knowledge of your passphrase and
                            cannot recover it. Save your passphrase and recovery
                            key in a secure password manager.
                          </p>
                        </div>
                        <div>
                          <h4 className="font-medium text-text-primary">
                            What is the Telegram 48-hour limit?
                          </h4>
                          <p className="mt-1 leading-relaxed">
                            Telegram only allows bot deletion of messages sent
                            within the last 48 hours. Clean up cancelled uploads
                            within 2 days to reclaim channel space.
                          </p>
                        </div>
                        <div>
                          <h4 className="font-medium text-text-primary">
                            Lock Vault vs Log Out
                          </h4>
                          <p className="mt-1 leading-relaxed">
                            Locking clears encryption keys from memory while
                            keeping your device authenticated. Logging out
                            removes this device&apos;s session completely.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* ========================================================= */}
            {/* TAB 2: STORAGE & MEDIA                                    */}
            {/* ========================================================= */}
            {activeTab === "storage" && (
              <div className="divide-y divide-divider/60">
                {/* Storage Overview */}
                <section className="pb-6 space-y-3.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <div>
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Storage Usage
                      </h3>
                      <p className="text-[13px] text-text-secondary mt-0.5">
                        Encrypted storage distributed across your Telegram
                        channel.
                      </p>
                    </div>
                    <span className="text-[15px] font-semibold text-text-primary tabular-nums shrink-0">
                      {formatBytes(storageBreakdown.totalUsed)}
                    </span>
                  </div>

                  {/* Storage Proportion Bar */}
                  <div className="w-full h-2.5 bg-page rounded-full overflow-hidden border border-divider flex">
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

                  {/* Clean inline legend (no boxed mini-cards) */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px] text-text-secondary pt-0.5">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-blue-500 shrink-0" />
                      Photos{" "}
                      <strong className="font-medium text-text-primary tabular-nums">
                        {formatBytes(storageBreakdown.photosBytes)}
                      </strong>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-purple-500 shrink-0" />
                      Videos{" "}
                      <strong className="font-medium text-text-primary tabular-nums">
                        {formatBytes(storageBreakdown.videosBytes)}
                      </strong>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                      Other{" "}
                      <strong className="font-medium text-text-primary tabular-nums">
                        {formatBytes(storageBreakdown.otherBytes)}
                      </strong>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                      Trash{" "}
                      <strong className="font-medium text-text-primary tabular-nums">
                        {formatBytes(storageBreakdown.trashBytes)}
                      </strong>
                    </span>
                  </div>
                </section>

                {/* Video Previews Catch-Up */}
                <section className="py-6 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-0.5">
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Video Previews
                      </h3>
                      <p className="text-[13px] text-text-secondary leading-relaxed max-w-[48ch]">
                        Generate lightweight previews in browser to play videos
                        without downloading full originals.
                      </p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span className="text-[13px] font-medium text-text-primary">
                        Background catch-up
                      </span>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={bgPreviewsStatus.isEnabled}
                          onChange={(e) =>
                            handleToggleBackgroundPreviews(e.target.checked)
                          }
                          data-testid="bg-previews-switch"
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-divider peer-focus-visible:ring-2 peer-focus-visible:ring-accent rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-accent" />
                      </label>
                    </div>
                  </div>

                  {/* Calm single-line summary */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-page border border-divider text-[12.5px] text-text-secondary">
                    <span>
                      {eligibleVideos.length > 0
                        ? `${eligibleVideos.length} video${eligibleVideos.length === 1 ? "" : "s"} awaiting preview · ~${formatBytes(previewBatchCost.totalDownloadBytes)} download · ~${previewBatchCost.estimatedMinutes || 1} min`
                        : "All eligible videos already have previews ready."}
                    </span>
                    <span className="tabular-nums text-text-secondary">
                      +{previewBatchCost.telegramMessages} msgs · +
                      {previewBatchCost.d1Writes} D1 writes
                    </span>
                  </div>

                  {bgPreviewsStatus.isEnabled && (
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-page border border-divider text-[13px]">
                      <div className="flex items-center gap-2 text-text-primary">
                        <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
                        <span>
                          {bgPreviewsStatus.isPausedByUpload
                            ? "Paused (upload in progress)"
                            : bgPreviewsStatus.isPaused
                              ? "Paused by user"
                              : bgPreviewsStatus.currentItemId
                                ? "Processing next video in background..."
                                : "Waiting for idle..."}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (bgPreviewsStatus.isPaused) {
                              backgroundPreviewManager.resume(
                                allItems || [],
                                masterKey,
                              );
                            } else {
                              backgroundPreviewManager.pause();
                            }
                          }}
                          className="text-xs h-8 px-3"
                        >
                          {bgPreviewsStatus.isPaused ? "Resume" : "Pause"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            backgroundPreviewManager.cancel();
                            backgroundPreviewManager.setEnabled(
                              false,
                              allItems || [],
                              masterKey,
                            );
                          }}
                          className="text-xs h-8 px-3 text-danger border-danger/30 hover:bg-danger/10"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  {isBatchPreviewing && batchPreviewProgress && (
                    <div className="space-y-2 p-3.5 rounded-xl bg-page border border-divider text-[13px]">
                      <div className="flex items-center justify-between font-medium text-text-primary">
                        <span className="truncate max-w-[320px]">
                          [{batchPreviewProgress.current}/
                          {batchPreviewProgress.total}]{" "}
                          {batchPreviewProgress.currentName} —{" "}
                          {batchPreviewProgress.stage}
                        </span>
                        <span className="tabular-nums">
                          {batchPreviewProgress.percent}%
                        </span>
                      </div>
                      <div className="w-full bg-divider/40 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-accent h-1.5 transition-all duration-200"
                          style={{
                            width: `${Math.min(100, Math.max(0, batchPreviewProgress.percent))}%`,
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handlePauseBatchPreviews}
                          className="text-xs h-8 px-3"
                        >
                          {isBatchPreviewPaused ? "Resume" : "Pause"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleCancelBatchPreviews}
                          className="text-xs h-8 px-3 text-danger border-danger/30 hover:bg-danger/10"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  {batchPreviewResult && (
                    <p className="text-[13px] font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={15} />
                      <span>
                        Finished: {batchPreviewResult.processed} created,{" "}
                        {batchPreviewResult.failed} failed.
                      </span>
                    </p>
                  )}
                </section>

                {/* File Verification */}
                <section className="py-6 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-0.5">
                      <h3 className="text-[15px] font-medium text-text-primary">
                        File Verification
                      </h3>
                      <p className="text-[13px] text-text-secondary leading-relaxed">
                        {unverifiedItems.length === 0
                          ? "All vault files are confirmed with read-back verification."
                          : `${unverifiedItems.length} file${unverifiedItems.length === 1 ? "" : "s"} awaiting read-back SHA-256 confirmation.`}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={rechecking || unverifiedItems.length === 0}
                      onClick={handleRecheckUnverified}
                      className="text-[13px] shrink-0 cursor-pointer h-9 px-3.5 font-medium"
                    >
                      {rechecking
                        ? "Re-checking..."
                        : unverifiedItems.length > 0
                          ? `Re-check unverified (${unverifiedItems.length})`
                          : "All verified"}
                    </Button>
                  </div>

                  {rechecking && recheckProgress && (
                    <div className="space-y-1.5 p-3 rounded-xl bg-page border border-divider text-[13px]">
                      <div className="flex justify-between font-medium text-text-primary">
                        <span className="truncate max-w-[300px]">
                          Re-checking {recheckProgress.current} of{" "}
                          {recheckProgress.total}: {recheckProgress.currentName}
                        </span>
                        <span className="tabular-nums">
                          {Math.round(
                            (recheckProgress.current /
                              Math.max(1, recheckProgress.total)) *
                              100,
                          )}
                          %
                        </span>
                      </div>
                      <div className="w-full bg-divider/40 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-accent h-1.5 transition-all duration-200"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                (recheckProgress.current /
                                  Math.max(1, recheckProgress.total)) *
                                  100,
                              ),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {recheckResult && (
                    <p className="text-[13px] font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={15} />
                      <span>
                        Complete: {recheckResult.verified} verified,{" "}
                        {recheckResult.failed} failed.
                      </span>
                    </p>
                  )}
                </section>

                {/* Duplicate Files */}
                <section className="py-6 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-0.5">
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Duplicate Files
                      </h3>
                      <p className="text-[13px] text-text-secondary leading-relaxed">
                        {totalDuplicatesCount > 0
                          ? `${totalDuplicatesCount} redundant duplicate${totalDuplicatesCount === 1 ? "" : "s"} found by SHA-256 checksum.`
                          : "No duplicate files detected in your vault."}
                      </p>
                    </div>
                    {totalDuplicatesCount > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={trashingDuplicates}
                        onClick={handleTrashDuplicates}
                        className="text-[13px] shrink-0 cursor-pointer h-9 px-3.5 font-medium border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
                      >
                        {trashingDuplicates
                          ? "Moving to Trash..."
                          : `Move ${totalDuplicatesCount} duplicates to Trash`}
                      </Button>
                    )}
                  </div>

                  {totalDuplicatesCount > 0 && (
                    <div className="rounded-xl border border-divider bg-page divide-y divide-divider/60 max-h-64 overflow-y-auto">
                      {duplicateGroups.map((g) => (
                        <div key={g.sha256} className="p-3.5 space-y-2 text-[13px]">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-text-primary truncate">
                                {g.original.name}
                              </span>
                              <span className="text-xs text-text-secondary tabular-nums shrink-0">
                                {formatBytes(g.original.size)}
                              </span>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={trashingGroupKey === g.sha256}
                              onClick={() => handleTrashSingleDuplicateGroup(g)}
                              className="text-xs h-7 px-2.5 font-medium border-danger/30 text-danger hover:bg-danger/10 shrink-0 cursor-pointer"
                            >
                              {trashingGroupKey === g.sha256
                                ? "Moving..."
                                : "Keep original, trash copy"}
                            </Button>
                          </div>
                          <div className="text-xs text-text-secondary space-y-0.5 pl-2 border-l-2 border-divider">
                            <div>
                              Original:{" "}
                              <span className="text-text-primary">
                                {g.original.name}
                              </span>{" "}
                              (
                              {new Date(
                                g.original.uploadedAt,
                              ).toLocaleDateString()}
                              )
                            </div>
                            {g.duplicates.map((dup) => (
                              <div key={dup.id}>
                                Copy:{" "}
                                <span className="text-text-primary">
                                  {dup.name}
                                </span>{" "}
                                ({new Date(dup.uploadedAt).toLocaleDateString()})
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Unfinished Uploads */}
                <section className="pt-6 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="space-y-0.5">
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Unfinished Uploads
                      </h3>
                      <p className="text-[13px] text-text-secondary leading-relaxed">
                        Interrupted pieces are automatically cleaned from
                        Telegram within 48 hours.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={
                        orphanLoading ||
                        cleaningOrphans ||
                        (removableCount === 0 && over48HoursCount === 0)
                      }
                      onClick={() => setCleanConfirmOpen(true)}
                      className="text-[13px] shrink-0 cursor-pointer h-9 px-3.5 font-medium"
                    >
                      {cleaningOrphans ? "Removing..." : "Remove now"}
                    </Button>
                  </div>

                  <div className="text-[13px] text-text-secondary space-y-2.5">
                    {orphanLoading && !orphanScanned ? (
                      <span>Scanning unfinished uploads...</span>
                    ) : removableCount === 0 && over48HoursCount === 0 ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium inline-flex items-center gap-1.5">
                        <Icon name="check_circle" size={15} />
                        No unfinished uploads found.
                      </span>
                    ) : (
                      <div className="space-y-2.5">
                        {removableCount > 0 && (
                          <div className="text-text-primary font-medium">
                            {formatBytes(removableBytes)} of unfinished uploads (
                            {removableCount} piece
                            {removableCount === 1 ? "" : "s"})
                          </div>
                        )}

                        {cleaningOrphans && cleanupProgress && (
                          <div className="space-y-1.5 p-3 rounded-xl bg-page border border-divider">
                            <div className="flex justify-between text-xs font-medium text-text-primary">
                              <span>Deleting pieces from Telegram...</span>
                              <span className="tabular-nums">
                                {cleanupProgress.deleted} /{" "}
                                {cleanupProgress.total}
                              </span>
                            </div>
                            <div className="w-full bg-divider/40 rounded-full h-1.5 overflow-hidden">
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
                          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[13px] space-y-2">
                            <div className="text-amber-700 dark:text-amber-400 font-medium flex items-center gap-1.5">
                              <Icon name="warning" size={15} />
                              <span>
                                {over48HoursCount} piece
                                {over48HoursCount === 1 ? "" : "s"} (
                                {formatBytes(over48HoursBytes)}) older than 48
                                hours.
                              </span>
                            </div>
                            <p className="text-xs text-text-secondary leading-relaxed">
                              Telegram prevents bots from deleting messages
                              older than 48 hours. You can copy the message IDs
                              below to delete manually, or prune records from
                              the database.
                            </p>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {over48HoursMessageIds.length > 0 && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={async () => {
                                    const ok = await copyToClipboard(
                                      over48HoursMessageIds.join(", "),
                                    );
                                    if (ok) {
                                      toast.success(
                                        "Copied Telegram message IDs",
                                      );
                                    } else {
                                      toast.error(
                                        "Failed to copy Telegram message IDs",
                                      );
                                    }
                                  }}
                                  className="text-xs h-8 px-3 font-medium cursor-pointer"
                                >
                                  Copy Message IDs
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setConfirmPruneStaleOpen(true)}
                                className="text-xs h-8 px-3 font-medium cursor-pointer"
                              >
                                Prune database records
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {cleanResult && (
                    <p className="text-[13px] font-medium text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={15} />
                      <span>
                        Removed {cleanResult.deletedCount} piece(s) (
                        {formatBytes(cleanResult.deletedBytes)}) from Telegram.
                      </span>
                    </p>
                  )}
                </section>

                {/* Confirm Dialogs */}
                <Dialog
                  isOpen={cleanConfirmOpen}
                  onClose={() => setCleanConfirmOpen(false)}
                  title="Delete unfinished uploads?"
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
                        {cleaningOrphans ? "Deleting..." : "Delete now"}
                      </Button>
                    </>
                  }
                >
                  <div className="space-y-2 text-sm">
                    <p className="text-text-primary leading-relaxed">
                      {removableCount} unfinished pieces (
                      {formatBytes(removableBytes)}) will be deleted from your
                      Telegram storage.
                    </p>
                  </div>
                </Dialog>

                <Dialog
                  isOpen={confirmPruneStaleOpen}
                  onClose={() => setConfirmPruneStaleOpen(false)}
                  title="Prune stale records?"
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
                        {pruningStale ? "Pruning..." : "Prune records"}
                      </Button>
                    </>
                  }
                >
                  <div className="space-y-2 text-sm">
                    <p className="text-text-primary leading-relaxed">
                      Remove {over48HoursCount} stale record
                      {over48HoursCount === 1 ? "" : "s"} from the database?
                      Telegram bot cannot delete messages after 48 hours.
                    </p>
                  </div>
                </Dialog>
              </div>
            )}

            {/* ========================================================= */}
            {/* TAB 3: PASSPHRASE & SECURITY                              */}
            {/* ========================================================= */}
            {activeTab === "passphrase" && (
              <div className="divide-y divide-divider/60">
                <section className="pb-6 space-y-4">
                  <div>
                    <h3 className="text-[15px] font-medium text-text-primary">
                      Change Master Passphrase
                    </h3>
                    <p className="text-[13px] text-text-secondary mt-0.5 leading-relaxed">
                      Update the passphrase used to unlock your encrypted vault
                      header.
                    </p>
                  </div>

                  {passphraseError && (
                    <div className="p-3 rounded-xl bg-danger/10 border border-danger/25 text-danger text-[13px] flex items-center gap-2">
                      <Icon name="error" size={16} className="shrink-0" />
                      <span>{passphraseError}</span>
                    </div>
                  )}
                  {passphraseSuccess && (
                    <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-[13px] flex items-center gap-2">
                      <Icon name="check_circle" size={16} className="shrink-0" />
                      <span>Passphrase updated successfully!</span>
                    </div>
                  )}

                  <form
                    onSubmit={handleChangePassphrase}
                    className="space-y-3.5 max-w-sm"
                  >
                    <div className="space-y-1.5">
                      <label className="block text-[13px] font-medium text-text-primary">
                        Current Passphrase
                      </label>
                      <input
                        type={showPassphrase ? "text" : "password"}
                        value={currentPassphrase}
                        onChange={(e) => setCurrentPassphrase(e.target.value)}
                        placeholder="Enter current passphrase"
                        className="w-full h-10 bg-page border border-divider rounded-lg px-3.5 text-[13.5px] text-text-primary focus:bg-surface focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 transition-colors"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[13px] font-medium text-text-primary">
                        New Passphrase
                      </label>
                      <div className="relative">
                        <input
                          type={showPassphrase ? "text" : "password"}
                          value={newPassphrase}
                          onChange={(e) => setNewPassphrase(e.target.value)}
                          placeholder="Minimum 14 characters or 5 words"
                          className="w-full h-10 bg-page border border-divider rounded-lg px-3.5 pr-10 text-[13.5px] text-text-primary focus:bg-surface focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 transition-colors"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassphrase(!showPassphrase)}
                          className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-text-secondary hover:text-text-primary focus:outline-none cursor-pointer rounded-md"
                          aria-label={
                            showPassphrase
                              ? "Hide passphrase"
                              : "Show passphrase"
                          }
                        >
                          <Icon
                            name={
                              showPassphrase ? "visibility_off" : "visibility"
                            }
                            size={16}
                          />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[13px] font-medium text-text-primary">
                        Confirm New Passphrase
                      </label>
                      <input
                        type={showPassphrase ? "text" : "password"}
                        value={confirmPassphrase}
                        onChange={(e) => setConfirmPassphrase(e.target.value)}
                        placeholder="Re-type new passphrase"
                        className="w-full h-10 bg-page border border-divider rounded-lg px-3.5 text-[13.5px] text-text-primary focus:bg-surface focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 transition-colors"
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
                            <Icon
                              name="refresh"
                              size={14}
                              className="animate-spin"
                            />
                          ) : undefined
                        }
                        className="h-9 px-4 text-[13px] font-medium cursor-pointer"
                      >
                        {passphraseLoading
                          ? "Updating..."
                          : "Update Passphrase"}
                      </Button>
                    </div>
                  </form>
                </section>

                {/* Encrypted Vault Backup (.tvbackup) Export */}
                <section className="py-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div className="space-y-0.5">
                    <h4 className="text-[15px] font-medium text-text-primary">
                      Encrypted Vault Backup (.tvbackup)
                    </h4>
                    <p className="text-[13px] text-text-secondary leading-relaxed max-w-[46ch]">
                      Export an offline AES-256-GCM encrypted backup of your
                      folder tree, manifests, and Telegram chunk mappings.
                    </p>
                    {recoveryFileManager.getLastDownloadTime() && (
                      <p className="text-xs text-text-secondary pt-1">
                        Last exported:{" "}
                        {new Date(
                          recoveryFileManager.getLastDownloadTime()!,
                        ).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleDownloadTvBackup}
                    disabled={downloadingTvBackup}
                    icon={
                      downloadingTvBackup ? (
                        <Icon
                          name="refresh"
                          size={14}
                          className="animate-spin"
                        />
                      ) : (
                        <Icon name="download" size={14} />
                      )
                    }
                    className="h-9 px-3.5 text-[13px] font-medium cursor-pointer shrink-0"
                  >
                    {downloadingTvBackup
                      ? "Generating Backup..."
                      : "Download .tvbackup file"}
                  </Button>
                </section>

                <section className="pt-6 space-y-1.5">
                  <h4 className="text-[14px] font-medium text-text-primary">
                    Zero-Knowledge Security Architecture
                  </h4>
                  <p className="text-[13px] text-text-secondary leading-relaxed max-w-[54ch]">
                    TeleVault derives encryption keys using PBKDF2 with 600,000
                    rounds of SHA-256 and HKDF-SHA256. Passphrases never leave
                    your local device and cannot be reset if lost.
                  </p>
                </section>
              </div>
            )}

            {/* ========================================================= */}
            {/* TAB 4: DIAGNOSTICS & DOCTOR                               */}
            {/* ========================================================= */}
            {activeTab === "doctor" && (
              <div className="divide-y divide-divider/60">
                {/* Telegram Health */}
                <section className="pb-6 space-y-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Telegram Bot & Storage Health
                      </h3>
                      <p className="text-[13px] text-text-secondary mt-0.5">
                        Bot token, channel admin permissions, and API limits.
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
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer shrink-0"
                    >
                      {loadingDoctor ? "Checking..." : "Re-check"}
                    </Button>
                  </div>

                  {doctorReport && (
                    <div className="rounded-xl border border-divider bg-page divide-y divide-divider/60">
                      {doctorReport.checks.map((chk) => {
                        const isPass = chk.status === "pass";
                        const isWarn = chk.status === "warn";
                        return (
                          <div
                            key={chk.name}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-[13px]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Icon
                                name={
                                  isPass
                                    ? "check_circle"
                                    : isWarn
                                      ? "warning"
                                      : "cancel"
                                }
                                size={16}
                                className={
                                  isPass
                                    ? "text-emerald-500 shrink-0"
                                    : isWarn
                                      ? "text-amber-500 shrink-0"
                                      : "text-danger shrink-0"
                                }
                              />
                              <span className="font-medium text-text-primary capitalize truncate">
                                {chk.name.replace(/_/g, " ")}
                              </span>
                            </div>
                            <span
                              className={`text-xs font-medium shrink-0 ${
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
                </section>

                {/* Database & Vault Stats */}
                <section className="py-6 space-y-3.5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-medium text-text-primary">
                        Vault Database Stats
                      </h3>
                      <p className="text-[13px] text-text-secondary mt-0.5">
                        D1 metadata counts, chunks, and tombstone records.
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRebuildThumbnails}
                      disabled={rebuildingThumbs}
                      icon={
                        rebuildingThumbs ? (
                          <Icon
                            name="refresh"
                            size={14}
                            className="animate-spin"
                          />
                        ) : undefined
                      }
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer shrink-0"
                    >
                      {rebuildingThumbs
                        ? "Rebuilding..."
                        : "Rebuild missing thumbnails"}
                    </Button>
                  </div>

                  {stats && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 rounded-xl border border-divider bg-page divide-y sm:divide-y-0 sm:divide-x divide-divider/60">
                      <div className="px-4 py-3">
                        <span className="text-xs text-text-secondary block">
                          Total Chunks
                        </span>
                        <span className="text-[15px] font-semibold text-text-primary tabular-nums mt-0.5 block">
                          {stats.totalChunks}
                        </span>
                      </div>
                      <div className="px-4 py-3">
                        <span className="text-xs text-text-secondary block">
                          Total Files
                        </span>
                        <span className="text-[15px] font-semibold text-text-primary tabular-nums mt-0.5 block">
                          {stats.itemCount}
                        </span>
                      </div>
                      <div className="px-4 py-3">
                        <span className="text-xs text-text-secondary block">
                          Tombstones
                        </span>
                        <span className="text-[15px] font-semibold text-text-primary tabular-nums mt-0.5 block">
                          {stats.tombstonesCount}
                        </span>
                      </div>
                      <div className="px-4 py-3">
                        <span className="text-xs text-text-secondary block">
                          Total Vault Size
                        </span>
                        <span className="text-[15px] font-semibold text-text-primary tabular-nums mt-0.5 block">
                          {formatBytes(stats.totalBytes)}
                        </span>
                      </div>
                    </div>
                  )}

                  {rebuildProgress && (
                    <p className="text-[13px] text-accent">{rebuildProgress}</p>
                  )}
                  {rebuildResult && (
                    <p className="text-[13px] text-emerald-600 dark:text-emerald-400">
                      {rebuildResult}
                    </p>
                  )}
                </section>

                {/* Snapshots & .tvbackup */}
                <section className="py-6 space-y-3.5">
                  <div>
                    <h3 className="text-[15px] font-medium text-text-primary">
                      Snapshots & Offline Recovery
                    </h3>
                    <p className="text-[13px] text-text-secondary mt-0.5">
                      Save an encrypted cloud snapshot to Telegram or export a
                      .tvbackup file.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleCreateSnapshot}
                      disabled={snapshotLoading}
                      icon={
                        snapshotLoading ? (
                          <Icon
                            name="refresh"
                            size={14}
                            className="animate-spin"
                          />
                        ) : undefined
                      }
                      className="h-9 px-4 text-[13px] font-medium cursor-pointer"
                    >
                      {snapshotLoading ? "Creating..." : "Create snapshot now"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleDownloadTvBackup}
                      disabled={downloadingTvBackup}
                      icon={<Icon name="download" size={14} />}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer"
                    >
                      {downloadingTvBackup
                        ? "Generating..."
                        : "Download .tvbackup file"}
                    </Button>
                  </div>
                  {snapshotSuccess && (
                    <p className="text-[13px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                      <Icon name="check_circle" size={15} />
                      Snapshot manifest pinned to Telegram channel!
                    </p>
                  )}
                </section>

                {/* Cryptographic Self-Tests */}
                <section className="py-6 space-y-3.5">
                  <div>
                    <h3 className="text-[15px] font-medium text-text-primary">
                      Cryptographic Self-Tests & Integrity
                    </h3>
                    <p className="text-[13px] text-text-secondary mt-0.5">
                      Verify WebCrypto RFC 5869 HKDF-SHA256, NIST SP 800-38D
                      AES-GCM, and CSPRNG.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleVerifyIntegrity}
                      disabled={verifyingIntegrity}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer"
                    >
                      {verifyingIntegrity
                        ? "Verifying..."
                        : "Verify library integrity"}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRunSelfTest}
                      disabled={runningSelfTest}
                      className="h-9 px-3.5 text-[13px] font-medium cursor-pointer"
                    >
                      {runningSelfTest ? "Testing..." : "Run crypto self-tests"}
                    </Button>
                  </div>

                  {selfTestResult && (
                    <div className="p-3 rounded-xl bg-page border border-divider text-[13px]">
                      {selfTestResult.passed ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                          ✓ All {selfTestResult.testsRun} RFC 5869 & NIST crypto
                          tests passed!
                        </span>
                      ) : (
                        <span className="text-danger font-medium">
                          ✕ Crypto test failure:{" "}
                          {selfTestResult.details.join(", ")}
                        </span>
                      )}
                    </div>
                  )}
                </section>

                {/* Cloudflare Budget & Plan */}
                <section className="pt-6 space-y-3.5">
                  <div>
                    <h3 className="text-[15px] font-medium text-text-primary">
                      Cloudflare Plan & Daily Budget
                    </h3>
                    <p className="text-[13px] text-text-secondary mt-0.5">
                      Keep API requests within your Cloudflare quota limits.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        budgetGuard.setPlan("free");
                        setPlanState("free");
                      }}
                      className={`h-9 px-3.5 rounded-lg border text-[13px] transition-colors cursor-pointer ${
                        plan === "free"
                          ? "border-accent bg-selected text-text-on-selected font-semibold"
                          : "border-divider bg-surface text-text-secondary font-medium hover:bg-hover hover:text-text-primary"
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
                      className={`h-9 px-3.5 rounded-lg border text-[13px] transition-colors cursor-pointer ${
                        plan === "paid"
                          ? "border-accent bg-selected text-text-on-selected font-semibold"
                          : "border-divider bg-surface text-text-secondary font-medium hover:bg-hover hover:text-text-primary"
                      }`}
                    >
                      Workers Paid (10M requests / month)
                    </button>
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
