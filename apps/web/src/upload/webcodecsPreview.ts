// WebCodecs-based fast client-side MP4 preview generator
// Decodes and encodes H.264/AVC (and HEVC where supported) to 360p SDR MP4 in seconds (30x+ faster than real-time)
// Runs in-memory with strict 14 MB hard cap (<16 MiB single chunk at idx 1000).
// Includes HTMLVideoElement + Canvas fallback for non-standard MP4/H.264 streams.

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
  mime?: string;
  width: number;
  height: number;
  durationMs: number;
  isSampled: boolean;
  generator?: string;
  sha256: string;
  size: number;
}

/**
 * Checks if the browser supports hardware/fast WebCodecs decoding and encoding.
 */
export async function checkWebCodecsSupport(): Promise<WebCodecsSupport> {
  if (typeof window === "undefined" || !window.isSecureContext) {
    return {
      supported: false,
      h264: false,
      hevc: false,
      reason: "Insecure context (requires HTTPS or localhost)",
    };
  }

  if (
    typeof VideoDecoder === "undefined" ||
    typeof VideoEncoder === "undefined"
  ) {
    return {
      supported: false,
      h264: false,
      hevc: false,
      reason: "WebCodecs API not available in this browser",
    };
  }

  let h264 = false;
  let hevc = false;

  try {
    const decH264 = await VideoDecoder.isConfigSupported({
      codec: "avc1.4d001f",
    });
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
    const decHevc = await VideoDecoder.isConfigSupported({
      codec: "hvc1.1.6.L93.B0",
    });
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
 * Generates a 360p MP4 preview strictly under 14 MB using hardware WebCodecs.
 * For videos > 10 min (600s), generates a 12-clip x 5s (=60s) sampled summary
 * strictly aligned to keyframes (is_sync) to prevent decoder failure on delta frames.
 */
export async function generateWebCodecsPreview(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
): Promise<PreviewResult> {
  const support = await checkWebCodecsSupport();
  if (!support.supported) {
    throw new Error(
      support.reason || "WebCodecs not supported in this browser",
    );
  }

  const isHevcFile =
    /\.(mov|hevc)$/i.test(fileName) || fileName.toLowerCase().includes("hevc");
  if (isHevcFile && !support.hevc) {
    throw new Error(
      "Preview not possible in this browser (HEVC). Open TeleVault in Safari to make it.",
    );
  }

  onStep?.("file_read");
  onProgress?.("Reading video container...", 5);
  const buf = input instanceof ArrayBuffer ? input : await input.arrayBuffer();

  // Lazy load mp4box to keep chunking optimal
  const MP4BoxModule = await import("mp4box");
  const MP4Box = (MP4BoxModule as any).default || MP4BoxModule;

  onStep?.("demux");
  onProgress?.("Demuxing tracks...", 15);
  const mp4boxfile = MP4Box.createFile();
  let videoTrack: any = null;
  let description: Uint8Array | null = null;
  const allSamples: any[] = [];

  await new Promise<void>((resolve, reject) => {
    mp4boxfile.onError = (e: any) =>
      reject(new Error("MP4 demux error: " + (e?.message || e)));
    mp4boxfile.onReady = (info: any) => {
      if (!info.videoTracks || info.videoTracks.length === 0) {
        return reject(new Error("No video tracks found in container"));
      }
      videoTrack = info.videoTracks[0];
      mp4boxfile.setExtractionOptions(videoTrack.id, null, {
        nbSamples: 100000,
      });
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

  const origDurationSec =
    (videoTrack.movie_duration || videoTrack.duration) /
    (videoTrack.movie_timescale || videoTrack.timescale || 1);
  const isLong = origDurationSec > 600; // >10 min
  const isSampled = isLong;

  let samplesToProcess: any[] = [];
  let targetBitrate = 650_000; // 650 kbps
  let previewDurationMs = Math.round(origDurationSec * 1000);

  if (isSampled) {
    // 12 evenly-spaced 5-second clips, each strictly starting at an is_sync keyframe
    const NUM_CLIPS = 12;
    const CLIP_SEC = 5;
    const step = Math.max(0, (origDurationSec - CLIP_SEC) / NUM_CLIPS);
    const syncSamples = allSamples.filter((s) => s.is_sync);

    const chosenSampleIndices = new Set<number>();

    for (let c = 0; c < NUM_CLIPS; c++) {
      const targetTimeSec = c * step;
      let bestSync = syncSamples[0] || allSamples[0];
      let bestDiff = Math.abs(
        bestSync.dts / bestSync.timescale - targetTimeSec,
      );
      for (const sync of syncSamples) {
        const diff = Math.abs(sync.dts / sync.timescale - targetTimeSec);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestSync = sync;
        }
      }

      const syncIdx = allSamples.indexOf(bestSync);
      const syncTimeSec = bestSync.dts / bestSync.timescale;
      for (let i = syncIdx; i < allSamples.length; i++) {
        const sample = allSamples[i];
        const sampleTimeSec = sample.dts / sample.timescale;
        if (sampleTimeSec - syncTimeSec > CLIP_SEC) {
          break;
        }
        chosenSampleIndices.add(i);
      }
    }

    const sortedIndices = Array.from(chosenSampleIndices).sort((a, b) => a - b);
    samplesToProcess = sortedIndices.map((i) => allSamples[i]);
    previewDurationMs = NUM_CLIPS * CLIP_SEC * 1000;
  } else {
    samplesToProcess = allSamples;
    // Adapt bitrate if video is somewhat long (3-10 min) to strictly stay under 14 MB
    if (origDurationSec > 180) {
      targetBitrate = Math.min(
        650_000,
        Math.floor((11 * 1024 * 1024 * 8) / origDurationSec),
      );
    }
  }

  if (samplesToProcess.length === 0) {
    throw new Error("No video samples available for preview");
  }

  onProgress?.("Transcoding to 360p preview...", 25);

  // Compute aspect-preserving even dimensions within 640x360 bounding box
  const srcW = videoTrack.video?.width || 640;
  const srcH = videoTrack.video?.height || 360;
  const fitScale = Math.min(640 / Math.max(1, srcW), 360 / Math.max(1, srcH), 1);
  const toEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const targetW = toEven(srcW * fitScale) || 640;
  const targetH = toEven(srcH * fitScale) || 360;

  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: {
      codec: "avc",
      width: targetW,
      height: targetH,
    },
    fastStart: "in-memory",
  });

  let decoder: VideoDecoder | null = null;
  let encoder: VideoEncoder | null = null;
  let encoderError: any = null;
  let lastDecoderError: any = null;
  let onDecodeErrorWaiter: (() => void) | null = null;

  try {
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        muxer.addVideoChunk(chunk, meta);
      },
      error: (e) => {
        encoderError = e;
        console.error("WebCodecs VideoEncoder error:", e);
      },
    });

    encoder.configure({
      codec: "avc1.4d001f",
      width: targetW,
      height: targetH,
      bitrate: targetBitrate,
      framerate: 30,
    });

    let decodedFrames = 0;
    let presentationTimestamp = 0;
    const frameIntervalUs = 33333; // ~30fps

    decoder = new VideoDecoder({
      output: (frame) => {
        decodedFrames++;
        try {
          const currentTs = isSampled ? presentationTimestamp : frame.timestamp;
          const resized = new VideoFrame(frame, {
            displayWidth: targetW,
            displayHeight: targetH,
            timestamp: currentTs,
          });
          if (isSampled) {
            presentationTimestamp += frameIntervalUs;
          }
          const keyFrame = decodedFrames % 30 === 1;
          try {
            encoder!.encode(resized, { keyFrame });
          } finally {
            resized.close();
          }
        } finally {
          frame.close();
        }

        if (decodedFrames % 60 === 0) {
          const pct = Math.min(
            95,
            25 + Math.round((decodedFrames / samplesToProcess.length) * 70),
          );
          onProgress?.(
            `Encoding 360p (${decodedFrames}/${samplesToProcess.length} frames)...`,
            pct,
          );
        }
      },
      error: (e) => {
        lastDecoderError = e;
        onDecodeErrorWaiter?.();
        console.error("WebCodecs VideoDecoder error:", e);
      },
    });

    // Verify decoder config support
    const codecString = videoTrack.codec || "avc1.4d001f";
    onStep?.(`decoder_configure (${codecString})`);
    const decoderConfig: VideoDecoderConfig = {
      codec: codecString,
      codedWidth: srcW,
      codedHeight: srcH,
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

    onStep?.("decode");
    for (let sIdx = 0; sIdx < samplesToProcess.length; sIdx++) {
      if (decoder.decodeQueueSize > 8) {
        await new Promise<void>((r) => {
          const t = setTimeout(() => {
            if (decoder) decoder.ondequeue = null;
            onDecodeErrorWaiter = null;
            r();
          }, 2000);
          const done = () => {
            clearTimeout(t);
            if (decoder) decoder.ondequeue = null;
            onDecodeErrorWaiter = null;
            r();
          };
          onDecodeErrorWaiter = done;
          decoder!.ondequeue = done;
        });
      }
      if (lastDecoderError) {
        throw new Error(
          `Decoder failure at sample ${sIdx}: ${lastDecoderError?.message || lastDecoderError}`,
        );
      }
      if (encoderError) {
        throw new Error(
          `Encoder failure at sample ${sIdx}: ${encoderError?.message || encoderError}`,
        );
      }
      const sample = samplesToProcess[sIdx];
      const type = sample.is_sync ? "key" : "delta";
      decoder.decode(
        new EncodedVideoChunk({
          type,
          timestamp: (sample.dts * 1_000_000) / sample.timescale,
          duration: (sample.duration * 1_000_000) / sample.timescale,
          data: sample.data,
        }),
      );
      if (lastDecoderError) {
        throw new Error(
          `Decoder failure at sample ${sIdx}: ${lastDecoderError?.message || lastDecoderError}`,
        );
      }
    }

    onStep?.("encode");
    await Promise.race([
      decoder.flush(),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error("VideoDecoder flush timed out")), 4000),
      ),
    ]);
    if (lastDecoderError) {
      throw new Error(
        `Decoder flush error: ${lastDecoderError?.message || lastDecoderError}`,
      );
    }
    await Promise.race([
      encoder.flush(),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error("VideoEncoder flush timed out")), 4000),
      ),
    ]);
    if (encoderError) {
      throw new Error(
        `Encoder flush error: ${encoderError?.message || encoderError}`,
      );
    }
    onStep?.("mux");
    muxer.finalize();
  } finally {
    try {
      if (decoder && decoder.state !== "closed") decoder.close();
    } catch {}
    try {
      if (encoder && encoder.state !== "closed") encoder.close();
    } catch {}
  }

  const previewBytes = new Uint8Array(muxer.target.buffer);
  const HARD_CAP_BYTES = 14 * 1024 * 1024; // 14 MB

  if (previewBytes.byteLength > HARD_CAP_BYTES) {
    throw new Error(
      `Preview generated exceeded 14 MB hard cap: ${(previewBytes.byteLength / 1024 / 1024).toFixed(2)} MB`,
    );
  }

  const sha256 = sha256Sync(previewBytes);
  const blob = new Blob([previewBytes], { type: "video/mp4" });
  onProgress?.("Preview ready", 100);

  return {
    blob,
    mime: "video/mp4",
    width: targetW,
    height: targetH,
    durationMs: previewDurationMs,
    isSampled,
    generator: "webcodecs-360p",
    sha256,
    size: previewBytes.byteLength,
  };
}

