#!/usr/bin/env node
import * as child_process from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import {
  unlockVaultWithPassphrase,
  encryptManifest,
  decryptChunk,
  deriveSubkey,
  hexToBytes,
  ItemManifest,
} from "@televault/crypto";
import { WorkerApiClient, ApiError } from "./api-client";
import { crawlDirectory } from "./crawler";
import { StateManager } from "./state";
import {
  CliBudgetGuard,
  formatCountdown,
  getMsUntilReset,
  waitForDailyReset,
} from "./budget";
import { BulkUploadEngine } from "./uploader";
import { PreviewGenerator } from "./previews";
import { CaffeinateGuard } from "./caffeinate";
import { CloudflarePlan, UploadReportRow, FileEntry } from "./types";

let nonTtyLinesPromise: Promise<string[]> | null = null;
let nonTtyLineCursor = 0;

function readNextPipedLine(): Promise<string> {
  if (!nonTtyLinesPromise) {
    nonTtyLinesPromise = new Promise((resolve) => {
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        buf += chunk;
      });
      process.stdin.on("end", () => {
        resolve(buf.split(/\r?\n/));
      });
      process.stdin.resume();
    });
  }
  return nonTtyLinesPromise.then((lines) => lines[nonTtyLineCursor++]?.trim() || "");
}

function promptHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    process.stdout.write(question);
    return readNextPipedLine();
  }

  return new Promise((resolve) => {
    process.stdout.write(question);
    let input = "";
    const wasRaw = Boolean((process.stdin as any).isRaw);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const cleanup = () => {
      try {
        process.stdin.setRawMode(wasRaw);
      } catch {}
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
    };

    const onData = (chunk: Buffer) => {
      const str = chunk.toString("utf8");
      for (const ch of str) {
        if (ch === "\n" || ch === "\r" || ch === "\u0004") {
          cleanup();
          process.stdout.write("\n");
          resolve(input);
          return;
        } else if (ch === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          process.exit(1);
        } else if (ch === "\b" || ch === "\x7f") {
          if (input.length > 0) {
            input = input.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else {
          input += ch;
          process.stdout.write("*");
        }
      }
    };

    process.stdin.on("data", onData);
  });
}

function promptConfirm(question: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(`${question} (y/N): `, (ans) => {
      rl.close();
      resolve(
        ans.trim().toLowerCase() === "y" || ans.trim().toLowerCase() === "yes",
      );
    });
  });
}

