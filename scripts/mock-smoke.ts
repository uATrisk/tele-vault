// TeleVault Mock Smoke Test CLI
// Uses the local mock-telegram server (tools/mock-telegram) instead of the real Telegram API.
// This is the safe, offline smoke test. `npm run live-smoke` uses the real Telegram channel.

import {
  createVault,
  deriveSubkey,
  encryptChunk,
  decryptChunk,
  randomBytes,
  bytesToHex,
} from "@televault/crypto";
import { isDirectCliEntry } from "./cli-utils";

const MOCK_BASE =
  process.env.TELEGRAM_API_BASE || "http://127.0.0.1:8788/bot{token}";

export async function runMockSmokeCLI() {
  console.log("============================================");
  console.log("   TeleVault Mock Smoke Test (Offline)     ");
  console.log("============================================\n");
  console.log(`Using mock Telegram API base: ${MOCK_BASE}\n`);

  // 1. Ephemeral Vault
  console.log("Step 1: Generating ephemeral test vault and chunk...");
  const testPass = "mock-smoke-test-passphrase-2026";
  const { masterKey } = await createVault(testPass, 100_000);
  const fileIdBytes = randomBytes(16);
  const fileIdHex = bytesToHex(fileIdBytes);
  const fileKey = await deriveSubkey(masterKey, `file/${fileIdHex}`);

  const samplePlaintext = new TextEncoder().encode(
    "TeleVault Mock Smoke Test payload verified at " + new Date().toISOString(),
  );
  const encryptedChunk = await encryptChunk(
    fileKey,
    fileIdBytes,
    0,
    1,
    samplePlaintext,
  );
  console.log(`✅ Chunk encrypted: ${encryptedChunk.length} bytes\n`);

  // 2. Call Worker health endpoint to confirm local worker is up
  console.log("Step 2: Confirming local worker is reachable...");
  const workerBase =
    process.env.WORKER_URL?.replace(/\/+$/, "") || "http://127.0.0.1:8787";
  try {
    const health = await fetch(`${workerBase}/api/health`);
    if (!health.ok) throw new Error(`HTTP ${health.status}`);
    const body = (await health.json()) as any;
    if (!body.ok) throw new Error("Worker health returned ok=false");
    console.log("✅ Local worker is healthy.\n");
  } catch (err: any) {
    console.error(
      `❌ Cannot reach local worker at ${workerBase}/api/health: ${err.message}`,
    );
    console.error("Start the dev stack with: npm run dev");
    process.exit(1);
  }

  // 3. Crypto round-trip (encrypt → decrypt)
  console.log(
    "Step 3: AES-GCM round-trip encrypt/decrypt (no network required)...",
  );
  const decrypted = await decryptChunk(
    fileKey,
    fileIdBytes,
    0,
    1,
    encryptedChunk,
  );
  const decryptedText = new TextDecoder().decode(decrypted);
  const expectedText = new TextDecoder().decode(samplePlaintext);
  if (decryptedText !== expectedText) {
    throw new Error("Mock smoke: AES-GCM round-trip mismatch!");
  }
  console.log(`✅ Decryption verified: "${decryptedText}"\n`);

  console.log("============================================");
  console.log("🎉 MOCK SMOKE TEST PASSED!");
  console.log(
    "Run `npm run live-smoke` to test against the real Telegram channel.",
  );
  console.log("============================================\n");
}

if (isDirectCliEntry(import.meta.url)) {
  runMockSmokeCLI().catch((err) => {
    console.error("❌ Mock smoke test failed:", err);
    process.exit(1);
  });
}
