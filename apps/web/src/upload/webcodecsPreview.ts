// WebCodecs-based fast client-side MP4 preview generator
// Decodes and encodes H.264/AVC (and HEVC where supported) to upright 360p SDR MP4
// (with AAC audio when supported on continuous previews <= 10 min).
// Runs in-memory with strict 14 MB hard cap (<16 MiB single chunk at idx 1000).
// Includes aspect-preserving, real-motion HTMLVideoElement + Canvas fallback for >64 MB videos
// and streams that primary WebCodecs cannot demux directly.

import { sha256Sync } from "@televault/crypto";
import * as Mp4Muxer from "mp4-muxer";

export interface WebCodecsSupport {
  supported: boolean;
  h264: boolean;
  hevc: boolean;
  encoderCodec?: string;
  reason?: string;
}

export interface PreviewResult {
  blob: Blob;
  mime?: string;
  width: number;
  height: number;
  durationMs: number;
  isSampled: boolean;
  hasAudio?: boolean;
  generator?: string;
  sha256: string;
  size: number;
}

const H264_ENCODER_CANDIDATES = [
  "avc1.4d001f", // Main L3.1
  "avc1.42e01e", // Constrained Baseline L3.0
  "avc1.64001f", // High L3.1
  "avc1.4d0028", // Main L4.0
];

const HEVC_DECODER_CANDIDATES = [
  "hvc1.1.6.L93.B0",
  "hvc1.1.6.L120.90",
  "hev1.1.6.L93.B0",
  "hvc1.2.4.L93.B0",
];

/**
 * Extracts clockwise rotation in degrees (0, 90, 180, 270) from an MP4/QuickTime
 * tkhd transformation matrix [a, b, u, c, d, v, tx, ty, w].
 * Scale-independent across 16.16 fixed-point (65536) and normalized matrices.
 */
export function extractRotationDegrees(
  matrix?: ArrayLike<number> | null,
): 0 | 90 | 180 | 270 {
  if (!matrix || matrix.length < 5) return 0;
  const a = Number(matrix[0]) || 0;
  const b = Number(matrix[1]) || 0;
  if (a === 0 && b === 0) return 0;
  const rawDeg = (Math.atan2(b, a) * 180) / Math.PI;
  const snapped = (((Math.round(rawDeg / 90) * 90) % 360) + 360) % 360;
  if (snapped === 90 || snapped === 180 || snapped === 270) return snapped;
  return 0;
}

async function pickH264EncoderCodec(
  width = 640,
  height = 360,
  bitrate = 600_000,
): Promise<string | undefined> {
  if (typeof VideoEncoder === "undefined") return undefined;
  for (const codec of H264_ENCODER_CANDIDATES) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
      });
      if (res.supported) return codec;
    } catch {}
  }
  return undefined;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new Error("Cancelled by user");
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Cancelled by user"));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled by user"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Checks if the browser supports hardware/fast WebCodecs decoding and H.264 encoding.
 * Note: HEVC only requires VideoDecoder support (output is always encoded to H.264).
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

  const encoderCodec = await pickH264EncoderCodec();
  if (!encoderCodec) {
    return {
      supported: false,
      h264: false,
      hevc: false,
      reason: "H.264 VideoEncoder not supported in this browser",
    };
  }

  let h264 = false;
  for (const codec of ["avc1.4d001f", "avc1.42e01e"]) {
    try {
      const dec = await VideoDecoder.isConfigSupported({ codec });
      if (dec.supported) {
        h264 = true;
        break;
      }
    } catch {}
  }

  let hevc = false;
  for (const codec of HEVC_DECODER_CANDIDATES) {
    try {
      const dec = await VideoDecoder.isConfigSupported({ codec });
      if (dec.supported) {
        hevc = true;
        break;
      }
    } catch {}
  }

  return {
    supported: h264 || hevc,
    h264,
    hevc,
    encoderCodec,
    reason:
      h264 || hevc ? undefined : "H.264/HEVC WebCodecs decoder not supported",
  };
}

