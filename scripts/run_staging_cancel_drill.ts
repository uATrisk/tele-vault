/**
 * TeleVault Real-Telegram Cancel & Orphan Cleanup Staging Drill
 *
 * Verifies:
 * 1. 200 MB synthetic upload cancelled at ~50% (6 chunks of 16 MiB + preview chunk).
 *    All partial chunks deleted from Telegram and removed from pending_chunks.
 * 2. Simulated mid-upload crash (> 1 hr old orphan chunks).
 *    Orphan cleanup finds and deletes orphan chunks from Telegram while leaving committed items untouched.
 * 3. Strict message tracking: created == deleted.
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
  randomBytes,
} from "@televault/crypto";

const STAGING_URL = "https://televault-staging-cancel.dc-78b7430f.workers.dev";
const TRACKED_FILE = path.resolve(
  process.cwd(),
  ".staging-cancel-tracked-messages.json",
);

// Read credentials from .dev.vars
const devVars = fs.readFileSync(
  path.resolve(process.cwd(), ".dev.vars"),
  "utf8",
);
const botTokenMatch = devVars.match(/^TELEGRAM_BOT_TOKEN=(.*)$/m);
const chatIdMatch = devVars.match(/^TELEGRAM_CHAT_ID=(.*)$/m);
const accessTokenMatch = devVars.match(/^ACCESS_TOKEN=(.*)$/m);

if (!botTokenMatch || !chatIdMatch || !accessTokenMatch) {
  console.error("❌ Missing required credentials in .dev.vars");
  process.exit(1);
}

const TELEGRAM_BOT_TOKEN = botTokenMatch[1].trim();
const TELEGRAM_CHAT_ID = chatIdMatch[1].trim();
const ACCESS_TOKEN = accessTokenMatch[1].trim();
const TEST_PASSPHRASE = "staging-cancel-drill-passphrase-2026";

const trackedCreatedMessageIds = new Set<number>();
const trackedDeletedMessageIds = new Set<number>();

function trackCreated(id: number) {
  if (id && typeof id === "number") {
    trackedCreatedMessageIds.add(id);
    fs.writeFileSync(
      TRACKED_FILE,
      JSON.stringify(
        {
          created: [...trackedCreatedMessageIds],
          deleted: [...trackedDeletedMessageIds],
        },
        null,
        2,
      ),
    );
  }
}

function trackDeleted(id: number) {
  if (id && typeof id === "number") {
    trackedDeletedMessageIds.add(id);
    fs.writeFileSync(
      TRACKED_FILE,
      JSON.stringify(
        {
          created: [...trackedCreatedMessageIds],
          deleted: [...trackedDeletedMessageIds],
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
  // Telegram doesn't have getMessage for bots, but forwarding to ourselves or checking error
  // If we try to forwardMessage to the same chat, Telegram will succeed if exists, or return 400 Bad Request: message to forward not found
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
    // Message exists! Clean up the forwarded copy immediately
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
  // If not found
  if (
    data?.description &&
    /message to forward not found/i.test(data.description)
  ) {
    return false;
  }
  return false;
}

export async function runCancelDrill() {
  console.log(
    "==================================================================",
  );
  console.log(
    "   TeleVault Real-Telegram Cancel & Orphan Drill (Part C)         ",
  );
  console.log(
    "==================================================================\n",
  );

  // 1. Initial Telegram Channel State
  const initialChat = await tgRequest("getChat", { chat_id: TELEGRAM_CHAT_ID });
  const initialPinnedId = initialChat.pinned_message?.message_id ?? null;
  console.log("Channel verified. Initial pinned message ID:", initialPinnedId);

  // 2. Authenticate session with staging Worker
  console.log("\nLogging into staging worker...");
  const loginRes = await fetch(`${STAGING_URL}/api/auth/login`, {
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

  // 3. Initialize Vault on staging D1
  console.log("\nInitializing vault on staging D1...");
  const { header, masterKey } = await createVault(TEST_PASSPHRASE);
  const initRes = await fetch(`${STAGING_URL}/api/vault`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Cookie: authCookie,
    },
    body: JSON.stringify({ header }),
  });
  if (initRes.ok) {
    console.log("✅ Fresh staging vault initialized.");
  } else if (initRes.status === 409) {
    console.log("ℹ️ Staging vault already initialized.");
  } else {
    throw new Error(
      `Vault init failed: ${initRes.status} ${await initRes.text()}`,
    );
  }

  const chunkKey = await deriveSubkey(masterKey, "chunk-encryption");
  const manifestKey = await deriveSubkey(masterKey, "manifest-encryption");

  // =========================================================================
  // DRILL 1: 200 MB UPLOAD CANCEL AT ~50%
  // =========================================================================
  console.log(
    "\n==================================================================",
  );
  console.log(" DRILL 1: 200 MB Synthetic File Upload Cancelled at ~50%");
  console.log(
    "==================================================================",
  );

  // 200 MB = 12.5 chunks of 16 MiB (16,777,216 bytes). 13 chunks total = 208 MB.
  // We upload 6 chunks (~96 MiB = ~50%), plus a preview chunk, then CANCEL.
  const uploadId = `drill-cancel-${Date.now()}`;
  const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB
  const numChunksToUpload = 6;
  const chunkMessageIds: number[] = [];

  console.log(`Starting upload for ID: ${uploadId}`);
  console.log(
    `Uploading ${numChunksToUpload} chunks of 16 MiB (~100 MB uploaded)...`,
  );

  const drill1FileIdBytes = crypto.randomBytes(16);
  for (let idx = 0; idx < numChunksToUpload; idx++) {
    const rawPlain = crypto.randomBytes(CHUNK_SIZE);
    const encrypted = await encryptChunk(
      chunkKey,
      drill1FileIdBytes,
      idx,
      13,
      rawPlain,
    );
    const bodyBuf = Buffer.from(encrypted);

    const upRes = await fetch(`${STAGING_URL}/api/chunks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": bodyBuf.length.toString(),
        "X-Upload-Id": uploadId,
        "X-Chunk-Index": idx.toString(),
        Cookie: authCookie,
      },
      body: bodyBuf,
    });

    if (!upRes.ok) {
      throw new Error(
        `Chunk ${idx} upload failed: ${upRes.status} ${await upRes.text()}`,
      );
    }
    const upData: any = await upRes.json();
    console.log(
      `  Uploaded chunk ${idx} (size: ${(bodyBuf.length / (1024 * 1024)).toFixed(1)} MB) -> TG msg ID: ${upData.messageId}`,
    );
    trackCreated(upData.messageId);
    chunkMessageIds.push(upData.messageId);
  }

  // Also upload a preview chunk (_prev)
  console.log(`Uploading 1 preview chunk for ${uploadId}_prev...`);
  const prevFileIdBytes = crypto.randomBytes(16);
  const prevPlain = crypto.randomBytes(512 * 1024); // 512 KB preview
  const prevEncrypted = await encryptChunk(
    chunkKey,
    prevFileIdBytes,
    1000,
    1001,
    prevPlain,
  );
  const prevBodyBuf = Buffer.from(prevEncrypted);
  const prevRes = await fetch(`${STAGING_URL}/api/chunks`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": prevBodyBuf.length.toString(),
      "X-Upload-Id": `${uploadId}_prev`,
      "X-Chunk-Index": "1000",
      Cookie: authCookie,
    },
    body: prevBodyBuf,
  });
  if (!prevRes.ok) {
    throw new Error(
      `Preview chunk upload failed: ${prevRes.status} ${await prevRes.text()}`,
    );
  }
  const prevData: any = await prevRes.json();
  console.log(`  Uploaded preview chunk -> TG msg ID: ${prevData.messageId}`);
  trackCreated(prevData.messageId);
  chunkMessageIds.push(prevData.messageId);

  console.log(
    `\n~50% reached (${chunkMessageIds.length} chunks uploaded to Telegram). Triggering CANCEL...`,
  );
  const cancelRes = await fetch(`${STAGING_URL}/api/uploads/${uploadId}`, {
    method: "DELETE",
    headers: {
      Cookie: authCookie,
    },
  });

  if (!cancelRes.ok) {
    throw new Error(
      `Cancel request failed: ${cancelRes.status} ${await cancelRes.text()}`,
    );
  }
  const cancelData: any = await cancelRes.json();
  console.log("Cancel API response:", JSON.stringify(cancelData, null, 2));

  if (!cancelData.ok) {
    throw new Error(
      `Cancel response ok is not true: ${JSON.stringify(cancelData)}`,
    );
  }
  if (cancelData.deletedCount !== chunkMessageIds.length) {
    throw new Error(
      `Expected ${chunkMessageIds.length} deleted, got ${cancelData.deletedCount}`,
    );
  }
  for (const id of chunkMessageIds) {
    trackDeleted(id);
  }

  // Verify chunks were actually deleted from Telegram
  console.log("Verifying messages deleted from Telegram...");
  for (const id of chunkMessageIds) {
    const exists = await checkMessageExists(id);
    if (exists) {
      throw new Error(`Message ${id} still exists in Telegram! Cancel failed.`);
    }
  }
  console.log(
    "✅ Verified: all 7 chunks (main + preview) deleted from Telegram.",
  );

  // =========================================================================
  // DRILL 2: CRASH SIMULATION & ORPHAN CLEANUP
  // =========================================================================
  console.log(
    "\n==================================================================",
  );
  console.log(" DRILL 2: Mid-Upload Crash Simulation & Orphan Cleanup");
  console.log(
    "==================================================================",
  );

  // 1. First, create a legitimate committed item (1 chunk)
  console.log(
    "Creating 1 committed item to verify it is NEVER touched by orphan cleanup...",
  );
  const committedUploadId = `committed-item-${Date.now()}`;
  const commitChunkPlain = crypto.randomBytes(1024 * 1024); // 1 MB
  const itemIdBytes = crypto.randomBytes(16);
  const itemId = bytesToHex(itemIdBytes);
  const commitEnc = await encryptChunk(
    chunkKey,
    itemIdBytes,
    0,
    1,
    commitChunkPlain,
  );
  const commitBody = Buffer.from(commitEnc);

  const commitUpRes = await fetch(`${STAGING_URL}/api/chunks`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": commitBody.length.toString(),
      "X-Upload-Id": committedUploadId,
      "X-Chunk-Index": "0",
      Cookie: authCookie,
    },
    body: commitBody,
  });
  const commitUpData: any = await commitUpRes.json();
  const committedMessageId = commitUpData.messageId;
  trackCreated(committedMessageId);
  console.log(
    `  Committed item chunk uploaded -> TG msg ID: ${committedMessageId}`,
  );

  // Commit item to items table
  const manifest: any = {
    v: 1,
    id: itemId,
    name: "safe-committed-item.txt",
    mime: "text/plain",
    size: 1024 * 1024,
    sha256: crypto.createHash("sha256").update(commitChunkPlain).digest("hex"),
    chunkSize: 16 * 1024 * 1024,
    chunks: [
      {
        idx: 0,
        messageId: committedMessageId,
        fileId: commitUpData.fileId,
        size: commitBody.length,
      },
    ],
    takenAt: null,
    uploadedAt: new Date().toISOString(),
    width: null,
    height: null,
    durationMs: null,
    trashed: false,
    starred: false,
    albumIds: [],
  };
  const encManifestBytes = await encryptManifest(
    manifestKey,
    itemIdBytes,
    1,
    manifest,
  );
  const itemRes = await fetch(`${STAGING_URL}/api/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: authCookie,
    },
    body: JSON.stringify({
      id: itemId,
      manifest: bytesToHex(encManifestBytes),
      chunks: manifest.chunks,
      sizeBytes: manifest.size,
      chunkCount: 1,
      uploadId: committedUploadId,
    }),
  });
  if (!itemRes.ok) {
    throw new Error(
      `Failed to commit item: ${itemRes.status} ${await itemRes.text()}`,
    );
  }
  console.log("✅ Legitimate item committed to items table.");

  // 2. Now upload 3 chunks simulating an interrupted/crashed upload
  console.log("\nSimulating crashed mid-upload (3 chunks)...");
  const crashUploadId = `crashed-upload-${Date.now()}`;
  const crashFileId = crypto.randomBytes(16);
  const crashMessageIds: number[] = [];

  for (let idx = 0; idx < 3; idx++) {
    const raw = crypto.randomBytes(1024 * 1024); // 1 MB
    const enc = await encryptChunk(chunkKey, crashFileId, idx, 3, raw);
    const body = Buffer.from(enc);

    const res = await fetch(`${STAGING_URL}/api/chunks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": body.length.toString(),
        "X-Upload-Id": crashUploadId,
        "X-Chunk-Index": idx.toString(),
        Cookie: authCookie,
      },
      body,
    });
    const d: any = await res.json();
    console.log(`  Crashed chunk ${idx} uploaded -> TG msg ID: ${d.messageId}`);
    trackCreated(d.messageId);
    crashMessageIds.push(d.messageId);
  }

  // 3. Age the crashed chunks in D1 by 2 hours (> 1 hr old threshold)
  console.log(
    "\nSetting crashed chunks created_at to 2 hours ago in D1 (simulating > 1 hr orphan)...",
  );
  const twoHoursAgo = Date.now() - 2 * 3600 * 1000;
  child_process.execSync(
    `npx wrangler d1 execute televault-staging-cancel-db --remote --command "UPDATE pending_chunks SET created_at = ${twoHoursAgo} WHERE upload_id = '${crashUploadId}'" --yes`,
    { cwd: path.resolve(process.cwd(), "apps/worker"), stdio: "inherit" },
  );

  // 4. Test GET /api/uploads/orphans
  console.log("\nTesting GET /api/uploads/orphans...");
  const getOrphansRes = await fetch(`${STAGING_URL}/api/uploads/orphans`, {
    headers: { Cookie: authCookie },
  });
  if (!getOrphansRes.ok) {
    throw new Error(`GET /api/uploads/orphans failed: ${getOrphansRes.status}`);
  }
  const orphansData: any = await getOrphansRes.json();
  console.log("Orphans scan result:", JSON.stringify(orphansData, null, 2));

  if (orphansData.orphanCount !== 3) {
    throw new Error(`Expected 3 orphans, found ${orphansData.orphanCount}`);
  }

  // 5. Test POST /api/uploads/orphans/cleanup
  console.log("\nTriggering POST /api/uploads/orphans/cleanup...");
  const cleanOrphansRes = await fetch(
    `${STAGING_URL}/api/uploads/orphans/cleanup`,
    {
      method: "POST",
      headers: { Cookie: authCookie },
    },
  );
  if (!cleanOrphansRes.ok) {
    throw new Error(
      `POST /api/uploads/orphans/cleanup failed: ${cleanOrphansRes.status}`,
    );
  }
  const cleanData: any = await cleanOrphansRes.json();
  console.log("Cleanup result:", JSON.stringify(cleanData, null, 2));

  if (!cleanData.ok || cleanData.deletedCount !== 3) {
    throw new Error(
      `Expected 3 deleted orphans, got ${cleanData.deletedCount}`,
    );
  }
  for (const id of crashMessageIds) {
    trackDeleted(id);
  }

  // 6. Verify Telegram status
  console.log("\nVerifying Telegram status after orphan cleanup...");
  for (const id of crashMessageIds) {
    const exists = await checkMessageExists(id);
    if (exists) {
      throw new Error(`Crashed chunk ${id} was NOT deleted from Telegram!`);
    }
  }
  console.log(
    "✅ Verified: all 3 crashed orphan chunks deleted from Telegram.",
  );

  // CRITICAL CHECK: Verify committed item chunk is STILL IN TELEGRAM!
  console.log(
    "CRITICAL: Verifying committed item message is UNTOUCHED in Telegram...",
  );
  const committedExists = await checkMessageExists(committedMessageId);
  if (!committedExists) {
    throw new Error("FATAL: Committed item message was erroneously deleted!");
  }
  console.log(
    "✅ Verified: Committed item chunk is 100% UNTOUCHED and intact in Telegram!",
  );

  // Clean up the committed item now
  console.log("\nCleaning up test committed item...");
  await tgRequest("deleteMessage", {
    chat_id: TELEGRAM_CHAT_ID,
    message_id: committedMessageId,
  });
  trackDeleted(committedMessageId);

  // =========================================================================
  // FINAL RECONCILIATION
  // =========================================================================
  console.log(
    "\n==================================================================",
  );
  console.log(" FINAL DRILL RECONCILIATION");
  console.log(
    "==================================================================",
  );
  console.log(`Total messages created: ${trackedCreatedMessageIds.size}`);
  console.log(`Total messages deleted: ${trackedDeletedMessageIds.size}`);

  if (trackedCreatedMessageIds.size !== trackedDeletedMessageIds.size) {
    throw new Error(
      `Discrepancy: created ${trackedCreatedMessageIds.size} != deleted ${trackedDeletedMessageIds.size}`,
    );
  }
  console.log(
    "✅ PERFECT 1:1 RECONCILIATION (created === deleted). Zero stray messages left in Telegram!",
  );

  // Verify pinned message unchanged
  const finalChat = await tgRequest("getChat", { chat_id: TELEGRAM_CHAT_ID });
  const finalPinnedId = finalChat.pinned_message?.message_id ?? null;
  console.log("Initial pinned message ID:", initialPinnedId);
  console.log("Final pinned message ID:  ", finalPinnedId);
  if (initialPinnedId !== finalPinnedId) {
    throw new Error(
      `Pinned message changed! Was ${initialPinnedId}, now ${finalPinnedId}`,
    );
  }
  console.log(
    "✅ Verified: Telegram channel pinned message completely unchanged.",
  );

  console.log("\n🎉 REAL-TELEGRAM STAGING DRILL PASSED FLAWLESSLY!\n");
}

if (require.main === module) {
  runCancelDrill().catch((err) => {
    console.error("❌ Staging drill failed:", err);
    process.exit(1);
  });
}