function sendMacNotification(title: string, message: string) {
  if (process.platform === "darwin") {
    try {
      const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      const script = `display notification "${esc(message)}" with title "${esc(title)}"`;
      child_process.execFileSync("osascript", ["-e", script], {
        stdio: "ignore",
      });
    } catch {}
  }
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

async function getCredentials(options: {
  accessToken?: string;
  passphrase?: string;
}): Promise<{ accessToken: string; passphrase: string }> {
  const token =
    options.accessToken ||
    process.env.TELEVAULT_ACCESS_TOKEN ||
    (await promptHidden("Enter TeleVault Access Token: "));

  const passphrase =
    options.passphrase ||
    process.env.TELEVAULT_PASSPHRASE ||
    (await promptHidden("Enter Vault Passphrase: "));

  if (!token || !passphrase) {
    console.error("❌ Both access token and passphrase are required.");
    process.exit(1);
  }

  return { accessToken: token, passphrase };
}

// ============================================================================
// Subcommand 1: upload <folder>
// ============================================================================
export async function runUpload(folderArg: string, argv: string[]) {
  const rootDir = path.resolve(folderArg);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    console.error(
      `❌ Error: Folder does not exist or is not a directory: ${folderArg}`,
    );
    process.exit(1);
  }

  const isYes = argv.includes("--yes") || argv.includes("-y");
  const planArg =
    argv.find((a) => a.startsWith("--plan="))?.split("=")[1] ||
    (argv.includes("--paid") ? "paid" : "free");
  const plan: CloudflarePlan = planArg === "paid" ? "paid" : "free";

  const workerUrl = process.env.WORKER_URL || "http://127.0.0.1:8787";

  console.log("==================================================");
  console.log("          TeleVault Mac Bulk Uploader             ");
  console.log("==================================================");
  console.log(`Target Folder:   ${rootDir}`);
  console.log(`Worker Endpoint: ${workerUrl}`);
  console.log(`Cloudflare Plan: ${plan.toUpperCase()}`);

  const { accessToken, passphrase } = await getCredentials({});

  // Initialize Client & State
  const apiClient = new WorkerApiClient(workerUrl, accessToken);
  await apiClient.login();

  // Unlock Vault
  console.log("🔑 Authenticating and unlocking vault...");
  const vaultHeader = await apiClient.getVaultHeader();
  if (!vaultHeader) {
    console.error(
      "❌ Vault header not found on server. Please initialize your vault via the web app first.",
    );
    process.exit(1);
  }

  const masterKey = await unlockVaultWithPassphrase(vaultHeader, passphrase);
  console.log("✅ Vault unlocked successfully.\n");

  // Crawl Directory
  console.log("📁 Crawling directory and filtering files...");
  const crawl = crawlDirectory(rootDir);
  console.log(
    `Found: ${crawl.files.length} files (${formatBytes(crawl.totalSizeBytes)}), ${crawl.folders.length} subfolders.`,
  );
  if (crawl.ignored.length > 0) {
    console.log(
      `Ignored ${crawl.ignored.length} junk/system files (.DS_Store, Thumbs.db, etc.)`,
    );
  }

  // Calculate estimated network traffic
  // Uplink = original + estimated 7% preview traffic
  // Downlink = 100% read-back verification
  const estPreviewBytes = Math.round(crawl.totalSizeBytes * 0.07);
  const estTotalUplink = crawl.totalSizeBytes + estPreviewBytes;
  const estTotalDownlink = estTotalUplink; // 100% read-back
  const estTotalTraffic = estTotalUplink + estTotalDownlink;

  console.log("\nEstimated Run Metrics:");
  console.log(` - Original Payload:    ${formatBytes(crawl.totalSizeBytes)}`);
  console.log(` - Est. Preview Chunks: ${formatBytes(estPreviewBytes)}`);
  console.log(` - Read-back Traffic:   ${formatBytes(estTotalDownlink)}`);
  console.log(` - Total Network Load:  ${formatBytes(estTotalTraffic)}`);

  if (!isYes) {
    const ok = await promptConfirm("\nProceed with upload?");
    if (!ok) {
      console.log("Upload cancelled.");
      process.exit(0);
    }
  }

  // Start Caffeinate Guard
  const caffeinate = new CaffeinateGuard();
  caffeinate.start();

  const stateManager = new StateManager(rootDir, plan);
  const budgetGuard = new CliBudgetGuard(plan);
  const engine = new BulkUploadEngine(
    apiClient,
    stateManager,
    budgetGuard,
    masterKey,
  );

  await engine.initVaultIndex((msg) => console.log(`   ${msg}`));

  // Create remote folder hierarchy first
  console.log("\n📂 Synchronizing folder hierarchy...");
  for (const folder of crawl.folders) {
    await engine.ensureFolder(
      folder.relativePath,
      folder.fileName,
      folder.parentId ?? null,
    );
  }

  // Upload files with adaptive concurrency (files cap 3, chunks cap 2)
  console.log("\n🚀 Uploading files...");
  const reportRows: UploadReportRow[] = [];
  let totalUploadedBytes = 0;
  const startTime = Date.now();

  for (let i = 0; i < crawl.files.length; i++) {
    const file = crawl.files[i];

    if (!budgetGuard.canProceed()) {
      console.warn(
        "\n⚠️ Daily Cloudflare budget safety threshold reached! Auto-pausing upload.",
      );
      const remainingMs = getMsUntilReset();
      console.log(
        `⏳ Waiting automatically until 00:00 UTC (05:30 IST) for quota reset (${formatCountdown(remainingMs)} remaining)...`,
      );

      let lastKeepalive = 0;
      await waitForDailyReset({
        onTick: (_ms, countdown) => {
          process.stdout.write(
            `\r⏳ Daily limit paused. Auto-resuming in: ${countdown} (00:00 UTC / 05:30 IST)...   `,
          );
          if (Date.now() - lastKeepalive > 5 * 60 * 1000) {
            lastKeepalive = Date.now();
            const activeIds = Object.values(stateManager.getAllJobs()).map(
              (j) => j.uploadId,
            );
            apiClient.keepaliveUploads(activeIds).catch(() => {});
          }
        },
      });

      console.log(
        "\n🌅 Quota reset at 00:00 UTC! Resetting daily budget and continuing upload...\n",
      );
      budgetGuard.resetDailyBudget();
      i--;
      continue;
    }

    const elapsedSec = (Date.now() - startTime) / 1000;
    const speed = elapsedSec > 0 ? totalUploadedBytes / elapsedSec : 0;
    const remainingBytes = Math.max(
      0,
      crawl.totalSizeBytes - totalUploadedBytes,
    );
    const etaSec = speed > 0 ? Math.round(remainingBytes / speed) : 0;

    const progressHeader = `[${i + 1}/${crawl.files.length}] (${Math.round((i / crawl.files.length) * 100)}% | ETA: ${Math.floor(etaSec / 60)}m ${etaSec % 60}s) ${file.fileName}`;

    try {
      const row = await engine.uploadFile(file, (msg, pct) => {
        process.stdout.write(
          `\r${progressHeader} -> ${msg} (${pct}%)...      `,
        );
      });
      process.stdout.write(
        `\r${progressHeader} -> ${row.status}: ${row.reason}\n`,
      );
      reportRows.push(row);
      totalUploadedBytes += file.size;
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      const isQuotaLimit =
        err?.status === 429 ||
        (err?.retryAfter ?? 0) > 120 ||
        errMsg.toLowerCase().includes("daily limit") ||
        errMsg.toLowerCase().includes("quota exceeded") ||
        errMsg.toLowerCase().includes("exceeded daily") ||
        errMsg.toLowerCase().includes("limit exceeded") ||
        errMsg.toLowerCase().includes("write budget");
      if (isQuotaLimit) {
        console.warn(
          `\n⚠️ Cloudflare D1 daily write limit / quota reached: "${errMsg}". Treating as temporary pause.`,
        );
        const remainingMs = getMsUntilReset();
        console.log(
          `⏳ Waiting automatically until 00:00 UTC (05:30 IST) for quota reset (${formatCountdown(remainingMs)} remaining)...`,
        );
        const writeBudgetExhausted =
          err?.status === 429 && /write budget|daily/i.test(errMsg);
        let lastKeepalive = 0;
        await waitForDailyReset({
          onTick: (_ms, countdown) => {
            process.stdout.write(
              `\r⏳ Daily limit paused. Auto-resuming in: ${countdown} (00:00 UTC / 05:30 IST)...   `,
            );
            if (!writeBudgetExhausted && Date.now() - lastKeepalive > 5 * 60 * 1000) {
              lastKeepalive = Date.now();
              const activeIds = Object.values(stateManager.getAllJobs()).map(
                (j) => j.uploadId,
              );
              apiClient.keepaliveUploads(activeIds).catch(() => {});
            }
          },
        });
        console.log(
          "\n🌅 Quota reset at 00:00 UTC! Resetting daily budget and resuming upload...\n",
        );
        budgetGuard.resetDailyBudget();
        i--;
        continue;
      }

      process.stdout.write(`\r${progressHeader} -> FAILED: ${err.message}\n`);
      reportRows.push({
        name: file.fileName,
        relativePath: file.relativePath,
        sizeBytes: file.size,
        status: "Failed",
        sha256: "",
        previewStatus: "failed",
        reason: err.message || "Unknown error",
        verifiedAt: "",
      });
    }
  }

  // Add ignored files to final report
  for (const ign of crawl.ignored) {
    reportRows.push({
      name: ign.fileName,
      relativePath: ign.relativePath,
      sizeBytes: 0,
      status: "Ignored",
      sha256: "",
      previewStatus: "skipped",
      reason: ign.ignoredReason || "Filtered junk file",
      verifiedAt: "",
    });
  }

  // Stop Caffeinate
  caffeinate.stop();

  // Summary Table
  const verifiedCount = reportRows.filter(
    (r) => r.status === "Verified",
  ).length;
  const skippedCount = reportRows.filter((r) => r.status === "Skipped").length;
  const failedCount = reportRows.filter((r) => r.status === "Failed").length;
  const ignoredCount = reportRows.filter((r) => r.status === "Ignored").length;

  console.log("\n==================================================");
  console.log("            TeleVault Upload Summary              ");
  console.log("==================================================");
  console.log(`Verified: ${verifiedCount}`);
  console.log(`Skipped:  ${skippedCount} (deduplicated)`);
  console.log(`Failed:   ${failedCount}`);
  console.log(`Ignored:  ${ignoredCount} (.DS_Store, Thumbs.db, etc.)`);
  console.log(`Total Bytes Verified: ${formatBytes(totalUploadedBytes)}`);

  // Write CSV Report
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const csvPath = path.resolve(
    rootDir,
    `televault-upload-report-${timestamp}.csv`,
  );
  const csvHeaders =
    "Name,RelativePath,SizeBytes,Status,SHA256,PreviewStatus,Reason,VerifiedAt\n";
  const csvCell = (val: string) => `"${String(val ?? "").replace(/"/g, '""')}"`;
  const csvBody = reportRows
    .map(
      (r) =>
        `${csvCell(r.name)},${csvCell(r.relativePath)},${r.sizeBytes},${csvCell(r.status)},${csvCell(r.sha256)},${csvCell(r.previewStatus)},${csvCell(r.reason)},${csvCell(r.verifiedAt)}`,
    )
    .join("\n");
  fs.writeFileSync(csvPath, csvHeaders + csvBody, "utf8");
  console.log(`\nDetailed CSV report saved to: ${csvPath}`);

  // macOS Notification
  sendMacNotification(
    "TeleVault Upload Complete",
    `Verified: ${verifiedCount}, Skipped: ${skippedCount}, Failed: ${failedCount}`,
  );

  if (failedCount > 0) {
    console.error(`\n❌ Completed with ${failedCount} failure(s).`);
    process.exit(1);
  } else {
    console.log("\n✅ All items verified and safely committed to vault.");
    process.exit(0);
  }
}

