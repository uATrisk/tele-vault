/**
 * TeleVault MP4 / MOV Box Parser
 *
 * Lightweight, streaming, zero-dependency MP4/QuickTime atom reader.
 * Inspects headers, codec boxes, color parameter boxes (colr/nclx),
 * Dolby Vision configuration (dvcC/dvvC), orientation matrices (tkhd),
 * edit lists (elst), audio streams, and QuickTime user data / metadata keys.
 *
 * Designed to inspect multi-gigabyte video files with minimal memory overhead
 * by seeking over large media data (mdat) payloads.
 */

import * as fs from "node:fs";

export interface Mp4BoxHeader {
  offset: number;
  headerSize: number;
  size: number; // payload size + headerSize
  type: string;
}

export interface ColorInfo {
  type: string; // 'nclx' or 'nclc'
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
  colorSpaceName: string;
  transferName: string;
  isHdr: boolean;
  hdrType: "HLG" | "HDR10 (PQ)" | "Dolby Vision" | "SDR";
}

export interface DolbyVisionInfo {
  boxType: "dvcC" | "dvvC";
  profile: number;
  level: number;
  rpuPresent: boolean;
  elPresent: boolean;
  blPresent: boolean;
  blCompatibilityId: number;
  description: string;
}

export interface EditListEntry {
  trackDuration: number;
  mediaTime: number;
  mediaRate: number; // 1.0 = normal, 0.5 = 2x slow-mo, etc.
}

export interface VideoTrackInfo {
  trackId: number;
  codec: string; // 'hvc1', 'hev1', 'avc1', etc.
  codedWidth: number;
  codedHeight: number;
  displayWidth: number;
  displayHeight: number;
  rotationDegrees: number;
  isPortrait: boolean;
  bitDepth: number; // 8, 10, etc.
  durationSeconds: number;
  fps: number;
  color?: ColorInfo;
  dolbyVision?: DolbyVisionInfo;
  editList?: EditListEntry[];
  hasSlowMotionEdits?: boolean;
}

export interface AudioTrackInfo {
  trackId: number;
  codec: string; // 'mp4a', etc.
  channelCount: number;
  sampleRate: number;
  durationSeconds: number;
}

export interface ParsedVideoMetadata {
  fileSizeBytes: number;
  majorBrand: string;
  compatibleBrands: string[];
  faststart: boolean; // moov appears before mdat
  moovAtEnd: boolean;
  durationSeconds: number;
  creationTime?: Date;
  videoTrack?: VideoTrackInfo;
  audioTrack?: AudioTrackInfo;
  extraTracks: Array<{ trackId: number; handlerType: string }>;
  quicktimeMetadata: Record<string, string>;
  hasLocation: boolean;
  locationString?: string;
}

/**
 * Reads 32-bit unsigned integer from buffer at offset
 */
function readU32(buf: Buffer, offset: number): number {
  return buf.readUInt32BE(offset);
}

/**
 * Reads 64-bit unsigned integer from buffer at offset
 */
function readU64(buf: Buffer, offset: number): number {
  return Number(buf.readBigUInt64BE(offset));
}

/**
 * Parses rotation angle from a 3x3 track transformation matrix (36 bytes).
 * Standard QuickTime / ISO 14496-12 transformation matrix:
 * [ a, b, u,
 *   c, d, v,
 *   x, y, w ]
 * where a, b, c, d are 16.16 fixed point numbers.
 */
function parseRotationFromMatrix(buf: Buffer, offset: number): number {
  const a = buf.readInt32BE(offset) / 65536.0;
  const b = buf.readInt32BE(offset + 4) / 65536.0;
  const c = buf.readInt32BE(offset + 12) / 65536.0;
  const d = buf.readInt32BE(offset + 16) / 65536.0;

  // Standard orientations:
  // 0 deg:   a=1,  b=0,  c=0,  d=1
  // 90 deg:  a=0,  b=1,  c=-1, d=0
  // 180 deg: a=-1, b=0,  c=0,  d=-1
  // 270 deg: a=0,  b=-1, c=1,  d=0
  if (Math.abs(a - 1) < 0.1 && Math.abs(d - 1) < 0.1 && Math.abs(b) < 0.1)
    return 0;
  if (Math.abs(b - 1) < 0.1 && Math.abs(c + 1) < 0.1 && Math.abs(a) < 0.1)
    return 90;
  if (Math.abs(a + 1) < 0.1 && Math.abs(d + 1) < 0.1 && Math.abs(b) < 0.1)
    return 180;
  if (Math.abs(b + 1) < 0.1 && Math.abs(c - 1) < 0.1 && Math.abs(a) < 0.1)
    return 270;

  // Generalized angle:
  const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return (angle + 360) % 360;
}

