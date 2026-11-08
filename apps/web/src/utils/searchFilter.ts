import { ItemManifest } from "@televault/crypto";
import { getFileTypeMeta } from "./fileType";

/**
 * Parses size strings like "10mb", "500kb", "1.5gb", "100b" into bytes.
 */
function parseBytesString(sizeStr: string): number | null {
  const match = sizeStr
    .trim()
    .toLowerCase()
    .match(/^([\d.]+)\s*(b|kb|mb|gb|tb)?$/);
  if (!match) return null;
  const num = parseFloat(match[1]);
  if (isNaN(num)) return null;
  const unit = match[2] || "b";
  switch (unit) {
    case "b":
      return Math.round(num);
    case "kb":
      return Math.round(num * 1024);
    case "mb":
      return Math.round(num * 1024 * 1024);
    case "gb":
      return Math.round(num * 1024 * 1024 * 1024);
    case "tb":
      return Math.round(num * 1024 * 1024 * 1024 * 1024);
    default:
      return null;
  }
}

/**
 * Evaluates whether an ItemManifest matches a user search query,
 * supporting both free-text search and power search tokens:
 * - is:starred / is:star / is:fav
 * - is:image / is:photo / is:video / is:pdf / is:doc / is:audio / is:archive / is:folder / is:file
 * - is:duplicate / is:dup (flags duplicates or copy suffixes)
 * - is:live (Apple Live Photos)
 * - ext:<extension> (e.g. ext:pdf, ext:png, ext:mp4)
 * - rating:<number> or rating:>=<number> or rating:<number>+
 * - size:><bytes> or size:<<bytes> (e.g. size:>10mb, size:<1mb)
 * - year:<yyyy> or date:<yyyy-mm-dd>
 */
export function matchItemSearch(
  item: ItemManifest,
  rawQuery: string,
  options?: { duplicateIds?: Set<string> | string[] },
): boolean {
  const query = rawQuery.trim();
  if (!query) return true;

  // Split query by spaces, keeping potential quoted phrases
  const tokens = query.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];

  const meta = getFileTypeMeta(item.mime, item.kind, item.name);
  const itemNameLower = item.name.toLowerCase();

  for (const token of tokens) {
    const raw = token
      .replace(/^["']|["']$/g, "")
      .trim()
      .toLowerCase();
    if (!raw) continue;

    // 1. is:<directive>
    if (raw.startsWith("is:")) {
      const directive = raw.slice(3);
      if (
        directive === "starred" ||
        directive === "star" ||
        directive === "fav" ||
        directive === "favorite"
      ) {
        if (
          !item.starred &&
          !item.favorite &&
          (!item.rating || item.rating <= 0)
        ) {
          return false;
        }
      } else if (directive === "folder") {
        if (item.kind !== "folder") return false;
      } else if (directive === "file") {
        if (item.kind === "folder") return false;
      } else if (directive === "image" || directive === "photo") {
        if (meta.category !== "image") return false;
      } else if (directive === "video") {
        if (meta.category !== "video") return false;
      } else if (directive === "pdf") {
        if (meta.category !== "pdf") return false;
      } else if (directive === "doc" || directive === "document") {
        if (meta.category !== "doc") return false;
      } else if (directive === "audio") {
        if (meta.category !== "audio") return false;
      } else if (directive === "archive" || directive === "zip") {
        if (meta.category !== "archive") return false;
      } else if (directive === "live" || directive === "livephoto") {
        const isMov =
          /\.mov$/i.test(item.name) || item.mime === "video/quicktime";
        const isShortMov =
          isMov && (!item.durationMs || item.durationMs <= 4500);
        const hasLiveName = /(?:img_\d+|img_e\d+)/i.test(item.name);
        if (!isShortMov && !hasLiveName) return false;
      } else if (directive === "heic") {
        if (!/\.(heic|heif)$/i.test(item.name)) return false;
      } else if (directive === "raw" || directive === "dng") {
        if (!/\.(dng|raw|cr2|nef|arw|tiff?)$/i.test(item.name)) return false;
      } else if (directive === "duplicate" || directive === "dup") {
        if (options?.duplicateIds) {
          const dupSet =
            options.duplicateIds instanceof Set
              ? options.duplicateIds
              : new Set(options.duplicateIds);
          if (!dupSet.has(item.id)) return false;
        } else {
          const isCopy =
            /\s*\(\d+\)\.[^.]+$/i.test(item.name) ||
            /\s*-\s*copy\.[^.]+$/i.test(item.name);
          if (!isCopy) return false;
        }
      }
      continue;
    }

    // 2. year:<yyyy> or date:<yyyy-mm-dd>
    if (raw.startsWith("year:") || raw.startsWith("date:")) {
      const val = raw.slice(raw.indexOf(":") + 1).trim();
      const itemDate = item.takenAt || item.uploadedAt || "";
      if (!itemDate.startsWith(val)) return false;
      continue;
    }

    // 2. ext:<extension>
    if (raw.startsWith("ext:") || raw.startsWith("type:")) {
      const ext = raw.slice(raw.indexOf(":") + 1).replace(/^\./, "");
      if (ext === "folder") {
        if (item.kind !== "folder") return false;
        continue;
      }
      if (item.kind === "folder") return false;
      const fileExt = itemNameLower.split(".").pop();
      if (fileExt !== ext && !meta.category.toLowerCase().includes(ext)) {
        return false;
      }
      continue;
    }

    // 3. rating:<directive>
    if (raw.startsWith("rating:")) {
      const val = raw.slice(7);
      const itemRating = item.rating || 0;
      if (val.startsWith(">=") || val.endsWith("+")) {
        const min = parseInt(val.replace(/[>=+]/g, ""), 10);
        if (isNaN(min) || itemRating < min) return false;
      } else {
        const exact = parseInt(val, 10);
        if (isNaN(exact) || itemRating !== exact) return false;
      }
      continue;
    }

    // 4. size:><val> or size:<<val>
    if (raw.startsWith("size:")) {
      const expr = raw.slice(5);
      if (expr.startsWith(">")) {
        const target = parseBytesString(expr.slice(1));
        if (
          target !== null &&
          (item.kind === "folder" || item.size <= target)
        ) {
          return false;
        }
      } else if (expr.startsWith("<")) {
        const target = parseBytesString(expr.slice(1));
        if (
          target !== null &&
          (item.kind === "folder" || item.size >= target)
        ) {
          return false;
        }
      }
      continue;
    }

    // 5. Normal text matching against file name
    if (!itemNameLower.includes(raw)) {
      return false;
    }
  }

  return true;
}
