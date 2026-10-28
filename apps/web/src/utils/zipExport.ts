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
 * Downloads and decrypts an individual item with chunk pipelining.
 */
async function fetchAndDecryptItem(
  item: ItemManifest,
  masterKey: CryptoKey,
): Promise<Uint8Array> {
  const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
  const fileIdBytes = hexToBytes(item.id);
  const totalChunks = item.chunks?.length || 0;
  if (totalChunks === 0) return new Uint8Array(0);

  const fetchChunk = async (idx: number): Promise<Uint8Array> => {
    const c = item.chunks[idx];
    const cipherBytes = await api.downloadChunk(c.fileId);
    return decryptChunk(fileKey, fileIdBytes, idx, totalChunks, cipherBytes);
  };

  const decryptedChunks: Uint8Array[] = [];
  let totalBytes = 0;

  let nextChunkPromise = totalChunks > 1 ? fetchChunk(1) : null;
  let currentBytes = await fetchChunk(0);
  decryptedChunks.push(currentBytes);
  totalBytes += currentBytes.byteLength;

  for (let idx = 1; idx < totalChunks; idx++) {
    const nextIdx = idx + 1;
    const chunkToFetchNext = nextIdx < totalChunks ? fetchChunk(nextIdx) : null;
    currentBytes = await nextChunkPromise!;
    nextChunkPromise = chunkToFetchNext;
    decryptedChunks.push(currentBytes);
    totalBytes += currentBytes.byteLength;
  }

  const fullBuffer = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of decryptedChunks) {
    fullBuffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return fullBuffer;
}

/**
 * Creates a streaming ZIP Response using client-zip with an AsyncIterable generator.
 * Files are pipelined with concurrency (pre-fetching file N+1 while file N is yielded),
 * dramatically accelerating folder exports while strictly bounding RAM usage.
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
  if (total === 0) {
    async function* emptyGenerator() {}
    return downloadZip(emptyGenerator());
  }

  // 2. Async generator yielding each file with overlapping prefetching
  async function* fileGenerator() {
    let nextFilePromise: Promise<Uint8Array> | null =
      total > 1 ? fetchAndDecryptItem(filesToExport[1].item, masterKey) : null;

    let currentBuffer = await fetchAndDecryptItem(
      filesToExport[0].item,
      masterKey,
    );

    for (let i = 0; i < total; i++) {
      const { item, relativePath } = filesToExport[i];
      onProgress?.({
        current: i + 1,
        total,
        currentName: item.name,
        stage: "downloading",
      });

      if (i > 0) {
        currentBuffer = await nextFilePromise!;
        const nextIdx = i + 1;
        nextFilePromise =
          nextIdx < total
            ? fetchAndDecryptItem(filesToExport[nextIdx].item, masterKey)
            : null;
      }

      yield {
        name: relativePath,
        input: currentBuffer,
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
 * falls back to response.blob() when unsupported. Returns null if user explicitly cancels picker.
 */
export async function exportItemsAsZip(
  options: ZipExportOptions,
): Promise<Blob | Response | null> {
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
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return null;
      }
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
