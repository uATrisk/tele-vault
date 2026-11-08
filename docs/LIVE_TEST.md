# TeleVault Live Smoke & Production Testing Guide

This guide outlines the exact, step-by-step procedures for the repository owner to perform post-deployment verification on the live production environment.

---

## 1. Prerequisites

Before running the smoke tests, ensure that:

1. Production Cloudflare Worker and D1 migrations are deployed (`npm run deploy`).
2. `.dev.vars` or production environment contains:
   - `TELEGRAM_BOT_TOKEN`: Valid Bot API token from `@BotFather`.
   - `TELEGRAM_CHAT_ID`: Private Telegram channel ID (starts with `-100`).
   - `ACCESS_TOKEN`: Minimum 32-character bearer token.
   - `SESSION_SECRET`: Minimum 32-character HMAC key.

---

## 2. Automated Live Smoke Test (`npm run live-smoke`)

The live smoke script tests the live Telegram Bot API connection using ephemeral test vaults and automatically cleans up every message created.

Run the script from the project root:

```bash
npm run live-smoke
```

### What It Tests:

1. **Telegram Channel Diagnostics (`runDoctor`)**:
   - Confirms channel is private (no public username).
   - Confirms bot is administrator with post/delete rights.
   - Confirms member count is strictly $\le 2$ (Owner + Bot).
2. **Ephemeral Encryption Round-Trip**:
   - Creates an in-memory ephemeral vault.
   - Derives a per-file key via HKDF.
   - Encrypts a test payload via AES-256-GCM.
3. **Small Chunk Upload & Download**:
   - Sends anonymous UUID `.bin` chunk to Telegram.
   - Downloads chunk from Telegram via file streaming.
   - Decrypts and verifies byte-for-byte.
   - Deletes test message immediately.
4. **15 MiB Single-Chunk Stress Test**:
   - Uploads a 15 MiB encrypted chunk.
   - Downloads and verifies SHA-256 hash.
   - Verifies Telegram does not hit file size limit (capped at 20 MB).
   - Cleans up message.
5. **40 MB Multi-Chunk Stream Test**:
   - Slices a 40 MB payload across 3 chunks (16 MiB, 16 MiB, 8 MiB).
   - Uploads all 3 chunks with random filenames.
   - Streams downloads, decrypts chunk-by-chunk, and verifies full SHA-256 checksum.
   - Deletes all 3 Telegram messages.

---

## 3. Manual Live Testing on Deployed Site (~40 MB File)

After `npm run live-smoke` passes:

1. **Log in to Deployed URL**:
   - Navigate to your production URL (e.g. `https://televault.<your-domain>.workers.dev`).
   - Log in using your `ACCESS_TOKEN`.
   - If setting up for the first time, complete the setup wizard and record your recovery key.
   - If already initialized, enter your passphrase to unlock.

2. **Upload a ~40 MB Test File**:
   - Drag and drop or browse to select a ~40 MB file (e.g. a short 1080p/4K video or large PDF/ZIP).
   - Observe upload progress bar: 3 chunks uploaded sequentially (16 MiB, 16 MiB, 8 MiB).
   - Confirm completion notification: "Upload complete".

3. **Verify Playback / Download**:
   - Click the file card to view details / preview in Lightbox.
   - Click **Download** button and verify the downloaded file opens correctly.

4. **Delete and Clean Up**:
   - Right-click or open file menu -> select **Move to Trash**.
   - Navigate to **Trash** in the sidebar.
   - Click **Delete forever** on the test file.
   - Confirm the message is purged from Telegram and D1.

5. **Trigger Snapshot**:
   - Open **Settings** modal.
   - Click **Create Snapshot Now** (or verify last snapshot date under Backup & Recovery).

---

## 4. Failure Modes to Watch For

