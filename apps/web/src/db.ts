// IndexedDB Storage for remembered session key, thumbnail cache, and upload resume state

const DB_NAME = "televault_client_db";
const DB_VERSION = 2;

export interface UploadJobRecord {
  id: string; // uploadId
  itemId: string;
  fileIdHex: string;
  name: string;
  relativePath?: string;
  size: number;
  mime: string;
  lastModified?: number;
  sha256: string;
  firstMibFingerprint?: string;
  chunkSize: number;
  totalChunks: number;
  confirmedChunks: Array<{
    idx: number;
    messageId: number;
    fileId: string;
    size: number;
  }>;
  status:
    | "queued"
    | "hashing"
    | "uploading"
    | "committing"
    | "verifying"
    | "verified"
    | "paused"
    | "failed"
    | "skipped"
    | "ignored";
  error?: string;
  failedAt?: number;
  retryCount?: number;
  technicalError?: string;
  parentId?: string | null;
  updatedAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains("session")) {
        db.createObjectStore("session", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("thumbCache")) {
        db.createObjectStore("thumbCache", { keyPath: "itemId" });
      }
      if (!db.objectStoreNames.contains("uploadJobs")) {
        db.createObjectStore("uploadJobs", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("fileHandles")) {
        db.createObjectStore("fileHandles", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("verificationCache")) {
        db.createObjectStore("verificationCache", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const idb = {
  async get(key: string): Promise<any> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("session", "readonly");
      const req = tx.objectStore("session").get(key);
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => reject(req.error);
    });
  },

  async set(key: string, value: any): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("session", "readwrite");
      tx.objectStore("session").put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async saveRememberedKey(
    masterKey: CryptoKey,
    expiryDays = 30,
    isPermanent = true,
  ): Promise<void> {
    const db = await openDB();
    const expiry = isPermanent
      ? Date.now() + expiryDays * 24 * 60 * 60 * 1000
      : Date.now() + 24 * 60 * 60 * 1000;
    try {
      sessionStorage.setItem("tv_session_active", "true");
    } catch {
      // ignore
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction("session", "readwrite");
      tx.objectStore("session").put({
        key: "masterKey",
        cryptoKey: masterKey,
        expiry,
        isPermanent,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getRememberedKey(): Promise<CryptoKey | null> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("session", "readwrite");
      const store = tx.objectStore("session");
      const req = store.get("masterKey");
      req.onsuccess = () => {
        const data = req.result;
        if (!data) return resolve(null);
        if (Date.now() > data.expiry) {
          store.delete("masterKey");
          return resolve(null);
        }
        // If device was not explicitly remembered, require the current tab session to still be active
        if (data.isPermanent === false) {
          try {
            if (!sessionStorage.getItem("tv_session_active")) {
              store.delete("masterKey");
              return resolve(null);
            }
          } catch {
            // ignore
          }
        }
        resolve(data.cryptoKey);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async clearRememberedKey(): Promise<void> {
    try {
      sessionStorage.removeItem("tv_session_active");
    } catch {
      // ignore
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("session", "readwrite");
      tx.objectStore("session").delete("masterKey");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getCachedThumb(itemId: string): Promise<Uint8Array | null> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("thumbCache", "readonly");
      const req = tx.objectStore("thumbCache").get(itemId);
      req.onsuccess = () => resolve(req.result ? req.result.bytes : null);
      req.onerror = () => reject(req.error);
    });
  },

  async setCachedThumb(itemId: string, bytes: Uint8Array): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("thumbCache", "readwrite");
      tx.objectStore("thumbCache").put({ itemId, bytes, cachedAt: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  /**
   * Enforces an LRU eviction policy on IndexedDB thumbnail cache.
   * If cache exceeds maxEntries (default 1,000), deletes the oldest thumbnails based on cachedAt.
   */
  async trimThumbCache(maxEntries = 1000): Promise<number> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("thumbCache", "readwrite");
      const store = tx.objectStore("thumbCache");
      const countReq = store.count();

      countReq.onsuccess = () => {
        const count = countReq.result;
        if (count <= maxEntries) {
          resolve(0);
          return;
        }
        const toDeleteCount = count - maxEntries;
        const getAllReq = store.getAll();

        getAllReq.onsuccess = () => {
          const items = getAllReq.result || [];
          items.sort((a, b) => (a.cachedAt || 0) - (b.cachedAt || 0));
          const toRemove = items.slice(0, toDeleteCount);
          for (const item of toRemove) {
            store.delete(item.itemId);
          }
          resolve(toRemove.length);
        };
        getAllReq.onerror = () => resolve(0);
      };

      countReq.onerror = () => resolve(0);
      tx.oncomplete = () => {};
      tx.onerror = () => reject(tx.error);
    });
  },

  async clearThumbCache(): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("thumbCache", "readwrite");
      tx.objectStore("thumbCache").clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveUploadJob(job: UploadJobRecord): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("uploadJobs", "readwrite");
      tx.objectStore("uploadJobs").put(job);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getUploadJobs(): Promise<UploadJobRecord[]> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("uploadJobs", "readonly");
      const req = tx.objectStore("uploadJobs").getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },

  async deleteUploadJob(id: string): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("uploadJobs", "readwrite");
      tx.objectStore("uploadJobs").delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveFileHandle(id: string, handle: any): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("fileHandles", "readwrite");
      tx.objectStore("fileHandles").put({ id, handle });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getFileHandle(id: string): Promise<any | null> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("fileHandles", "readonly");
      const req = tx.objectStore("fileHandles").get(id);
      req.onsuccess = () => resolve(req.result ? req.result.handle : null);
      req.onerror = () => reject(req.error);
    });
  },

  async deleteFileHandle(id: string): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("fileHandles", "readwrite");
      tx.objectStore("fileHandles").delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async saveVerificationCache(key: string, sha256: string): Promise<void> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("verificationCache", "readwrite");
      tx.objectStore("verificationCache").put({
        key,
        sha256,
        cachedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },

  async getVerificationCache(key: string): Promise<string | null> {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("verificationCache", "readonly");
      const req = tx.objectStore("verificationCache").get(key);
      req.onsuccess = () => resolve(req.result ? req.result.sha256 : null);
      req.onerror = () => reject(req.error);
    });
  },

  async clearAllCaches(): Promise<void> {
    const db = await openDB();
    const stores = [
      "thumbCache",
      "uploadJobs",
      "fileHandles",
      "verificationCache",
    ];
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite");
      for (const s of stores) {
        if (db.objectStoreNames.contains(s)) {
          tx.objectStore(s).clear();
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};
