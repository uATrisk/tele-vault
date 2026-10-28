import { describe, it, expect, vi } from "vitest";
import { downloadItemFile, isUntrustedMimeOrExt } from "./streamDownload";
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
});
