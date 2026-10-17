#!/usr/bin/env node
import * as child_process from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import {
  unlockVaultWithPassphrase,
  encryptManifest,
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

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    // Handle terminal mute for password masking
    const isTTY = process.stdin.isTTY;
    if (isTTY) {
      process.stdout.write(question);
      let input = "";
      process.stdin.setRawMode(true);
      process.stdin.resume();

      const onData = (char: Buffer) => {
        const str = char.toString("utf8");
        if (str === "\n" || str === "\r" || str === "\u0004") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.removeListener("data", onData);
          process.stdout.write("\n");
          rl.close();
          resolve(input);
        } else if (str === "\u0003") {
          process.exit(1);
        } else if (str === "\b" || str === "\x7f") {
          if (input.length > 0) {
            input = input.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else {
          input += str;
          process.stdout.write("*");
        }
      };

      process.stdin.on("data", onData);
    } else {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    }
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
      const script = `display notification "${message.replace(/"/g, '\\"')}" with title "${title.replace(/"/g, '\\"')}"`;
      child_process.execSync(`osascript -e '${script}'`, { stdio: "ignore" });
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
      folder.parentId,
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
      if (
        errMsg.toLowerCase().includes("daily limit") ||
        errMsg.toLowerCase().includes("quota exceeded") ||
        errMsg.toLowerCase().includes("exceeded daily") ||
        errMsg.toLowerCase().includes("limit exceeded")
      ) {
        console.warn(
          `\n⚠️ Cloudflare D1 daily write limit reached: "${errMsg}". Treating as temporary pause.`,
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
  const csvBody = reportRows
    .map(
      (r) =>
        `"${r.name}","${r.relativePath}",${r.sizeBytes},"${r.status}","${r.sha256}","${r.previewStatus}","${r.reason}","${r.verifiedAt}"`,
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
// Subcommand 2: previews [--missing]
// ============================================================================
export async function runPreviews(argv: string[]) {
  const isMissingOnly = argv.includes("--missing");
  const workerUrl = process.env.WORKER_URL || "http://127.0.0.1:8787";

  console.log("==================================================");
  console.log("       TeleVault Vault Preview Generator          ");
  console.log("==================================================");
  console.log(
    `Mode:            ${isMissingOnly ? "Missing Previews Only" : "All Eligible Media"}`,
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
  console.log("✅ Vault unlocked.");

  console.log("Fetching library items...");
  const items = await apiClient.listAllItems(masterKey);
  const previewGen = new PreviewGenerator(apiClient, masterKey);

  // Filter items that need previews
  const eligibleItems = items.filter((item) => {
    if (item.kind === "folder") return false;
    if (!previewGen.needsPreview(item.name)) return false;
    if (isMissingOnly && item.preview) return false;
    return true;
  });

  console.log(
    `Found ${eligibleItems.length} items needing preview generation.`,
  );
  if (eligibleItems.length === 0) {
    console.log("All eligible media items already have previews.");
    process.exit(0);
  }

  let generatedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < eligibleItems.length; i++) {
    const item = eligibleItems[i];
    console.log(
      `\n[${i + 1}/${eligibleItems.length}] Processing preview for: ${item.name} (${item.id})`,
    );

    // Download original chunks to temporary file to transcode
    const tmpDir = path.join(os.tmpdir(), "televault-preview-gen");
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    const tmpSrc = path.join(tmpDir, `orig_${item.id}_${item.name}`);

    try {
      console.log(
        `   Downloading original from vault (${formatBytes(item.size)})...`,
      );
      const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
      const fileIdBytes = hexToBytes(item.id);
      const fd = fs.openSync(tmpSrc, "w");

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

      // Generate & upload preview
      const previewRes = await previewGen.processPreview(
        tmpSrc,
        item.id,
        `prev_gen_${item.id}`,
        (msg) => process.stdout.write(`   ${msg}\r`),
      );

      if (!previewRes) {
        throw new Error("Preview generation failed");
      }

      // Update manifest with new preview object
      item.preview = previewRes.previewInfo;
      const manifestKey = await deriveSubkey(masterKey, "manifest");
      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(item.id),
        (item.rev || 1) + 1,
        item,
      );

      await apiClient.updateItem(item.id, {
        manifest: Buffer.from(encManifest).toString("base64"),
        expectedRev: item.rev || 1,
        chunks: previewRes.uploadedChunks,
      });

      generatedCount++;
      console.log(
        `\n   ✅ Preview generated & attached (${previewRes.previewInfo.kind} · ${formatBytes(previewRes.previewInfo.size)}).`,
      );
    } catch (err: any) {
      failedCount++;
      console.error(`\n   ❌ Failed: ${err.message}`);
    } finally {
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
  console.log("⚠️ IMPORTANT SAFETY REMINDER:");
  console.log("This local CLI check is an informational pre-check.");
  console.log("The website's 'Check my files' and 'Ready to wipe?' modal");
  console.log("remains the authoritative verification requirement before");
  console.log("deleting any local originals!");
  console.log("--------------------------------------------------\n");

  if (missingCount > 0) process.exit(1);
  process.exit(0);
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
  npm run previews -- [--missing]
  npm run check -- <folder>

Commands:
  upload <folder>   Recursively upload folder preserving hierarchy with previews
  previews          Generate and attach previews for vault items (avconvert / sips)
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
