// TeleVault Cloudflare Deployment CLI
import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export async function runDeployCLI() {
  console.log("============================================");
  console.log("       TeleVault Cloudflare Deployment      ");
  console.log("============================================\n");

  const rootDir = process.cwd();
  const workerDir = path.join(rootDir, "apps/worker");
  const devVarsPath = path.join(rootDir, ".dev.vars");

  let botToken = process.env.TELEGRAM_BOT_TOKEN;
  let chatId = process.env.TELEGRAM_CHAT_ID;
  let accessToken = process.env.ACCESS_TOKEN;
  let sessionSecret = process.env.SESSION_SECRET;

  if (fs.existsSync(devVarsPath)) {
    const devVars = fs.readFileSync(devVarsPath, "utf8");
    const tokenMatch = devVars.match(/TELEGRAM_BOT_TOKEN=(.+)/);
    const chatMatch = devVars.match(/TELEGRAM_CHAT_ID=(.+)/);
    const accessMatch = devVars.match(/ACCESS_TOKEN=(.+)/);
    const sessionMatch = devVars.match(/SESSION_SECRET=(.+)/);

    if (tokenMatch) botToken = tokenMatch[1].trim();
    if (chatMatch) chatId = chatMatch[1].trim();
    if (accessMatch) accessToken = accessMatch[1].trim();
    if (sessionMatch) sessionSecret = sessionMatch[1].trim();
  }

  if (!botToken || !chatId || !accessToken || !sessionSecret) {
    console.error(
      "❌ Missing required secrets. Please run `npm run setup` first.",
    );
    process.exit(1);
  }

  // 0. Synchronize build commit version between worker and web
  let gitCommit = "1.0.0";
  try {
    gitCommit = execSync("git rev-parse --short HEAD", { cwd: rootDir })
      .toString()
      .trim();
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
  execSync("npm run build", { stdio: "inherit", cwd: rootDir });
  console.log("✅ Production bundle built.\n");

  // 2. Check Wrangler Authentication
  console.log("Step 2: Checking Cloudflare authentication via Wrangler...");
  try {
    execSync("npx wrangler whoami", { stdio: "inherit", cwd: workerDir });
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
    execSync("npx wrangler d1 migrations apply televault-db --remote", {
      stdio: "inherit",
      cwd: workerDir,
    });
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
      execSync(`echo "${val}" | npx wrangler secret put ${key}`, {
        stdio: "pipe",
        cwd: workerDir,
      });
      console.log(`✅ Secret ${key} set.`);
    } catch {
      console.warn(`⚠️ Could not automatically pipe secret ${key}.`);
    }
  }

  // 5. Deploy Worker + Assets
  console.log("\nStep 5: Deploying Cloudflare Worker and static assets...");
  execSync("npx wrangler deploy", { stdio: "inherit", cwd: workerDir });

  // 6. Post-deploy CSP & Security Headers Verification (SEC-02)
  console.log(
    "\nStep 6: Verifying security headers and CSP on deployed root and /api/health...",
  );
  const targetUrl =
    process.env.DEPLOYED_URL || "https://televault.dc-78b7430f.workers.dev";

  let verified = false;
  let lastErr = "";
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const cacheBust = Date.now();
      const rawHeaders = execSync(`curl -sI "${targetUrl}/?_cb=${cacheBust}"`, {
        encoding: "utf8",
      });
      const healthHeaders = execSync(`curl -sI "${targetUrl}/api/health"`, {
        encoding: "utf8",
      });
      const lower = rawHeaders.toLowerCase();
      const healthLower = healthHeaders.toLowerCase();

      if (
        !lower.includes("content-security-policy") &&
        !healthLower.includes("content-security-policy")
      ) {
        throw new Error(
          "Content-Security-Policy header is missing on deployed endpoints",
        );
      }
      if (
        !lower.includes("x-content-type-options") &&
        !healthLower.includes("x-content-type-options")
      ) {
        throw new Error("X-Content-Type-Options header is missing");
      }
      if (!healthHeaders.includes("200")) {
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
        execSync("sleep 3");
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

if (import.meta.url === `file://${process.argv[1]}`) {
  runDeployCLI().catch((err) => {
    console.error("Deployment failed:", err);
    process.exit(1);
  });
}
