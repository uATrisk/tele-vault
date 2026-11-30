// TeleVault Cloudflare Deployment CLI
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { isDirectCliEntry, readDevVarsFile } from "./cli-utils";

export async function runDeployCLI() {
  console.log("============================================");
  console.log("       TeleVault Cloudflare Deployment      ");
  console.log("============================================\n");

  const rootDir = process.cwd();
  const workerDir = path.join(rootDir, "apps/worker");
  const devVars = readDevVarsFile(path.join(rootDir, ".dev.vars"));

  const botToken =
    process.env.TELEGRAM_BOT_TOKEN || devVars.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID || devVars.TELEGRAM_CHAT_ID;
  const accessToken = process.env.ACCESS_TOKEN || devVars.ACCESS_TOKEN;
  const sessionSecret = process.env.SESSION_SECRET || devVars.SESSION_SECRET;

  if (!botToken || !chatId || !accessToken || !sessionSecret) {
    console.error(
      "❌ Missing required secrets. Please run `npm run setup` first.",
    );
    process.exit(1);
  }

  // 0. Synchronize build commit version between worker and web
  let gitCommit = "1.0.0";
  try {
    const rawCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: rootDir,
    })
      .toString()
      .trim();
    if (/^[a-zA-Z0-9._-]+$/.test(rawCommit)) {
      gitCommit = rawCommit;
    }
  } catch {}
  fs.writeFileSync(
    path.join(workerDir, "src/version.ts"),
    `export const APP_VERSION = "${gitCommit}";\n`,
  );
  console.log(`Synced version across web & worker: ${gitCommit}`);

  // 1. Build Web App & Monorepo
  console.log(
    "Step 1: Building production Web SPA bundle and crypto package...",
  );
  execFileSync("npm", ["run", "build"], { stdio: "inherit", cwd: rootDir });
  console.log("✅ Production bundle built.\n");

  // 2. Check Wrangler Authentication
  console.log("Step 2: Checking Cloudflare authentication via Wrangler...");
  try {
    execFileSync("npx", ["wrangler", "whoami"], {
      stdio: "inherit",
      cwd: workerDir,
    });
  } catch {
    console.error(
      "❌ You are not logged into Cloudflare. Please run `npx wrangler login` first.",
    );
    process.exit(1);
  }

  // 3. Apply D1 Migrations (Remote)
  console.log(
    "\nStep 3: Applying D1 migrations on remote Cloudflare D1 database...",
  );
  try {
    execFileSync(
      "npx",
      ["wrangler", "d1", "migrations", "apply", "televault-db", "--remote"],
      {
        stdio: "inherit",
        cwd: workerDir,
      },
    );
    console.log("✅ D1 migrations applied.\n");
  } catch (err: any) {
    console.error(
      "❌ D1 migration failed! Fix the migration before deploying.",
    );
    console.error(
      "If the database does not exist yet, create it with: npx wrangler d1 create televault-db",
    );
    console.error(
      "Then paste the database_id into apps/worker/wrangler.toml before deploying.",
    );
    process.exit(1);
  }

  // 4. Set Cloudflare Secrets
  console.log("Step 4: Uploading encrypted secrets to Cloudflare Worker...");
  const secrets: Record<string, string> = {
    TELEGRAM_BOT_TOKEN: botToken,
    TELEGRAM_CHAT_ID: chatId,
    ACCESS_TOKEN: accessToken,
    SESSION_SECRET: sessionSecret,
    ENVIRONMENT: "production",
  };

  for (const [key, val] of Object.entries(secrets)) {
    try {
      execFileSync("npx", ["wrangler", "secret", "put", key], {
        input: `${val}\n`,
        stdio: ["pipe", "pipe", "pipe"],
        cwd: workerDir,
      });
      console.log(`✅ Secret ${key} set.`);
    } catch (err: any) {
      console.error(
        `❌ Failed to upload required secret ${key}:`,
        err?.message || err,
      );
      process.exit(1);
    }
  }

  // 5. Deploy Worker + Assets
  console.log("\nStep 5: Deploying Cloudflare Worker and static assets...");
  const deployOut = execFileSync("npx", ["wrangler", "deploy"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
    cwd: workerDir,
  });
  if (deployOut) process.stdout.write(deployOut);

  // 6. Post-deploy CSP & Security Headers Verification (SEC-02)
  console.log(
    "\nStep 6: Verifying security headers and CSP on deployed root and /api/health...",
  );
  const urlFromDeploy = deployOut?.match(/https:\/\/[^\s"'`]+\.workers\.dev/);
  const targetUrl = (
    process.env.DEPLOYED_URL ||
    urlFromDeploy?.[0] ||
    ""
  ).replace(/\/+$/, "");

  if (!targetUrl) {
    console.error(
      "❌ Could not determine deployed Worker URL (set DEPLOYED_URL or check wrangler deploy output).",
    );
    process.exit(1);
  }

  let verified = false;
  let lastErr = "";
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const cacheBust = Date.now();
      const rootRes = await fetch(`${targetUrl}/?_cb=${cacheBust}`, {
        method: "HEAD",
      });
      await rootRes.body?.cancel().catch(() => {});

      const healthRes = await fetch(`${targetUrl}/api/health`, {
        method: "GET",
      });
      await healthRes.body?.cancel().catch(() => {});

      const hasCsp =
        rootRes.headers.has("content-security-policy") &&
        healthRes.headers.has("content-security-policy");
      if (!hasCsp) {
        throw new Error(
          "Content-Security-Policy header is missing on / or /api/health",
        );
      }

      const hasNoSniff =
        rootRes.headers.has("x-content-type-options") &&
        healthRes.headers.has("x-content-type-options");
      if (!hasNoSniff) {
        throw new Error(
          "X-Content-Type-Options header is missing on / or /api/health",
        );
      }

      if (healthRes.status !== 200) {
        throw new Error("GET /api/health did not return HTTP 200");
      }

      console.log(
        "✅ Deployed instance verified: Content-Security-Policy, security headers, and GET /api/health are healthy.\n",
      );
      verified = true;
      break;
    } catch (err: any) {
      lastErr = err.message || String(err);
      if (attempt < 6) {
        console.log(
          `Waiting for Cloudflare deployment propagation (attempt ${attempt}/6)...`,
        );
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  if (!verified) {
    console.error("❌ POST-DEPLOY CHECK FAILED:", lastErr);
    process.exit(1);
  }

  console.log("\n============================================");
  console.log("🎉 DEPLOYMENT COMPLETE!");
  console.log(
    "Your private TeleVault instance is now live on Cloudflare Workers Free Tier!",
  );
  console.log("============================================\n");
}

if (isDirectCliEntry(import.meta.url)) {
  runDeployCLI().catch((err) => {
    console.error("Deployment failed:", err);
    process.exit(1);
  });
}
