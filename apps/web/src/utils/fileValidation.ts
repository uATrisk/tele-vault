// File validation, junk filtering, Unicode normalization, and fingerprinting (Section 8)

export interface JunkFilterResult {
  isJunk: boolean;
  reason?: string;
}

/**
 * Section 8 Junk filter:
 * By default ignore only:
 * - .DS_Store
 * - Thumbs.db
 * - desktop.ini
 * - AppleDouble files: ._*
 *
 * Everything else, including .nomedia, dotfiles, sidecars (.xmp, .json, .aae, .srt, .mov),
 * is uploaded.
 */
export function checkJunkFile(
  fileName: string,
  filterEnabled = true,
): JunkFilterResult {
  if (!filterEnabled) {
    return { isJunk: false };
  }

  const base = fileName.split("/").pop() || fileName;

  if (base === ".DS_Store") {
    return { isJunk: true, reason: "macOS system file (.DS_Store)" };
  }
  if (base.toLowerCase() === "thumbs.db") {
    return { isJunk: true, reason: "Windows thumbnail cache (Thumbs.db)" };
  }
  if (base.toLowerCase() === "desktop.ini") {
    return {
      isJunk: true,
      reason: "Windows folder configuration (desktop.ini)",
    };
  }
  if (base.startsWith("._")) {
    return { isJunk: true, reason: "macOS AppleDouble metadata (._*)" };
  }

  return { isJunk: false };
}

/**
 * Unicode Normalization (macOS NFD vs NFC):
 * Keeps original name intact; provides normalized string for comparison.
 */
export function normalizeForComparison(name: string): string {
  return name.normalize("NFC");
}

export function areNamesEquivalent(a: string, b: string): boolean {
  return normalizeForComparison(a) === normalizeForComparison(b);
}

/**
 * Creates a fast 1 MiB fingerprint of a file for resume matching.
 * Reads first min(file.size, 1 MiB) and combines with size and lastModified.
 */
export async function calculateFirstMibFingerprint(
  file: File,
  hasher: (buf: Uint8Array) => string,
): Promise<string> {
  const sliceSize = Math.min(file.size, 1024 * 1024);
  const slice = await file.slice(0, sliceSize).arrayBuffer();
  const sliceHash = hasher(new Uint8Array(slice));
  return `${file.size}:${file.lastModified}:${sliceHash}`;
}
