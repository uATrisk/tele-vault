import { ItemManifest, deriveSubkey, hexToBytes, ChunkInfo } from "@televault/crypto";

export interface StoredSessionData {
  id: string;
  mime: string;
  size: number;
  chunkSize: number;
  chunks: ChunkInfo[];
  rawKey: number[];
  fileIdBytes: number[];
}

const activeSessionsStore = new Map<string, StoredSessionData>();

// Respond to Service Worker recovery requests if the worker restarts in background
if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "REQUEST_STREAM_SESSION") {
      const id = event.data.id;
      const sessionData = activeSessionsStore.get(id);
      if (sessionData) {
        event.ports[0]?.postMessage({ ok: true, session: sessionData });
      } else {
        event.ports[0]?.postMessage({ ok: false });
      }
    }
  });
}

export async function ensureServiceWorkerRegistered(): Promise<boolean> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const readyReg = await navigator.serviceWorker.ready;
    let worker =
      navigator.serviceWorker.controller ||
      readyReg.active ||
      readyReg.waiting ||
      readyReg.installing;

    if (!worker) {
      return false;
    }

    // If controller is null (e.g. after refresh), instruct worker to claim this window client
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        const ch = new MessageChannel();
        const t = setTimeout(resolve, 1500);
        ch.port1.onmessage = () => {
          clearTimeout(t);
          resolve();
        };
        worker.postMessage({ type: "CLAIM_CLIENTS" }, [ch.port2]);
      });
    }

    // Wait briefly for controllerchange if activating for the first time
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 2000);
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
      });
    }

    return Boolean(navigator.serviceWorker.controller || readyReg.active || worker);
  } catch (err) {
    console.warn("Service Worker registration check failed:", err);
    return false;
  }
}

export interface VideoStreamSession {
  streamUrl: string;
  cleanup: () => void;
}

export async function createVideoStreamSession(
  item: ItemManifest,
  masterKey: CryptoKey,
  usePreview = false,
): Promise<VideoStreamSession | null> {
  const swReady = await ensureServiceWorkerRegistered();
  const readyReg = await navigator.serviceWorker?.ready;
  const targetWorker =
    navigator.serviceWorker?.controller ||
    readyReg?.active ||
    readyReg?.waiting;

  if (!swReady || !targetWorker) {
    return null;
  }

  try {
    const isPreviewAvailable =
      usePreview &&
      Boolean(item.preview && item.preview.chunks && item.preview.chunks.length > 0);

    const chunks = isPreviewAvailable ? item.preview!.chunks : item.chunks;
    const mime = isPreviewAvailable ? item.preview!.mime : item.mime;
    const size = isPreviewAvailable ? item.preview!.size : item.size;
    const subkeyLabel = isPreviewAvailable
      ? `file/${item.id}/preview`
      : `file/${item.id}`;

    const HKDF_SALT = new TextEncoder().encode("tv1");
    const rawKeyBuf = await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: HKDF_SALT,
        info: new TextEncoder().encode(subkeyLabel),
      },
      masterKey,
      256,
    );
    const rawKey = Array.from(new Uint8Array(rawKeyBuf));
    const fileIdBytes = Array.from(hexToBytes(item.id));

    const sessionData: StoredSessionData = {
      id: item.id,
      mime: mime || "video/mp4",
      size,
      chunkSize: item.chunkSize || 16 * 1024 * 1024,
      chunks,
      rawKey,
      fileIdBytes,
    };
    activeSessionsStore.set(item.id, sessionData);

    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => {
        resolve(null);
      }, 4000);

      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        if (event.data && event.data.ok) {
          resolve({
            streamUrl: `/stream/${item.id}?t=${Date.now()}`,
            cleanup: () => {
              activeSessionsStore.delete(item.id);
              const worker = navigator.serviceWorker?.controller || targetWorker;
              worker?.postMessage({
                type: "UNREGISTER_STREAM",
                id: item.id,
              });
            },
          });
        } else {
          activeSessionsStore.delete(item.id);
          resolve(null);
        }
      };

      targetWorker.postMessage(
        {
          type: "REGISTER_STREAM",
          ...sessionData,
        },
        [channel.port2],
      );
    });
  } catch (err) {
    console.warn("Failed to create video stream session:", err);
    activeSessionsStore.delete(item.id);
    return null;
  }
}
