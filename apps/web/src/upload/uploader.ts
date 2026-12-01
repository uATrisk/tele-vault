// Migration-Safe Upload Engine with Read-Back Verification, Single-Pass Incremental Hashing,
// IndexedDB Job Persistence, Resumability, and Cloudflare Budget Guard (Sections 4, 5, 6, 8)

import {
  CHUNK_PLAIN,
  calculateChunkCount,
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  encryptManifest,
  decryptManifest,
  encryptThumbnail,
  ItemManifest,
  PreviewInfo,
  randomBytes,
  bytesToHex,
  hexToBytes,
  createIncrementalSha256,
  updateIncrementalHashYielding,
  sha256Sync,
} from "@televault/crypto";
import { api, UploadNetworkError } from "../api";
import { idb, UploadJobRecord } from "../db";
import { processMediaFile } from "./media";
import { getUniqueName } from "../utils/folderTree";
import {
  checkJunkFile,
  calculateFirstMibFingerprint,
  areNamesEquivalent,
} from "../utils/fileValidation";
import { budgetGuard } from "../utils/budgetGuard";
import {
  acquireWakeLock,
  releaseWakeLock,
  setupBeforeUnloadGuard,
  requestPersistentStorage,
} from "../utils/wakeLock";
import { webLockCoordinator } from "../utils/webLocks";
import { areLivePhotoCompanions } from "../utils/repairThumbnails";

export type UploadStatus =
  | "queued"
  | "hashing"
  | "processing"
  | "uploading"
  | "committing"
  | "verifying"
  | "verified"
  | "done"
  | "paused"
  | "failed"
  | "error"
  | "skipped"
  | "ignored"
  | "cancelled";

export interface UploadQueueItem {
  id: string; // uploadId
  file?: File; // May be undefined after reload until matched or handle resolved
  name: string;
  relativePath?: string;
  parentId?: string | null;
  size: number;
  lastModified?: number;
  createdAt?: number;
  progress: number; // 0 to 100
  bytesUploaded: number;
  totalChunks?: number;
  uploadedChunks?: number;
  speed: number; // bytes/sec
  etaSeconds?: number;
  status: UploadStatus;
  subStatus?:
    | "hashing"
    | "encrypting"
    | "uploading"
    | "committing"
    | "verifying"
    | "verified"
    | "making_preview"
    | "waiting_connection"
    | "rate_limited"
    | "server_busy"
    | "budget_paused"
    | "done"
    | "failed";
  error?: string;
  failedAt?: number;
  retryCount?: number;
  cooldownEndsAt?: number;
  technicalError?: string;
  isDuplicate?: boolean;
  ignoredReason?: string;
  verifiedAt?: string;
  previewStatus?: "ready" | "missing" | "failed" | "making";
  previewReason?: string;
  initialSize?: number;
  initialLastModified?: number;
  fileHandle?: any;
  previewPromise?: Promise<any>;
  previewResult?: any;
  previewError?: string;
  previewDiagnostic?: { step: string; error: string };
  committedManifest?: ItemManifest;
  abortController?: AbortController;
}

