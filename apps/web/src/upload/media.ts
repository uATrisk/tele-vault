import { rgbaToThumbHash } from "thumbhash";

// Client-side media metadata extraction and thumbnail generation

export interface MediaMeta {
  width: number | null;
  height: number | null;
  durationMs: number | null;
  takenAt: string | null;
  thumbnailBytes: Uint8Array;
  thumbHash?: string | null;
  previewBytes?: Uint8Array | null;
  previewMime?: string | null;
  previewWidth?: number | null;
  previewHeight?: number | null;
  previewDurationMs?: number | null;
  isDecodable?: boolean;
  previewReason?: string | null;
}

/**
 * Extracts metadata and generates a thumbnail (<= 16 KB WebP or JPEG, ~320px long edge)
 * plus a 25-byte ThumbHash blur placeholder stored in the encrypted manifest.
 * For videos, also attempts client-side 360p preview if decodable and short (<8s).
 */
export async function processMediaFile(
  file: File,
  companionFile?: File,
): Promise<MediaMeta> {
  const isImage =
    file.type.startsWith("image/") ||
    /\.(jpe?g|png|gif|webp|svg|bmp|ico|heic|heif|avif)$/i.test(file.name);
  const isVideo =
    file.type.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v|mkv|avi|ogv)$/i.test(file.name);

  let width: number | null = null;
  let height: number | null = null;
  let durationMs: number | null = null;
  const takenAt: string = new Date(file.lastModified).toISOString();
  let thumbnailBytes: Uint8Array = new Uint8Array(0);
  let thumbHash: string | null = null;
  let previewBytes: Uint8Array | null = null;
  let previewMime: string | null = null;
  let previewWidth: number | null = null;
  let previewHeight: number | null = null;
  let previewDurationMs: number | null = null;
  let isDecodable = true;

  if (isImage) {
    try {
      const img = await createImageElement(file);
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      const res = await renderThumbnailCanvas(img, width, height);
      thumbnailBytes = res.thumbnailBytes;
      thumbHash = res.thumbHash;
    } catch {
      thumbnailBytes = generatePlaceholderThumb(file.name);
    }
  } else if (isVideo) {
    let previewReason: string | null = null;
    let gotRealFrame = false;

    // Check if companion photo is provided (e.g. iPhone Live Photo pair)
    if (companionFile) {
      try {
        const img = await createImageElement(companionFile);
        width = img.naturalWidth || img.width;
        height = img.naturalHeight || img.height;
        const res = await renderThumbnailCanvas(img, width, height);
        thumbnailBytes = res.thumbnailBytes;
        thumbHash = res.thumbHash;
        gotRealFrame = true;
      } catch {}
    }

    if (!gotRealFrame) {
      try {
        const videoResult = await processVideoFrame(file);
        width = videoResult.width;
        height = videoResult.height;
        durationMs = videoResult.durationMs;
        thumbnailBytes = videoResult.thumbnailBytes;
        thumbHash = videoResult.thumbHash;
        gotRealFrame = true;
      } catch (err: any) {
        // Decode failed (e.g. HEVC/HDR or unplayable container)
        isDecodable = false;
        thumbnailBytes = generatePlaceholderThumb(file.name, true);
        previewReason = `Preview not available for this format (${err?.message || "unsupported codec"})`;
      }
    }

    if (gotRealFrame) {
      // Rule 3: Small videos (<= 10 MB) play directly without requiring a preview
      if (file.size <= 10 * 1024 * 1024) {
        previewReason = "Small video (<10 MB): original plays directly";
      } else {
        previewReason = null;
      }
    }

    return {
      width,
      height,
      durationMs,
      takenAt,
      thumbnailBytes,
      thumbHash,
      previewBytes,
      previewMime,
      previewWidth,
      previewHeight,
      previewDurationMs,
      isDecodable,
      previewReason,
    };
  } else {
    thumbnailBytes = generatePlaceholderThumb(file.name, false);
  }

  return {
    width,
    height,
    durationMs,
    takenAt,
    thumbnailBytes,
    thumbHash,
    previewBytes,
    previewMime,
    previewWidth,
    previewHeight,
    previewDurationMs,
    isDecodable,
    previewReason: null,
  };
}

function createImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image decode error"));
    };
    img.src = url;
  });
}

/**
 * Hardware WebCodecs + MP4Box single-frame extraction.
 * Decodes sample 0 (keyframe) directly via GPU/hardware decoder.
 * Supported for both H.264 (avc1) and iPhone HEVC (hvc1/hev1) in .mov and .mp4.
 */
async function extractFrameWithWebCodecs(
  buf: ArrayBuffer,
  lastChunk?: ArrayBuffer,
  lastChunkOffset?: number,
): Promise<{
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  durationMs: number;
}> {
  if (
    typeof window === "undefined" ||
    typeof VideoDecoder === "undefined" ||
    typeof EncodedVideoChunk === "undefined"
  ) {
    throw new Error("WebCodecs VideoDecoder not supported in this environment");
  }

  const MP4BoxModule = await import("mp4box");
  const MP4Box = (MP4BoxModule as any).default || MP4BoxModule;
  const mp4boxfile = MP4Box.createFile();

  let videoTrack: any = null;
  const allSamples: any[] = [];

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (videoTrack) {
        resolve();
      } else {
        reject(new Error("MP4Box demux timeout"));
      }
    }, 4000);

    mp4boxfile.onError = (e: any) => {
      clearTimeout(timer);
      reject(new Error("MP4 demux error: " + (e?.message || e)));
    };

    mp4boxfile.onReady = (info: any) => {
      if (!info.videoTracks || info.videoTracks.length === 0) {
        clearTimeout(timer);
        return reject(new Error("No video tracks found"));
      }
      videoTrack = info.videoTracks[0];
      mp4boxfile.setExtractionOptions(videoTrack.id, null, { nbSamples: 2 });
      mp4boxfile.start();
    };

    mp4boxfile.onSamples = (_id: any, _user: any, samples: any[]) => {
      clearTimeout(timer);
      for (const s of samples) allSamples.push(s);
      resolve();
    };

    const fileBuffer = buf.slice(0) as any;
    fileBuffer.fileStart = 0;
    try {
      mp4boxfile.appendBuffer(fileBuffer);
      if (!videoTrack && lastChunk) {
        // moov atom placed at end of file (iPhone QuickTime MOV / Live Photos)
        const fbLast = lastChunk.slice(0) as any;
        fbLast.fileStart = lastChunkOffset || buf.byteLength;
        mp4boxfile.appendBuffer(fbLast);
      }
      mp4boxfile.flush();
      if (videoTrack) {
        clearTimeout(timer);
        resolve();
      }
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });

  if (!videoTrack) {
    throw new Error("No video track found");
  }

  // If moov was at end of file (iPhone QuickTime MOV / Live Photos),
  // samples were passed before onReady configured extraction.
  // Extract sample 0 directly from chunk 0 (buf) using MP4Box's sample table.
  if (allSamples.length === 0) {
    const trak = mp4boxfile.getTrackById(videoTrack.id);
    if (trak) {
      if (!trak.samples || trak.samples.length === 0) {
        try {
          mp4boxfile.buildTrakSampleLists(trak);
        } catch {}
      }
      if (trak.samples && trak.samples.length > 0) {
        // Look for sample 0 (or first sync keyframe within chunk 0)
        const s0 =
          trak.samples.find(
            (s: any) =>
              s.offset >= 0 && s.offset + s.size <= buf.byteLength && s.is_sync,
          ) ||
          trak.samples.find(
            (s: any) => s.offset >= 0 && s.offset + s.size <= buf.byteLength,
          ) ||
          trak.samples[0];

        if (s0 && s0.offset >= 0 && s0.offset + s0.size <= buf.byteLength) {
          allSamples.push({
            number: s0.number ?? 0,
            track_id: videoTrack.id,
            description: s0.description,
            is_sync: s0.is_sync ?? true,
            dts: s0.dts ?? 0,
            cts: s0.cts ?? 0,
            duration: s0.duration ?? 0,
            timescale: s0.timescale || videoTrack.timescale,
            size: s0.size,
            data: new Uint8Array(buf, s0.offset, s0.size),
          });
        }
      }
    }
  }

  if (allSamples.length === 0) {
    throw new Error("No video track or samples extracted");
  }

  const origWidth = videoTrack.video?.width || 640;
  const origHeight = videoTrack.video?.height || 360;
  const durationMs = Math.round(
    ((videoTrack.movie_duration || videoTrack.duration || 1) /
      (videoTrack.movie_timescale || videoTrack.timescale || 1)) *
      1000,
  );

  let description: Uint8Array | null = null;
  const trak = mp4boxfile.getTrackById(videoTrack.id);
  if (trak?.mdia?.minf?.stbl?.stsd?.entries) {
    for (const entry of trak.mdia.minf.stbl.stsd.entries) {
      if (entry.avcC) {
        const stream = new MP4Box.DataStream(
          undefined,
          0,
          MP4Box.DataStream.BIG_ENDIAN,
        );
        entry.avcC.write(stream);
        description = new Uint8Array(stream.buffer.slice(8));
        break;
      } else if (entry.hvcC) {
        const stream = new MP4Box.DataStream(
          undefined,
          0,
          MP4Box.DataStream.BIG_ENDIAN,
        );
        entry.hvcC.write(stream);
        description = new Uint8Array(stream.buffer.slice(8));
        break;
      }
    }
  }

  let effectiveConfig: VideoDecoderConfig = {
    codec: videoTrack.codec,
    codedWidth: origWidth,
    codedHeight: origHeight,
    description: description || undefined,
  };

  let support = await VideoDecoder.isConfigSupported(effectiveConfig).catch(
    () => ({ supported: false }),
  );
  if (
    !support.supported &&
    (videoTrack.codec.startsWith("hvc1") || videoTrack.codec.startsWith("hev1"))
  ) {
    const candidateCodecs = [
      "hvc1.1.6.L93.B0",
      "hvc1.1.6.L63.90",
      "hev1.1.6.L93.B0",
      "hvc1.2.4.L93.B0",
      "hvc1",
    ];
    for (const c of candidateCodecs) {
      const altConfig: VideoDecoderConfig = {
        ...effectiveConfig,
        codec: c,
      };
      const altSupport = await VideoDecoder.isConfigSupported(altConfig).catch(
        () => ({ supported: false }),
      );
      if (altSupport.supported) {
        effectiveConfig = altConfig;
        support = altSupport;
        break;
      }
    }
  }

  if (!support.supported) {
    throw new Error(`VideoDecoder does not support codec ${videoTrack.codec}`);
  }

  let decodedFrame: VideoFrame | null = null;
  let decoder: VideoDecoder | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      const decTimer = setTimeout(() => {
        reject(new Error("VideoDecoder timeout"));
      }, 4000);

      decoder = new VideoDecoder({
        output: (frame) => {
          clearTimeout(decTimer);
          if (!decodedFrame) {
            decodedFrame = frame;
          } else {
            frame.close();
          }
          resolve();
        },
        error: (e) => {
          clearTimeout(decTimer);
          reject(e);
        },
      });

      try {
        decoder.configure(effectiveConfig);
        const sample = allSamples[0];
        decoder.decode(
          new EncodedVideoChunk({
            type: sample.is_sync ? "key" : "delta",
            timestamp: sample.cts || 0,
            duration: sample.duration || 0,
            data: sample.data,
          }),
        );
        decoder.flush().catch(() => {});
      } catch (err) {
        clearTimeout(decTimer);
        reject(err);
      }
    });
  } finally {
    try {
      if (decoder && (decoder as VideoDecoder).state !== "closed") {
        (decoder as VideoDecoder).close();
      }
    } catch {}
  }

  if (!decodedFrame) {
    throw new Error("No video frame decoded");
  }

  const frame: VideoFrame = decodedFrame;
  const canvas = document.createElement("canvas");
  canvas.width = frame.displayWidth || origWidth;
  canvas.height = frame.displayHeight || origHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    frame.close();
    throw new Error("Failed to get 2D canvas context");
  }
  ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
  frame.close();

  return {
    canvas,
    width: canvas.width,
    height: canvas.height,
    durationMs,
  };
}