// ============================================================================
// Subcommand 2: previews [--missing] [--dry-run] [--limit <n>]
// ============================================================================
export async function runPreviews(argv: string[]) {
  const isMissingOnly = argv.includes("--missing");
  const isDryRun = argv.includes("--dry-run");
  const isVideosOnly =
    argv.includes("--videos-only") || argv.includes("--video");
  let limit: number | null = null;
  const limitIdx = argv.indexOf("--limit");
  if (limitIdx !== -1 && argv[limitIdx + 1]) {
    const parsed = parseInt(argv[limitIdx + 1], 10);
    if (!isNaN(parsed) && parsed > 0) limit = parsed;
  }
  const workerUrl = process.env.WORKER_URL || "http://127.0.0.1:8787";

  console.log("==================================================");
  console.log("       TeleVault Vault Preview Generator          ");
  console.log("==================================================");
  console.log(
    `Mode:            ${isDryRun ? "DRY-RUN (No changes will be made)" : isMissingOnly ? "Missing Previews Only" : "All Eligible Media"}${isVideosOnly ? " [Videos Only]" : ""}`,
  );
  if (limit) console.log(`Limit:           At most ${limit} item(s)`);
  console.log(`Worker Endpoint: ${workerUrl}`);

  const { accessToken, passphrase } = await getCredentials({});
  const apiClient = new WorkerApiClient(workerUrl, accessToken);
  await apiClient.login();

  console.log("🔑 Unlocking vault...");
  const vaultHeader = await apiClient.getVaultHeader();
  if (!vaultHeader) {
    console.error("❌ Vault header not found.");
    process.exit(1);
  }
  const masterKey = await unlockVaultWithPassphrase(vaultHeader, passphrase);
  console.log("✅ Vault unlocked.");

  console.log("Fetching library items...");
  const items = await apiClient.listAllItems(masterKey);
  const previewGen = new PreviewGenerator(apiClient, masterKey);

  // Filter items that need previews (strictly real videos only; photos/DNG/documents skipped)
  const eligibleItems = items.filter((item) => {
    if (item.kind === "folder") return false;
    if (!previewGen.isVideo(item.name)) return false;
    if (isMissingOnly && item.preview) return false;
    return true;
  });

  console.log(
    `Found ${eligibleItems.length} videos needing preview generation.`,
  );
  if (eligibleItems.length === 0) {
    console.log("All eligible video items already have previews.");
    process.exit(0);
  }

  const itemsToProcess = limit ? eligibleItems.slice(0, limit) : eligibleItems;

  if (isDryRun) {
    console.log("\n🔍 DRY-RUN MODE (--dry-run specified):");
    console.log(
      "Analyzing eligible videos and calculating resource requirements...\n",
    );
    let totalEstimatedPrevBytes = 0;
    const totalOriginalDownloadBytes = itemsToProcess.reduce(
      (sum, item) => sum + (item.size || 0),
      0,
    );

    itemsToProcess.forEach((item, idx) => {
      const estimatedPrevSize = Math.min(
        14 * 1024 * 1024,
        Math.max(2 * 1024 * 1024, Math.round(item.size * 0.1)),
      );
      totalEstimatedPrevBytes += estimatedPrevSize;
      const originalPieces = item.chunks ? item.chunks.length : 1;

      console.log(
        ` [${idx + 1}/${itemsToProcess.length}] ${item.name} (${formatBytes(item.size)})` +
          `\n   • Planned: Transcode to 360p SDR (target 10-14 MB, hard cap 14 MB)` +
          `\n   • Original download required: ${formatBytes(item.size)} (${originalPieces} pieces from vault)` +
          `\n   • Preview upload: 1 piece (idx 1000, ~${formatBytes(estimatedPrevSize)})` +
          `\n   • Telegram cost: 1 new message upload` +
          `\n   • D1 cost: 1 chunk record + 1 manifest revision update` +
          `\n   • Safety: Original ${originalPieces} pieces & SHA-256 untouched`,
      );
    });

    console.log("\n==================================================");
    console.log(`DRY-RUN SUMMARY:`);
    console.log(
      ` • Items eligible for preview:   ${eligibleItems.length} (videos only; photos/DNG skipped)`,
    );
    console.log(` • Items selected for run:       ${itemsToProcess.length}`);
    console.log(
      ` • True original download size:  ~${formatBytes(totalOriginalDownloadBytes)} (downloaded to transcode)`,
    );
    console.log(
      ` • Estimated preview upload:     ~${formatBytes(totalEstimatedPrevBytes)}`,
    );
    console.log(` • Total Telegram messages:      +${itemsToProcess.length}`);
    console.log(
      ` • Total D1 database writes:     +${itemsToProcess.length * 2}`,
    );
    console.log(
      ` • Modifications to originals:   0 (originals 100% untouched)`,
    );
    console.log(`✅ Dry-run complete. No changes were made to the vault.`);
    console.log("==================================================");
    return;
  }

  let generatedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < itemsToProcess.length; i++) {
    const item = itemsToProcess[i];
    console.log(
      `\n[${i + 1}/${itemsToProcess.length}] Processing preview for: ${item.name} (${item.id})`,
    );

    // Download original chunks to temporary file to transcode
    const tmpDir = path.join(os.tmpdir(), "televault-preview-gen");
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    const safeFileName = path.basename(item.name || "file");
    const tmpSrc = path.join(tmpDir, `orig_${item.id}_${safeFileName}`);

    let fd: number | null = null;
    let uploadedPreviewId: string | null = null;
    try {
      console.log(
        `   Downloading original from vault (${formatBytes(item.size)})...`,
      );
      const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
      const fileIdBytes = hexToBytes(item.id);
      fd = fs.openSync(tmpSrc, "w");
      const hasher = crypto.createHash("sha256");

      for (let cIdx = 0; cIdx < item.chunks.length; cIdx++) {
        const c = item.chunks[cIdx];
        const cipherBytes = await apiClient.downloadChunk(c.fileId);
        const plainBytes = await decryptChunk(
          fileKey,
          fileIdBytes,
          cIdx,
          item.chunks.length,
          cipherBytes,
        );
        hasher.update(plainBytes);
        fs.writeSync(
          fd,
          Buffer.from(
            plainBytes.buffer,
            plainBytes.byteOffset,
            plainBytes.byteLength,
          ),
        );
      }
      fs.closeSync(fd);
      fd = null;

      // Verify original file integrity matches manifest before generating preview
      const originalSha = hasher.digest("hex");
      if (item.sha256 && originalSha !== item.sha256) {
        throw new Error(
          `Original file SHA-256 mismatch before preview: expected ${item.sha256}, got ${originalSha}`,
        );
      }

      // Generate & upload preview (under 14 MB hard cap, verified with read-back)
      const previewUploadId = `prev_gen_${item.id}`;
      uploadedPreviewId = previewUploadId;
      const previewRes = await previewGen.processPreview(
        tmpSrc,
        item.id,
        previewUploadId,
        (msg) => process.stdout.write(`   ${msg}\r`),
      );

      if (!previewRes) {
        throw new Error("Preview generation failed");
      }

      // Update manifest with new preview object (additive manifest change)
      const currentRev = item.rev || 1;
      const nextRev = currentRev + 1;
      item.preview = previewRes.previewInfo;
      item.rev = nextRev;
      const manifestKey = await deriveSubkey(masterKey, "manifest");
      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(item.id),
        nextRev,
        item,
      );

      await apiClient.updateItem(item.id, {
        manifest: Buffer.from(encManifest).toString("hex"),
        expectedRev: currentRev,
        chunks: previewRes.uploadedChunks,
      });
      uploadedPreviewId = null;

      generatedCount++;
      console.log(
        `\n   ✅ Preview generated & attached (${previewRes.previewInfo.kind} · ${formatBytes(previewRes.previewInfo.size)} · idx 1000 verified).`,
      );
    } catch (err: any) {
      if (uploadedPreviewId) {
        await apiClient.cancelUpload(uploadedPreviewId).catch(() => {});
      }
      failedCount++;
      console.error(`\n   ❌ Failed: ${err.message}`);
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      if (fs.existsSync(tmpSrc)) {
        try {
          fs.unlinkSync(tmpSrc);
        } catch {}
      }
    }
  }

  console.log("\n==================================================");
  console.log(
    `Preview Run Finished: ${generatedCount} generated, ${failedCount} failed.`,
  );
  console.log("==================================================");

  if (failedCount > 0) process.exit(1);
  process.exit(0);
}

