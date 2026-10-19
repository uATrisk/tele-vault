import { ItemManifest, deriveSubkey } from "@televault/crypto";

let swRegistered = false;

export async function ensureServiceWorkerRegistered(): Promise<boolean> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }

  if (swRegistered && navigator.serviceWorker.controller) {
    return true;
  }

  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    swRegistered = true;

    // Check if controller is immediately active
    if (navigator.serviceWorker.controller) {
      return true;
    }

    // Wait briefly for controllerchange if activating for the first time
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(Boolean(navigator.serviceWorker.controller)), 1000);
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => {
          clearTimeout(timeout);
          resolve(true);
        },
        { once: true },
      );
    });
  } catch (err) {
    console.warn("Service Worker registration failed:", err);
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
  const controller = navigator.serviceWorker?.controller;

  if (!swReady || !controller) {
    return null;
  }

  try {
    const isPreviewAvailable =
      usePreview &&
      Boolean(item.preview && item.preview.chunks && item.preview.chunks.length > 0);

    const chunks = isPreviewAvailable ? item.preview!.chunks : item.chunks;
    const mime = isPreviewAvailable ? item.preview!.mime : item.mime;
    const subkeyLabel = isPreviewAvailable
      ? `file/${item.id}/preview`
      : `file/${item.id}`;

    const fileKey = await deriveSubkey(masterKey, subkeyLabel);
    const rawKeyBuf = await crypto.subtle.exportKey("raw", fileKey);
    const rawKey = Array.from(new Uint8Array(rawKeyBuf));

    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => {
        resolve(null);
      }, 1500);

      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        if (event.data && event.data.ok) {
          resolve({
            streamUrl: `/stream/${item.id}?t=${Date.now()}`,
            cleanup: () => {
              controller.postMessage({
                type: "UNREGISTER_STREAM",
                id: item.id,
              });
            },
          });
        } else {
          resolve(null);
        }
      };

      controller.postMessage(
        {
          type: "REGISTER_STREAM",
          id: item.id,
          mime: mime || "video/mp4",
          size: item.size,
          chunkSize: item.chunkSize || 16 * 1024 * 1024,
          chunks,
          rawKey,
        },
        [channel.port2],
      );
    });
  } catch (err) {
    console.warn("Failed to create video stream session:", err);
    return null;
  }
}
