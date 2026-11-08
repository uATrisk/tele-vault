/**
 * TeleVault Real-Telegram Folder Permanent Delete Staging Drill (Part B.7)
 *
 * Verifies:
 * 1. Creates staging D1 database & deploys staging Worker.
 * 2. Creates a parent folder with 3 small synthetic files + 1 subfolder with 2 small files.
 * 3. Trashes parent folder.
 * 4. Deletes permanently on parent folder (deleting parent, subfolder, and all 5 files).
 * 5. Verifies:
 *    - All 5 Telegram chunk messages deleted (verified via Telegram Bot API).
 *    - Strict accounting: created == deleted.
 *    - Pinned message 255 is NEVER touched.
 *    - D1 items & chunks completely purged.
 * 6. Tears down staging Worker and staging D1 database.
 */

import * as child_process from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  createVault,
  deriveSubkey,
  encryptChunk,
  encryptManifest,
  bytesToHex,
  hexToBytes,
  ItemManifest,
} from "@televault/crypto";

const rootDir = process.cwd();
const workerDir = path.join(rootDir, "apps/worker");
const devVarsPath = path.join(rootDir, ".dev.vars");
const devVars = fs.readFileSync(devVarsPath, "utf8");

const botTokenMatch = devVars.match(/^TELEGRAM_BOT_TOKEN=(.*)$/m);
const chatIdMatch = devVars.match(/^TELEGRAM_CHAT_ID=(.*)$/m);
const accessTokenMatch = devVars.match(/^ACCESS_TOKEN=(.*)$/m);
const sessionSecretMatch = devVars.match(/^SESSION_SECRET=(.*)$/m);

if (
  !botTokenMatch ||
  !chatIdMatch ||
  !accessTokenMatch ||
  !sessionSecretMatch
) {
  console.error("❌ Missing required credentials in .dev.vars");
  process.exit(1);
}

const TELEGRAM_BOT_TOKEN = botTokenMatch[1].trim();
const TELEGRAM_CHAT_ID = chatIdMatch[1].trim();
const ACCESS_TOKEN = accessTokenMatch[1].trim();
const SESSION_SECRET = sessionSecretMatch[1].trim();

const STAGING_WORKER_NAME = "televault-staging-folder";
const STAGING_DB_NAME = "televault-staging-folder-db";
const STAGING_URL = `https://${STAGING_WORKER_NAME}.dc-78b7430f.workers.dev`;
const STAGING_CONFIG_PATH = path.join(
  workerDir,
  "wrangler.staging-folder.toml",
);

const TEST_PASSPHRASE = "staging-folder-drill-passphrase-2026-safe";
const TRACKED_FILE = path.join(
  rootDir,
  ".staging-folder-tracked-messages.json",
);

const trackedCreated = new Set<number>();
const trackedDeleted = new Set<number>();

function trackCreated(id: number) {
  if (id && typeof id === "number") {
    trackedCreated.add(id);
    fs.writeFileSync(
      TRACKED_FILE,
      JSON.stringify(
        {
          created: [...trackedCreated],
          deleted: [...trackedDeleted],
        },
        null,
        2,
      ),
    );
  }
}

function trackDeleted(id: number) {
  if (id && typeof id === "number") {
    trackedDeleted.add(id);
    fs.writeFileSync(
      TRACKED_FILE,
      JSON.stringify(
        {
          created: [...trackedCreated],
          deleted: [...trackedDeleted],
        },
        null,
        2,
      ),
    );
  }
}

async function tgRequest(method: string, body: any): Promise<any> {
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${method}`;
  let retries = 0;
  while (retries < 10) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (res.status === 429) {
      const wait = (data?.parameters?.retry_after || 3) + 1;
      console.log(`[TG 429] Rate limited on ${method}, waiting ${wait}s...`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      retries++;
      continue;
    }
    if (!res.ok || !data.ok) {
      throw new Error(
        `Telegram ${method} failed: ${data.description || res.status}`,
      );
    }
    return data.result;
  }
  throw new Error(`Telegram ${method} failed after max retries`);
}

async function checkMessageExists(msgId: number): Promise<boolean> {
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/forwardMessage`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      from_chat_id: TELEGRAM_CHAT_ID,
      message_id: msgId,
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (res.ok && data.ok) {
    const fwdId = data.result.message_id;
    await fetch(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/deleteMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, message_id: fwdId }),
      },
    ).catch(() => {});
    return true;
  }
  return false;
}

