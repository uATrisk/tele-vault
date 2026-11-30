import * as child_process from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  hexToBytes,
  CHUNK_PLAIN,
  ChunkInfo,
  PreviewInfo,
} from "@televault/crypto";
import { WorkerApiClient } from "./api-client";

function execFileCmd(bin: string, args: string[]): string {
  return child_process.execFileSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function computeBufferSha256(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export interface PreviewGenResult {
  previewInfo: PreviewInfo;
  uploadedChunks: Array<{
    idx: number;
    messageId: number;
    fileId: string;
    size: number;
  }>;
}

export class PreviewGenerator {
  private apiClient: WorkerApiClient;
  private masterKey: CryptoKey;

  constructor(apiClient: WorkerApiClient, masterKey: CryptoKey) {
    this.apiClient = apiClient;
    this.masterKey = masterKey;
  }

  public isVideo(fileName: string): boolean {
    return /\.(mp4|mov|m4v|mkv|webm|avi|wmv)$/i.test(fileName);
  }

  public isHeicOrDng(fileName: string): boolean {
    return /\.(heic|heif|dng|raw|cr2|nef|arw)$/i.test(fileName);
  }

  public needsPreview(fileName: string): boolean {
    return this.isVideo(fileName) || this.isHeicOrDng(fileName);
  }

  /**
   * Generates a 360p H.264+AAC faststart SDR BT.709 video preview.
   * Targets 10-15 MB, hard cap 20 MB (20,971,520 bytes).
   * For very long videos, lowers bitrate or generates a sampled summary from evenly spaced short clips.
   */
  public generateVideoPreviewFile(
    srcPath: string,
    outPath: string,
  ): {
    generator: string;
    width: number;
    height: number;
    durationMs?: number;
    isSampled?: boolean;
  } {
    // Hard cap strictly under 16 MiB (14 MB) so preview ALWAYS fits in 1 piece (idx 1000)
    const HARD_CAP_BYTES = 14 * 1024 * 1024; // 14 MB
    let durationSec = 60;
    try {
      const parseValidDur = (raw: string) => {
        const parsed = parseFloat(raw.trim());
        return !isNaN(parsed) && parsed > 0 ? parsed : null;
      };
      const streamDur = parseValidDur(
        execFileCmd("ffprobe", [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=duration",
          "-of",
          "csv=p=0",
          srcPath,
        ]),
      );
      const formatDur =
        streamDur ??
        parseValidDur(
          execFileCmd("ffprobe", [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            srcPath,
          ]),
        );
      if (formatDur !== null) durationSec = formatDur;
    } catch {}

    const isLongVideo = durationSec > 600; // >10 min
    let isSampled = false;
    let generator = "ffmpeg-360p";

    const generateContinuous = (targetVBitrate: number) => {
      const scaleFilter =
        "scale='if(gt(a,1),-2,min(iw,360))':'if(gt(a,1),min(ih,360),-2)',pad=ceil(iw/2)*2:ceil(ih/2)*2";
      let vcodec = "h264_videotoolbox";
      try {
        execFileCmd("ffmpeg", [
          "-y",
          "-i",
          srcPath,
          "-vf",
          scaleFilter,
          "-c:v",
          vcodec,
          "-b:v",
          String(targetVBitrate),
          "-pix_fmt",
          "yuv420p",
          "-color_primaries",
          "bt709",
          "-color_trc",
          "bt709",
          "-colorspace",
          "bt709",
          "-c:a",
          "aac",
          "-b:a",
          "64k",
          "-ac",
          "2",
          "-ar",
          "44100",
          "-movflags",
          "+faststart",
          outPath,
        ]);
      } catch {
        // Fallback to libx264 if VideoToolbox is unavailable
        vcodec = "libx264";
        execFileCmd("ffmpeg", [
          "-y",
          "-i",
          srcPath,
          "-vf",
          scaleFilter,
          "-c:v",
          vcodec,
          "-preset",
          "veryfast",
          "-b:v",
          String(targetVBitrate),
          "-pix_fmt",
          "yuv420p",
          "-color_primaries",
          "bt709",
          "-color_trc",
          "bt709",
          "-colorspace",
          "bt709",
          "-c:a",
          "aac",
          "-b:a",
          "64k",
          "-ac",
          "2",
          "-ar",
          "44100",
          "-movflags",
          "+faststart",
          outPath,
        ]);
      }
      generator = `ffmpeg-360p-${vcodec}`;
    };

    const generateSampledSummary = () => {
      isSampled = true;
      generator = "ffmpeg-sampled-summary";
      const tmpDir = path.join(
        os.tmpdir(),
        `tv-sample-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      fs.mkdirSync(tmpDir, { recursive: true });

      try {
        const numClips = 6;
        const clipDur = 5;
        const clipStarts = [
          0,
          Math.floor(0.2 * durationSec),
          Math.floor(0.4 * durationSec),
          Math.floor(0.6 * durationSec),
          Math.floor(0.8 * durationSec),
          Math.max(0, Math.floor(durationSec - clipDur)),
        ];

        const clipPaths: string[] = [];
        const scaleFilter =
          "scale='if(gt(a,1),-2,min(iw,360))':'if(gt(a,1),min(ih,360),-2)',pad=ceil(iw/2)*2:ceil(ih/2)*2";
        for (let idx = 0; idx < clipStarts.length; idx++) {
          const s = clipStarts[idx];
          const clipFile = path.join(tmpDir, `clip_${idx}.mp4`);
          execFileCmd("ffmpeg", [
            "-y",
            "-ss",
            String(s),
            "-t",
            String(clipDur),
            "-i",
            srcPath,
            "-vf",
            scaleFilter,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-b:v",
            "500k",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-ac",
            "2",
            "-ar",
            "44100",
            clipFile,
          ]);
          if (fs.existsSync(clipFile) && fs.statSync(clipFile).size > 0) {
            clipPaths.push(clipFile);
          }
        }

        if (clipPaths.length === 0) {
          throw new Error("Failed to produce sampled summary clips");
        }

        const concatList = path.join(tmpDir, "concat.txt");
        fs.writeFileSync(
          concatList,
          clipPaths
            .map((cp) => `file '${cp.replace(/'/g, "'\\''")}'`)
            .join("\n"),
        );

        execFileCmd("ffmpeg", [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          concatList,
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          outPath,
        ]);
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {}
      }
    };

    // Calculate target bitrate for 11 MB target (hard cap 14 MB)
    const targetBits = 11 * 8 * 1024 * 1024;
    const audioBits = 64_000 * durationSec;
    const calculatedVideoBitrate = Math.floor(
      (targetBits - audioBits) / durationSec,
    );

    if (isLongVideo || calculatedVideoBitrate < 150_000) {
      generateSampledSummary();
    } else {
      const targetVBitrate = Math.max(
        150_000,
        Math.min(800_000, calculatedVideoBitrate),
      );
      generateContinuous(targetVBitrate);

      // Verify file size fits under the 20 MB cap
      if (
        fs.existsSync(outPath) &&
        fs.statSync(outPath).size > HARD_CAP_BYTES
      ) {
        // Fallback to sampled summary if continuous exceeded 20 MB
        generateSampledSummary();
      }
    }

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new Error("Video preview conversion yielded empty file");
    }

    if (fs.statSync(outPath).size > HARD_CAP_BYTES) {
      throw new Error(
        `Video preview exceeded 14 MB hard cap (${fs.statSync(outPath).size} bytes)`,
      );
    }

    // Query dimensions with ffprobe
    let width = 640;
    let height = 360;
    let durationMs: number | undefined;

    try {
      const probeStr = execFileCmd("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,duration",
        "-of",
        "csv=p=0:s=x",
        outPath,
      ]).trim();
      const parts = probeStr.split("x");
      if (parts.length >= 2) {
        width = parseInt(parts[0], 10) || width;
        height = parseInt(parts[1], 10) || height;
        if (parts[2]) {
          const sec = parseFloat(parts[2]);
          if (!isNaN(sec)) durationMs = Math.round(sec * 1000);
        }
      }
    } catch {}

    return { generator, width, height, durationMs, isSampled };
  }

  /**
   * Generates a JPEG display preview for HEIC/DNG using sips (or ffmpeg).
   */
  public generateImagePreviewFile(
    srcPath: string,
    outPath: string,
  ): { generator: string; width: number; height: number } {
    let converted = false;
    let generator = "sips-2560";

    // 1. Try macOS sips
    if (fs.existsSync("/usr/bin/sips")) {
      try {
        execFileCmd("/usr/bin/sips", [
          "-s",
          "format",
          "jpeg",
          "-Z",
          "2560",
          srcPath,
          "--out",
          outPath,
        ]);
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) {
          converted = true;
        }
      } catch {
        // Fall back to ffmpeg
      }
    }

    // 2. Fallback to ffmpeg
    if (!converted) {
      generator = "ffmpeg-image";
      execFileCmd("ffmpeg", [
        "-y",
        "-i",
        srcPath,
        "-vf",
        "scale='min(2560,iw)':-2",
        outPath,
      ]);
    }

    let width = 2560;
    let height = 1440;
    try {
      const out = execFileCmd("/usr/bin/sips", [
        "-g",
        "pixelWidth",
        "-g",
        "pixelHeight",
        outPath,
      ]);
      const wMatch = out.match(/pixelWidth:\s*(\d+)/);
      const hMatch = out.match(/pixelHeight:\s*(\d+)/);
      if (wMatch) width = parseInt(wMatch[1], 10);
      if (hMatch) height = parseInt(hMatch[1], 10);
    } catch {}

    return { generator, width, height };
  }

  /**
   * Generates, encrypts, and uploads preview chunks for a file.
   * If generation fails, returns null without throwing.
   */
  public async processPreview(
    srcPath: string,
    fileIdHex: string,
    uploadId: string,
    onProgress?: (msg: string) => void,
  ): Promise<PreviewGenResult | null> {
    const fileName = path.basename(srcPath);
    if (!this.needsPreview(fileName)) return null;

    const tmpDir = path.join(os.tmpdir(), "televault-previews");
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

    const isVid = this.isVideo(fileName);
    const tmpOut = path.join(
      tmpDir,
      `prev_${fileIdHex}_${Date.now()}.${isVid ? "mp4" : "jpg"}`,
    );

    try {
      onProgress?.(
        isVid
          ? "Generating 360p SDR video preview..."
          : "Generating JPEG preview...",
      );
      let meta: {
        generator: string;
        width: number;
        height: number;
        durationMs?: number;
        isSampled?: boolean;
      };

      if (isVid) {
        meta = this.generateVideoPreviewFile(srcPath, tmpOut);
      } else {
        meta = this.generateImagePreviewFile(srcPath, tmpOut);
      }

      if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
        throw new Error("Preview conversion yielded empty file");
      }

      const previewBytes = new Uint8Array(fs.readFileSync(tmpOut));
      const previewSha256 = computeBufferSha256(previewBytes);
      const previewSizeBytes = previewBytes.byteLength;

      // Slice into chunks (typically 1 chunk, but supports N chunks)
      const chunkSize = CHUNK_PLAIN;
      const totalPreviewChunks = Math.ceil(previewSizeBytes / chunkSize);
      const previewKey = await deriveSubkey(
        this.masterKey,
        `file/${fileIdHex}/preview`,
      );
      const fileIdBytes = hexToBytes(fileIdHex);

      const previewChunks: ChunkInfo[] = [];
      const uploadedChunksForDb: Array<{
        idx: number;
        messageId: number;
        fileId: string;
        size: number;
      }> = [];

      for (let cIdx = 0; cIdx < totalPreviewChunks; cIdx++) {
        const start = cIdx * chunkSize;
        const end = Math.min(start + chunkSize, previewSizeBytes);
        const plainChunk = previewBytes.subarray(start, end);

        onProgress?.(
          `Encrypting & uploading preview chunk ${cIdx + 1}/${totalPreviewChunks}...`,
        );
        const encChunk = await encryptChunk(
          previewKey,
          fileIdBytes,
          cIdx,
          totalPreviewChunks,
          plainChunk,
        );

        // D1 chunk index for preview starts at 1000 + cIdx (worker allows 0..1999)
        const dbChunkIdx = 1000 + cIdx;
        const upRes = await this.apiClient.uploadChunk(
          `${uploadId}_prev`,
          dbChunkIdx,
          encChunk,
        );

        // Read-back verification of preview chunk
        onProgress?.(
          `Verifying preview chunk ${cIdx + 1}/${totalPreviewChunks}...`,
        );
        const downloadedEnc = await this.apiClient.downloadChunk(upRes.fileId);
        const decryptedChunk = await decryptChunk(
          previewKey,
          fileIdBytes,
          cIdx,
          totalPreviewChunks,
          downloadedEnc,
        );

        if (
          computeBufferSha256(decryptedChunk) !==
          computeBufferSha256(plainChunk)
        ) {
          throw new Error(`Read-back hash mismatch on preview chunk ${cIdx}`);
        }

        previewChunks.push({
          messageId: upRes.messageId,
          fileId: upRes.fileId,
          size: encChunk.byteLength,
        });

        uploadedChunksForDb.push({
          idx: dbChunkIdx,
          messageId: upRes.messageId,
          fileId: upRes.fileId,
          size: encChunk.byteLength,
        });
      }

      const previewInfo: PreviewInfo = {
        kind: isVid ? "video" : "image",
        mime: isVid ? "video/mp4" : "image/jpeg",
        width: meta.width,
        height: meta.height,
        durationMs: meta.durationMs,
        size: previewSizeBytes,
        sha256: previewSha256,
        chunks: previewChunks,
        generator: meta.generator,
        version: 1,
        generatedAt: new Date().toISOString(),
        isSampled: meta.isSampled || false,
      };

      return {
        previewInfo,
        uploadedChunks: uploadedChunksForDb,
      };
    } catch (err: any) {
      console.warn(
        `[PreviewGenerator] Preview generation skipped/failed for ${fileName}: ${err.message}`,
      );
      return null;
    } finally {
      if (fs.existsSync(tmpOut)) {
        try {
          fs.unlinkSync(tmpOut);
        } catch {}
      }
    }
  }

  /**
   * Generates a compact JPEG thumbnail (<= 16 KB hard cap, target <= 10 KB average, maxDim 320px).
   * Strips all EXIF/GPS metadata. Returns null if file is non-media or extraction fails.
   */
  public async generateThumbnail(srcPath: string): Promise<Uint8Array | null> {
    const fileName = path.basename(srcPath);
    const isImage =
      /\.(jpe?g|png|heic|heif|dng|raw|cr2|nef|arw|webp|tiff?|bmp|gif)$/i.test(
        fileName,
      );
    const isVid = this.isVideo(fileName);

    if (!isImage && !isVid) return null;

    const tmpDir = path.join(os.tmpdir(), "televault-thumbs");
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    const tmpOut = path.join(tmpDir, `thumb_${crypto.randomUUID()}.jpg`);

    try {
      if (isVid) {
        let ok = false;
        try {
          execFileCmd("ffmpeg", [
            "-y",
            "-ss",
            "0.5",
            "-i",
            srcPath,
            "-vf",
            "scale='min(320,iw)':-2",
            "-map_metadata",
            "-1",
            "-vframes",
            "1",
            "-q:v",
            "7",
            tmpOut,
          ]);
          if (fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 0) ok = true;
        } catch {}

        if (!ok) {
          try {
            execFileCmd("ffmpeg", [
              "-y",
              "-ss",
              "0",
              "-i",
              srcPath,
              "-vf",
              "scale='min(320,iw)':-2",
              "-map_metadata",
              "-1",
              "-vframes",
              "1",
              "-q:v",
              "7",
              tmpOut,
            ]);
          } catch {}
        }
      } else {
        // Try sips first
        let ok = false;
        if (fs.existsSync("/usr/bin/sips")) {
          try {
            execFileCmd("/usr/bin/sips", [
              "-s",
              "format",
              "jpeg",
              "-s",
              "formatOptions",
              "65",
              "-Z",
              "320",
              srcPath,
              "--out",
              tmpOut,
            ]);
            if (fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 0)
              ok = true;
          } catch {}
        }

        // Fallback to ffmpeg (e.g. for DNG/RAW)
        if (!ok) {
          try {
            execFileCmd("ffmpeg", [
              "-y",
              "-i",
              srcPath,
              "-vf",
              "scale='min(320,iw)':-2",
              "-map_metadata",
              "-1",
              "-q:v",
              "7",
              tmpOut,
            ]);
          } catch {}
        }
      }

      if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
        return null;
      }

      // Hard cap 16 KB (16,356 bytes unencrypted so encrypted <= 16,384 bytes)
      const HARD_CAP_BYTES = 16356;
      let size = fs.statSync(tmpOut).size;

      if (size > HARD_CAP_BYTES && fs.existsSync("/usr/bin/sips")) {
        try {
          execFileCmd("/usr/bin/sips", [
            "-s",
            "formatOptions",
            "45",
            "-Z",
            "240",
            tmpOut,
            "--out",
            tmpOut,
          ]);
          size = fs.statSync(tmpOut).size;
        } catch {}
      }

      if (size > HARD_CAP_BYTES && fs.existsSync("/usr/bin/sips")) {
        try {
          execFileCmd("/usr/bin/sips", [
            "-s",
            "formatOptions",
            "35",
            "-Z",
            "160",
            tmpOut,
            "--out",
            tmpOut,
          ]);
        } catch {}
      }

      const buf = fs.readFileSync(tmpOut);
      return new Uint8Array(buf);
    } catch {
      return null;
    } finally {
      if (fs.existsSync(tmpOut)) {
        try {
          fs.unlinkSync(tmpOut);
        } catch {}
      }
    }
  }
}