/**
 * Fallback preview generator using HTMLVideoElement and Canvas.
 * Seeks to 12 evenly-spaced points across the video, draws them to canvas,
 * and encodes an in-memory silent preview MP4.
 */
export async function generateCanvasFallbackPreview(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
): Promise<PreviewResult> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error(
      "HTMLVideoElement fallback requires a browser window environment",
    );
  }

  if ((window as any).__forceBothPreviewFailures === true) {
    onStep?.("canvas_fallback_load");
    throw new Error(
      "Decoder failure: Injected decoder error on both WebCodecs and fallback",
    );
  }

  onStep?.("canvas_fallback_load");

  const ext = (fileName || "").split(".").pop()?.toLowerCase();
  let properMime = "video/mp4";
  if (ext === "webm") properMime = "video/webm";
  else if (ext === "mov") properMime = "video/quicktime";
  else if (ext === "mkv") properMime = "video/x-matroska";

  let blob: Blob;
  if (input instanceof Blob) {
    if (!input.type || input.type === "application/octet-stream") {
      blob = new Blob([input], { type: properMime });
    } else {
      blob = input;
    }
  } else {
    blob = new Blob([input], { type: properMime });
  }

  const objectUrl = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.style.position = "fixed";
  video.style.bottom = "0px";
  video.style.right = "0px";
  video.style.width = "320px";
  video.style.height = "180px";
  video.style.zIndex = "-99999";
  video.style.opacity = "0.01";
  video.style.pointerEvents = "none";
  if (typeof document !== "undefined" && document.body) {
    document.body.appendChild(video);
  }
  video.src = objectUrl;

  let encoder: any = null;
  try {
    onProgress?.("Loading video in fallback player...", 10);
    await new Promise<void>((resolve, reject) => {
      let resolved = false;
      const onLoaded = () => {
        if (resolved) return;
        resolved = true;
        try {
          video.pause();
        } catch {}
        cleanup();
        resolve();
      };
      const onError = () => {
        if (resolved) return;
        resolved = true;
        cleanup();
        const errDetails = video.error
          ? `code ${video.error.code}: ${video.error.message}`
          : "unknown error";
        reject(new Error(`HTMLVideoElement decode error: ${errDetails}`));
      };
      const timeout = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        cleanup();
        reject(new Error("Timeout loading video in fallback player"));
      }, 30000);
      function cleanup() {
        clearTimeout(timeout);
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("loadeddata", onLoaded);
        video.removeEventListener("canplay", onLoaded);
        video.removeEventListener("error", onError);
      }
      video.addEventListener("loadedmetadata", onLoaded);
      video.addEventListener("loadeddata", onLoaded);
      video.addEventListener("canplay", onLoaded);
      video.addEventListener("error", onError);
      if (video.readyState >= 1) {
        onLoaded();
      } else {
        video.load();
        video.play().catch(() => {});
      }
    });

    const durationSec =
      video.duration && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 300;

    // Preview Duration Policy:
    // 1. Proportional: ~15-20% compressed summary (durationSec / 6).
    //    E.g. 14 mins (840s) -> ~140s (2 min 20 sec) preview.
    // 2. Minimum duration: At least 60 seconds (1 full minute) for videos >= 60s.
    //    For short videos (< 60s), match original duration (min 10s).
    // 3. Upper ceiling: Max 180s (3 full minutes) so preview stays fast and lightweight (< 3.5 MB).
    let targetDurationSec: number;
    if (durationSec >= 60) {
      targetDurationSec = Math.max(60, Math.round(durationSec / 6));
    } else {
      targetDurationSec = Math.max(10, Math.round(durationSec));
    }
    targetDurationSec = Math.min(180, targetDurationSec);

    // Number of scene sample points across the video:
    // - 20 scenes for 60s preview (~3.0s per scene)
    // - Up to 35 scenes for longer previews (e.g. 140s for 14 min -> 35 scenes @ 4.0s each)
    const NUM_POINTS =
      targetDurationSec <= 60
        ? 20
        : Math.min(35, Math.max(20, Math.round(targetDurationSec / 4)));

    const FPS = 10;
    const FRAMES_PER_SHOT = Math.max(
      8,
      Math.round((targetDurationSec * FPS) / NUM_POINTS),
    );
    const totalPreviewDurationMs = Math.round(
      (NUM_POINTS * FRAMES_PER_SHOT * 1000) / FPS,
    );

    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 144;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Could not acquire 2D canvas context");

    const runMediaRecorder = async (): Promise<PreviewResult> => {
      onProgress?.("Encoding 144p preview stream...", 40);
      const mimeType =
        typeof MediaRecorder !== "undefined" &&
        MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
          ? "video/webm;codecs=vp8"
          : typeof MediaRecorder !== "undefined" &&
              MediaRecorder.isTypeSupported("video/mp4")
            ? "video/mp4"
            : "video/webm";
      const stream = (canvas as any).captureStream
        ? (canvas as any).captureStream(10)
        : null;
      if (!stream) {
        throw new Error(
          "Canvas captureStream is not supported in this browser",
        );
      }

      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 150_000,
      });
      const recordedChunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };
      recorder.start();

      for (let p = 0; p < NUM_POINTS; p++) {
        const seekTime = Math.min(
          Math.max(0.1, durationSec - 0.5),
          Math.max(0.1, (p / NUM_POINTS) * durationSec),
        );
        if ((video as any).fastSeek) {
          try {
            (video as any).fastSeek(seekTime);
          } catch {
            video.currentTime = seekTime;
          }
        } else {
          video.currentTime = seekTime;
        }
        await new Promise<void>((resolve) => {
          let done = false;
          const onSeeked = () => {
            if (!done) {
              done = true;
              cleanup();
              resolve();
            }
          };
          const timer = setTimeout(() => {
            if (!done) {
              done = true;
              cleanup();
              resolve();
            }
          }, 200);
          function cleanup() {
            clearTimeout(timer);
            video.removeEventListener("seeked", onSeeked);
          }
          video.addEventListener("seeked", onSeeked);
        });

        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, 256, 144);
        const vWidth = video.videoWidth || 256;
        const vHeight = video.videoHeight || 144;
        const scale = Math.min(256 / vWidth, 144 / vHeight);
        const destW = Math.round(vWidth * scale);
        const destH = Math.round(vHeight * scale);
        ctx.drawImage(
          video,
          Math.round((256 - destW) / 2),
          Math.round((144 - destH) / 2),
          destW,
          destH,
        );
        await new Promise((r) => setTimeout(r, 60));
        const pct = Math.round(40 + ((p + 1) / NUM_POINTS) * 55);
        onProgress?.(
          `Generating 144p preview (${p + 1}/${NUM_POINTS})...`,
          pct,
        );
      }

      recorder.stop();
      await new Promise<void>((resolve) => {
        recorder.onstop = () => resolve();
      });

      const resBlob = new Blob(recordedChunks, { type: mimeType });
      const resBuf = new Uint8Array(await resBlob.arrayBuffer());
      onProgress?.("144p Preview ready", 100);
      return {
        blob: resBlob,
        mime: mimeType,
        width: 256,
        height: 144,
        durationMs: totalPreviewDurationMs,
        isSampled: true,
        generator: "mediarecorder-144p",
        sha256: sha256Sync(resBuf),
        size: resBuf.byteLength,
      };
    };

    const runWebCodecs = async (): Promise<PreviewResult> => {
      const muxer = new Mp4Muxer.Muxer({
        target: new Mp4Muxer.ArrayBufferTarget(),
        video: {
          codec: "avc",
          width: 256,
          height: 144,
        },
        fastStart: "in-memory",
      });

      let chunksReceived = 0;
      let encoderError: any = null;
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          try {
            chunksReceived++;
            muxer.addVideoChunk(chunk, meta);
          } catch (e) {
            console.error("Muxer addVideoChunk error:", e);
          }
        },
        error: (e) => {
          encoderError = e;
          console.error("Fallback VideoEncoder error:", e);
        },
      });

      // Use Constrained Baseline with realtime mode to disable B-frames and output chunks immediately
      encoder.configure({
        codec: "avc1.42e01e",
        width: 256,
        height: 144,
        bitrate: 150_000,
        framerate: FPS,
        latencyMode: "realtime",
      });

      let presentationTsUs = 0;
      const frameIntervalUs = Math.round(1_000_000 / FPS);

      for (let p = 0; p < NUM_POINTS; p++) {
        if (encoderError)
          throw new Error(
            `VideoEncoder failed: ${encoderError?.message || encoderError}`,
          );
        const seekTime = Math.min(
          Math.max(0.1, durationSec - 0.5),
          Math.max(0.1, (p / NUM_POINTS) * durationSec),
        );

        if ((video as any).fastSeek) {
          try {
            (video as any).fastSeek(seekTime);
          } catch {
            video.currentTime = seekTime;
          }
        } else {
          video.currentTime = seekTime;
        }
        await new Promise<void>((resolve) => {
          let done = false;
          const onSeeked = () => {
            if (!done) {
              done = true;
              cleanup();
              resolve();
            }
          };
          const timer = setTimeout(() => {
            if (!done) {
              done = true;
              cleanup();
              resolve();
            }
          }, 200);
          function cleanup() {
            clearTimeout(timer);
            video.removeEventListener("seeked", onSeeked);
          }
          video.addEventListener("seeked", onSeeked);
        });

        // Draw letterboxed / scaled to 256x144
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, 256, 144);
        const vWidth = video.videoWidth || 256;
        const vHeight = video.videoHeight || 144;
        const scale = Math.min(256 / vWidth, 144 / vHeight);
        const destW = Math.round(vWidth * scale);
        const destH = Math.round(vHeight * scale);
        const destX = Math.round((256 - destW) / 2);
        const destY = Math.round((144 - destH) / 2);

        ctx.drawImage(video, destX, destY, destW, destH);

        for (let f = 0; f < FRAMES_PER_SHOT; f++) {
          if (encoder.encodeQueueSize > 4) {
            await Promise.race([
              new Promise<void>((r) => {
                if (!encoder) return r();
                encoder.ondequeue = () => {
                  if (encoder) encoder.ondequeue = null;
                  r();
                };
              }),
              new Promise<void>((r) => setTimeout(r, 40)),
            ]);
          }
          const frame = new VideoFrame(canvas, {
            timestamp: presentationTsUs,
            duration: frameIntervalUs,
          });
          presentationTsUs += frameIntervalUs;
          encoder.encode(frame, { keyFrame: f === 0 });
          frame.close();
        }

        const pct = Math.round(20 + ((p + 1) / NUM_POINTS) * 75);
        onProgress?.(
          `Generating 144p preview (${p + 1}/${NUM_POINTS})...`,
          pct,
        );
      }

      await Promise.race([
        encoder.flush(),
        new Promise<void>((_, reject) =>
          setTimeout(
            () => reject(new Error("VideoEncoder flush timed out")),
            8000,
          ),
        ),
      ]);
      try {
        encoder.close();
      } catch {}
      muxer.finalize();

      const previewBytes = new Uint8Array(muxer.target.buffer);
      const HARD_CAP_BYTES = 10 * 1024 * 1024;
      if (previewBytes.byteLength > HARD_CAP_BYTES) {
        throw new Error(
          `Fallback preview exceeded cap: ${(previewBytes.byteLength / 1024 / 1024).toFixed(2)} MB`,
        );
      }

      const sha256 = sha256Sync(previewBytes);
      const resultBlob = new Blob([previewBytes], { type: "video/mp4" });
      onProgress?.("144p Preview ready", 100);

      return {
        blob: resultBlob,
        mime: "video/mp4",
        width: 256,
        height: 144,
        durationMs: totalPreviewDurationMs,
        isSampled: true,
        generator: "webcodecs-144p",
        sha256,
        size: previewBytes.byteLength,
      };
    };

    if (typeof VideoEncoder !== "undefined") {
      try {
        return await runWebCodecs();
      } catch (wcErr) {
        console.warn(
          "[webcodecs] VideoEncoder failed, attempting MediaRecorder fallback:",
          wcErr,
        );
        try {
          if (encoder && encoder.state !== "closed") {
            encoder.close();
          }
        } catch {}
      }
    }

    if (typeof MediaRecorder !== "undefined") {
      return await runMediaRecorder();
    }

    throw new Error(
      "Neither VideoEncoder nor MediaRecorder is supported in this browser",
    );
  } finally {
    try {
      if (encoder && encoder.state !== "closed") {
        encoder.close();
      }
    } catch {}
    try {
      if (video.parentNode) {
        video.parentNode.removeChild(video);
      }
      URL.revokeObjectURL(objectUrl);
      video.src = "";
    } catch {}
  }
}

