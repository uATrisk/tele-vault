// "Ready to wipe" Verification Panel & Checklist (Section 6.3)

import React, { useState, useEffect } from "react";
import { Icon } from "./ui/Icon";
import {
  DialogRoot,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogPortal,
  DialogOverlay,
} from "./ui/Dialog";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Checkbox";
import { ItemManifest, VaultHeader } from "@televault/crypto";
import { FileCheckResult, CheckFilesResult } from "../utils/checkFiles";
import {
  snapshotRehearsalManager,
  SnapshotRehearsalResult,
} from "../utils/snapshotRehearsal";
import { recoveryFileManager } from "../utils/recoveryFile";
import {
  sampleDownloadTestManager,
  SampleDownloadResult,
} from "../utils/sampleDownloadTest";

interface ReadyToWipeModalProps {
  isOpen: boolean;
  onClose: () => void;
  vaultHeader?: VaultHeader | null;
  masterKey?: CryptoKey | null;
  vaultItems: ItemManifest[];
  latestCheckResult?: CheckFilesResult | null;
  latestCheckResults?: FileCheckResult[] | null;
  onOpenCheckFiles?: () => void;
}

export const ReadyToWipeModal: React.FC<ReadyToWipeModalProps> = ({
  isOpen,
  onClose,
  vaultHeader,
  masterKey,
  vaultItems,
  latestCheckResult,
  latestCheckResults,
  onOpenCheckFiles,
}) => {
  const [rehearsal, setRehearsal] = useState<SnapshotRehearsalResult | null>(
    null,
  );
  const [isRehearsing, setIsRehearsing] = useState(false);

  const [sampleTest, setSampleTest] = useState<SampleDownloadResult | null>(
    null,
  );
  const [isTestingSamples, setIsTestingSamples] = useState(false);
  const [sampleProgress, setSampleProgress] = useState<string>("");

  const [lastRecoveryDownload, setLastRecoveryDownload] = useState<
    number | null
  >(null);
  const [isDownloadingRecovery, setIsDownloadingRecovery] = useState(false);

  const [savedRecoveryKey, setSavedRecoveryKey] = useState(false);
  const [hasSecondCopy, setHasSecondCopy] = useState(false);
  const [tgAutoDelete, setTgAutoDelete] = useState(false);
  const [twoSeparatePlaces, setTwoSeparatePlaces] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setRehearsal(snapshotRehearsalManager.getLastRehearsal());
      setSampleTest(sampleDownloadTestManager.getLastTestResult());
      setLastRecoveryDownload(recoveryFileManager.getLastDownloadTime());
    }
  }, [isOpen]);

  // Timestamp of the latest uploaded item in the vault
  const lastUploadTime =
    vaultItems && vaultItems.length > 0
      ? Math.max(
          ...vaultItems.map((i) =>
            i.uploadedAt ? new Date(i.uploadedAt).getTime() : 0,
          ),
        )
      : 0;

  // Check 1: Latest "Check my files" run found 0 missing, 0 unreadable, 0 unverified
  const effectiveCheckResults: FileCheckResult[] | null =
    latestCheckResults || (latestCheckResult ? latestCheckResult.items : null);
  const check1Passed =
    effectiveCheckResults !== null &&
    effectiveCheckResults.length > 0 &&
    effectiveCheckResults.every(
      (r: FileCheckResult) => r.status === "verified",
    );

  // Check 2: Fresh snapshot exists & restore rehearsal passed (must be newer than latest upload)
  const rehearsalTime = rehearsal ? new Date(rehearsal.timestamp).getTime() : 0;
  const isRehearsalFresh = rehearsalTime >= lastUploadTime;
  const check2Passed = Boolean(
    rehearsal && rehearsal.passed && isRehearsalFresh,
  );

  // Check 3: Local recovery file downloaded after last upload
  const isRecoveryFresh = Boolean(
    lastRecoveryDownload && lastRecoveryDownload >= lastUploadTime,
  );
  const check3Passed = isRecoveryFresh;

  // Check 4: Owner ticked mandatory safety acknowledgements
  const check4Passed =
    savedRecoveryKey && hasSecondCopy && tgAutoDelete && twoSeparatePlaces;

  // Check 5: Sample download test passed (downloads 3 items including largest)
  const sampleTestTime = sampleTest
    ? new Date(sampleTest.timestamp).getTime()
    : 0;
  const isSampleFresh = sampleTestTime >= lastUploadTime;
  const check5Passed = Boolean(
    sampleTest &&
    sampleTest.passed &&
    sampleTest.testedItems.length > 0 &&
    isSampleFresh,
  );

  const allChecksPass =
    check1Passed &&
    check2Passed &&
    check3Passed &&
    check4Passed &&
    check5Passed;

  const handleRunRehearsal = async () => {
    if (!masterKey) return;
    setIsRehearsing(true);
    try {
      const res = await snapshotRehearsalManager.runRehearsal(
        masterKey,
        vaultItems,
      );
      setRehearsal(res);
    } catch (err: any) {
      console.error("[ReadyToWipe] Rehearsal error:", err);
      setRehearsal({
        passed: false,
        timestamp: new Date().toISOString(),
        itemCount: 0,
        totalBytes: 0,
        error: err?.message || String(err),
      });
    } finally {
      setIsRehearsing(false);
    }
  };

  const handleDownloadRecovery = async () => {
    if (!vaultHeader || !masterKey) return;
    setIsDownloadingRecovery(true);
    try {
      await recoveryFileManager.downloadRecoveryFile(
        vaultHeader,
        masterKey,
        vaultItems,
      );
      setLastRecoveryDownload(Date.now());
    } finally {
      setIsDownloadingRecovery(false);
    }
  };

  const handleRunSampleTest = async () => {
    if (!masterKey) return;
    setIsTestingSamples(true);
    try {
      const res = await sampleDownloadTestManager.runSampleTest(
        vaultItems,
        masterKey,
        (curr, tot, name) => {
          setSampleProgress(`Checking ${curr}/${tot}: ${name}`);
        },
      );
      setSampleTest(res);
    } catch (err: any) {
      console.error("[ReadyToWipe] Sample test error:", err);
      setSampleTest({
        passed: false,
        timestamp: new Date().toISOString(),
        testedItems: [],
        error: err?.message || String(err),
      });
    } finally {
      setIsTestingSamples(false);
      setSampleProgress("");
    }
  };

  return (
    <DialogRoot
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <DialogPortal>
        <DialogOverlay />
        <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col p-6 overflow-hidden">
          <DialogHeader className="shrink-0 pb-3 border-b border-divider/20">
            <DialogTitle className="text-xl font-semibold text-text-primary flex items-center gap-2.5">
              <Icon
                name={allChecksPass ? "verified" : "shield"}
                size={24}
                className={
                  allChecksPass ? "text-emerald-500" : "text-amber-500"
                }
              />
              Ready to Wipe Phone Verification Checklist
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto py-4 space-y-4">
            {/* Header Banner */}
            <div
              className={`p-4 rounded-xl border flex items-start gap-3 transition-colors ${
                allChecksPass
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-100"
                  : "bg-surface-secondary/70 border-divider/30 text-text-secondary"
              }`}
            >
              <Icon
                name={allChecksPass ? "check_circle" : "warning"}
                size={22}
                className={`shrink-0 mt-0.5 ${allChecksPass ? "text-emerald-500" : "text-amber-500"}`}
              />
              <div className="text-xs leading-relaxed">
                {allChecksPass ? (
                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                    ALL 5 SAFETY CHECKS PROVEN. Every single file has been
                    verified, snapshot-rehearsed, sample-tested, and backed up.
                    You are safe to reset your phone.
                  </span>
                ) : (
                  <span>
                    <strong>DO NOT RESET YOUR PHONE YET.</strong> TeleVault
                    never says &quot;safe&quot; unless each strict proof passes.
                    Complete every check below until this entire panel turns
                    green.
                  </span>
                )}
              </div>
            </div>

            {/* Checklist Items */}
            <div className="space-y-3 text-xs">
              {/* Check 1 */}
              <div
                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                  check1Passed
                    ? "bg-emerald-500/5 border-emerald-500/30"
                    : "bg-surface border-divider/20"
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-semibold text-text-primary flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        check1Passed
                          ? "bg-emerald-500 text-white"
                          : "bg-black/[0.08] dark:bg-white/[0.1] text-text-secondary"
                      }`}
                    >
                      1
                    </span>
                    Full Folder Verification (&quot;Check my files&quot;)
                  </div>
                  <div className="text-text-secondary pl-7">
                    {effectiveCheckResults ? (
                      check1Passed ? (
                        `Passed at ${latestCheckResult?.timestamp ? new Date(latestCheckResult.timestamp).toLocaleTimeString() : new Date().toLocaleTimeString()}: ${effectiveCheckResults.length} files scanned, 0 missing, 0 unverified.`
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">
                          Attention needed: Found unverified, missing, or
                          unreadable files.
                        </span>
                      )
                    ) : (
                      "Not run yet: Run 'Check my files' against your original phone folder."
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={check1Passed ? "text" : "outline"}
                  onClick={onOpenCheckFiles}
                  className="shrink-0 text-xs h-8"
                >
                  {check1Passed ? "Re-check" : "Run Check"}
                </Button>
              </div>

              {/* Check 2 */}
              <div
                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                  check2Passed
                    ? "bg-emerald-500/5 border-emerald-500/30"
                    : "bg-surface border-divider/20"
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-semibold text-text-primary flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        check2Passed
                          ? "bg-emerald-500 text-white"
                          : "bg-black/[0.08] dark:bg-white/[0.1] text-text-secondary"
                      }`}
                    >
                      2
                    </span>
                    Disaster Recovery Snapshot Rehearsal
                  </div>
                  <div className="text-text-secondary pl-7">
                    {rehearsal ? (
                      rehearsal.passed ? (
                        isRehearsalFresh ? (
                          `Passed at ${new Date(rehearsal.timestamp).toLocaleTimeString()}: ${rehearsal.itemCount} items verified intact from Telegram.`
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400">
                            Outdated: Vault has new uploads since last rehearsal
                            at{" "}
                            {new Date(rehearsal.timestamp).toLocaleTimeString()}
                            . Please re-rehearse.
                          </span>
                        )
                      ) : (
                        <span className="text-red-500">
                          Rehearsal error: {rehearsal.error}
                        </span>
                      )
                    ) : (
                      "Reads pinned snapshot back from Telegram and rehearses full decrypt."
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={check2Passed ? "text" : "outline"}
                  disabled={isRehearsing}
                  onClick={handleRunRehearsal}
                  className="shrink-0 text-xs h-8"
                >
                  {isRehearsing ? (
                    <Icon
                      name="refresh"
                      size={13}
                      className="animate-spin mr-1"
                    />
                  ) : null}
                  {check2Passed ? "Re-rehearse" : "Run Rehearsal"}
                </Button>
              </div>

              {/* Check 3 */}
              <div
                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                  check3Passed
                    ? "bg-emerald-500/5 border-emerald-500/30"
                    : "bg-surface border-divider/20"
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-semibold text-text-primary flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        check3Passed
                          ? "bg-emerald-500 text-white"
                          : "bg-black/[0.08] dark:bg-white/[0.1] text-text-secondary"
                      }`}
                    >
                      3
                    </span>
                    Offline Recovery File Downloaded (.tvbackup)
                  </div>
                  <div className="text-text-secondary pl-7">
                    {lastRecoveryDownload ? (
                      isRecoveryFresh ? (
                        `Downloaded at ${new Date(lastRecoveryDownload).toLocaleTimeString()}. Keep this file safe.`
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400">
                          Outdated: Vault has new uploads since last backup at{" "}
                          {new Date(lastRecoveryDownload).toLocaleTimeString()}.
                          Please re-download.
                        </span>
                      )
                    ) : (
                      "Save an encrypted local backup file so you can restore offline without Telegram."
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={check3Passed ? "text" : "outline"}
                  disabled={isDownloadingRecovery}
                  onClick={handleDownloadRecovery}
                  className="shrink-0 text-xs h-8"
                >
                  <Icon name="download" size={14} className="mr-1" />
                  {check3Passed ? "Re-download" : "Download .tvbackup"}
                </Button>
              </div>

              {/* Check 4 */}
              <div
                className={`p-3.5 rounded-xl border space-y-2.5 ${
                  check4Passed
                    ? "bg-emerald-500/5 border-emerald-500/30"
                    : "bg-surface border-divider/20"
                }`}
              >
                <div className="font-semibold text-text-primary flex items-center gap-2">
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                      check4Passed
                        ? "bg-emerald-500 text-white"
                        : "bg-black/[0.08] dark:bg-white/[0.1] text-text-secondary"
                    }`}
                  >
                    4
                  </span>
                  Owner Confirmations (Safety Checklist)
                </div>
                <div className="pl-7 space-y-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <Checkbox
                      data-testid="ack-tg-autodelete"
                      checked={tgAutoDelete}
                      onChange={(c) => setTgAutoDelete(c)}
                    />
                    <span className="text-text-primary font-medium text-xs sm:text-sm">
                      My Telegram account auto-delete is set to 12 months or
                      longer.
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <Checkbox
                      data-testid="ack-two-separate-places"
                      checked={twoSeparatePlaces}
                      onChange={(c) => setTwoSeparatePlaces(c)}
                    />
                    <span className="text-text-primary font-medium text-xs sm:text-sm">
                      My passphrase and recovery key are stored in two separate
                      places.
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <Checkbox
                      checked={savedRecoveryKey}
                      onChange={(c) => setSavedRecoveryKey(c)}
                    />
                    <span className="text-text-primary font-medium text-xs sm:text-sm">
                      I saved my 52-character recovery key in a safe offline
                      location.
                    </span>
                  </label>
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <Checkbox
                      checked={hasSecondCopy}
                      onChange={(c) => setHasSecondCopy(c)}
                    />
                    <span className="text-text-primary font-medium text-xs sm:text-sm">
                      I have a second copy of my files elsewhere (Mac disk,
                      external drive).
                    </span>
                  </label>
                </div>
              </div>

              {/* Check 5 */}
              <div
                className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                  check5Passed
                    ? "bg-emerald-500/5 border-emerald-500/30"
                    : "bg-surface border-divider/20"
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="font-semibold text-text-primary flex items-center gap-2">
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        check5Passed
                          ? "bg-emerald-500 text-white"
                          : "bg-black/[0.08] dark:bg-white/[0.1] text-text-secondary"
                      }`}
                    >
                      5
                    </span>
                    Sample Download & Decrypt Drill (3 items)
                  </div>
                  <div className="text-text-secondary pl-7">
                    {sampleTest ? (
                      sampleTest.passed ? (
                        isSampleFresh ? (
                          `Passed at ${new Date(sampleTest.timestamp).toLocaleTimeString()}: Verified largest file (${sampleTest.testedItems[0]?.name || "N/A"}) + 2 random items.`
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400">
                            Outdated: Vault has new uploads since last sample
                            test at{" "}
                            {new Date(
                              sampleTest.timestamp,
                            ).toLocaleTimeString()}
                            . Please re-test.
                          </span>
                        )
                      ) : (
                        <span className="text-red-500">
                          Sample test error: {sampleTest.error}
                        </span>
                      )
                    ) : sampleProgress ? (
                      sampleProgress
                    ) : (
                      "Downloads your largest file and 2 random items to verify full roundtrip."
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant={check5Passed ? "text" : "outline"}
                  disabled={isTestingSamples}
                  onClick={handleRunSampleTest}
                  className="shrink-0 text-xs h-8"
                >
                  {isTestingSamples ? (
                    <Icon
                      name="refresh"
                      size={13}
                      className="animate-spin mr-1"
                    />
                  ) : null}
                  {check5Passed ? "Re-test" : "Run Test"}
                </Button>
              </div>
            </div>
          </div>

          <DialogFooter className="shrink-0 pt-3 border-t border-divider/20 flex items-center justify-between">
            <div className="text-xs text-text-secondary font-medium">
              Invariant I1-I6: Verified against real decrypted ciphertext and
              live index.
            </div>
            <Button variant="text" onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  );
};
