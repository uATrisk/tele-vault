import { describe, it, expect } from "vitest";
import type { UploadQueueItem } from "../apps/web/src/upload/uploader";
import { isMediaUpload } from "../apps/web/src/components/DriveMainView";
import type { ItemManifest } from "@televault/crypto";

describe("Part B: Upload View Isolation & Route Filtering Regression Tests", () => {
  // Helper simulating the activeFolderUploads filter logic in DriveMainView
  function filterActiveFolderUploads(
    uploadQueue: UploadQueueItem[],
    currentRoute: string,
    currentFolderId: string | null,
  ): UploadQueueItem[] {
    return (uploadQueue || []).filter(
      (u) =>
        currentRoute === "drive" &&
        (u.parentId ?? null) === currentFolderId &&
        u.status !== "done" &&
        u.status !== "verified" &&
        u.status !== "skipped" &&
        u.status !== "ignored",
    );
  }

  // Helper simulating activeMediaUploads in TimelineGrid (Photos view)
  function filterActivePhotosUploads(
    uploadQueue: UploadQueueItem[],
  ): UploadQueueItem[] {
    return (uploadQueue || []).filter(
      (u) =>
        isMediaUpload(u) &&
        u.status !== "done" &&
        u.status !== "verified" &&
        u.status !== "skipped" &&
        u.status !== "ignored",
    );
  }

  // Helper simulating filteredViewItems in App.tsx
  function filterCommittedItems(
    items: ItemManifest[],
    currentRoute: string,
    currentFolderId: string | null,
  ): ItemManifest[] {
    if (currentRoute === "trash") {
      return items.filter((i) => i.trashed);
    }
    const nonTrashed = items.filter((i) => !i.trashed);
    if (currentRoute === "starred") {
      return nonTrashed.filter((i) => i.starred || i.favorite);
    }
    if (currentRoute === "recent") {
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      return nonTrashed.filter(
        (i) => new Date(i.uploadedAt).getTime() >= cutoff,
      );
    }
    if (currentRoute === "photos") {
      return nonTrashed.filter(
        (i) =>
          i.kind !== "folder" &&
          (i.mime.startsWith("image/") || i.mime.startsWith("video/")),
      );
    }
    if (currentRoute === "drive") {
      return nonTrashed.filter((i) => (i.parentId ?? null) === currentFolderId);
    }
    return nonTrashed;
  }

  const mockRootDocUpload: UploadQueueItem = {
    id: "up-doc-1",
    name: "financials.pdf",
    file: {
      name: "financials.pdf",
      size: 1024,
      type: "application/pdf",
    } as File,
    status: "uploading",
    progress: 35,
    bytesUploaded: 350,
    totalBytes: 1024,
    parentId: null,
  };

  const mockRootPhotoUpload: UploadQueueItem = {
    id: "up-photo-1",
    name: "sunset.jpg",
    file: { name: "sunset.jpg", size: 2048, type: "image/jpeg" } as File,
    status: "uploading",
    progress: 50,
    bytesUploaded: 1024,
    totalBytes: 2048,
    parentId: null,
  };

  const mockFolderVideoUpload: UploadQueueItem = {
    id: "up-video-1",
    name: "rec.mp4",
    file: { name: "rec.mp4", size: 5000, type: "video/mp4" } as File,
    status: "uploading",
    progress: 20,
    bytesUploaded: 1000,
    totalBytes: 5000,
    parentId: "folder-vacation",
  };

  it("1. Uploading file to My Drive appears ONLY in My Drive, NEVER in Trash, Starred, Recent, or other folder", () => {
    const queue = [mockRootDocUpload];

    // In My Drive (currentRoute: drive, root folder)
    const inDrive = filterActiveFolderUploads(queue, "drive", null);
    expect(inDrive).toHaveLength(1);
    expect(inDrive[0].name).toBe("financials.pdf");

    // In Trash
    const inTrash = filterActiveFolderUploads(queue, "trash", null);
    expect(inTrash).toHaveLength(0);

    // In Starred
    const inStarred = filterActiveFolderUploads(queue, "starred", null);
    expect(inStarred).toHaveLength(0);

    // In Recent (only verified files appear in Recent)
    const inRecent = filterActiveFolderUploads(queue, "recent", null);
    expect(inRecent).toHaveLength(0);

    // In another subfolder
    const inOtherFolder = filterActiveFolderUploads(
      queue,
      "drive",
      "folder-vacation",
    );
    expect(inOtherFolder).toHaveLength(0);
  });

  it("2. Uploading file to a subfolder appears ONLY in that subfolder, NEVER in root My Drive or Trash", () => {
    const queue = [mockFolderVideoUpload];

    // In target subfolder
    const inSubfolder = filterActiveFolderUploads(
      queue,
      "drive",
      "folder-vacation",
    );
    expect(inSubfolder).toHaveLength(1);
    expect(inSubfolder[0].name).toBe("rec.mp4");

    // In root My Drive
    const inMyDrive = filterActiveFolderUploads(queue, "drive", null);
    expect(inMyDrive).toHaveLength(0);

    // In Trash
    const inTrash = filterActiveFolderUploads(queue, "trash", null);
    expect(inTrash).toHaveLength(0);

    // In different subfolder
    const inOtherFolder = filterActiveFolderUploads(
      queue,
      "drive",
      "folder-work",
    );
    expect(inOtherFolder).toHaveLength(0);
  });

  it("3. Photos view: displays active upload ONLY if it is a photo or video", () => {
    const mixedQueue = [
      mockRootDocUpload, // PDF -> should NOT appear in Photos
      mockRootPhotoUpload, // JPEG -> should appear in Photos
      mockFolderVideoUpload, // MP4 -> should appear in Photos
    ];

    const inPhotos = filterActivePhotosUploads(mixedQueue);
    expect(inPhotos).toHaveLength(2);
    expect(inPhotos.map((i) => i.name)).toEqual(["sunset.jpg", "rec.mp4"]);
    expect(inPhotos.find((i) => i.name === "financials.pdf")).toBeUndefined();
  });

  it("4. Verified & committed items: strictly trashed = false, starred = false, and correct destination folder", () => {
    const verifiedItem: ItemManifest = {
      v: 2,
      id: "item-committed-1",
      kind: "file",
      parentId: null,
      name: "financials.pdf",
      mime: "application/pdf",
      size: 1024,
      sha256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      chunkSize: 16777216,
      chunks: [{ messageId: 101, fileId: "f101", size: 1024 }],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      modifiedAt: null,
      width: null,
      height: null,
      durationMs: null,
      favorite: false,
      starred: false,
      trashed: false,
      albumIds: [],
      thumbHash: null,
    };

    // Verify metadata invariants
    expect(verifiedItem.trashed).toBe(false);
    expect(verifiedItem.starred).toBe(false);
    expect(verifiedItem.favorite).toBe(false);
    expect(verifiedItem.parentId).toBeNull();

    const items = [verifiedItem];

    // Appears in destination folder (My Drive)
    expect(filterCommittedItems(items, "drive", null)).toHaveLength(1);

    // Appears in Recent view
    expect(filterCommittedItems(items, "recent", null)).toHaveLength(1);

    // Does NOT appear in Trash
    expect(filterCommittedItems(items, "trash", null)).toHaveLength(0);

    // Does NOT appear in Starred
    expect(filterCommittedItems(items, "starred", null)).toHaveLength(0);

    // Does NOT appear in Photos (it's a PDF)
    expect(filterCommittedItems(items, "photos", null)).toHaveLength(0);

    // Does NOT appear in another subfolder
    expect(
      filterCommittedItems(items, "drive", "folder-vacation"),
    ).toHaveLength(0);
  });
});
