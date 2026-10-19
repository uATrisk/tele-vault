import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
  ChunkInfo,
} from "@televault/crypto";
import { api } from "../api";

export interface VideoStreamSession {
  streamUrl: string;
  cleanup: () => void;
}

interface ActiveStreamState {
  id: string;
  fileKey: CryptoKey;
  fileIdBytes: Uint8Array;
  chunks: ChunkInfo[];
  totalChunks: number;
  aborted: boolean;
  downloadMap: Map<number, Promise<Uint8Array>>;
}

const activeStreams = new Map<string, ActiveStreamState>();

// Handle on-demand chunk requests from the Service Worker (e.g. when seeking)
if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", async (event) => {
    if (!event.data || event.data.type !== "NEED_CHUNK") return;
    const { id, chunkIndex } = event.data;
    const stream = activeStreams.get(id);
    if (!stream || stream.aborted) {
      event.ports[0]?.postMessage({ ok: false });
      return;
    }

    try {
      const chunkData = await fetchAndDecryptSingleChunk(stream, chunkIndex);
      if (chunkData) {
        event.ports[0]?.postMessage({ ok: true, chunkData: chunkData.buffer }, [
          chunkData.buffer,
        ]);
      } else {
        event.ports[0]?.postMessage({ ok: false });
      }
    } catch (err) {
      console.warn(`Failed to satisfy NEED_CHUNK ${chunkIndex}:`, err);
      event.ports[0]?.postMessage({ ok: false, error: String(err) });
    }
  });
}

async function fetchAndDecryptSingleChunk(
  stream: ActiveStreamState,
  idx: number,
): Promise<Uint8Array | null> {
  if (idx < 0 || idx >= stream.totalChunks || stream.aborted) {
    return null;
  }

  let downloadPromise = stream.downloadMap.get(idx);
  if (!downloadPromise) {
    downloadPromise = api.downloadChunk(stream.chunks[idx].fileId);
    stream.downloadMap.set(idx, downloadPromise);
  }

  const cipher = await downloadPromise;
  if (stream.aborted) return null;

  return decryptChunk(
    stream.fileKey,
    stream.fileIdBytes,
    idx,
    stream.totalChunks,
    cipher,
  );
}

export async function ensureServiceWorkerRegistered(): Promise<boolean> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const readyReg = await navigator.serviceWorker.ready;
    const worker =
      navigator.serviceWorker.controller ||
      readyReg.active ||
      readyReg.waiting ||
      readyReg.installing;

    if (!worker) return false;

    // Instruct worker to claim all window clients immediately
    if (!navigator.serviceWorker.controller) {
      const activeWorker = readyReg.active || worker;
      await new Promise<void>((resolve) => {
        const ch = new MessageChannel();
        const t = setTimeout(resolve, 1500);
        ch.port1.onmessage = () => {
          clearTimeout(t);
          resolve();
        };
        activeWorker.postMessage({ type: "CLAIM_CLIENTS" }, [ch.port2]);
      });
    }

    return Boolean(navigator.serviceWorker.controller || readyReg.active || worker);
  } catch (err) {
    console.warn("Service Worker registration check failed:", err);
    return false;
  }
}

export async function createVideoStreamSession(
  item: ItemManifest,
  masterKey: CryptoKey,
  usePreview = false,
  onProgress?: (loaded: number, total: number) => void,
): Promise<VideoStreamSession | null> {
  const swReady = await ensureServiceWorkerRegistered();
  const readyReg = await navigator.serviceWorker?.ready;
  const targetWorker =
    navigator.serviceWorker?.controller ||
    readyReg?.active;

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
    const totalChunks = chunks.length;
    const subkeyLabel = isPreviewAvailable
      ? `file/${item.id}/preview`
      : `file/${item.id}`;

    const fileKey = await deriveSubkey(masterKey, subkeyLabel);
    const fileIdBytes = hexToBytes(item.id);

    const streamState: ActiveStreamState = {
      id: item.id,
      fileKey,
      fileIdBytes,
      chunks,
      totalChunks,
      aborted: false,
      downloadMap: new Map(),
    };
    activeStreams.set(item.id, streamState);

    // 1. Download and decrypt Part 1 (Chunk 0) immediately!
    const chunk0Cipher = await api.downloadChunk(chunks[0].fileId);
    if (streamState.aborted) return null;

    const chunk0Plain = await decryptChunk(
      fileKey,
      fileIdBytes,
      0,
      totalChunks,
      chunk0Cipher,
    );
    if (streamState.aborted) return null;

    // 2. Register stream with the Service Worker and transfer Part 1
    const regResult = await new Promise<{ ok: boolean; url?: string }>((resolve) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => resolve({ ok: false }), 4000);

      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        resolve(event.data || { ok: false });
      };

      // Clone array buffer for transferable postMessage
      const initialBuffer = chunk0Plain.buffer.slice(
        chunk0Plain.byteOffset,
        chunk0Plain.byteOffset + chunk0Plain.byteLength,
      );

      targetWorker.postMessage(
        {
          type: "REGISTER_STREAM",
          id: item.id,
          mime: mime || "video/mp4",
          size,
          chunkSize: item.chunkSize || 16 * 1024 * 1024,
          totalChunks,
          initialChunk: initialBuffer,
        },
        [initialBuffer, channel.port2],
      );
    });

    if (!regResult.ok) {
      activeStreams.delete(item.id);
      return null;
    }

    // 3. Start background download & decryption loop for Parts 2, 3, 4...
    (async () => {
      const windowSize = 2; // Keep 2 chunks in flight concurrently
      for (let w = 1; w <= Math.min(windowSize, totalChunks - 1); w++) {
        if (!streamState.downloadMap.has(w)) {
          streamState.downloadMap.set(w, api.downloadChunk(chunks[w].fileId));
        }
      }

      for (let i = 1; i < totalChunks; i++) {
        if (streamState.aborted) break;

        // Pipeline next chunk ahead
        const nextIdx = i + windowSize;
        if (nextIdx < totalChunks && !streamState.downloadMap.has(nextIdx)) {
          streamState.downloadMap.set(
            nextIdx,
            api.downloadChunk(chunks[nextIdx].fileId),
          );
        }

        try {
          const plainBytes = await fetchAndDecryptSingleChunk(streamState, i);
          if (streamState.aborted || !plainBytes) break;

          onProgress?.(i + 1, totalChunks);

          // Push decrypted chunk directly into Service Worker cache
          const buf = plainBytes.buffer.slice(
            plainBytes.byteOffset,
            plainBytes.byteOffset + plainBytes.byteLength,
          );
          targetWorker.postMessage(
            {
              type: "PUSH_CHUNK",
              id: item.id,
              chunkIndex: i,
              chunkData: buf,
            },
            [buf],
          );
        } catch (err) {
          console.warn(`Background streaming chunk ${i} failed:`, err);
        }
      }
    })();

    return {
      streamUrl: `/stream/${item.id}?t=${Date.now()}`,
      cleanup: () => {
        streamState.aborted = true;
        activeStreams.delete(item.id);
        targetWorker.postMessage({
          type: "UNREGISTER_STREAM",
          id: item.id,
        });
      },
    };
  } catch (err) {
    console.warn("Failed to create video stream session:", err);
    activeStreams.delete(item.id);
    return null;
  }
}
