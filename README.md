<div align="center">

<img src="apps/web/public/icon-192.png" alt="TeleVault Logo" width="84" />

# TeleVault

**Your private, zero-knowledge Google Drive & Photos — encrypted in your browser, stored on your own Telegram channel, and hosted for $0/month on Cloudflare.**

*Send this repo link to **Antigravity** and let it set up, verify, and deploy your personal TeleVault for you in minutes.*

[Why I Built This](#-a-note-from-the-maker) · [Quick Start (Antigravity)](#-quick-start-let-antigravity-set-it-up-for-you) · [Screenshots](#-what-it-looks-like) · [Try Locally](#-prefer-to-try-it-locally-first) · [Bulk CLI](#-bulk-cli-for-large-libraries) · [Disaster Recovery](#-zero-lock-in--off-grid-recovery) · [Cryptography](#-architecture--cryptography)

</div>

---

## 💬 A Note from the Maker

I built **TeleVault** because personal storage shouldn't be a lifelong subscription or a privacy trade-off.

Every major cloud drive eventually corners you into the same deal: pay monthly rent forever once your photos and videos cross a few gigabytes, or let someone else's servers index unencrypted copies of your life. Worse, if an account gets locked or a company shuts down, getting everything back intact is painful.

TeleVault takes a different approach:

- **Zero rent, unlimited room:** Your private Telegram channel acts as an immutable encrypted blob archive, while Cloudflare Workers Free Tier runs your Drive interface and index at **$0/month**.
- **Privacy by math, not by promise:** Every photo, video, thumbnail, folder name, and search attribute is encrypted locally inside your browser (`AES-256-GCM`) before a single byte hits the network. Telegram sees only random `<uuid>.bin` files with zero filenames, zero EXIF metadata, and zero captions.
- **No lock-in — ever:** Even if Cloudflare vanishes or this web app stops running tomorrow, standalone recovery tools in this repo read directly from your Telegram channel (or an offline `.tvbackup` / Telegram Desktop export) and restore your full folder tree byte-for-byte.

If you're visiting this repository to use TeleVault yourself, you shouldn't have to wrestle with D1 migrations, Wrangler config files, or environment variables—**just hand this link to Antigravity and let it do the heavy lifting for you.**

---

## ⚡ Quick Start: Let Antigravity Set It Up For You

You don't need to configure databases or edit config files manually. Open **Antigravity**, paste the repository URL, and give it this prompt:

```text
Set up and deploy TeleVault from https://github.com/uATrisk/tele-vault to my Telegram and Cloudflare accounts. Follow the README automation guide and tell me only the steps I need to do myself.
```

### What **you** do (~2 minutes) vs. What **Antigravity** handles automatically

| You (Only 3 tiny steps) | Antigravity (Everything else) |
| :--- | :--- |
| **1. Create Bot & Private Channel in Telegram:** Message `@BotFather` (`/newbot`) to copy a Bot Token. Create a **Private Channel** (no public link), add your bot as Admin (**Post**, **Edit Messages of Others**, **Delete Messages of Others**), keep strictly **2 members** (you + bot), and post 1 message (e.g. `hello`). | Clones the repo, installs dependencies, and **auto-detects your private `-100...` Channel ID** from Telegram updates (`npm run find-channel-id`). |
| **2. Click Allow for Cloudflare:** When Antigravity checks `wrangler`, click **Allow** once in the browser window if you aren't signed in to Cloudflare yet. | Generates random `ACCESS_TOKEN` & `SESSION_SECRET`, configures `.dev.vars`, runs `doctor` + `live-smoke` encryption tests, creates your personal **Cloudflare D1 database**, patches `apps/worker/wrangler.toml`, migrates schemas, uploads encrypted secrets, and runs `npm run deploy`. |
| **3. Open your Vault URL:** Log in with the Access Token Antigravity hands you, choose a **Master Passphrase**, and save your **52-character Recovery Key**. | Verifies live `Content-Security-Policy` headers + `/api/health` and delivers your ready-to-use `https://televault.<subdomain>.workers.dev` URL. |

---

<details>
<summary><strong>🤖 Antigravity / AI Agent Automation Playbook (Read & execute when user pastes this repo)</strong></summary>

When a user asks you to set up, configure, or deploy TeleVault from this repository, minimize manual user effort by running the full automated pipeline below:

1. **Check environment & Cloudflare auth first**
   - Verify Node.js `>= 20` and npm `>= 10`.
   - Clone (if not already in the repo) and run `npm install`.
   - Check Wrangler authentication:
     ```bash
     cd apps/worker && npx wrangler whoami
     ```
   - If not authenticated, inform the user a browser authorization window will open and run `npx wrangler login`.

2. **Collect only the Telegram Bot Token (and channel readiness) from the user**
   - Give the user these concise Telegram instructions and ask them to reply with **only their Bot Token**:
     1. Message `@BotFather` on Telegram -> send `/newbot` -> copy the Bot Token.
     2. Create a **Private Channel** (must **not** have a public `@username` link).
     3. Add the bot as **Administrator** with **Post Messages**, **Edit Messages of Others** *(needed to pin encrypted backups)*, and **Delete Messages of Others**. Make sure only **2 members** exist (user + bot).
     4. Send any single message (e.g. `hello`) inside the private channel.
   - *(Security rule: never print `TELEGRAM_BOT_TOKEN` or `SESSION_SECRET` back into chat logs or commit `.dev.vars`.)*

3. **Auto-discover Channel ID & generate secrets non-interactively**
   - Discover the `-100...` private channel ID automatically:
     ```bash
     npm run find-channel-id -- --bot-token "<BOT_TOKEN>" --json
     ```
     *(If no channel update appears yet, ask the user to send one message in the private channel and re-run.)*
   - Generate cryptographically random `ACCESS_TOKEN` & `SESSION_SECRET` and write `.dev.vars` + `apps/worker/.dev.vars` (`0600`):
     ```bash
     npm run setup -- --bot-token "<BOT_TOKEN>" --channel-id "<CHANNEL_ID>" --json
     ```
     Save the returned `accessToken` to share with the user at the end.

4. **Verify Telegram privacy & encrypted round-trip**
   - Run:
     ```bash
     npm run doctor && npm run live-smoke
     ```
   - If `doctor` reports a missing permission or public username, tell the user the exact setting to fix in Telegram and re-run `npm run doctor`.

5. **Provision the user's own Cloudflare D1 database & patch `wrangler.toml`**
   - Never deploy using the template `database_id` already committed in `apps/worker/wrangler.toml`!
   - Check `cd apps/worker && npx wrangler d1 list --json` for an existing `televault-db` in the user's account; otherwise run:
     ```bash
     cd apps/worker && npx wrangler d1 create televault-db
     ```
   - Extract the user's D1 `database_id` UUID and update `database_id` in [`apps/worker/wrangler.toml`](apps/worker/wrangler.toml).

6. **Build, migrate, set secrets, deploy & verify**
   - Return to repo root and run:
     ```bash
     npm run deploy
     ```
   - `deploy` builds `@televault/crypto` and `@televault/web`, applies remote D1 migrations, pushes all Worker secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ACCESS_TOKEN`, `SESSION_SECRET`, `ENVIRONMENT=production`), deploys the Worker + static SPA, and verifies security headers + `GET /api/health`.

7. **Hand off to the user**
   - Provide:
     - Their live TeleVault URL (`https://televault.<subdomain>.workers.dev`)
     - Their generated `ACCESS_TOKEN` (remind them to store it in a password manager)
     - A brief reminder to finish the 30-second browser Setup Wizard (set their Master Passphrase and save their 52-character Recovery Key, as lost keys cannot be recovered by anyone).

</details>

---

## 📸 What It Looks Like

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/theme_polish/01_main_drive_desktop_light.png" alt="TeleVault Drive Desktop Light Theme" />
      <p align="center"><sub>Drive &amp; Media Library (Light Theme)</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/theme_polish/01_main_drive_desktop_dark.png" alt="TeleVault Drive Desktop Dark Theme" />
      <p align="center"><sub>Drive &amp; Media Library (Dark Theme)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="65%">
      <img src="docs/screenshots/minimal_ui/upload_center_active_desktop_dark.png" alt="TeleVault Upload Center" />
      <p align="center"><sub>Upload Center with live throughput, pause/resume &amp; Read-Back Verified status</sub></p>
    </td>
    <td width="35%">
      <img src="docs/screenshots/theme_polish/06_main_drive_mobile_dark.png" alt="TeleVault Mobile Experience" />
      <p align="center"><sub>Responsive Mobile Web &amp; PWA</sub></p>
    </td>
  </tr>
</table>

---

## ✨ Built for Real Personal Media Libraries

- **Encrypted End-to-End in Browser:** PBKDF2-HMAC-SHA256 (`600,000` rounds) + HKDF-SHA256 domain-separated subkeys + AES-256-GCM encryption across every chunk, thumbnail, filename, folder, timestamp, and backup snapshot.
- **No Unverified Uploads:** Every uploaded file goes through incremental SHA-256 hashing and read-back verification from Telegram before it is marked **Verified**.
- **Built for Huge Videos & Batches:** Client-side 360p SDR preview transcoding (`WebCodecs` + `MP4Box` with canvas fallback), **Preview / Original** switcher, Service Worker byte-range video scrubbing, and bounded-RAM disk-streaming downloads (`showSaveFilePicker` or Service Worker streaming) so multi-GB files don't freeze or crash your browser tab.
- **Google Drive & Photos Ergonomics:** Nested folders, `My Drive` / `Photos` / `Videos` / `Recent` / `Starred` (`1–5★` ratings) / `Trash`, Live Photo pairing, SHA-256 duplicate cleanup, command palette (`⌘K`/`Ctrl+K`), drag-and-drop folder uploads, and dark/light/system themes.
- **Free Tier Aware:** Adaptive AIMD pacing and a daily request/D1-write budget guard keep uploads safe within Cloudflare Workers Free Tier (`100k` req/day, `100k` D1 writes/day) and Telegram rate limits.

---

## 🧪 Prefer to Try It Locally First?

Test the full UI in **60 seconds** with **zero Telegram or Cloudflare setup** using the built-in local Mock Telegram server and SQLite database:

```bash
git clone https://github.com/uATrisk/tele-vault.git
cd tele-vault
npm install
npm run dev
```

Open **`http://127.0.0.1:5173`** and sign in with the default local dev token:

```text
test_access_token_min_32_chars_long_xyz
```

*(Want local dev wired to your **real** Telegram channel instead of Mock Telegram? Run `USE_REAL_TELEGRAM=true npm run dev:worker` alongside `npm run dev:web` after `npm run setup`.)*

<details>
<summary><strong>Manual Setup Without an AI Agent (Fallback)</strong></summary>

1. Create a bot in Telegram via `@BotFather` (`/newbot`), create a **Private Channel** (no public link, strictly 2 members), add the bot as Admin (**Post**, **Edit Messages of Others**, **Delete Messages of Others**), and send one message inside the channel.
2. Run setup & verification:
   ```bash
   npm install
   npm run find-channel-id     # Copy your -100... channel ID
   npm run setup               # Writes .dev.vars & prints your ACCESS_TOKEN
   npm run doctor              # Confirms privacy & bot admin rights
   npm run live-smoke          # Tests encrypted upload + decrypt + cleanup
   ```
3. Create your Cloudflare D1 DB and deploy:
   ```bash
   npx wrangler login
   cd apps/worker
   npx wrangler d1 create televault-db
   # Paste the returned database_id into apps/worker/wrangler.toml
   cd ../..
   npm run deploy
   ```

</details>

---

## 💻 Bulk CLI (For Large Libraries)

Migrating tens of gigabytes of folders without leaving a browser tab open? Use the resumable Node CLI (`WORKER_URL`, `TELEVAULT_ACCESS_TOKEN`, `TELEVAULT_PASSPHRASE` env vars or hidden prompts):

```bash
export WORKER_URL="https://televault.<your-subdomain>.workers.dev"

# Upload an entire directory tree recursively with previews & read-back verification
npm run upload -- /path/to/Photos --plan=free

# Inspect or generate missing 360p previews for uploaded videos (--dry-run supported)
npm run previews -- --missing --dry-run
npm run previews -- --missing

# Scan for SHA-256 duplicates (or move extra copies safely to Trash)
npm run duplicates
npm run duplicates -- --trash

# Compare local folder hashes against your encrypted vault index
npm run check -- /path/to/Photos
```

*(Pass `--plan=paid` on `npm run upload` if your Worker uses the Cloudflare Workers Paid plan.)*

---

## 🛡️ Zero Lock-In & Off-Grid Recovery

Because TeleVault never locks your metadata exclusively inside Cloudflare:

- **Pinned Channel Snapshots & `.tvbackup`:** Every 24 hours (or on demand in **Settings**), TeleVault uploads an encrypted library snapshot (`vault header` + `manifests` + `chunk map`) to your private Telegram channel and pins it.
- **Rebuild Cloudflare D1 from Telegram:**
  ```bash
  # Remote deployed worker
  WORKER_URL="https://televault.<your-subdomain>.workers.dev" npm run restore -- --remote --yes
  ```
- **Recover Without Cloudflare or TeleVault Running (`tools/recover`):**
  ```bash
  # 1. Directly from your private Telegram channel
  npm run recover -- --bot-token "123:ABC..." --chat-id "-100..." --passphrase "..." --output-dir "./recovered"

  # 2. Completely offline from a downloaded .tvbackup snapshot
  npm run recover -- --backup-file ./my-vault.tvbackup --recovery-key "XXXX-XXXX-..." --output-dir "./recovered"

  # 3. Completely offline from a Telegram Desktop chat export (contains result.json)
  npm run recover -- --export-dir /path/to/ChatExport --passphrase "..." --output-dir "./recovered"
  ```
  For complete standalone durability, [`tools/recover/reference-decryptor.mjs`](tools/recover/reference-decryptor.mjs) provides a zero-dependency Node reference decryptor.
- **Emergency Session Revocation:** Rotate `SESSION_SECRET` (`cd apps/worker && npx wrangler secret put SESSION_SECRET`) to invalidate all active device sessions immediately.

---

## 🏗️ Architecture & Cryptography

```mermaid
flowchart TD
    User["Browser SPA (React + WebCrypto) / Bulk CLI"] -- "1. AES-256-GCM Encrypt (16 MiB Chunks + Manifests)" --> Crypto["Zero-Knowledge Client Engine"]
    Crypto -- "2. Upload Anonymous <uuid>.bin Blobs" --> Worker["Cloudflare Worker API (Hono)"]
    Worker -- "3. Forward Ciphertext via Bot API" --> TGAPI["Telegram Bot API"]
    TGAPI --> Channel["Private Telegram Channel (Blobs + Pinned Snapshots)"]
    Worker -- "4. Encrypted Manifests, Thumbs & Chunk Map" --> D1[("Cloudflare D1 SQLite")]
```

| Component        | Specification                                                                                                |
| :--------------- | :----------------------------------------------------------------------------------------------------------- |
| **Passphrase KDF** | `PBKDF2-HMAC-SHA256` (`600,000` iterations, `16-byte` random salt, Unicode NFKC normalization)               |
| **Recovery Key** | 256-bit key formatted as 52 Base32 characters (`HKDF-SHA256`, `salt="tv1"`, `info="tv1/recovery"`)           |
| **Subkeys**      | `HKDF-SHA256` (`salt="tv1"`) per domain (`manifest`, `thumb`, `snapshot`, `file/<id>`, `file/<id>/preview`)  |
| **Encryption**   | `AES-256-GCM` (`12-byte` random IV, `16-byte` auth tag, bound AAD over item, chunk, and revision metadata)   |
| **Blob Layout**  | Fixed `16 MiB` (`16,777,216` B) chunks sent to Telegram strictly as `${crypto.randomUUID()}.bin`             |

Technical specs in [`docs/`](docs/): [Architecture](docs/ARCHITECTURE.md) · [Cryptography](docs/CRYPTO.md) · [Threat Model](docs/THREAT_MODEL.md) · [Platform Limits](docs/LIMITS.md) · [Recovery](docs/RECOVERY.md) · [API](docs/API.md)

---

## 🧰 Scripts & Project Layout

| Command                                    | Purpose                                                                      |
| :----------------------------------------- | :--------------------------------------------------------------------------- |
| `npm run dev`                              | Start local Web (`5173`), Worker (`8787`), and Mock Telegram (`8788`)       |
| `npm run test:all`                         | Run `tsc`, Vitest unit/soak suite, secret scanner, production build & bundle size check |
| `npm run test:e2e`                         | Run Playwright end-to-end suite across Chromium & WebKit                     |
| `npm run doctor`                           | Verify Telegram channel isolation and bot permissions                        |
| `npm run live-smoke`                       | Encrypt, upload, download, decrypt, and delete a live test chunk on Telegram |
| `npm run deploy`                           | Build, migrate D1, sync secrets, deploy Worker + SPA, verify CSP & health    |
| `npm run purge -- --yes-delete-everything` | Interactive wipe utility for clearing test data from Telegram + D1           |

```text
├── apps/
│   ├── web/            # React + Vite + Tailwind SPA + Service Worker range/disk streaming
│   └── worker/         # Cloudflare Worker (Hono API, D1 migrations, Telegram proxy, Cron backups)
├── packages/crypto/    # Shared WebCrypto PBKDF2, HKDF, AES-256-GCM chunk/manifest/snapshot engine
├── tools/
│   ├── uploader/       # Bulk directory uploader, preview generator, deduper & verifier CLI
│   ├── recover/        # Standalone off-grid recovery CLI & zero-dependency reference decryptor
│   └── mock-telegram/  # Local Bot API mock for offline dev and automated testing
├── scripts/            # setup, find-channel-id, doctor, deploy, restore, live-smoke, purge
└── docs/               # Technical specs, threat model, limits, and screenshots
```

---

## ❓ Troubleshooting

- **D1 migration fails on deploy:** Ensure you created your own database (`cd apps/worker && npx wrangler d1 create televault-db`) and updated `database_id` in [`apps/worker/wrangler.toml`](apps/worker/wrangler.toml) with your ID.
- **Doctor check blocks setup:** Confirm your Telegram channel has **no public `@username`**, has only **2 members** (you + bot), and grants the bot **Post**, **Edit Messages of Others**, and **Delete Messages of Others**.
- **Lost `ACCESS_TOKEN`:** Recover it from `.dev.vars` or rotate it via `cd apps/worker && npx wrangler secret put ACCESS_TOKEN` (does not affect encrypted vault files).
- **Uploads pause automatically:** TeleVault enforces Telegram `429 Retry-After` backoff and Cloudflare Free Tier daily quotas so accounts aren't rate-locked; uploads resume cleanly once the cooldown clears.
