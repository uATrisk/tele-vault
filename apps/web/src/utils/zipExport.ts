import { downloadZip } from "client-zip";
import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
} from "@televault/crypto";
import { api } from "../api";
import { getBreadcrumbs, getDescendantIds } from "./folderTree";

export interface ZipExportProgress {
  current: number;
  total: number;
  currentName: string;
  stage: "downloading" | "compressing" | "done";
}

export interface ZipExportOptions {
  targets: ItemManifest[];
  allItems: ItemManifest[];
  masterKey: CryptoKey;
  suggestedFilename?: string;
  onProgress?: (progress: ZipExportProgress) => void;
}

/**
 * Creates a streaming ZIP Response using client-zip with an AsyncIterable generator.
 * Files are downloaded and decrypted one at a time, avoiding buffering all files in memory.
 */
export async function createZipStream({
  targets,
  allItems,
  masterKey,
  onProgress,
}: Omit<ZipExportOptions, "suggestedFilename">): Promise<Response> {
  // 1. Gather all files to include, computing relative paths
  const filesToExport: Array<{ item: ItemManifest; relativePath: string }> = [];

  for (const target of targets) {
    if (target.kind === "folder") {
      const descendantIds = getDescendantIds(allItems, target.id);
      const descendantFiles = allItems.filter(
        (i) => descendantIds.has(i.id) && i.kind !== "folder" && !i.trashed,
      );

      for (const file of descendantFiles) {
        // Path from target folder down to this file
        const trail = getBreadcrumbs(allItems, file.parentId ?? null);
        const targetIndex = trail.findIndex((c) => c.id === target.id);
        const subPath =
          targetIndex !== -1
            ? trail
                .slice(targetIndex)
                .map((c) => c.name)
                .join("/")
            : target.name;
        filesToExport.push({
          item: file,
          relativePath: `${subPath}/${file.name}`,
        });
      }
    } else {
      filesToExport.push({
        item: target,
        relativePath: target.name,
      });
    }
  }

  const total = filesToExport.length;

  // 2. Async generator yielding each file sequentially
  async function* fileGenerator() {
    for (let i = 0; i < total; i++) {
      const { item, relativePath } = filesToExport[i];
      onProgress?.({
        current: i + 1,
        total,
        currentName: item.name,
        stage: "downloading",
      });

      const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
      const fileIdBytes = hexToBytes(item.id);
      const totalChunks = item.chunks.length;
      const decryptedChunks: Uint8Array[] = [];
      let totalBytes = 0;

      for (let idx = 0; idx < totalChunks; idx++) {
        const c = item.chunks[idx];
        const cipherBytes = await api.downloadChunk(c.fileId);
        const plainBytes = await decryptChunk(
          fileKey,
          fileIdBytes,
          idx,
          totalChunks,
          cipherBytes,
        );
        decryptedChunks.push(plainBytes);
        totalBytes += plainBytes.byteLength;
      }

      const fullBuffer = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of decryptedChunks) {
        fullBuffer.set(chunk, offset);
        offset += chunk.byteLength;
      }

      yield {
        name: relativePath,
        input: fullBuffer,
        lastModified: new Date(item.takenAt || item.uploadedAt),
      };
    }

    onProgress?.({
      current: total,
      total,
      currentName: "Creating ZIP archive...",
      stage: "compressing",
    });
  }

  return downloadZip(fileGenerator());
}

/**
 * Downloads and exports a set of items (files and folders) as a structured ZIP archive.
 * Folder subtrees are preserved hierarchically.
 * If showSaveFilePicker is available in browser, streams directly to disk;
 * falls back to response.blob() when unsupported or cancelled.
 */
export async function exportItemsAsZip(
  options: ZipExportOptions,
): Promise<Blob | Response> {
  const {
    suggestedFilename = `televault-export-${new Date().toISOString().slice(0, 10)}.zip`,
    onProgress,
  } = options;

  let fileHandle: any = null;
  if (typeof window !== "undefined" && "showSaveFilePicker" in window) {
    try {
      fileHandle = await (window as any).showSaveFilePicker({
        suggestedName: suggestedFilename,
        types: [
          {
            description: "ZIP Archive",
            accept: { "application/zip": [".zip"] },
          },
        ],
      });
    } catch {
      // User cancelled picker or permission denied: fallback to standard blob download
      fileHandle = null;
    }
  }

  const zipResponse = await createZipStream(options);

  if (fileHandle && zipResponse.body) {
    try {
      const writable = await fileHandle.createWritable();
      await zipResponse.body.pipeTo(writable);
      onProgress?.({
        current: options.targets.length,
        total: options.targets.length,
        currentName: "Complete",
        stage: "done",
      });
      return zipResponse;
    } catch {
      // Fallback to blob if direct streaming pipe fails
    }
  }

  const zipBlob = await zipResponse.blob();

  onProgress?.({
    current: options.targets.length,
    total: options.targets.length,
    currentName: "Complete",
    stage: "done",
  });

  return zipBlob;
}
