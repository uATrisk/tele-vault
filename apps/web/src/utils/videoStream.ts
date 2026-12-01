import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
  ChunkInfo,
  createIncrementalSha256,
  IncrementalSha256,
  updateIncrementalHashYielding,
} from "@televault/crypto";
import { api } from "../api";

export interface VideoStreamSession {
  streamUrl: string;
  cleanup: () => void;
  completionPromise?: Promise<void>;
}

export interface VideoStreamOptions {
  downloadFilename?: string;
  verifySha256?: string;
  signal?: AbortSignal;
  preloadedChunk0Plain?: Uint8Array;
}

const MAX_STREAM_CIPHER_CACHE = 4;

interface ActiveStreamState {
  id: string;
  fileKey: CryptoKey;
  fileIdBytes: Uint8Array;
  chunks: ChunkInfo[];
  totalChunks: number;
  aborted: boolean;
  isDownloadMode: boolean;
  abortController: AbortController;
  downloadMap: Map<number, Promise<Uint8Array>>;
  worker?: ServiceWorker;
  onProgress?: (loaded: number, total: number) => void;
  hasher?: IncrementalSha256;
  verifySha256?: string;
  nextHashIdx: number;
  hashSequentialBroken: boolean;
  cleanupTimer?: ReturnType<typeof setTimeout>;
  resolveCompletion?: () => void;
  rejectCompletion?: (err: unknown) => void;
}

const activeStreams = new Map<string, ActiveStreamState>();

function teardownStreamSession(stream: ActiveStreamState) {
  if (stream.cleanupTimer) {
    clearTimeout(stream.cleanupTimer);
    stream.cleanupTimer = undefined;
  }
  stream.aborted = true;
  try {
    stream.abortController.abort();
  } catch {}
  stream.downloadMap.clear();
  activeStreams.delete(stream.id);
  try {
    stream.worker?.postMessage({
      type: "UNREGISTER_STREAM",
      id: stream.id,
    });
  } catch {}
}

function setBoundedDownloadMap(
  stream: ActiveStreamState,
  idx: number,
  promise: Promise<Uint8Array>,
) {
  if (stream.downloadMap.has(idx)) {
    stream.downloadMap.delete(idx);
  }
  stream.downloadMap.set(idx, promise);
  while (stream.downloadMap.size > MAX_STREAM_CIPHER_CACHE) {
    const oldestKey = stream.downloadMap.keys().next().value;
    if (oldestKey === undefined) break;
    stream.downloadMap.delete(oldestKey);
  }
}

