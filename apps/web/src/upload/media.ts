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
export async function processMediaFile(file: File): Promise<MediaMeta> {
  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");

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
    try {
      const videoResult = await processVideoFrame(file);
      width = videoResult.width;
      height = videoResult.height;
      durationMs = videoResult.durationMs;
      thumbnailBytes = videoResult.thumbnailBytes;
      thumbHash = videoResult.thumbHash;

      // Rule 3: Small videos (<= 30 MB) play directly without requiring a preview
      if (file.size <= 30 * 1024 * 1024) {
        previewReason = "Small video (<30 MB): original plays directly";
      } else {
        // Videos > 30 MB: Browser-based real-time re-encoding is slow and blocks tabs;
        // Previews are generated via the Mac CLI (npm run previews) with fast hardware acceleration.
        previewReason = "Preview generated on Mac CLI (npm run previews) · Web uploads store full original";
      }
    } catch (err: any) {
      // Decode failed (e.g. HEVC/HDR or unplayable container)
      isDecodable = false;
      thumbnailBytes = generatePlaceholderThumb(file.name, true);
      previewReason = `Preview not available for this format (${err?.message || "unsupported codec"})`;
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

function processVideoFrame(file: File): Promise<{
  width: number;
  height: number;
  durationMs: number;
  thumbnailBytes: Uint8Array;
  thumbHash: string | null;
}> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.muted = true;
    video.playsInline = true;

    // Timeout safety: if video metadata never loads within 8s, reject and use placeholder
    const timeout = setTimeout(() => {
      URL.revokeObjectURL(url);
      reject(new Error("Video frame processing timeout"));
    }, 8000);

    video.onloadedmetadata = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const durationMs = Math.round((video.duration || 0) * 1000);

      // Seek to ~10% of duration (max 3s, min 0.1s) instead of 0.5s to bypass black intro frames
      const seekTime = Math.min(3.0, Math.max(0.1, (video.duration || 1) * 0.1));

      const captureFrame = async () => {
        try {
          clearTimeout(timeout);
          const res = await renderThumbnailCanvas(video, width, height);
          URL.revokeObjectURL(url);
          resolve({
            width,
            height,
            durationMs,
            thumbnailBytes: res.thumbnailBytes,
            thumbHash: res.thumbHash,
          });
        } catch (err) {
          clearTimeout(timeout);
          URL.revokeObjectURL(url);
          reject(err);
        }
      };

      const hasRvfc = typeof (video as any).requestVideoFrameCallback === "function";
      if (hasRvfc) {
        // Chromium / modern WebKit: ensure decoded video frame is rendered before canvas capture
        (video as any).requestVideoFrameCallback(() => {
          captureFrame();
        });
        video.currentTime = seekTime;
      } else {
        video.onseeked = () => {
          captureFrame();
        };
        video.currentTime = seekTime;
      }
    };

    video.onerror = () => {
      clearTimeout(timeout);
      URL.revokeObjectURL(url);
      reject(new Error("Video metadata decode error"));
    };

    video.src = url;
  });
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
        stream = (canvas as any).captureStream ? (canvas as any).captureStream(24) : null;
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
        if (video.paused || video.ended || performance.now() - startTime >= maxRecordMs) {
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
  source: HTMLImageElement | HTMLVideoElement,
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

function generatePlaceholderThumb(fileName: string, isVideo = false): Uint8Array {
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
