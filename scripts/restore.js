import { isDirectCliEntry, readDevVarsFile } from "./cli-utils";
export function isLocalHostname(urlStr) {
    try {
        const parsed = new URL(urlStr);
        const host = parsed.hostname.toLowerCase();
        return (host === "localhost" ||
            host === "127.0.0.1" ||
            host === "::1" ||
            host === "[::1]");
    }
    catch {
        return false;
    }
}
export function parseRestoreArgs(argv) {
    return {
        force: argv.includes("--force"),
        remote: argv.includes("--remote"),
        yes: argv.includes("--yes"),
    };
}
export async function runRestoreCLI(options = {}) {
    console.log("============================================");
    console.log("   TeleVault Disaster Recovery Assistant    ");
    console.log("============================================\n");
    const parsed = parseRestoreArgs(process.argv);
    const force = options.force ?? parsed.force;
    const remote = options.remote ?? parsed.remote;
    const yes = options.yes ?? parsed.yes;
    const devVars = readDevVarsFile();
    let accessToken = options.accessToken || process.env.ACCESS_TOKEN || devVars.ACCESS_TOKEN;
    const workerUrl = (options.workerUrl ||
        process.env.WORKER_URL ||
        "http://127.0.0.1:8787").replace(/\/+$/, "");
    // Safety: check parsed URL hostname rather than substring matching
    const isRemoteUrl = !isLocalHostname(workerUrl);
    if (isRemoteUrl && !remote) {
        console.error("❌ Safety guard: the target worker URL appears to be remote.");
        console.error("   Add --remote to confirm you intend to restore against a remote Worker,");
        console.error("   and --yes to confirm you accept overwriting the remote D1 database.");
        console.error("   Example: npm run restore -- --remote --yes");
        process.exit(1);
    }
    if (isRemoteUrl && !yes) {
        console.error("❌ Safety guard: --remote flag is set but --yes confirmation is missing.");
        console.error("   Run with --yes to confirm you accept overwriting the remote D1 database.");
        process.exit(1);
    }
    if (isRemoteUrl) {
        console.warn("⚠️  REMOTE mode: restore will write to the remote D1 database. Proceeding...");
    }
    if (!accessToken) {
        console.error("❌ Missing ACCESS_TOKEN! Please configure .dev.vars or set ACCESS_TOKEN in environment.");
        process.exit(1);
    }
    console.log(`Connecting to TeleVault worker at ${workerUrl}...`);
    // Step 1: Authenticate with worker
    let sessionCookie = null;
    try {
        const loginRes = await fetch(`${workerUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: workerUrl },
            body: JSON.stringify({ token: accessToken }),
        });
        if (!loginRes.ok) {
            console.error(`❌ Authentication failed: HTTP ${loginRes.status}`);
            process.exit(1);
        }
        const setCookie = loginRes.headers.get("set-cookie");
        if (setCookie) {
            sessionCookie = setCookie.split(";")[0];
        }
    }
    catch (err) {
        console.error(`❌ Could not connect to Worker at ${workerUrl}: ${err?.message || "Connection refused"}`);
        process.exit(1);
    }
    // Step 2: Request disaster recovery restore from Telegram
    console.log(`Requesting disaster recovery restore (force=${force})...`);
    const headers = {
        "Content-Type": "application/json",
    };
    if (sessionCookie) {
        headers["Cookie"] = sessionCookie;
    }
    try {
        const restoreRes = await fetch(`${workerUrl}/api/restore`, {
            method: "POST",
            headers,
            body: JSON.stringify({ force }),
        });
        const data = (await restoreRes.json());
        if (restoreRes.status === 409) {
            console.error("\n❌ Refused: Cloudflare D1 database is not empty!");
            console.error("To overwrite existing vault and proceed anyway, run with the --force flag:");
            console.error("  npm run restore -- --force\n");
            process.exit(1);
        }
        if (!restoreRes.ok || !data.ok) {
            console.error(`\n❌ Restore failed: ${data.error || `HTTP ${restoreRes.status}`}\n`);
            process.exit(1);
        }
        console.log("\n============================================");
        console.log("🎉 RESTORE COMPLETED SUCCESSFULLY!");
        console.log("============================================");
        console.log(`Snapshot Version : v${data.version || 2}`);
        console.log(`Items Restored   : ${data.itemsRestored}`);
        console.log(`Chunks Restored  : ${data.chunksRestored}`);
        if (data.requiresRepair) {
            console.log("⚠️ Legacy v1 snapshot: file items restored, but chunk mappings were absent.");
            console.log("Run chunk repair via Settings to link Telegram chunks.");
        }
        else {
            console.log("Status           : Clean round-trip. Full chunk mappings restored.");
        }
        console.log("============================================\n");
        return data;
    }
    catch (err) {
        console.error(`❌ Restore request error: ${err?.message || "Network error"}`);
        process.exit(1);
    }
}
if (isDirectCliEntry(import.meta.url)) {
    runRestoreCLI().catch(console.error);
}
