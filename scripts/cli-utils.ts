import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Parses a .dev.vars / .env style file ignoring blank lines and `#` comments.
 */
export function readDevVarsFile(
  filePath = path.join(process.cwd(), ".dev.vars"),
): Record<string, string> {
  const vars: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return vars;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) vars[key] = val;
  }
  return vars;
}

/**
 * Checks whether the current ESM module is the direct CLI entrypoint (symlink & space safe).
 */
export function isDirectCliEntry(metaUrl: string): boolean {
  const entry = process.argv?.[1];
  if (!entry) return false;
  try {
    return metaUrl === pathToFileURL(fs.realpathSync(path.resolve(entry))).href;
  } catch {
    return metaUrl === pathToFileURL(path.resolve(entry)).href;
  }
}

/**
 * Extracts a CLI flag value supporting both `--flag value` and `--flag=value`.
 */
export function getCliFlagValue(
  argv: string[],
  flag: string,
): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === flag && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      return argv[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}
