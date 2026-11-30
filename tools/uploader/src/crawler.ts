import * as fs from "node:fs";
import * as path from "node:path";
import { FileEntry } from "./types";

const JUNK_FILE_PATTERNS = [
  {
    test: (name: string) => name === ".DS_Store",
    reason: "macOS metadata file (.DS_Store)",
  },
  {
    test: (name: string) => name === "Thumbs.db",
    reason: "Windows thumbnail database (Thumbs.db)",
  },
  {
    test: (name: string) => name === "desktop.ini",
    reason: "Windows folder config (desktop.ini)",
  },
  {
    test: (name: string) => name.startsWith("._"),
    reason: "AppleDouble resource fork (._*)",
  },
  {
    test: (name: string) => name === ".git" || name.startsWith(".git/"),
    reason: "Git version control directory",
  },
  {
    test: (name: string) => name === ".Trash" || name.startsWith(".Trash/"),
    reason: "macOS Trash folder",
  },
  {
    test: (name: string) => name.startsWith(".televault"),
    reason: "TeleVault state / internal metadata",
  },
  {
    test: (name: string) => /^televault-upload-report-.*\.csv$/i.test(name),
    reason: "TeleVault generated upload report CSV",
  },
];

export function isJunkFile(name: string): boolean {
  return JUNK_FILE_PATTERNS.some((rule) => rule.test(name));
}

export interface CrawlResult {
  folders: FileEntry[];
  files: FileEntry[];
  ignored: FileEntry[];
  totalSizeBytes: number;
}

export function crawlDirectory(rootFolder: string): CrawlResult {
  const rootResolved = path.resolve(rootFolder);
  if (!fs.existsSync(rootResolved)) {
    throw new Error(`Directory does not exist: ${rootFolder}`);
  }

  const stat = fs.statSync(rootResolved);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${rootFolder}`);
  }

  const folders: FileEntry[] = [];
  const files: FileEntry[] = [];
  const ignored: FileEntry[] = [];
  let totalSizeBytes = 0;
  const visitedRealDirs = new Set<string>([fs.realpathSync(rootResolved)]);

  // Map to store directory path relative to root -> folder item ID
  // Root directory has parentId = null
  function scan(
    currentDir: string,
    currentRelative: string,
    _parentRelative: string | null,
  ) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const entryName = entry.name;
      const entryRelative = currentRelative
        ? `${currentRelative}/${entryName}`
        : entryName;
      const fullPath = path.join(currentDir, entryName);

      // Check junk filter
      const junkRule = JUNK_FILE_PATTERNS.find((rule) => rule.test(entryName));
      if (junkRule) {
        ignored.push({
          absolutePath: fullPath,
          relativePath: entryRelative,
          fileName: entryName,
          size: 0,
          mtimeMs: 0,
          isFolder: entry.isDirectory(),
          parentId: currentRelative || null,
          status: "ignored",
          ignoredReason: junkRule.reason,
        });
        continue;
      }

      try {
        const fileStat = fs.statSync(fullPath);

        if (fileStat.isDirectory()) {
          const realDir = fs.realpathSync(fullPath);
          if (visitedRealDirs.has(realDir)) continue;
          visitedRealDirs.add(realDir);
          const folderEntry: FileEntry = {
            absolutePath: fullPath,
            relativePath: entryRelative,
            fileName: entryName,
            size: 0,
            mtimeMs: fileStat.mtimeMs,
            isFolder: true,
            parentId: currentRelative || null,
            status: "pending",
          };
          folders.push(folderEntry);

          // Recursively scan subfolder
          scan(fullPath, entryRelative, currentRelative || null);
        } else if (fileStat.isFile()) {
          const fileEntry: FileEntry = {
            absolutePath: fullPath,
            relativePath: entryRelative,
            fileName: entryName,
            size: fileStat.size,
            mtimeMs: fileStat.mtimeMs,
            isFolder: false,
            parentId: currentRelative || null,
            status: "pending",
          };
          files.push(fileEntry);
          totalSizeBytes += fileStat.size;
        }
      } catch (err: any) {
        ignored.push({
          absolutePath: fullPath,
          relativePath: entryRelative,
          fileName: entryName,
          size: 0,
          mtimeMs: 0,
          isFolder: false,
          parentId: currentRelative || null,
          status: "ignored",
          ignoredReason: `Unreadable file: ${err.message || String(err)}`,
        });
      }
    }
  }

  scan(rootResolved, "", null);

  return {
    folders,
    files,
    ignored,
    totalSizeBytes,
  };
}