function extractEsdsAudioConfig(entry: any): Uint8Array | undefined {
  try {
    const esds = entry?.esds;
    if (!esds?.esd?.descs) return undefined;
    for (const d of esds.esd.descs) {
      if (d?.tag === 4 && Array.isArray(d.descs)) {
        for (const sub of d.descs) {
          if (sub?.tag === 5 && sub.data) {
            return new Uint8Array(sub.data);
          }
        }
      }
    }
  } catch {}
  return undefined;
}

async function transcodeAudioSamplesToAac(
  audioTrack: any,
  audioTrak: any,
  audioSamples: any[],
  signal?: AbortSignal,
): Promise<{
  chunks: Array<{ chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }>;
  numberOfChannels: number;
  sampleRate: number;
} | null> {
  if (
    typeof AudioDecoder === "undefined" ||
    typeof AudioEncoder === "undefined" ||
    !audioTrack ||
    audioSamples.length === 0
  ) {
    return null;
  }

  const numberOfChannels = Math.min(
    2,
    Math.max(1, Number(audioTrack.audio?.channel_count) || 2),
  );
  const sampleRate = Number(audioTrack.audio?.sample_rate) || 44100;
  const sourceCodec = audioTrack.codec || "mp4a.40.2";

  let description: Uint8Array | undefined;
  const entries = audioTrak?.mdia?.minf?.stbl?.stsd?.entries;
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      description = extractEsdsAudioConfig(entry);
      if (description) break;
    }
  }

  const decConfig: AudioDecoderConfig = {
    codec: sourceCodec,
    numberOfChannels: Number(audioTrack.audio?.channel_count) || numberOfChannels,
    sampleRate,
  };
  if (description && description.byteLength > 0) {
    decConfig.description = description;
  }

  const encConfig: AudioEncoderConfig = {
    codec: "mp4a.40.2",
    numberOfChannels,
    sampleRate,
    bitrate: 64_000,
  };

  try {
    const [decSup, encSup] = await Promise.all([
      AudioDecoder.isConfigSupported(decConfig),
      AudioEncoder.isConfigSupported(encConfig),
    ]);
    if (!decSup.supported || !encSup.supported) return null;
  } catch {
    return null;
  }

  const outChunks: Array<{
    chunk: EncodedAudioChunk;
    meta?: EncodedAudioChunkMetadata;
  }> = [];
  let audioDecoder: AudioDecoder | null = null;
  let audioEncoder: AudioEncoder | null = null;
  let audioFailed = false;
  let lastAudioTs = -1;

  try {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => {
        outChunks.push({ chunk, meta });
      },
      error: () => {
        audioFailed = true;
      },
    });
    audioEncoder.configure(encConfig);

    audioDecoder = new AudioDecoder({
      output: (audioData) => {
        try {
          if (audioFailed || !audioEncoder || audioEncoder.state !== "configured") {
            return;
          }
          if (audioData.timestamp <= lastAudioTs) {
            return;
          }
          lastAudioTs = audioData.timestamp;
          audioEncoder.encode(audioData);
        } catch {
          audioFailed = true;
        } finally {
          audioData.close();
        }
      },
      error: () => {
        audioFailed = true;
      },
    });
    audioDecoder.configure(decConfig);

    for (let i = 0; i < audioSamples.length; i++) {
      if (audioFailed || signal?.aborted) break;
      if (audioDecoder.decodeQueueSize > 32) {
        await new Promise<void>((r) => setTimeout(r, 8));
      }
      const s = audioSamples[i];
      if (!s?.data || s.data.byteLength === 0) continue;
      const ts = Math.max(0, Math.round((s.dts * 1_000_000) / (s.timescale || sampleRate)));
      const dur = Math.max(1, Math.round((s.duration * 1_000_000) / (s.timescale || sampleRate)));
      audioDecoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: ts,
          duration: dur,
          data: s.data,
        }),
      );
    }

    if (!audioFailed && !signal?.aborted) {
      await Promise.race([
        audioDecoder.flush(),
        new Promise<void>((r) => setTimeout(r, 4000)),
      ]);
      await Promise.race([
        audioEncoder.flush(),
        new Promise<void>((r) => setTimeout(r, 4000)),
      ]);
    }
  } catch {
    return null;
  } finally {
    try {
      if (audioDecoder && audioDecoder.state !== "closed") audioDecoder.close();
    } catch {}
    try {
      if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
    } catch {}
  }

  if (audioFailed || outChunks.length === 0) return null;
  return { chunks: outChunks, numberOfChannels, sampleRate };
}