/**
 * Resolves color parameter numbers to human-readable names.
 */
function resolveColorInfo(
  type: string,
  primaries: number,
  transfer: number,
  matrix: number,
  fullRange: boolean,
): ColorInfo {
  let colorSpaceName = `Unknown (${primaries})`;
  if (primaries === 1) colorSpaceName = "BT.709";
  else if (primaries === 9) colorSpaceName = "BT.2020";
  else if (primaries === 11 || primaries === 12) colorSpaceName = "Display P3";

  let transferName = `Unknown (${transfer})`;
  let isHdr = false;
  let hdrType: ColorInfo["hdrType"] = "SDR";

  if (transfer === 1) {
    transferName = "BT.709";
  } else if (transfer === 16 || transfer === 18) {
    transferName = "ARIB STD-B67 (HLG)";
    isHdr = true;
    hdrType = "HLG";
  } else if (transfer === 14 || transfer === 15) {
    transferName = "SMPTE ST 2084 (PQ/HDR10)";
    isHdr = true;
    hdrType = "HDR10 (PQ)";
  }

  return {
    type,
    primaries,
    transfer,
    matrix,
    fullRange,
    colorSpaceName,
    transferName,
    isHdr,
    hdrType,
  };
}

/**
 * Low-level synchronous file reader that steps box-by-box.
 */
export class Mp4BoxParser {
  private fd: number;
  private fileSize: number;

  constructor(filePath: string) {
    this.fd = fs.openSync(filePath, "r");
    const stat = fs.fstatSync(this.fd);
    this.fileSize = stat.size;
  }

  close() {
    if (this.fd !== -1) {
      fs.closeSync(this.fd);
      this.fd = -1;
    }
  }