/**
 * Master preview entry point: tries primary fast WebCodecs demux/decode,
 * falls back to HTMLVideoElement canvas sampling on any decode error.
 * Only if BOTH fail, throws the descriptive error.
 */
export async function generateVideoPreviewWithFallback(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
): Promise<PreviewResult> {
  const forceBothFail =
    typeof window !== "undefined" &&
    (window as any).__forceBothPreviewFailures === true;

  if (forceBothFail) {
    onStep?.("demux");
    throw new Error(
      "Decoder failure: Injected decoder error on both WebCodecs and fallback",
    );
  }

  const forceFallback =
    typeof window !== "undefined" &&
    (window as any).__forcePreviewFallback === true;

  const isLargeBlob =
    typeof Blob !== "undefined" &&
    input instanceof Blob &&
    input.size > 64 * 1024 * 1024;

  if (!isLargeBlob && !forceFallback) {
    try {
      const support = await checkWebCodecsSupport();
      if (support.supported) {
        return await generateWebCodecsPreview(
          input,
          fileName,
          onProgress,
          onStep,
        );
      }
    } catch (wcErr: any) {
      console.warn(
        "[webcodecs] Primary WebCodecs preview failed, falling back to 144p canvas:",
        wcErr,
      );
    }
  }

  try {
    onStep?.("canvas_fallback");
    onProgress?.("Generating 144p preview...", 15);
    return await generateCanvasFallbackPreview(
      input,
      fileName,
      onProgress,
      onStep,
    );
  } catch (fallbackErr: any) {
    console.error("[webcodecs] 144p preview generation failed:", fallbackErr);
    throw new Error(
      `Decoder failure: ${fallbackErr?.message || "Playback error in preview generator"}`,
    );
  }
}

export const generate144pPreview = generateCanvasFallbackPreview;