async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  retries = 5,
): Promise<Response> {
  for (let i = 0; i < retries; i++) {
    try {
      return await fetch(url, init);
    } catch (err: any) {
      if (i === retries - 1) throw err;
      console.warn(
        `[fetch retry ${i + 1}/${retries}] ${err.message || err}, retrying in 1s...`,
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(`fetch failed after ${retries} attempts: ${url}`);
}

function runCmd(cmd: string, cwd = workerDir): string {
  return child_process.execSync(cmd, { cwd, encoding: "utf8" });
}

export async function runStagingFolderDrill() {
  console.log(
    "==================================================================",
  );
  console.log(
    "   TeleVault Real-Telegram Folder Permanent Delete Drill (Part B.7)",
  );
  console.log(
    "==================================================================\n",
  );

  let initialPinnedId: number | null = null;
  let dbUuid = "";

  try {
    // 0. Initial Channel Inspection
    console.log("Step 0: Checking initial Telegram channel state...");
    const initialChat = await tgRequest("getChat", {
      chat_id: TELEGRAM_CHAT_ID,
    });
    initialPinnedId = initialChat.pinned_message?.message_id ?? null;
    console.log(
      "Channel verified. Initial pinned message ID:",
      initialPinnedId,
    );

    // 1. Create Staging D1 Database
    console.log("\nStep 1: Creating ephemeral staging D1 database...");
    const d1CreateOut = runCmd(`npx wrangler d1 create ${STAGING_DB_NAME}`);
    const idMatch = d1CreateOut.match(/database_id\s*=\s*"([^"]+)"/);
    if (!idMatch) {
      throw new Error(
        `Failed to parse database_id from wrangler d1 create: ${d1CreateOut}`,
      );
    }
    dbUuid = idMatch[1];
    console.log(`✅ Staging D1 created: ${STAGING_DB_NAME} (${dbUuid})`);

    // 2. Write Temporary Staging Wrangler Config
    console.log("\nStep 2: Writing temporary wrangler config...");
    const configContent = `name = "${STAGING_WORKER_NAME}"
main = "src/index.ts"
compatibility_date = "2024-12-01"
compatibility_flags = ["nodejs_compat"]

[assets]
directory = "../web/dist"
binding = "ASSETS"
not_found_handling = "single-page-application"

[[d1_databases]]
binding = "DB"
database_name = "${STAGING_DB_NAME}"
database_id = "${dbUuid}"
migrations_dir = "migrations"
`;
    fs.writeFileSync(STAGING_CONFIG_PATH, configContent, "utf8");
    console.log("✅ Wrote staging config to:", STAGING_CONFIG_PATH);

    // 3. Apply Migrations to Staging D1
    console.log("\nStep 3: Applying D1 migrations on staging D1...");
    child_process.execSync(
      `echo "y" | npx wrangler d1 migrations apply ${STAGING_DB_NAME} --remote -c wrangler.staging-folder.toml`,
      {
        cwd: workerDir,
        stdio: "inherit",
      },
    );
    console.log("✅ D1 migrations applied.");

    // 4. Set Staging Secrets
    console.log("\nStep 4: Setting secrets on staging Worker...");
    const secrets: Record<string, string> = {
      TELEGRAM_BOT_TOKEN,
      TELEGRAM_CHAT_ID,
      ACCESS_TOKEN,
      SESSION_SECRET,
      ENVIRONMENT: "staging",
    };
    for (const [k, v] of Object.entries(secrets)) {
      child_process.execSync(
        `echo "${v}" | npx wrangler secret put ${k} -c wrangler.staging-folder.toml`,
        {
          cwd: workerDir,
          stdio: "pipe",
        },
      );
      console.log(`  Set secret: ${k}`);
    }

    // 5. Deploy Staging Worker
    console.log("\nStep 5: Deploying staging Worker...");
    runCmd(`npx wrangler deploy -c wrangler.staging-folder.toml`);
    console.log(`✅ Staging Worker deployed to ${STAGING_URL}`);

    // Wait for deployment propagation
    console.log("Waiting 5s for DNS/worker propagation...");
    await new Promise((r) => setTimeout(r, 5000));

    // 6. Authenticate with Staging Worker
    console.log("\nStep 6: Authenticating session with staging worker...");
    const loginRes = await fetchWithRetry(`${STAGING_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: ACCESS_TOKEN }),
    });
    if (!loginRes.ok) {
      throw new Error(
        `Login failed: ${loginRes.status} ${await loginRes.text()}`,
      );
    }
    const setCookie = loginRes.headers.get("set-cookie") || "";
    const authCookie = setCookie.split(";")[0];
    console.log("✅ Authenticated with staging worker.");

    // 7. Initialize Vault on Staging D1
    console.log("\nStep 7: Initializing fresh vault on staging D1...");
    const { header, masterKey } = await createVault(TEST_PASSPHRASE);
    const initRes = await fetchWithRetry(`${STAGING_URL}/api/vault`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: authCookie,
      },
      body: JSON.stringify({ header }),
    });
    if (!initRes.ok && initRes.status !== 409) {
      throw new Error(
        `Vault init failed: ${initRes.status} ${await initRes.text()}`,
      );
    }
    console.log("✅ Staging vault initialized.");

    const chunkKey = await deriveSubkey(masterKey, "chunk-encryption");
    const manifestKey = await deriveSubkey(masterKey, "manifest-encryption");

    // 8. Create Structure:
    //    Parent Folder: "synthetic-photos"
    //    3 files in parent: file1, file2, file3
    //    1 subfolder: "synthetic-vacation"
    //    2 files in subfolder: file4, file5
    console.log("\nStep 8: Creating synthetic folder hierarchy on staging...");

    // Helper: commit folder
    const commitFolder = async (
      folderId: string,
      name: string,
      parentId: string | null,
    ) => {
      const folderManifest: ItemManifest = {
        v: 2,
        id: folderId,
        kind: "folder",
        parentId,
        name,
        mime: "application/x-directory",
        size: 0,
        sha256: "",
        chunkSize: 0,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
      };
      const cipher = await encryptManifest(
        manifestKey,
        hexToBytes(folderId),
        1,
        folderManifest,
      );
      const res = await fetchWithRetry(`${STAGING_URL}/api/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: authCookie },
        body: JSON.stringify({
          id: folderId,
          manifest: bytesToHex(cipher),
          chunks: [],
          sizeBytes: 0,
          chunkCount: 0,
        }),
      });
      if (!res.ok)
        throw new Error(
          `Failed to commit folder ${name}: ${res.status} ${await res.text()}`,
        );
      return folderManifest;
    };

    // Helper: upload and commit small synthetic file
    const uploadAndCommitFile = async (
      fileId: string,
      name: string,
      parentId: string | null,
      sizeBytes: number,
    ) => {
      const fileIdBytes = hexToBytes(fileId);
      const rawBytes = crypto.randomBytes(sizeBytes);
      const sha256 = crypto.createHash("sha256").update(rawBytes).digest("hex");
      const encChunk = await encryptChunk(
        chunkKey,
        fileIdBytes,
        0,
        1,
        rawBytes,
      );
      const chunkBuf = Buffer.from(encChunk);
      const uploadId = `drill-${fileId}`;

      // Upload chunk to Telegram via staging worker
      const upRes = await fetchWithRetry(`${STAGING_URL}/api/chunks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": chunkBuf.length.toString(),
          "X-Upload-Id": uploadId,
          "X-Chunk-Index": "0",
          Cookie: authCookie,
        },
        body: chunkBuf,
      });
      if (!upRes.ok)
        throw new Error(
          `Chunk upload failed for ${name}: ${upRes.status} ${await upRes.text()}`,
        );
      const upData: any = await upRes.json();
      const tgMsgId = upData.messageId;
      trackCreated(tgMsgId);
      console.log(
        `  Uploaded synthetic file "${name}" (${sizeBytes} B) -> Telegram msg ID: ${tgMsgId}`,
      );

      // Commit file to D1
      const fileManifest: ItemManifest = {
        v: 2,
        id: fileId,
        kind: "file",
        parentId,
        name,
        mime: "image/jpeg",
        size: sizeBytes,
        sha256,
        chunkSize: 16 * 1024 * 1024,
        chunks: [
          { messageId: tgMsgId, fileId: upData.fileId, size: chunkBuf.length },
        ],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 800,
        height: 600,
        durationMs: null,
        starred: false,
        favorite: false,
        trashed: false,
        albumIds: [],
      };
      const cipher = await encryptManifest(
        manifestKey,
        fileIdBytes,
        1,
        fileManifest,
      );
      const commitRes = await fetchWithRetry(`${STAGING_URL}/api/items`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: authCookie },
        body: JSON.stringify({
          id: fileId,
          manifest: bytesToHex(cipher),
          chunks: [
            {
              idx: 0,
              messageId: tgMsgId,
              fileId: upData.fileId,
              size: chunkBuf.length,
            },
          ],
          sizeBytes,
          chunkCount: 1,
          uploadId,
        }),
      });
      if (!commitRes.ok)
        throw new Error(
          `Failed to commit file ${name}: ${commitRes.status} ${await commitRes.text()}`,
        );
      return { manifest: fileManifest, messageId: tgMsgId };
    };

    // Create Parent Folder
    const parentFolderId = crypto.randomBytes(16).toString("hex");
    const parentFolder = await commitFolder(
      parentFolderId,
      "synthetic-photos",
      null,
    );
    console.log(
      `✅ Created parent folder "synthetic-photos" (ID: ${parentFolderId})`,
    );

    // Upload 3 files into parent folder
    const file1 = await uploadAndCommitFile(
      crypto.randomBytes(16).toString("hex"),
      "photo_1.jpg",
      parentFolderId,
      32 * 1024,
    );
    const file2 = await uploadAndCommitFile(
      crypto.randomBytes(16).toString("hex"),
      "photo_2.jpg",
      parentFolderId,
      48 * 1024,
    );
    const file3 = await uploadAndCommitFile(
      crypto.randomBytes(16).toString("hex"),
      "photo_3.jpg",
      parentFolderId,
      64 * 1024,
    );

    // Create 1 Subfolder inside parent folder
    const subfolderId = crypto.randomBytes(16).toString("hex");
    const subfolder = await commitFolder(
      subfolderId,
      "synthetic-vacation",
      parentFolderId,
    );
    console.log(
      `✅ Created subfolder "synthetic-vacation" (ID: ${subfolderId})`,
    );

    // Upload 2 files into subfolder
    const file4 = await uploadAndCommitFile(
      crypto.randomBytes(16).toString("hex"),
      "beach.jpg",
      subfolderId,
      24 * 1024,
    );
    const file5 = await uploadAndCommitFile(
      crypto.randomBytes(16).toString("hex"),
      "sunset.jpg",
      subfolderId,
      40 * 1024,
    );

    console.log(
      `\nCreated ${trackedCreated.size} Telegram messages across 5 files + 2 folders.`,
    );
    expectEqual(
      trackedCreated.size,
      5,
      "Expected exactly 5 Telegram messages created",
    );

    // 9. Move Parent Folder to Trash
    console.log(
      "\nStep 9: Moving parent folder to Trash (marking parent, subfolder & all 5 files as trashed)...",
    );
    const allItemsToTrash = [
      { manifest: parentFolder, rev: 1 },
      { manifest: file1.manifest, rev: 1 },
      { manifest: file2.manifest, rev: 1 },
      { manifest: file3.manifest, rev: 1 },
      { manifest: subfolder, rev: 1 },
      { manifest: file4.manifest, rev: 1 },
      { manifest: file5.manifest, rev: 1 },
    ];

    for (const item of allItemsToTrash) {
      item.manifest.trashed = true;
      const cipher = await encryptManifest(
        manifestKey,
        hexToBytes(item.manifest.id),
        item.rev + 1,
        item.manifest,
      );
      const updateRes = await fetchWithRetry(
        `${STAGING_URL}/api/items/${item.manifest.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", Cookie: authCookie },
          body: JSON.stringify({
            manifest: bytesToHex(cipher),
            expectedRev: item.rev,
          }),
        },
      );
      if (!updateRes.ok)
        throw new Error(
          `Failed to trash item ${item.manifest.name}: ${updateRes.status}`,
        );
    }
    console.log("✅ All 7 items marked as trashed in D1.");

    // 10. Perform Permanent Deletion on Parent Folder
    // Leaves-first order:
    // Subfolder files (file4, file5) -> subfolder -> parent files (file1, file2, file3) -> parent folder
    console.log(
      "\nStep 10: Permanently deleting parent folder and all contents in leaf-first order...",
    );
    const deleteOrder = [
      { id: file4.manifest.id, name: "beach.jpg", msgId: file4.messageId },
      { id: file5.manifest.id, name: "sunset.jpg", msgId: file5.messageId },
      { id: subfolderId, name: "synthetic-vacation", msgId: null },
      { id: file1.manifest.id, name: "photo_1.jpg", msgId: file1.messageId },
      { id: file2.manifest.id, name: "photo_2.jpg", msgId: file2.messageId },
      { id: file3.manifest.id, name: "photo_3.jpg", msgId: file3.messageId },
      { id: parentFolderId, name: "synthetic-photos", msgId: null },
    ];

    for (const target of deleteOrder) {
      console.log(`  Deleting item: ${target.name} (${target.id})...`);
      const delRes = await fetchWithRetry(
        `${STAGING_URL}/api/items/${target.id}`,
        {
          method: "DELETE",
          headers: { Cookie: authCookie },
        },
      );
      if (!delRes.ok)
        throw new Error(
          `DELETE /api/items/${target.id} failed: ${delRes.status}`,
        );
      const delData: any = await delRes.json();
      console.log(
        `    Result: ok=${delData.ok}, deletedChunks=${delData.deletedChunks}, failedMessages=${JSON.stringify(delData.failedMessages)}`,
      );
      if (delData.failedMessages && delData.failedMessages.length > 0) {
        throw new Error(
          `Telegram message deletion failed: ${JSON.stringify(delData.failedMessages)}`,
        );
      }
      if (target.msgId) {
        trackDeleted(target.msgId);
      }
    }

    // 11. Verification on Telegram and D1
    console.log("\nStep 11: Verifying Telegram and D1 post-deletion state...");

    // Check Telegram messages are gone
    for (const id of trackedCreated) {
      const exists = await checkMessageExists(id);
      if (exists) {
        throw new Error(
          `CRITICAL: Telegram message ${id} STILL EXISTS in Telegram channel!`,
        );
      }
    }
    console.log(
      "✅ Verified: All 5 chunk messages are completely gone from Telegram.",
    );

    // Check D1 tables
    const checkD1Cmd = `npx wrangler d1 execute ${STAGING_DB_NAME} --remote --command "SELECT count(*) as count FROM items" --json -c wrangler.staging-folder.toml`;
    const checkD1Out = JSON.parse(runCmd(checkD1Cmd));
    const itemsCount = checkD1Out[0].results[0].count;
    console.log(`D1 items count: ${itemsCount}`);
    expectEqual(itemsCount, 0, "Expected 0 items remaining in D1");

    const checkChunksCmd = `npx wrangler d1 execute ${STAGING_DB_NAME} --remote --command "SELECT count(*) as count FROM chunks" --json -c wrangler.staging-folder.toml`;
    const checkChunksOut = JSON.parse(runCmd(checkChunksCmd));
    const chunksCount = checkChunksOut[0].results[0].count;
    console.log(`D1 chunks count: ${chunksCount}`);
    expectEqual(chunksCount, 0, "Expected 0 chunks remaining in D1");

    // 13. Safety: Verify Pinned Message 255 was Untouched
    console.log("\nStep 13: Verifying pinned message state...");
    const finalChat = await tgRequest("getChat", { chat_id: TELEGRAM_CHAT_ID });
    const finalPinnedId = finalChat.pinned_message?.message_id ?? null;
    console.log("Initial pinned message ID:", initialPinnedId);
    console.log("Final pinned message ID:  ", finalPinnedId);
    expectEqual(
      initialPinnedId,
      finalPinnedId,
      "Pinned message must NOT change",
    );
    console.log(
      "✅ Verified: Telegram channel pinned message completely untouched.",
    );

    // 14. Final Reconciliation: created == deleted
    console.log(
      "\n==================================================================",
    );
    console.log(" FINAL DRILL RECONCILIATION");
    console.log(
      "==================================================================",
    );
    console.log(`Total Telegram messages created: ${trackedCreated.size}`);
    console.log(`Total Telegram messages deleted: ${trackedDeleted.size}`);
    expectEqual(
      trackedCreated.size,
      trackedDeleted.size,
      "Total created messages must equal deleted messages",
    );
    console.log(
      "✅ PERFECT 1:1 RECONCILIATION (created === deleted = 5). Zero leaked messages in Telegram!",
    );
    console.log("🎉 REAL-TELEGRAM STAGING DRILL PASSED FLAWLESSLY!\n");
  } finally {
    // Safety check: ensure any tracked created messages are deleted from Telegram if aborted midway
    for (const id of trackedCreated) {
      if (!trackedDeleted.has(id)) {
        console.log(
          `Safety cleanup: deleting un-deleted message ${id} from Telegram...`,
        );
        await tgRequest("deleteMessage", {
          chat_id: TELEGRAM_CHAT_ID,
          message_id: id,
        }).catch(() => {});
      }
    }

    // 15. Teardown: Delete Staging Worker & D1 Database
    console.log("Step 15: Tearing down staging Worker and D1 database...");
    try {
      console.log(`  Deleting staging Worker ${STAGING_WORKER_NAME}...`);
      if (fs.existsSync(STAGING_CONFIG_PATH)) {
        runCmd(
          `npx wrangler delete --name ${STAGING_WORKER_NAME} -c wrangler.staging-folder.toml --force`,
        );
      } else {
        runCmd(`npx wrangler delete --name ${STAGING_WORKER_NAME} --force`);
      }
      console.log("  ✅ Staging Worker deleted.");
    } catch (err: any) {
      console.warn("  ⚠️ Failed to delete staging worker:", err.message);
    }

    try {
      console.log(`  Deleting staging D1 database ${STAGING_DB_NAME}...`);
      runCmd(`npx wrangler d1 delete ${STAGING_DB_NAME} -y`);
      console.log("  ✅ Staging D1 database deleted.");
    } catch (err: any) {
      console.warn("  ⚠️ Failed to delete staging D1:", err.message);
    }

    if (fs.existsSync(STAGING_CONFIG_PATH)) {
      fs.unlinkSync(STAGING_CONFIG_PATH);
      console.log("  ✅ Cleaned up temporary wrangler config.");
    }
    if (fs.existsSync(TRACKED_FILE)) {
      fs.unlinkSync(TRACKED_FILE);
      console.log("  ✅ Cleaned up tracking file.");
    }
  }
}

function expectEqual(actual: any, expected: any, msg: string) {
  if (actual !== expected) {
    throw new Error(
      `ASSERTION FAILED: ${msg} (expected ${expected}, got ${actual})`,
    );
  }
}

if (require.main === module) {
  runStagingFolderDrill().catch((err) => {
    console.error("❌ Staging folder drill failed:", err);
    process.exit(1);
  });
}
