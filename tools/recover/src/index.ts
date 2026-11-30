#!/usr/bin/env node
// Standalone Off-Grid TeleVault Recovery CLI (Section 7.1 - Invariant I6)
// Zero dependencies on Website, Worker, or Cloudflare D1.

import * as fs from "node:fs";
import * as path from "node:path";
import {
  unpackSnapshotPart,
  unlockVaultWithPassphrase,
  unlockVaultRecovery,
  deriveSubkey,
  decryptManifest,
  decryptChunk,
  hexToBytes,
  bytesToHex,
  createIncrementalSha256,
  ItemManifest,
} from "@televault/crypto";

export interface RecoverOptions {
  botToken?: string;
  chatId?: string;
  passphrase?: string;
  recoveryKey?: string;
  backupFile?: string;
  exportDir?: string;
  outputDir?: string;
  apiBase?: string;
  concurrency?: number;
}

export function parseArgs(argv: string[]): RecoverOptions {
  const options: RecoverOptions = {};
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bot-token" && argv[i + 1]) options.botToken = argv[++i];
    else if (arg === "--chat-id" && argv[i + 1]) options.chatId = argv[++i];
    else if (arg === "--passphrase" && argv[i + 1])
      options.passphrase = argv[++i];
    else if (arg === "--recovery-key" && argv[i + 1])
      options.recoveryKey = argv[++i];
    else if (arg === "--backup-file" && argv[i + 1])
      options.backupFile = argv[++i];
    else if (arg === "--export-dir" && argv[i + 1])
      options.exportDir = argv[++i];
    else if (arg === "--output-dir" && argv[i + 1])
      options.outputDir = argv[++i];
    else if (arg === "--api-base" && argv[i + 1]) options.apiBase = argv[++i];
    else if (arg === "--concurrency" && argv[i + 1])
      options.concurrency = parseInt(argv[++i], 10);
  }
  return options;
}

class TelegramDirectClient {
  private botToken: string;
  private apiBase: string;

  constructor(botToken: string, apiBase = "https://api.telegram.org") {
    this.botToken = botToken;
    this.apiBase = apiBase.replace(/\/+$/, "");
  }

  private async request(method: string, body?: any): Promise<any> {
    const url = `${this.apiBase}/bot${this.botToken}/${method}`;
    let retries = 0;

    while (retries < 5) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (res.status === 429) {
        const data = await res.json().catch(() => ({}));
        const retryAfter = data?.parameters?.retry_after || 5;
        await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
        retries++;
        continue;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(
          data.description || `Telegram API ${method} failed (${res.status})`,
        );
      }
      return data.result;
    }
    throw new Error(`Telegram API ${method} failed after max retries`);
  }

  public async getPinnedMessage(chatId: string): Promise<any> {
    const chat = await this.request("getChat", { chat_id: chatId });
    if (!chat.pinned_message) {
      throw new Error("No pinned message found in channel");
    }
    return chat.pinned_message;
  }

  public async getFileBuffer(fileId: string): Promise<Uint8Array> {
    const fileInfo = await this.request("getFile", { file_id: fileId });
    const fileUrl = `${this.apiBase}/file/bot${this.botToken}/${fileInfo.file_path}`;

    let retries = 0;
    while (retries < 5) {
      const res = await fetch(fileUrl);
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 5000));
        retries++;
        continue;
      }
      if (!res.ok) {
        throw new Error(`File download failed: HTTP ${res.status}`);
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    }
    throw new Error("File download failed after max retries");
  }
}

