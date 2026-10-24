// WebCodecs-based fast client-side MP4 preview generator
// Decodes and encodes H.264/AVC (and HEVC where supported) to 360p SDR MP4 in seconds (30x+ faster than real-time)
// Runs in-memory with strict 14 MB hard cap (<16 MiB single chunk at idx 1000).

import { sha256Sync } from "@televault/crypto";
import * as Mp4Muxer from "mp4-muxer";

export interface WebCodecsSupport {
  supported: boolean;
  h264: boolean;
  hevc: boolean;
  reason?: string;
}

export interface PreviewResult {
  blob: Blob;
  width: number;
  height: number;
  durationMs: number;
  isSampled: boolean;
  sha256: string;
  size: number;
}

/**
 * Checks if the browser supports hardware/fast WebCodecs decoding and encoding.
 */
export async function checkWebCodecsSupport(): Promise<WebCodecsSupport> {
  if (typeof window === "undefined" || !window.isSecureContext) {
    return { supported: false, h264: false, hevc: false, reason: "Insecure context (requires HTTPS or localhost)" };
  }

  if (typeof VideoDecoder === "undefined" || typeof VideoEncoder === "undefined") {
    return { supported: false, h264: false, hevc: false, reason: "WebCodecs API not available in this browser" };
  }

  let h264 = false;
  let hevc = false;

  try {
    const decH264 = await VideoDecoder.isConfigSupported({ codec: "avc1.4d001f" });
    const encH264 = await VideoEncoder.isConfigSupported({
      codec: "avc1.4d001f",
      width: 640,
      height: 360,
      bitrate: 600_000,
    });
    h264 = Boolean(decH264.supported && encH264.supported);
  } catch {
    h264 = false;
  }

  try {
    const decHevc = await VideoDecoder.isConfigSupported({ codec: "hvc1.1.6.L93.B0" });
    const encHevc = await VideoEncoder.isConfigSupported({
      codec: "hvc1.1.6.L93.B0",
      width: 640,
      height: 360,
      bitrate: 600_000,
    });
    hevc = Boolean(decHevc.supported && encHevc.supported);
  } catch {
    hevc = false;
  }

  return {
    supported: h264 || hevc,
    h264,
    hevc,
    reason: h264 ? undefined : "H.264 WebCodecs codec not supported",
  };
}

/**
 * Generates a 360p MP4 preview strictly under 14 MB.
 * For videos > 10 min (600s), generates a 12-clip x 5s (=60s) sampled summary.
 */