/**
 * Secondary HTMLVideoElement fallback with QuickTime container coercion.
 * Chromium rejects video/quicktime immediately; coercing to video/mp4 allows Chromium's
 * FFmpeg demuxer to parse H.264 tracks inside .MOV containers.
 */
async function extractFrameWithHtmlVideo(
  blob: Blob,
  fileName: string,
): Promise<{
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  durationMs: number;
}> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      return reject(new Error("DOM unavailable"));
    }

    const testVid = document.createElement("video");
    const canPlayQuicktime = Boolean(testVid.canPlayType("video/quicktime"));
    const isMov =
      /\.(mov|qt)$/i.test(fileName) || blob.type === "video/quicktime";
    // Ensure effectiveBlob carries a valid MIME type recognized by the engine
    const effectiveType = isMov
      ? canPlayQuicktime
        ? "video/quicktime"
        : "video/mp4"
      : blob.type || "video/mp4";
    const effectiveBlob =
      blob.type === effectiveType
        ? blob
        : new Blob([blob], { type: effectiveType });
    const url = URL.createObjectURL(effectiveBlob);

    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    // Offscreen DOM attachment for iOS WebKit to avoid background video suspension
    video.style.position = "fixed";
    video.style.top = "-9999px";
    video.style.left = "-9999px";
    video.style.opacity = "0.001";
    video.style.pointerEvents = "none";
    video.style.width = "1px";
    video.style.height = "1px";
    document.body.appendChild(video);

    let isDone = false;
    let seekTimer: any = null;
    let retriedSeek = false;

    const cleanup = () => {
      clearTimeout(timeout);
      if (seekTimer) clearTimeout(seekTimer);
      video.onloadeddata = null;
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      URL.revokeObjectURL(url);
      if (video.parentNode) {
        video.parentNode.removeChild(video);
      }
    };

    const timeout = setTimeout(() => {
      if (isDone) return;
      isDone = true;
      cleanup();
      reject(new Error("Video frame processing timeout"));
    }, 6000);

    const capture = () => {
      if (isDone) return;

      const width = video.videoWidth || 640;
      const height = video.videoHeight || 360;
      const durationMs = Math.round((video.duration || 0) * 1000);

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        isDone = true;
        cleanup();
        return reject(new Error("Failed to get 2D canvas context"));
      }
      ctx.drawImage(video, 0, 0, width, height);

      // Verify that the frame is not an unexposed solid-white ramp or empty canvas
      try {
        const sampleW = Math.min(width, 32);
        const sampleH = Math.min(height, 32);
        const sampleData = ctx.getImageData(0, 0, sampleW, sampleH).data;
        let isSolidWhite = true;
        let isSolidBlank = true;
        for (let i = 0; i < sampleData.length; i += 4) {
          const r = sampleData[i];
          const g = sampleData[i + 1];
          const b = sampleData[i + 2];
          const a = sampleData[i + 3];
          if (a > 0) isSolidBlank = false;
          if (r < 248 || g < 248 || b < 248) isSolidWhite = false;
          if (!isSolidWhite && !isSolidBlank) break;
        }

        if ((isSolidWhite || isSolidBlank) && !retriedSeek) {
          retriedSeek = true;
          const secondSeek = Math.min(
            4.0,
            Math.max(0.6, (video.duration || 2) * 0.25),
          );
          try {
            if (seekTimer) clearTimeout(seekTimer);
            seekTimer = setTimeout(() => {
              if (!isDone) capture();
            }, 1000);
            video.currentTime = secondSeek;
            return; // Wait for onseeked to capture real content
          } catch {}
        }
      } catch {}

      isDone = true;
      cleanup();
      resolve({ canvas, width, height, durationMs });
    };

    // Note: Do NOT capture on onloadeddata immediately to avoid capturing uninitialized t=0 blank frame.
    // Wait for seeked to reach seekTime.
    video.onloadedmetadata = () => {
      if (isDone) return;
      const duration = video.duration || 1;
      const seekTime = Math.min(2.0, Math.max(0.1, duration * 0.05));
      video.onseeked = () => capture();
      if (typeof (video as any).requestVideoFrameCallback === "function") {
        (video as any).requestVideoFrameCallback(() => capture());
      }
      seekTimer = setTimeout(() => {
        if (!isDone && video.videoWidth > 0) capture();
      }, 1500);

      try {
        video.currentTime = seekTime;
      } catch {
        if (video.videoWidth > 0) capture();
      }
    };

    video.onerror = () => {
      if (isDone) return;
      isDone = true;
      cleanup();
      if (isMov && effectiveBlob !== blob) {
        // Fallback to original blob for Safari / WebKit native MOV support
        const rawBlob = blob.type
          ? blob
          : new Blob([blob], { type: "video/quicktime" });
        const rawUrl = URL.createObjectURL(rawBlob);
        const fallbackVid = document.createElement("video");
        fallbackVid.preload = "auto";
        fallbackVid.muted = true;
        fallbackVid.playsInline = true;
        fallbackVid.setAttribute("playsinline", "");
        fallbackVid.setAttribute("webkit-playsinline", "");
        fallbackVid.style.position = "fixed";
        fallbackVid.style.top = "-9999px";
        fallbackVid.style.opacity = "0.001";
        fallbackVid.style.pointerEvents = "none";
        document.body.appendChild(fallbackVid);

        const fbTimeout = setTimeout(() => {
          if (fallbackVid.parentNode)
            fallbackVid.parentNode.removeChild(fallbackVid);
          URL.revokeObjectURL(rawUrl);
          reject(new Error("Video metadata decode error (fallback timeout)"));
        }, 4000);

        fallbackVid.onloadeddata = () => {
          clearTimeout(fbTimeout);
          URL.revokeObjectURL(rawUrl);
          const w = fallbackVid.videoWidth || 640;
          const h = fallbackVid.videoHeight || 360;
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.getContext("2d")?.drawImage(fallbackVid, 0, 0, w, h);
          if (fallbackVid.parentNode)
            fallbackVid.parentNode.removeChild(fallbackVid);
          resolve({
            canvas: c,
            width: w,
            height: h,
            durationMs: Math.round((fallbackVid.duration || 0) * 1000),
          });
        };
        fallbackVid.onerror = () => {
          clearTimeout(fbTimeout);
          if (fallbackVid.parentNode)
            fallbackVid.parentNode.removeChild(fallbackVid);
          URL.revokeObjectURL(rawUrl);
          reject(new Error("Video metadata decode error"));
        };
        fallbackVid.src = rawUrl;
      } else {
        reject(new Error("Video metadata decode error"));
      }
    };

    video.src = url;
  });
}

