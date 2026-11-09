// TeleVault Streaming Decryption Service Worker
// Provides on-the-fly range streaming for encrypted media directly to HTML5 video players

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), self.skipWaiting()]));
});

// Active stream sessions registered by the web application
// id -> { id, mime, size, chunkSize, totalChunks, chunkCache: Map<number, Promise<Uint8Array>> }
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
    const { id, mime, size, chunkSize, totalChunks, initialChunk } = event.data;
    try {
      try {
        await self.clients.claim();
      } catch (_) {}

      const session = {
        id,
        mime: mime || "video/mp4",
        size: Number(size),
        chunkSize: Number(chunkSize) || 16 * 1024 * 1024,
        totalChunks: Number(totalChunks) || 1,
        chunkCache: new Map(),
      };

      if (initialChunk) {
        session.chunkCache.set(0, Promise.resolve(new Uint8Array(initialChunk)));
      }

      streamSessions.set(id, session);
      event.ports[0]?.postMessage({ ok: true, url: `/stream/${id}` });
    } catch (err) {
      event.ports[0]?.postMessage({ ok: false, error: String(err) });
    }
    return;
  }

  if (event.data.type === "PUSH_CHUNK") {
    const { id, chunkIndex, chunkData } = event.data;
    const session = streamSessions.get(id);
    if (session && chunkData) {
      session.chunkCache.set(chunkIndex, Promise.resolve(new Uint8Array(chunkData)));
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

async function getChunk(session, chunkIndex) {
  if (chunkIndex < 0 || chunkIndex >= session.totalChunks) {
    return new Uint8Array(0);
  }

  if (session.chunkCache.has(chunkIndex)) {
    return session.chunkCache.get(chunkIndex);
  }

  const promise = (async () => {
    const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of clientList) {
      const response = await new Promise((resolve) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => resolve(null), 15000);
        channel.port1.onmessage = (e) => {
          clearTimeout(timeout);
          resolve(e.data);
        };
        client.postMessage(
          { type: "NEED_CHUNK", id: session.id, chunkIndex },
          [channel.port2],
        );
      });

      if (response && response.ok && response.chunkData) {
        return new Uint8Array(response.chunkData);
      }
    }
    throw new Error(`Chunk ${chunkIndex} not available from client`);
  })().catch((err) => {
    session.chunkCache.delete(chunkIndex);
    throw err;
  });

  session.chunkCache.set(chunkIndex, promise);

  // Keep cache bounded to 6 chunks (~96MB)
  if (session.chunkCache.size > 6) {
    const oldestKey = session.chunkCache.keys().next().value;
    session.chunkCache.delete(oldestKey);
  }

  return promise;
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
        // Open-ended request: bound to 1 chunk (16 MiB)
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
    const chunkData = await getChunk(session, c);
    const chunkStartInFile = c * session.chunkSize;

    const sliceStart = Math.max(0, start - chunkStartInFile);
    const sliceEnd = Math.min(chunkData.byteLength, end - chunkStartInFile + 1);

    if (sliceEnd > sliceStart) {
      const slice = chunkData.subarray(sliceStart, sliceEnd);
      resultBuf.set(slice, writeOffset);
      writeOffset += slice.byteLength;
    }
  }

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
    const session = streamSessions.get(id);

    if (session) {
      event.respondWith(
        handleStreamRequest(event.request, session).catch((err) => {
          console.error("Stream request error:", err);
          return new Response(`Stream error: ${err.message}`, { status: 500 });
        }),
      );
    }
  }
});