// Handle on-demand chunk requests from the Service Worker (e.g. when seeking or streaming file downloads)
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
      // In sequential file-download mode, keep at most 1 upcoming chunk prefetching ahead
      if (stream.isDownloadMode && chunkIndex + 1 < stream.totalChunks) {
        const nextIdx = chunkIndex + 1;
        if (!stream.downloadMap.has(nextIdx)) {
          const nextPromise = api.downloadChunk(
            stream.chunks[nextIdx].fileId,
            stream.abortController.signal,
          );
          nextPromise.catch(() => {});
          setBoundedDownloadMap(stream, nextIdx, nextPromise);
        }
      }

      const chunkData = await fetchAndDecryptSingleChunk(stream, chunkIndex);
      if (chunkData) {
        if (stream.isDownloadMode) {
          stream.onProgress?.(
            Math.min(chunkIndex + 1, stream.totalChunks),
            stream.totalChunks,
          );

          if (stream.hasher && !stream.hashSequentialBroken) {
            if (chunkIndex === stream.nextHashIdx) {
              await updateIncrementalHashYielding(
                stream.hasher,
                chunkData,
                stream.abortController.signal,
              );
              stream.nextHashIdx++;
            } else {
              stream.hashSequentialBroken = true;
            }
          }

          if (
            chunkIndex === stream.totalChunks - 1 &&
            stream.hasher &&
            stream.verifySha256 &&
            !stream.hashSequentialBroken
          ) {
            const digest = stream.hasher.digestHex();
            if (digest !== stream.verifySha256) {
              const mismatchErr = new Error(
                `SHA-256 verification failed on download: expected ${stream.verifySha256}, got ${digest}`,
              );
              event.ports[0]?.postMessage({
                ok: false,
                error: mismatchErr.message,
              });
              stream.rejectCompletion?.(mismatchErr);
              teardownStreamSession(stream);
              return;
            }
          }
        }

        const transferBuf =
          chunkData.byteOffset === 0 &&
          chunkData.byteLength === chunkData.buffer.byteLength
            ? chunkData.buffer
            : chunkData.buffer.slice(
                chunkData.byteOffset,
                chunkData.byteOffset + chunkData.byteLength,
              );
        event.ports[0]?.postMessage({ ok: true, chunkData: transferBuf }, [
          transferBuf,
        ]);

        if (stream.isDownloadMode && chunkIndex === stream.totalChunks - 1) {
          stream.resolveCompletion?.();
          stream.cleanupTimer = setTimeout(() => {
            teardownStreamSession(stream);
          }, 15000);
        }
      } else {
        event.ports[0]?.postMessage({ ok: false });
        if (stream.isDownloadMode) {
          stream.rejectCompletion?.(new Error(`Missing chunk ${chunkIndex}`));
        }
      }
    } catch (err) {
      console.warn(`Failed to satisfy NEED_CHUNK ${chunkIndex}:`, err);
      event.ports[0]?.postMessage({ ok: false, error: String(err) });
      if (stream.isDownloadMode) {
        stream.rejectCompletion?.(err);
        teardownStreamSession(stream);
      }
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
    downloadPromise = api.downloadChunk(
      stream.chunks[idx].fileId,
      stream.abortController.signal,
    );
    setBoundedDownloadMap(stream, idx, downloadPromise);
  }

  let cipher: Uint8Array;
  try {
    cipher = await downloadPromise;
  } catch (err) {
    stream.downloadMap.delete(idx);
    throw err;
  }

  // Release ciphertext immediately after retrieval in download mode (or evict on error)
  if (stream.isDownloadMode) {
    stream.downloadMap.delete(idx);
  }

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
  options?: VideoStreamOptions,
): Promise<VideoStreamSession | null> {
  if (options?.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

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

    const sessionId = `${item.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const isDownloadMode = Boolean(options?.downloadFilename);
    const abortController = new AbortController();

    let resolveCompletion: (() => void) | undefined;
    let rejectCompletion: ((err: unknown) => void) | undefined;
    const completionPromise = isDownloadMode
      ? new Promise<void>((resolve, reject) => {
          resolveCompletion = resolve;
          rejectCompletion = reject;
        })
      : undefined;

    const streamState: ActiveStreamState = {
      id: sessionId,
      fileKey,
      fileIdBytes,
      chunks,
      totalChunks,
      aborted: false,
      isDownloadMode,
      abortController,
      downloadMap: new Map(),
      worker: targetWorker,
      onProgress,
      hasher: isDownloadMode && options?.verifySha256 ? createIncrementalSha256() : undefined,
      verifySha256: options?.verifySha256,
      nextHashIdx: 0,
      hashSequentialBroken: false,
      resolveCompletion,
      rejectCompletion,
    };
    activeStreams.set(sessionId, streamState);

    const onExternalAbort = () => {
      teardownStreamSession(streamState);
      streamState.rejectCompletion?.(new DOMException("Aborted", "AbortError"));
    };
    if (options?.signal) {
      if (options.signal.aborted) {
        onExternalAbort();
        throw new DOMException("Aborted", "AbortError");
      }
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    // 1. Download & decrypt Part 1 (Chunk 0) immediately, or reuse preloaded Chunk 0
    let chunk0Plain = options?.preloadedChunk0Plain;
    if (!chunk0Plain) {
      const chunk0Cipher = await api.downloadChunk(
        chunks[0].fileId,
        abortController.signal,
      );
      if (streamState.aborted) {
        activeStreams.delete(sessionId);
        return null;
      }

      chunk0Plain = await decryptChunk(
        fileKey,
        fileIdBytes,
        0,
        totalChunks,
        chunk0Cipher,
      );
    }
    if (streamState.aborted) {
      activeStreams.delete(sessionId);
      return null;
    }

    if (streamState.isDownloadMode && streamState.hasher) {
      await updateIncrementalHashYielding(
        streamState.hasher,
        chunk0Plain,
        abortController.signal,
      );
      streamState.nextHashIdx = 1;
    }

    // 2. Register stream with the Service Worker and transfer Part 1
    const regResult = await new Promise<{ ok: boolean; url?: string }>((resolve) => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => resolve({ ok: false }), 4000);

      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        resolve(event.data || { ok: false });
      };

      // Clone array buffer for transferable postMessage
      const initialBuffer = chunk0Plain!.buffer.slice(
        chunk0Plain!.byteOffset,
        chunk0Plain!.byteOffset + chunk0Plain!.byteLength,
      );

      targetWorker.postMessage(
        {
          type: "REGISTER_STREAM",
          id: sessionId,
          mime: mime || "application/octet-stream",
          size,
          chunkSize: item.chunkSize || 16 * 1024 * 1024,
          totalChunks,
          downloadFilename: options?.downloadFilename,
          initialChunk: initialBuffer,
        },
        [initialBuffer, channel.port2],
      );
    });

    if (!regResult.ok) {
      options?.signal?.removeEventListener("abort", onExternalAbort);
      activeStreams.delete(sessionId);
      return null;
    }

    if (isDownloadMode) {
      onProgress?.(1, totalChunks);
      if (totalChunks > 1) {
        // Pre-warm Chunk 1 ciphertext quietly so SW NEED_CHUNK(1) lands fast
        const chunk1Promise = api.downloadChunk(
          chunks[1].fileId,
          abortController.signal,
        );
        chunk1Promise.catch(() => {});
        setBoundedDownloadMap(streamState, 1, chunk1Promise);
      } else {
        streamState.resolveCompletion?.();
      }
    } else {
      // 3. For video playback, prefetch up to 2 chunks ahead cleanly
      (async () => {
        const lookahead = Math.min(2, totalChunks - 1);
        for (let i = 1; i <= lookahead; i++) {
          if (streamState.aborted) break;
          try {
            const plainBytes = await fetchAndDecryptSingleChunk(streamState, i);
            if (streamState.aborted || !plainBytes) break;

            onProgress?.(i + 1, totalChunks);

            const buf = plainBytes.buffer.slice(
              plainBytes.byteOffset,
              plainBytes.byteOffset + plainBytes.byteLength,
            );
            targetWorker.postMessage(
              {
                type: "PUSH_CHUNK",
                id: sessionId,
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
    }

    return {
      streamUrl: `/stream/${sessionId}`,
      completionPromise,
      cleanup: () => {
        options?.signal?.removeEventListener("abort", onExternalAbort);
        teardownStreamSession(streamState);
      },
    };
  } catch (err: any) {
    if (err?.name === "AbortError") throw err;
    console.warn("Failed to create video stream session:", err);
    return null;
  }
}