// ============================================================================
// Subcommand 3: check <folder>
// ============================================================================
export async function runCheck(folderArg: string) {
  const rootDir = path.resolve(folderArg);
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    console.error(
      `❌ Error: Folder does not exist or is not a directory: ${folderArg}`,
    );
    process.exit(1);
  }

  const workerUrl = process.env.WORKER_URL || "http://127.0.0.1:8787";

  console.log("==================================================");
  console.log("         TeleVault Local Pre-Check CLI            ");
  console.log("==================================================");
  console.log(`Target Folder:   ${rootDir}`);
  console.log(`Worker Endpoint: ${workerUrl}`);

  const { accessToken, passphrase } = await getCredentials({});
  const apiClient = new WorkerApiClient(workerUrl, accessToken);
  await apiClient.login();

  console.log("🔑 Unlocking vault...");
  const vaultHeader = await apiClient.getVaultHeader();
  if (!vaultHeader) {
    console.error("❌ Vault header not found on server.");
    process.exit(1);
  }
  const masterKey = await unlockVaultWithPassphrase(vaultHeader, passphrase);
  console.log("✅ Vault unlocked.");

  console.log("Fetching vault item catalog...");
  const vaultItems = await apiClient.listAllItems(masterKey);
  const vaultHashMap = new Map<string, ItemManifest>();
  for (const item of vaultItems) {
    if (item.sha256) {
      vaultHashMap.set(item.sha256.toLowerCase(), item);
    }
  }

  console.log(`Vault contains ${vaultItems.length} total items.`);

  console.log("Crawling local directory...");
  const crawl = crawlDirectory(rootDir);
  console.log(`Local folder contains ${crawl.files.length} files.`);

  let matchedCount = 0;
  let missingCount = 0;
  const missingFiles: string[] = [];

  for (let i = 0; i < crawl.files.length; i++) {
    const file = crawl.files[i];
    process.stdout.write(
      `\rChecking file [${i + 1}/${crawl.files.length}]: ${file.fileName}...    `,
    );

    // Compute local hash
    const hash = crypto.createHash("sha256");
    const fd = fs.openSync(file.absolutePath, "r");
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
    fs.closeSync(fd);

    const localSha = file.size === 0 ? "" : hash.digest("hex").toLowerCase();
    if (localSha && vaultHashMap.has(localSha)) {
      matchedCount++;
    } else {
      missingCount++;
      missingFiles.push(`${file.relativePath} (SHA: ${localSha || "empty"})`);
    }
  }

  console.log("\n\n==================================================");
  console.log("          Pre-Check Comparison Results            ");
  console.log("==================================================");
  console.log(`Matched in Vault: ${matchedCount}`);
  console.log(`Missing from Vault: ${missingCount}`);
  console.log(`Ignored Junk Files: ${crawl.ignored.length}`);

  if (missingFiles.length > 0) {
    console.log("\nMissing Files Details:");
    for (const mf of missingFiles.slice(0, 20)) {
      console.log(` - ${mf}`);
    }
    if (missingFiles.length > 20) {
      console.log(` ... and ${missingFiles.length - 20} more.`);
    }
  }

  console.log("\n--------------------------------------------------");
  console.log("ℹ️ TeleVault Local CLI Check completed.");
  console.log("All local hashes were compared directly with vault manifests.");
  console.log("--------------------------------------------------\n");

  if (missingCount > 0) process.exit(1);
  process.exit(0);
}

