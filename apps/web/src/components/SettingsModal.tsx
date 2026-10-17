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
import { Icon, IconName } from "./ui/Icon";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";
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

type SettingsTab =
  "general" | "wipe_check" | "doctor" | "storage" | "passphrase";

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
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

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

  // Orphan cleanup state
  const [orphanLoading, setOrphanLoading] = useState(false);
  const [orphanScanned, setOrphanScanned] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [orphanSizeBytes, setOrphanSizeBytes] = useState(0);
  const [over48HoursCount, setOver48HoursCount] = useState(0);
  const [orphanList, setOrphanList] = useState<Array<{
    uploadId: string;
    fileName: string;
    chunkCount: number;
    sizeBytes: number;
    createdAt: number;
    lastSeenAt: number;
    isOver48Hours: boolean;
  }>>([]);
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
    if (activeTab === "storage") loadStats();
    if (activeTab === "doctor") loadDoctor();
    if (activeTab === "wipe_check") handleScanOrphans();
  }, [activeTab]);

  const handleCreateSnapshot = async () => {
    setSnapshotLoading(true);
    setSnapshotSuccess(false);
    try {
      await api.createSnapshot();
      setSnapshotSuccess(true);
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

      // Query existing thumbs in batches of 50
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
        } catch (itemErr) {
          console.warn(
            `Failed to rebuild thumbnail for ${item.name}:`,
            itemErr,
          );
        }
      }

      setRebuildResult(
        `Successfully rebuilt ${rebuiltCount} of ${missing.length} missing thumbnail(s)!`,
      );
    } catch (err: any) {
      setRebuildResult(`Thumbnail rebuild error: ${err?.message || "Failed"}`);
    } finally {
      setRebuildingThumbs(false);
      setRebuildProgress(null);
    }
  };

  // Verify integrity state & handler (Section 10.3 / 3.2)
  const [verifyingIntegrity, setVerifyingIntegrity] = useState(false);
  const [integrityMode, setIntegrityMode] = useState<"sample" | "all">(
    "sample",
  );
  const integrityAbortRef = React.useRef<AbortController | null>(null);
  const [integrityProgress, setIntegrityProgress] = useState<{
    checked: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [integrityResult, setIntegrityResult] =
    useState<IntegrityResult | null>(null);

  // Separate Crypto Self-Test (KAT)
  const [runningSelfTest, setRunningSelfTest] = useState(false);
  const [selfTestResult, setSelfTestResult] =
    useState<CryptoSelfTestResult | null>(null);

  const handleRunSelfTest = async () => {
    setRunningSelfTest(true);
    try {
      const res = await runCryptoSelfTests();
      setSelfTestResult(res);
    } finally {
      setRunningSelfTest(false);
    }
  };

  const handleCancelIntegrity = () => {
    integrityAbortRef.current?.abort();
  };

  const handleVerifyIntegrity = async () => {
    setVerifyingIntegrity(true);
    setIntegrityResult(null);
    setIntegrityProgress(null);
    const controller = new AbortController();
    integrityAbortRef.current = controller;

    try {
      const items = allItems || [];
      if (items.length === 0) {
        setIntegrityResult({
          totalChecked: 0,
          cleanCount: 0,
          corruptCount: 0,
          issues: [],
        });
        return;
      }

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
      const report = await verifyLibraryIntegrity(items, {
        mode: integrityMode,
        masterKey,
        thumbKey: effectiveThumbKey,
        thumbsMap,
        signal: controller.signal,
        onProgress: (checked, total, currentName) => {
          setIntegrityProgress({ checked, total, currentName });
        },
      });
      setIntegrityResult(report);
    } catch (err: any) {
      console.error("Integrity check error:", err);
    } finally {
      setVerifyingIntegrity(false);
      integrityAbortRef.current = null;
    }
  };

  const handleClearRememberedKey = async () => {
    await idb.clearRememberedKey();
    setClearedDeviceFeedback(true);
    setTimeout(() => setClearedDeviceFeedback(false), 3000);
  };

  const handleScanOrphans = async () => {
    setOrphanLoading(true);
    setCleanResult(null);
    try {
      const jobs = await idb.getUploadJobs().catch(() => []);
      const excludeIds = jobs
        .filter((j) => j.status !== "verified" && j.status !== "ignored")
        .map((j) => j.id);
      const res = await api.getOrphanUploads(excludeIds);
      setOrphanCount(res.orphanCount);
      setOrphanSizeBytes(res.orphanSizeBytes);
      setOver48HoursCount(res.over48HoursCount);
      setOrphanList(res.orphans || []);
      setOrphanScanned(true);
    } catch {
      setOrphanScanned(true);
    } finally {
      setOrphanLoading(false);
    }
  };

  const handleExecuteCleanup = async () => {
    setCleaningOrphans(true);
    try {
      const jobs = await idb.getUploadJobs().catch(() => []);
      const excludeIds = jobs
        .filter((j) => j.status !== "verified" && j.status !== "ignored")
        .map((j) => j.id);
      const res = await api.cleanupOrphanUploads(excludeIds);
      setCleanResult(res);
      setCleanConfirmOpen(false);
      const updated = await api.getOrphanUploads(excludeIds);
      setOrphanCount(updated.orphanCount);
      setOrphanSizeBytes(updated.orphanSizeBytes);
      setOver48HoursCount(updated.over48HoursCount);
      setOrphanList(updated.orphans || []);
    } catch (err: any) {
      setCleanResult({
        deletedCount: 0,
        deletedBytes: 0,
        failedCount: 1,
        failedList: [{ messageId: 0, error: err.message, over48Hours: false }],
        notice: "Cleanup failed to complete",
      });
      setCleanConfirmOpen(false);
    } finally {
      setCleaningOrphans(false);
    }
  };

  const handleChangePassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    setPassphraseError(null);
    setPassphraseSuccess(false);

    if (!currentPassphrase) {
      setPassphraseError("Current passphrase is required.");
      return;
    }
    if (
      newPassphrase.length < 14 &&
      newPassphrase.trim().split(/\s+/).length < 5
    ) {
      setPassphraseError(
        "Passphrase must be at least 14 characters or 5 words.",
      );
      return;
    }
    if (newPassphrase !== confirmPassphrase) {
      setPassphraseError("Passphrases do not match.");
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
    } catch (err: any) {
      setPassphraseError(err.message || "Failed to change passphrase");
    } finally {
      setPassphraseLoading(false);
    }
  };

  const rehearsal = snapshotRehearsalManager.getLastRehearsal();
  const sampleTest = sampleDownloadTestManager.getLastTestResult();
  const lastRecoveryDownload = recoveryFileManager.getLastDownloadTime();

  const lastUploadTime =
    allItems && allItems.length > 0
      ? Math.max(
          ...allItems.map((i) =>
            i.uploadedAt ? new Date(i.uploadedAt).getTime() : 0,
          ),
        )
      : 0;

  const check1Passed = Boolean(
    latestCheckResult &&
    latestCheckResult.items &&
    latestCheckResult.items.length > 0 &&
    latestCheckResult.items.every((r: any) => r.status === "verified"),
  );
  const check2Passed = Boolean(
    rehearsal &&
    rehearsal.passed &&
    (rehearsal.timestamp
      ? new Date(rehearsal.timestamp).getTime() >= lastUploadTime
      : false),
  );
  const check3Passed = Boolean(
    lastRecoveryDownload && lastRecoveryDownload >= lastUploadTime,
  );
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

  const navItems: Array<{ id: SettingsTab; label: string; icon: IconName }> = [
    { id: "general", label: "General & Security", icon: "tune" },
    {
      id: "wipe_check",
      label: "Before resetting your phone",
      icon: "security",
    },
    { id: "doctor", label: "Telegram Health", icon: "shield" },
    { id: "storage", label: "Storage & Backup", icon: "cloud_done" },
    { id: "passphrase", label: "Change Passphrase", icon: "lock" },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-dialog-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/40 backdrop-blur-[2px] animate-in fade-in duration-150 select-none"
    >
      <div className="w-full max-w-3xl bg-surface border border-divider/40 rounded-[28px] shadow-[0_24px_48px_rgba(0,0,0,0.18)] flex flex-col h-[580px] max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-150 text-text-primary">
        {/* Header - Google Drive Modal Bar */}
        <div className="flex items-center justify-between h-16 px-6 sm:px-7 border-b border-divider/30 shrink-0">
          <h2
            id="settings-dialog-title"
            className="text-[22px] font-normal tracking-tight text-text-primary"
          >
            Vault Settings
          </h2>
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              size="sm"
              onClick={onClose}
              className="px-5 font-medium rounded-full cursor-pointer"
            >
              Done
            </Button>
            <IconButton size="sm" aria-label="Close settings" onClick={onClose}>
              <Icon name="close" size={18} />
            </IconButton>
          </div>
        </div>

        {/* Main Responsive Container */}
        <div className="flex flex-col sm:flex-row flex-1 min-h-0 overflow-hidden">
          {/* Responsive Nav: horizontal pills on mobile, vertical sidebar on desktop */}
          <nav
            aria-label="Settings categories"
            className="flex sm:flex-col shrink-0 border-b sm:border-b-0 sm:border-r border-divider/30 p-2 sm:p-3 bg-[#F8FAFD]/40 dark:bg-[#161718]/40 gap-1 sm:w-56 overflow-x-auto sm:overflow-x-visible scrollbar-none"
          >
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center gap-2 sm:gap-3 px-3.5 sm:px-4 py-1.5 sm:py-2.5 rounded-full text-xs sm:text-[13px] font-medium whitespace-nowrap transition-colors cursor-pointer text-left ${
                    isActive
                      ? "bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                      : "text-text-secondary hover:text-text-primary hover:bg-[#1F1F1F]/[0.05] dark:hover:bg-[#E3E3E3]/[0.06]"
                  }`}
                >
                  <Icon
                    name={item.icon}
                    size={17}
                    className={
                      isActive
                        ? "text-[#001D35] dark:text-[#C2E7FF] shrink-0"
                        : "text-text-secondary shrink-0"
                    }
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Content Pane */}
          <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-8 space-y-7 divide-y divide-divider/25 text-sm">
            {/* TAB 1: GENERAL & SECURITY */}
            {activeTab === "general" && (
              <>
                {/* 1. Appearance Row */}
                {onSetTheme && (
                  <div className="pt-0 space-y-3">
                    <div>
                      <h3 className="text-[14px] font-medium text-text-primary">
                        Appearance
                      </h3>
                      <p className="text-[12px] text-text-secondary mt-0.5">
                        Choose light, dark, or follow device system settings
                      </p>
                    </div>
                    <div className="inline-flex p-1 bg-[#F0F4F9] dark:bg-[#282A2C] rounded-full border border-divider/30 gap-1">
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
                          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                            theme === t.id
                              ? "bg-surface text-text-primary font-semibold shadow-xs"
                              : "text-text-secondary hover:text-text-primary"
                          }`}
                        >
                          <Icon name={t.icon} size={14} />
                          <span>{t.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 2. Inactivity Auto-Lock Row */}
                <div className="pt-5 space-y-3">
                  <div>
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Auto-Lock Inactivity Timer
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Automatically purges decrypted master keys from browser
                      memory after inactivity
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {[5, 15, 30, 60].map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => onSetAutoLockMinutes(mins)}
                        className={`h-9 px-4 rounded-full border text-[13px] font-medium transition-all cursor-pointer ${
                          autoLockMinutes === mins
                            ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                            : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                        }`}
                      >
                        {mins} minutes
                      </button>
                    ))}
                  </div>
                </div>

                {/* 3. Remembered Device Row */}
                <div className="pt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Remembered device
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Vault master key is cached in browser secure storage for
                      seamless unlock on this device
                    </p>
                    {clearedDeviceFeedback && (
                      <p className="text-[11.5px] text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1 animate-in fade-in">
                        <Icon name="check_circle" size={13} />
                        Remembered device key cleared. Future sessions will
                        require passphrase.
                      </p>
                    )}
                  </div>
                  <div className="shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleClearRememberedKey}
                      className="text-xs font-medium cursor-pointer"
                    >
                      Clear Remembered Device
                    </Button>
                  </div>
                </div>

                {/* 4. Active Session Row */}
                <div className="pt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Active session
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Lock your vault immediately or end current session
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={onLock}
                      icon={<Icon name="lock" size={15} />}
                      className="text-xs font-medium cursor-pointer"
                    >
                      Lock Vault Now
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={onLogout}
                      icon={<Icon name="logout" size={15} />}
                      className="text-xs font-medium cursor-pointer"
                    >
                      Log Out
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* TAB: BEFORE RESETTING YOUR PHONE */}
            {activeTab === "wipe_check" && (
              <div className="pt-0 space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-text-primary tracking-tight">
                    Before resetting your phone
                  </h3>
                  <p className="text-xs text-text-secondary mt-1 max-w-xl leading-relaxed">
                    Verify that all your photos, videos, and files are safely
                    backed up and verified in your private cloud before wiping
                    or switching your phone.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 pt-2">
                  {/* Step 1: Check my files */}
                  <div className="p-4 rounded-2xl border border-divider/30 bg-surface flex flex-col justify-between space-y-3">
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-accent/10 text-accent flex items-center justify-center text-xs font-bold shrink-0">
                          1
                        </span>
                        <h4 className="text-sm font-semibold text-text-primary">
                          Check my files
                        </h4>
                      </div>
                      <p className="text-xs text-text-secondary leading-relaxed">
                        Compare your phone's photo library or local folder
                        against the vault to prove zero files were missed during
                        migration.
                      </p>
                      <div className="text-[11px] font-medium text-text-secondary pt-1">
                        {latestCheckResult ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            Last check: {latestCheckResult.totalFiles} files
                            scanned, {latestCheckResult.verifiedCount} verified.
                          </span>
                        ) : (
                          <span>Status: Not run yet</span>
                        )}
                      </div>
                    </div>
                    <div>
                      <Button
                        size="sm"
                        variant="outline"
                        title="Check my files"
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
                  </div>

                  {/* Step 2: Ready to wipe? */}
                  <div className="p-4 rounded-2xl border border-divider/30 bg-surface flex flex-col justify-between space-y-3">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center text-xs font-bold shrink-0">
                            2
                          </span>
                          <h4 className="text-sm font-semibold text-text-primary">
                            Ready to wipe?
                          </h4>
                        </div>
                        {isWipeReady ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                            Ready to wipe
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                            Not ready yet
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-text-secondary leading-relaxed">
                        Strict 5-point checklist verifying folder completeness,
                        disaster recovery restore rehearsal, offline recovery
                        keys, and sample file downloads.
                      </p>
                      <div className="text-[11px] font-medium text-text-secondary pt-1">
                        {isWipeReady ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            All 5 safety proofs passed.
                          </span>
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400">
                            {hasFiles
                              ? "Checks incomplete: open checklist to run proofs."
                              : "Vault has 0 files: upload files first."}
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <Button
                        size="sm"
                        variant="outline"
                        title="Ready to wipe?"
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
                        Ready to wipe?
                      </Button>
                    </div>
                  </div>
                </div>

                {/* Step 3: Clean up unfinished uploads */}
                <div className="p-4 rounded-2xl border border-divider/30 bg-surface space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="w-6 h-6 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center text-xs font-bold shrink-0">
                          3
                        </span>
                        <h4 className="text-sm font-semibold text-text-primary">
                          Clean up unfinished uploads
                        </h4>
                      </div>
                      <p className="text-xs text-text-secondary leading-relaxed max-w-xl">
                        Find and remove leftover pieces from uploads that were interrupted, cancelled, or closed before finishing. Only pieces older than 1 hour are cleaned up — active uploads are never touched.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={orphanLoading || cleaningOrphans}
                      onClick={handleScanOrphans}
                      className="text-xs shrink-0 cursor-pointer"
                    >
                      {orphanLoading ? (
                        <>
                          <Icon name="refresh" size={14} className="animate-spin mr-1.5" />
                          Scanning...
                        </>
                      ) : (
                        <>
                          <Icon name="refresh" size={14} className="mr-1.5" />
                          Scan now
                        </>
                      )}
                    </Button>
                  </div>

                  {/* Results / Status */}
                  {orphanScanned && (
                    <div className="pt-2 border-t border-divider/20 space-y-3">
                      {orphanCount === 0 ? (
                        <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                          <Icon name="check_circle" size={16} />
                          <span>No unfinished upload pieces found. Telegram is clean.</span>
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          <div className="text-xs text-text-primary font-medium">
                            Found <span className="text-accent font-bold">{orphanCount}</span> unfinished piece(s) (~{formatBytes(orphanSizeBytes)}) older than 1 hour.
                          </div>

                          {over48HoursCount > 0 && (
                            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs leading-relaxed flex items-start gap-2">
                              <Icon name="warning" size={16} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                              <div>
                                <strong>Telegram Bot API limitation:</strong> {over48HoursCount} piece(s) were uploaded more than 48 hours ago. Under official Telegram rules, bots cannot delete messages older than 48 hours. Any piece rejected by Telegram will be listed with its message ID.
                              </div>
                            </div>
                          )}

                          {/* List what will be deleted: file name, count, size, abandoned age */}
                          {orphanList.length > 0 && (
                            <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                              {orphanList.map((item) => (
                                <div
                                  key={item.uploadId}
                                  className="p-2.5 rounded-xl bg-surface-secondary/50 border border-divider/20 flex items-center justify-between text-xs"
                                >
                                  <div className="min-w-0 pr-2">
                                    <div className="font-medium text-text-primary truncate">
                                      {item.fileName}
                                    </div>
                                    <div className="text-[11px] text-text-secondary mt-0.5">
                                      {item.chunkCount} piece{item.chunkCount === 1 ? "" : "s"} • {formatBytes(item.sizeBytes)} • Abandoned {Math.max(1, Math.round((Date.now() - (item.lastSeenAt || item.createdAt)) / 3600000))}h ago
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
                          )}

                          {!cleanConfirmOpen ? (
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={cleaningOrphans}
                              onClick={() => setCleanConfirmOpen(true)}
                              className="text-xs font-medium cursor-pointer"
                            >
                              <Icon name="delete_forever" size={15} className="mr-1.5" />
                              Clean up {orphanCount} unfinished pieces ({formatBytes(orphanSizeBytes)})
                            </Button>
                          ) : (
                            <div className="p-3 rounded-xl bg-danger/10 border border-danger/30 space-y-2.5">
                              <div className="text-xs font-semibold text-danger">
                                Confirm: delete {orphanCount} recorded piece(s) across {orphanList.length} abandoned upload(s) from Telegram and D1?
                              </div>
                              <div className="flex items-center gap-2">
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={cleaningOrphans}
                                  onClick={handleExecuteCleanup}
                                  className="text-xs font-semibold cursor-pointer"
                                >
                                  {cleaningOrphans ? "Deleting from Telegram..." : "Yes, delete them now"}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={cleaningOrphans}
                                  onClick={() => setCleanConfirmOpen(false)}
                                  className="text-xs cursor-pointer"
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {cleanResult && (
                    <div className="p-3 rounded-xl bg-surface-secondary border border-divider/30 text-xs space-y-1.5">
                      <div className="font-semibold text-text-primary flex items-center gap-2">
                        <Icon name="check_circle" size={16} className="text-emerald-500" />
                        <span>Cleanup complete: {cleanResult.deletedCount} piece(s) ({formatBytes(cleanResult.deletedBytes)}) removed from Telegram.</span>
                      </div>
                      {cleanResult.failedCount > 0 && (
                        <div className="text-danger pt-1 space-y-1">
                          <div>{cleanResult.failedCount} piece(s) could not be deleted from Telegram:</div>
                          <div className="font-mono text-[11px] bg-black/10 dark:bg-white/10 p-2 rounded max-h-24 overflow-y-auto">
                            {cleanResult.failedList.map((f, i) => (
                              <div key={i}>
                                Message #{f.messageId}: {f.error} {f.over48Hours ? "(Sent >48h ago)" : ""}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: TELEGRAM HEALTH */}
            {activeTab === "doctor" && (
              <div className="pt-0 space-y-4">
                <div className="flex items-center justify-between pb-1">
                  <div>
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Telegram Diagnostics
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5">
                      Automated security checks for Telegram bot and private
                      storage channel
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
                    className="text-xs font-medium cursor-pointer"
                  >
                    Re-check
                  </Button>
                </div>

                {loadingDoctor ? (
                  <div className="py-12 text-center text-text-secondary space-y-2">
                    <Icon
                      name="refresh"
                      size={24}
                      className="animate-spin mx-auto text-accent"
                    />
                    <p className="text-xs">
                      Running diagnostics against Telegram channel...
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-divider/25 rounded-2xl border border-divider/40 overflow-hidden bg-surface">
                    {doctorReport?.checks.map((chk) => {
                      const isPass = chk.status === "pass";
                      const isWarn = chk.status === "warn";
                      return (
                        <div
                          key={chk.name}
                          className="p-3.5 flex items-start gap-3 text-xs transition-colors hover:bg-hover/40"
                        >
                          <div className="mt-0.5 shrink-0">
                            {isPass ? (
                              <Icon
                                name="check_circle"
                                size={17}
                                className="text-emerald-500"
                              />
                            ) : isWarn ? (
                              <Icon
                                name="warning"
                                size={17}
                                className="text-amber-500"
                              />
                            ) : (
                              <Icon
                                name="cancel"
                                size={17}
                                className="text-danger"
                              />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-text-primary capitalize">
                                {chk.name.replace(/_/g, " ")}
                              </span>
                              <span
                                className={`text-[11px] font-semibold uppercase ${
                                  isPass
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : isWarn
                                      ? "text-amber-600 dark:text-amber-400"
                                      : "text-danger"
                                }`}
                              >
                                {chk.status}
                              </span>
                            </div>
                            <p className="text-text-secondary text-[11.5px] mt-0.5 leading-relaxed">
                              {chk.detail}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: STORAGE & BACKUP */}
            {activeTab === "storage" && (
              <>
                {/* 1. Storage Bar Section (Google Drive signature layout) */}
                <div className="pt-0 space-y-3">
                  <div className="flex items-baseline justify-between">
                    <div>
                      <h3 className="text-[14px] font-medium text-text-primary">
                        Storage
                      </h3>
                      <p className="text-[12px] text-text-secondary mt-0.5">
                        {loadingStats
                          ? "Calculating storage..."
                          : `${formatBytes(stats?.totalBytes || 0)} used of Unlimited Telegram Cloud`}
                      </p>
                    </div>
                  </div>

                  {/* Horizontal storage progress bar */}
                  <div className="w-full h-2 rounded-full bg-[#E9EEF6] dark:bg-[#2A2B2D] overflow-hidden">
                    <div
                      className="h-full bg-accent transition-all duration-300 rounded-full"
                      style={{
                        width: stats?.totalBytes
                          ? `${Math.min(100, Math.max(3, (stats.totalBytes / (1024 * 1024 * 100)) * 100))}%`
                          : "0%",
                      }}
                    />
                  </div>

                  {/* Clean detail list */}
                  {!loadingStats && stats && (
                    <div className="grid grid-cols-3 gap-2 pt-2 text-xs">
                      <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                        <span className="text-text-secondary block text-[11px]">
                          Media files
                        </span>
                        <span className="font-semibold text-text-primary text-[14px]">
                          {stats.itemCount}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                        <span className="text-text-secondary block text-[11px]">
                          Telegram chunks
                        </span>
                        <span className="font-semibold text-text-primary text-[14px]">
                          {stats.totalChunks}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                        <span className="text-text-secondary block text-[11px]">
                          Storage engine
                        </span>
                        <span className="font-semibold text-text-primary text-[14px] truncate block">
                          Telegram MTProto
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Cloudflare Worker & D1 Plan */}
                <div className="pt-5 border-t border-divider/30 space-y-3">
                  <div>
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Cloudflare Plan & Budget Meter
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Select your Cloudflare account tier to adjust the daily
                      budget limit and upload pause threshold.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        budgetGuard.setPlan("free");
                        setPlanState("free");
                      }}
                      className={`h-9 px-4 rounded-full border text-[13px] font-medium transition-all cursor-pointer ${
                        plan === "free"
                          ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                          : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                      }`}
                    >
                      Free tier (100k req/day · 85k pause)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        budgetGuard.setPlan("paid");
                        setPlanState("paid");
                      }}
                      className={`h-9 px-4 rounded-full border text-[13px] font-medium transition-all cursor-pointer ${
                        plan === "paid"
                          ? "border-accent bg-[#C2E7FF] text-[#001D35] dark:bg-[#004A77] dark:text-[#C2E7FF] font-semibold shadow-xs"
                          : "border-divider/60 text-text-secondary hover:bg-hover hover:text-text-primary"
                      }`}
                    >
                      Workers Paid (1M daily pace · 10M req / 50M writes/mo)
                    </button>
                  </div>
                </div>

                {/* 2. Disaster Recovery Snapshot */}
                <div className="pt-5 border-t border-divider/30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Disaster recovery snapshot
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Builds an encrypted library snapshot manifest and pins it
                      to your private Telegram storage channel. Allows full
                      library recovery even if local device cache is purged.
                    </p>
                    {snapshotSuccess && (
                      <p className="text-[11.5px] text-emerald-600 dark:text-emerald-400 mt-2 flex items-center gap-1.5 animate-in fade-in">
                        <Icon name="check_circle" size={14} />
                        Snapshot manifest pinned to Telegram channel!
                      </p>
                    )}
                    {stats?.lastSnapshotAt && (
                      <p className="text-[11.5px] text-text-secondary mt-1.5 flex items-center gap-1.5">
                        <Icon name="cloud_done" size={14} />
                        Last snapshot:{" "}
                        {new Date(stats.lastSnapshotAt).toLocaleString()}
                      </p>
                    )}
                    {stats?.lastSnapshotError && (
                      <div className="mt-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-xs flex items-center gap-2">
                        <Icon name="warning" size={14} className="shrink-0" />
                        <span>
                          Last snapshot error: {stats.lastSnapshotError}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 pt-1">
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
                      className="text-xs font-medium cursor-pointer"
                    >
                      {snapshotLoading
                        ? "Creating Snapshot..."
                        : "Pin Snapshot in Telegram"}
                    </Button>
                  </div>
                </div>

                {/* 3. Rebuild Missing Thumbnails (BUG-03/2.3) */}
                <div className="pt-5 border-t border-divider/30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Thumbnails cache
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      If thumbnails were lost after a disaster recovery or cache
                      clear, reconstruct them directly from chunk 0 in Telegram.
                    </p>
                    {rebuildProgress && (
                      <p className="text-[11.5px] text-accent mt-2 flex items-center gap-1.5 animate-in fade-in">
                        <Icon
                          name="refresh"
                          size={14}
                          className="animate-spin"
                        />
                        {rebuildProgress}
                      </p>
                    )}
                    {rebuildResult && (
                      <p className="text-[11.5px] text-emerald-600 dark:text-emerald-400 mt-2 flex items-center gap-1.5 animate-in fade-in">
                        <Icon name="check_circle" size={14} />
                        {rebuildResult}
                      </p>
                    )}
                  </div>
                  <div className="shrink-0 pt-1">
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
                      className="text-xs font-medium cursor-pointer"
                    >
                      {rebuildingThumbs
                        ? "Rebuilding..."
                        : "Rebuild missing thumbnails"}
                    </Button>
                  </div>
                </div>

                {/* 4. Verify Library Integrity (PROJECT_BRIEF 10.3 / 3.2) */}
                <div className="pt-5 border-t border-divider/30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Library integrity & chunk verification
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Re-downloads stored chunks through Worker and verifies
                      real AES-GCM tags against Telegram ciphertext, manifest
                      sizes, SHA-256 hashes, and thumbnails.
                    </p>
                    <div className="flex items-center gap-3 mt-2.5">
                      <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                        <input
                          type="radio"
                          name="integrityMode"
                          checked={integrityMode === "sample"}
                          onChange={() => setIntegrityMode("sample")}
                          disabled={verifyingIntegrity}
                          className="accent-accent"
                        />
                        <span>Sample (First chunk)</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-text-secondary cursor-pointer">
                        <input
                          type="radio"
                          name="integrityMode"
                          checked={integrityMode === "all"}
                          onChange={() => setIntegrityMode("all")}
                          disabled={verifyingIntegrity}
                          className="accent-accent"
                        />
                        <span>All chunks (Full audit)</span>
                      </label>
                    </div>
                    {verifyingIntegrity && integrityProgress && (
                      <div className="mt-2.5 space-y-1.5 animate-in fade-in">
                        <div className="flex items-center justify-between text-[11px] text-text-secondary">
                          <span className="truncate max-w-[200px]">
                            {integrityProgress.currentName}
                          </span>
                          <span>
                            {Math.round(
                              (integrityProgress.checked /
                                integrityProgress.total) *
                                100,
                            )}
                            % ({integrityProgress.checked}/
                            {integrityProgress.total})
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-surface-hover rounded-full overflow-hidden">
                          <div
                            className="h-full bg-accent transition-all duration-150"
                            style={{
                              width: `${Math.round((integrityProgress.checked / integrityProgress.total) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}
                    {integrityResult && (
                      <div className="mt-2.5 space-y-1 animate-in fade-in">
                        {integrityResult.cancelled ? (
                          <p className="text-[11.5px] text-amber-500 flex items-center gap-1.5">
                            <Icon name="warning" size={14} />
                            Integrity check cancelled by user. (Checked{" "}
                            {integrityResult.totalChecked} items)
                          </p>
                        ) : integrityResult.corruptCount === 0 ? (
                          <p className="text-[11.5px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                            <Icon name="check_circle" size={14} />
                            All {integrityResult.totalChecked} items verified
                            clean. No corruption detected.
                          </p>
                        ) : (
                          <div className="p-2.5 rounded-lg bg-danger/10 border border-danger/20 text-danger text-xs space-y-1.5">
                            <div className="flex items-center gap-1.5 font-medium">
                              <Icon
                                name="warning"
                                size={14}
                                className="shrink-0"
                              />
                              <span>
                                {integrityResult.corruptCount} corrupted item(s)
                                found ({integrityResult.cleanCount} clean)
                              </span>
                            </div>
                            <ul className="text-[11px] list-disc list-inside space-y-0.5 text-danger/90">
                              {integrityResult.issues
                                .slice(0, 5)
                                .map((iss, i) => (
                                  <li key={i} className="truncate">
                                    <strong>{iss.name}</strong>: {iss.error}
                                  </li>
                                ))}
                              {integrityResult.issues.length > 5 && (
                                <li>
                                  ...and {integrityResult.issues.length - 5}{" "}
                                  more
                                </li>
                              )}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 pt-1 flex items-center gap-2">
                    {verifyingIntegrity && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleCancelIntegrity}
                        className="text-xs font-medium cursor-pointer text-danger"
                      >
                        Cancel
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleVerifyIntegrity}
                      disabled={verifyingIntegrity}
                      icon={
                        verifyingIntegrity ? (
                          <Icon
                            name="refresh"
                            size={14}
                            className="animate-spin"
                          />
                        ) : undefined
                      }
                      className="text-xs font-medium cursor-pointer"
                    >
                      {verifyingIntegrity ? "Verifying..." : "Verify integrity"}
                    </Button>
                  </div>
                </div>

                {/* 5. Separate Option: Cryptographic Self-Tests (KAT) */}
                <div className="pt-5 border-t border-divider/30 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="max-w-md">
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Cryptographic self-tests (NIST & RFC KAT)
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Verifies client-side WebCrypto engine implementation
                      against RFC 5869 HKDF-SHA256 and NIST SP 800-38D
                      AES-256-GCM test vectors.
                    </p>
                    {selfTestResult && (
                      <div className="mt-2.5 animate-in fade-in">
                        {selfTestResult.passed ? (
                          <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2">
                            <Icon name="check_circle" size={14} />
                            <span>
                              All {selfTestResult.testsRun} crypto test vectors
                              passed! (RFC 5869 & NIST SP 800-38D)
                            </span>
                          </div>
                        ) : (
                          <div className="p-2 rounded-lg bg-danger/10 border border-danger/20 text-danger text-xs">
                            <p className="font-medium">Self-test failed!</p>
                            <p className="text-[11px] mt-0.5">
                              {selfTestResult.details.join(", ")}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleRunSelfTest}
                      disabled={runningSelfTest}
                      icon={
                        runningSelfTest ? (
                          <Icon
                            name="refresh"
                            size={14}
                            className="animate-spin"
                          />
                        ) : undefined
                      }
                      className="text-xs font-medium cursor-pointer"
                    >
                      {runningSelfTest
                        ? "Running tests..."
                        : "Run crypto self-test"}
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* TAB 4: CHANGE PASSPHRASE */}
            {activeTab === "passphrase" && (
              <>
                {/* 1. Change Passphrase Form */}
                <div className="pt-0 space-y-4">
                  <div>
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Re-wrap Master Key
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5 leading-relaxed">
                      Update your master passphrase without re-encrypting or
                      re-uploading your files.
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
                      <Icon
                        name="check_circle"
                        size={16}
                        className="shrink-0"
                      />
                      <span>Passphrase updated successfully!</span>
                    </div>
                  )}

                  <form
                    onSubmit={handleChangePassphrase}
                    className="space-y-3.5 max-w-md"
                  >
                    <div className="space-y-1">
                      <label className="block text-[12px] font-medium text-text-secondary">
                        Current Master Passphrase
                      </label>
                      <input
                        type={showPassphrase ? "text" : "password"}
                        value={currentPassphrase}
                        onChange={(e) => setCurrentPassphrase(e.target.value)}
                        placeholder="Enter your current passphrase"
                        className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2 text-sm text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[12px] font-medium text-text-secondary">
                        New Master Passphrase
                      </label>
                      <div className="relative">
                        <input
                          type={showPassphrase ? "text" : "password"}
                          value={newPassphrase}
                          onChange={(e) => setNewPassphrase(e.target.value)}
                          placeholder="Min 14 characters or 5 words"
                          className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2 text-sm text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent pr-10"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassphrase(!showPassphrase)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-secondary hover:text-text-primary focus:outline-none cursor-pointer"
                          aria-label={
                            showPassphrase ? "Hide password" : "Show password"
                          }
                        >
                          <Icon
                            name={
                              showPassphrase ? "visibility_off" : "visibility"
                            }
                            size={17}
                          />
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[12px] font-medium text-text-secondary">
                        Confirm New Passphrase
                      </label>
                      <input
                        type={showPassphrase ? "text" : "password"}
                        value={confirmPassphrase}
                        onChange={(e) => setConfirmPassphrase(e.target.value)}
                        placeholder="Re-type new passphrase"
                        className="w-full bg-surface border border-divider/60 rounded-xl px-3.5 py-2 text-sm text-text-primary focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent"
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
                        className="text-xs font-medium cursor-pointer"
                      >
                        {passphraseLoading
                          ? "Re-wrapping Keys..."
                          : "Update Passphrase"}
                      </Button>
                    </div>
                  </form>
                </div>

                {/* 2. Zero-Knowledge Cryptographic Specs */}
                <div className="pt-5 space-y-3">
                  <div>
                    <h3 className="text-[14px] font-medium text-text-primary">
                      Zero-knowledge cryptography
                    </h3>
                    <p className="text-[12px] text-text-secondary mt-0.5">
                      TeleVault runs authenticated WebCrypto operations entirely
                      inside your client browser
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                      <span className="text-text-secondary block text-[11px]">
                        Symmetric cipher
                      </span>
                      <span className="font-semibold text-text-primary">
                        AES-256-GCM (Authenticated)
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                      <span className="text-text-secondary block text-[11px]">
                        Passphrase derivation
                      </span>
                      <span className="font-semibold text-text-primary">
                        PBKDF2-HMAC-SHA256 (600k rounds)
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                      <span className="text-text-secondary block text-[11px]">
                        Subkey isolation
                      </span>
                      <span className="font-semibold text-text-primary">
                        HKDF-SHA256 hierarchical
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-[#F8FAFD] dark:bg-[#161718] border border-divider/30">
                      <span className="text-text-secondary block text-[11px]">
                        Storage privacy
                      </span>
                      <span className="font-semibold text-text-primary">
                        Random-named opaque .bin blobs
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
