import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  encryptManifest,
  encryptThumbnail,
  hexToBytes,
  bytesToHex,
  randomBytes,
  createIncrementalSha256,
  CHUNK_PLAIN,
  ItemManifest,
} from "@televault/crypto";
import { WorkerApiClient } from "./api-client";
import { StateManager } from "./state";
import { CliBudgetGuard } from "./budget";
import { PreviewGenerator } from "./previews";
import { FileEntry, UploadReportRow, PersistentJobState } from "./types";

export interface UploadProgressEvent {
  currentFile: string;
  fileIndex: number;
  totalFiles: number;
  fileProgress: number; // 0 - 100
  totalBytesUploaded: number;
  totalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number;
  status: string;
}

export class BulkUploadEngine {
  private apiClient: WorkerApiClient;
  private stateManager: StateManager;
  private budgetGuard: CliBudgetGuard;
  private masterKey: CryptoKey;
  private previewGen: PreviewGenerator;
  private existingHashes: Map<string, string> = new Map(); // sha256 -> itemId
  private folderIdMap: Map<string, string> = new Map(); // relativePath -> itemId

  constructor(
    apiClient: WorkerApiClient,
    stateManager: StateManager,
    budgetGuard: CliBudgetGuard,
    masterKey: CryptoKey,
  ) {
    this.apiClient = apiClient;
    this.stateManager = stateManager;
    this.budgetGuard = budgetGuard;
    this.masterKey = masterKey;
    this.previewGen = new PreviewGenerator(apiClient, masterKey);
  }

  /**
   * Initializes existing vault index to support hash deduplication.
   */
  public async initVaultIndex(
    onProgress?: (msg: string) => void,
  ): Promise<void> {
    onProgress?.("Loading vault catalog for hash deduplication...");
    const items = await this.apiClient.listAllItems(this.masterKey);
    this.budgetGuard.record(1, 0);
    const activeFolders = new Map<string, ItemManifest>();

    for (const item of items) {
      if (item.trashed) continue;
      if (item.sha256) {
        this.existingHashes.set(item.sha256.toLowerCase(), item.id);
      }
      if (item.kind === "folder") {
        activeFolders.set(item.id, item);
      }
    }

    const resolveFolderPath = (
      folderId: string,
      visited = new Set<string>(),
    ): string | null => {
      if (visited.has(folderId)) return null;
      const folder = activeFolders.get(folderId);
      if (!folder) return null;
      visited.add(folderId);
      if (!folder.parentId) return folder.name;
      const parentPath = resolveFolderPath(folder.parentId, visited);
      return parentPath ? `${parentPath}/${folder.name}` : null;
    };

    for (const folder of activeFolders.values()) {
      const fullPath = resolveFolderPath(folder.id);
      if (fullPath) {
        this.folderIdMap.set(fullPath, folder.id);
      }
    }
  }

  /**
   * Creates or ensures a remote folder item exists.
   */
  public async ensureFolder(
    folderRelative: string,
    folderName: string,
    parentRelative: string | null,
  ): Promise<string> {
    if (this.folderIdMap.has(folderRelative)) {
      return this.folderIdMap.get(folderRelative)!;
    }

    const parentId = parentRelative
      ? this.folderIdMap.get(parentRelative) || null
      : null;
    const folderIdHex = bytesToHex(randomBytes(16));

    const manifest: ItemManifest = {
      v: 2,
      id: folderIdHex,
      kind: "folder",
      parentId,
      name: folderName,
      mime: "application/x-directory",
      size: 0,
      sha256: "",
      chunkSize: 0,
      chunks: [],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      trashed: false,
      albumIds: [],
      width: null,
      height: null,
      durationMs: null,
    };

    const manifestKey = await deriveSubkey(this.masterKey, "manifest");
    const encManifest = await encryptManifest(
      manifestKey,
      hexToBytes(folderIdHex),
      1,
      manifest,
    );

    await this.apiClient.commitItem({
      id: folderIdHex,
      manifest: bytesToHex(encManifest),
      chunks: [],
      sizeBytes: 0,
      chunkCount: 0,
    });

    this.budgetGuard.record(1, 2); // Commit = 1 request, 2 D1 writes
    this.folderIdMap.set(folderRelative, folderIdHex);
    return folderIdHex;
  }