// ============================================================================
// Subcommand 4: duplicates [--trash]
// ============================================================================
export async function runDuplicates(argv: string[]) {
  const isTrash = argv.includes("--trash");
  const workerUrl = process.env.WORKER_URL || "http://127.0.0.1:8787";

  console.log("==================================================");
  console.log("       TeleVault Duplicate Items Scanner          ");
  console.log("==================================================");
  console.log(
    `Mode:            ${isTrash ? "Report & Move Duplicates to Trash" : "Read-Only Report"}`,
  );
  console.log(`Worker Endpoint: ${workerUrl}`);

  const { accessToken, passphrase } = await getCredentials({});
  const apiClient = new WorkerApiClient(workerUrl, accessToken);
  await apiClient.login();

  console.log("🔑 Unlocking vault...");
  const vaultHeader = await apiClient.getVaultHeader();
  if (!vaultHeader) {
    console.error("❌ Vault header not found.");
    process.exit(1);
  }
  const masterKey = await unlockVaultWithPassphrase(vaultHeader, passphrase);
  console.log("✅ Vault unlocked.\nFetching library items...");

  const items = await apiClient.listAllItems(masterKey);
  const activeItems = items.filter(
    (i) => i.kind !== "folder" && !i.trashed && i.sha256,
  );

  // Group by sha256
  const groups = new Map<string, typeof activeItems>();
  for (const item of activeItems) {
    const list = groups.get(item.sha256) || [];
    list.push(item);
    groups.set(item.sha256, list);
  }

  const duplicateGroups = Array.from(groups.entries()).filter(
    ([_, list]) => list.length > 1,
  );

  if (duplicateGroups.length === 0) {
    console.log(
      "✅ No duplicate files found. All active files in your vault have unique SHA-256 checksums.",
    );
    return;
  }

  console.log(
    `⚠️ Found ${duplicateGroups.length} set(s) of duplicate files:\n`,
  );
  let totalExtraDuplicates = 0;
  const duplicatesToTrash: typeof activeItems = [];

  duplicateGroups.forEach(([sha256, list], idx) => {
    // Sort oldest first so original is preserved
    list.sort(
      (a, b) =>
        new Date(a.uploadedAt).getTime() - new Date(b.uploadedAt).getTime(),
    );
    const original = list[0];
    const duplicates = list.slice(1);
    totalExtraDuplicates += duplicates.length;

    console.log(
      `Group ${idx + 1} (SHA-256: ${sha256.slice(0, 16)}... | Size: ${formatBytes(original.size)}):`,
    );
    console.log(
      `  [Keep Original] ${original.name} (ID: ${original.id}, Uploaded: ${original.uploadedAt})`,
    );
    duplicates.forEach((dup) => {
      console.log(
        `  [Duplicate]     ${dup.name} (ID: ${dup.id}, Uploaded: ${dup.uploadedAt})`,
      );
      duplicatesToTrash.push(dup);
    });
    console.log("");
  });

  console.log(`Total duplicate copies: ${totalExtraDuplicates}`);

  if (isTrash) {
    const confirm = await promptConfirm(
      `Safely move all ${duplicatesToTrash.length} extra duplicate copies to Trash? (Originals will be kept)`,
    );
    if (!confirm) {
      console.log("Operation cancelled by user. No files moved to Trash.");
      return;
    }

    console.log("\nMoving duplicate copies to Trash (soft delete)...");
    let trashedCount = 0;
    const manifestKey = await deriveSubkey(masterKey, "manifest");
    for (const dup of duplicatesToTrash) {
      const currentRev = dup.rev || 1;
      const nextRev = currentRev + 1;
      dup.trashed = true;
      dup.rev = nextRev;
      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(dup.id),
        nextRev,
        dup,
      );
      await apiClient.updateItem(dup.id, {
        manifest: Buffer.from(encManifest).toString("hex"),
        expectedRev: currentRev,
      });
      trashedCount++;
      console.log(`  🗑️ Trashed: ${dup.name} (${dup.id})`);
    }
    console.log(
      `\n✅ Successfully moved ${trashedCount} duplicate files to Trash.`,
    );
    console.log(
      "Note: Files in Trash can be restored anytime or deleted forever from the Trash view.",
    );
  } else {
    console.log(
      "\n💡 Run with --trash to safely move these extra copies to Trash: npm run duplicates -- --trash",
    );
  }
}

