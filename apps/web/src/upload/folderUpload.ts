import {
  ItemManifest,
  encryptManifest,
  hexToBytes,
  bytesToHex,
} from "@televault/crypto";
import { api } from "../api";
import { uploadManager } from "./uploader";
import { getFolderContents, getUniqueName } from "../utils/folderTree";

export interface ScannedUploadFile {
  file: File;
  relativePath: string;
}

/**
 * Synchronously captures DataTransfer entries/files and resolves all dropped files with relative paths.
 */
export function scanDropDataTransfer(
  dataTransfer: DataTransfer | null,
): Promise<ScannedUploadFile[]> | null {
  if (!dataTransfer) return null;
  if (dataTransfer.items && dataTransfer.items.length > 0) {
    return scanDataTransferItems(dataTransfer.items);
  }
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return Promise.resolve(
      Array.from(dataTransfer.files).map((file) => ({
        file,
        relativePath: (file as any).webkitRelativePath || file.name,
      })),
    );
  }
  return null;
}

/**
 * Recursively scans DataTransferItemList for dropped files and folders.
 */
export async function scanDataTransferItems(
  items: DataTransferItemList,
): Promise<ScannedUploadFile[]> {
  const result: ScannedUploadFile[] = [];

  async function traverseEntry(
    entry: any,
    currentPath: string,
    depth = 0,
  ): Promise<void> {
    if (!entry || depth > 32) return;
    if (entry.isFile) {
      try {
        const file: File = await new Promise((resolve, reject) => {
          entry.file(resolve, reject);
        });
        if (file) {
          result.push({
            file,
            relativePath: currentPath ? `${currentPath}/${file.name}` : file.name,
          });
        }
      } catch (err) {
        console.warn(`[folderUpload] Skipping unreadable file ${entry.name}:`, err);
      }
    } else if (entry.isDirectory) {
      try {
        const dirReader = entry.createReader();
        const readEntries = async (): Promise<any[]> => {
          return new Promise((resolve, reject) => {
            dirReader.readEntries(resolve, reject);
          });
        };

        let entries = await readEntries().catch(() => []);
        while (entries.length > 0) {
          for (const childEntry of entries) {
            const nextPath = currentPath
              ? `${currentPath}/${entry.name}`
              : entry.name;
            await traverseEntry(childEntry, nextPath, depth + 1);
          }
          entries = await readEntries().catch(() => []);
        }
      } catch (dirErr) {
        console.warn(`[folderUpload] Skipping unreadable folder ${entry.name}:`, dirErr);
      }
    }
  }

  const pendingFiles = Array.from(items).map((item) => {
    const entry =
      typeof (item as any).webkitGetAsEntry === "function"
        ? (item as any).webkitGetAsEntry()
        : null;
    return {
      entry,
      file: !entry && item.kind === "file" ? item.getAsFile() : null,
    };
  });

  for (const pending of pendingFiles) {
    if (pending.entry) {
      await traverseEntry(pending.entry, "");
    } else if (pending.file) {
      result.push({ file: pending.file, relativePath: pending.file.name });
    }
  }

  return result;
}

/**
 * Handles uploading files with directory paths (from webkitdirectory input or dropped folders).
 * Ensures folder hierarchies are created as zero-chunk folder items, then enqueues files.
 */
export async function uploadFilesWithStructure({
  filesWithPaths,
  rootParentId,
  allItems,
  manifestKey,
  onFolderCreated,
}: {
  filesWithPaths: Array<{ file: File; relativePath: string }>;
  rootParentId: string | null;
  allItems: ItemManifest[];
  manifestKey: CryptoKey;
  onFolderCreated: (folder: ItemManifest) => void;
}): Promise<void> {
  const folderPathToId = new Map<string, string | null>();
  folderPathToId.set("", rootParentId);

  // Keep an in-memory mutable copy of items to resolve duplicates and existing folders
  const dynamicItems = [...allItems];
  const filesByParentId = new Map<string | null, File[]>();

  for (const { file, relativePath } of filesWithPaths) {
    const segments = relativePath.split("/").filter(Boolean);
    // Filename is the last segment
    segments.pop();

    // Traverse and ensure directory segments exist
    let currentParentId = rootParentId;
    let accumulatedPath = "";

    for (const segment of segments) {
      accumulatedPath = accumulatedPath
        ? `${accumulatedPath}/${segment}`
        : segment;

      if (folderPathToId.has(accumulatedPath)) {
        currentParentId = folderPathToId.get(accumulatedPath)!;
      } else {
        // Check if folder already exists in target parent
        const existingFolder = dynamicItems.find(
          (i) =>
            i.kind === "folder" &&
            !i.trashed &&
            (i.parentId || null) === (currentParentId || null) &&
            i.name === segment,
        );

        if (existingFolder) {
          currentParentId = existingFolder.id;
          folderPathToId.set(accumulatedPath, existingFolder.id);
        } else {
          // Create new folder item
          const newFolderId = Array.from(
            crypto.getRandomValues(new Uint8Array(16)),
          )
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");

          const folderManifest: ItemManifest = {
            v: 2,
            id: newFolderId,
            kind: "folder",
            parentId: currentParentId,
            name: segment,
            mime: "application/x-directory",
            size: 0,
            sha256: "",
            chunkSize: 0,
            chunks: [],
            takenAt: null,
            uploadedAt: new Date().toISOString(),
            width: null,
            height: null,
            durationMs: null,
            starred: false,
            favorite: false,
            trashed: false,
            albumIds: [],
          };

          const cipherBytes = await encryptManifest(
            manifestKey,
            hexToBytes(newFolderId),
            1,
            folderManifest,
          );

          await api.commitItem({
            id: newFolderId,
            manifest: bytesToHex(cipherBytes),
            chunks: [],
            sizeBytes: 0,
            chunkCount: 0,
          });

          dynamicItems.push(folderManifest);
          onFolderCreated(folderManifest);
          currentParentId = newFolderId;
          folderPathToId.set(accumulatedPath, newFolderId);
        }
      }
    }

    const list = filesByParentId.get(currentParentId) || [];
    list.push(file);
    filesByParentId.set(currentParentId, list);
  }

  // Enqueue files grouped by folder in complete batches with folder-scoped deduplication
  for (const [targetParentId, files] of filesByParentId.entries()) {
    const normParent = targetParentId || null;
    const existingFiles = dynamicItems
      .filter(
        (i) =>
          !i.trashed &&
          i.kind !== "folder" &&
          (i.parentId || null) === normParent,
      )
      .map((f) => ({
        name: f.name,
        size: f.size,
        parentId: f.parentId || null,
      }));
    uploadManager.enqueueFiles(files, targetParentId, existingFiles);
    for (const f of files) {
      dynamicItems.push({
        id: `virtual_${Date.now()}_${Math.random()}`,
        name: f.name,
        size: f.size,
        parentId: targetParentId,
        kind: "file",
        uploadedAt: new Date().toISOString(),
      } as any);
    }
  }
}
