/**
 * Lightweight, zero-dependency client-side EXIF parser.
 * Reads camera make, model, lens, ISO, aperture, exposure time, and focal length
 * from JPEG APP1 header buffer.
 */

export interface ExifData {
  make?: string;
  model?: string;
  lensModel?: string;
  iso?: number;
  fNumber?: number;
  exposureTime?: string;
  focalLength?: number;
  dateTimeOriginal?: string;
  latitude?: number;
  longitude?: number;
  altitude?: number;
}

export function parseExifFromBuffer(
  buffer: ArrayBuffer | Uint8Array,
): ExifData | null {
  try {
    const bytes =
      buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 32) return null;

    // Check for JPEG SOI (0xFF, 0xD8)
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return null;
    }

    let offset = 2;
    const maxOffset = Math.min(bytes.length, 128 * 1024); // APP1 is within first 128KB

    while (offset < maxOffset - 4) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }

      const marker = bytes[offset + 1];

      // Stop scanning at Start of Scan (SOS) or End of Image (EOI)
      if (marker === 0xda || marker === 0xd9) break;

      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (length < 2) break;

      // APP1 Marker (0xFF, 0xE1)
      if (marker === 0xe1) {
        const exifHeader = String.fromCharCode(
          bytes[offset + 4],
          bytes[offset + 5],
          bytes[offset + 6],
          bytes[offset + 7],
        );

        if (
          exifHeader === "Exif" &&
          bytes[offset + 8] === 0 &&
          bytes[offset + 9] === 0
        ) {
          const tiffStart = offset + 10;
          return parseTiffHeader(bytes, tiffStart);
        }
      }

      offset += 2 + length;
    }

    return null;
  } catch {
    return null;
  }
}