/**
 * Generates an upright 360p MP4 preview strictly under 14 MB using hardware WebCodecs.
 * Preserves aspect ratio, rotation (0/90/180/270), natural frame pacing, and AAC audio
 * on continuous videos (<= 10 min). For videos > 10 min (600s), generates a 12-clip x 5s
 * (=60s) sampled summary strictly aligned to keyframes (is_sync).
 */
export async function generateWebCodecsPreview(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
  signal?: AbortSignal,
): Promise<PreviewResult> {
  throwIfAborted(signal);
  const support = await checkWebCodecsSupport();
  if (!support.supported) {
    throw new Error(
      support.reason || "WebCodecs not supported in this browser",
    );
  }

  const isHevcFile =
    /\.(mov|hevc)$/i.test(fileName) || fileName.toLowerCase().includes("hevc");

  onStep?.("file_read");
  onProgress?.("Reading video container...", 5);
  const buf = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
  throwIfAborted(signal);

  const MP4BoxModule = await import("mp4box");
  const MP4Box = (MP4BoxModule as any).default || MP4BoxModule;

  onStep?.("demux");
  onProgress?.("Demuxing tracks...", 15);
  const mp4boxfile = MP4Box.createFile();
  let videoTrack: any = null;
  let audioTrack: any = null;
  let description: Uint8Array | null = null;
  const allSamples: any[] = [];
  const audioSamples: any[] = [];

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    mp4boxfile.onError = (e: any) => {
      if (!settled) {
        settled = true;
        reject(new Error("MP4 demux error: " + (e?.message || e)));
      }
    };
    mp4boxfile.onReady = (info: any) => {
      if (!info.videoTracks || info.videoTracks.length === 0) {
        if (!settled) {
          settled = true;
          reject(new Error("No video tracks found in container"));
        }
        return;
      }
      videoTrack = info.videoTracks[0];
      mp4boxfile.setExtractionOptions(videoTrack.id, "video", {
        nbSamples: 250_000,
      });
      if (info.audioTracks && info.audioTracks.length > 0) {
        audioTrack = info.audioTracks[0];
        mp4boxfile.setExtractionOptions(audioTrack.id, "audio", {
          nbSamples: 250_000,
        });
      }
      mp4boxfile.start();
    };
    mp4boxfile.onSamples = (_id: any, user: any, samples: any[]) => {
      if (user === "audio") {
        for (const s of samples) audioSamples.push(s);
      } else {
        for (const s of samples) allSamples.push(s);
      }
    };

    try {
      const fileBuffer = (buf instanceof ArrayBuffer ? buf : buf) as any;
      fileBuffer.fileStart = 0;
      mp4boxfile.appendBuffer(fileBuffer);
      mp4boxfile.flush();
      if (!settled) {
        settled = true;
        resolve();
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });

  throwIfAborted(signal);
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

  // Extract avcC / hvcC configuration & tkhd rotation matrix
  const trak = mp4boxfile.getTrackById(videoTrack.id);
  const rotation = extractRotationDegrees(
    trak?.tkhd?.matrix || videoTrack.matrix,
  );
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
    // Adapt bitrate if video is 3-10 min so video + audio strictly stay under 14 MB
    if (origDurationSec > 160) {
      targetBitrate = Math.max(
        180_000,
        Math.min(650_000, Math.floor((10 * 1024 * 1024 * 8) / origDurationSec)),
      );
    }
  }

  if (samplesToProcess.length === 0) {
    throw new Error("No video samples available for preview");
  }

  onProgress?.("Transcoding to 360p preview...", 25);

  // Compute upright aspect-preserving even dimensions (up to 640x360 landscape or 360x640 portrait)
  const codedW = videoTrack.video?.width || 640;
  const codedH = videoTrack.video?.height || 360;
  const orientedW = rotation === 90 || rotation === 270 ? codedH : codedW;
  const orientedH = rotation === 90 || rotation === 270 ? codedW : codedH;
  const maxW = orientedW >= orientedH ? 640 : 360;
  const maxH = orientedW >= orientedH ? 360 : 640;
  const fitScale = Math.min(
    maxW / Math.max(1, orientedW),
    maxH / Math.max(1, orientedH),
    1,
  );
  const toEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const targetW = toEven(orientedW * fitScale) || 640;
  const targetH = toEven(orientedH * fitScale) || 360;

  // Estimate native framerate cleanly for sampled pacing & encoder config
  const avgSampleDurUs =
    samplesToProcess.length > 0
      ? Math.round(
          ((samplesToProcess[0].duration || 1) * 1_000_000) /
            (samplesToProcess[0].timescale || 30),
        )
      : 33333;
  const safeDefaultDeltaUs = Math.min(100_000, Math.max(8_000, avgSampleDurUs));
  const estFps = Math.min(
    60,
    Math.max(15, Math.round(1_000_000 / safeDefaultDeltaUs)),
  );

  // Optional AAC audio transcoding for continuous previews (never blocks/fails video)
  let transcodedAudio: Awaited<ReturnType<typeof transcodeAudioSamplesToAac>> =
    null;
  if (!isSampled && audioTrack && audioSamples.length > 0) {
    const audioTrak = mp4boxfile.getTrackById(audioTrack.id);
    transcodedAudio = await transcodeAudioSamplesToAac(
      audioTrack,
      audioTrak,
      audioSamples,
      signal,
    );
  }
  throwIfAborted(signal);

  const encoderCodec =
    (await pickH264EncoderCodec(targetW, targetH, targetBitrate)) ||
    support.encoderCodec ||
    "avc1.4d001f";

  const muxer = new Mp4Muxer.Muxer({
    target: new Mp4Muxer.ArrayBufferTarget(),
    video: {
      codec: "avc",
      width: targetW,
      height: targetH,
    },
    ...(transcodedAudio
      ? {
          audio: {
            codec: "aac",
            numberOfChannels: transcodedAudio.numberOfChannels,
            sampleRate: transcodedAudio.sampleRate,
          },
        }
      : {}),
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  let decoder: VideoDecoder | null = null;
  let encoder: VideoEncoder | null = null;
  let encoderError: any = null;
  let lastDecoderError: any = null;
  let onDecodeErrorWaiter: (() => void) | null = null;

  // Prepare offscreen canvas only when rotation != 0 needs pixel rotation
  let rotCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  let rotCtx:
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null = null;
  if (rotation !== 0) {
    if (typeof OffscreenCanvas !== "undefined") {
      rotCanvas = new OffscreenCanvas(targetW, targetH);
      rotCtx = rotCanvas.getContext("2d");
    } else if (typeof document !== "undefined") {
      rotCanvas = document.createElement("canvas");
      rotCanvas.width = targetW;
      rotCanvas.height = targetH;
      rotCtx = rotCanvas.getContext("2d");
    }
  }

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
      codec: encoderCodec,
      width: targetW,
      height: targetH,
      bitrate: targetBitrate,
      framerate: estFps,
    });

    let decodedFrames = 0;
    let presentationTimestamp = 0;
    let lastVideoTsUs = -1;

    decoder = new VideoDecoder({
      output: (frame) => {
        decodedFrames++;
        try {
          const frameDurUs =
            frame.duration && frame.duration > 0
              ? Math.min(100_000, Math.max(8_000, frame.duration))
              : safeDefaultDeltaUs;
          let currentTs = isSampled
            ? presentationTimestamp
            : Math.max(0, frame.timestamp);
          if (currentTs <= lastVideoTsUs) {
            currentTs = lastVideoTsUs + 1000;
          }
          lastVideoTsUs = currentTs;
          if (isSampled) {
            presentationTimestamp += frameDurUs;
          }

          let outFrame: VideoFrame;
          if (rotation !== 0 && rotCanvas && rotCtx) {
            rotCtx.save();
            rotCtx.clearRect(0, 0, targetW, targetH);
            rotCtx.translate(targetW / 2, targetH / 2);
            rotCtx.rotate((rotation * Math.PI) / 180);
            const drawW = rotation === 90 || rotation === 270 ? targetH : targetW;
            const drawH = rotation === 90 || rotation === 270 ? targetW : targetH;
            rotCtx.drawImage(frame, -drawW / 2, -drawH / 2, drawW, drawH);
            rotCtx.restore();
            outFrame = new VideoFrame(rotCanvas, {
              timestamp: currentTs,
              duration: frameDurUs,
            });
          } else {
            outFrame = new VideoFrame(frame, {
              displayWidth: targetW,
              displayHeight: targetH,
              timestamp: currentTs,
            });
          }

          const keyFrame = decodedFrames % 30 === 1;
          try {
            encoder!.encode(outFrame, { keyFrame });
          } finally {
            outFrame.close();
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

    const codecString = videoTrack.codec || "avc1.4d001f";
    onStep?.(`decoder_configure (${codecString})`);
    const decoderConfig: VideoDecoderConfig = {
      codec: codecString,
      codedWidth: codedW,
      codedHeight: codedH,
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
      throwIfAborted(signal);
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
        setTimeout(() => reject(new Error("VideoDecoder flush timed out")), 10000),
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
        setTimeout(() => reject(new Error("VideoEncoder flush timed out")), 10000),
      ),
    ]);
    if (encoderError) {
      throw new Error(
        `Encoder flush error: ${encoderError?.message || encoderError}`,
      );
    }

    if (transcodedAudio) {
      for (const ac of transcodedAudio.chunks) {
        muxer.addAudioChunk(ac.chunk, ac.meta);
      }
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
    hasAudio: Boolean(transcodedAudio),
    generator: "webcodecs-360p",
    sha256,
    size: previewBytes.byteLength,
  };
}

/**
 * Fallback preview generator using HTMLVideoElement and Canvas.
 * Captures real smooth moving clips at aspect-preserving resolution (up to 480px long edge)
 * using muted real-time playback sampling with automatic stepped-seek fallback.
 * Streams via Blob URL without loading >64 MB files into memory.
 */
export async function generateCanvasFallbackPreview(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
  signal?: AbortSignal,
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

  throwIfAborted(signal);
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
      const onAbort = () => {
        if (resolved) return;
        resolved = true;
        cleanup();
        reject(new Error("Cancelled by user"));
      };
      const timeout = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        cleanup();
        reject(new Error("Timeout loading video in fallback player"));
      }, 30000);
      function cleanup() {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("loadeddata", onLoaded);
        video.removeEventListener("canplay", onLoaded);
        video.removeEventListener("error", onError);
      }
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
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

    throwIfAborted(signal);

    const durationSec =
      video.duration && Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : 60;

    // Aspect-preserving resolution up to 480px long edge (even dimensions)
    const naturalW = video.videoWidth || 480;
    const naturalH = video.videoHeight || 270;
    const toEven = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
    const scale480 = Math.min(480 / Math.max(naturalW, naturalH), 1);
    const canvasW = toEven(naturalW * scale480) || 480;
    const canvasH = toEven(naturalH * scale480) || 270;

    // Sample smooth motion bursts across the video:
    // - Short (<30s): up to 6 bursts covering ~12s
    // - Medium (30s-10min): 10 bursts covering ~20s
    // - Long (>10min): 14 bursts covering ~28s
    const NUM_CLIPS =
      durationSec < 30 ? 6 : durationSec <= 600 ? 10 : 14;
    const CLIP_SOURCE_SEC = Math.min(2.0, Math.max(0.8, durationSec / NUM_CLIPS));
    const FPS = 12;
    const FRAMES_PER_CLIP = Math.max(8, Math.round(CLIP_SOURCE_SEC * FPS));
    const totalPreviewDurationMs = Math.round(
      (NUM_CLIPS * FRAMES_PER_CLIP * 1000) / FPS,
    );

    const canvas = document.createElement("canvas");
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Could not acquire 2D canvas context");

    const seekTo = async (seekTime: number, maxWaitMs = 150) => {
      const clamped = Math.min(
        Math.max(0.05, durationSec - 0.1),
        Math.max(0.05, seekTime),
      );
      if ((video as any).fastSeek) {
        try {
          (video as any).fastSeek(clamped);
        } catch {
          video.currentTime = clamped;
        }
      } else {
        video.currentTime = clamped;
      }
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            cleanup();
            resolve();
          }
        };
        const timer = setTimeout(finish, maxWaitMs);
        function cleanup() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          video.removeEventListener("seeked", finish);
        }
        if (signal?.aborted) {
          finish();
          return;
        }
        signal?.addEventListener("abort", finish, { once: true });
        video.addEventListener("seeked", finish);
      });
      throwIfAborted(signal);
    };

    const drawVideoFrame = () => {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvasW, canvasH);
      ctx.drawImage(video, 0, 0, canvasW, canvasH);
    };

    const runMediaRecorder = async (): Promise<PreviewResult> => {
      onProgress?.("Encoding preview stream...", 35);
      const mimeType =
        typeof MediaRecorder !== "undefined" &&
        MediaRecorder.isTypeSupported("video/mp4")
          ? "video/mp4"
          : typeof MediaRecorder !== "undefined" &&
              MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
            ? "video/webm;codecs=vp8"
            : "video/webm";
      const stream = (canvas as any).captureStream
        ? (canvas as any).captureStream(FPS)
        : null;
      if (!stream) {
        throw new Error(
          "Canvas captureStream is not supported in this browser",
        );
      }

      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 260_000,
      });
      const recordedChunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
      };
      recorder.start();

      for (let c = 0; c < NUM_CLIPS; c++) {
        throwIfAborted(signal);
        const clipStart = Math.max(
          0.05,
          (c / NUM_CLIPS) * Math.max(0.2, durationSec - CLIP_SOURCE_SEC),
        );
        await seekTo(clipStart, 180);
        const stepSec = CLIP_SOURCE_SEC / FRAMES_PER_CLIP;
        for (let f = 0; f < FRAMES_PER_CLIP; f++) {
          if (f > 0) {
            await seekTo(clipStart + f * stepSec, 90);
          }
          drawVideoFrame();
          await abortableSleep(35, signal);
        }
        const pct = Math.round(35 + ((c + 1) / NUM_CLIPS) * 60);
        onProgress?.(`Generating preview (${c + 1}/${NUM_CLIPS})...`, pct);
      }

      if (recorder.state !== "inactive") {
        await new Promise<void>((resolve) => {
          recorder.onstop = () => resolve();
          recorder.stop();
        });
      }

      const resBlob = new Blob(recordedChunks, { type: mimeType });
      const resBuf = new Uint8Array(await resBlob.arrayBuffer());
      onProgress?.("Preview ready", 100);
      return {
        blob: resBlob,
        mime: mimeType,
        width: canvasW,
        height: canvasH,
        durationMs: totalPreviewDurationMs,
        isSampled: true,
        hasAudio: false,
        generator: "mediarecorder-canvas",
        sha256: sha256Sync(resBuf),
        size: resBuf.byteLength,
      };
    };

    const runWebCodecs = async (): Promise<PreviewResult> => {
      const encoderCodec =
        (await pickH264EncoderCodec(canvasW, canvasH, 320_000)) || "avc1.42e01e";
      const muxer = new Mp4Muxer.Muxer({
        target: new Mp4Muxer.ArrayBufferTarget(),
        video: {
          codec: "avc",
          width: canvasW,
          height: canvasH,
        },
        fastStart: "in-memory",
      });

      let encoderError: any = null;
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          try {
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

      encoder.configure({
        codec: encoderCodec,
        width: canvasW,
        height: canvasH,
        bitrate: 320_000,
        framerate: FPS,
        latencyMode: "realtime",
      });

      let presentationTsUs = 0;
      const frameIntervalUs = Math.round(1_000_000 / FPS);

      const encodeCanvasFrame = async (isKey: boolean) => {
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
        encoder.encode(frame, { keyFrame: isKey });
        frame.close();
      };

      for (let c = 0; c < NUM_CLIPS; c++) {
        throwIfAborted(signal);
        if (encoderError) {
          throw new Error(
            `VideoEncoder failed: ${encoderError?.message || encoderError}`,
          );
        }

        const clipStart = Math.max(
          0.05,
          (c / NUM_CLIPS) * Math.max(0.2, durationSec - CLIP_SOURCE_SEC),
        );
        await seekTo(clipStart, 180);

        // Try smooth muted 2x playback capture; fall back to stepped seeks if paused/throttled
        let capturedViaPlay = 0;
        try {
          const initialTime = video.currentTime;
          video.playbackRate = 2.0;
          await video.play();
          await abortableSleep(80, signal);
          if (!video.paused && video.currentTime > initialTime + 0.01) {
            for (let f = 0; f < FRAMES_PER_CLIP; f++) {
              throwIfAborted(signal);
              drawVideoFrame();
              await encodeCanvasFrame(f === 0);
              capturedViaPlay++;
              await abortableSleep(42, signal);
            }
          }
          video.pause();
        } catch {
          try {
            video.pause();
          } catch {}
        }

        if (capturedViaPlay === 0) {
          const stepSec = CLIP_SOURCE_SEC / FRAMES_PER_CLIP;
          for (let f = 0; f < FRAMES_PER_CLIP; f++) {
            throwIfAborted(signal);
            if (f > 0) {
              await seekTo(clipStart + f * stepSec, 85);
            }
            drawVideoFrame();
            await encodeCanvasFrame(f === 0);
          }
        }

        const pct = Math.round(20 + ((c + 1) / NUM_CLIPS) * 75);
        onProgress?.(`Generating preview (${c + 1}/${NUM_CLIPS})...`, pct);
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
      onProgress?.("Preview ready", 100);

      return {
        blob: resultBlob,
        mime: "video/mp4",
        width: canvasW,
        height: canvasH,
        durationMs: totalPreviewDurationMs,
        isSampled: true,
        hasAudio: false,
        generator: "webcodecs-canvas",
        sha256,
        size: previewBytes.byteLength,
      };
    };

    if (typeof VideoEncoder !== "undefined") {
      try {
        return await runWebCodecs();
      } catch (wcErr: any) {
        if (wcErr?.message === "Cancelled by user") throw wcErr;
        console.warn(
          "[webcodecs] Canvas VideoEncoder failed, attempting MediaRecorder fallback:",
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
      video.pause();
    } catch {}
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
 * falls back to HTMLVideoElement canvas sampling on any decode error or >64 MB blob.
 * Only if BOTH fail, throws the descriptive error.
 */
export async function generateVideoPreviewWithFallback(
  input: Blob | ArrayBuffer,
  fileName: string,
  onProgress?: (status: string, percent?: number) => void,
  onStep?: (step: string) => void,
  signal?: AbortSignal,
): Promise<PreviewResult> {
  throwIfAborted(signal);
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
          signal,
        );
      }
    } catch (wcErr: any) {
      if (wcErr?.message === "Cancelled by user") throw wcErr;
      console.warn(
        "[webcodecs] Primary WebCodecs preview failed, falling back to canvas preview:",
        wcErr,
      );
    }
  }

  try {
    onStep?.("canvas_fallback");
    onProgress?.("Generating preview...", 15);
    return await generateCanvasFallbackPreview(
      input,
      fileName,
      onProgress,
      onStep,
      signal,
    );
  } catch (fallbackErr: any) {
    if (fallbackErr?.message === "Cancelled by user") throw fallbackErr;
    console.error("[webcodecs] Fallback preview generation failed:", fallbackErr);
    throw new Error(
      `Decoder failure: ${fallbackErr?.message || "Playback error in preview generator"}`,
    );
  }
}

export const generate144pPreview = generateCanvasFallbackPreview;
