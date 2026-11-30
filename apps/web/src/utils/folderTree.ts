import { ItemManifest } from "@televault/crypto";

export interface FolderContents {
  folders: ItemManifest[];
  files: ItemManifest[];
}

/**
 * Returns the breadcrumb list of folder manifests from root to current folder.
 */
export function getBreadcrumbs(
  items: ItemManifest[],
  currentFolderId: string | null,
  includeTrashed = false,
): ItemManifest[] {
  if (!currentFolderId) return [];

  const trail: ItemManifest[] = [];
  let currId: string | null = currentFolderId;
  const visited = new Set<string>();

  while (currId && !visited.has(currId)) {
    visited.add(currId);
    const folder = items.find(
      (i) =>
        i.id === currId &&
        i.kind === "folder" &&
        (includeTrashed || !i.trashed),
    );
    if (!folder) break;
    trail.unshift(folder);
    currId = folder.parentId ?? null;
  }

  return trail;
}

/**
 * Returns immediate folders and files inside a specific folder (or root when null).
 */
export function getFolderContents(
  items: ItemManifest[],
  currentFolderId: string | null,
  includeTrashed = false,
): FolderContents {
  const folders: ItemManifest[] = [];
  const files: ItemManifest[] = [];

  for (const item of items) {
    if (!includeTrashed && item.trashed) continue;
    if (includeTrashed && !item.trashed) continue;

    const parent = item.parentId ?? null;
    if (parent === currentFolderId) {
      if (item.kind === "folder") {
        folders.push(item);
      } else {
        files.push(item);
      }
    }
  }

  return { folders, files };
}

/**
 * Returns all recursive descendant IDs under a folder.
 */
export function getDescendantIds(
  items: ItemManifest[],
  folderId: string,
): Set<string> {
  const descendants = new Set<string>();
  const queue = [folderId];

  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const item of items) {
      if (item.parentId === parent && !descendants.has(item.id)) {
        descendants.add(item.id);
        if (item.kind === "folder") {
          queue.push(item.id);
        }
      }
    }
  }

  return descendants;
}

/**
 * Returns recursive descendant IDs under a trashed folder that are also trashed.
 * Safety invariant B.5: Never includes items where item.trashed !== true.
 * If an item inside the trashed folder was restored or moved out, it is strictly excluded.
 */
export function getTrashedDescendantIds(
  items: ItemManifest[],
  folderId: string,
): Set<string> {
  const descendants = new Set<string>();
  const queue = [folderId];

  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const item of items) {
      if (item.parentId === parent && !descendants.has(item.id)) {
        // Enforce safety invariant: only items that are in Trash can be included
        if (item.trashed) {
          descendants.add(item.id);
          if (item.kind === "folder") {
            queue.push(item.id);
          }
        }
      }
    }
  }

  return descendants;
}

export interface DeleteTargetStats {
  fileCount: number;
  folderCount: number;
  totalBytes: number;
  allItemIds: string[];
  toDelete: ItemManifest[];
  targetName?: string;
  isSingleFolder: boolean;
  isSingleFile: boolean;
  confirmationMessage: string;
  deleteDescription: string;
}

/**
 * Computes exact file counts, folder counts, total byte size, and leaf-first deletion order
 * for permanent deletion confirmation and execution.
 */