| Error Code / Symptom                                  | Root Cause                                                                                                            | Solution                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Cloudflare Error 1102 (Worker Exceeded CPU Limit)** | Free-tier Cloudflare Workers have a 50ms CPU limit. AES-GCM streaming or large chunk handling in worker exceeded CPU. | Follow Fallback Plan below to reduce `CHUNK_PLAIN`.           |
| **HTTP 413 Payload Too Large**                        | Request body exceeded Worker or Cloudflare request limits.                                                            | Ensure chunks do not exceed 17 MiB.                           |
| **HTTP 502 / 504 from Telegram**                      | Telegram Bot API timeout or network hiccup.                                                                           | Handled automatically by retry loop with exponential backoff. |
| **HTTP 429 Too Many Requests**                        | Telegram rate limit hit.                                                                                              | Worker respects `retry_after` parameter.                      |

---

## 5. Fallback Plan (If Worker Hits CPU Limits)

If the Cloudflare Worker hits error 1102 on large chunks:

1. **Step 1: Reduce Chunk Size to 8 MiB**:
   - Edit `packages/crypto/src/chunks.ts`:
     ```ts
     export const CHUNK_PLAIN = 8 * 1024 * 1024; // 8 MiB
     ```
   - Rebuild and run tests:
     ```bash
     npm run test
     npm run test:e2e
     ```
   - Deploy: `npm run deploy`
   - Re-run `npm run live-smoke`.

2. **Step 2: Reduce Chunk Size to 4 MiB (if 8 MiB still fails)**:
   - Edit `packages/crypto/src/chunks.ts`:
     ```ts
     export const CHUNK_PLAIN = 4 * 1024 * 1024; // 4 MiB
     ```
   - Re-test and redeploy.

---

## 6. Pre-Deploy D1 Time Travel Restore Point

Before every production deploy, record a D1 Time Travel restore point so you can roll back if the migration or new code introduces a regression.

### Step 1 — Record current D1 bookmark before deploy

```bash
npx wrangler d1 time-travel info televault-db
```

#### Latest Production Restore Point (Polish 3 Screens & Cleanup Timing Release):

- **Timestamp:** `2026-10-18T13:07:45Z` (`2026-10-18 18:37:45 IST`)
- **D1 Time Travel Bookmark:** `0000006b-00000000-00005108-cf72d521f6fe3605d97062ce1f07c454`
- **Deployment Version:** `fa673f79-c7d5-4c74-8e19-849859442776`
- **Cron Triggers:** `0 */3 * * *` (3-hour cron, counting leftovers only)
- **Restore Command:**
  ```bash
  wrangler d1 time-travel restore televault-db --bookmark=0000006b-00000000-00005108-cf72d521f6fe3605d97062ce1f07c454
  ```

#### Previous Production Restore Point (Migration Safety Release):

- **Timestamp:** `2026-10-11T13:53:38Z` (`2026-10-11 19:23:38 IST`)
- **D1 Time Travel Bookmark:** `0000003a-00000000-00005101-5fde7f19bafa11b51b5b7e49e4b1f249`
- **Restore Command:**
  ```bash
  wrangler d1 time-travel restore televault-db --bookmark=0000003a-00000000-00005101-5fde7f19bafa11b51b5b7e49e4b1f249
  ```
- **Pre-Deploy SQL Snapshot Export:**
  `apps/worker/televault-backup-pre-deploy-20261011.sql` (6.3 KB full D1 schema & state)

### Step 2 — Deploy as normal

```bash
npm run deploy
```

`npm run deploy` now **exits with code 1** if any D1 migration fails, preventing a partial deploy.

### Step 3 — Verify production health

```bash
curl -I https://televault.<your-domain>.workers.dev/
```

Check that `content-security-policy` is present in the response headers.

### Step 4 — Roll back if needed

If the deploy introduced a regression, restore the database to the pre-deploy state:

```bash
# Restore D1 to a specific point in time (timestamp from Step 1)
npx wrangler d1 time-travel restore televault-db --timestamp 2026-10-11T10:30:00Z
```

> **Note:** D1 Time Travel retention is 30 days on the paid plan. On the Free tier, Time Travel is not available — take a manual export before deploying on the free tier:
>
> ```bash
> npx wrangler d1 export televault-db --output televault-backup-$(date +%Y%m%d).sql
> ```

### Local Restore Rehearsal