  private readBytes(offset: number, length: number): Buffer {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(this.fd, buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  }

  private readBoxHeader(offset: number): Mp4BoxHeader | null {
    if (offset + 8 > this.fileSize) return null;
    const headerBuf = this.readBytes(offset, 16);
    if (headerBuf.length < 8) return null;

    let size = headerBuf.readUInt32BE(0);
    const type = headerBuf.toString("ascii", 4, 8);
    let headerSize = 8;

    if (size === 1) {
      if (headerBuf.length < 16) return null;
      size = Number(headerBuf.readBigUInt64BE(8));
      headerSize = 16;
    } else if (size === 0) {
      // Box extends to end of file
      size = this.fileSize - offset;
    }

    return { offset, headerSize, size, type };
  }

  public parse(): ParsedVideoMetadata {
    let offset = 0;
    let majorBrand = "mp42";
    const compatibleBrands: string[] = [];
    let moovOffset = -1;
    let mdatOffset = -1;

    let durationSeconds = 0;
    let creationTime: Date | undefined;
    let videoTrack: VideoTrackInfo | undefined;
    let audioTrack: AudioTrackInfo | undefined;
    const extraTracks: Array<{ trackId: number; handlerType: string }> = [];
    const quicktimeMetadata: Record<string, string> = {};

    while (offset < this.fileSize) {
      const box = this.readBoxHeader(offset);
      if (!box || box.size <= 0) break;

      if (box.type === "ftyp") {
        const payload = this.readBytes(
          box.offset + box.headerSize,
          box.size - box.headerSize,
        );
        if (payload.length >= 8) {
          majorBrand = payload.toString("ascii", 0, 4);
          for (let i = 8; i + 4 <= payload.length; i += 4) {
            compatibleBrands.push(payload.toString("ascii", i, i + 4));
          }
        }
      } else if (box.type === "mdat") {
        if (mdatOffset === -1) mdatOffset = box.offset;
      } else if (box.type === "moov") {
        if (moovOffset === -1) moovOffset = box.offset;
        // Parse moov contents
        const moovData = this.readBytes(
          box.offset + box.headerSize,
          box.size - box.headerSize,
        );
        this.parseMoov(
          moovData,
          (dur, created) => {
            durationSeconds = dur;
            creationTime = created;
          },
          (vTrack) => {
            if (!videoTrack) videoTrack = vTrack;
          },
          (aTrack) => {
            if (!audioTrack) audioTrack = aTrack;
          },
          (extra) => {
            extraTracks.push(extra);
          },
          quicktimeMetadata,
        );
      }

      offset += box.size;
    }

    const faststart =
      moovOffset !== -1 && mdatOffset !== -1 && moovOffset < mdatOffset;
    const moovAtEnd =
      moovOffset !== -1 && mdatOffset !== -1 && moovOffset > mdatOffset;

    let hasLocation = false;
    let locationString: string | undefined;
    for (const [key, val] of Object.entries(quicktimeMetadata)) {
      if (
        key.includes("location") ||
        key.includes("xyz") ||
        key.includes("ISO6709")
      ) {
        hasLocation = true;
        locationString = val;
        break;
      }
    }

    return {
      fileSizeBytes: this.fileSize,
      majorBrand,
      compatibleBrands,
      faststart,
      moovAtEnd,
      durationSeconds,
      creationTime,
      videoTrack,
      audioTrack,
      extraTracks,
      quicktimeMetadata,
      hasLocation,
      locationString,
    };
  }

  private parseMoov(
    buf: Buffer,
    onMvhd: (dur: number, created?: Date) => void,
    onVideoTrack: (t: VideoTrackInfo) => void,
    onAudioTrack: (t: AudioTrackInfo) => void,
    onExtraTrack: (t: { trackId: number; handlerType: string }) => void,
    metaRecord: Record<string, string>,
  ) {
    let offset = 0;
    while (offset + 8 <= buf.length) {
      const size = buf.readUInt32BE(offset);
      const type = buf.toString("ascii", offset + 4, offset + 8);
      if (size < 8 || offset + size > buf.length) break;

      const payload = buf.subarray(offset + 8, offset + size);

      if (type === "mvhd") {
        const version = payload[0];
        let timescale = 1000;
        let duration = 0;
        let creationSeconds = 0;

        if (version === 1) {
          creationSeconds = Number(payload.readBigUInt64BE(4));
          timescale = payload.readUInt32BE(20);
          duration = Number(payload.readBigUInt64BE(24));
        } else {
          creationSeconds = payload.readUInt32BE(4);
          timescale = payload.readUInt32BE(12);
          duration = payload.readUInt32BE(16);
        }

        const durSec = timescale > 0 ? duration / timescale : 0;
        // Mac epoch is Jan 1 1904
        const epochOffset = 2082844800; // seconds between 1904 and 1970
        const unixSeconds = creationSeconds - epochOffset;
        const createdDate =
          unixSeconds > 0 ? new Date(unixSeconds * 1000) : undefined;
        onMvhd(durSec, createdDate);
      } else if (type === "trak") {
        this.parseTrak(payload, onVideoTrack, onAudioTrack, onExtraTrack);
      } else if (type === "meta") {
        this.parseMetaBox(payload, metaRecord);
      } else if (type === "udta") {
        this.parseUdtaBox(payload, metaRecord);
      }

      offset += size;
    }
  }

  private parseTrak(
    buf: Buffer,
    onVideoTrack: (t: VideoTrackInfo) => void,
    onAudioTrack: (t: AudioTrackInfo) => void,
    onExtraTrack: (t: { trackId: number; handlerType: string }) => void,
  ) {
    let offset = 0;
    let trackId = 1;
    let codedWidth = 0;
    let codedHeight = 0;
    let rotationDegrees = 0;
    let handlerType = "";
    let trackDurationSec = 0;
    let editList: EditListEntry[] | undefined;

    let videoCodec = "";
    let bitDepth = 8;
    let colorInfo: ColorInfo | undefined;
    let dolbyVisionInfo: DolbyVisionInfo | undefined;
    let fps = 30;

    let audioCodec = "";
    let channelCount = 2;
    let sampleRate = 44100;

    while (offset + 8 <= buf.length) {
      const size = buf.readUInt32BE(offset);
      const type = buf.toString("ascii", offset + 4, offset + 8);
      if (size < 8 || offset + size > buf.length) break;

      const payload = buf.subarray(offset + 8, offset + size);

      if (type === "tkhd") {
        const version = payload[0];
        trackId =
          version === 1 ? payload.readUInt32BE(20) : payload.readUInt32BE(12);
        const matrixOffset = version === 1 ? 48 : 40;
        rotationDegrees = parseRotationFromMatrix(payload, matrixOffset);
        const widthOffset = matrixOffset + 36;
        codedWidth = payload.readUInt32BE(widthOffset) / 65536.0;
        codedHeight = payload.readUInt32BE(widthOffset + 4) / 65536.0;
      } else if (type === "edts") {
        const parsedEdts = this.parseEdts(payload);
        if (!editList || parsedEdts?.some((e) => e.mediaRate !== 1.0)) {
          editList = parsedEdts;
        }
      } else if (type === "mdia") {
        let mdiaOff = 0;
        while (mdiaOff + 8 <= payload.length) {
          const mSize = payload.readUInt32BE(mdiaOff);
          const mType = payload.toString("ascii", mdiaOff + 4, mdiaOff + 8);
          if (mSize < 8 || mdiaOff + mSize > payload.length) break;
          const mPayload = payload.subarray(mdiaOff + 8, mdiaOff + mSize);

          if (mType === "mdhd") {
            const v = mPayload[0];
            const timescale =
              v === 1 ? mPayload.readUInt32BE(20) : mPayload.readUInt32BE(12);
            const duration =
              v === 1
                ? Number(mPayload.readBigUInt64BE(24))
                : mPayload.readUInt32BE(16);
            if (timescale > 0) trackDurationSec = duration / timescale;
          } else if (mType === "hdlr") {
            handlerType = mPayload.toString("ascii", 8, 12);
          } else if (mType === "minf") {
            const stbl = this.findChildBox(mPayload, "stbl");
            if (stbl) {
              const stsd = this.findChildBox(stbl, "stsd");
              if (stsd && stsd.length >= 8) {
                // stsd has 4 bytes version/flags, 4 bytes entry count
                const entryBox = this.readBoxFromBuffer(stsd, 8);
                if (entryBox) {
                  if (handlerType === "vide") {
                    videoCodec = entryBox.type;
                    const sampleEntry = entryBox.payload;
                    if (sampleEntry.length >= 78) {
                      const sWidth = sampleEntry.readUInt16BE(24);
                      const sHeight = sampleEntry.readUInt16BE(26);
                      if (sWidth > 0 && sHeight > 0) {
                        codedWidth = sWidth;
                        codedHeight = sHeight;
                      }
                      const depth = sampleEntry.readUInt16BE(74);
                      if (depth >= 30) bitDepth = 10;
                      else if (depth === 24) bitDepth = 8;

                      // Parse child boxes inside video sample entry (hvcC, colr, dvcC/dvvC)
                      this.parseVideoSampleBoxes(
                        sampleEntry.subarray(78),
                        (c, d, dv) => {
                          if (c) colorInfo = c;
                          if (d) bitDepth = d;
                          if (dv) dolbyVisionInfo = dv;
                        },
                      );
                    }
                  } else if (handlerType === "soun") {
                    audioCodec = entryBox.type;
                    const sampleEntry = entryBox.payload;
                    if (sampleEntry.length >= 28) {
                      channelCount = sampleEntry.readUInt16BE(16);
                      sampleRate = sampleEntry.readUInt32BE(22) / 65536.0;
                      if (sampleRate < 1000)
                        sampleRate = sampleEntry.readUInt16BE(22);
                    }
                  }
                }
              }

              // Compute FPS from stts
              const stts = this.findChildBox(stbl, "stts");
              if (stts && stts.length >= 16) {
                const sampleCount = stts.readUInt32BE(8);
                const sampleDelta = stts.readUInt32BE(12);
                if (sampleDelta > 0 && trackDurationSec > 0) {
                  const calculatedFps = Math.round(
                    sampleCount / trackDurationSec,
                  );
                  if (calculatedFps > 0) fps = calculatedFps;
                }
              }
            }
          }
          mdiaOff += mSize;
        }
      }

      offset += size;
    }

    if (handlerType === "vide") {
      const isRotated90 = rotationDegrees === 90 || rotationDegrees === 270;
      const displayWidth = isRotated90 ? codedHeight : codedWidth;
      const displayHeight = isRotated90 ? codedWidth : codedHeight;
      const isPortrait = displayHeight > displayWidth;

      let hasSlowMotionEdits = false;
      if (editList && editList.length > 1) {
        hasSlowMotionEdits = editList.some((e) => e.mediaRate !== 1.0);
      }

      onVideoTrack({
        trackId,
        codec: videoCodec || "unknown",
        codedWidth,
        codedHeight,
        displayWidth,
        displayHeight,
        rotationDegrees,
        isPortrait,
        bitDepth,
        durationSeconds: trackDurationSec,
        fps,
        color: colorInfo,
        dolbyVision: dolbyVisionInfo,
        editList,
        hasSlowMotionEdits,
      });
    } else if (handlerType === "soun") {
      onAudioTrack({
        trackId,
        codec: audioCodec || "mp4a",
        channelCount,
        sampleRate,
        durationSeconds: trackDurationSec,
      });
    } else if (handlerType) {
      onExtraTrack({ trackId, handlerType });
    }
  }

  private parseEdts(buf: Buffer): EditListEntry[] | undefined {
    const elst = this.findChildBox(buf, "elst");
    if (!elst || elst.length < 8) return undefined;
    const version = elst[0];
    const entryCount = elst.readUInt32BE(4);
    const entries: EditListEntry[] = [];
    let off = 8;

    for (let i = 0; i < entryCount; i++) {
      if (version === 1) {
        if (off + 20 > elst.length) break;
        const dur = Number(elst.readBigUInt64BE(off));
        const time = Number(elst.readBigInt64BE(off + 8));
        const rate =
          elst.readInt16BE(off + 16) + elst.readUInt16BE(off + 18) / 65536.0;
        entries.push({ trackDuration: dur, mediaTime: time, mediaRate: rate });
        off += 20;
      } else {
        if (off + 12 > elst.length) break;
        const dur = elst.readUInt32BE(off);
        const time = elst.readInt32BE(off + 4);
        const rate =
          elst.readInt16BE(off + 8) + elst.readUInt16BE(off + 10) / 65536.0;
        entries.push({ trackDuration: dur, mediaTime: time, mediaRate: rate });
        off += 12;
      }
    }
    return entries;
  }

  private parseVideoSampleBoxes(
    buf: Buffer,
    cb: (c?: ColorInfo, depth?: number, dv?: DolbyVisionInfo) => void,
  ) {
    let off = 0;
    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off);
      const type = buf.toString("ascii", off + 4, off + 8);
      if (size < 8 || off + size > buf.length) break;
      const payload = buf.subarray(off + 8, off + size);

      if (type === "hvcC") {
        if (payload.length >= 18) {
          const bitDepthMinus8 = payload[17] & 0x07;
          cb(undefined, bitDepthMinus8 + 8, undefined);
        }
      } else if (type === "colr") {
        if (payload.length >= 4) {
          const colorType = payload.toString("ascii", 0, 4);
          if (colorType === "nclx" && payload.length >= 10) {
            const primaries = payload.readUInt16BE(4);
            const transfer = payload.readUInt16BE(6);
            const matrix = payload.readUInt16BE(8);
            const fullRange =
              payload.length >= 11 ? (payload[10] & 0x80) !== 0 : false;
            cb(
              resolveColorInfo("nclx", primaries, transfer, matrix, fullRange),
              undefined,
              undefined,
            );
          } else if (colorType === "nclc" && payload.length >= 10) {
            const primaries = payload.readUInt16BE(4);
            const transfer = payload.readUInt16BE(6);
            const matrix = payload.readUInt16BE(8);
            cb(
              resolveColorInfo("nclc", primaries, transfer, matrix, false),
              undefined,
              undefined,
            );
          }
        }
      } else if (type === "dvcC" || type === "dvvC") {
        if (payload.length >= 4) {
          const profile = (payload[2] >> 1) & 0x7f;
          const level = ((payload[2] & 0x01) << 5) | ((payload[3] >> 3) & 0x1f);
          const rpuPresent = (payload[3] & 0x04) !== 0;
          const elPresent = (payload[3] & 0x02) !== 0;
          const blPresent = (payload[3] & 0x01) !== 0;
          const blCompatId = payload.length >= 5 ? (payload[4] >> 4) & 0x0f : 0;
          cb(undefined, undefined, {
            boxType: type as "dvcC" | "dvvC",
            profile,
            level,
            rpuPresent,
            elPresent,
            blPresent,
            blCompatibilityId: blCompatId,
            description: `Dolby Vision Profile ${profile}.${blCompatId} (${blCompatId === 4 ? "HLG base-layer compatible" : "standard"})`,
          });
        }
      }

      off += size;
    }
  }

  private parseMetaBox(buf: Buffer, metaRecord: Record<string, string>) {
    // meta box often starts with 4 bytes version/flags (00 00 00 00)
    let off = buf.length > 4 && buf[0] === 0 ? 4 : 0;

    let hdlrType = "";
    const keys: string[] = [];

    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off);
      const type = buf.toString("ascii", off + 4, off + 8);
      if (size < 8 || off + size > buf.length) break;
      const payload = buf.subarray(off + 8, off + size);

      if (type === "hdlr") {
        if (payload.length >= 12) hdlrType = payload.toString("ascii", 8, 12);
      } else if (type === "keys") {
        if (payload.length >= 8) {
          const keyCount = payload.readUInt32BE(4);
          let kOff = 8;
          for (let i = 0; i < keyCount; i++) {
            if (kOff + 8 > payload.length) break;
            const kSize = payload.readUInt32BE(kOff);
            const kName = payload.toString("utf8", kOff + 8, kOff + kSize);
            keys.push(kName);
            kOff += kSize;
          }
        }
      } else if (type === "ilst") {
        this.parseIlst(payload, keys, metaRecord);
      }

      off += size;
    }
  }

  private parseUdtaBox(buf: Buffer, metaRecord: Record<string, string>) {
    let off = 0;
    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off);
      const type = buf.toString("ascii", off + 4, off + 8);
      if (size < 8 || off + size > buf.length) break;
      const payload = buf.subarray(off + 8, off + size);

      if (type === "meta") {
        this.parseMetaBox(payload, metaRecord);
      } else if (type.startsWith("©") || type === "xyz" || type === "loc") {
        const val = this.extractDataPayload(payload);
        metaRecord[type] = val;
      }
      off += size;
    }
  }

  private parseIlst(
    buf: Buffer,
    keys: string[],
    metaRecord: Record<string, string>,
  ) {
    let off = 0;
    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off);
      if (size < 8 || off + size > buf.length) break;

      const idxOrType = buf.readUInt32BE(off + 4);
      let keyName = "";
      if (idxOrType > 0 && idxOrType <= keys.length) {
        keyName = keys[idxOrType - 1];
      } else {
        keyName = buf.toString("ascii", off + 4, off + 8);
      }

      const itemPayload = buf.subarray(off + 8, off + size);
      const val = this.extractDataPayload(itemPayload);
      if (keyName && val) {
        metaRecord[keyName] = val;
      }

      off += size;
    }
  }

  private extractDataPayload(buf: Buffer): string {
    const dataBox = this.findChildBox(buf, "data");
    if (dataBox && dataBox.length >= 8) {
      // data box: 1 byte version, 3 bytes type, 4 bytes locale, followed by data
      return dataBox.subarray(8).toString("utf8");
    }
    // Fallback: search for printable ASCII/UTF-8
    return buf
      .toString("utf8")
      .replace(/[\x00-\x1f]/g, "")
      .trim();
  }

  private findChildBox(buf: Buffer, targetType: string): Buffer | null {
    let off = 0;
    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off);
      const type = buf.toString("ascii", off + 4, off + 8);
      if (size < 8 || off + size > buf.length) break;
      if (type === targetType) {
        return buf.subarray(off + 8, off + size);
      }
      off += size;
    }
    return null;
  }

  private readBoxFromBuffer(
    buf: Buffer,
    offset: number,
  ): { type: string; payload: Buffer } | null {
    if (offset + 8 > buf.length) return null;
    const size = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    if (size < 8 || offset + size > buf.length) return null;
    return { type, payload: buf.subarray(offset + 8, offset + size) };
  }
}