export interface VideoFrameResult {
  width: number;
  height: number;
  durationMs: number;
  thumbnailBytes: Uint8Array;
  thumbHash: string | null;
  isRealFrame: boolean;
}

/**
 * Universal video frame extractor. Works on File, Blob, Uint8Array or ArrayBuffer.
 * Demuxes via MP4Box + hardware WebCodecs first (fastest, HEVC/H.264 support),
 * falling back to HTMLVideoElement with container coercion.
 */
export async function extractVideoFrame(
  input: File | Blob | Uint8Array | ArrayBuffer,
  fileName: string = "video.mp4",
): Promise<VideoFrameResult> {
  let buf: ArrayBuffer | null = null;
  let blob: Blob;

  if (input instanceof ArrayBuffer) {
    buf = input;
    blob = new Blob([buf]);
  } else if (input instanceof Uint8Array) {
    buf = input.buffer.slice(
      input.byteOffset,
      input.byteOffset + input.byteLength,
    ) as ArrayBuffer;
    blob = new Blob([buf]);
  } else {
    blob = input;
    // Avoid reading large videos wholly into memory before falling back to HTMLVideoElement streaming
    if (blob.size <= 64 * 1024 * 1024) {
      buf = await blob.arrayBuffer();
    }
  }

  let canvasResult: {
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    durationMs: number;
  } | null = null;

  // 1. Primary: WebCodecs + MP4Box (hardware accelerated, handles iPhone HEVC and H.264 MOV/MP4)
  if (buf) {
    try {
      canvasResult = await extractFrameWithWebCodecs(buf);
    } catch {
      // Expected fallback path on non-MP4 containers or browsers without WebCodecs
    }
  }

  // 2. Secondary fallback: HTMLVideoElement with container coercion
  if (!canvasResult) {
    try {
      canvasResult = await extractFrameWithHtmlVideo(blob, fileName);
    } catch {
      // Both decoding paths exhausted
    }
  }

  if (canvasResult) {
    try {
      const res = await renderThumbnailCanvas(
        canvasResult.canvas,
        canvasResult.width,
        canvasResult.height,
      );
      return {
        width: canvasResult.width,
        height: canvasResult.height,
        durationMs: canvasResult.durationMs,
        thumbnailBytes: res.thumbnailBytes,
        thumbHash: res.thumbHash,
        isRealFrame: true,
      };
    } catch {
      // Fall through to placeholder
    }
  }

  return {
    width: 640,
    height: 360,
    durationMs: 0,
    thumbnailBytes: generatePlaceholderThumb(fileName, true),
    thumbHash: null,
    isRealFrame: false,
  };
}