function parseTiffHeader(
  bytes: Uint8Array,
  tiffStart: number,
): ExifData | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset + tiffStart);
    if (view.byteLength < 8) return null;

    const byteOrder = String.fromCharCode(view.getUint8(0), view.getUint8(1));
    const isLE = byteOrder === "II";
    if (!isLE && byteOrder !== "MM") return null;

    const magic = view.getUint16(2, isLE);
    if (magic !== 0x002a) return null;

    const firstIfdOffset = view.getUint32(4, isLE);
    if (firstIfdOffset >= view.byteLength) return null;

    const result: ExifData = {};
    let exifSubIfdOffset: number | null = null;
    let gpsSubIfdOffset: number | null = null;

    // Parse IFD0
    const parseIfd = (ifdOffset: number, isSubIfd = false) => {
      if (ifdOffset + 2 > view.byteLength) return;
      const entryCount = view.getUint16(ifdOffset, isLE);
      let curOffset = ifdOffset + 2;

      for (
        let i = 0;
        i < entryCount && curOffset + 12 <= view.byteLength;
        i++, curOffset += 12
      ) {
        const tag = view.getUint16(curOffset, isLE);
        const type = view.getUint16(curOffset + 2, isLE);
        const count = view.getUint32(curOffset + 4, isLE);
        const valOffset = view.getUint32(curOffset + 8, isLE);

        const readString = (): string => {
          if (count <= 4) {
            let str = "";
            for (let c = 0; c < count; c++) {
              const ch = view.getUint8(curOffset + 8 + c);
              if (ch === 0) break;
              str += String.fromCharCode(ch);
            }
            return str.trim();
          }
          if (valOffset + count > view.byteLength) return "";
          let str = "";
          for (let c = 0; c < count; c++) {
            const ch = view.getUint8(valOffset + c);
            if (ch === 0) break;
            str += String.fromCharCode(ch);
          }
          return str.trim();
        };

        const readRational = (): number | null => {
          if (valOffset + 8 > view.byteLength) return null;
          const num = view.getUint32(valOffset, isLE);
          const den = view.getUint32(valOffset + 4, isLE);
          if (den === 0) return null;
          return num / den;
        };

        const readShort = (): number => {
          return view.getUint16(curOffset + 8, isLE);
        };

        if (!isSubIfd) {
          // IFD0 Tags
          if (tag === 0x010f) result.make = readString();
          else if (tag === 0x0110) result.model = readString();
          else if (tag === 0x8769) exifSubIfdOffset = valOffset;
          else if (tag === 0x8825) gpsSubIfdOffset = valOffset;
        } else {
          // Exif Sub-IFD Tags
          if (tag === 0x829d) {
            // F-Number
            const val = readRational();
            if (val !== null) result.fNumber = Math.round(val * 10) / 10;
          } else if (tag === 0x829a) {
            // Exposure Time
            if (valOffset + 8 <= view.byteLength) {
              const num = view.getUint32(valOffset, isLE);
              const den = view.getUint32(valOffset + 4, isLE);
              if (num > 0 && den > 0) {
                if (num === 1) result.exposureTime = `1/${den}s`;
                else if (den === 1) result.exposureTime = `${num}s`;
                else if (num < den)
                  result.exposureTime = `1/${Math.round(den / num)}s`;
                else result.exposureTime = `${(num / den).toFixed(1)}s`;
              }
            }
          } else if (tag === 0x8827) {
            // ISO
            result.iso = readShort();
          } else if (tag === 0x920a) {
            // Focal Length
            const val = readRational();
            if (val !== null) result.focalLength = Math.round(val * 10) / 10;
          } else if (tag === 0xa434) {
            // Lens Model
            result.lensModel = readString();
          } else if (tag === 0x9003) {
            // Date Time Original
            result.dateTimeOriginal = readString();
          }
        }
      }
    };

    const parseGpsIfd = (ifdOffset: number) => {
      if (ifdOffset + 2 > view.byteLength) return;
      const entryCount = view.getUint16(ifdOffset, isLE);
      let curOffset = ifdOffset + 2;

      let latRef = "N";
      let lonRef = "E";
      let rawLat: number | null = null;
      let rawLon: number | null = null;
      let altRef = 0;
      let rawAlt: number | null = null;

      const readGpsCoordinate = (coordOffset: number): number | null => {
        if (coordOffset + 24 > view.byteLength) return null;
        const degNum = view.getUint32(coordOffset, isLE);
        const degDen = view.getUint32(coordOffset + 4, isLE);
        const minNum = view.getUint32(coordOffset + 8, isLE);
        const minDen = view.getUint32(coordOffset + 12, isLE);
        const secNum = view.getUint32(coordOffset + 16, isLE);
        const secDen = view.getUint32(coordOffset + 20, isLE);

        if (degDen === 0 || minDen === 0 || secDen === 0) return null;
        const deg = degNum / degDen;
        const min = minNum / minDen;
        const sec = secNum / secDen;
        return deg + min / 60 + sec / 3600;
      };

      for (
        let i = 0;
        i < entryCount && curOffset + 12 <= view.byteLength;
        i++, curOffset += 12
      ) {
        const tag = view.getUint16(curOffset, isLE);
        const valOffset = view.getUint32(curOffset + 8, isLE);

        if (tag === 0x0001) {
          // GPSLatitudeRef ('N' or 'S')
          const ch = String.fromCharCode(
            view.getUint8(curOffset + 8),
          ).toUpperCase();
          if (ch === "N" || ch === "S") latRef = ch;
        } else if (tag === 0x0002) {
          // GPSLatitude
          rawLat = readGpsCoordinate(valOffset);
        } else if (tag === 0x0003) {
          // GPSLongitudeRef ('E' or 'W')
          const ch = String.fromCharCode(
            view.getUint8(curOffset + 8),
          ).toUpperCase();
          if (ch === "E" || ch === "W") lonRef = ch;
        } else if (tag === 0x0004) {
          // GPSLongitude
          rawLon = readGpsCoordinate(valOffset);
        } else if (tag === 0x0005) {
          // GPSAltitudeRef (0 = above sea level, 1 = below sea level)
          altRef = view.getUint8(curOffset + 8);
        } else if (tag === 0x0006) {
          // GPSAltitude
          if (valOffset + 8 <= view.byteLength) {
            const num = view.getUint32(valOffset, isLE);
            const den = view.getUint32(valOffset + 4, isLE);
            if (den !== 0) {
              rawAlt = num / den;
            }
          }
        }
      }

      if (rawLat !== null) {
        const sign = latRef === "S" ? -1 : 1;
        result.latitude = Math.round(rawLat * sign * 1000000) / 1000000;
      }
      if (rawLon !== null) {
        const sign = lonRef === "W" ? -1 : 1;
        result.longitude = Math.round(rawLon * sign * 1000000) / 1000000;
      }
      if (rawAlt !== null) {
        const sign = altRef === 1 ? -1 : 1;
        result.altitude = Math.round(rawAlt * sign * 10) / 10;
      }
    };

    parseIfd(firstIfdOffset, false);
    if (exifSubIfdOffset !== null && exifSubIfdOffset < view.byteLength) {
      parseIfd(exifSubIfdOffset, true);
    }
    if (gpsSubIfdOffset !== null && gpsSubIfdOffset < view.byteLength) {
      parseGpsIfd(gpsSubIfdOffset);
    }

    return Object.keys(result).length > 0 ? result : null;
  } catch {
    return null;
  }
}