To rehearse a restore against the local dev D1 database (no production risk):

```bash
# Default target is http://127.0.0.1:8787 (local worker)
npm run restore
```

To restore against a remote/production Worker, you must explicitly pass both flags:

```bash
npm run restore -- --remote --yes
```

The `--remote` flag is required whenever `WORKER_URL` points to a non-localhost address. Without it the script exits with an error to prevent accidental production overwrites.

---

## 5. Production Deployment History

| Date (UTC)          | Commit Hash                                | Version ID                             | D1 Time Travel Bookmark                                       | Status           | Verified Endpoints                                                                                                                                                  |
| ------------------- | ------------------------------------------ | -------------------------------------- | ------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-10-17 09:03:16 | `e7b5a907c7b2db26adbac1aca5b3c0e164e1089b` | `b96b7f3b-13ee-4618-b74b-3c1205a01b66` | `00000051-00000000-00005107-aceeec94b8263348591de167745c7996` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, CSP, security headers                                                                                                         |
| 2026-10-17 12:16:00 | `54a7e19bb5baa805886806f1bc017e140fe51c28` | `455e773c-7912-4e4a-b39e-75f3754853a3` | `00000053-00000000-00005107-e833609e59eb6dfac958b5773a6fd7e8` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, CSP, security headers                                                                                                         |
| 2026-10-17 13:40:30 | `374bd52b8baedc07be33fec6fbc55f284e3a89e8` | `f66ae59e-185f-4ed0-b05e-b263bfc4f10d` | `00000055-00000002-00005107-cd3d925d9a451a8017991cfd1f111e1a` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, CSP, security headers                                                                                                         |
| 2026-10-17 14:55:00 | `798d879cdd47eea2eef67401f96ff55ea5662e02` | `6f210811-dc5d-44df-96ea-e3fe2368175f` | `00000057-00000000-00005107-eb128df5ec817fa3cf657318bc660af4` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, CSP, security headers                                                                                                         |
| 2026-10-17 16:02:25 | `cc3301f787161b9a9aa8dfbc674116035f6063bb` | `3bc9e26b-a970-4d63-87f2-9d14e3dc6e9b` | `0000005c-00000002-00005107-54e0ac49dc5f878a9d54d215d451b552` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, `/` HTTP 200, PNG icon suite, CSP & security headers                                                                          |
| 2026-10-17 16:28:20 | `c3205786b8b090bf35f053aa48e589886bc74041` | `de85323f-302d-43c4-a084-8462d16a4acb` | `0000005c-00000002-00005107-54e0ac49dc5f878a9d54d215d451b552` | ✅ Verified Live | `/favicon.ico` HTTP 200 `image/x-icon`, address bar icon replaced                                                                                                   |
| 2026-10-17 23:27:00 | `09788c4fe7c9a66bf7449a0b12bc129525c3453b` | `8571926e-1087-477e-bb7f-81c84639537c` | `00000062-00000000-00005107-d21977f62d26e7a5a99b0d45b4702702` | ✅ Verified Live | Migration 0005 applied; Upload Center header redesign; profile menu; storage breakdown bar & modal; paused upload safety                                            |
| 2026-10-18 11:44:30 | `16113043a70b145e4fca2c7a8b8fe64f6cc228bf` | `84edc80c-e9ba-4801-b690-5f2e0f4daacc` | `00000068-00000000-00005108-9e2f43c31ee147a4fe8b5551a7c7de5d` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, CSP, security headers; Modern menus, recursive trash folder deletion, simplified settings, cron safety                        |
| 2026-10-18 14:48:22 | `0516bcdde0045b02096f15b0acbfc27cf1e20c0a` | `860c9505-4174-4846-b6b3-4c18ee3f02a4` | `0000006f-00000000-00005108-41b88522e6db548465fa26a36f4f9d8b` | ✅ Verified Live | `/api/health` HTTP 200 `{"ok":true}`, `/` HTTP 200, CSP & security headers, unified theme palette, storage bar of ∞, 40h cron auto-cleanup, removed web wipe checks |