/**
 * Multi-chunk video frame extractor for video repair and partial downloads.
 * When iPhone videos are stored across multiple 16MB chunks, the moov atom is in the last chunk.
 * This takes chunk 0 + last chunk and demuxes sample 0 to extract the true video frame.
 */
export async function extractVideoFrameMultiChunk(
  chunk0: Uint8Array | ArrayBuffer,
  lastChunk?: Uint8Array | ArrayBuffer,
  lastChunkOffset?: number,
  fileName: string = "video.mp4",
): Promise<VideoFrameResult> {
  const buf0: ArrayBuffer =
    chunk0 instanceof ArrayBuffer
      ? chunk0
      : (chunk0.buffer.slice(
          chunk0.byteOffset,
          chunk0.byteOffset + chunk0.byteLength,
        ) as ArrayBuffer);

  let bufLast: ArrayBuffer | undefined = undefined;
  if (lastChunk) {
    bufLast =
      lastChunk instanceof ArrayBuffer
        ? lastChunk
        : (lastChunk.buffer.slice(
            lastChunk.byteOffset,
            lastChunk.byteOffset + lastChunk.byteLength,
          ) as ArrayBuffer);
  }

  let canvasResult: {
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
    durationMs: number;
  } | null = null;

  // 1. Primary: WebCodecs + MP4Box with multi-chunk moov support
  try {
    canvasResult = await extractFrameWithWebCodecs(
      buf0,
      bufLast,
      lastChunkOffset,
    );
  } catch {
    // Fallback path
  }

  // 2. Secondary fallback: HTMLVideoElement with chunk0 or combined blob
  if (!canvasResult) {
    const isMov = /\.(mov|qt)$/i.test(fileName);
    const mime = isMov ? "video/quicktime" : "video/mp4";
    try {
      const parts: BlobPart[] = [buf0];
      if (bufLast && bufLast.byteLength > 0) parts.push(bufLast);
      const combinedBlob = new Blob(parts, { type: mime });
      canvasResult = await extractFrameWithHtmlVideo(combinedBlob, fileName);
    } catch {
      // Try chunk 0 alone in case combined non-contiguous chunks corrupted playback
      try {
        const chunk0Blob = new Blob([buf0], { type: mime });
        canvasResult = await extractFrameWithHtmlVideo(chunk0Blob, fileName);
      } catch {
        // Decode exhausted
      }
    }
  }

  if (canvasResult) {
    try {
      const res = await renderThumbnailCanvas(
        canvasResult.canvas,
        canvasResult.width,
        canvasResult.height,
      );
      return {
        width: canvasResult.width,
        height: canvasResult.height,
        durationMs: canvasResult.durationMs,
        thumbnailBytes: res.thumbnailBytes,
        thumbHash: res.thumbHash,
        isRealFrame: true,
      };
    } catch {
      // Fall through to placeholder
    }
  }

  return {
    width: 640,
    height: 360,
    durationMs: 0,
    thumbnailBytes: generatePlaceholderThumb(fileName, true),
    thumbHash: null,
    isRealFrame: false,
  };
}

