// CLI helper to discover private channel ID from Telegram Bot API updates
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { getCliFlagValue, isDirectCliEntry } from "./cli-utils";

export interface TelegramUpdateChat {
  id: number;
  title?: string;
  type?: string;
}

export function extractLatestChannelChat(updates: any[]): TelegramUpdateChat | null {
  for (let i = updates.length - 1; i >= 0; i--) {
    const u = updates[i];
    const chat =
      u?.channel_post?.chat ||
      u?.edited_channel_post?.chat ||
      u?.my_chat_member?.chat;
    if (chat && (!chat.type || chat.type === "channel")) {
      return { id: chat.id, title: chat.title, type: chat.type };
    }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const isJson = args.includes("--json");
  let botToken = (
    getCliFlagValue(args, "--bot-token") ||
    process.env.TELEGRAM_BOT_TOKEN ||
    ""
  ).trim();

  if (!botToken) {
    if (!process.stdin.isTTY) {
      const msg = "Bot token is required via --bot-token or TELEGRAM_BOT_TOKEN.";
      if (isJson) console.log(JSON.stringify({ ok: false, error: msg }));
      else console.error(`❌ ${msg}`);
      process.exit(1);
    }
    const rl = readline.createInterface({ input, output });
    console.log("--- Telegram Channel ID Finder ---");
    console.log("1. Ensure your bot is added to the channel as an Admin.");
    console.log(
      '2. Send any dummy message (e.g. "ping") in the channel right now.\n',
    );
    botToken = (await rl.question("Enter your Telegram Bot Token: ")).trim();
    rl.close();
  }

  if (!botToken) {
    const msg = "Bot token is required.";
    if (isJson) console.log(JSON.stringify({ ok: false, error: msg }));
    else console.error(msg);
    process.exit(1);
  }

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${botToken}/getUpdates`,
    );
    const data = (await res.json()) as {
      ok: boolean;
      result?: any[];
      description?: string;
    };
    if (!data.ok || !data.result) {
      if (isJson) {
        console.log(
          JSON.stringify({
            ok: false,
            error: data.description || "Failed to query Telegram API",
          }),
        );
      } else {
        console.error("Failed to query Telegram API:", data);
      }
      process.exit(1);
    }

    const chat = extractLatestChannelChat(data.result);
    if (!chat) {
      if (isJson) {
        console.log(
          JSON.stringify({
            ok: false,
            error:
              "No channel updates found. Add the bot as admin or send a message in the private channel and retry.",
          }),
        );
        process.exit(1);
      } else {
        console.log("⚠️ No recent channel posts found in getUpdates.");
        console.log(
          "Please send a new message in the channel and re-run this command.",
        );
      }
    } else if (isJson) {
      console.log(
        JSON.stringify({
          ok: true,
          channelId: String(chat.id),
          title: chat.title || "Untitled",
        }),
      );
    } else {
      console.log(`\n✅ Found Channel: "${chat.title || "Untitled"}"`);
      console.log(`📌 Channel ID: ${chat.id}`);
      console.log("Use this ID in `npm run setup`.\n");
    }
  } catch (err: any) {
    if (isJson) {
      console.log(
        JSON.stringify({ ok: false, error: err?.message || String(err) }),
      );
    } else {
      console.error("Error fetching updates:", err);
    }
    process.exit(1);
  }
}

if (isDirectCliEntry(import.meta.url)) {
  main();
}
