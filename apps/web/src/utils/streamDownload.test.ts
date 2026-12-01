import { describe, it, expect, vi } from "vitest";
import {
  downloadItemFile,
  isUntrustedMimeOrExt,
  SW_STREAM_DOWNLOAD_THRESHOLD_BYTES,
} from "./streamDownload";
import * as videoStreamMod from "./videoStream";
import { ItemManifest } from "@televault/crypto";
import { api } from "../api";

vi.mock("../api", () => ({
  api: {
    downloadChunk: vi.fn(),
  },
}));

describe("PERF-02: Single-File Streaming via showSaveFilePicker & Safe Fallback", () => {
  const mockMasterKey = {} as CryptoKey;

  it("classifies untrusted MIME types and extensions for sandboxing", () => {
    expect(isUntrustedMimeOrExt("vector.svg", "image/svg+xml")).toBe(true);
    expect(isUntrustedMimeOrExt("page.html", "text/html")).toBe(true);
    expect(isUntrustedMimeOrExt("script.js", "text/javascript")).toBe(true);
    expect(isUntrustedMimeOrExt("normal.jpg", "image/jpeg")).toBe(false);
    expect(isUntrustedMimeOrExt("video.mp4", "video/mp4")).toBe(false);
  });

  it("streams chunk-by-chunk directly to writable stream when showSaveFilePicker is available", async () => {
    const writtenChunks: Uint8Array[] = [];
    let streamClosed = false;

    const mockPicker = vi.fn().mockResolvedValue({
      createWritable: async () => ({
        write: async (chunk: Uint8Array) => {
          writtenChunks.push(chunk);
        },
        close: async () => {
          streamClosed = true;
        },
      }),
    });

    // Mock crypto functions for testing
    const fakeChunk1 = new Uint8Array([1, 2, 3]);
    const fakeChunk2 = new Uint8Array([4, 5, 6]);

    (api.downloadChunk as any)
      .mockResolvedValueOnce(fakeChunk1)
      .mockResolvedValueOnce(fakeChunk2);

    // Mock decryptChunk and deriveSubkey via WebCrypto or mock
    vi.mock("@televault/crypto", async (importOriginal) => {
      const orig = await importOriginal<any>();
      return {
        ...orig,
        deriveSubkey: vi.fn().mockResolvedValue({} as CryptoKey),
        decryptChunk: vi
          .fn()
          .mockImplementation((_k, _id, idx) =>
            idx === 0 ? new Uint8Array([10, 20]) : new Uint8Array([30, 40]),
          ),
      };
    });

    const item: ItemManifest = {
      v: 2,
      id: "aabbccddeeff00112233445566778899",
      name: "large-video.mp4",
      size: 4,
      mime: "video/mp4",
      chunkSize: 16777216,
      uploadedAt: new Date(1000).toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256:
        "5f53c0ff07ba5d9a330e68c95dabb1a9bc49e29f9ed53f6fa7c6d99abb000050",
      chunks: [
        { fileId: "tg_msg_1", messageId: 1, size: 2 },
        { fileId: "tg_msg_2", messageId: 2, size: 2 },
      ],
    };

    const progressCalls: Array<[number, number]> = [];
    const result = await downloadItemFile({
      item,
      masterKey: mockMasterKey,
      saveFilePicker: mockPicker,
      onProgress: (part, total) => progressCalls.push([part, total]),
    });

    expect(result.streamed).toBe(true);
    expect(mockPicker).toHaveBeenCalledWith({
      suggestedName: "large-video.mp4",
    });
    expect(writtenChunks.length).toBe(2);
    expect(writtenChunks[0]).toEqual(new Uint8Array([10, 20]));
    expect(writtenChunks[1]).toEqual(new Uint8Array([30, 40]));
    expect(streamClosed).toBe(true);
    expect(progressCalls).toEqual([
      [1, 2],
      [2, 2],
    ]);
  });

  it("throws error and rejects download if SHA-256 does not match manifest", async () => {
    const mockAbortWritable = {
      write: vi.fn(),
      close: vi.fn(),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    const mockPicker = vi.fn().mockResolvedValue({
      createWritable: async () => mockAbortWritable,
    });

    const item: ItemManifest = {
      v: 2,
      id: "aabbccddeeff00112233445566778899",
      name: "tampered.mp4",
      size: 4,
      mime: "video/mp4",
      chunkSize: 16777216,
      uploadedAt: new Date(1000).toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256: "corrupted_sha256_hash_that_should_never_match_chunks_digest",
      chunks: [
        { fileId: "tg_msg_1", messageId: 1, size: 2 },
        { fileId: "tg_msg_2", messageId: 2, size: 2 },
      ],
    };

    await expect(
      downloadItemFile({
        item,
        masterKey: mockMasterKey,
        saveFilePicker: mockPicker,
      }),
    ).rejects.toThrow(/SHA-256 verification failed on download/);

    expect(mockAbortWritable.abort).toHaveBeenCalled();
  });

  it("handles user cancellation in showSaveFilePicker gracefully", async () => {
    const mockAbortPicker = vi.fn().mockRejectedValue({
      name: "AbortError",
      message: "The user aborted a request.",
    });

    const item: ItemManifest = {
      v: 2,
      id: "aabbccddeeff00112233445566778899",
      name: "cancelled.mp4",
      size: 0,
      mime: "video/mp4",
      chunkSize: 16777216,
      uploadedAt: new Date(1000).toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256:
        "5f53c0ff07ba5d9a330e68c95dabb1a9bc49e29f9ed53f6fa7c6d99abb000050",
      chunks: [],
    };

    const result = await downloadItemFile({
      item,
      masterKey: mockMasterKey,
      saveFilePicker: mockAbortPicker,
    });

    expect(result.streamed).toBe(true);
    expect(result.cancelled).toBe(true);
  });

  it("instantly streams existingBlob directly to disk without network download", async () => {
    const writtenChunks: Uint8Array[] = [];
    let streamClosed = false;

    const mockPicker = vi.fn().mockResolvedValue({
      createWritable: async () => ({
        write: async (chunk: Uint8Array) => {
          writtenChunks.push(chunk);
        },
        close: async () => {
          streamClosed = true;
        },
      }),
    });

    const memoryBlob = new Blob([new Uint8Array([100, 101, 102])], {
      type: "image/jpeg",
    });

    const item: ItemManifest = {
      v: 2,
      id: "aabbccddeeff00112233445566778899",
      name: "cached-photo.jpg",
      size: 3,
      mime: "image/jpeg",
      chunkSize: 16777216,
      uploadedAt: new Date(1000).toISOString(),
      takenAt: null,
      width: 100,
      height: 100,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256: "",
      chunks: [{ fileId: "tg_msg_99", messageId: 99, size: 3 }],
    };

    const progressCalls: Array<[number, number]> = [];
    const result = await downloadItemFile({
      item,
      masterKey: mockMasterKey,
      existingBlob: memoryBlob,
      saveFilePicker: mockPicker,
      onProgress: (part, total) => progressCalls.push([part, total]),
    });

    expect(result.streamed).toBe(true);
    expect(writtenChunks.length).toBe(1);
    expect(writtenChunks[0]).toEqual(new Uint8Array([100, 101, 102]));
    expect(streamClosed).toBe(true);
    expect(progressCalls).toEqual([[1, 1]]);
    // Ensure api.downloadChunk was NEVER called
    expect(api.downloadChunk).not.toHaveBeenCalledWith("tg_msg_99");
  });

  it("writes 4 parallel-fetched chunks strictly in ascending index order", async () => {
    const cryptoMod = await import("@televault/crypto");
    const spyDecrypt = vi.spyOn(cryptoMod, "decryptChunk");
    const mockDecryptImpl = async (_k: any, _id: any, idx: number) =>
      new Uint8Array([idx + 1]);
    spyDecrypt.mockImplementation(mockDecryptImpl as any);

    const writtenChunks: Uint8Array[] = [];
    const pickerCallOrder: string[] = [];
    const mockPicker = vi.fn().mockImplementation(async () => {
      pickerCallOrder.push("picker");
      return {
        createWritable: async () => ({
          write: async (chunk: Uint8Array) => {
            writtenChunks.push(chunk);
          },
          close: async () => {},
        }),
      };
    });

    // Delay earlier chunks longer than later chunks to prove strict write ordering
    (api.downloadChunk as any).mockImplementation(async (fileId: string) => {
      const idx = Number(fileId.split("_").pop());
      await new Promise((r) => setTimeout(r, (4 - idx) * 8));
      return new Uint8Array([idx]);
    });

    const expectedSha = cryptoMod.sha256Sync(new Uint8Array([1, 2, 3, 4]));
    const item: ItemManifest = {
      v: 2,
      id: "aabbccddeeff00112233445566778899",
      name: "ordered-4.bin",
      size: 4,
      mime: "application/octet-stream",
      chunkSize: 16777216,
      uploadedAt: new Date(1000).toISOString(),
      takenAt: null,
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
      sha256: expectedSha,
      chunks: [
        { fileId: "c_0", messageId: 1, size: 1 },
        { fileId: "c_1", messageId: 2, size: 1 },
        { fileId: "c_2", messageId: 3, size: 1 },
        { fileId: "c_3", messageId: 4, size: 1 },
      ],
    };

    const progress: Array<[number, number]> = [];
    const res = await downloadItemFile({
      item,
      masterKey: mockMasterKey,
      saveFilePicker: mockPicker,
      onProgress: (p, t) => progress.push([p, t]),
    });

    expect(res.streamed).toBe(true);
    expect(pickerCallOrder).toEqual(["picker"]);
    expect(writtenChunks.map((c) => c[0])).toEqual([1, 2, 3, 4]);
    expect(progress).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    spyDecrypt.mockRestore();
  });

  it("uses Service Worker disk streaming without Blob RAM buffering for >100MB downloads when picker is unavailable", async () => {
    const cryptoMod = await import("@televault/crypto");
    const spySubkey = vi
      .spyOn(cryptoMod, "deriveSubkey")
      .mockResolvedValue({} as CryptoKey);
    const spyDecrypt = vi
      .spyOn(cryptoMod, "decryptChunk")
      .mockImplementation(async (_k, _id, idx) => new Uint8Array([idx + 1]));

    (api.downloadChunk as any).mockReset();
    (api.downloadChunk as any).mockResolvedValue(new Uint8Array([9]));

    const origWindow = (globalThis as any).window;
    const origDocument = (globalThis as any).document;
    const origNavigator = (globalThis as any).navigator;
    const origShowPicker = (origWindow as any)?.showSaveFilePicker;
    if (origWindow) {
      delete (origWindow as any).showSaveFilePicker;
    }

    const clickedAnchors: Array<{ href: string; download: string }> = [];
    const fakeAnchor = {
      href: "",
      download: "",
      rel: "",
      click: vi.fn(function (this: any) {
        clickedAnchors.push({ href: this.href, download: this.download });
      }),
    };
    const body = {
      appendChild: vi.fn(),
      removeChild: vi.fn(),
    };

    (globalThis as any).window = origWindow || {};
    (globalThis as any).document = {
      body,
      createElement: vi.fn(() => fakeAnchor),
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { serviceWorker: {} },
    });

    const cleanupSpy = vi.fn();
    const spySwStream = vi
      .spyOn(videoStreamMod, "createVideoStreamSession")
      .mockImplementation(async (_item, _mk, _preview, onProgress) => {
        onProgress?.(1, 2);
        onProgress?.(2, 2);
        return {
          streamUrl: "/stream/test-large-video",
          completionPromise: Promise.resolve(),
          cleanup: cleanupSpy,
        };
      });

    try {
      const largeVideo: ItemManifest = {
        v: 2,
        id: "00112233445566778899aabbccddeeff",
        name: "huge-4k-movie.mp4",
        size: SW_STREAM_DOWNLOAD_THRESHOLD_BYTES + 1024,
        mime: "video/mp4",
        chunkSize: 16 * 1024 * 1024,
        uploadedAt: new Date(1000).toISOString(),
        takenAt: null,
        width: 3840,
        height: 2160,
        durationMs: 120000,
        trashed: false,
        albumIds: [],
        sha256: "abc123",
        chunks: [
          { fileId: "c_0", messageId: 1, size: 16 * 1024 * 1024 },
          { fileId: "c_1", messageId: 2, size: 16 * 1024 * 1024 },
        ],
      };

      const progress: Array<[number, number]> = [];
      const res = await downloadItemFile({
        item: largeVideo,
        masterKey: mockMasterKey,
        onProgress: (p, t) => progress.push([p, t]),
      });

      expect(res).toEqual({ streamed: true });
      expect(spySwStream).toHaveBeenCalledWith(
        largeVideo,
        mockMasterKey,
        false,
        expect.any(Function),
        expect.objectContaining({
          downloadFilename: "huge-4k-movie.mp4",
          verifySha256: "abc123",
          preloadedChunk0Plain: new Uint8Array([1]),
        }),
      );
      expect(clickedAnchors).toEqual([
        { href: "/stream/test-large-video", download: "huge-4k-movie.mp4" },
      ]);
      // Chunk 1 should not have been fetched into JS Blob RAM when SW handled it
      expect(api.downloadChunk).toHaveBeenCalledTimes(1);
      expect(progress).toEqual([
        [1, 2],
        [2, 2],
      ]);
    } finally {
      spySwStream.mockRestore();
      spySubkey.mockRestore();
      spyDecrypt.mockRestore();
      if (origWindow && origShowPicker !== undefined) {
        (origWindow as any).showSaveFilePicker = origShowPicker;
      }
      (globalThis as any).window = origWindow;
      (globalThis as any).document = origDocument;
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: origNavigator,
      });
    }
  });
});