async function processVideoFrame(file: File): Promise<{
  width: number;
  height: number;
  durationMs: number;
  thumbnailBytes: Uint8Array;
  thumbHash: string | null;
}> {
  const result = await extractVideoFrame(file, file.name);
  if (!result.isRealFrame) {
    throw new Error("Video frame decode unsuccessful");
  }
  return result;
}

export async function generateBrowserVideoPreview(
  file: File,
  srcW: number,
  srcH: number,
  durationMs: number,
): Promise<{
  previewBytes: Uint8Array;
  width: number;
  height: number;
  durationMs: number;
  mime: string;
} | null> {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return null;
  }

  // Target 360p
  let targetW = 640;
  let targetH = 360;
  if (srcW > srcH) {
    targetH = 360;
    targetW = Math.round((srcW * 360) / srcH);
    if (targetW % 2 !== 0) targetW += 1;
  } else {
    targetW = 360;
    targetH = Math.round((srcH * 360) / srcW);
    if (targetH % 2 !== 0) targetH += 1;
  }

  // Pick supported mime type
  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
    ? "video/webm;codecs=vp8"
    : MediaRecorder.isTypeSupported("video/mp4")
      ? "video/mp4"
      : MediaRecorder.isTypeSupported("video/webm")
        ? "video/webm"
        : "";

  if (!mimeType) return null;

  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;

    const timeout = setTimeout(() => {
      cleanup();
      resolve(null);
    }, 10000);

    const cleanup = () => {
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      video.src = "";
    };

    video.onloadedmetadata = () => {
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        cleanup();
        return resolve(null);
      }

      let stream: MediaStream;
      try {
        stream = (canvas as any).captureStream
          ? (canvas as any).captureStream(24)
          : null;
      } catch {
        cleanup();
        return resolve(null);
      }
      if (!stream) {
        cleanup();
        return resolve(null);
      }

      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 600_000,
        });
      } catch {
        cleanup();
        return resolve(null);
      }

      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = async () => {
        cleanup();
        try {
          const blob = new Blob(chunks, { type: mimeType });
          if (blob.size === 0 || blob.size > 20 * 1024 * 1024) {
            return resolve(null);
          }
          const buf = await blob.arrayBuffer();
          resolve({
            previewBytes: new Uint8Array(buf),
            width: targetW,
            height: targetH,
            durationMs: Math.min(durationMs, 5000),
            mime: mimeType.split(";")[0],
          });
        } catch {
          resolve(null);
        }
      };

      const maxRecordMs = Math.min(durationMs || 5000, 5000);
      const startTime = performance.now();

      function draw() {
        if (
          video.paused ||
          video.ended ||
          performance.now() - startTime >= maxRecordMs
        ) {
          if (recorder.state === "recording") {
            recorder.stop();
          }
          return;
        }
        ctx?.drawImage(video, 0, 0, targetW, targetH);
        requestAnimationFrame(draw);
      }

      recorder.start();
      video
        .play()
        .then(() => {
          draw();
        })
        .catch(() => {
          cleanup();
          resolve(null);
        });
    };

    video.onerror = () => {
      cleanup();
      resolve(null);
    };

    video.src = url;
  });
}