export function formatDetailedTechnicalError(
  err: any,
  retryCount?: number,
): string {
  const parts: string[] = [];
  if (err?.status) {
    parts.push(`HTTP Status: ${err.status}`);
  }
  if (err?.retryAfter) {
    parts.push(`Retry-After: ${err.retryAfter}s`);
  }
  if (retryCount !== undefined) {
    parts.push(`Retry Attempts: ${retryCount}`);
  }
  const sanitize = (text: string): string => {
    return text
      .replace(/[0-9]{8,12}:[a-zA-Z0-9_-]{25,50}/g, "[REDACTED_BOT_TOKEN]")
      .replace(/\/bot[^\/\s?#]+/g, "/bot[REDACTED_BOT_TOKEN]");
  };
  const cleanMsg = sanitize(String(err?.message || err || ""));
  parts.push(`Error: ${cleanMsg}`);
  if (err?.stack) {
    const cleanStack = sanitize(String(err.stack));
    parts.push(`Stack: ${cleanStack}`);
  }
  return parts.join("\n");
}

export function formatPlainEnglishError(err: any): string {
  const msg = (err?.message || String(err || "")).toLowerCase();
  if (
    msg.includes("network") ||
    msg.includes("failed to fetch") ||
    msg.includes("offline") ||
    msg.includes("connection")
  ) {
    return "Network lost";
  }
  if (
    msg.includes("busy") ||
    msg.includes("rate limit") ||
    msg.includes("429") ||
    msg.includes("flood") ||
    msg.includes("too many requests")
  ) {
    return "Telegram busy, try again";
  }
  if (
    msg.includes("changed") ||
    msg.includes("modified") ||
    msg.includes("size mismatch")
  ) {
    return "File changed during upload";
  }
  if (
    msg.includes("budget") ||
    msg.includes("daily limit") ||
    msg.includes("quota")
  ) {
    return "Daily limit reached";
  }
  if (msg.includes("aborted") || msg.includes("cancelled")) {
    return "Cancelled";
  }
  return err?.message || "Upload failed, try again";
}

export type UploadListener = (items: UploadQueueItem[]) => void;

export class UploadManager {
  private queue: UploadQueueItem[] = [];
  private activeUploadIds = new Set<string>();
  private activeRunTokens = new Map<string, number>();
  private runTokenCounter = 0;
  private maxConcurrentFiles = 1; // 1 concurrent file per Telegram chat prevents 429 collision
  private consecutiveSuccesses = 0;
  private readonly minConcurrency = 1;
  private readonly maxConcurrency = 1;

  private recordSuccess() {
    this.consecutiveSuccesses++;
  }

  private recordBackoff() {
    this.consecutiveSuccesses = 0;
    this.maxConcurrentFiles = 1;
  }
  private listeners: Set<UploadListener> = new Set();
  private masterKey: CryptoKey | null = null;
  private existingHashes: Set<string> = new Set();
  private existingVaultItems: Array<{
    name: string;
    size: number;
    parentId: string | null;
    sha256?: string;
  }> = [];
  private onItemCommittedCallback?: (
    manifest: ItemManifest,
    rev?: number,
  ) => void;
  private notifyTimeout: any = null;

  public _setTestQueue(items: UploadQueueItem[]) {
    this.queue = items;
    this.notify();
  }

  public setTestQueue(items: UploadQueueItem[]) {
    this._setTestQueue(items);
  }

  public _setCleanupNotice(notice: any) {
    this.cleanupNotice = notice;
    this.notify();
  }
  private lastNotifyTime = 0;
  private junkFilterEnabled = true;
  private verifyAfterUpload = true; // Section 6.1 (On by default)
  private isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
  private interruptedJobsLoaded = false;
  private activeVerifications = new Set<string>();

  constructor() {
    if (typeof window !== "undefined") {
      try {
        // Requirement 1: Super Fast mode removed completely. Every upload must do read-back verification.
        // If localStorage has televault_upload_mode = "fast", ignore it and reset it to normal.
        localStorage.setItem("televault_upload_mode", "normal");
      } catch {}
      this.verifyAfterUpload = true;

      setupBeforeUnloadGuard(() => this.hasActiveUploads());
      requestPersistentStorage().catch(() => {});
      webLockCoordinator.start();
      webLockCoordinator.subscribe((isLeader) => {
        if (isLeader) {
          for (const q of this.queue) {
            if ((q.subStatus as string) === "waiting_tab") {
              q.subStatus = undefined;
            }
          }
          this.processQueue();
        } else {
          this.throttledNotify(true);
        }
      });

      window.addEventListener("online", () => {
        this.isOnline = true;
        this.notify();
        this.processQueue();
      });

      window.addEventListener("offline", () => {
        this.isOnline = false;
        this.notify();
      });

      // Periodically check budget
      budgetGuard.subscribe((status) => {
        if (status.isPaused && this.hasActiveUploads()) {
          this.throttledNotify(true);
        }
      });

      // Periodic heartbeat to protect active, paused, and waiting uploads from orphan cleanup
      setInterval(
        () => {
          this.sendKeepalive();
        },
        5 * 60 * 1000,
      );
    }
  }

  public setMasterKey(mk: CryptoKey) {
    this.masterKey = mk;
    this.processQueue();
  }

  public clearMasterKey() {
    this.masterKey = null;
    this.pauseAll();
    for (const item of this.queue) {
      if (item.abortController) {
        try {
          item.abortController.abort();
        } catch {}
        item.abortController = undefined;
      }
    }
  }

  public setExistingHashes(hashes: Set<string>) {
    this.existingHashes = hashes;
  }

  public setExistingItems(items: ItemManifest[]) {
    this.existingVaultItems = items
      .filter((i) => !i.trashed && i.kind !== "folder")
      .map((i) => ({
        name: i.name,
        size: i.size,
        parentId: i.parentId || null,
        sha256: i.sha256,
      }));
    this.existingHashes = new Set(
      items.filter((i) => !i.trashed && i.sha256).map((i) => i.sha256!),
    );
  }

  public setOnItemCommitted(
    cb: (manifest: ItemManifest, rev?: number) => void,
  ) {
    this.onItemCommittedCallback = cb;
  }

  public setVerifyAfterUpload(enabled: boolean) {
    // Read-back verification is mandatory for data safety
    this.verifyAfterUpload = true;
  }

  public getUploadMode(): "normal" {
    return "normal";
  }

  public setUploadMode(_mode?: string) {
    this.verifyAfterUpload = true;
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("televault_upload_mode", "normal");
    }
    this.notify();
  }

  public setJunkFilterEnabled(enabled: boolean) {
    this.junkFilterEnabled = enabled;
  }

  public getQueue(): UploadQueueItem[] {
    return [...this.queue];
  }

  public hasActiveUploads(): boolean {
    return (
      this.activeUploadIds.size > 0 ||
      this.activeVerifications.size > 0 ||
      this.queue.some(
        (q) =>
          (Boolean(q.file) && q.status === "queued") ||
          q.status === "uploading" ||
          q.status === "hashing" ||
          q.status === "processing" ||
          q.status === "committing" ||
          q.status === "verifying" ||
          (q.status === "paused" &&
            (q.subStatus === "rate_limited" ||
              q.subStatus === "server_busy" ||
              q.subStatus === "waiting_connection")),
      )
    );
  }

  private syncLockState() {
    const needsLock =
      this.activeUploadIds.size > 0 ||
      this.queue.some(
        (q) =>
          Boolean(q.file) &&
          (q.status === "queued" ||
            q.status === "uploading" ||
            q.status === "hashing" ||
            q.status === "processing" ||
            q.status === "committing"),
      );
    webLockCoordinator.setActive(needsLock);
  }

  public getActiveUploads(): number {
    return this.hasActiveUploads() ? 1 : 0;
  }

  public subscribe(listener: UploadListener): () => void {
    this.listeners.add(listener);
    listener([...this.queue]);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.updateTabTitle();
    for (const listener of this.listeners) {
      listener([...this.queue]);
    }
  }

  private throttledNotify(immediate = false) {
    const now = Date.now();
    if (immediate || now - this.lastNotifyTime > 100) {
      if (this.notifyTimeout) {
        clearTimeout(this.notifyTimeout);
        this.notifyTimeout = null;
      }
      this.lastNotifyTime = now;
      this.notify();
    } else if (!this.notifyTimeout) {
      this.notifyTimeout = setTimeout(() => {
        this.notifyTimeout = null;
        this.lastNotifyTime = Date.now();
        this.notify();
      }, 100);
    }
  }

  private updateTabTitle() {
    if (typeof document === "undefined") return;
    const active = this.queue.filter(
      (q) =>
        q.status === "uploading" ||
        q.status === "hashing" ||
        q.status === "committing" ||
        q.status === "verifying",
    );
    if (active.length > 0) {
      const totalBytes = active.reduce((acc, i) => acc + i.size, 0);
      const uploadedBytes = active.reduce((acc, i) => acc + i.bytesUploaded, 0);
      const pct =
        totalBytes > 0 ? Math.round((uploadedBytes / totalBytes) * 100) : 0;
      document.title = `(${pct}%) TeleVault Uploading`;
    } else {
      const failed = this.queue.filter((q) => q.status === "failed");
      if (failed.length > 0) {
        document.title = `(${failed.length} failed) TeleVault`;
      } else {
        document.title = "TeleVault";
      }
    }
  }

  /**
   * Loads interrupted jobs from IndexedDB on startup (Section 4)
   */
  public async loadInterruptedJobs(): Promise<UploadJobRecord[]> {
    if (this.interruptedJobsLoaded) {
      return (await idb.getUploadJobs()).filter(
        (j) =>
          j.status !== "verified" &&
          j.status !== "skipped" &&
          j.status !== "ignored",
      );
    }
    this.interruptedJobsLoaded = true;

    try {
      const jobs = await idb.getUploadJobs();
      const interrupted = jobs.filter(
        (j) =>
          j.status !== "verified" &&
          j.status !== "skipped" &&
          j.status !== "ignored",
      );

      for (const job of interrupted) {
        if (!this.queue.some((q) => q.id === job.id)) {
          // Check if handle is stored (Chromium)
          const handle = await idb.getFileHandle(job.id);
          this.queue.push({
            id: job.id,
            name: job.name,
            relativePath: job.relativePath,
            parentId: job.parentId ?? null,
            size: job.size,
            lastModified: job.lastModified,
            progress:
              job.totalChunks > 0
                ? Math.round(
                    (job.confirmedChunks.length / job.totalChunks) * 100,
                  )
                : 0,
            bytesUploaded: job.confirmedChunks.reduce(
              (acc, c) => acc + (c.size || job.chunkSize),
              0,
            ),
            totalChunks: job.totalChunks,
            uploadedChunks: job.confirmedChunks.length,
            speed: 0,
            status: job.status === "failed" ? "failed" : "paused",
            error: job.error,
            failedAt: job.failedAt,
            retryCount: job.retryCount,
            technicalError: job.technicalError,
            fileHandle: handle,
          });
        }
      }

      this.notify();
      this.sendKeepalive();
      return interrupted;
    } catch {
      return [];
    }
  }

  /**
   * Resumes interrupted jobs using stored FileSystemFileHandles (Chromium 1-click permission)
   */
  public async resumeWithStoredHandles(): Promise<{
    resumed: number;
    failed: number;
  }> {
    let resumed = 0;
    let failed = 0;

    for (const item of this.queue) {
      if (item.status === "paused" && !item.file && item.fileHandle) {
        try {
          if (item.fileHandle.queryPermission) {
            const perm = await item.fileHandle.queryPermission({
              mode: "read",
            });
            if (perm !== "granted") {
              const req = await item.fileHandle.requestPermission({
                mode: "read",
              });
              if (req !== "granted") {
                failed++;
                continue;
              }
            }
          }
          const file = await item.fileHandle.getFile();
          item.file = file;
          item.status = "queued";
          resumed++;
        } catch {
          failed++;
        }
      } else if (item.status === "paused" && item.file) {
        item.status = "queued";
        resumed++;
      }
    }

    this.notify();
    this.processQueue();
    return { resumed, failed };
  }

  /**
   * Matches freshly selected folder or files to interrupted jobs (Safari, Firefox, phones)
   */
  public async matchAndResumeFiles(
    files: FileList | File[],
    parentId: string | null = null,
    existingFiles: (
      | string
      | { name: string; size: number; parentId?: string | null }
    )[] = [],
  ): Promise<{ matched: number; newEnqueued: number }> {
    const fileArray = Array.from(files);
    let matchedCount = 0;
    const unmatched: File[] = [];

    for (const file of fileArray) {
      const interruptedItem = this.queue.find(
        (q) =>
          !q.file &&
          areNamesEquivalent(q.name, file.name) &&
          q.size === file.size &&
          (!q.lastModified ||
            Math.abs(q.lastModified - file.lastModified) < 2000),
      );

      if (interruptedItem) {
        interruptedItem.file = file;
        interruptedItem.initialSize = file.size;
        interruptedItem.initialLastModified = file.lastModified;
        interruptedItem.status = "queued";
        matchedCount++;
      } else {
        unmatched.push(file);
      }
    }

    if (unmatched.length > 0) {
      this.enqueueFiles(unmatched, parentId, existingFiles);
    }

    this.notify();
    this.processQueue();
    return { matched: matchedCount, newEnqueued: unmatched.length };
  }

  public enqueueFiles(
    files: FileList | File[],
    parentId: string | null = null,
    existingFiles: (
      string | { name: string; size: number; parentId?: string | null }
    )[] = [],
    fileHandles?: FileSystemFileHandle[],
  ) {
    const normParentId = parentId || null;

    // Prioritize clean canonical names without copy suffixes so canonical names are processed first
    const fileArray = Array.from(files).sort((a, b) => {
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
      return 0;
    });

    const passedExisting = existingFiles
      .map((e) =>
        typeof e === "string"
          ? { name: e, size: -1, parentId: normParentId }
          : {
              name: e.name,
              size: e.size,
              parentId:
                e.parentId !== undefined ? e.parentId || null : normParentId,
            },
      )
      .filter((e) => (e.parentId || null) === normParentId);

    // Merge passed existing files with vault items matching target parent
    const combinedExisting = [
      ...passedExisting,
      ...this.existingVaultItems.filter(
        (i) => (i.parentId || null) === normParentId,
      ),
    ];

    const currentEntries = combinedExisting.map((e) => ({
      name: e.name,
      size: e.size,
    }));

    for (let idx = 0; idx < fileArray.length; idx++) {
      const file = fileArray[idx];
      const handle = fileHandles?.[idx];
      const uploadId = `up_${Date.now()}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

      // 1. Check Junk Filter (Section 8)
      const junkCheck = checkJunkFile(file.name, this.junkFilterEnabled);
      if (junkCheck.isJunk) {
        this.queue.push({
          id: uploadId,
          file,
          name: file.name,
          parentId,
          size: file.size,
          lastModified: file.lastModified,
          progress: 100,
          bytesUploaded: 0,
          speed: 0,
          status: "ignored",
          subStatus: "done",
          ignoredReason: junkCheck.reason,
        });
        continue;
      }

      // 2. Prevent Duplicate Uploads: check if exact file already exists in vault or in session
      const cleanFileName = file.name.trim().toLowerCase();
      const dot = file.name.lastIndexOf(".");
      const ext = dot > 0 ? file.name.slice(dot).toLowerCase() : "";
      const base = (dot > 0 ? file.name.slice(0, dot) : file.name)
        .replace(/\s*\(\d+\)$/, "")
        .replace(/\s*-\s*copy$/i, "")
        .trim()
        .toLowerCase();

      const hasCopySuffix =
        /\s*\(\d+\)$/i.test(dot > 0 ? file.name.slice(0, dot) : file.name) ||
        /\s*-\s*copy$/i.test(dot > 0 ? file.name.slice(0, dot) : file.name);

      const matchesDuplicateEntry = (entryName: string, entrySize: number) => {
        const nLow = entryName.trim().toLowerCase();
        if (nLow === cleanFileName) return true;
        if (entrySize >= 0 && entrySize !== file.size) return false;
        const nDot = entryName.lastIndexOf(".");
        const nExt = nDot > 0 ? entryName.slice(nDot).toLowerCase() : "";
        if (nExt !== ext) return false;
        const nBase = (nDot > 0 ? entryName.slice(0, nDot) : entryName)
          .replace(/\s*\(\d+\)$/, "")
          .replace(/\s*-\s*copy$/i, "")
          .trim()
          .toLowerCase();
        return nBase === base;
      };

      const matchingExisting = combinedExisting.find((ex) =>
        matchesDuplicateEntry(ex.name, ex.size),
      );

      const matchingInQueue = this.queue.find((q) => {
        const qParent = q.parentId || null;
        if (normParentId !== qParent) return false;
        // Check all active non-failed items in queue (including hashing, processing, committing, etc.)
        if (
          q.status === "cancelled" ||
          q.status === "error" ||
          q.status === "failed"
        ) {
          return false;
        }
        return matchesDuplicateEntry(q.name, q.size);
      });

      const isAlreadyInCurrentNames = currentEntries.some((entry) =>
        matchesDuplicateEntry(entry.name, entry.size),
      );

      if (matchingExisting || matchingInQueue || isAlreadyInCurrentNames) {
        // If queue item had a duplicate suffix like (1) and this incoming file has the clean canonical name, promote the queue item's name
        if (matchingInQueue) {
          const qDot = matchingInQueue.name.lastIndexOf(".");
          const qNameBase =
            qDot > 0
              ? matchingInQueue.name.slice(0, qDot)
              : matchingInQueue.name;
          const qHasCopy =
            /\s*\(\d+\)$/i.test(qNameBase) || /\s*-\s*copy$/i.test(qNameBase);
          if (qHasCopy && !hasCopySuffix) {
            matchingInQueue.name = file.name;
          }
        }

        console.log(
          `[uploader] Skipping duplicate upload: ${file.name} (already in target folder or queue)`,
        );
        this.queue.push({
          id: uploadId,
          file,
          name: file.name,
          parentId,
          size: file.size,
          lastModified: file.lastModified,
          createdAt: Date.now(),
          progress: 100,
          bytesUploaded: file.size,
          speed: 0,
          status: "skipped",
          subStatus: "done",
        });
        continue;
      }

      // Only normalize copy suffix (1)/-copy to clean canonical name when that canonical name doesn't collide
      const canonicalCandidate = hasCopySuffix
        ? `${
            dot > 0
              ? file.name
                  .slice(0, dot)
                  .replace(/\s*\(\d+\)$/, "")
                  .replace(/\s*-\s*copy$/i, "")
                  .trim()
              : file.name
          }${ext}`
        : file.name;

      const hasCanonicalCollision =
        canonicalCandidate.trim().toLowerCase() !== cleanFileName &&
        currentEntries.some(
          (n) =>
            n.name.trim().toLowerCase() ===
            canonicalCandidate.trim().toLowerCase(),
        );

      const targetName = hasCanonicalCollision ? file.name : canonicalCandidate;

      if (
        currentEntries.some(
          (n) => n.name.trim().toLowerCase() === targetName.trim().toLowerCase(),
        )
      ) {
        this.queue.push({
          id: uploadId,
          file,
          name: file.name,
          parentId,
          size: file.size,
          lastModified: file.lastModified,
          createdAt: Date.now(),
          progress: 100,
          bytesUploaded: file.size,
          speed: 0,
          status: "skipped",
          subStatus: "done",
        });
        continue;
      }

      currentEntries.push({ name: targetName, size: file.size });
      combinedExisting.push({
        name: targetName,
        size: file.size,
        parentId: normParentId,
      });

      const queueItem: UploadQueueItem = {
        id: uploadId,
        file,
        name: targetName,
        parentId,
        size: file.size,
        lastModified: file.lastModified,
        createdAt: Date.now(),
        progress: 0,
        bytesUploaded: 0,
        speed: 0,
        status: "queued",
        initialSize: file.size,
        initialLastModified: file.lastModified,
        fileHandle: handle,
      };

      if (handle) {
        idb.saveFileHandle(uploadId, handle).catch(() => {});
      }

      this.queue.push(queueItem);
    }

    this.notify();
    this.processQueue();
  }

  public pause(id: string) {
    const item = this.queue.find((q) => q.id === id);
    if (
      item &&
      (item.status === "uploading" ||
        item.status === "queued" ||
        item.status === "hashing" ||
        item.status === "processing")
    ) {
      item.status = "paused";
      item.subStatus = undefined;
      item.cooldownEndsAt = undefined;
      this.activeUploadIds.delete(id);
      this.activeRunTokens.delete(id);
      if (item.abortController) {
        try {
          item.abortController.abort();
        } catch {}
      }
      this.syncLockState();
      this.notify();
      this.sendKeepalive();
      this.processQueue();
    }
  }

  public pauseAll() {
    for (const item of this.queue) {
      if (
        item.status === "uploading" ||
        item.status === "queued" ||
        item.status === "hashing" ||
        item.status === "processing"
      ) {
        item.status = "paused";
        item.subStatus = undefined;
        item.cooldownEndsAt = undefined;
        this.activeUploadIds.delete(item.id);
        this.activeRunTokens.delete(item.id);
        if (item.abortController) {
          try {
            item.abortController.abort();
          } catch {}
        }
      }
    }
    this.syncLockState();
    this.notify();
    this.sendKeepalive();
  }

  public resume(id: string) {
    const item = this.queue.find((q) => q.id === id);
    if (item && (item.status === "paused" || item.status === "failed")) {
      item.status = "queued";
      item.subStatus = undefined;
      item.cooldownEndsAt = undefined;
      item.error = undefined;
      this.notify();
      this.processQueue();
    }
  }

  public resumeAll() {
    for (const item of this.queue) {
      if (item.status === "paused" || item.status === "failed") {
        item.status = "queued";
        item.subStatus = undefined;
        item.cooldownEndsAt = undefined;
        item.error = undefined;
      }
    }
    this.notify();
    this.processQueue();
  }

  public retryFailed() {
    for (const item of this.queue) {
      if (item.status === "failed") {
        item.status = "queued";
        item.subStatus = undefined;
        item.cooldownEndsAt = undefined;
        item.error = undefined;
      }
    }
    this.notify();
    this.processQueue();
  }

  public retryItem(id: string) {
    this.resume(id);
  }

  public cleanupNotice: {
    type: "success" | "warning";
    message: string;
    failedUploadId?: string;
    unremovableMessageIds?: number[];
    isRetrying?: boolean;
    remainingCount?: number;
  } | null = null;

  public async cancel(id: string) {
    const idx = this.queue.findIndex((q) => q.id === id);
    if (idx !== -1) {
      const item = this.queue[idx];
      this.activeUploadIds.delete(id);
      this.activeRunTokens.delete(id);
      item.status = "cancelled";
      item.subStatus = "cleaning" as any;
      item.abortController?.abort();
      this.syncLockState();
      this.notify();
      this.processQueue();

      let totalDeleted = 0;
      let totalBytes = 0;
      let totalFailed = 0;
      const unremovableIds: number[] = [];
      const failedReasons: string[] = [];
      let remaining = 1;

      try {
        while (remaining > 0) {
          const res = await api.cancelUpload(id, 15);
          totalDeleted += res.deletedCount || 0;
          totalBytes += res.deletedBytes || 0;
          if (res.failedMessages) {
            totalFailed += res.failedMessages.length;
            res.failedMessages.forEach((f) => {
              if (!unremovableIds.includes(f.messageId))
                unremovableIds.push(f.messageId);
              if (!failedReasons.includes(f.error)) failedReasons.push(f.error);
            });
          }
          if (res.over48HoursMessages) {
            res.over48HoursMessages.forEach((o) => {
              if (!unremovableIds.includes(o.messageId))
                unremovableIds.push(o.messageId);
              if (!failedReasons.includes(o.error)) failedReasons.push(o.error);
            });
          }
          remaining = res.remainingCount ?? 0;
          if ((res.deletedCount || 0) === 0) {
            break;
          }
        }
      } catch (err: any) {
        failedReasons.push(err.message || "Network error");
      }

      await idb.deleteUploadJob(id).catch(() => {});
      await idb.deleteFileHandle(id).catch(() => {});
      item.subStatus = undefined;

      if (totalFailed === 0 && unremovableIds.length === 0 && remaining === 0) {
        const mb = (totalBytes / (1024 * 1024)).toFixed(1);
        this.cleanupNotice = {
          type: "success",
          message: `Cancelled — ${mb} MB removed from Telegram`,
        };
      } else {
        const reasonStr =
          failedReasons.length > 0 ? `: ${failedReasons.join("; ")}` : "";
        const idListStr =
          unremovableIds.length > 0
            ? ` (Message IDs: ${unremovableIds.slice(0, 5).join(", ")}${unremovableIds.length > 5 ? "..." : ""})`
            : "";
        this.cleanupNotice = {
          type: "warning",
          message: `Cleanup incomplete — ${remaining || totalFailed || unremovableIds.length} piece(s) could not be removed${reasonStr}${idListStr}`,
          failedUploadId: id,
          unremovableMessageIds: unremovableIds,
          remainingCount: remaining || totalFailed || unremovableIds.length,
        };
      }
      this.notify();
    }
  }

  public async dismiss(id: string) {
    const idx = this.queue.findIndex((q) => q.id === id);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      await idb.deleteUploadJob(id).catch(() => {});
      await idb.deleteFileHandle(id).catch(() => {});
      this.notify();
    }
  }

  public async dismissAllFailed() {
    const failed = this.queue.filter((q) => q.status === "failed");
    this.queue = this.queue.filter((q) => q.status !== "failed");
    for (const f of failed) {
      await idb.deleteUploadJob(f.id).catch(() => {});
      await idb.deleteFileHandle(f.id).catch(() => {});
    }
    this.notify();
  }

  public async cancelAll() {
    const active = this.queue.filter(
      (q) =>
        q.status !== "verified" &&
        q.status !== "done" &&
        q.status !== "skipped" &&
        q.status !== "ignored" &&
        q.status !== "cancelled",
    );
    for (const item of active) {
      await this.cancel(item.id);
    }
  }

  public sendKeepalive() {
    const activeOrPausedIds = this.queue
      .filter(
        (q) =>
          q.status !== "verified" &&
          q.status !== "ignored" &&
          q.status !== "cancelled",
      )
      .map((q) => q.id);
    if (activeOrPausedIds.length > 0) {
      api.keepaliveUploads(activeOrPausedIds).catch(() => {});
    }
  }

  public getActiveOrPausedUploadIds(): string[] {
    return this.queue
      .filter(
        (q) =>
          q.status !== "verified" &&
          q.status !== "ignored" &&
          q.status !== "cancelled",
      )
      .map((q) => q.id);
  }

  public async retryCleanup(id: string) {
    if (this.cleanupNotice) {
      this.cleanupNotice.isRetrying = true;
      this.notify();
    }

    let totalDeleted = 0;
    let totalBytes = 0;
    let totalFailed = 0;
    const unremovableIds: number[] = [];
    const failedReasons: string[] = [];
    let remaining = 1;

    try {
      while (remaining > 0) {
        const res = await api.cancelUpload(id, 15);
        totalDeleted += res.deletedCount || 0;
        totalBytes += res.deletedBytes || 0;
        if (res.failedMessages) {
          totalFailed += res.failedMessages.length;
          res.failedMessages.forEach((f) => {
            if (!unremovableIds.includes(f.messageId))
              unremovableIds.push(f.messageId);
            if (!failedReasons.includes(f.error)) failedReasons.push(f.error);
          });
        }
        if (res.over48HoursMessages) {
          res.over48HoursMessages.forEach((o) => {
            if (!unremovableIds.includes(o.messageId))
              unremovableIds.push(o.messageId);
            if (!failedReasons.includes(o.error)) failedReasons.push(o.error);
          });
        }
        remaining = res.remainingCount ?? 0;
        if ((res.deletedCount || 0) === 0) {
          break;
        }
      }

      if (totalFailed === 0 && unremovableIds.length === 0 && remaining === 0) {
        const mb = (totalBytes / (1024 * 1024)).toFixed(1);
        this.cleanupNotice = {
          type: "success",
          message: `Cleaned up — ${mb} MB removed from Telegram`,
        };
      } else {
        const reasonStr =
          failedReasons.length > 0 ? `: ${failedReasons.join("; ")}` : "";
        const idListStr =
          unremovableIds.length > 0
            ? ` (Message IDs: ${unremovableIds.slice(0, 5).join(", ")}${unremovableIds.length > 5 ? "..." : ""})`
            : "";
        this.cleanupNotice = {
          type: "warning",
          message: `Still failed${reasonStr}, ${remaining || totalFailed || unremovableIds.length} piece(s) left${idListStr}`,
          failedUploadId: id,
          unremovableMessageIds: unremovableIds,
          remainingCount: remaining || totalFailed || unremovableIds.length,
        };
      }
    } catch (err: any) {
      this.cleanupNotice = {
        type: "warning",
        message: `Still failed: ${err.message || "Network error"}, ${this.cleanupNotice?.remainingCount || 1} piece(s) left`,
        failedUploadId: id,
      };
    }
    this.notify();
  }

  public clearCleanupNotice() {
    this.cleanupNotice = null;
    this.notify();
  }

  public cancelItem(id: string) {
    this.cancel(id);
  }

  public get isPaused(): boolean {
    return (
      this.queue.length > 0 && this.queue.some((q) => q.status === "paused")
    );
  }

  public exportUploadLogCsv(): string {
    const headers = [
      "ID",
      "File Name",
      "Size (bytes)",
      "Status",
      "SubStatus",
      "Progress %",
      "Error",
      "Verified At",
    ];
    const rows = this.queue.map((q) => [
      q.id,
      `"${q.name.replace(/"/g, '""')}"`,
      q.size,
      q.status,
      q.subStatus || "",
      q.progress,
      `"${(q.error || q.ignoredReason || "").replace(/"/g, '""')}"`,
      q.verifiedAt || "",
    ]);
    const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `televault-upload-session-report-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return csv;
  }

  public clearFinished() {
    this.queue = this.queue.filter(
      (q) =>
        q.status !== "verified" &&
        q.status !== "skipped" &&
        q.status !== "ignored" &&
        q.status !== "cancelled",
    );
    this.notify();
  }

  private async processQueue() {
    if (!this.masterKey) return;
    if (!this.isOnline) {
      this.syncLockState();
      return;
    }

    // Check budget guard auto-pause (Section 5.5)
    if (budgetGuard.getStatus().isPaused) {
      for (const item of this.queue) {
        if (item.status === "queued") {
          item.subStatus = "budget_paused";
        }
      }
      this.syncLockState();
      this.throttledNotify(true);
      return;
    }

    this.syncLockState();

    if (this.activeUploadIds.size >= this.maxConcurrentFiles) return;

    const nextItem = this.queue.find(
      (q) => q.status === "queued" && q.file && !this.activeUploadIds.has(q.id),
    );
    if (!nextItem) {
      if (
        this.activeUploadIds.size === 0 &&
        this.activeVerifications.size === 0
      ) {
        releaseWakeLock().catch(() => {});
      }
      return;
    }

    // Multi-tab coordination via on-demand Web Locks
    if (!webLockCoordinator.getIsLeader()) {
      if (webLockCoordinator.getIsBlockedByOtherTab()) {
        for (const item of this.queue) {
          if (item.status === "queued") {
            item.subStatus = "waiting_tab" as any;
          }
        }
        this.throttledNotify(true);
      }
      return;
    }

    this.activeUploadIds.add(nextItem.id);
    const runToken = ++this.runTokenCounter;
    this.activeRunTokens.set(nextItem.id, runToken);
    acquireWakeLock().catch(() => {});
    nextItem.status = "hashing";
    nextItem.subStatus = "hashing";
    this.notify();

    try {
      await this.uploadFile(nextItem);
      if (this.activeRunTokens.get(nextItem.id) === runToken) {
        this.recordSuccess();
      }
    } catch (err: any) {
      if (this.activeRunTokens.get(nextItem.id) !== runToken) {
        return;
      }
      if (
        (nextItem.status as UploadStatus) === "paused" ||
        (nextItem.status as UploadStatus) === "cancelled" ||
        nextItem.abortController?.signal.aborted ||
        err?.name === "AbortError" ||
        err?.message?.includes("aborted")
      ) {
        return;
      }

      const isRateLimit =
        err?.status === 429 ||
        Boolean(err?.isRateLimit) ||
        /rate limit|429|busy|too many requests|retry after|flood/i.test(
          err?.message || "",
        );

      const isServerBusy =
        (err?.status >= 500 && err?.status <= 599) ||
        Boolean(err?.isServerBusy) ||
        /500|502|503|504|timeout|gateway|server/i.test(err?.message || "");

      const isTrueNetwork =
        (typeof navigator !== "undefined" && !navigator.onLine) ||
        Boolean(err?.isTrueNetworkError) ||
        /offline|failed to fetch|network/i.test(err?.message || "");

      if (isRateLimit) {
        // Requirement 4: Rate-limit (429) waits must NEVER count toward retryCount!
        this.recordBackoff();
        nextItem.status = "paused";
        nextItem.subStatus = "rate_limited";
        let retryAfterSec = 5;
        if (err?.retryAfter && typeof err.retryAfter === "number") {
          retryAfterSec = err.retryAfter;
        } else {
          const m = String(err?.message || "").match(/retry after (\d+)/i);
          if (m) retryAfterSec = parseInt(m[1], 10);
        }
        nextItem.cooldownEndsAt = Date.now() + retryAfterSec * 1000;
        nextItem.error = `Telegram cooling down — resuming in ${retryAfterSec}s`;
        this.throttledNotify(true);
        setTimeout(() => {
          if (
            nextItem.status === "paused" &&
            nextItem.subStatus === "rate_limited"
          ) {
            nextItem.status = "queued";
            nextItem.subStatus = undefined;
            nextItem.cooldownEndsAt = undefined;
            this.processQueue();
          }
        }, retryAfterSec * 1000);
      } else if (isServerBusy && (nextItem.retryCount || 0) < 5) {
        this.recordBackoff();
        nextItem.status = "paused";
        nextItem.subStatus = "server_busy";
        nextItem.error = "Server busy — retrying";
        nextItem.retryCount = (nextItem.retryCount || 0) + 1;
        const delay = Math.min(
          30000,
          2000 * Math.pow(1.5, nextItem.retryCount),
        );
        setTimeout(() => {
          if (
            nextItem.status === "paused" &&
            nextItem.subStatus === "server_busy"
          ) {
            nextItem.status = "queued";
            nextItem.subStatus = undefined;
            this.processQueue();
          }
        }, delay);
      } else if (isTrueNetwork && (nextItem.retryCount || 0) < 5) {
        this.recordBackoff();
        nextItem.status = "paused";
        nextItem.subStatus = "waiting_connection";
        nextItem.error = "Waiting for connection…";
        nextItem.retryCount = (nextItem.retryCount || 0) + 1;
        const delay = Math.min(
          30000,
          3000 * Math.pow(1.5, nextItem.retryCount),
        );
        setTimeout(() => {
          if (
            nextItem.status === "paused" &&
            nextItem.subStatus === "waiting_connection"
          ) {
            nextItem.status = "queued";
            nextItem.subStatus = undefined;
            this.processQueue();
          }
        }, delay);
      } else {
        nextItem.status = "failed";
        nextItem.failedAt = Date.now();
        nextItem.retryCount = (nextItem.retryCount || 0) + 1;
        nextItem.technicalError = formatDetailedTechnicalError(
          err,
          nextItem.retryCount,
        );
        nextItem.error = formatPlainEnglishError(err);
        idb
          .getUploadJobs()
          .then((jobs) => {
            const rec = jobs.find((j) => j.id === nextItem.id);
            if (rec) {
              rec.status = "failed";
              rec.error = nextItem.error;
              rec.failedAt = nextItem.failedAt;
              rec.retryCount = nextItem.retryCount;
              rec.technicalError = nextItem.technicalError;
              rec.updatedAt = Date.now();
              idb.saveUploadJob(rec).catch(() => {});
            }
          })
          .catch(() => {});
      }
      this.notify();
    } finally {
      if (this.activeRunTokens.get(nextItem.id) === runToken) {
        this.activeRunTokens.delete(nextItem.id);
        this.activeUploadIds.delete(nextItem.id);
      }
      this.syncLockState();
      this.processQueue();
    }
  }

  private async uploadFile(item: UploadQueueItem) {
    if (item.status === "cancelled") return;
    item.abortController = new AbortController();
    const file = item.file!;
    const mk = this.masterKey!;

    // 0. Handle 0-byte files (Section 5.6 & 8)
    const isZeroByte = file.size === 0;

    // 1. Prepare Single-Pass Incremental SHA-256 Hasher (Section 5.3)
    const incrementalHasher = createIncrementalSha256();

    const chunkSize = CHUNK_PLAIN;
    const totalChunks = isZeroByte
      ? 0
      : calculateChunkCount(file.size, chunkSize);

    // 2. Load or initialize UploadJobRecord from IDB / Server (Section 5.1)
    let jobRecord: UploadJobRecord | null =
      (await idb.getUploadJobs()).find((j) => j.id === item.id) || null;

    let itemIdHex: string;
    let fileIdHex: string;

    if (!jobRecord) {
      const itemIdBytes = randomBytes(16);
      itemIdHex = bytesToHex(itemIdBytes);
      fileIdHex = itemIdHex;

      // Calculate first 1 MiB fingerprint for dedupe/matching
      const firstMibFp = await calculateFirstMibFingerprint(file, (b) =>
        sha256Sync(b),
      );

      jobRecord = {
        id: item.id,
        itemId: itemIdHex,
        fileIdHex,
        name: file.name,
        size: file.size,
        mime: file.type || "application/octet-stream",
        lastModified: file.lastModified,
        sha256: "", // will be computed in single pass
        firstMibFingerprint: firstMibFp,
        chunkSize,
        totalChunks,
        confirmedChunks: [],
        status: "uploading",
        parentId: item.parentId,
        updatedAt: Date.now(),
      };
      await idb.saveUploadJob(jobRecord);
    } else {
      itemIdHex = jobRecord.itemId;
      fileIdHex = jobRecord.fileIdHex;

      // Server sync on resume (Section 5.1): sync with pending_chunks
      try {
        const serverStatus = await api.getPendingUpload(
          jobRecord.id,
          item.abortController?.signal,
        );
        if (serverStatus.ok && Array.isArray(serverStatus.chunks)) {
          for (const sc of serverStatus.chunks) {
            if (!jobRecord.confirmedChunks.some((c) => c.idx === sc.idx)) {
              jobRecord.confirmedChunks.push({
                idx: sc.idx,
                messageId: sc.messageId,
                fileId: sc.fileId,
                size: sc.size || chunkSize,
              });
            }
          }
        }
      } catch {}
    }

    // Upfront duplicate content check: only pre-hash when an item with matching size exists
    // (or only hashes are loaded), saving a full extra disk read on unique files.
    let upfrontSha256: string | null = null;
    const mayHaveDuplicate =
      (this.existingVaultItems.length === 0 && this.existingHashes.size > 0) ||
      this.existingVaultItems.some(
        (ex) =>
          ex.size === file.size &&
          (ex.parentId || null) === (item.parentId || null),
      );
    if (
      mayHaveDuplicate &&
      file.size <= 150 * 1024 * 1024 &&
      !isZeroByte &&
      jobRecord.confirmedChunks.length === 0
    ) {
      try {
        const preHasher = createIncrementalSha256();
        const HASH_SLICE = 4 * 1024 * 1024;
        for (let offset = 0; offset < file.size; offset += HASH_SLICE) {
          if (
            (item.status as UploadStatus) === "paused" ||
            (item.status as UploadStatus) === "cancelled" ||
            item.abortController?.signal.aborted
          ) {
            return;
          }
          const sliceBuf = await file
            .slice(offset, Math.min(offset + HASH_SLICE, file.size))
            .arrayBuffer();
          await updateIncrementalHashYielding(preHasher, new Uint8Array(sliceBuf));
        }
        upfrontSha256 = preHasher.digestHex();
      } catch (e) {
        // Fall back to single-pass stream check
      }
    }

    if (upfrontSha256) {
      const isDuplicate =
        (this.existingVaultItems.length === 0 &&
          this.existingHashes.has(upfrontSha256)) ||
        this.existingVaultItems.some(
          (ex) =>
            ex.sha256 === upfrontSha256 &&
            (ex.parentId || null) === (item.parentId || null),
        );
      if (isDuplicate) {
        console.log(
          `[uploader] Skipping duplicate upload by upfront SHA-256 match: ${item.name} (${upfrontSha256})`,
        );
        await idb.deleteUploadJob(jobRecord.id).catch(() => {});
        await idb.deleteFileHandle(jobRecord.id).catch(() => {});
        item.status = "skipped";
        item.subStatus = "done";
        item.progress = 100;
        item.bytesUploaded = file.size;
        this.throttledNotify(true);
        return;
      }
    }

    const fileKey = await deriveSubkey(mk, `file/${fileIdHex}`);
    const manifestKey = await deriveSubkey(mk, "manifest");
    const thumbKey = await deriveSubkey(mk, "thumb");

    const { isRealVideoItem } = await import("../utils/previewBatchService");
    const isVideo = isRealVideoItem({ name: file.name, mime: file.type });
    const needsVideoPreview = isVideo && file.size > 10 * 1024 * 1024;
    let companionFile: File | undefined = undefined;
    if (isVideo) {
      const compItem = this.queue.find(
        (q) =>
          q.id !== item.id &&
          q.file &&
          !isRealVideoItem({ name: q.file.name, mime: q.file.type }) &&
          areLivePhotoCompanions(file.name, q.file.name),
      );
      if (compItem && compItem.file) {
        companionFile = compItem.file;
      }
    }

    // Generate video preview early (for videos > 10 MB, in parallel with chunk uploads)
    const mediaMetaPromise = processMediaFile(file, companionFile);
    let earlyPreviewError: any = null;
    const previewPromise = needsVideoPreview
      ? Promise.race([
          (async () => {
            try {
              const { generateVideoPreviewWithFallback } =
                await import("./webcodecsPreview");
              return await generateVideoPreviewWithFallback(
                file,
                file.name,
                undefined,
                undefined,
                item.abortController?.signal,
              );
            } catch (e: any) {
              earlyPreviewError = e;
              console.warn(
                "[uploader] Early video preview generation error:",
                e,
              );
              return null;
            }
          })(),
          new Promise<null>((r) => setTimeout(() => r(null), 90000)),
        ])
      : Promise.resolve(null);

    item.status = "uploading";
    item.subStatus = "uploading";
    item.totalChunks = totalChunks;
    item.uploadedChunks = jobRecord.confirmedChunks.length;
    this.throttledNotify(true);

    const confirmedChunks = [...jobRecord.confirmedChunks];
    let startTime = Date.now();
    let bytesSentSinceStart = confirmedChunks.reduce(
      (acc, c) => acc + (c.size || chunkSize),
      0,
    );

    // 4. Single-Pass Read, Incremental Hashing, Encryption & Uploading (Section 5.3)
    // Rolling window for accurate real-time upload speed calculation (Fix 9)
    const rollingSamples: Array<{ time: number; bytes: number }> = [];

    interface PreparedChunk {
      idx: number;
      plaintextChunk: Uint8Array;
      encryptedChunk: Uint8Array;
    }

    let nextChunkPromise: Promise<PreparedChunk | null> | null = null;

    const prepareChunkData = async (idx: number): Promise<PreparedChunk> => {
      const cStart = idx * chunkSize;
      const cEnd = Math.min(cStart + chunkSize, file.size);
      const sliceBlob = file.slice(cStart, cEnd);
      const sliceBuf = await sliceBlob.arrayBuffer().catch((err) => {
        throw new Error(
          `Failed to read source file chunk: ${err.message || "Permission/I/O error"}`,
        );
      });
      const plaintextChunk = new Uint8Array(sliceBuf);
      const encryptedChunk = await encryptChunk(
        fileKey,
        hexToBytes(jobRecord.fileIdHex),
        idx,
        totalChunks,
        plaintextChunk,
      );
      return { idx, plaintextChunk, encryptedChunk };
    };

    for (let i = 0; i < totalChunks; i++) {
      if (
        (item.status as UploadStatus) === "cancelled" ||
        item.abortController?.signal.aborted
      ) {
        return;
      }

      if ((item.status as UploadStatus) === "paused") {
        jobRecord.status = "paused";
        await idb.saveUploadJob(jobRecord);
        return;
      }

      if (!this.queue.some((q) => q.id === item.id)) {
        api.cancelUpload(jobRecord.id).catch(() => {});
        return;
      }

      // Check budget guard
      if (budgetGuard.getStatus().isPaused) {
        item.status = "paused";
        item.subStatus = "budget_paused";
        jobRecord.status = "paused";
        await idb.saveUploadJob(jobRecord);
        this.throttledNotify(true);
        return;
      }

      const start = i * chunkSize;
      const end = Math.min(start + chunkSize, file.size);

      let plaintextChunk: Uint8Array | null = null;
      let encryptedChunk: Uint8Array;

      // Check if this chunk was already confirmed
      const alreadyConfirmed = confirmedChunks.find((c) => c.idx === i);
      if (alreadyConfirmed) {
        // Chunk already confirmed on Telegram: DO NOT RE-UPLOAD (Invariant I3)
        const sliceBlob = file.slice(start, end);
        const sliceBuf = await sliceBlob.arrayBuffer().catch((err) => {
          throw new Error(
            `Failed to read source file chunk: ${err.message || "Permission/I/O error"}`,
          );
        });
        await updateIncrementalHashYielding(
          incrementalHasher,
          new Uint8Array(sliceBuf),
        );
        continue;
      }

      if (nextChunkPromise) {
        let prepared: PreparedChunk | null = await nextChunkPromise;
        nextChunkPromise = null;
        if (prepared && prepared.idx === i) {
          plaintextChunk = prepared.plaintextChunk;
          encryptedChunk = prepared.encryptedChunk;
        } else {
          prepared = null;
          item.subStatus = "encrypting";
          this.throttledNotify();
          const preparedFresh = await prepareChunkData(i);
          plaintextChunk = preparedFresh.plaintextChunk;
          encryptedChunk = preparedFresh.encryptedChunk;
        }
        prepared = null;
      } else {
        item.subStatus = "encrypting";
        this.throttledNotify();
        const preparedFresh = await prepareChunkData(i);
        plaintextChunk = preparedFresh.plaintextChunk;
        encryptedChunk = preparedFresh.encryptedChunk;
      }

      // Feed Incremental SHA-256 Hasher in bounded 2 MiB slices so UI interactions stay smooth,
      // then immediately release the plaintext buffer before uploading ciphertext to Telegram.
      await updateIncrementalHashYielding(incrementalHasher, plaintextChunk);
      plaintextChunk = null;

      // Only pre-read/pre-encrypt chunk i + 1 for moderate files without concurrent verification,
      // preventing 48-64 MiB buffer overlap on large videos or batched uploads.
      if (
        file.size <= 64 * 1024 * 1024 &&
        this.activeVerifications.size === 0 &&
        i + 1 < totalChunks &&
        !confirmedChunks.some((c) => c.idx === i + 1)
      ) {
        nextChunkPromise = prepareChunkData(i + 1).catch(() => null);
      }

      // Upload chunk with temporary error retries
      item.subStatus = "uploading";
      this.throttledNotify();

      let uploadRes: {
        messageId: number;
        fileId: string;
        size: number;
      } | null = null;
      let networkRetries = 0;
      let rateLimitRetries = 0;
      const MAX_NETWORK_RETRIES = 5;
      const MAX_RATE_LIMIT_RETRIES = 60; // Allow sufficient rate-limit cooldowns without dropping upload
      let lastChunkError = "";

      while (
        !uploadRes &&
        networkRetries < MAX_NETWORK_RETRIES &&
        rateLimitRetries < MAX_RATE_LIMIT_RETRIES
      ) {
        if (
          (item.status as UploadStatus) === "cancelled" ||
          item.abortController?.signal.aborted
        ) {
          return;
        }

        if ((item.status as UploadStatus) === "paused") {
          jobRecord.status = "paused";
          await idb.saveUploadJob(jobRecord);
          return;
        }

        if (!this.queue.some((q) => q.id === item.id)) {
          api.cancelUpload(jobRecord.id).catch(() => {});
          return;
        }

        try {
          uploadRes = await api.uploadChunk(
            jobRecord.id,
            i,
            encryptedChunk,
            (chunkLoaded, chunkTotal) => {
              const plainChunkSize = end - start;
              const ratio =
                chunkTotal > 0 ? Math.min(1, chunkLoaded / chunkTotal) : 0;
              // Reserve final 10% of the chunk's bytes until Telegram confirms receipt
              const creditedChunkBytes = Math.round(
                plainChunkSize * ratio * 0.9,
              );
              const totalSent = bytesSentSinceStart + creditedChunkBytes;
              item.bytesUploaded = Math.min(file.size, totalSent);
              item.progress = Math.min(
                98,
                Math.round((item.bytesUploaded / file.size) * 100),
              );

              // Real-time rolling window speed calculation (recent 3.5s window)
              const now = Date.now();
              rollingSamples.push({ time: now, bytes: totalSent });
              const cutoff = now - 3500;
              while (
                rollingSamples.length > 2 &&
                rollingSamples[0].time < cutoff
              ) {
                rollingSamples.shift();
              }
              if (rollingSamples.length >= 2) {
                const earliest = rollingSamples[0];
                const dt = (now - earliest.time) / 1000;
                const db = totalSent - earliest.bytes;
                if (dt >= 0.3 && db >= 0) {
                  item.speed = Math.round(db / dt);
                  const remainingBytes = file.size - item.bytesUploaded;
                  item.etaSeconds = Math.round(
                    remainingBytes / Math.max(1, item.speed),
                  );
                }
              }
              this.throttledNotify();
            },
            file.name,
            item.abortController?.signal,
          );
          budgetGuard.record(1, 2);
        } catch (err: any) {
          if (
            (item.status as UploadStatus) === "cancelled" ||
            item.abortController?.signal.aborted ||
            err?.name === "AbortError" ||
            err?.message?.includes("aborted")
          ) {
            return;
          }
          lastChunkError = err?.message || String(err);
          const isRateLimit =
            err?.status === 429 ||
            (err instanceof UploadNetworkError && err.status === 429) ||
            /rate limit|429|too many requests|flood/i.test(lastChunkError);

          if (isRateLimit) {
            rateLimitRetries++;
            rollingSamples.length = 0; // Reset rolling speed during rate-limit cooldown
            item.speed = 0;
            let retryAfterSec = 5;
            if (err?.retryAfter && typeof err.retryAfter === "number") {
              retryAfterSec = err.retryAfter;
            } else {
              const match = lastChunkError.match(/retry after (\d+)/i);
              if (match) {
                retryAfterSec = parseInt(match[1], 10);
              } else {
                retryAfterSec = Math.min(
                  60,
                  Math.round(5 * Math.pow(1.3, rateLimitRetries)),
                );
              }
            }

            const waitMs = (retryAfterSec + 1) * 1000;
            item.subStatus = "rate_limited";
            item.cooldownEndsAt = Date.now() + waitMs;
            this.throttledNotify(true);
            await new Promise<void>((resolve) => {
              const sig = item.abortController?.signal;
              if (sig?.aborted) return resolve();
              const onAbort = () => {
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(() => {
                sig?.removeEventListener("abort", onAbort);
                resolve();
              }, waitMs);
              sig?.addEventListener("abort", onAbort, { once: true });
            });
            item.cooldownEndsAt = undefined;
            if (
              (item.status as UploadStatus) === "paused" ||
              (item.status as UploadStatus) === "cancelled" ||
              item.abortController?.signal.aborted
            ) {
              if ((item.status as UploadStatus) === "paused") {
                jobRecord.status = "paused";
                await idb.saveUploadJob(jobRecord);
              }
              return;
            }
            item.subStatus = "uploading";
            this.throttledNotify(true);
          } else if (err instanceof UploadNetworkError && err.isTemporary) {
            networkRetries++;
            const waitMs = Math.min(30000, 2000 * Math.pow(2, networkRetries));
            if (
              err.isServerBusy ||
              (err.status && err.status >= 500 && err.status <= 599) ||
              /500|502|503|504|server|busy|gateway/i.test(lastChunkError)
            ) {
              item.subStatus = "server_busy";
            } else {
              item.subStatus = "waiting_connection";
            }
            this.throttledNotify(true);
            await new Promise<void>((resolve) => {
              const sig = item.abortController?.signal;
              if (sig?.aborted) return resolve();
              const onAbort = () => {
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(() => {
                sig?.removeEventListener("abort", onAbort);
                resolve();
              }, waitMs);
              sig?.addEventListener("abort", onAbort, { once: true });
            });
            if (
              (item.status as UploadStatus) === "paused" ||
              (item.status as UploadStatus) === "cancelled" ||
              item.abortController?.signal.aborted
            ) {
              if ((item.status as UploadStatus) === "paused") {
                jobRecord.status = "paused";
                await idb.saveUploadJob(jobRecord);
              }
              return;
            }
            item.subStatus = "uploading";
            this.throttledNotify(true);
          } else {
            throw err;
          }
        }
      }

      if (!uploadRes) {
        if (
          (item.status as UploadStatus) === "cancelled" ||
          item.abortController?.signal.aborted
        ) {
          return;
        }
        throw new Error(
          `Chunk ${i} upload failed: ${lastChunkError || "Exceeded maximum retry attempts"}`,
        );
      }

      confirmedChunks.push({
        idx: i,
        messageId: uploadRes.messageId,
        fileId: uploadRes.fileId,
        size: uploadRes.size,
      });

      jobRecord.confirmedChunks = confirmedChunks;
      jobRecord.updatedAt = Date.now();
      await idb.saveUploadJob(jobRecord);

      bytesSentSinceStart += end - start;
      item.uploadedChunks = confirmedChunks.length;
      item.bytesUploaded = Math.min(file.size, bytesSentSinceStart);
      item.progress = Math.min(
        98,
        Math.round((confirmedChunks.length / totalChunks) * 100),
      );
      this.throttledNotify();
    }

    // 5. Finalize Full File SHA-256 and Source File Integrity Check (Section 5.6 & 8)
    const finalSha256 = isZeroByte
      ? "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
      : incrementalHasher.digestHex();

    // Duplicate Content Check: if this exact content already exists in the target folder
    const isDuplicateContent =
      (this.existingVaultItems.length === 0 &&
        this.existingHashes.has(finalSha256)) ||
      this.existingVaultItems.some(
        (ex) =>
          ex.sha256 === finalSha256 &&
          (ex.parentId || null) === (item.parentId || null),
      );
    if (isDuplicateContent && totalChunks > 0) {
      console.log(
        `[uploader] Skipping duplicate upload by SHA-256 match: ${item.name} (${finalSha256})`,
      );
      api.cancelUpload(jobRecord.id).catch(() => {});
      await idb.deleteUploadJob(jobRecord.id).catch(() => {});
      await idb.deleteFileHandle(jobRecord.id).catch(() => {});
      item.status = "skipped";
      item.subStatus = "done";
      item.progress = 100;
      item.bytesUploaded = file.size;
      this.throttledNotify(true);
      return;
    }

    // Source modification check: verify size and lastModified did not change mid-upload
    if (
      (item.initialSize !== undefined && file.size !== item.initialSize) ||
      (item.initialLastModified !== undefined &&
        file.lastModified !== item.initialLastModified)
    ) {
      throw new Error(
        "Changed during upload (file modified or replaced during transfer)",
      );
    }

    // 6. Extract media metadata & thumbnail (bounded so slow/corrupt headers cannot stall upload)
    const fallbackMeta = {
      width: null as number | null,
      height: null as number | null,
      durationMs: null as number | null,
      takenAt: new Date(file.lastModified).toISOString(),
      thumbnailBytes: new Uint8Array(0),
      thumbHash: null as string | null,
      previewReason: null as string | null,
    };
    const mediaMeta = await new Promise<Awaited<typeof mediaMetaPromise>>(
      (resolve, reject) => {
        const sig = item.abortController?.signal;
        if (sig?.aborted) {
          reject(new Error("Upload aborted"));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error("Upload aborted"));
        };
        const timer = setTimeout(() => {
          sig?.removeEventListener("abort", onAbort);
          resolve(fallbackMeta as any);
        }, 20_000);
        sig?.addEventListener("abort", onAbort, { once: true });
        mediaMetaPromise
          .then((res) => {
            clearTimeout(timer);
            sig?.removeEventListener("abort", onAbort);
            resolve(res);
          })
          .catch((err) => {
            clearTimeout(timer);
            sig?.removeEventListener("abort", onAbort);
            reject(err);
          });
      },
    );

    // 7. Encrypt Manifest & Thumbnail (and upload preview if available)
    if (
      (item.status as UploadStatus) === "cancelled" ||
      item.abortController?.signal.aborted
    ) {
      return;
    }
    item.status = "committing";
    item.subStatus = "committing";
    item.progress = 98;
    this.throttledNotify(true);

    let previewInfo: PreviewInfo | null = null;
    const previewChunksForDb: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }> = [];

    // Video preview: await the single upload-time preview attempt (videos > 10 MB only)
    if (needsVideoPreview) {
      try {
        item.subStatus = "making_preview";
        this.throttledNotify(true);
        const prevRes = await Promise.race([
          previewPromise,
          new Promise<null>((r) => setTimeout(() => r(null), 60000)),
        ]);

        if (item.abortController?.signal?.aborted) {
          throw new Error("Cancelled by user");
        }

        if (prevRes && prevRes.blob) {
          const previewKey = await deriveSubkey(
            mk,
            `file/${fileIdHex}/preview`,
          );
          const pBytes = new Uint8Array(await prevRes.blob.arrayBuffer());
          const pSha256 = prevRes.sha256;
          const pEnc = await encryptChunk(
            previewKey,
            hexToBytes(fileIdHex),
            0,
            1,
            pBytes,
          );

          const previewExt = prevRes.blob.type?.includes("webm") ? "webm" : "mp4";
          // Upload preview chunk to ${uploadId}_prev with idx 1000
          const pUpRes = await api.uploadChunk(
            `${jobRecord.id}_prev`,
            1000,
            pEnc,
            undefined,
            `prev_${file.name}.${previewExt}`,
            item.abortController?.signal,
          );

          previewInfo = {
            kind: "video",
            mime: prevRes.blob.type || "video/mp4",
            width: prevRes.width,
            height: prevRes.height,
            durationMs: prevRes.durationMs,
            size: pBytes.byteLength,
            sha256: pSha256,
            chunks: [
              {
                idx: 1000,
                messageId: pUpRes.messageId,
                fileId: pUpRes.fileId,
                size: pEnc.byteLength,
              },
            ],
            generator: (prevRes.generator as any) || "webcodecs-360p",
            version: 2,
            isSampled: prevRes.isSampled,
            hasAudio: prevRes.hasAudio,
            generatedAt: new Date().toISOString(),
          };
          previewChunksForDb.push({
            idx: 1000,
            messageId: pUpRes.messageId,
            fileId: pUpRes.fileId,
            size: pEnc.byteLength,
          });
          item.previewStatus = "ready";
          item.previewReason = undefined;
        } else if (earlyPreviewError) {
          throw earlyPreviewError;
        } else {
          item.previewStatus = "missing";
          item.previewReason = "Preview timed out";
        }
      } catch (prevErr: any) {
        if (
          prevErr?.message === "Cancelled by user" ||
          item.abortController?.signal?.aborted
        ) {
          throw prevErr;
        }
        console.warn(
          "[uploader] Video preview creation at upload skipped:",
          prevErr,
        );
        const errMsg = prevErr?.message || "Encoder failure";
        previewInfo = null;
        item.previewStatus = "missing";
        item.previewReason = errMsg.startsWith("Preview not possible")
          ? errMsg
          : `Preview not possible: ${errMsg}`;
        item.previewError = errMsg;
        item.previewDiagnostic = {
          step: "encode",
          error: errMsg,
        };
      }
    }

    confirmedChunks.sort((a, b) => a.idx - b.idx);
    jobRecord.confirmedChunks = confirmedChunks;

    const manifest: ItemManifest = {
      v: 2,
      id: jobRecord.itemId,
      kind: "file",
      parentId: item.parentId ?? null,
      name: item.name,
      mime: file.type || "application/octet-stream",
      size: file.size,
      sha256: finalSha256,
      chunkSize,
      chunks: confirmedChunks.map((c) => ({
        messageId: c.messageId,
        fileId: c.fileId,
        size: c.size,
      })),
      takenAt: mediaMeta.takenAt,
      uploadedAt: new Date().toISOString(),
      modifiedAt: file.lastModified
        ? new Date(file.lastModified).toISOString()
        : null,
      verifiedAt: null, // Requirement 2: Never set verifiedAt before read-back verification succeeds
      verifyMethod: null,
      width: mediaMeta.width,
      height: mediaMeta.height,
      durationMs: mediaMeta.durationMs,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
      thumbHash: mediaMeta.thumbHash || null,
      preview: previewInfo,
      previewReason: item.previewReason || mediaMeta.previewReason || null,
    };

    const encryptedManifest = await encryptManifest(
      manifestKey,
      hexToBytes(jobRecord.itemId),
      1,
      manifest,
    );

    const encryptedThumb = await encryptThumbnail(
      thumbKey,
      hexToBytes(jobRecord.itemId),
      mediaMeta.thumbnailBytes,
    );

    // 8. Idempotent Commit to D1 (Section 5.2)
    if (
      (item.status as UploadStatus) === "cancelled" ||
      item.abortController?.signal.aborted
    ) {
      return;
    }
    await api.commitItem(
      {
        id: jobRecord.itemId,
        manifest: bytesToHex(encryptedManifest),
        thumb: bytesToHex(encryptedThumb),
        chunks: [...confirmedChunks, ...previewChunksForDb],
        sizeBytes: file.size,
        chunkCount: totalChunks,
        uploadId: jobRecord.id,
      },
      item.abortController?.signal,
    );
    const commitWrites =
      1 +
      3 +
      (encryptedThumb.length > 0 ? 2 : 0) +
      (confirmedChunks.length + previewChunksForDb.length) * 3;
    budgetGuard.record(1, commitWrites);
    item.committedManifest = manifest;

    // 9. Read-Back Verification (Invariant I1: Pipelined asynchronously so next file can upload)
    this.verifyReadbackAsync(
      item,
      jobRecord,
      manifest,
      fileKey,
      manifestKey,
      finalSha256,
      totalChunks,
      mediaMeta.thumbnailBytes,
    ).catch((err) => {
      // Invariant I1: Any verification failure must be shown and retried, never hidden
      this.activeVerifications.delete(item.id);
      if (
        this.activeUploadIds.size === 0 &&
        this.activeVerifications.size === 0
      ) {
        releaseWakeLock().catch(() => {});
      }
      item.status = "failed";
      item.subStatus = undefined;
      item.failedAt = Date.now();
      item.error = formatPlainEnglishError(err);
      item.technicalError = formatDetailedTechnicalError(err, item.retryCount);
      this.throttledNotify(true);
    });
  }

  private async verifyReadbackAsync(
    item: UploadQueueItem,
    jobRecord: UploadJobRecord,
    manifest: ItemManifest,
    fileKey: CryptoKey,
    manifestKey: CryptoKey,
    finalSha256: string,
    totalChunks: number,
    thumbnailBytes: Uint8Array,
  ) {
    this.activeVerifications.add(item.id);
    item.status = "verifying";
    item.subStatus = "verifying";
    item.progress = 99;
    this.throttledNotify(true);

    const orderedChunks = [...jobRecord.confirmedChunks].sort(
      (a, b) => a.idx - b.idx,
    );

    if (totalChunks > 0) {
      let verifyAttempts = 0;
      let rateLimitWaits = 0;
      let conflictRetries = 0;
      let expectedRev = manifest.rev || 1;
      const maxVerifyAttempts = 3;
      let lastErr: any = null;

      while (verifyAttempts < maxVerifyAttempts) {
        verifyAttempts++;
        try {
          const readbackHasher = createIncrementalSha256();
          // Bound background read-back concurrency to 1 while an upload or another verification runs
          // so multiple 16 MiB chunks do not stack in browser memory or compete with upload traffic.
          const CONCURRENCY =
            this.activeUploadIds.size > 0 || this.activeVerifications.size > 1
              ? 1
              : Math.min(2, orderedChunks.length);
          const decryptedMap = new Array<Uint8Array | undefined>(
            orderedChunks.length,
          );
          let nextDownloadIdx = 0;
          let nextHashIdx = 0;
          let isDrainingHashes = false;

          const drainHashes = async () => {
            if (isDrainingHashes) return;
            isDrainingHashes = true;
            try {
              while (
                nextHashIdx < orderedChunks.length &&
                decryptedMap[nextHashIdx] !== undefined
              ) {
                const hashIdx = nextHashIdx++;
                const plainBytes = decryptedMap[hashIdx]!;
                decryptedMap[hashIdx] = undefined;
                await updateIncrementalHashYielding(readbackHasher, plainBytes);
              }
            } finally {
              isDrainingHashes = false;
            }
          };

          const workers = Array.from({ length: CONCURRENCY }, async () => {
            while (true) {
              const i = nextDownloadIdx++;
              if (i >= orderedChunks.length) return;
              const c = orderedChunks[i];
              const downloadedBytes = await api.downloadChunk(c.fileId);
              budgetGuard.recordRequest(1);

              let decryptedChunk: Uint8Array;
              try {
                decryptedChunk = await decryptChunk(
                  fileKey,
                  hexToBytes(jobRecord.fileIdHex),
                  c.idx,
                  totalChunks,
                  downloadedBytes,
                );
              } catch (decErr: any) {
                throw new Error(
                  `Read-back mismatch on chunk ${c.idx} - expected valid chunk, got corrupt payload (${decErr?.message || "integrity check failed"})`,
                );
              }

              decryptedMap[i] = decryptedChunk;
              await drainHashes();
            }
          });

          await Promise.all(workers);
          await drainHashes();

          const readbackSha256 = readbackHasher.digestHex();
          if (readbackSha256 !== finalSha256) {
            throw new Error(
              `Read-back mismatch on chunk 0 - expected ${finalSha256.slice(0, 8)}... got ${readbackSha256.slice(0, 8)}...`,
            );
          }

          // Update manifest with verifiedAt (bumping expectedRev -> nextRev)
          const verifiedAt = new Date().toISOString();
          while (true) {
            const nextRev = expectedRev + 1;
            manifest.verifiedAt = verifiedAt;
            manifest.verifyMethod = "readback";
            manifest.rev = nextRev;

            const updatedEncryptedManifest = await encryptManifest(
              manifestKey,
              hexToBytes(jobRecord.itemId),
              nextRev,
              manifest,
            );

            try {
              await api.updateItem(
                jobRecord.itemId,
                bytesToHex(updatedEncryptedManifest),
                expectedRev,
              );
              budgetGuard.record(1, 2);
              break;
            } catch (putErr: any) {
              if (
                putErr?.status === 409 &&
                typeof putErr?.currentRev === "number" &&
                conflictRetries < 2
              ) {
                conflictRetries++;
                expectedRev = putErr.currentRev;
                continue;
              }
              throw putErr;
            }
          }
          lastErr = null;
          break;
        } catch (err: any) {
          lastErr = err;
          // If mismatch or non-retryable error, fail immediately
          if (
            String(err?.message || "").includes("Verification mismatch") ||
            String(err?.message || "").includes("Read-back mismatch")
          ) {
            break;
          }
          const isRateLimit =
            err?.status === 429 ||
            Boolean(err?.isRateLimit) ||
            /429|rate limit|retry after|too many requests/i.test(
              err?.message || "",
            );
          if (isRateLimit && rateLimitWaits < 12) {
            rateLimitWaits++;
            verifyAttempts--;
            const waitSec =
              typeof err?.retryAfter === "number" && err.retryAfter > 0
                ? err.retryAfter
                : 5;
            await new Promise((r) => setTimeout(r, (waitSec + 1) * 1000));
            continue;
          }
          if (verifyAttempts < maxVerifyAttempts) {
            await new Promise((r) => setTimeout(r, 2000 * verifyAttempts));
          }
        }
      }

      if (lastErr) {
        throw lastErr;
      }
    } else {
      // 0-byte file: verified without chunks
      manifest.verifiedAt = new Date().toISOString();
      manifest.verifyMethod = "readback";
      manifest.rev = 2;
      const updatedEncryptedManifest = await encryptManifest(
        manifestKey,
        hexToBytes(jobRecord.itemId),
        2,
        manifest,
      );
      await api.updateItem(
        jobRecord.itemId,
        bytesToHex(updatedEncryptedManifest),
        1,
      );
      budgetGuard.record(1, 2);
    }

    // Clean up IndexedDB upload record
    await idb.deleteUploadJob(jobRecord.id);
    await idb.deleteFileHandle(jobRecord.id).catch(() => {});

    // Cache thumbnail locally
    await idb.setCachedThumb(jobRecord.itemId, thumbnailBytes);

    item.status = "verified";
    item.subStatus = "verified";
    item.progress = 100;
    item.bytesUploaded = item.size;
    item.verifiedAt = manifest.verifiedAt || undefined;
    item.committedManifest = manifest;
    this.existingHashes.add(finalSha256);
    if (
      !this.existingVaultItems.some(
        (ex) =>
          ex.sha256 === finalSha256 &&
          (ex.parentId || null) === (item.parentId || null),
      )
    ) {
      this.existingVaultItems.push({
        name: item.name,
        size: item.size,
        parentId: item.parentId || null,
        sha256: finalSha256,
      });
    }
    this.activeVerifications.delete(item.id);
    if (
      this.activeUploadIds.size === 0 &&
      this.activeVerifications.size === 0
    ) {
      releaseWakeLock().catch(() => {});
    }
    this.throttledNotify(true);

    if (this.onItemCommittedCallback) {
      this.onItemCommittedCallback(manifest, 2);
    }

    // Requirement B: Generate lightweight preview at upload time
    const { isRealVideoItem } = await import("../utils/previewBatchService");
    const uploadFileObj = item.file;
    if (
      uploadFileObj &&
      uploadFileObj.size > 10 * 1024 * 1024 &&
      isRealVideoItem(manifest) &&
      this.masterKey &&
      !manifest.preview &&
      item.previewStatus !== "missing" &&
      item.previewStatus !== "ready"
    ) {
      this.generateUploadPreview(
        item,
        uploadFileObj,
        manifest,
        this.masterKey,
      ).catch((err) => {
        console.warn(`Background preview error for ${manifest.name}:`, err);
      });
    }
  }

  private async generateUploadPreview(
    item: UploadQueueItem,
    file: File,
    manifest: ItemManifest,
    masterKey: CryptoKey,
  ): Promise<void> {
    item.previewStatus = "making";
    item.subStatus = "making_preview";
    this.throttledNotify(true);

    let currentStep = "file_read";
    let uploadedPreviewId: string | null = null;

    try {
      const { generateVideoPreviewWithFallback } =
        await import("./webcodecsPreview");
      const prevResult = await generateVideoPreviewWithFallback(
        file,
        file.name,
        undefined,
        (s) => {
          currentStep = s;
        },
      );

      if (!prevResult) {
        throw new Error("Preview generation returned null");
      }

      currentStep = "preview_upload";
      const previewKey = await deriveSubkey(
        masterKey,
        `file/${manifest.id}/preview`,
      );
      const fileIdBytes = hexToBytes(manifest.id);
      const previewBytes = new Uint8Array(await prevResult.blob.arrayBuffer());
      const encChunk = await encryptChunk(
        previewKey,
        fileIdBytes,
        0,
        1,
        previewBytes,
      );

      const previewMime = prevResult.blob.type || "video/mp4";
      const previewExt = previewMime.includes("webm") ? "webm" : "mp4";
      const uploadId = `prev_${manifest.id}_${Date.now()}`;
      uploadedPreviewId = uploadId;
      const uploadRes = await api.uploadChunk(
        uploadId,
        1000,
        encChunk,
        undefined,
        `prev_${file.name}.${previewExt}`,
      );

      // Read-back verification of preview chunk
      currentStep = "readback_verification";
      const downloadedCipher = await api.downloadChunk(uploadRes.fileId);
      const decryptedPreview = await decryptChunk(
        previewKey,
        fileIdBytes,
        0,
        1,
        downloadedCipher,
      );
      const actualPreviewSha = sha256Sync(decryptedPreview);
      if (actualPreviewSha !== prevResult.sha256) {
        throw new Error(
          "Preview read-back verification failed: SHA-256 mismatch",
        );
      }

      currentStep = "manifest_revision";
      const baseRev = manifest.rev || 2;
      const newRev = baseRev + 1;
      const updatedManifest: ItemManifest = {
        ...manifest,
        rev: newRev,
        preview: {
          kind: "video",
          mime: previewMime,
          width: prevResult.width,
          height: prevResult.height,
          durationMs: prevResult.durationMs,
          size: prevResult.size,
          sha256: prevResult.sha256,
          generator: (prevResult.generator as any) || "webcodecs-360p",
          version: 2,
          generatedAt: new Date().toISOString(),
          isSampled: prevResult.isSampled,
          hasAudio: prevResult.hasAudio,
          chunks: [
            {
              idx: 1000,
              messageId: uploadRes.messageId,
              fileId: uploadRes.fileId,
              size: encChunk.byteLength,
            },
          ],
        },
        previewReason: null,
      };

      const manifestKey = await deriveSubkey(masterKey, "manifest");
      const encManifest = await encryptManifest(
        manifestKey,
        fileIdBytes,
        newRev,
        updatedManifest,
      );

      await api.updateItem(updatedManifest.id, bytesToHex(encManifest), baseRev, [
        {
          idx: 1000,
          messageId: uploadRes.messageId,
          fileId: uploadRes.fileId,
          size: encChunk.byteLength,
        },
      ]);
      uploadedPreviewId = null;

      item.committedManifest = updatedManifest;
      item.previewStatus = "ready";
      item.previewReason = undefined;
      item.previewDiagnostic = undefined;
      item.subStatus = "verified";
      this.throttledNotify(true);

      if (this.onItemCommittedCallback) {
        this.onItemCommittedCallback(updatedManifest, newRev);
      }
    } catch (err: any) {
      if (uploadedPreviewId) {
        api.cancelUpload(uploadedPreviewId).catch(() => {});
      }
      console.warn(
        `Preview creation failed for ${file.name} at step ${currentStep}:`,
        err,
      );
      const reason = err?.message || "Preview creation skipped";
      item.previewStatus = "missing";
      item.previewReason = reason.startsWith("Preview not possible")
        ? reason
        : `Preview not possible: ${reason}`;
      item.previewError = reason;
      item.previewDiagnostic = {
        step: currentStep,
        error: reason,
      };
      item.subStatus = "verified";
      this.throttledNotify(true);

      // Persist truthful status in D1 manifest
      try {
        const baseRev = manifest.rev || 2;
        const newRev = baseRev + 1;
        const failedManifest: ItemManifest = {
          ...manifest,
          rev: newRev,
          preview: null,
          previewReason: item.previewReason,
        };
        const manifestKey = await deriveSubkey(masterKey, "manifest");
        const encManifest = await encryptManifest(
          manifestKey,
          hexToBytes(manifest.id),
          newRev,
          failedManifest,
        );
        await api.updateItem(
          failedManifest.id,
          bytesToHex(encManifest),
          baseRev,
        );
        item.committedManifest = failedManifest;
        if (this.onItemCommittedCallback) {
          this.onItemCommittedCallback(failedManifest, newRev);
        }
      } catch {}
    }
  }

  public async retryPreview(item: UploadQueueItem): Promise<void> {
    if (!item.file || !this.masterKey) return;
    const manifest = item.committedManifest;
    if (!manifest) return;
    return this.generateUploadPreview(
      item,
      item.file,
      manifest,
      this.masterKey,
    );
  }
}

export const uploadManager = new UploadManager();

if (typeof window !== "undefined") {
  (window as any).__uploadManager = uploadManager;
}