// ============================================================================
// CLI Dispatcher
// ============================================================================
async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || args.includes("--help") || args.includes("-h")) {
    console.log(`
TeleVault Mac Bulk Uploader CLI

Usage:
  npm run upload -- <folder> [--yes] [--plan=free|paid]
  npm run previews -- [--missing] [--dry-run] [--limit <n>]
  npm run duplicates -- [--trash]
  npm run check -- <folder>

Commands:
  upload <folder>   Recursively upload folder preserving hierarchy with previews
  previews          Generate and attach previews for vault items (avconvert / ffmpeg)
  duplicates        Find duplicate files by SHA-256 with optional safe move to Trash
  check <folder>    Compare local hashes with vault index
`);
    process.exit(0);
  }

  if (command === "upload") {
    const folder = args[1];
    if (!folder) {
      console.error("❌ Folder path required: npm run upload -- <folder>");
      process.exit(1);
    }
    await runUpload(folder, args.slice(2));
  } else if (command === "previews") {
    await runPreviews(args.slice(1));
  } else if (command === "duplicates") {
    await runDuplicates(args.slice(1));
  } else if (command === "check") {
    const folder = args[1];
    if (!folder) {
      console.error("❌ Folder path required: npm run check -- <folder>");
      process.exit(1);
    }
    await runCheck(folder);
  } else {
    // If user passed a folder directly: npm run upload -- <folder>
    if (fs.existsSync(command)) {
      await runUpload(command, args.slice(1));
    } else {
      console.error(`❌ Unknown command: ${command}`);
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error("❌ Fatal CLI Error:", err);
  process.exit(1);
});