async function renderThumbnailCanvas(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  srcW: number,
  srcH: number,
): Promise<{ thumbnailBytes: Uint8Array; thumbHash: string | null }> {
  const maxDim = 320;
  let targetW = srcW || maxDim;
  let targetH = srcH || maxDim;

  if (srcW > srcH) {
    if (srcW > maxDim) {
      targetH = Math.round((srcH * maxDim) / srcW);
      targetW = maxDim;
    }
  } else {
    if (srcH > maxDim) {
      targetW = Math.round((srcW * maxDim) / srcH);
      targetH = maxDim;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");

  ctx.drawImage(source, 0, 0, targetW, targetH);

  let thumbHash: string | null = null;
  try {
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const rawHash = rgbaToThumbHash(targetW, targetH, imgData.data);
    thumbHash = btoa(String.fromCharCode(...rawHash));
  } catch {
    thumbHash = null;
  }

  // Target <= 10 KB average, hard cap 16 KB (16,356 bytes unencrypted to allow 28-byte AES-GCM IV/tag)
  const HARD_CAP_BYTES = 16356;
  const qualitySteps = [0.65, 0.5, 0.35];

  for (const q of qualitySteps) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", q),
    );
    if (blob && blob.size <= HARD_CAP_BYTES) {
      const buf = await blob.arrayBuffer();
      return { thumbnailBytes: new Uint8Array(buf), thumbHash };
    }
  }

  // If still above hard cap, scale canvas down to 240px and 160px
  const dimSteps = [240, 160];
  for (const dim of dimSteps) {
    let w = srcW || dim;
    let h = srcH || dim;
    if (w > h) {
      h = Math.round((h * dim) / w);
      w = dim;
    } else {
      w = Math.round((w * dim) / h);
      h = dim;
    }
    canvas.width = w;
    canvas.height = h;
    const resizeCtx = canvas.getContext("2d");
    if (resizeCtx) {
      resizeCtx.drawImage(source, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.5),
      );
      if (blob && blob.size <= HARD_CAP_BYTES) {
        const buf = await blob.arrayBuffer();
        return { thumbnailBytes: new Uint8Array(buf), thumbHash };
      }
    }
  }

  // Final fallback
  const finalBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.35),
  );
  const buf = finalBlob ? await finalBlob.arrayBuffer() : new ArrayBuffer(0);
  return { thumbnailBytes: new Uint8Array(buf), thumbHash };
}

export function generatePlaceholderThumb(
  fileName: string,
  isVideo = false,
): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 240;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new Uint8Array(0);

  if (isVideo) {
    // Rich indigo-violet gradient for video files rather than solid black box
    const grad = ctx.createLinearGradient(0, 0, 320, 240);
    grad.addColorStop(0, "#1e1b4b");
    grad.addColorStop(1, "#312e81");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 320, 240);

    // Centered translucent circle
    ctx.beginPath();
    ctx.arc(160, 105, 30, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.18)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Centered white play triangle
    ctx.beginPath();
    ctx.moveTo(153, 93);
    ctx.lineTo(173, 105);
    ctx.lineTo(153, 117);
    ctx.closePath();
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    // Clean video badge
    const ext = fileName.split(".").pop()?.toUpperCase() || "VIDEO";
    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.font = "bold 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`VIDEO • ${ext}`, 160, 160);
  } else {
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, 320, 240);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "bold 16px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const ext = fileName.split(".").pop()?.toUpperCase() || "FILE";
    ctx.fillText(ext.substring(0, 6), 160, 120);
  }

  // Return minimal data URL converted to bytes
  const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