  /**
   * Uploads a single file, supporting resumption after kill -9.
   */
  public async uploadFile(
    fileEntry: FileEntry,
    onProgress?: (status: string, pct: number) => void,
  ): Promise<UploadReportRow> {
    const filePath = fileEntry.absolutePath;
    const relPath = fileEntry.relativePath;
    const statBefore = fs.statSync(filePath);

    // 1. Check persistent state
    let job = this.stateManager.getJob(relPath);
    if (
      job &&
      (job.size !== statBefore.size || job.mtimeMs !== statBefore.mtimeMs)
    ) {
      await this.apiClient.cancelUpload(job.uploadId).catch(() => {});
      this.stateManager.removeJob(relPath);
      job = undefined;
    }

    let uploadId: string;
    let itemIdHex: string;
    let fileIdHex: string;

    const chunkRecords: Array<{
      idx: number;
      messageId: number;
      fileId: string;
      size: number;
    }> = [];

    if (!job) {
      uploadId = `up_${Date.now()}_${bytesToHex(randomBytes(6))}`;
      itemIdHex = bytesToHex(randomBytes(16));
      fileIdHex = itemIdHex;

      job = {
        uploadId,
        fileIdHex,
        itemId: itemIdHex,
        relativePath: relPath,
        size: statBefore.size,
        mtimeMs: statBefore.mtimeMs,
        uploadedChunks: [],
        totalChunks:
          Math.ceil(statBefore.size / CHUNK_PLAIN) ||
          (statBefore.size === 0 ? 0 : 1),
        status: "uploading",
      };
      this.stateManager.setJob(relPath, job);
    } else {
      uploadId = job.uploadId;
      itemIdHex = job.itemId;
      fileIdHex = job.fileIdHex;

      // Fetch server pending chunks once to reuse already-uploaded chunks ONLY after verifying read-back
      try {
        const serverPending = await this.apiClient.getPendingUpload(uploadId);
        this.budgetGuard.record(1, 0);
        for (const ch of serverPending.chunks) {
          chunkRecords[ch.idx] = {
            idx: ch.idx,
            messageId: ch.messageId,
            fileId: ch.fileId,
            size: ch.size || 0,
          };
        }
      } catch (err) {
        console.warn(
          `[BulkUploadEngine] Could not sync pending chunks for ${uploadId}:`,
          err,
        );
      }
    }

    const totalChunks = job.totalChunks;
    const fileKey = await deriveSubkey(this.masterKey, `file/${fileIdHex}`);
    const fileIdBytes = hexToBytes(fileIdHex);

    // Read pass: compute incremental SHA-256 and upload unconfirmed chunks
    const hasher = createIncrementalSha256();
    const fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(CHUNK_PLAIN);

    try {
      let chunkIndex = 0;
      let totalBytesRead = 0;

      while (
        totalBytesRead < statBefore.size ||
        (statBefore.size === 0 && chunkIndex === 0)
      ) {
        if (statBefore.size === 0) break;

        const bytesRead = fs.readSync(
          fd,
          buffer,
          0,
          CHUNK_PLAIN,
          totalBytesRead,
        );
        if (bytesRead === 0) break;

        const plainChunk = buffer.subarray(0, bytesRead);
        hasher.update(plainChunk);
        totalBytesRead += bytesRead;

        const plainHash = crypto
          .createHash("sha256")
          .update(plainChunk)
          .digest("hex");

        let confirmed =
          job.uploadedChunks.includes(chunkIndex) &&
          Boolean(chunkRecords[chunkIndex]);

        // If present in server pending_chunks but NOT yet verified read-back locally,
        // verify read-back before trusting it; if verification fails, fall through to re-upload.
        if (!confirmed && chunkRecords[chunkIndex]) {
          try {
            onProgress?.(
              `Verifying resumed chunk ${chunkIndex + 1}/${totalChunks} read-back`,
              Math.round(((chunkIndex + 0.8) / totalChunks) * 80),
            );
            const downloaded = await this.apiClient.downloadChunk(
              chunkRecords[chunkIndex].fileId,
            );
            this.budgetGuard.record(1, 0);
            const decrypted = await decryptChunk(
              fileKey,
              fileIdBytes,
              chunkIndex,
              totalChunks,
              downloaded,
            );
            const decHash = crypto
              .createHash("sha256")
              .update(decrypted)
              .digest("hex");
            if (decHash === plainHash) {
              if (chunkRecords[chunkIndex].size === 0) {
                chunkRecords[chunkIndex].size = plainChunk.byteLength + 28;
              }
              job.uploadedChunks.push(chunkIndex);
              this.stateManager.setJob(relPath, job);
              confirmed = true;
            }
          } catch {
            // Resumed chunk missing or corrupt; re-upload fresh chunk below
          }
        }

        if (!confirmed) {
          onProgress?.(
            `Encrypting chunk ${chunkIndex + 1}/${totalChunks}`,
            Math.round((chunkIndex / totalChunks) * 80),
          );

          // Encrypt chunk
          const encChunk = await encryptChunk(
            fileKey,
            fileIdBytes,
            chunkIndex,
            totalChunks,
            plainChunk,
          );

          // Upload to Worker
          onProgress?.(
            `Uploading chunk ${chunkIndex + 1}/${totalChunks}`,
            Math.round(((chunkIndex + 0.5) / totalChunks) * 80),
          );
          const upRes = await this.apiClient.uploadChunk(
            uploadId,
            chunkIndex,
            encChunk,
            fileEntry.fileName,
          );
          // Chunk upload: 1 request, 2 D1 writes (pending_chunks row + PK index)
          this.budgetGuard.record(1, 2);

          // Read-back verification
          onProgress?.(
            `Verifying chunk ${chunkIndex + 1}/${totalChunks} read-back`,
            Math.round(((chunkIndex + 0.9) / totalChunks) * 80),
          );
          const downloaded = await this.apiClient.downloadChunk(upRes.fileId);
          this.budgetGuard.record(1, 0);
          const decrypted = await decryptChunk(
            fileKey,
            fileIdBytes,
            chunkIndex,
            totalChunks,
            downloaded,
          );

          const decHash = crypto
            .createHash("sha256")
            .update(decrypted)
            .digest("hex");

          if (decHash !== plainHash) {
            throw new Error(`Read-back hash mismatch on chunk ${chunkIndex}!`);
          }

          chunkRecords[chunkIndex] = {
            idx: chunkIndex,
            messageId: upRes.messageId,
            fileId: upRes.fileId,
            size: encChunk.byteLength,
          };

          job.uploadedChunks.push(chunkIndex);
          this.stateManager.setJob(relPath, job);
        } else {
          if (chunkRecords[chunkIndex].size === 0) {
            chunkRecords[chunkIndex].size = plainChunk.byteLength + 28;
          }
          onProgress?.(
            `Chunk ${chunkIndex + 1}/${totalChunks} already confirmed`,
            Math.round((chunkIndex / totalChunks) * 80),
          );
        }

        chunkIndex++;
      }
    } finally {
      fs.closeSync(fd);
    }

    const calculatedSha256 =
      statBefore.size === 0
        ? "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        : hasher.digestHex();
    job.sha256 = calculatedSha256;

    // Detect file changed during upload
    const statAfter = fs.statSync(filePath);
    if (
      statAfter.size !== statBefore.size ||
      statAfter.mtimeMs !== statBefore.mtimeMs
    ) {
      throw new Error(
        `File modified on disk during upload (mtime/size mismatch)`,
      );
    }

    // Dedupe by hash check
    if (
      statBefore.size > 0 &&
      calculatedSha256 &&
      this.existingHashes.has(calculatedSha256.toLowerCase())
    ) {
      const existingId = this.existingHashes.get(
        calculatedSha256.toLowerCase(),
      )!;
      await this.apiClient.cancelUpload(uploadId).catch(() => {});
      this.stateManager.removeJob(relPath);
      return {
        name: fileEntry.fileName,
        relativePath: relPath,
        sizeBytes: statBefore.size,
        status: "Skipped",
        sha256: calculatedSha256,
        previewStatus: "skipped",
        reason: `Deduplicated: identical hash already exists in vault (item ${existingId})`,
        verifiedAt: new Date().toISOString(),
      };
    }

    // Generate and upload preview if applicable
    let previewStatus = "skipped";
    let previewResult: any = null;

    if (this.previewGen.needsPreview(fileEntry.fileName)) {
      onProgress?.("Generating preview...", 85);
      previewResult = await this.previewGen.processPreview(
        filePath,
        fileIdHex,
        uploadId,
        (msg) => onProgress?.(msg, 90),
      );

      if (previewResult) {
        previewStatus = "ready";
        job.previewChunks = previewResult.uploadedChunks;
        job.previewInfo = previewResult.previewInfo;
        this.budgetGuard.record(
          previewResult.uploadedChunks.length,
          previewResult.uploadedChunks.length * 2,
        );
      } else {
        previewStatus = "failed";
      }
    }

    // Prepare Manifest
    const parentId = fileEntry.parentId
      ? this.folderIdMap.get(fileEntry.parentId) || null
      : null;
    const nowIso = new Date().toISOString();

    const manifest: ItemManifest = {
      v: 2,
      id: itemIdHex,
      kind: "file",
      parentId,
      name: fileEntry.fileName,
      mime: this.guessMime(fileEntry.fileName),
      size: statBefore.size,
      sha256: calculatedSha256,
      chunkSize: CHUNK_PLAIN,
      chunks: chunkRecords.map((c) => ({
        messageId: c.messageId,
        fileId: c.fileId,
        size: c.size,
      })),
      takenAt: null,
      uploadedAt: nowIso,
      modifiedAt: new Date(statBefore.mtimeMs).toISOString(),
      verifiedAt: nowIso,
      verifyMethod: "readback",
      width: previewResult?.previewInfo?.width ?? null,
      height: previewResult?.previewInfo?.height ?? null,
      durationMs: previewResult?.previewInfo?.durationMs ?? null,
      trashed: false,
      albumIds: [],
      preview: previewResult?.previewInfo ?? null,
    };

    onProgress?.("Committing item to vault...", 95);
    const manifestKey = await deriveSubkey(this.masterKey, "manifest");
    const encManifest = await encryptManifest(
      manifestKey,
      hexToBytes(itemIdHex),
      1,
      manifest,
    );

    // Generate and encrypt compact thumbnail (<= 16 KB JPEG)
    let encThumbHex: string | undefined;
    try {
      const thumbBytes = await this.previewGen.generateThumbnail(
        fileEntry.absolutePath,
      );
      if (thumbBytes && thumbBytes.length > 0) {
        const thumbKey = await deriveSubkey(this.masterKey, "thumb");
        const encThumb = await encryptThumbnail(
          thumbKey,
          hexToBytes(itemIdHex),
          thumbBytes,
        );
        encThumbHex = bytesToHex(encThumb);
      }
    } catch {
      // Thumbnail failure never blocks original upload
    }

    // Combine original chunks + preview chunks for D1 storage
    const allChunksForDb = [...chunkRecords];
    if (previewResult?.uploadedChunks) {
      allChunksForDb.push(...previewResult.uploadedChunks);
    }

    await this.apiClient.commitItem({
      id: itemIdHex,
      manifest: bytesToHex(encManifest),
      thumb: encThumbHex,
      chunks: allChunksForDb,
      sizeBytes: statBefore.size,
      chunkCount: chunkRecords.length,
      uploadId,
    });

    // Real measured D1 writes on commit:
    // seq_counter (1) + items (3: row + PK id + UNIQUE seq) + thumbs (2 if present) + chunks (2 * M) + delete pending (1 * M)
    const commitWrites =
      1 + 3 + (encThumbHex ? 2 : 0) + allChunksForDb.length * 3;
    this.budgetGuard.record(1, commitWrites);

    // Register hash in catalog
    if (calculatedSha256) {
      this.existingHashes.set(calculatedSha256.toLowerCase(), itemIdHex);
    }

    // Remove job from state file on clean completion
    this.stateManager.removeJob(relPath);

    return {
      name: fileEntry.fileName,
      relativePath: relPath,
      sizeBytes: statBefore.size,
      status: "Verified",
      sha256: calculatedSha256,
      previewStatus,
      reason: "Upload verified and committed intact",
      verifiedAt: nowIso,
    };
  }

  private guessMime(fileName: string): string {
    const ext = (path.extname(fileName) || "").toLowerCase();
    const map: Record<string, string> = {
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".heic": "image/heic",
      ".heif": "image/heif",
      ".dng": "image/x-adobe-dng",
      ".mp4": "video/mp4",
      ".mov": "video/quicktime",
      ".m4v": "video/x-m4v",
      ".mkv": "video/x-matroska",
      ".webm": "video/webm",
      ".pdf": "application/pdf",
      ".zip": "application/zip",
      ".txt": "text/plain",
      ".json": "application/json",
    };
    return map[ext] || "application/octet-stream";
  }
}
