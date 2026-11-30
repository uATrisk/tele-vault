import { describe, it, expect, vi } from "vitest";
import { exportItemsAsZip, createZipStream } from "./zipExport";
import {
  ItemManifest,
  randomBytes,
  importMasterKey,
  deriveSubkey,
  encryptChunk,
  hexToBytes,
} from "@televault/crypto";
import { api } from "../api";

describe("PERF-01: streaming zip export", () => {
  it("createZipStream produces a Response stream with sequential progress", async () => {
    const masterKey = await importMasterKey(randomBytes(32));
    const fileId = "0123456789abcdef0123456789abcdef";
    const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
    const plainChunk = new TextEncoder().encode("Hello, streaming zip!");
    const cipherChunk = await encryptChunk(
      fileKey,
      hexToBytes(fileId),
      0,
      1,
      plainChunk,
    );

    vi.spyOn(api, "downloadChunk").mockResolvedValue(cipherChunk);

    const manifest: ItemManifest = {
      v: 2,
      id: fileId,
      name: "test.txt",
      size: plainChunk.byteLength,
      mime: "text/plain",
      sha256: "abc",
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      chunks: [
        { fileId: "chunk_1", size: plainChunk.byteLength, messageId: 1 },
      ],
    };

    const progressLogs: any[] = [];
    const response = await createZipStream({
      targets: [manifest],
      allItems: [manifest],
      masterKey,
      onProgress: (p) => progressLogs.push(p),
    });

    expect(response).toBeInstanceOf(Response);
    expect(response.body).toBeDefined();

    const blob = await response.blob();
    expect(blob.size).toBeGreaterThan(0);
    expect(progressLogs.some((p) => p.currentName === "test.txt")).toBe(true);
  });

  it("exportItemsAsZip streams to writable when showSaveFilePicker is available", async () => {
    const masterKey = await importMasterKey(randomBytes(32));
    const fileId = "0123456789abcdef0123456789abcdef";
    const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
    const plainChunk = new TextEncoder().encode("Stream direct to disk");
    const cipherChunk = await encryptChunk(
      fileKey,
      hexToBytes(fileId),
      0,
      1,
      plainChunk,
    );

    vi.spyOn(api, "downloadChunk").mockResolvedValue(cipherChunk);

    const manifest: ItemManifest = {
      v: 2,
      id: fileId,
      name: "disk.txt",
      size: plainChunk.byteLength,
      mime: "text/plain",
      sha256: "abc",
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      chunks: [
        { fileId: "chunk_1", size: plainChunk.byteLength, messageId: 1 },
      ],
    };

    const chunksWritten: Uint8Array[] = [];
    const mockSink = {
      write: vi.fn((chunk) => {
        chunksWritten.push(chunk);
      }),
      close: vi.fn(),
      abort: vi.fn(),
    };
    const writableStream = new WritableStream(mockSink);

    const mockPicker = vi.fn().mockResolvedValue({
      createWritable: vi.fn().mockResolvedValue(writableStream),
    });

    (globalThis as any).window = {
      showSaveFilePicker: mockPicker,
    };

    const result = await exportItemsAsZip({
      targets: [manifest],
      allItems: [manifest],
      masterKey,
      suggestedFilename: "archive.zip",
    });

    expect(mockPicker).toHaveBeenCalled();
    expect(mockSink.write).toHaveBeenCalled();
    expect(mockSink.close).toHaveBeenCalled();
    expect(result).toBeInstanceOf(Response);

    delete (globalThis as any).window;
  });

  it("exportItemsAsZip falls back to returning Blob when showSaveFilePicker is absent", async () => {
    const masterKey = await importMasterKey(randomBytes(32));
    const fileId = "0123456789abcdef0123456789abcdef";
    const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
    const plainChunk = new TextEncoder().encode("Fallback blob test");
    const cipherChunk = await encryptChunk(
      fileKey,
      hexToBytes(fileId),
      0,
      1,
      plainChunk,
    );

    vi.spyOn(api, "downloadChunk").mockResolvedValue(cipherChunk);

    const manifest: ItemManifest = {
      v: 2,
      id: fileId,
      name: "fallback.txt",
      size: plainChunk.byteLength,
      mime: "text/plain",
      sha256: "abc",
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      chunks: [
        { fileId: "chunk_1", size: plainChunk.byteLength, messageId: 1 },
      ],
    };

    // Ensure window.showSaveFilePicker is undefined
    const origWindow = (globalThis as any).window;
    delete (globalThis as any).window;

    const result = await exportItemsAsZip({
      targets: [manifest],
      allItems: [manifest],
      masterKey,
    });

    expect(result).toBeInstanceOf(Blob);

    if (origWindow) (globalThis as any).window = origWindow;
  });

  it("large video threshold flags videos > 200 MiB", () => {
    const LIMIT = 200 * 1024 * 1024;
    const isLargeVideo = (mime: string, size: number) =>
      (mime.startsWith("video/") || mime === "video/mp4") && size > LIMIT;

    expect(isLargeVideo("video/mp4", 199 * 1024 * 1024)).toBe(false);
    expect(isLargeVideo("video/mp4", 201 * 1024 * 1024)).toBe(true);
    expect(isLargeVideo("image/png", 250 * 1024 * 1024)).toBe(false);
  });

  it("exportItemsAsZip returns null when user cancels showSaveFilePicker", async () => {
    const masterKey = await importMasterKey(randomBytes(32));
    const manifest: ItemManifest = {
      v: 2,
      id: "abc",
      name: "cancel.txt",
      size: 0,
      mime: "text/plain",
      sha256: "",
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      chunks: [],
    };

    const mockPicker = vi.fn().mockRejectedValue({
      name: "AbortError",
      message: "The user aborted a request.",
    });

    (globalThis as any).window = {
      showSaveFilePicker: mockPicker,
    };

    const result = await exportItemsAsZip({
      targets: [manifest],
      allItems: [manifest],
      masterKey,
    });

    expect(result).toBeNull();
    delete (globalThis as any).window;
  });

  it("preserves trashed folder hierarchy and deduplicates colliding ZIP entry paths", async () => {
    const masterKey = await importMasterKey(randomBytes(32));
    const fileId = "0123456789abcdef0123456789abcdef";
    const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
    const plainChunk = new TextEncoder().encode("trashed export");
    const cipherChunk = await encryptChunk(
      fileKey,
      hexToBytes(fileId),
      0,
      1,
      plainChunk,
    );

    vi.spyOn(api, "downloadChunk").mockResolvedValue(cipherChunk);

    const trashedRoot: ItemManifest = {
      v: 2,
      id: "root_folder_1",
      kind: "folder",
      parentId: null,
      name: "TrashedRoot",
      size: 0,
      mime: "application/x-directory",
      sha256: "",
      chunkSize: 0,
      chunks: [],
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: true,
      albumIds: [],
    };
    const trashedSub: ItemManifest = {
      ...trashedRoot,
      id: "sub_folder_1",
      parentId: trashedRoot.id,
      name: "Sub",
    };
    const trashedFileA: ItemManifest = {
      v: 2,
      id: fileId,
      kind: "file",
      parentId: trashedSub.id,
      name: "dup.txt",
      size: plainChunk.byteLength,
      mime: "text/plain",
      sha256: "abc",
      chunkSize: 16777216,
      uploadedAt: new Date().toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: true,
      albumIds: [],
      chunks: [{ fileId: "c1", size: plainChunk.byteLength, messageId: 1 }],
    };
    const trashedFileB: ItemManifest = {
      ...trashedFileA,
      id: fileId,
    };

    const res = await createZipStream({
      targets: [trashedRoot, trashedFileB, { ...trashedFileB }],
      allItems: [trashedRoot, trashedSub, trashedFileA],
      masterKey,
    });
    const zipBytes = new Uint8Array(await res.arrayBuffer());
    const zipAscii = Buffer.from(zipBytes).toString("latin1");
    expect(zipAscii).toContain("TrashedRoot/Sub/dup.txt");
    expect(zipAscii).toContain("dup (1).txt");
  });
});
