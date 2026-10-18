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
} from "@televault/crypto";
import { api, ApiStatsResponse, ApiDoctorResponse } from "../api";
import { idb } from "../db";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
import { Dialog } from "./ui/Dialog";
import { formatBytes } from "../utils/folderTree";
import { getFileTypeMeta } from "../utils/fileType";
import { processMediaFile } from "../upload/media";
import {
  verifyLibraryIntegrity,
  IntegrityResult,
  runCryptoSelfTests,
  CryptoSelfTestResult,
} from "../utils/integrity";
import { budgetGuard, CloudflarePlan } from "../utils/budgetGuard";
import { snapshotRehearsalManager } from "../utils/snapshotRehearsal";
import { recoveryFileManager } from "../utils/recoveryFile";
import { sampleDownloadTestManager } from "../utils/sampleDownloadTest";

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
  onOpenCheckFiles?: () => void;
  onOpenReadyToWipe?: () => void;
  latestCheckResult?: any;
  initialTab?: SettingsTab;
}

export type SettingsTab =
  | "general"
  | "wipe_check"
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
  onOpenCheckFiles,
  onOpenReadyToWipe,
  latestCheckResult,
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

  // Part D: Orphan cleanup state with 36-hour rule and includePaused36h toggle
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanScanned, setOrphanScanned] = useState(false);
  const [includePaused36h, setIncludePaused36h] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [orphanSizeBytes, setOrphanSizeBytes] = useState(0);
  const [over48HoursCount, setOver48HoursCount] = useState(0);
  const [orphanList, setOrphanList] = useState<
    Array<{
      uploadId: string;
      fileName: string;
      chunkCount: number;
      sizeBytes: number;
      createdAt: number;
      lastSeenAt: number;
      isOver48Hours: boolean;
    }>
  >([]);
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
    if (isAdvancedOpen) {
      loadDoctor();
      handleScanOrphans();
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

  // Sample Download Test state & handler
  const [runningSampleTest, setRunningSampleTest] = useState(false);
  const [sampleTestResult, setSampleTestResult] = useState<any | null>(null);

  const handleRunSampleDownloadTest = async () => {
    setRunningSampleTest(true);
    setSampleTestResult(null);
    try {
      const items = allItems || [];
      const result = await sampleDownloadTestManager.runSampleTest(items, masterKey);
      setSampleTestResult(result);
    } catch (err: any) {
      setSampleTestResult({ passed: false, error: err.message || String(err) });
    } finally {
      setRunningSampleTest(false);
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

  // Orphan cleanup handlers (Part D)
  const handleScanOrphans = async (overrideIncludePaused = includePaused36h) => {
    setOrphanLoading(true);
    setCleanResult(null);
    try {
      const res = await api.getOrphanUploads([], overrideIncludePaused);
      if (res.ok) {
        setOrphanCount(res.orphanCount);
        setOrphanSizeBytes(res.orphanSizeBytes);
        setOver48HoursCount(res.over48HoursCount);
        setOrphanList(res.orphans || []);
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
    try {
      const res = await api.cleanupOrphanUploads([], includePaused36h);
      if (res.ok) {
        setCleanResult(res);
        setCleanConfirmOpen(false);
        handleScanOrphans();
        loadStats();
      } else {
        alert(res.notice || "Cleanup encountered an error.");
      }
    } catch (err: any) {
      alert(`Cleanup failed: ${err.message || String(err)}`);
    } finally {
      setCleaningOrphans(false);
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

  // Safety checks calculation for "Ready to wipe"
  const lastUploadTime = (allItems || []).reduce((max, i) => {
    const t = i.uploadedAt ? new Date(i.uploadedAt).getTime() : 0;
    return Math.max(max, t);
  }, 0);

  const check1Passed = Boolean(
    latestCheckResult &&
      latestCheckResult.totalFiles > 0 &&
      latestCheckResult.verifiedCount === latestCheckResult.totalFiles,
  );
  const rehearsal = snapshotRehearsalManager.getLastRehearsal();
  const check2Passed = Boolean(
    rehearsal &&
      rehearsal.passed &&
      (rehearsal.timestamp
        ? new Date(rehearsal.timestamp).getTime() >= lastUploadTime
        : false),
  );
  const lastRecoveryDownload = recoveryFileManager.getLastDownloadTime();
  const check3Passed = Boolean(
    lastRecoveryDownload && lastRecoveryDownload >= lastUploadTime,
  );
  const sampleTest = sampleDownloadTestManager.getLastTestResult();
  const check5Passed = Boolean(
    sampleTest &&
      sampleTest.passed &&
      sampleTest.testedItems &&
      sampleTest.testedItems.length > 0 &&
      (sampleTest.timestamp
        ? new Date(sampleTest.timestamp).getTime() >= lastUploadTime
        : false),
  );

  const hasFiles = Boolean(allItems && allItems.length > 0);
  const isWipeReady =
    hasFiles && check1Passed && check2Passed && check3Passed && check5Passed;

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
        const meta = getFileTypeMeta(item.name, item.mime);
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
                      Verify vault file integrity and test downloading random file samples.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRunSampleDownloadTest}
                      disabled={runningSampleTest}
                      icon={
                        runningSampleTest ? (
                          <Icon name="refresh" size={14} className="animate-spin" />
                        ) : (
                          <Icon name="download" size={14} />
                        )
                      }
                      className="h-9 px-4 text-xs font-medium cursor-pointer"
                    >
                      {runningSampleTest ? "Testing..." : "Test sample file download"}
                    </Button>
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

                  {sampleTestResult && (
                    <div className="p-3 rounded-xl bg-surface-secondary border border-divider/20 text-xs">
                      {sampleTestResult.passed ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                          ✓ Sample download test passed! Tested {sampleTestResult.testedItems?.length || 0} random files byte-for-byte.
                        </span>
                      ) : (
                        <span className="text-danger font-medium">
                          ✕ Sample test failed: {sampleTestResult.error}
                        </span>
                      )}
                    </div>
                  )}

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

                {/* ADVANCED 6: BEFORE RESETTING YOUR PHONE */}
                <div className="pt-6 space-y-5">
                  <div>
                    <h3 className="text-sm font-semibold text-text-primary">
                      Before resetting your phone
                    </h3>
                    <p className="text-xs text-text-secondary mt-0.5">
                      Verify your files and backup keys before resetting or wiping your phone.
                    </p>
                  </div>

                  <div className="grid gap-3.5 sm:grid-cols-2">
                    {/* Check my files */}
                    <div className="p-4 rounded-2xl border border-divider/30 bg-surface flex flex-col justify-between space-y-3">
                      <div>
                        <h5 className="text-xs font-semibold text-text-primary">
                          Check my files
                        </h5>
                        <p className="text-[11px] text-text-secondary mt-0.5 leading-relaxed">
                          Compare your phone library against the vault to verify no files were missed.
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onClose();
                          onOpenCheckFiles?.();
                        }}
                        className="w-full text-xs font-medium cursor-pointer"
                      >
                        <Icon
                          name="check_circle"
                          size={15}
                          className="mr-1.5 text-emerald-500"
                        />
                        Check my files
                      </Button>
                    </div>

                    {/* Ready to wipe */}
                    <div className="p-4 rounded-2xl border border-divider/30 bg-surface flex flex-col justify-between space-y-3">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <h5 className="text-xs font-semibold text-text-primary">
                            Ready to wipe?
                          </h5>
                          {/* CRITICAL FIX: whitespace-nowrap shrink-0 prevents badge text wrapping */}
                          {isWipeReady ? (
                            <span className="whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              Ready to wipe
                            </span>
                          ) : (
                            <span className="whitespace-nowrap shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                              Not ready yet
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-text-secondary mt-0.5 leading-relaxed">
                          Verify files, restore keys, and downloads before phone wipe.
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onClose();
                          onOpenReadyToWipe?.();
                        }}
                        className="w-full text-xs font-medium cursor-pointer"
                      >
                        <Icon
                          name="security"
                          size={15}
                          className="mr-1.5 text-amber-500"
                        />
                        Ready to wipe checklist
                      </Button>
                    </div>
                  </div>

                  {/* Clean up unfinished uploads (Part D) */}
                  <div className="p-4 sm:p-5 rounded-2xl border border-divider/30 bg-surface space-y-3.5">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div>
                        <h5 className="text-xs font-semibold text-text-primary">
                          Clean up unfinished uploads
                        </h5>
                        <p className="text-[11px] text-text-secondary mt-0.5 leading-relaxed">
                          Clean up leftover pieces from cancelled or interrupted uploads.
                        </p>
                        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1 font-medium">
                          Clean up within 2 days, or Telegram won't let us remove them.
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={orphanLoading || cleaningOrphans}
                        onClick={() => handleScanOrphans(includePaused36h)}
                        className="text-xs shrink-0 cursor-pointer h-9 px-3.5"
                      >
                        {orphanLoading ? "Scanning..." : "Scan leftovers"}
                      </Button>
                    </div>

                    {/* Part D.3 Option: Also include uploads paused in last 36 hours */}
                    <label className="flex items-center gap-2 pt-1 text-xs text-text-primary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includePaused36h}
                        onChange={(e) => {
                          const val = e.target.checked;
                          setIncludePaused36h(val);
                          handleScanOrphans(val);
                        }}
                        className="rounded border-divider/60 accent-accent cursor-pointer"
                      />
                      <span>Also include uploads paused in the last 36 hours</span>
                    </label>

                    {/* Scan results */}
                    {orphanScanned && (
                      <div className="pt-2 border-t border-divider/20 space-y-3">
                        {orphanCount === 0 ? (
                          <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                            <Icon name="check_circle" size={16} />
                            <span>No unfinished upload pieces found.</span>
                          </div>
                        ) : (
                          <div className="space-y-3">
                            <div className="text-xs font-medium text-text-primary">
                              Found <span className="text-accent font-bold">{orphanCount}</span> piece(s) ({formatBytes(orphanSizeBytes)}) to clean up.
                            </div>

                            {/* Table of leftover files */}
                            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                              {orphanList.map((item) => (
                                <div
                                  key={item.uploadId}
                                  className="p-2.5 rounded-xl bg-surface-secondary border border-divider/20 flex items-center justify-between text-xs"
                                >
                                  <div className="min-w-0 pr-2">
                                    <div className="font-medium text-text-primary truncate">
                                      {item.fileName}
                                    </div>
                                    <div className="text-[11px] text-text-secondary mt-0.5">
                                      {formatBytes(item.sizeBytes)} • Last active {Math.max(1, Math.round((Date.now() - (item.lastSeenAt || item.createdAt)) / 3600000))}h ago
                                    </div>
                                  </div>
                                  {item.isOver48Hours && (
                                    <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                                      &gt;48h
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>

                            <Button
                              size="sm"
                              variant="danger"
                              disabled={cleaningOrphans}
                              onClick={() => setCleanConfirmOpen(true)}
                              className="text-xs font-medium cursor-pointer h-9 px-4"
                            >
                              Delete {orphanCount} unfinished piece(s) ({formatBytes(orphanSizeBytes)})
                            </Button>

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
                                  {orphanCount} unfinished {orphanCount === 1 ? "piece" : "pieces"} ({formatBytes(orphanSizeBytes)}) will be deleted forever.
                                </p>
                                <p className="text-xs text-text-secondary/80">
                                  This can't be undone.
                                </p>
                              </div>
                            </Dialog>
                          </div>
                        )}
                      </div>
                    )}

                    {cleanResult && (
                      <div className="p-3 rounded-xl bg-surface-secondary border border-divider/30 text-xs space-y-1">
                        <div className="font-semibold text-text-primary flex items-center gap-1.5">
                          <Icon name="check_circle" size={15} className="text-emerald-500" />
                          <span>Removed {cleanResult.deletedCount} piece(s) ({formatBytes(cleanResult.deletedBytes)}) from Telegram.</span>
                        </div>
                        {cleanResult.failedCount > 0 && (
                          <div className="text-danger pt-1 text-[11px]">
                            {cleanResult.failedCount} piece(s) could not be removed (exceeded 48h limit).
                          </div>
                        )}
                      </div>
                    )}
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
