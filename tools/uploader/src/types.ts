import { ItemManifest, PreviewInfo } from "@televault/crypto";

export type CloudflarePlan = "free" | "paid";

export interface FileEntry {
  absolutePath: string;
  relativePath: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  isFolder: boolean;
  parentId?: string | null;
  status:
    "pending" | "uploading" | "verified" | "skipped" | "failed" | "ignored";
  error?: string;
  ignoredReason?: string;
  sha256?: string;
  previewStatus?: "ready" | "missing" | "failed" | "skipped";
}

export interface PersistentJobState {
  uploadId: string;
  fileIdHex: string;
  itemId: string;
  relativePath: string;
  size: number;
  mtimeMs: number;
  uploadedChunks: number[];
  totalChunks: number;
  status: "uploading" | "verified" | "failed";
  sha256?: string;
  previewChunks?: Array<{
    idx: number;
    messageId: number;
    fileId: string;
    size: number;
  }>;
  previewInfo?: PreviewInfo;
}

export interface UploaderStateFile {
  version: 1;
  folderPath: string;
  plan: CloudflarePlan;
  jobs: Record<string, PersistentJobState>; // keyed by relativePath
}

export interface UploaderOptions {
  folder: string;
  workerUrl?: string;
  accessToken?: string;
  passphrase?: string;
  yes?: boolean;
  plan?: CloudflarePlan;
  concurrencyFiles?: number;
  concurrencyChunks?: number;
  generatePreviews?: boolean;
  missingOnly?: boolean;
  stateFilePath?: string;
}

export interface UploadReportRow {
  name: string;
  relativePath: string;
  sizeBytes: number;
  status: "Verified" | "Skipped" | "Failed" | "Ignored";
  sha256: string;
  previewStatus: string;
  reason: string;
  verifiedAt: string;
}
