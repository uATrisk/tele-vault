// TeleVault Streaming Decryption Service Worker
// Provides on-the-fly range streaming for encrypted media directly to HTML5 video players

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), self.skipWaiting()]));
});

const CHUNK_AAD_PREFIX = new TextEncoder().encode("tv1/chunk");

function buildChunkAAD(fileIdBytes, chunkIndex, chunkCount) {
  const aad = new Uint8Array(9 + 16 + 4 + 4);
  aad.set(CHUNK_AAD_PREFIX, 0);
  aad.set(fileIdBytes, 9);
  const view = new DataView(aad.buffer);
  view.setUint32(25, chunkIndex, false); // Big-Endian u32
  view.setUint32(29, chunkCount, false); // Big-Endian u32
  return aad;
}

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// Active stream sessions registered by the web application
const streamSessions = new Map();

self.addEventListener("message", async (event) => {
  if (!event.data || !event.data.type) return;

  if (event.data.type === "CLAIM_CLIENTS") {
    try {
      await self.clients.claim();
      event.ports[0]?.postMessage({ ok: true, controlled: true });
    } catch (e) {
      event.ports[0]?.postMessage({ ok: false, error: String(e) });
    }
    return;
  }

  if (event.data.type === "PING") {
    try {
      await self.clients.claim();
    } catch (_) {}
    event.ports[0]?.postMessage({ ok: true, active: true });
    return;
  }

  if (event.data.type === "REGISTER_STREAM") {
    const { id, mime, size, chunkSize, chunks, rawKey, fileIdBytes: passedFileIdBytes } = event.data;
    try {
      try {
        await self.clients.claim();
      } catch (_) {}

      const fileKey = await crypto.subtle.importKey(
        "raw",
        new Uint8Array(rawKey),
        { name: "AES-GCM" },
        false,
        ["decrypt"],
      );
      const fileIdBytes = passedFileIdBytes
        ? new Uint8Array(passedFileIdBytes)
        : hexToBytes(id);

      streamSessions.set(id, {
        id,
        mime: mime || "video/mp4",
        size,
        chunkSize: chunkSize || 16 * 1024 * 1024,
        chunks,
        fileKey,
        fileIdBytes,
        chunkCache: new Map(),
      });
      event.ports[0]?.postMessage({ ok: true, url: `/stream/${id}` });
    } catch (err) {
      event.ports[0]?.postMessage({ ok: false, error: String(err) });
    }
    return;
  }

  if (event.data.type === "UNREGISTER_STREAM") {
    const { id } = event.data;
    if (streamSessions.has(id)) {
      const session = streamSessions.get(id);
      session.chunkCache.clear();
      streamSessions.delete(id);
    }
    return;
  }
});

async function resolveSession(id) {
  let session = streamSessions.get(id);
  if (session) return session;

  try {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientList) {
      const response = await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => resolve(null), 1000);
        channel.port1.onmessage = (e) => {
          clearTimeout(timeout);
          resolve(e.data);
        };
        client.postMessage({ type: "REQUEST_STREAM_SESSION", id }, [channel.port2]);
      });

      if (response && response.ok && response.session) {
        const s = response.session;
        const fileKey = await crypto.subtle.importKey(
          "raw",
          new Uint8Array(s.rawKey),
          { name: "AES-GCM" },
          false,
          ["decrypt"],
        );
        const restored = {
          id: s.id,
          mime: s.mime || "video/mp4",
          size: s.size,
          chunkSize: s.chunkSize || 16 * 1024 * 1024,
          chunks: s.chunks,
          fileKey,
          fileIdBytes: new Uint8Array(s.fileIdBytes),
          chunkCache: new Map(),
        };
        streamSessions.set(id, restored);
        return restored;
      }
    }
  } catch (err) {
    console.warn("Session recovery failed:", err);
  }
  return undefined;
}