export function computeDeleteTargetStats(
  targets: ItemManifest[],
  allItems: ItemManifest[],
  isEmptyTrash = false,
): DeleteTargetStats {
  const idsToDelete = new Set<string>();

  if (isEmptyTrash) {
    for (const item of allItems) {
      if (item.trashed) {
        idsToDelete.add(item.id);
      }
    }
  } else {
    for (const t of targets) {
      if (!t.trashed) continue;
      idsToDelete.add(t.id);
      if (t.kind === "folder") {
        const desc = getTrashedDescendantIds(allItems, t.id);
        desc.forEach((id) => idsToDelete.add(id));
      }
    }
  }

  // Calculate folder depth for leaves-first deletion order (deepest items deleted first)
  const getDepth = (item: ItemManifest): number => {
    let depth = 0;
    let curr: string | null = item.parentId ?? null;
    const visited = new Set<string>();
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      depth++;
      const parent = allItems.find((i) => i.id === curr);
      curr = parent?.parentId ?? null;
    }
    return depth;
  };

  const toDelete = allItems
    .filter((i) => idsToDelete.has(i.id) && i.trashed)
    .sort((a, b) => {
      // Non-folders (files) before folders
      if (a.kind !== "folder" && b.kind === "folder") return -1;
      if (a.kind === "folder" && b.kind !== "folder") return 1;
      // Deeper folders before shallower folders
      return getDepth(b) - getDepth(a);
    });

  let fileCount = 0;
  let folderCount = 0;
  let totalBytes = 0;

  for (const item of toDelete) {
    if (item.kind === "folder") {
      folderCount++;
    } else {
      fileCount++;
      totalBytes += item.size || 0;
    }
  }

  const isSingleFolder =
    !isEmptyTrash && targets.length === 1 && targets[0].kind === "folder";
  const isSingleFile =
    !isEmptyTrash && targets.length === 1 && targets[0].kind !== "folder";
  const targetName = targets.length === 1 ? targets[0].name : undefined;

  let confirmationMessage = "";
  if (isSingleFolder) {
    if (fileCount > 0) {
      confirmationMessage = `Permanently delete '${targetName}' and its ${fileCount} ${fileCount === 1 ? "file" : "files"} (${formatBytes(totalBytes)})? This cannot be undone.`;
    } else {
      confirmationMessage = `Permanently delete folder '${targetName}'? This cannot be undone.`;
    }
  } else if (isSingleFile) {
    confirmationMessage = `Permanently delete '${targetName}' (${formatBytes(totalBytes)})? This cannot be undone.`;
  } else if (isEmptyTrash) {
    confirmationMessage = `Permanently delete all items in trash (${fileCount} ${fileCount === 1 ? "file" : "files"}, ${folderCount} ${folderCount === 1 ? "folder" : "folders"}, ${formatBytes(totalBytes)})? This cannot be undone.`;
  } else {
    confirmationMessage = `Permanently delete ${targets.length} selected items and their contents (${fileCount} ${fileCount === 1 ? "file" : "files"}, ${folderCount} ${folderCount === 1 ? "folder" : "folders"}, ${formatBytes(totalBytes)})? This cannot be undone.`;
  }

  // Part A calm one-line description: never show 0 count, show folders only when > 0
  const parts: string[] = [];
  if (folderCount > 0) {
    parts.push(`${folderCount} ${folderCount === 1 ? "folder" : "folders"}`);
  }
  if (fileCount > 0 || folderCount === 0) {
    parts.push(`${fileCount} ${fileCount === 1 ? "file" : "files"}`);
  }
  const deleteDescription = `${parts.join(" and ")} (${formatBytes(totalBytes)}) will be deleted forever.`;

  return {
    fileCount,
    folderCount,
    totalBytes,
    allItemIds: Array.from(idsToDelete),
    toDelete,
    targetName,
    isSingleFolder,
    isSingleFile,
    confirmationMessage,
    deleteDescription,
  };
}

/**
 * Checks if targetFolderId is equal to sourceFolderId or one of its descendants (to prevent cycles).
 */
export function isInvalidMoveTarget(
  items: ItemManifest[],
  sourceFolderId: string,
  targetFolderId: string | null,
): boolean {
  if (targetFolderId === null) return false; // moving to root is always valid
  if (sourceFolderId === targetFolderId) return true;
  const descendants = getDescendantIds(items, sourceFolderId);
  return descendants.has(targetFolderId);
}

/**
 * Generates duplicate name suffix: "photo.jpg" -> "photo (1).jpg", "photo (2).jpg"
 */
export function getUniqueName(
  existingNames: string[],
  desiredName: string,
): string {
  if (!existingNames.includes(desiredName)) return desiredName;

  // Split name and extension
  const lastDot = desiredName.lastIndexOf(".");
  let base = desiredName;
  let ext = "";
  if (lastDot > 0) {
    base = desiredName.slice(0, lastDot);
    ext = desiredName.slice(lastDot);
  }

  // Remove existing trailing " (N)" from base if present
  const match = base.match(/^(.*?)\s*\((\d+)\)$/);
  const cleanBase = match ? match[1] : base;

  let counter = 1;
  while (true) {
    const candidate = `${cleanBase} (${counter})${ext}`;
    if (!existingNames.includes(candidate)) {
      return candidate;
    }
    counter++;
  }
}

/**
 * Formats bytes to human-readable string (e.g. 1.2 MB, 450 KB).
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

/**
 * Formats date to Google Drive style: "Oct 10, 2026" or "10:30 AM" if today.
 */
export function formatDriveDate(dateStr: string): string {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const isToday =
      d.getDate() === now.getDate() &&
      d.getMonth() === now.getMonth() &&
      d.getFullYear() === now.getFullYear();

    if (isToday) {
      return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

/**
 * Formats recorded and uploaded dates: "Recorded <date> · Uploaded <date>".
 * Old items without uploadedAt show only recorded date: "Recorded <date>".
 */
export function formatRecordedAndUploadedDates(item: {
  takenAt?: string | null;
  uploadedAt?: string | null;
  modifiedAt?: string | null;
}): string {
  const formatDateOnly = (dStr: string): string => {
    try {
      const d = new Date(dStr);
      if (isNaN(d.getTime())) return "";
      return d.toLocaleDateString([], {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    } catch {
      return "";
    }
  };

  const recordedRaw = item.takenAt || item.modifiedAt;
  const recordedStr = recordedRaw ? formatDateOnly(recordedRaw) : "";
  const uploadedStr = item.uploadedAt ? formatDateOnly(item.uploadedAt) : "";

  if (recordedStr && uploadedStr && recordedStr !== uploadedStr) {
    return `Recorded ${recordedStr} · Uploaded ${uploadedStr}`;
  }
  if (recordedStr) {
    return `Recorded ${recordedStr}`;
  }
  if (uploadedStr) {
    return `Uploaded ${uploadedStr}`;
  }
  return "";
}