export async function runRecovery(opts: RecoverOptions = {}) {
  console.log("==================================================");
  console.log("   TeleVault Independent Recovery Tool (I6)       ");
  console.log("   Offline / Direct Telegram Channel Restorer     ");
  console.log("==================================================\n");

  const botToken = opts.botToken || process.env.TELEGRAM_BOT_TOKEN;
  const chatId = opts.chatId || process.env.TELEGRAM_CHAT_ID;
  const passphrase = opts.passphrase || process.env.PASSPHRASE;
  const recoveryKey = opts.recoveryKey || process.env.RECOVERY_KEY;
  const backupFile = opts.backupFile;
  const exportDir = opts.exportDir;
  const outputDir = path.resolve(opts.outputDir || "./recovered-vault");
  const apiBase =
    opts.apiBase || process.env.TELEGRAM_API_BASE || "https://api.telegram.org";

  if (!passphrase && !recoveryKey) {
    throw new Error(
      "Either --passphrase or --recovery-key is required to unlock vault",
    );
  }

  fs.mkdirSync(outputDir, { recursive: true });

  let snapshotBytes: Uint8Array;
  let tgClient: TelegramDirectClient | null = null;
  let exportMessageFileMap = new Map<number, string>();

  // 1. Obtain Snapshot Bytes
  if (backupFile) {
    console.log(`Reading local recovery file from: ${backupFile}...`);
    if (!fs.existsSync(backupFile)) {
      throw new Error(`Backup file not found: ${backupFile}`);
    }
    snapshotBytes = new Uint8Array(fs.readFileSync(backupFile));
    if (botToken) {
      console.log(
        `Connecting directly to Telegram Bot API for downloading chunks...`,
      );
      tgClient = new TelegramDirectClient(botToken, apiBase);
    }
  } else if (exportDir) {
    console.log(
      `Reading from Telegram Desktop Export directory: ${exportDir}...`,
    );
    const resultJsonPath = path.join(exportDir, "result.json");
    if (!fs.existsSync(resultJsonPath)) {
      throw new Error(
        `result.json not found in export directory: ${exportDir}`,
      );
    }
    const exportData = JSON.parse(fs.readFileSync(resultJsonPath, "utf8"));
    const messages = exportData.messages || [];

    // Build messageId -> local file path map
    for (const msg of messages) {
      const relFile = msg.file || msg.photo;
      if (msg.id && relFile) {
        exportMessageFileMap.set(msg.id, path.join(exportDir, relFile));
      }
    }

    // Look for snapshot part among messages (pick latest if multiple exist)
    let foundPartPath: string | null = null;
    for (const msg of messages) {
      if (msg.file && exportMessageFileMap.has(msg.id)) {
        const filePath = exportMessageFileMap.get(msg.id)!;
        if (fs.existsSync(filePath)) {
          const headerProbe = Buffer.alloc(8);
          const fd = fs.openSync(filePath, "r");
          try {
            fs.readSync(fd, headerProbe, 0, 8, 0);
          } finally {
            fs.closeSync(fd);
          }
          if (headerProbe.toString("utf8") === "TV1SNAP\0") {
            foundPartPath = filePath;
          }
        }
      }
    }

    if (!foundPartPath) {
      throw new Error(
        "Could not find snapshot part in Telegram export messages",
      );
    }
    snapshotBytes = new Uint8Array(fs.readFileSync(foundPartPath));
  } else {
    if (!botToken || !chatId) {
      throw new Error(
        "Missing credentials: Provide either --backup-file, --export-dir, or --bot-token and --chat-id",
      );
    }
    console.log(
      `Connecting directly to Telegram Bot API for channel ${chatId}...`,
    );
    tgClient = new TelegramDirectClient(botToken, apiBase);
    const pinned = await tgClient.getPinnedMessage(chatId);
    if (!pinned.document?.file_id) {
      throw new Error("Pinned message does not contain a snapshot document");
    }
    console.log(
      "Downloading latest pinned snapshot container from Telegram...",
    );
    snapshotBytes = await tgClient.getFileBuffer(pinned.document.file_id);
  }

  // 2. Unpack Snapshot (supports binary TV1SNAP\0, multi-part JSON head, or v2 JSON container)
  console.log("Unpacking snapshot part container...");
  let unpacked: ReturnType<typeof unpackSnapshotPart>;
  if (snapshotBytes[0] === 0x7b /* '{' */) {
    const headJson = JSON.parse(new TextDecoder().decode(snapshotBytes));
    if (Array.isArray(headJson.parts) && headJson.parts.length > 0 && tgClient) {
      const mergedItems = new Map<string, ReturnType<typeof unpackSnapshotPart>["items"][number]>();
      let partVaultHeader = headJson.vaultHeader;
      for (const part of headJson.parts) {
        console.log(
          `Snapshot head references part fileId ${part.fileId}, downloading...`,
        );
        const partBytes = await tgClient.getFileBuffer(part.fileId);
        const partUnpacked = unpackSnapshotPart(partBytes);
        partVaultHeader = partUnpacked.vaultHeader;
        for (const item of partUnpacked.items) {
          const prev = mergedItems.get(item.id);
          if (!prev || item.rev >= prev.rev) {
            mergedItems.set(item.id, item);
          }
        }
      }
      unpacked = {
        vaultHeader: partVaultHeader,
        items: Array.from(mergedItems.values()),
      };
    } else if (
      headJson.version === 2 &&
      headJson.vaultHeader &&
      Array.isArray(headJson.items)
    ) {
      unpacked = {
        vaultHeader: headJson.vaultHeader,
        items: headJson.items.map((it: any) => ({
          id: it.id,
          seq: it.seq,
          rev: it.rev,
          manifestBlob: new TextEncoder().encode(it.manifest),
        })),
      };
    } else {
      throw new Error(
        "Snapshot JSON head does not contain downloadable parts or v2 items",
      );
    }
  } else {
    unpacked = unpackSnapshotPart(snapshotBytes);
  }
  const vaultHeader = unpacked.vaultHeader;

  // 3. Unlock Master Key
  console.log("Unlocking vault keys...");
  let masterKey: CryptoKey;
  if (passphrase) {
    masterKey = await unlockVaultWithPassphrase(vaultHeader, passphrase);
  } else {
    masterKey = await unlockVaultRecovery(vaultHeader, recoveryKey!);
  }

  const manifestKey = await deriveSubkey(masterKey, "manifest");

  // 4. Decrypt Manifests
  console.log(`Decrypting ${unpacked.items.length} item manifests...`);
  const manifests: ItemManifest[] = [];
  for (const itemRecord of unpacked.items) {
    let manifestBytes = itemRecord.manifestBlob;
    // Handle hex-encoded manifestBlob gracefully (must be full even-length hex >= 56 chars)
    if (manifestBytes.length >= 56) {
      const decodedText = new TextDecoder().decode(manifestBytes).trim();
      if (decodedText.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(decodedText)) {
        manifestBytes = hexToBytes(decodedText);
      }
    }
    const manifest = await decryptManifest(
      manifestKey,
      hexToBytes(itemRecord.id),
      itemRecord.rev,
      manifestBytes,
    );
    manifests.push(manifest);
  }

  // 5. Build Folder Hierarchy
  const idToFolder = new Map<string, ItemManifest>();
  for (const m of manifests) {
    if (m.kind === "folder") {
      idToFolder.set(m.id, m);
    }
  }

  function getFolderPath(
    parentId: string | null | undefined,
    visited = new Set<string>(),
  ): string {
    if (!parentId || !idToFolder.has(parentId) || visited.has(parentId)) return "";
    visited.add(parentId);
    const folder = idToFolder.get(parentId)!;
    const safeFolderName = path.basename(folder.name.replace(/\\/g, "/")) || "folder";
    const parentPath = getFolderPath(folder.parentId, visited);
    return parentPath ? path.join(parentPath, safeFolderName) : safeFolderName;
  }

  // 6. Restore Folders and Files
  console.log(`\nRestoring files to: ${outputDir}...`);
  let restoredCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let totalBytes = 0;
  const failures: Array<{ name: string; error: string }> = [];

  // Create all non-trashed folders first (trashed folders created on demand inside _trash)
  for (const m of manifests) {
    if (m.kind === "folder") {
      const relPath = getFolderPath(m.id);
      const baseRel = m.trashed ? path.join("_trash", relPath) : relPath;
      const fullPath = path.resolve(outputDir, baseRel);
      if (fullPath.startsWith(path.resolve(outputDir))) {
        fs.mkdirSync(fullPath, { recursive: true });
      }
    }
  }

  // Restore active files first, then trashed files into _trash/; disambiguate colliding paths
  const fileManifests = manifests
    .filter((m) => m.kind !== "folder")
    .sort((a, b) => Number(Boolean(a.trashed)) - Number(Boolean(b.trashed)));
  const usedTargetPaths = new Set<string>();

  for (let i = 0; i < fileManifests.length; i++) {
    const m = fileManifests[i];
    const relFolder = getFolderPath(m.parentId);
    const effectiveRelFolder = m.trashed
      ? path.join("_trash", relFolder)
      : relFolder;
    const targetFolder = path.resolve(outputDir, effectiveRelFolder);
    if (!targetFolder.startsWith(path.resolve(outputDir))) {
      throw new Error(`Security error: folder path escapes output directory`);
    }
    fs.mkdirSync(targetFolder, { recursive: true });

    const safeFileName =
      path.basename(m.name.replace(/\\/g, "/")) || `file_${m.id}`;
    let targetFilePath = path.resolve(targetFolder, safeFileName);
    if (usedTargetPaths.has(targetFilePath)) {
      const parsed = path.parse(safeFileName);
      targetFilePath = path.resolve(
        targetFolder,
        `${parsed.name}_${m.id.slice(0, 6)}${parsed.ext}`,
      );
    }
    usedTargetPaths.add(targetFilePath);
    if (!targetFilePath.startsWith(path.resolve(outputDir))) {
      throw new Error(`Security error: file path escapes output directory`);
    }

    console.log(
      `[${i + 1}/${fileManifests.length}] ${m.name} (${m.size} bytes)...`,
    );

    // Resumability check: if target file exists and hash matches, skip!
    if (
      fs.existsSync(targetFilePath) &&
      fs.statSync(targetFilePath).size === m.size
    ) {
      const existingBytes = fs.readFileSync(targetFilePath);
      const existingHasher = createIncrementalSha256();
      existingHasher.update(new Uint8Array(existingBytes));
      if (existingHasher.digestHex().toLowerCase() === m.sha256.toLowerCase()) {
        console.log(
          `   -> Already intact on disk (verified SHA-256). Skipping.`,
        );
        skippedCount++;
        totalBytes += m.size;
        continue;
      }
    }

    let outFd: number | null = null;
    let openedFile = false;
    try {
      if (m.size === 0 || !m.chunks || m.chunks.length === 0) {
        fs.writeFileSync(targetFilePath, Buffer.alloc(0));
        if (m.modifiedAt) {
          try {
            const mtime = new Date(m.modifiedAt);
            if (!isNaN(mtime.getTime())) {
              fs.utimesSync(targetFilePath, mtime, mtime);
            }
          } catch {
            // ignore utimes failures
          }
        }
        restoredCount++;
        continue;
      }

      const fileKey = await deriveSubkey(masterKey, `file/${m.id}`);
      const hasher = createIncrementalSha256();
      outFd = fs.openSync(targetFilePath, "w");
      openedFile = true;

      for (let cIdx = 0; cIdx < m.chunks.length; cIdx++) {
        const chunkInfo = m.chunks[cIdx];
        let ciphertext: Uint8Array;

        if (exportDir) {
          const exportFilePath = exportMessageFileMap.get(chunkInfo.messageId);
          if (!exportFilePath || !fs.existsSync(exportFilePath)) {
            throw new Error(
              `Chunk message ${chunkInfo.messageId} not found in export folder`,
            );
          }
          ciphertext = new Uint8Array(fs.readFileSync(exportFilePath));
        } else if (tgClient) {
          ciphertext = await tgClient.getFileBuffer(chunkInfo.fileId);
        } else {
          throw new Error("No download client available for chunk retrieval");
        }

        const plaintext = await decryptChunk(
          fileKey,
          hexToBytes(m.id),
          cIdx,
          m.chunks.length,
          ciphertext,
        );

        hasher.update(plaintext);
        fs.writeSync(
          outFd,
          Buffer.from(
            plaintext.buffer,
            plaintext.byteOffset,
            plaintext.byteLength,
          ),
        );
      }

      fs.closeSync(outFd);
      outFd = null;

      const recoveredHash = hasher.digestHex();
      if (recoveredHash.toLowerCase() !== m.sha256.toLowerCase()) {
        fs.unlinkSync(targetFilePath);
        openedFile = false;
        throw new Error(
          `SHA-256 integrity check failed (got ${recoveredHash}, expected ${m.sha256})`,
        );
      }

      // Preserve modified date where available (Section 8)
      if (m.modifiedAt) {
        try {
          const mtime = new Date(m.modifiedAt);
          if (!isNaN(mtime.getTime())) {
            fs.utimesSync(targetFilePath, mtime, mtime);
          }
        } catch {
          // ignore utimes failures
        }
      }

      restoredCount++;
      totalBytes += m.size;
      console.log(`   -> Restored & verified intact.`);
    } catch (err: any) {
      if (outFd !== null) {
        try {
          fs.closeSync(outFd);
        } catch {}
        outFd = null;
      }
      if (openedFile && fs.existsSync(targetFilePath)) {
        try {
          fs.unlinkSync(targetFilePath);
        } catch {}
      }
      failedCount++;
      failures.push({ name: m.name, error: err.message || "Unknown error" });
      console.error(`   -> FAILED: ${err.message}`);
    }
  }

  // Summary Report
  console.log("\n==================================================");
  console.log("   TeleVault Recovery Summary (Invariant I6)      ");
  console.log("==================================================");
  console.log(`Total Files Processed: ${fileManifests.length}`);
  console.log(`Successfully Restored: ${restoredCount}`);
  console.log(`Skipped (Already Intact): ${skippedCount}`);
  console.log(`Failed Files:         ${failedCount}`);
  console.log(`Total Bytes Recovered: ${totalBytes}`);
  console.log(`Output Directory:     ${outputDir}`);

  if (failures.length > 0) {
    console.log("\nFailures Detail:");
    for (const f of failures) {
      console.log(` - ${f.name}: ${f.error}`);
    }
  }

  return {
    restoredCount,
    skippedCount,
    failedCount,
    totalBytes,
    failures,
  };
}

// Direct execution CLI entrypoint
if (
  typeof process !== "undefined" &&
  process.argv &&
  process.argv[1] &&
  process.argv[1].includes("tools/recover")
) {
  const args = parseArgs(process.argv);
  runRecovery(args).catch((err) => {
    console.error("❌ Recovery Error:", err.message);
    process.exit(1);
  });
}
