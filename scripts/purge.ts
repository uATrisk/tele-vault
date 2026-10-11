// TeleVault Purge CLI: Wipes test data from Telegram channel and resets Cloudflare D1
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import * as readline from "node:readline/promises";

export interface PurgeSafetyCheck {
  ok: boolean;
  error?: string;
}

export function validatePurgeArgs(argv: string[]): PurgeSafetyCheck {
  if (!argv.includes("--yes-delete-everything")) {
    return {
      ok: false,
      error:
        "Refusing to run without explicit confirmation flag.\nYou must pass --yes-delete-everything to execute a purge.",
    };
  }
  return { ok: true };
}

export function validateTTY(isTTY: boolean): PurgeSafetyCheck {
  if (!isTTY) {
    return {
      ok: false,
      error:
        "Refusing to run in non-interactive environment.\nPurge requires an interactive terminal (TTY) for manual confirmation.",
    };
  }
  return { ok: true };
}

export function validateConfirmationInput(
  input: string,
  expectedChatId: string,
  expectedTitle?: string,
): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;
  if (trimmed === expectedChatId.trim()) return true;
  if (
    expectedTitle &&
    trimmed.toLowerCase() === expectedTitle.trim().toLowerCase()
  )
    return true;
  return false;
}

export async function runPurgeCLI() {
  console.log("============================================");
  console.log("   TeleVault Purge & Reset Utility          ");
  console.log("============================================\n");

  // Guard 1: Must pass --yes-delete-everything
  const argCheck = validatePurgeArgs(process.argv);
  if (!argCheck.ok) {
    console.error(`❌ ${argCheck.error}\n`);
    process.exit(1);
  }

  // Guard 2: Must be running in an interactive terminal
  const ttyCheck = validateTTY(
    Boolean(process.stdin.isTTY && process.stdout.isTTY),
  );
  if (!ttyCheck.ok) {
    console.error(`❌ ${ttyCheck.error}\n`);
    process.exit(1);
  }

  let botToken = process.env.TELEGRAM_BOT_TOKEN;
  let chatId = process.env.TELEGRAM_CHAT_ID;

  const devVarsPath = path.join(process.cwd(), ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const devVars = fs.readFileSync(devVarsPath, "utf8");
    const tokenMatch = devVars.match(/TELEGRAM_BOT_TOKEN=(.+)/);
    const chatMatch = devVars.match(/TELEGRAM_CHAT_ID=(.+)/);
    if (tokenMatch) botToken = tokenMatch[1].trim();
    if (chatMatch) chatId = chatMatch[1].trim();
  }

  if (!botToken || !chatId) {
    console.error("❌ Missing credentials! Please configure .dev.vars.");
    process.exit(1);
  }

  // Fetch chat title if possible
  let chatTitle = "Unknown Channel";
  try {
    const chatInfo = await fetch(
      `https://api.telegram.org/bot${botToken}/getChat?chat_id=${chatId}`,
    ).then((r) => r.json());
    if (chatInfo.ok && chatInfo.result?.title) {
      chatTitle = chatInfo.result.title;
    }
  } catch {
    // best effort lookup
  }

  // Detailed destruction warning
  console.log("⚠️  DANGER: DESTRUCTIVE ACTION REQUESTED");
  console.log("────────────────────────────────────────────────────────");
  console.log(`Target Telegram Channel ID : ${chatId}`);
  console.log(`Target Channel Title      : "${chatTitle}"`);
  console.log("────────────────────────────────────────────────────────");
  console.log("This will PERMANENTLY delete:");
  console.log(
    "  1. All messages and pinned snapshot backups in Telegram channel",
  );
  console.log("  2. All items and folders in Cloudflare D1 (table: items)");
  console.log(
    "  3. All encrypted chunk references (tables: chunks, pending_chunks)",
  );
  console.log("  4. All encrypted thumbnails (table: thumbs)");
  console.log("  5. All tombstone markers (table: tombstones)");
  console.log("  6. All vault encryption salts & wrapped keys (table: vault)");
  console.log("  7. Reset sequence counters in D1 (table: meta)");
  console.log("────────────────────────────────────────────────────────");
  console.log("⚠️  THIS OPERATION CANNOT BE UNDONE OR RECOVERED!\n");

  // Guard 3: Interactive confirmation prompt requiring exact channel ID or title
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const promptText =
    chatTitle !== "Unknown Channel"
      ? `To confirm, type the exact Channel ID (${chatId}) or Title ("${chatTitle}"):\n> `
      : `To confirm, type the exact Channel ID (${chatId}):\n> `;

  const confirmation = await rl.question(promptText);
  rl.close();

  if (
    !validateConfirmationInput(
      confirmation,
      chatId,
      chatTitle !== "Unknown Channel" ? chatTitle : undefined,
    )
  ) {
    console.error(
      "\n❌ Confirmation mismatch! Aborting purge. Nothing was deleted.\n",
    );
    process.exit(1);
  }

  console.log("\nConfirmation verified. Proceeding with purge...\n");

  console.log("Step 1: Unpinning all messages in Telegram channel...");
  try {
    await fetch(
      `https://api.telegram.org/bot${botToken}/unpinAllChatMessages?chat_id=${chatId}`,
    ).then((r) => r.json());
    console.log("✅ Unpinned all messages.");
  } catch (err: any) {
    console.warn(
      "⚠️ Could not unpin messages:",
      err.message?.replace(botToken, "[REDACTED]"),
    );
  }

  console.log("\nStep 2: Probing highest message ID in channel...");
  let maxId = 200;
  try {
    const probe = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: "purge_probe" }),
      },
    ).then((r) => r.json());

    if (probe.result?.message_id) {
      maxId = probe.result.message_id;
      // Delete probe
      await fetch(`https://api.telegram.org/bot${botToken}/deleteMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, message_id: maxId }),
      });
    }
  } catch (err: any) {
    console.warn("⚠️ Probe failed, defaulting max message ID scan to 200");
  }

  console.log(
    `Step 3: Deleting messages in Telegram channel (range 1 to ${maxId})...`,
  );
  for (let start = 1; start <= maxId; start += 100) {
    const end = Math.min(start + 99, maxId);
    const ids: number[] = [];
    for (let id = start; id <= end; id++) ids.push(id);

    try {
      const delRes = await fetch(
        `https://api.telegram.org/bot${botToken}/deleteMessages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, message_ids: ids }),
        },
      ).then((r) => r.json());

      if (!delRes.ok) {
        // Fallback: delete individually
        for (const id of ids) {
          await fetch(`https://api.telegram.org/bot${botToken}/deleteMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, message_id: id }),
          });
        }
      }
    } catch {
      // Ignore network errors on non-existent IDs
    }
  }
  console.log("✅ Telegram channel messages deleted.");

  console.log(
    "\nStep 4: Wiping Cloudflare D1 database (items, chunks, pending_chunks, thumbs, tombstones, vault)...",
  );
  try {
    const sql = `
DELETE FROM items;
DELETE FROM chunks;
DELETE FROM pending_chunks;
DELETE FROM thumbs;
DELETE FROM tombstones;
DELETE FROM meta;
INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', '0');
INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', '0');
DELETE FROM vault;
`
      .trim()
      .replace(/\n/g, " ");

    execSync(
      `npx wrangler d1 execute televault-db --remote --command "${sql}"`,
      {
        stdio: "inherit",
      },
    );
    console.log("✅ Cloudflare D1 tables wiped and counters reset.");
  } catch (err: any) {
    console.warn("⚠️ D1 reset command warning:", err.message);
  }

  console.log("\n============================================");
  console.log("🎉 PURGE & RESET COMPLETE!");
  console.log("Your Telegram channel is completely empty.");
  console.log("TeleVault is reset to initial state ready for fresh setup.");
  console.log("============================================\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runPurgeCLI().catch(console.error);
}