export async function generateWebCodecsPreview(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
): Promise<PreviewResult> {
  const support = await checkWebCodecsSupport();
  if (!support.supported) {
    throw new Error(support.reason || "WebCodecs not supported in this browser");
  }

  const isHevcFile = /\.(mov|hevc)$/i.test(fileName) || fileName.toLowerCase().includes("hevc");
  if (isHevcFile && !support.hevc) {
    throw new Error(
      "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
    );
  }

  onProgress?.("Reading video container...", 5);
  const buf = input instanceof ArrayBuffer ? input : await input.arrayBuffer();

  // Lazy load mp4box to keep chunking optimal
  const MP4BoxModule = await import("mp4box");
  const MP4Box = (MP4BoxModule as any).default || MP4BoxModule;

  onProgress?.("Demuxing tracks...", 15);
  const mp4boxfile = MP4Box.createFile();
  let videoTrack: any = null;
  let description: Uint8Array | null = null;
  const allSamples: any[] = [];

  await new Promise<void>((resolve, reject) => {
    mp4boxfile.onError = (e: any) => reject(new Error("MP4 demux error: " + (e?.message || e)));
    mp4boxfile.onReady = (info: any) => {
      if (!info.videoTracks || info.videoTracks.length === 0) {
        return reject(new Error("No video tracks found in container"));
      }
      videoTrack = info.videoTracks[0];
      mp4boxfile.setExtractionOptions(videoTrack.id, null, { nbSamples: 100000 });
      mp4boxfile.start();
    };
    mp4boxfile.onSamples = (_id: any, _user: any, samples: any[]) => {
      for (const s of samples) allSamples.push(s);
    };

    const fileBuffer = buf.slice(0) as any;
    fileBuffer.fileStart = 0;
    mp4boxfile.appendBuffer(fileBuffer);
    mp4boxfile.flush();
    resolve();
  });

  if (!videoTrack) {
    throw new Error("Failed to extract video track");
  }

  const isHevcTrack =
    Boolean(
      videoTrack.codec?.startsWith("hvc1") ||
        videoTrack.codec?.startsWith("hev1"),
    ) || isHevcFile;
  if (isHevcTrack && !support.hevc) {
    throw new Error(
      "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
    );
  }

  // Extract avcC / hvcC configuration
  const trak = mp4boxfile.getTrackById(videoTrack.id);
  if (trak?.mdia?.minf?.stbl?.stsd?.entries) {
    for (const entry of trak.mdia.minf.stbl.stsd.entries) {
      if (entry.avcC) {
        const stream = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
        entry.avcC.write(stream);
        description = new Uint8Array(stream.buffer.slice(8));
        break;
      } else if (entry.hvcC) {
        const stream = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
        entry.hvcC.write(stream);
        description = new Uint8Array(stream.buffer.slice(8));
        break;
      }
    }
  }

  const origDurationSec = (videoTrack.movie_duration || videoTrack.duration) / (videoTrack.movie_timescale || videoTrack.timescale || 1);
  const isLong = origDurationSec > 600; // >10 min
  const isSampled = isLong;

  let samplesToProcess: any[] = [];
  let targetBitrate = 650_000; // 650 kbps
  let previewDurationMs = Math.round(origDurationSec * 1000);

  if (isSampled) {
    // 12 evenly-spaced 5-second clips
    const NUM_CLIPS = 12;
    const CLIP_SEC = 5;
    const step = Math.max(0, (origDurationSec - CLIP_SEC) / NUM_CLIPS);
    const clipStarts: number[] = [];
    for (let c = 0; c < NUM_CLIPS; c++) {
      clipStarts.push(c * step);
    }
    for (const sample of allSamples) {
      const timeSec = sample.dts / sample.timescale;
      if (clipStarts.some((start) => timeSec >= start && timeSec <= start + CLIP_SEC)) {
        samplesToProcess.push(sample);
      }
    }
    previewDurationMs = NUM_CLIPS * CLIP_SEC * 1000;
  } else {
    samplesToProcess = allSamples;
    // Adapt bitrate if video is somewhat long (3-10 min) to strictly stay under 14 MB
    if (origDurationSec > 180) {
      targetBitrate = Math.min(650_000, Math.floor((11 * 1024 * 1024 * 8) / origDurationSec));
    }
  }

  if (samplesToProcess.length === 0) {
    throw new Error("No video samples available for preview");
  }

  onProgress?.("Transcoding to 360p preview...", 25);

  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: {
      codec: "avc",
      width: 640,
      height: 360,
    },
    fastStart: "in-memory",
  });

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, meta);
    },
    error: (e) => console.error("WebCodecs VideoEncoder error:", e),
  });

  encoder.configure({
    codec: "avc1.4d001f",
    width: 640,
    height: 360,
    bitrate: targetBitrate,
    framerate: 30,
  });

  let decodedFrames = 0;
  let presentationTimestamp = 0;
  const frameIntervalUs = 33333; // ~30fps

  const decoder = new VideoDecoder({
    output: (frame) => {
      decodedFrames++;
      const currentTs = isSampled ? presentationTimestamp : frame.timestamp;
      const resized = new VideoFrame(frame, {
        displayWidth: 640,
        displayHeight: 360,
        timestamp: currentTs,
      });
      frame.close();

      if (isSampled) {
        presentationTimestamp += frameIntervalUs;
      }

      const keyFrame = decodedFrames % 30 === 1;
      encoder.encode(resized, { keyFrame });
      resized.close();

      if (decodedFrames % 60 === 0) {
        const pct = Math.min(95, 25 + Math.round((decodedFrames / samplesToProcess.length) * 70));
        onProgress?.(`Encoding 360p (${decodedFrames}/${samplesToProcess.length} frames)...`, pct);
      }
    },
    error: (e) => {
      console.error("WebCodecs VideoDecoder error:", e);
    },
  });

  // Verify decoder config support
  const codecString = videoTrack.codec || "avc1.4d001f";
  const decoderConfig: VideoDecoderConfig = {
    codec: codecString,
    codedWidth: videoTrack.video.width,
    codedHeight: videoTrack.video.height,
  };
  if (description) {
    decoderConfig.description = description;
  }

  try {
    decoder.configure(decoderConfig);
  } catch (decErr: any) {
    if (
      codecString.startsWith("hvc") ||
      codecString.startsWith("hev") ||
      isHevcFile
    ) {
      throw new Error(
        "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
      );
    }
    throw decErr;
  }

  for (const sample of samplesToProcess) {
    const type = sample.is_sync ? "key" : "delta";
    decoder.decode(
      new EncodedVideoChunk({
        type,
        timestamp: (sample.dts * 1_000_000) / sample.timescale,
        duration: (sample.duration * 1_000_000) / sample.timescale,
        data: sample.data,
      }),
    );
  }

  await decoder.flush();
  decoder.close();
  await encoder.flush();
  encoder.close();
  muxer.finalize();

  const previewBytes = new Uint8Array(muxer.target.buffer);
  const HARD_CAP_BYTES = 14 * 1024 * 1024; // 14 MB

  if (previewBytes.byteLength > HARD_CAP_BYTES) {
    throw new Error(`Preview generated exceeded 14 MB hard cap: ${(previewBytes.byteLength / 1024 / 1024).toFixed(2)} MB`);
  }

  const sha256 = sha256Sync(previewBytes);
  const blob = new Blob([previewBytes], { type: "video/mp4" });
  onProgress?.("Preview ready", 100);

  return {
    blob,
    width: 640,
    height: 360,
    durationMs: previewDurationMs,
    isSampled,
    sha256,
    size: previewBytes.byteLength,
  };
}
