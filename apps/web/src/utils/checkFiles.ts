// "Check my files" Engine (Section 6.2 - Invariant I5)

import { ItemManifest } from "@televault/crypto";
import { streamHashFile } from "./incrementalHasher";

export type FileCheckStatus =
  | "verified" // In vault and verified
  | "unverified" // In vault but not verified yet
  | "trashed" // Only in Trash
  | "missing" // Not in vault
  | "unreadable"; // Cannot read file

export interface FileCheckResult {
  fileName: string;
  relativePath?: string;
  size: number;
  lastModified: number;
  sha256?: string;
  status: FileCheckStatus;
  vaultItemId?: string;
  error?: string;
}

export interface CheckFilesProgress {
  processed: number;
  total: number;
  verifiedCount: number;
  unverifiedCount: number;
  trashedCount: number;
  missingCount: number;
  unreadableCount: number;
  currentFileName?: string;
}

export interface CheckFilesResult {
  totalFiles: number;
  verifiedCount: number;
  unverifiedCount: number;
  missingCount: number;
  unreadableCount: number;
  trashedCount: number;
  items: FileCheckResult[];
  timestamp?: string;
}

export class CheckFilesEngine {
  private abortController: AbortController | null = null;

  public cancel() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  public async runCheck(
    files: File[],
    vaultItems: ItemManifest[],
    onProgress?: (progress: CheckFilesProgress) => void,
  ): Promise<FileCheckResult[]> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const results: FileCheckResult[] = [];
    const hashToItem = new Map<string, ItemManifest>();

    for (const item of vaultItems) {
      if (!item.sha256) continue;
      const key = item.sha256.toLowerCase();
      const existing = hashToItem.get(key);
      // Prioritize active (non-trashed) items, and prefer verified over unverified
      if (
        !existing ||
        (existing.trashed && !item.trashed) ||
        (!existing.trashed && !item.trashed && !existing.verifiedAt && Boolean(item.verifiedAt))
      ) {
        hashToItem.set(key, item);
      }
    }

    let verifiedCount = 0;
    let unverifiedCount = 0;
    let trashedCount = 0;
    let missingCount = 0;
    let unreadableCount = 0;

    for (let i = 0; i < files.length; i++) {
      if (signal.aborted) {
        throw new Error("Check cancelled by user");
      }

      const file = files[i];
      const relativePath = (file as any).webkitRelativePath || file.name;

      onProgress?.({
        processed: i,
        total: files.length,
        verifiedCount,
        unverifiedCount,
        trashedCount,
        missingCount,
        unreadableCount,
        currentFileName: file.name,
      });

      try {
        const fileHash = await streamHashFile(file, {
          useCache: true,
          abortSignal: signal,
        });

        const matched = hashToItem.get(fileHash.toLowerCase());

        if (!matched) {
          missingCount++;
          results.push({
            fileName: file.name,
            relativePath,
            size: file.size,
            lastModified: file.lastModified,
            sha256: fileHash,
            status: "missing",
          });
        } else if (matched.trashed) {
          trashedCount++;
          results.push({
            fileName: file.name,
            relativePath,
            size: file.size,
            lastModified: file.lastModified,
            sha256: fileHash,
            status: "trashed",
            vaultItemId: matched.id,
          });
        } else if (matched.verifiedAt) {
          verifiedCount++;
          results.push({
            fileName: file.name,
            relativePath,
            size: file.size,
            lastModified: file.lastModified,
            sha256: fileHash,
            status: "verified",
            vaultItemId: matched.id,
          });
        } else {
          unverifiedCount++;
          results.push({
            fileName: file.name,
            relativePath,
            size: file.size,
            lastModified: file.lastModified,
            sha256: fileHash,
            status: "unverified",
            vaultItemId: matched.id,
          });
        }
      } catch (err: any) {
        if (signal.aborted) throw err;
        unreadableCount++;
        results.push({
          fileName: file.name,
          relativePath,
          size: file.size,
          lastModified: file.lastModified,
          status: "unreadable",
          error: err.message || "Failed to read file",
        });
      }
    }

    onProgress?.({
      processed: files.length,
      total: files.length,
      verifiedCount,
      unverifiedCount,
      trashedCount,
      missingCount,
      unreadableCount,
    });

    return results;
  }

  /**
   * Generates a local CSV string (never sent to server)
   */
  public generateCsvReport(results: FileCheckResult[]): string {
    const headers = [
      "File Name",
      "Relative Path",
      "Size (Bytes)",
      "Last Modified",
      "SHA-256",
      "Status",
      "Vault Item ID",
      "Error / Reason",
    ];

    const rows = results.map((r) => [
      `"${r.fileName.replace(/"/g, '""')}"`,
      `"${(r.relativePath || r.fileName).replace(/"/g, '""')}"`,
      r.size,
      `"${new Date(r.lastModified).toISOString()}"`,
      r.sha256 || "",
      r.status,
      r.vaultItemId || "",
      `"${(r.error || "").replace(/"/g, '""')}"`,
    ]);

    return [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
  }
}

export const checkFilesEngine = new CheckFilesEngine();
