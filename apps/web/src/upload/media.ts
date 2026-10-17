import { rgbaToThumbHash } from "thumbhash";

// Client-side media metadata extraction and thumbnail generation

export interface MediaMeta {
  width: number | null;
  height: number | null;
  durationMs: number | null;
  takenAt: string | null;
  thumbnailBytes: Uint8Array;
  thumbHash?: string | null;
}

/**
 * Extracts metadata and generates a thumbnail (<= 16 KB WebP or JPEG, ~320px long edge)
 * plus a 25-byte ThumbHash blur placeholder stored in the encrypted manifest.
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
    try {
      const videoResult = await processVideoFrame(file);
      width = videoResult.width;
      height = videoResult.height;
      durationMs = videoResult.durationMs;
      thumbnailBytes = videoResult.thumbnailBytes;
      thumbHash = videoResult.thumbHash;
    } catch {
      thumbnailBytes = generatePlaceholderThumb(file.name);
    }
  } else {
    thumbnailBytes = generatePlaceholderThumb(file.name);
  }

  return {
    width,
    height,
    durationMs,
    takenAt,
    thumbnailBytes,
    thumbHash,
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
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;

    video.onloadedmetadata = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      const durationMs = Math.round((video.duration || 0) * 1000);

      video.currentTime = Math.min(0.5, (video.duration || 1) / 2);

      video.onseeked = async () => {
        try {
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
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Video metadata decode error"));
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

function generatePlaceholderThumb(fileName: string): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new Uint8Array(0);

  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, 160, 160);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "bold 14px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const ext = fileName.split(".").pop()?.toUpperCase() || "FILE";
  ctx.fillText(ext.substring(0, 5), 80, 80);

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