/**
 * Generates human-readable summary string for terminal output and reports.
 * Example output:
 * "HEVC 10-bit HLG, Dolby Vision profile 8.4 signalled, 4K 30 fps, portrait (rotated 90 degrees), AAC stereo, created 2026-10-12, has location, moov at end"
 */
export function formatSourceAnalysis(meta: ParsedVideoMetadata): string {
  const parts: string[] = [];

  const vt = meta.videoTrack;
  if (vt) {
    let codecStr = vt.codec.toUpperCase();
    if (vt.codec === "hvc1" || vt.codec === "hev1") codecStr = "HEVC";
    else if (vt.codec === "avc1") codecStr = "H.264";

    const depthStr = vt.bitDepth === 10 ? "10-bit" : "8-bit";
    const hdrStr = vt.color?.hdrType || "SDR";
    parts.push(`${codecStr} ${depthStr} ${hdrStr}`);

    if (vt.dolbyVision) {
      parts.push(
        `Dolby Vision profile ${vt.dolbyVision.profile}.${vt.dolbyVision.blCompatibilityId} signalled`,
      );
    }

    const resStr =
      Math.max(vt.displayWidth, vt.displayHeight) >= 3800
        ? "4K"
        : Math.max(vt.displayWidth, vt.displayHeight) >= 1900
          ? "1080p"
          : `${vt.displayWidth}x${vt.displayHeight}`;
    parts.push(`${resStr} ${vt.fps} fps`);

    if (vt.rotationDegrees !== 0) {
      parts.push(`portrait (rotated ${vt.rotationDegrees} degrees)`);
    } else if (vt.isPortrait) {
      parts.push("portrait");
    } else {
      parts.push("landscape");
    }

    if (vt.hasSlowMotionEdits) {
      parts.push("slow-motion edit list");
    }
  } else {
    parts.push("No video track");
  }

  const at = meta.audioTrack;
  if (at) {
    const chStr =
      at.channelCount === 2
        ? "stereo"
        : at.channelCount === 1
          ? "mono"
          : `${at.channelCount}ch`;
    parts.push(`AAC ${chStr}`);
  } else {
    parts.push("no audio");
  }

  if (meta.creationTime) {
    parts.push(`created ${meta.creationTime.toISOString().split("T")[0]}`);
  }

  if (meta.hasLocation) {
    parts.push("has location");
  }

  parts.push(meta.faststart ? "faststart (moov at start)" : "moov at end");

  return parts.join(", ");
}

/**
 * Standalone CLI entry point for testing parser against any video file
 */
if (process.argv[1]?.endsWith("mp4_box_parser.ts")) {
  const targetFile = process.argv[2];
  if (!targetFile) {
    console.error(
      "Usage: npx tsx scripts/mp4_box_parser.ts <file.mov|file.mp4>",
    );
    process.exit(1);
  }
  const parser = new Mp4BoxParser(targetFile);
  try {
    const meta = parser.parse();
    console.log("\n--- MP4 Box Parser Analysis ---");
    console.log(formatSourceAnalysis(meta));
    console.log("\nDetailed Metadata:", JSON.stringify(meta, null, 2));
  } finally {
    parser.close();
  }
}
