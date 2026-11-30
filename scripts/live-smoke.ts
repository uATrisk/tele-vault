// TeleVault Live Smoke Test CLI
import { TelegramClient } from "../apps/worker/src/telegram";
import { runDoctor } from "../apps/worker/src/doctor";
import {
  createVault,
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  randomBytes,
  bytesToHex,
} from "@televault/crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isDirectCliEntry, readDevVarsFile } from "./cli-utils";

export async function runLiveSmokeCLI() {
  console.log("============================================");
  console.log("   TeleVault Live Smoke Test (Telegram)     ");
  console.log("============================================\n");

  const devVars = readDevVarsFile(path.join(process.cwd(), ".dev.vars"));
  const botToken =
    process.env.TELEGRAM_BOT_TOKEN || devVars.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID || devVars.TELEGRAM_CHAT_ID;
  const envMode = process.env.ENVIRONMENT || "dev";
  const apiBase = process.env.TELEGRAM_API_BASE || devVars.TELEGRAM_API_BASE;

  if (!botToken || !chatId) {
    console.error("❌ Missing credentials! Please run `npm run setup` first.");
    process.exit(1);
  }

  const tg = new TelegramClient({
    DB: null as any,
    TELEGRAM_BOT_TOKEN: botToken,
    TELEGRAM_CHAT_ID: chatId,
    ACCESS_TOKEN: "",
    SESSION_SECRET: "",
    ENVIRONMENT: envMode,
    TELEGRAM_API_BASE: apiBase,
  });

  // 1. Run Doctor Check
  console.log("Step 1: Running Telegram Doctor diagnostics...");
  const doctorReport = await runDoctor(tg);
  if (!doctorReport.ok) {
    console.error(
      "❌ Doctor check failed! Please fix your Telegram channel configuration.",
    );
    process.exit(1);
  }
  console.log("✅ Doctor check passed (channel is private, bot is admin).\n");

  // 2. Ephemeral Vault & Test Ciphertext
  console.log("Step 2: Generating ephemeral test vault and test chunk...");
  const testPass = "ephemeral-smoke-test-passphrase-2026";
  const { masterKey } = await createVault(testPass, 100_000);

  const fileIdBytes = randomBytes(16);
  const fileIdHex = bytesToHex(fileIdBytes);
  const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

  const samplePlaintext = new TextEncoder().encode(
    "TeleVault Live Smoke Test payload verified at " + new Date().toISOString(),
  );

  const encryptedChunk = await encryptChunk(
    fileKey,
    fileIdBytes,
    0,
    1,
    samplePlaintext,
  );
  console.log(
    `✅ Chunk encrypted: ${encryptedChunk.length} bytes (IV + Ciphertext + Tag)\n`,
  );

  // 3-5. Upload -> Download/Decrypt -> Guarantee cleanup
  console.log(
    "Step 3: Uploading encrypted test document to Telegram channel...",
  );
  const uploadRes = await tg.sendDocument(encryptedChunk, `${fileIdHex}.bin`);
  console.log(
    `✅ Uploaded to Telegram! Message ID: ${uploadRes.messageId}, File ID: ${uploadRes.fileId}\n`,
  );

  try {
    console.log(
      "Step 4: Downloading chunk from Telegram and decrypting in WebCrypto...",
    );
    const filePath = await tg.getFile(uploadRes.fileId);
    const streamRes = await tg.getDownloadStream(filePath);
    const downloadedBytes = new Uint8Array(await streamRes.arrayBuffer());
    const decryptedBytes = await decryptChunk(
      fileKey,
      fileIdBytes,
      0,
      1,
      downloadedBytes,
    );

    const decryptedText = new TextDecoder().decode(decryptedBytes);
    const expectedText = new TextDecoder().decode(samplePlaintext);

    if (decryptedText !== expectedText) {
      throw new Error(
        "Decrypted payload mismatch! Integrity verification failed.",
      );
    }
    console.log(
      `✅ Decryption successful! Verified payload: "${decryptedText}"\n`,
    );
  } finally {
    console.log("Step 5: Cleaning up test message from Telegram channel...");
    await tg
      .deleteMessage(uploadRes.messageId)
      .then(() =>
        console.log(
          `✅ Test message ${uploadRes.messageId} deleted successfully.\n`,
        ),
      )
      .catch((e: Error) =>
        console.warn(
          `⚠️ Could not clean up test message ${uploadRes.messageId}: ${e.message}`,
        ),
      );
  }

  // 6. 15 MiB Single-Chunk Stress Test
  console.log(
    "Step 6: Running 15 MiB single-chunk upload and verification test...",
  );
  const SIZE_15_MB = 15 * 1024 * 1024;
  const chunk15 = Buffer.alloc(SIZE_15_MB);
  chunk15.fill(0x3c);
  const hash15Expected = (await import("node:crypto"))
    .createHash("sha256")
    .update(chunk15)
    .digest("hex");

  const fileId15Bytes = randomBytes(16);
  const fileId15Hex = bytesToHex(fileId15Bytes);
  const fileKey15 = await deriveSubkey(masterKey, `file/${fileId15Hex}`);
  const enc15 = await encryptChunk(
    fileKey15,
    fileId15Bytes,
    0,
    1,
    new Uint8Array(chunk15),
  );

  const upload15Res = await tg.sendDocument(enc15, `${fileId15Hex}.bin`);
  console.log(
    `✅ 15 MiB chunk uploaded! Message ID: ${upload15Res.messageId}, File ID: ${upload15Res.fileId}`,
  );

  try {
    const filePath15 = await tg.getFile(upload15Res.fileId);
    const stream15 = await tg.getDownloadStream(filePath15);
    const downloaded15 = new Uint8Array(await stream15.arrayBuffer());
    const dec15 = await decryptChunk(
      fileKey15,
      fileId15Bytes,
      0,
      1,
      downloaded15,
    );
    const hash15Actual = (await import("node:crypto"))
      .createHash("sha256")
      .update(dec15)
      .digest("hex");

    if (hash15Actual !== hash15Expected) {
      throw new Error(
        "15 MiB chunk SHA-256 mismatch! Integrity verification failed.",
      );
    }
    console.log(
      `✅ 15 MiB chunk decrypted & SHA-256 verified identically: ${hash15Actual}`,
    );
  } finally {
    await tg
      .deleteMessage(upload15Res.messageId)
      .then(() =>
        console.log(
          `✅ 15 MiB test message ${upload15Res.messageId} cleaned up.\n`,
        ),
      )
      .catch((e: Error) =>
        console.warn(
          `⚠️ Could not clean up 15 MiB test message ${upload15Res.messageId}: ${e.message}`,
        ),
      );
  }

  // 7. 40 MB Multi-Chunk Stress Test (3 Chunks: 16 MiB, 16 MiB, 8 MiB)
  console.log("Step 7: Running 40 MB multi-chunk upload test (3 chunks)...");
  const SIZE_40_MB = 40 * 1024 * 1024;
  const CHUNK_SIZE = 16 * 1024 * 1024;
  const totalChunks40 = Math.ceil(SIZE_40_MB / CHUNK_SIZE); // 3 chunks
  const fileId40Bytes = randomBytes(16);
  const fileId40Hex = bytesToHex(fileId40Bytes);
  const fileKey40 = await deriveSubkey(masterKey, `file/${fileId40Hex}`);

  const uploadedMsgIds: number[] = [];
  const uploadedFileIds: string[] = [];
  const fullPlainHasher = (await import("node:crypto")).createHash("sha256");

  // Wrap upload + verify in try...finally so cleanup always runs even if we crash midway.
  try {
    for (let cIdx = 0; cIdx < totalChunks40; cIdx++) {
      const start = cIdx * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, SIZE_40_MB);
      const sliceLen = end - start;
      const sliceBuf = Buffer.alloc(sliceLen, (cIdx * 53 + 19) & 0xff);
      fullPlainHasher.update(sliceBuf);

      const encSlice = await encryptChunk(
        fileKey40,
        fileId40Bytes,
        cIdx,
        totalChunks40,
        new Uint8Array(sliceBuf),
      );
      const upSlice = await tg.sendDocument(
        encSlice,
        `${fileId40Hex}_${cIdx}.bin`,
      );
      uploadedMsgIds.push(upSlice.messageId);
      uploadedFileIds.push(upSlice.fileId);
      console.log(
        `  Uploaded chunk ${cIdx + 1}/${totalChunks40} (${(sliceLen / (1024 * 1024)).toFixed(1)} MiB) -> msg ${upSlice.messageId}`,
      );
    }
    const expected40Hash = fullPlainHasher.digest("hex");

    // Download, decrypt and verify multi-chunk stream
    console.log("Downloading and verifying 40 MB multi-chunk stream...");
    const decStreamHasher = (await import("node:crypto")).createHash("sha256");
    for (let cIdx = 0; cIdx < totalChunks40; cIdx++) {
      const fPath = await tg.getFile(uploadedFileIds[cIdx]);
      const dStream = await tg.getDownloadStream(fPath);
      const dBytes = new Uint8Array(await dStream.arrayBuffer());
      const decSlice = await decryptChunk(
        fileKey40,
        fileId40Bytes,
        cIdx,
        totalChunks40,
        dBytes,
      );
      decStreamHasher.update(decSlice);
    }
    const actual40Hash = decStreamHasher.digest("hex");
    if (actual40Hash !== expected40Hash) {
      throw new Error(
        "40 MB multi-chunk stream SHA-256 mismatch! Integrity verification failed.",
      );
    }
    console.log(`✅ 40 MB multi-chunk verified byte-for-byte: ${actual40Hash}`);
  } finally {
    // Best-effort cleanup: delete every uploaded test message even if the test fails or crashes.
    if (uploadedMsgIds.length > 0) {
      console.log(
        `Cleaning up ${uploadedMsgIds.length} test messages from Telegram (best-effort)...`,
      );
      for (const msgId of uploadedMsgIds) {
        await tg
          .deleteMessage(msgId)
          .catch((e: Error) =>
            console.warn(
              `  ⚠️ Could not delete message ${msgId}: ${e.message}`,
            ),
          );
      }
      console.log(
        `✅ All ${uploadedMsgIds.length} multi-chunk messages deleted from Telegram.\n`,
      );
    }
  }

  console.log("============================================");
  console.log("🎉 LIVE SMOKE TEST 100% SUCCESSFUL!");
  console.log(
    "Small, 15 MiB single-chunk, and 40 MB multi-chunk flows fully verified.",
  );
  console.log("============================================\n");
}

if (isDirectCliEntry(import.meta.url)) {
  runLiveSmokeCLI().catch((err) => {
    console.error("❌ Live smoke test failed:", err);
    process.exit(1);
  });
}
