import { describe, it, expect, vi, beforeEach } from "vitest";
import { thumbnailQueue } from "./thumbnailQueue";

// Mock crypto module for thumbnailQueue
vi.mock("@televault/crypto", () => ({
  decryptThumbnail: vi.fn(
    async (_key: CryptoKey, _idBytes: Uint8Array, cipher: Uint8Array) => {
      // Return mock jpeg or webp
      return new Uint8Array([0xff, 0xd8, ...Array.from(cipher)]);
    },
  ),
  hexToBytes: (hex: string) => new Uint8Array(hex.length / 2),
}));

describe("ThumbnailQueue", () => {
  let mockKey: CryptoKey;

  beforeEach(() => {
    thumbnailQueue.clear();
    thumbnailQueue.setMaxCacheSize(500);
    mockKey = {} as CryptoKey;
    globalThis.URL.createObjectURL = vi.fn(
      (_blob: Blob) => `blob:mock-${Math.random()}`,
    );
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  it("handles instant blur placeholder gracefully", () => {
    const invalid = thumbnailQueue.getBlurPlaceholder("item-1", null);
    expect(invalid).toBeNull();
  });

  it("processes requests and notifies subscriber", async () => {
    const cipher = new Uint8Array([1, 2, 3, 4]);
    let readyUrl = "";

    await new Promise<void>((resolve) => {
      thumbnailQueue.request(
        "file-1",
        cipher,
        mockKey,
        (url) => {
          readyUrl = url;
          resolve();
        },
        10,
      );
    });

    expect(readyUrl).toMatch(/^blob:mock-/);
    expect(thumbnailQueue.hasCache("file-1")).toBe(true);
    expect(thumbnailQueue.getCacheSize()).toBe(1);
  });

  it("serves repeated requests directly from cache and touches LRU", async () => {
    const cipher = new Uint8Array([1, 2, 3]);

    let url1 = "";
    await new Promise<void>((resolve) => {
      thumbnailQueue.request("file-1", cipher, mockKey, (url) => {
        url1 = url;
        resolve();
      });
    });

    let url2 = "";
    thumbnailQueue.request("file-1", cipher, mockKey, (url) => {
      url2 = url;
    });

    expect(url1).toBe(url2);
    expect(thumbnailQueue.getCacheSize()).toBe(1);
  });

  it("evicts oldest items according to LRU order when cache limit is exceeded", async () => {
    thumbnailQueue.setMaxCacheSize(2);

    const f1 = new Uint8Array([1]);
    const f2 = new Uint8Array([2]);
    const f3 = new Uint8Array([3]);

    // Add file-1
    await new Promise<void>((resolve) => {
      thumbnailQueue.request("f1", f1, mockKey, () => resolve());
    });
    // Add file-2
    await new Promise<void>((resolve) => {
      thumbnailQueue.request("f2", f2, mockKey, () => resolve());
    });

    expect(thumbnailQueue.hasCache("f1")).toBe(true);
    expect(thumbnailQueue.hasCache("f2")).toBe(true);

    // Touch f1 by requesting it again so f2 becomes the oldest!
    thumbnailQueue.request("f1", f1, mockKey, () => {});

    // Add file-3, should evict f2 (not f1)
    await new Promise<void>((resolve) => {
      thumbnailQueue.request("f3", f3, mockKey, () => resolve());
    });

    expect(thumbnailQueue.hasCache("f1")).toBe(true);
    expect(thumbnailQueue.hasCache("f3")).toBe(true);
    expect(thumbnailQueue.hasCache("f2")).toBe(false);
    expect(globalThis.URL.revokeObjectURL).toHaveBeenCalled();
  });

  it("cancels pending requests cleanly", () => {
    const listener = vi.fn();
    const cancel = thumbnailQueue.request(
      "f-cancel",
      () => new Promise(() => {}),
      mockKey,
      listener,
    );
    cancel();
    // After cancel, should not retain listeners
    expect(listener).not.toHaveBeenCalled();
  });

  it("clears all cached entries on lock", async () => {
    const f1 = new Uint8Array([1]);
    await new Promise<void>((resolve) => {
      thumbnailQueue.request("f-clear", f1, mockKey, () => resolve());
    });
    expect(thumbnailQueue.getCacheSize()).toBe(1);

    thumbnailQueue.clear();
    expect(thumbnailQueue.getCacheSize()).toBe(0);
    expect(thumbnailQueue.hasCache("f-clear")).toBe(false);
  });

  it("supports batched calling format request(id, thumbKey, onReady)", async () => {
    const listener = vi.fn();
    const cancel = thumbnailQueue.request("f-batch", mockKey, listener);
    expect(typeof cancel).toBe("function");
    // Cancel cleanly
    cancel();
  });
});
