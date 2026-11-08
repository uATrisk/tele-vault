import { describe, it, expect } from "vitest";
import {
  getBreadcrumbs,
  getFolderContents,
  getDescendantIds,
  getTrashedDescendantIds,
  computeDeleteTargetStats,
  isInvalidMoveTarget,
  getUniqueName,
} from "./folderTree";
import { ItemManifest } from "@televault/crypto";

describe("folderTree utilities", () => {
  const mockItems: ItemManifest[] = [
    {
      v: 2,
      id: "f_root1",
      kind: "folder",
      parentId: null,
      name: "Documents",
      mime: "application/x-directory",
      size: 0,
      sha256: "",
      chunkSize: 0,
      chunks: [],
      takenAt: null,
      uploadedAt: "2026-10-10T00:00:00Z",
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    },
    {
      v: 2,
      id: "f_sub1",
      kind: "folder",
      parentId: "f_root1",
      name: "Work",
      mime: "application/x-directory",
      size: 0,
      sha256: "",
      chunkSize: 0,
      chunks: [],
      takenAt: null,
      uploadedAt: "2026-10-10T00:00:00Z",
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    },
    {
      v: 2,
      id: "file_01",
      kind: "file",
      parentId: "f_sub1",
      name: "report.pdf",
      mime: "application/pdf",
      size: 1024,
      sha256: "hash1",
      chunkSize: 16777216,
      chunks: [],
      takenAt: null,
      uploadedAt: "2026-10-10T00:00:00Z",
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    },
  ];

  it("computes breadcrumbs correctly", () => {
    const crumbs = getBreadcrumbs(mockItems, "f_sub1");
    expect(crumbs.map((c) => c.name)).toEqual(["Documents", "Work"]);
  });

  it("computes descendant IDs and detects circular moves", () => {
    const descendants = getDescendantIds(mockItems, "f_root1");
    expect(descendants).toContain("f_sub1");
    expect(descendants).toContain("file_01");

    // Moving root into sub1 is invalid
    expect(isInvalidMoveTarget(mockItems, "f_root1", "f_sub1")).toBe(true);
    // Moving root into self is invalid
    expect(isInvalidMoveTarget(mockItems, "f_root1", "f_root1")).toBe(true);
    // Moving sub1 into root is valid
    expect(isInvalidMoveTarget(mockItems, "f_sub1", null)).toBe(false);
  });

  it("generates unique duplicate name suffixes", () => {
    const existing = ["photo.jpg", "photo (1).jpg", "document.txt"];
    expect(getUniqueName(existing, "photo.jpg")).toBe("photo (2).jpg");
    expect(getUniqueName(existing, "other.jpg")).toBe("other.jpg");
    expect(getUniqueName(existing, "document.txt")).toBe("document (1).txt");
  });

  it("retrieves folder contents partitioned into folders and files", () => {
    const contents = getFolderContents(mockItems, "f_sub1");
    expect(contents.folders).toHaveLength(0);
    expect(contents.files).toHaveLength(1);
    expect(contents.files[0].name).toBe("report.pdf");

    const rootContents = getFolderContents(mockItems, null);
    expect(rootContents.folders).toHaveLength(1);
    expect(rootContents.folders[0].name).toBe("Documents");
  });

  describe("Part B: Folder Delete from Trash & Safety Invariants", () => {
    const complexTree: ItemManifest[] = [
      {
        v: 2,
        id: "folder_photos",
        kind: "folder",
        parentId: null,
        name: "photos",
        mime: "application/x-directory",
        size: 0,
        sha256: "",
        chunkSize: 0,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "file_photo1",
        kind: "file",
        parentId: "folder_photos",
        name: "pic1.jpg",
        mime: "image/jpeg",
        size: 1048576, // 1 MB
        sha256: "h1",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "file_photo2",
        kind: "file",
        parentId: "folder_photos",
        name: "pic2.jpg",
        mime: "image/jpeg",
        size: 2097152, // 2 MB
        sha256: "h2",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "file_photo3",
        kind: "file",
        parentId: "folder_photos",
        name: "pic3.jpg",
        mime: "image/jpeg",
        size: 1048576, // 1 MB
        sha256: "h3",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "subfolder_vacation",
        kind: "folder",
        parentId: "folder_photos",
        name: "vacation",
        mime: "application/x-directory",
        size: 0,
        sha256: "",
        chunkSize: 0,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "file_sub1",
        kind: "file",
        parentId: "subfolder_vacation",
        name: "beach.jpg",
        mime: "image/jpeg",
        size: 524288, // 512 KB
        sha256: "h4",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      {
        v: 2,
        id: "file_sub2",
        kind: "file",
        parentId: "subfolder_vacation",
        name: "sunset.jpg",
        mime: "image/jpeg",
        size: 524288, // 512 KB
        sha256: "h5",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: true,
        albumIds: [],
      },
      // SAFETY TEST ITEM: Restored/moved out file inside folder_photos
      {
        v: 2,
        id: "file_restored",
        kind: "file",
        parentId: "folder_photos",
        name: "important_document.pdf",
        mime: "application/pdf",
        size: 2048,
        sha256: "hsafe",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: "2026-10-10T00:00:00Z",
        width: null,
        height: null,
        durationMs: null,
        trashed: false, // NOT IN TRASH!
        albumIds: [],
      },
    ];

    it("1. getTrashedDescendantIds never includes non-trashed items (Safety B.5)", () => {
      const descendants = getTrashedDescendantIds(complexTree, "folder_photos");
      expect(descendants).toContain("file_photo1");
      expect(descendants).toContain("file_photo2");
      expect(descendants).toContain("file_photo3");
      expect(descendants).toContain("subfolder_vacation");
      expect(descendants).toContain("file_sub1");
      expect(descendants).toContain("file_sub2");

      // Critical safety invariant: file_restored is NOT trashed, MUST NOT be in descendants
      expect(descendants).not.toContain("file_restored");
    });

    it("2. computeDeleteTargetStats calculates exact file count, folder count, and byte size", () => {
      const targetFolder = complexTree.find((i) => i.id === "folder_photos")!;
      const stats = computeDeleteTargetStats(
        [targetFolder],
        complexTree,
        false,
      );

      expect(stats.isSingleFolder).toBe(true);
      expect(stats.targetName).toBe("photos");
      expect(stats.fileCount).toBe(5); // 3 root files + 2 subfolder files (excluding restored file)
      expect(stats.folderCount).toBe(2); // folder_photos + subfolder_vacation
      expect(stats.totalBytes).toBe(
        1048576 + 2097152 + 1048576 + 524288 + 524288,
      ); // 5 MB

      // Confirmation message contains folder name, file count, and formatted size
      expect(stats.confirmationMessage).toBe(
        "Permanently delete 'photos' and its 5 files (5 MB)? This cannot be undone.",
      );

      // Leaves-first order: all files deleted before folders, and subfolder deleted before parent folder
      const lastIndex = stats.toDelete.length - 1;
      expect(stats.toDelete[lastIndex].id).toBe("folder_photos");
      expect(stats.toDelete[lastIndex - 1].id).toBe("subfolder_vacation");
      const fileIds = stats.toDelete.slice(0, 5).map((i) => i.id);
      expect(fileIds).toContain("file_photo1");
      expect(fileIds).toContain("file_sub1");
    });

    it("3. computeDeleteTargetStats for Empty Trash includes all trashed folders and files", () => {
      const stats = computeDeleteTargetStats([], complexTree, true);
      expect(stats.fileCount).toBe(5);
      expect(stats.folderCount).toBe(2);
      expect(stats.confirmationMessage).toBe(
        "Permanently delete all items in trash (5 files, 2 folders, 5 MB)? This cannot be undone.",
      );
      expect(stats.toDelete).not.toContainEqual(
        expect.objectContaining({ id: "file_restored" }),
      );
    });
  });
});