async function getDecryptedChunk(session, chunkIndex) {
  if (chunkIndex < 0 || chunkIndex >= session.chunks.length) {
    return new Uint8Array(0);
  }

  if (session.chunkCache.has(chunkIndex)) {
    return session.chunkCache.get(chunkIndex);
  }

  const promise = (async () => {
    const chunkInfo = session.chunks[chunkIndex];
    if (!chunkInfo) {
      throw new Error(`Chunk ${chunkIndex} not found in session manifest`);
    }

    const res = await fetch(`/api/chunks/${encodeURIComponent(chunkInfo.fileId)}`, {
      credentials: "include",
    });
    if (!res.ok) {
      throw new Error(`Failed to download chunk ${chunkIndex}: HTTP ${res.status}`);
    }
    const cipherBuf = await res.arrayBuffer();
    const cipherBytes = new Uint8Array(cipherBuf);

    if (cipherBytes.length < 28) {
      throw new Error(`Chunk ${chunkIndex} invalid: length ${cipherBytes.length} < 28`);
    }

    const iv = cipherBytes.subarray(0, 12);
    const ciphertext = cipherBytes.subarray(12);
    const aad = buildChunkAAD(session.fileIdBytes, chunkIndex, session.chunks.length);

    const plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv,
        additionalData: aad,
      },
      session.fileKey,
      ciphertext,
    );

    return new Uint8Array(plainBuf);
  })().catch((err) => {
    session.chunkCache.delete(chunkIndex);
    throw err;
  });

  session.chunkCache.set(chunkIndex, promise);

  // Keep cache bounded to 4 chunks (~64MB)
  if (session.chunkCache.size > 4) {
    const oldestKey = session.chunkCache.keys().next().value;
    session.chunkCache.delete(oldestKey);
  }

  return promise;
}

function prefetchNextChunk(session, chunkIndex) {
  if (chunkIndex >= 0 && chunkIndex < session.chunks.length) {
    if (!session.chunkCache.has(chunkIndex)) {
      getDecryptedChunk(session, chunkIndex).catch(() => {});
    }
  }
}

async function handleStreamRequest(request, session) {
  const totalSize = session.size;

  if (request.method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": session.mime,
        "Content-Length": String(totalSize),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache, no-store",
      },
    });
  }

  const rangeHeader = request.headers.get("range");
  let start = 0;
  let end = totalSize - 1;

  if (rangeHeader) {
    const matches = rangeHeader.match(/bytes=(\d+)-(\d*)/);
    if (matches) {
      start = parseInt(matches[1], 10);
      if (matches[2]) {
        end = parseInt(matches[2], 10);
      } else {
        // Open-ended request: bound to 1 chunk (16 MiB) so response arrives in <1.5s
        end = Math.min(start + session.chunkSize - 1, totalSize - 1);
      }
    }
  } else {
    // Non-range request: serve first chunk with Range support header
    end = Math.min(session.chunkSize - 1, totalSize - 1);
  }

  if (start >= totalSize || start > end) {
    return new Response(null, {
      status: 416,
      headers: {
        "Content-Range": `bytes */${totalSize}`,
      },
    });
  }

  end = Math.min(end, totalSize - 1);
  const requestedLength = end - start + 1;

  const startChunkIdx = Math.floor(start / session.chunkSize);
  const endChunkIdx = Math.floor(end / session.chunkSize);

  // Fetch needed chunk(s)
  const resultBuf = new Uint8Array(requestedLength);
  let writeOffset = 0;

  for (let c = startChunkIdx; c <= endChunkIdx; c++) {
    const chunkData = await getDecryptedChunk(session, c);
    const chunkStartInFile = c * session.chunkSize;

    const sliceStart = Math.max(0, start - chunkStartInFile);
    const sliceEnd = Math.min(chunkData.byteLength, end - chunkStartInFile + 1);

    if (sliceEnd > sliceStart) {
      const slice = chunkData.subarray(sliceStart, sliceEnd);
      resultBuf.set(slice, writeOffset);
      writeOffset += slice.byteLength;
    }
  }

  // Pre-fetch next chunk in background
  prefetchNextChunk(session, endChunkIdx + 1);

  return new Response(resultBuf, {
    status: 206,
    headers: {
      "Content-Type": session.mime,
      "Content-Range": `bytes ${start}-${end}/${totalSize}`,
      "Content-Length": String(requestedLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache, no-store",
    },
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (url.origin === self.location.origin && url.pathname.startsWith("/stream/")) {
    const id = url.pathname.slice("/stream/".length).split("/")[0].split("?")[0];
    event.respondWith(
      (async () => {
        const session = await resolveSession(id);
        if (!session) {
          return new Response(`Stream session not found for ${id}`, { status: 404 });
        }
        return handleStreamRequest(event.request, session);
      })().catch((err) => {
        console.error("Stream request error:", err);
        return new Response(`Stream error: ${err.message}`, { status: 500 });
      }),
    );
  }
});
