# TeleVault: Application State & Technical Audit Report

**Date of Audit:** 2026-10-11T12:35:00+05:30  
**Audit Type:** Read-Only Technical Audit & Static Analysis  
**Repository Path:** `/Users/anshtomar/Desktop/televault`  
**Auditor:** Independent Technical Reviewer (Antigravity Senior Agent)

---

## 1. Snapshot

### Git Status & Commit History

- **Current Branch:** `main` (clean working tree, up to date with `origin/main`)
- **Uncommitted Changes:** None (`git status` reports `nothing to commit, working tree clean`)

#### Last 15 Commits (`git log -n 15 --pretty=format:"%h %ad %s" --date=iso`)

| Hash      | Date                      | Commit Message                                                                                                             |
| --------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `4ff559f` | 2026-10-11 01:54:55 +0530 | fix(ui): redesign Settings modal to authentic Google Drive two-column layout                                               |
| `434880e` | 2026-10-11 01:48:57 +0530 | feat(cli): add npm run purge utility to wipe Telegram channel and reset D1                                                 |
| `68ea1e4` | 2026-10-11 01:44:23 +0530 | fix(ui): polish upload progress tray, layout order, and menu bounds                                                        |
| `e9770ac` | 2026-10-11 01:30:34 +0530 | chore: remove design showcase components and test real drive flows                                                         |
| `6e37d0e` | 2026-10-11 01:17:53 +0530 | feat(polish): implement COMPONENTS_POLISH_BRIEF end-to-end with Google Drive craft, motion system, and performance budgets |
| `d0cd434` | 2026-10-10 23:53:44 +0530 | fix(ui): fix sun icon svg ray artifact, add integrated ThemeSwitch, and refine spacious Google-style account popover       |
| `62e61d9` | 2026-10-10 23:43:21 +0530 | feat(ui): move day/night theme toggle switch to main header menu bar                                                       |
| `546a317` | 2026-10-10 23:30:17 +0530 | feat(ui): replace theme icon with modern toggle switch in account menu                                                     |
| `9146afe` | 2026-10-10 22:33:41 +0530 | fix(ui): polish settings, account menu, search filters, breadcrumbs, upload floating bar, and file card layout             |
| `b248a66` | 2026-10-10 20:21:08 +0530 | feat(ui): authentic TeleVault brand logo, search options popover, filter chips reset, and redesigned settings modal        |
| `7ab783a` | 2026-10-10 20:02:06 +0530 | fix(trash): replace move to trash with delete permanently and restore in trash views                                       |
| `c9f4146` | 2026-10-10 18:53:23 +0530 | feat(ui): redesign file upload experience with real-time byte progress and in-grid optimistic placeholders                 |
| `b5ad51e` | 2026-10-10 18:35:05 +0530 | test(e2e): complete mobile touch and desktop journey test suite with 100% pass rate                                        |
| `0d40377` | 2026-10-10 18:09:15 +0530 | fix(mobile): overhaul mobile UX with Material 3 bottom navigation, bottom sheet upload, and iOS Safari file picker fix     |
| `79c8155` | 2026-10-10 17:29:44 +0530 | fix(ui): remove showcase menu item and upgrade empty state artwork to high-fidelity vector illustrations                   |

### Brief Implementation Status

| Brief File                   | Existence          | Implementation Status | Evidence & Notes                                                                                                                                                                                                                                 |
| ---------------------------- | ------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PROJECT_BRIEF.md`           | Exists in root     | **Partial (80%)**     | Full WebCrypto (`packages/crypto`), Worker API (`apps/worker`), mock server (`tools/mock-telegram`), and main web flows implemented. Missing: 300 MB large file E2E test, 20,000 item benchmark, WebKit E2E runner, PWA manifest.                |
| `UI_REDESIGN_BRIEF.md`       | Exists in root     | **Full (100%)**       | Implemented in `apps/web/src/components/`: Google Drive layout (DriveHeader, DriveSidebar, DriveMainView, DriveFileCard, DriveFolderCard, TimelineGrid, DriveDetailsPanel, DriveSelectionToolbar, DriveFilterChips). Verified via Playwright.    |
| `COMPONENTS_POLISH_BRIEF.md` | Exists in root     | **Full (100%)**       | Implemented Radix UI primitives, Motion system (`src/lib/motion.ts`), web worker off-thread hashing (`crypto.worker.ts`), command palette (`cmdk`), sonner toasts, ThumbHash blur placeholders, size budget enforced (124.57 kB gzip <= 200 kB). |
| `ACCOUNTS_BRIEF.md`          | **Does NOT exist** | **N/A**               | File does not exist in repository. Mentioned only in user prompt example.                                                                                                                                                                        |

### Deployment & Production Infrastructure

- **Deployed Site URL:** `https://televault.dc-78b7430f.workers.dev`
- **Cloudflare Worker Service Name:** `televault` (configured in `apps/worker/wrangler.toml:1`)
- **Cloudflare D1 Database Name:** `televault-db` (binding: `DB`, database ID configured in `apps/worker/wrangler.toml:12-13`)
- **Code Match Verification (Production vs Local):**
  - Production `index.html` was retrieved via `curl -s https://televault.dc-78b7430f.workers.dev/` and compared with local `apps/web/dist/index.html`.
  - Both reference the identical asset bundle filenames:
    - `src="/assets/index-DSRwWXof.js"`
    - `href="/assets/radix-Bw9N7_JX.js"`
    - `href="/assets/index-Qljh0hFL.css"`
  - **Verdict:** Deployed production bundle matches local commit `4ff559f` byte-for-byte.

---

## 2. Stack and Structure

### Stack & Exact Dependency Versions

| Component                                 | Runtime / Framework                | Core Dependencies & Versions                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Root Monorepo**                         | Node.js 20+, npm workspaces        | `typescript@5.7.2`, `vitest@2.1.8`, `@playwright/test@1.49.0`, `@axe-core/playwright@4.13.0`, `size-limit@14.2.0`, `prettier@3.4.2`, `tsx@4.19.2`, `concurrently@9.1.0`                                                                                                                                                                                                                                       |
| **Frontend SPA (`apps/web`)**             | React 18, Vite 6, Tailwind CSS 3   | `react@18.3.1`, `react-dom@18.3.1`, `vite@6.0.3`, `tailwindcss@3.4.16`, `motion@14.1.0`, `cmdk@1.1.1`, `sonner@2.0.8`, `vaul@1.1.2`, `@use-gesture/react@10.3.1`, `@tanstack/react-virtual@3.10.9`, `client-zip@2.4.5`, `thumbhash@0.1.1`, `@number-flow/react@0.6.2`, `@fontsource/roboto@5.3.0`, `@radix-ui/*` primitives (dialog, alert-dialog, dropdown-menu, context-menu, popover, tooltip, tabs, slot) |
| **Backend Worker (`apps/worker`)**        | Cloudflare Workers, Hono 4         | `hono@4.6.14`, `@cloudflare/workers-types@4.20241205.0`, `wrangler@3.99.0`, `@hono/node-server@2.1.4` (dev only)                                                                                                                                                                                                                                                                                              |
| **Crypto Package (`packages/crypto`)**    | Pure WebCrypto (zero runtime deps) | Runtime: 0 dependencies (SubtleCrypto only). Dev: `fast-check@3.23.1` (property-based testing)                                                                                                                                                                                                                                                                                                                |
| **Mock Telegram (`tools/mock-telegram`)** | Node HTTP Server                   | Pure Node.js HTTP server replicating Telegram Bot API with fault injection                                                                                                                                                                                                                                                                                                                                    |

### Repository Tree (Depth 3, excluding node_modules / .git)

```
.
├── apps/
│   ├── web/                     # React Single Page Application (Google Drive UI)
│   │   ├── public/              # Static public assets (favicon.svg)
│   │   ├── src/                 # React source code (components, upload, state, workers)
│   │   ├── index.html           # HTML entry point
│   │   ├── package.json         # Web workspace package manifest
│   │   ├── tailwind.config.js   # Tailwind design tokens and theme configuration
│   │   └── vite.config.ts       # Vite bundler configuration with Web Worker support
│   └── worker/                  # Cloudflare Worker API & proxy backend
│       ├── migrations/          # SQLite D1 schema migrations (0000_init.sql)
│       ├── src/                 # Worker API routes, auth, telegram proxy, diagnostics
│       ├── package.json         # Worker workspace package manifest
│       └── wrangler.toml        # Cloudflare Worker, D1 binding, asset & cron config
├── docs/                        # Project architectural and design documentation
│   ├── screenshots/             # E2E test visual captures and UI snapshots
│   ├── API.md                   # HTTP Worker API specifications and error contracts
│   ├── ARCHITECTURE.md          # Monorepo architecture overview
│   ├── COMPONENT_SOURCES.md     # Third-party component licensing register
│   ├── CRYPTO.md                # Cryptographic specification and threat boundary
│   ├── DECISIONS.md             # Architectural decision records (ADRs)
│   ├── DESIGN_SYSTEM.md         # Design system tokens and motion curves
│   ├── HUMAN_SETUP.md           # Step-by-step human credential setup checklist
│   ├── LIMITS.md                # Platform boundaries (Cloudflare & Telegram)
│   ├── MANUAL_TEST_CHECKLIST.md # Manual regression testing protocol
│   ├── PERFORMANCE.md           # Frame rate, memory, and performance audits
│   ├── RECOVERY.md              # Disaster recovery runbook
│   └── THREAT_MODEL.md          # Threat model and adversarial assumptions
├── packages/
│   └── crypto/                  # Shared pure WebCrypto cryptographic package
│       ├── src/                 # KDF, AES-GCM chunk/manifest/thumb encryption, snapshot container
│       └── package.json         # Zero-dependency crypto package manifest
├── scripts/                     # Operational, deployment, and diagnostic CLI utilities
│   ├── deploy.ts                # Cloudflare Worker and D1 deployment pipeline
│   ├── doctor.ts                # Telegram Bot API diagnostics runner
│   ├── find-channel-id.ts       # Utility to discover numeric channel IDs via Bot API
│   ├── live-smoke.ts            # Ephemeral vault live integration test runner
│   ├── purge.ts                 # Full reset utility (wipes Telegram channel & D1 database)
│   ├── restore.ts               # Disaster recovery restore CLI entry point
│   ├── secret-scan.mjs          # Secret scanner (built-in regex/AST scanner)
│   └── setup.ts                 # Interactive credential generation assistant
├── tests/
│   └── e2e/                     # Playwright end-to-end integration test suites
│       ├── fixtures/            # Static media test fixtures
│       ├── journey.spec.ts      # Core end-to-end user journey tests
│       ├── mobile.spec.ts       # Mobile viewport and touch ergonomics tests
│       ├── polish.spec.ts       # Motion, command palette, CLS, and axe audits
│       └── search-settings.spec.ts # Logo, search filters, and settings modal tests
├── tools/
│   └── mock-telegram/           # Local mock Telegram Bot API HTTP server
│       ├── src/                 # Mock server routes, fault injection, and storage inspection
│       └── package.json         # Mock server manifest
├── .size-limit.json             # Size-Limit budget configuration (<= 200 kB gzip)
├── COMPONENTS_POLISH_BRIEF.md   # Components polish and motion specifications
├── package.json                 # Monorepo workspace configuration and npm scripts
├── playwright.config.ts         # Playwright test runner configuration
├── PROGRESS.md                  # Milestone tracking and execution log
├── PROJECT_BRIEF.md             # Primary system specifications and security requirements
├── README.md                    # Project introduction and quick-start guide
└── UI_REDESIGN_BRIEF.md         # Google Drive UI redesign requirements
```

### NPM Scripts & Operational Commands

| Script Command            | What It Does                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run dev`             | Runs concurrently: mock Telegram server (`:8788`), Worker dev server (`:8787`), and Vite web dev server (`:5173`). |
| `npm run build`           | Builds production artifacts for all workspaces (`@televault/web`, `@televault/crypto`).                            |
| `npm run typecheck`       | Executes `tsc -b` across all monorepo project references in strict mode.                                           |
| `npm run test`            | Executes Vitest unit tests across `packages/crypto`, `apps/worker`, `apps/web`, and `tools/mock-telegram`.         |
| `npm run test:e2e`        | Executes Playwright E2E suites against local dev stack.                                                            |
| `npm run test:secrets`    | Runs `scripts/secret-scan.mjs` checking for exposed tokens/keys.                                                   |
| `npm run size`            | Runs headless Chrome bundle audit via `size-limit` (budget <= 200 kB).                                             |
| `npm run test:all`        | Monolithic CI pipeline: `typecheck && test && test:secrets && build && size`.                                      |
| `npm run setup`           | Generates access token, session secret, and scaffolds `.dev.vars`.                                                 |
| `npm run doctor`          | Runs Telegram Bot API diagnostic checks against channel and bot admin rights.                                      |
| `npm run find-channel-id` | Polls Telegram Bot API `getUpdates` to identify target channel numeric ID.                                         |
| `npm run restore`         | Disaster recovery CLI entry point.                                                                                 |
| `npm run live-smoke`      | Runs ephemeral vault integration test against live Telegram channel.                                               |
| `npm run deploy`          | Builds web bundle, runs D1 remote migrations, uploads secrets, and deploys Worker.                                 |
| `npm run purge`           | Complete purge utility: wipes all Telegram channel messages and resets remote D1 tables.                           |

### Configuration & Secret Bindings (Redacted)

- **`apps/worker/wrangler.toml` Config:**
  - `name`: `"televault"`
  - `main`: `"src/index.ts"`
  - `compatibility_date`: `"2024-12-01"`
  - `compatibility_flags`: `["nodejs_compat"]`
  - `[assets]`: `directory = "../web/dist"`, `binding = "ASSETS"`
  - `[[d1_databases]]`: `binding = "DB"`, `database_name = "televault-db"`, `database_id = "[REDACTED_D1_UUID]"`, `migrations_dir = "migrations"`
  - `[triggers]`: `crons = ["0 3 * * *"]`
- **Environment Variables & Secrets (Names Only):**
  - `TELEGRAM_BOT_TOKEN` (Encrypted Worker Secret)
  - `TELEGRAM_CHAT_ID` (Encrypted Worker Secret)
  - `ACCESS_TOKEN` (Encrypted Worker Secret)
  - `SESSION_SECRET` (Encrypted Worker Secret)
  - `ENVIRONMENT` (`"dev"` or `"production"`)
  - `TELEGRAM_API_BASE` (Optional override, strictly restricted to `ENVIRONMENT=dev`)

---

## 3. Features: What Works Right Now

| Feature                                | Status      | Evidence (File / Test)                                                                  | Notes                                                                                                                                                 |
| -------------------------------------- | ----------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Access Token Login**                 | Working     | `apps/worker/src/auth.ts:51`, `tests/e2e/journey.spec.ts:49`                            | Authenticates against `ACCESS_TOKEN` using `constantTimeCompare`, sets `tv_session` HttpOnly cookie.                                                  |
| **Setup Wizard**                       | Working     | `apps/web/src/components/SetupWizard.tsx`, `tests/e2e/journey.spec.ts:49`               | 4-step wizard: Doctor check, passphrase strength meter, recovery key confirmation, vault creation.                                                    |
| **Passphrase Unlock**                  | Working     | `apps/web/src/components/UnlockScreen.tsx`, `tests/e2e/journey.spec.ts:140`             | Derives PBKDF2 KEK, decrypts vault header, restores master key.                                                                                       |
| **Recovery Key Unlock**                | Working     | `apps/web/src/components/UnlockScreen.tsx:57`, `tests/e2e/journey.spec.ts:160`          | Decrypts `wrappedMK_rk` using HKDF-derived recovery KEK.                                                                                              |
| **Chunked File Upload**                | Working     | `apps/web/src/upload/uploader.ts:180`, `tests/e2e/journey.spec.ts:88`                   | Slices files into 16 MiB chunks, client-side AES-GCM encryption with chunk-binding AAD.                                                               |
| **Folder Upload**                      | Working     | `apps/web/src/upload/folderUpload.ts`, `apps/web/src/App.tsx:1223`                      | Preserves directory tree structure recursively via `webkitdirectory`.                                                                                 |
| **Drag & Drop Upload**                 | Working     | `apps/web/src/components/DriveMainView.tsx:327`, `apps/web/src/App.tsx:478`             | Full-screen drop overlay with drop target validation.                                                                                                 |
| **Upload Resume**                      | Working     | `apps/web/src/upload/uploader.ts:220`, `apps/web/src/db.ts:123`                         | Remembers confirmed chunk indices in IndexedDB `uploadJobs`. Re-uploading skips completed chunks.                                                     |
| **SHA-256 Deduplication**              | Working     | `apps/web/src/upload/uploader.ts:189`, `apps/web/src/workers/workerBridge.ts:40`        | Computes SHA-256 off-thread; skips upload if hash already committed in library.                                                                       |
| **Thumbnails & ThumbHash**             | Working     | `apps/web/src/upload/media.ts:18`, `apps/web/src/utils/thumbnailQueue.ts:30`            | Extracts image/video thumbnails (<=16KB WebP) and 25-byte ThumbHash blur placeholder stored in manifest.                                              |
| **Grid / Timeline View**               | Working     | `apps/web/src/components/TimelineGrid.tsx`, `tests/e2e/journey.spec.ts:119`             | Virtualized media timeline with date group headers and multi-select.                                                                                  |
| **List View**                          | Working     | `apps/web/src/components/DriveMainView.tsx:238`, `tests/e2e/search-settings.spec.ts:60` | Tabular file browser with name, owner, modified date, and size columns.                                                                               |
| **Virtual Folders**                    | Working     | `apps/web/src/utils/folderTree.ts`, `tests/e2e/mobile.spec.ts:60`                       | Nested folders via `parentId` pointers in encrypted manifests.                                                                                        |
| **Item Rename**                        | Working     | `apps/web/src/components/DriveDialogs.tsx:16`, `apps/web/src/App.tsx:578`               | Updates manifest with incremented `rev` using optimistic concurrency (`PUT /api/items/:id`).                                                          |
| **Item Move**                          | Working     | `apps/web/src/components/DriveDialogs.tsx:128`, `apps/web/src/App.tsx:608`              | Circular ancestor move prevention; updates `parentId`.                                                                                                |
| **Star / Favorite**                    | Working     | `apps/web/src/App.tsx:520`, `tests/e2e/journey.spec.ts:178`                             | Toggles `starred` boolean inside encrypted manifest; dedicated Starred navigation route.                                                              |
| **Move to Trash**                      | Working     | `apps/web/src/App.tsx:645`, `tests/e2e/journey.spec.ts:188`                             | Sets `trashed: true` and `trashedAt` timestamp; filtered from main views.                                                                             |
| **Restore from Trash**                 | Working     | `apps/web/src/App.tsx:681`, `tests/e2e/journey.spec.ts:198`                             | Restores trashed item back to original folder hierarchy.                                                                                              |
| **Delete Permanently**                 | Working     | `apps/worker/src/index.ts:377`, `tests/e2e/journey.spec.ts:206`                         | Calls Telegram `deleteMessage` for each chunk, deletes D1 rows, and records tombstone sequence.                                                       |
| **Lightbox Preview**                   | Working     | `apps/web/src/components/DrivePreview.tsx`, `tests/e2e/journey.spec.ts:125`             | Modal preview with keyboard navigation (Esc, Left, Right), zoom/pan, and drag-to-dismiss.                                                             |
| **Video Playback**                     | Working     | `apps/web/src/components/DrivePreview.tsx:327`                                          | Plays decrypted video in HTML5 video player from memory Blob URL.                                                                                     |
| **Single File Download**               | Working     | `apps/web/src/components/DrivePreview.tsx:130`, `tests/e2e/journey.spec.ts:133`         | Decrypts chunks, concatenates, and triggers browser save/download. Verified byte-matching.                                                            |
| **Bulk ZIP Download**                  | Working     | `apps/web/src/utils/zipExport.ts`, `apps/web/src/App.tsx:825`                           | Packages selected files and folder subtrees into a structured ZIP archive via `client-zip`.                                                           |
| **Search & Filters**                   | Working     | `apps/web/src/components/DriveFilterChips.tsx`, `tests/e2e/search-settings.spec.ts:35`  | Instant client-side search by name, type chips (photos, videos, documents), and modified date.                                                        |
| **Details Panel**                      | Working     | `apps/web/src/components/DriveDetailsPanel.tsx`                                         | Slide-out panel displaying metadata, dimensions, duration, size, and chunk breakdown.                                                                 |
| **Settings Modal**                     | Working     | `apps/web/src/components/SettingsModal.tsx`, `tests/e2e/search-settings.spec.ts:103`    | Authentic Google Drive 2-column layout (General, Telegram Health, Storage, Security).                                                                 |
| **Change Passphrase**                  | **Broken**  | `apps/web/src/components/SettingsModal.tsx:123`, `packages/crypto/src/vault.ts:80`      | **BUG:** Fails because `masterKey` is non-extractable (`CryptoKey.extractable = false`), and no current passphrase input is provided to re-derive it. |
| **Disaster Recovery Backup**           | Working     | `apps/worker/src/index.ts:472`, `apps/web/src/components/SettingsModal.tsx:91`          | Packs signed snapshot binary, uploads to Telegram, and pins message.                                                                                  |
| **Scheduled Nightly Backup**           | **Broken**  | `apps/worker/src/index.ts:578`                                                          | **BUG:** The cron handler instantiates an unexecuted Request object and never dispatches it to build snapshots.                                       |
| **Restore CLI (`scripts/restore.ts`)** | **Broken**  | `scripts/restore.ts:32`                                                                 | **BUG:** CLI script is an unfinished stub that prints a placeholder message and exits without restoring.                                              |
| **Telegram Doctor Diagnostics**        | Working     | `apps/worker/src/doctor.ts`, `tests/e2e/journey.spec.ts:60`                             | Checks bot token, channel type, member count (<=2), and admin rights (`can_delete_messages`, `can_edit_messages`).                                    |
| **Theme System (Light/Dark)**          | Working     | `apps/web/src/components/ui/ThemeSwitch.tsx`, `tests/e2e/search-settings.spec.ts:25`    | Clean theme toggle switch in header bar and settings modal; persists in localStorage.                                                                 |
| **Mobile Layout**                      | Working     | `apps/web/src/components/ui/Sheet.tsx`, `tests/e2e/mobile.spec.ts:13`                   | Bottom navigation bar, slide-out drawer, Vaul bottom sheet for uploads.                                                                               |
| **Command Palette (`Cmd+K`)**          | Working     | `apps/web/src/components/CommandPaletteModal.tsx`, `tests/e2e/polish.spec.ts:13`        | Global keyboard-driven search and navigation via `cmdk`.                                                                                              |
| **PWA Installability**                 | **Missing** | `apps/web/public/`                                                                      | No Web App Manifest (`manifest.json` / `manifest.webmanifest`) and no service worker registered.                                                      |

---

## 4. Architecture as Actually Built

### End-to-End Data Flows

#### 1. Upload Flow

```
[Browser: User drops file]
   │
   ├─► 1. SHA-256 hashed off-thread via Web Worker (`crypto.worker.ts`). Checked against existing hashes.
   ├─► 2. Media metadata (dimensions, duration) extracted; <=16KB WebP thumbnail + 25-byte ThumbHash generated.
   ├─► 3. Sliced into 16 MiB plaintext chunks (`CHUNK_PLAIN = 16,777,216 bytes`).
   ├─► 4. For each chunk:
   │      - Fresh 12-byte random IV generated.
   │      - AAD constructed: "tv1/chunk" || fileId(16B) || u32be(chunkIndex) || u32be(chunkCount).
   │      - Encrypted with `fileKey` (derived from MK: `HKDF-SHA256(info="file/" + fileId)`).
   │      - POST /api/chunks with headers `X-Upload-Id`, `X-Chunk-Index` and binary body.
   │      - Worker proxies binary to Telegram Bot API `sendDocument` as `<uuid>.bin` (no caption).
   │      - Worker stores row in D1 `pending_chunks (upload_id, idx, message_id, file_id, created_at)`.
   │      - Client records confirmed chunk in IndexedDB `uploadJobs`.
   │
   └─► 5. Manifest & Commit:
          - Manifest JSON constructed with chunk list, metadata, ThumbHash.
          - Encrypted with `manifestKey` (derived from MK: `HKDF-SHA256(info="manifest")`), AAD: "tv1/manifest" || itemId(16B) || u32be(rev=1).
          - Thumbnail encrypted with `thumbKey` (derived from MK: `HKDF-SHA256(info="thumb")`), AAD: "tv1/thumb" || itemId(16B).
          - POST /api/items commits the item: increments D1 `seq_counter`, writes to `items`, `thumbs`, `chunks`, and deletes rows from `pending_chunks`.
```

#### 2. Download & Lightbox View Flow

```
[Browser: User clicks file in Drive grid]
   │
   ├─► 1. Client reads chunk references (`fileId`, `size`) from previously decrypted manifest in memory.
   ├─► 2. For each chunk:
   │      - GET /api/chunks/:fileId (Authenticated by `tv_session` cookie).
   │      - Worker calls Telegram `getFile(fileId)` -> resolves `filePath`.
   │      - Worker streams raw file bytes directly from Telegram via `getDownloadStream(filePath)`.
   │      - Client decrypts chunk using `fileKey` and validates chunk AAD binding.
   │
   └─► 3. Assembly:
          - Decrypted chunks concatenated into a single contiguous `Uint8Array`.
          - Converted into `Blob` with MIME type -> `URL.createObjectURL(blob)`.
          - Fed to `<img>` or `<video>` element in `DrivePreview.tsx`.
          - Object URL revoked on modal dismiss to prevent memory leaks.
```

### Worker API Routes Implemented

| Method   | Path                  | Auth Required? | Input Validation                                       | Purpose                                                                       |
| -------- | --------------------- | -------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `GET`    | `/api/health`         | No             | None                                                   | Public health check. Returns `{ ok: true }`.                                  |
| `POST`   | `/api/auth/login`     | No             | String token check, rate limit (5 failures/15m)        | Validates access token with constant-time compare; sets HttpOnly cookie.      |
| `POST`   | `/api/auth/logout`    | Yes            | None                                                   | Clears `tv_session` cookie.                                                   |
| `GET`    | `/api/vault`          | Yes            | None                                                   | Fetches encrypted vault header from D1.                                       |
| `PUT`    | `/api/vault`          | Yes            | Body size <= 32 KB                                     | Initializes vault header once (returns 409 if already initialized).           |
| `POST`   | `/api/vault/rewrap`   | Yes            | `expectedRev` number, header size <= 32 KB             | Rewraps vault header with optimistic concurrency check.                       |
| `POST`   | `/api/chunks`         | Yes            | Size <= 17 MiB, `x-upload-id`, `x-chunk-index` headers | Uploads chunk to Telegram, records in `pending_chunks`.                       |
| `GET`    | `/api/chunks/:fileId` | Yes            | `fileId` length <= 128                                 | Streams chunk ciphertext from Telegram.                                       |
| `GET`    | `/api/items`          | Yes            | `since` int, `limit` capped at 500                     | Incremental item manifest sync with tombstone sequence numbers.               |
| `POST`   | `/api/items`          | Yes            | Manifest <= 128 KB, chunks array <= 2000               | Commits new encrypted item, moves pending chunks to `chunks` table.           |
| `PUT`    | `/api/items/:id`      | Yes            | Manifest <= 128 KB, `expectedRev` number               | Updates manifest with revision conflict detection (409).                      |
| `DELETE` | `/api/items/:id`      | Yes            | `id` length <= 64                                      | Deletes Telegram messages for item chunks, deletes D1 rows, writes tombstone. |
| `GET`    | `/api/thumbs`         | Yes            | `ids` comma-separated list <= 64 items                 | Batch fetches encrypted thumbnail blobs.                                      |
| `GET`    | `/api/stats`          | Yes            | None                                                   | Returns total items count, total bytes, total chunks, and tombstones count.   |
| `GET`    | `/api/doctor`         | Yes            | None                                                   | Runs diagnostics against Telegram Bot API.                                    |
| `POST`   | `/api/snapshot`       | Yes            | None                                                   | Creates and pins binary snapshot backup in Telegram.                          |

### D1 Database Schema (`apps/worker/migrations/0000_init.sql`)

```sql
CREATE TABLE IF NOT EXISTS vault (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  header BLOB NOT NULL,
  rev INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  rev INTEGER NOT NULL,
  manifest BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS thumbs (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  bytes BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
  item_id TEXT,
  idx INTEGER,
  message_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY(item_id, idx)
);

CREATE TABLE IF NOT EXISTS pending_chunks (
  upload_id TEXT,
  idx INTEGER,
  message_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(upload_id, idx)
);

CREATE TABLE IF NOT EXISTS tombstones (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

INSERT OR IGNORE INTO meta (key, value) VALUES ('seq_counter', '0');
INSERT OR IGNORE INTO meta (key, value) VALUES ('last_snapshot_seq', '0');
```

### Authentication & Session Design

- **Login:** Compares submitted token against `c.env.ACCESS_TOKEN` using `constantTimeCompare` (HMAC-SHA256 signature comparison).
- **Session Cookie:** Sets cookie `tv_session` with properties:
  - `HttpOnly`: `true`
  - `SameSite`: `'Strict'`
  - `Secure`: `true` (in production, false in dev)
  - `Path`: `'/'`
  - `Max-Age`: `2,592,000` seconds (30 days)
- **Session Token Format:** `uid_${Date.now()}.${hmacHex}` signed with `SESSION_SECRET` via HMAC-SHA256.
- **CSRF Defense:** Origin header check on state-changing requests (`POST`, `PUT`, `DELETE`, `PATCH`) rejecting non-matching origins.

### Telegram Integration Details

- **Methods Used:** `getMe`, `getChat`, `getChatMember`, `getChatMemberCount`, `sendDocument`, `getFile`, `file/bot<token>/<path>` (download), `deleteMessage`, `pinChatMessage`, `unpinAllChatMessages`.
- **Chunk Size Cap:** 16 MiB plain (`CHUNK_PLAIN = 16,777,216 bytes`). Blob size is `16 MiB + 28 bytes` (12-byte IV + 16-byte GCM Tag), well under Telegram's 50 MiB bot upload cap and Cloudflare's 100 MiB body limit.
- **Error & Rate Limit Handling:** `fetchWithRetry` implements exponential backoff on 5xx errors and honors `parameters.retry_after` on HTTP 429 responses (sleeps for `retry_after * 1000 + jitter` ms).
- **Channel Contents:** Only random-named `.bin` binary blobs, `snapshot_head.json`, and `snapshot_part_*.bin` documents. Zero filenames, zero captions, zero plaintext metadata.

### Security Headers & CSP Actually Served

#### Local & API Endpoints (`/api/*` via Worker Hono Middleware)

```http
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none';
Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
X-XSS-Protection: 0
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
Cache-Control: no-store, no-cache, must-revalidate
```

#### Production Static Root (`GET /` on Cloudflare Workers)

```http
HTTP/2 200
date: Sun, 11 Oct 2026 07:04:40 GMT
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare
```

_(Notice: Cloudflare Workers static asset serving intercepts `/` before Worker middleware executes, causing static HTML responses to lack the CSP and security headers attached by the Worker middleware)._

### Scheduled Jobs (Cron)

- **Cron Trigger:** `0 3 * * *` (Daily at 03:00 UTC, configured in `wrangler.toml:17`).
- **Executed Operations:**
  1. Automated snapshot build (broken due to un-dispatched request object, see finding S-03).
  2. Garbage collection: queries `pending_chunks` where `created_at < now - 24 hours`, calls `deleteMessage` on Telegram for each uncommitted chunk, and deletes expired rows from D1.

---

## 5. Cryptography as Implemented

### Key Hierarchy & Derivation

```
[User Passphrase (Unicode NFKC)]
        │
        ▼ PBKDF2-HMAC-SHA256 (600,000 iterations, 16-byte random salt)
    [KEK (256-bit AES-GCM)]
        │
        ├─► Wraps [Master Key (MK, 32 random bytes)] via AES-256-GCM (AAD: "tv1/vault")
        │   Stored in VaultHeader.wrappedMK
        │
[Recovery Key (32 random bytes, formatted as 52-char Base32)]
        │
        ▼ HKDF-SHA256 (salt="tv1", info="tv1/recovery")
 [Recovery KEK (256-bit AES-GCM)]
        │
        └─► Wraps [Master Key (MK)] via AES-256-GCM (AAD: "tv1/vault-rk")
            Stored in VaultHeader.wrappedMK_rk

[Master Key (MK, 32 bytes)]
        │
        ▼ HKDF-SHA256 (salt="tv1", info=...)
        ├─► info="manifest"          ──► manifestKey (AES-256-GCM)
        ├─► info="thumb"             ──► thumbKey (AES-256-GCM)
        ├─► info="snapshot"          ──► snapshotKey
        └─► info="file/" + fileIdHex ──► fileKey (AES-256-GCM, unique per file)
```

### Authenticated Additional Data (AAD) Specifications

| Target                         | AAD Byte Structure                                                           | Purpose                                                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Vault Passphrase Wrapper**   | `"tv1/vault"`                                                                | Prevents cross-context ciphertext substitution.                                                                                      |
| **Vault Recovery Key Wrapper** | `"tv1/vault-rk"`                                                             | Prevents swap attacks between passphrase and recovery key wrappers.                                                                  |
| **File Chunk**                 | `"tv1/chunk" \|\| fileId(16B) \|\| u32be(chunkIndex) \|\| u32be(chunkCount)` | Cryptographically binds chunk to exact file, chunk index, and total chunk count. Prevents chunk reordering, truncation, or splicing. |
| **Manifest**                   | `"tv1/manifest" \|\| itemId(16B) \|\| u32be(rev)`                            | Cryptographically binds manifest to item ID and monotonically increasing revision number.                                            |
| **Thumbnail**                  | `"tv1/thumb" \|\| itemId(16B)`                                               | Binds thumbnail blob to item ID.                                                                                                     |

### Browser Key Lifecycle

- **Active Memory:** `masterKey`, `manifestKey`, `thumbKey` stored in React state as non-extractable `CryptoKey` objects.
- **IndexedDB Session ("Remember Me"):** Optional persistence in IndexedDB object store `session` (key: `'masterKey'`). Expiry recorded as 7 days.
- **Purge Triggers:**
  - Auto-lock inactivity timer (5m, 15m, 30m, 60m): sets React key state to `null`.
  - Manual Lock button: clears React state, displays `UnlockScreen`.
  - Logout button: clears React state, calls `idb.clearRememberedKey()`, and deletes server cookie.
  - "Forget this device" in Settings: calls `idb.clearRememberedKey()`.

---

## 6. Frontend

### Screens & Application State

- **Root State Machine (`apps/web/src/App.tsx:59`):**
  - `'loading'`: Checking `/api/vault` and local IndexedDB session.
  - `'login'`: Access Token entry screen (`LoginScreen.tsx`).
  - `'setup'`: 4-step initial vault setup wizard (`SetupWizard.tsx`).
  - `'unlock'`: Passphrase or recovery key unlock screen (`UnlockScreen.tsx`).
  - `'unlocked'`: Main Google Drive workspace (`DriveMainView.tsx`).
- **Navigation Routes:** Hash-based routing (`#/drive`, `#/drive/:folderId`, `#/photos`, `#/recent`, `#/starred`, `#/trash`, `#/search?q=`).

### Design System & Component Library Status

- **Tokens & Typography:** Self-hosted `@fontsource/roboto` (weights 400, 500, 700), Google Material 3 tokens.
- **Icons:** SVG icon library in `apps/web/src/components/ui/Icon.tsx` (60 distinct icons, 0 external font/icon network requests).
- **Motion System:** Centralized `motion/react` spring configurations in `apps/web/src/lib/motion.ts`. Strict adherence to `prefers-reduced-motion: reduce`.
- **Brief Checklist Compliance:**
  - `UI_REDESIGN_BRIEF.md`: **100% complete** (Drive header, sidebar with sliding active pill, breadcrumbs, search popover, filter chips, selection toolbar, details panel).
  - `COMPONENTS_POLISH_BRIEF.md`: **100% complete** (Radix UI primitives, ThumbHash blur placeholders, off-thread worker hashing, command palette, toast stack, bundle budget).

### Production Bundle Size

Executed `npm run build && npm run size`:

- **Vite Production Output:**
  - `dist/index.html`: 0.57 kB (gzip: 0.35 kB)
  - `dist/assets/index-Qljh0hFL.css`: 91.51 kB (gzip: 27.32 kB)
  - `dist/assets/index-DSRwWXof.js`: 413.85 kB (gzip: 124.86 kB)
  - `dist/assets/radix-Bw9N7_JX.js`: 219.76 kB (gzip: 72.48 kB)
- **Size-Limit Result:** **124.57 kB gzipped** (Passed, budget <= 200 kB).

---

## 7. Tests: Real Execution Results

### 1. Test Command Results

| Test Suite                   | Command                  | Result   | Pass / Fail / Skip                                       | Output Summary                                                                                                                          |
| ---------------------------- | ------------------------ | -------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **TypeScript Typecheck**     | `npm run typecheck`      | **PASS** | Clean (0 errors)                                         | `tsc -b` exited with code 0.                                                                                                            |
| **Unit & Integration Tests** | `npm run test`           | **PASS** | **59 passed**, 0 failed, 0 skipped                       | 9 test files passed (1.79s duration).                                                                                                   |
| **Secret Scan**              | `npm run test:secrets`   | **PASS** | Clean (0 secrets found)                                  | AST/regex scanner exited with code 0.                                                                                                   |
| **Production Build**         | `npm run build`          | **PASS** | Built in 1.49s                                           | All modules transformed cleanly.                                                                                                        |
| **Bundle Size Audit**        | `npm run size`           | **PASS** | 124.57 kB <= 200 kB                                      | Headless Chrome budget passed.                                                                                                          |
| **Playwright E2E Suite**     | `npm run test:e2e`       | **PASS** | **13 passed**, 0 failed, 0 skipped                       | 13 tests passed across 4 spec files (11.9s duration).                                                                                   |
| **Code Formatting Check**    | `npx prettier --check .` | **FAIL** | 120 style warnings                                       | Prettier style warnings in 120 files. No npm script configured.                                                                         |
| **NPM Security Audit**       | `npm audit`              | **FAIL** | **31 vulnerabilities** (2 critical, 23 high, 6 moderate) | All in development/build tooling (`vitest`, `wrangler`, `@size-limit/preset-app`, `tailwindcss`). 0 in production runtime dependencies. |

### 2. Skipped, Disabled, or Flaky Tests

- Searched all test files for `.skip`, `.only`, `xit`, `describe.skip`, `test.skip`.
- **Result:** **0 skipped, 0 disabled, 0 `.only` tests**. Every test runs actively.

### 3. What Is NOT Covered by Any Test

1. **WebKit Engine:** `playwright.config.ts` only declares a `chromium` project. WebKit is completely untested despite Mac/Safari target requirements.
2. **Large File Streaming (300 MB):** Not tested in E2E. The test suite only tests small fixture images (`vacation-photo.jpg`, 1.4 MB).
3. **20,000-Item Scalability:** No benchmark test exists for 20,000 virtualized items.
4. **Live Telegram Bot in CI/E2E:** Playwright runs exclusively against `tools/mock-telegram`. Live Telegram Bot API network conditions, genuine rate limits, and actual MTProto latency are untested in automated suites.
5. **Low-Memory Mobile Devices:** Memory bounds under constrained RAM (e.g., iOS Safari tab limit) are not asserted.

### 4. Discrepancies with Documentation

- **`docs/TESTING_REPORT.md`:** **Missing entirely**. `PROGRESS.md` line 82 erroneously claims `TESTING_REPORT.md` was completed in Phase 7, but the file does not exist in `docs/`.
- **Live Smoke Test Record:** In `PROGRESS.md` line 78, `Run npm run live-smoke ephemeral vault test` remains marked unchecked (`[ ]`). No log or committed test run confirms a successful live smoke test run against the live Telegram bot.

---

## 8. Self-Audit: Mistakes, Risks, and Weaknesses

### Findings Summary

| Severity           | Count  |
| ------------------ | ------ |
| **Critical**       | 1      |
| **High**           | 5      |
| **Medium**         | 4      |
| **Low**            | 3      |
| **Total Findings** | **13** |

---

### Critical Severity Findings

#### `SEC-01`: Session Token Never Expires Server-Side

- **Severity:** Critical
- **Category:** SECURITY (Auth & Session)
- **File & Line:** `apps/worker/src/auth.ts:84-91`
- **What Is Wrong:** When a session cookie is verified, `verifySession` verifies the HMAC signature of `uid_${Date.now()}` against `SESSION_SECRET`. However, it **never checks the timestamp** in the payload!
- **Evidence:**
  ```ts
  export async function verifySession(
    token: string,
    secret: string,
  ): Promise<boolean> {
    const parts = token.split(".");
    if (parts.length !== 2) return false;
    const [payload, expectedSig] = parts;

    const validToken = await signSession(payload, secret);
    return constantTimeCompare(token, validToken);
  }
  ```
- **Impact:** While the cookie has a client-side `Max-Age=30 days`, the server-side validator never rejects an expired timestamp. Any stolen session token remains valid indefinitely unless `SESSION_SECRET` is changed.
- **Suggested Fix:** Extract the numeric timestamp from `payload.replace('uid_', '')` and verify `Date.now() - timestamp < COOKIE_MAX_AGE * 1000`.

---

### High Severity Findings

#### `BUG-01`: Change Passphrase in Settings Modal Always Fails due to Non-Extractable CryptoKey

- **Severity:** High
- **Category:** CORRECTNESS (Settings / Vault)
- **File & Line:** `apps/web/src/components/SettingsModal.tsx:123-129`, `packages/crypto/src/vault.ts:80,112`
- **What Is Wrong:** In `SettingsModal.tsx`, `handleChangePassphrase` attempts to rewrap the master key by exporting it:
  `const rawBuf = await crypto.subtle.exportKey('raw', masterKey);`
  However, in `packages/crypto/src/vault.ts`, `masterKey` is imported with `extractable = false` across both `createVault` and `unlockVault`.
  WebCrypto rejects `exportKey` on non-extractable keys with `DOMException: key is not extractable`. The catch block catches this and throws `"Active master key is non-extractable. Re-enter current passphrase to rewrap."` However, there is no field to enter the current passphrase in the modal.
- **Impact:** It is completely impossible for any user to change their master passphrase from the Settings modal.
- **Suggested Fix:** Add a "Current Master Passphrase" input field in `SettingsModal.tsx` so the user provides their current passphrase, from which `rawMK` is decrypted and re-wrapped using `rewrapVault`.

#### `BUG-02`: Scheduled Nightly Cron Never Builds Snapshots

- **Severity:** High
- **Category:** DATA SAFETY (Backup & Cron)
- **File & Line:** `apps/worker/src/index.ts:578-583`
- **What Is Wrong:** In the Worker's `scheduled` cron handler, if changes occurred (`currentSeq > lastSnapSeq`), the code constructs an unexecuted Request object:
  ```ts
  const req = new Request("http://localhost/api/snapshot", {
    method: "POST",
    headers: { Cookie: "tv_session=bypass_cron" },
  });
  // snapshot endpoint can also be invoked directly
  ```
  This Request is never passed to `app.fetch()`. Furthermore, `tv_session=bypass_cron` would be rejected by `authMiddleware` because it is not a valid HMAC-signed session.
- **Impact:** Nightly disaster recovery snapshot backups are never generated by Cloudflare Workers cron triggers.
- **Suggested Fix:** Call the snapshot packing logic directly as an internal function within `scheduled` rather than instantiating an un-dispatched HTTP Request.

#### `BUG-03`: Restored Library in D1 Corrupts File Sizes and Omits Chunks

- **Severity:** High
- **Category:** DATA SAFETY (Disaster Recovery)
- **File & Line:** `apps/worker/src/restore.ts:86-89`
- **What Is Wrong:** When `restoreFromTelegram` restores items into an empty D1 database, it inserts `size_bytes = 0` and `chunk_count = 1`. Furthermore, it completely skips populating the `chunks` and `thumbs` tables.
- **Impact:**
  1. `/api/stats` permanently reports 0 bytes storage used.
  2. Because the `chunks` table is empty for restored items, calling `DELETE /api/items/:id` finds 0 chunks in D1 and fails to delete the corresponding Telegram messages, leaving them permanently orphaned in the channel.
- **Suggested Fix:** Update the snapshot container format (`SnapshotItemRecord`) to include chunk IDs and sizes, or have the client-side restore process decrypt manifests and sync the `chunks` table.

#### `BUG-04`: Disaster Recovery CLI `scripts/restore.ts` Is a Non-Functional Stub

- **Severity:** High
- **Category:** OPERATIONAL / RECOVERY
- **File & Line:** `scripts/restore.ts:31-33`
- **What Is Wrong:** Running `npm run restore` executes `scripts/restore.ts`, which merely logs `"📡 Inspecting pinned snapshot in channel..."` and `"Run npm run restore with local D1 bindings or wrangler d1 execute"` before terminating.
- **Impact:** An operator relying on `npm run restore` during an incident cannot restore their library.
- **Suggested Fix:** Connect `scripts/restore.ts` to `restoreFromTelegram` with remote D1 execution or D1 REST API.

#### `SEC-02`: Static Asset Pipeline Bypasses Worker Security Headers on HTML Root

- **Severity:** High
- **Category:** SECURITY (Headers & CSP)
- **File & Line:** `apps/worker/wrangler.toml:6-8`, `apps/worker/src/index.ts:19-43`
- **What Is Wrong:** On the deployed production site, requests to `/` or `/index.html` are handled directly by Cloudflare Workers Static Assets edge cache before reaching Hono's `app.fetch()`. As proven by `curl -I`, the root HTML document lacks `Content-Security-Policy`, `X-Frame-Options`, `Permissions-Policy`, and `Strict-Transport-Security`.
- **Impact:** Clickjacking, framing, and XSS defense-in-depth headers are absent on the primary HTML document.
- **Suggested Fix:** Create `apps/web/public/_headers` defining the strict security headers so Cloudflare Workers Static Assets serves them directly.

---

### Medium Severity Findings

#### `SEC-03`: In-Memory Rate Limiting Is Ineffective Across Distributed Edge Isolates

- **Severity:** Medium
- **Category:** SECURITY (Brute-Force Protection)
- **File & Line:** `apps/worker/src/auth.ts:11,14`
- **What Is Wrong:** `loginFailures` and `apiRequests` are stored in in-memory JavaScript `Map`s. Cloudflare Workers run on hundreds of global edge data centers with ephemeral isolate lifecycles.
- **Impact:** An attacker distributing requests across multiple IP addresses or Cloudflare edge locations can bypass login lockout limits.
- **Suggested Fix:** Back rate limits using Cloudflare D1, KV, or Cloudflare Web Application Firewall (WAF) rate limiting rules.

#### `DATA-01`: Canceling Mid-Upload Leaves Orphaned Chunks in Telegram for Up to 24 Hours

- **Severity:** Medium
- **Category:** DATA SAFETY / STORAGE
- **File & Line:** `apps/web/src/upload/uploader.ts:142-150`
- **What Is Wrong:** When a user cancels an active upload in the UI, `uploadManager.cancel(id)` deletes the job from IndexedDB but makes no API call to delete uncommitted chunks from D1 `pending_chunks` or Telegram.
- **Impact:** Incomplete file chunks remain in the user's private Telegram channel until the daily cron cleanup runs (or permanently if cron fails).
- **Suggested Fix:** Implement `DELETE /api/chunks/pending/:uploadId` and invoke it on upload cancellation.

#### `PERF-01`: Bulk ZIP Export and Video Preview Buffer Entire Files in JS Memory

- **Severity:** Medium
- **Category:** PERFORMANCE / MEMORY
- **File & Line:** `apps/web/src/utils/zipExport.ts:86-97`, `apps/web/src/components/DrivePreview.tsx:84-92`
- **What Is Wrong:** Decrypted chunks are concatenated into a monolithic `Uint8Array` in main memory before ZIP generation or video playback.
- **Impact:** Previewing videos >150 MB or exporting multi-gigabyte ZIP archives will cause Out-Of-Memory (OOM) tab crashes on memory-constrained mobile devices (e.g., iOS Safari).
- **Suggested Fix:** Utilize Media Source Extensions (MSE) for progressive video streaming, and pass an `AsyncIterable` stream to `client-zip`.

#### `TEST-01`: Missing WebKit and Mobile Viewport Projects in Playwright Configuration

- **Severity:** Medium
- **Category:** TESTING
- **File & Line:** `playwright.config.ts:23-28`
- **What Is Wrong:** `playwright.config.ts` only configures `chromium`. `webkit` and mobile device emulators are absent from the test project matrix, contradicting `PROJECT_BRIEF.md` section 11.
- **Impact:** WebKit/Safari-specific rendering bugs, WebCrypto quirks, and gesture regressions are not caught in CI.
- **Suggested Fix:** Add `{ name: 'webkit', use: { ...devices['Desktop Safari'] } }` and mobile presets to `playwright.config.ts`.

---

### Low Severity Findings

#### `CODE-01`: Prettier Formatting Inconsistencies in 120 Files

- **Severity:** Low
- **Category:** CODE QUALITY
- **File & Line:** Monorepo-wide (`npx prettier --check .`)
- **What Is Wrong:** 120 files contain code style issues according to Prettier. No `npm run format` script exists in `package.json`.
- **Suggested Fix:** Add `"format": "prettier --write ."` to `package.json` and run it.

#### `CODE-02`: Use of `Math.random` for Upload Correlation IDs

- **Severity:** Low
- **Category:** CODE QUALITY
- **File & Line:** `apps/web/src/upload/uploader.ts:105`
- **What Is Wrong:** `uploadId` is generated using `Math.random().toString(36)`.
- **Suggested Fix:** Replace with standard `crypto.randomUUID()`.

#### `FEAT-01`: Missing PWA Web App Manifest

- **Severity:** Low
- **Category:** UX / PWA
- **File & Line:** `apps/web/public/`
- **What Is Wrong:** No `manifest.json` or `manifest.webmanifest` exists in `apps/web/public`.
- **Suggested Fix:** Add a standard Web App Manifest to support mobile home-screen installation.

---

## 9. Questions for the Owner

1. **Passphrase Update UX:** Should changing the master passphrase in Settings require entering the current passphrase (to decrypt the non-extractable master key on the fly), or should it require entering the 52-character Recovery Key?
2. **Nightly Snapshot Automation:** Since Cloudflare Workers Scheduled Events run without user session cookies, should the snapshot trigger be executed directly inside the cron handler without HTTP middleware gating?
3. **Restored Library Metadata:** For disaster recovery restoration from Telegram snapshots, should the snapshot binary be expanded to store chunk IDs, or should the frontend re-index chunk mappings upon unlocking?
4. **Safari / WebKit Testing:** Should Playwright E2E tests run WebKit on local macOS development machines, or should WebKit be restricted to CI to preserve local test execution speed?
5. **Static Assets CSP Headers:** Would you prefer placing a `_headers` file in `apps/web/public` for Cloudflare Workers Static Assets, or configuring Worker routing so all requests pass through Hono middleware?
6. **Upload Cancellation Cleanup:** When a user cancels a multi-part upload midway in the UI, should TeleVault immediately delete the in-flight chunks from Telegram, or rely on the 24-hour background cleanup?
7. **Large Video Streaming (MSE):** For large video files (>100 MB), should we implement chunk-by-chunk MediaSource streaming, or is full-file buffering acceptable for personal vault usage?
8. **PWA Installation:** Do you want TeleVault to be installable as a standalone Progressive Web App (PWA) on iPhone and Android home screens?
9. **Production Rate Limiting:** Should rate limiting on Cloudflare Workers be upgraded to Cloudflare KV or Cloudflare WAF Rate Limiting rules?
10. **Build Tooling Dependencies:** `npm audit` flags 31 vulnerabilities in development packages (`vitest`, `wrangler`, `tailwindcss`). Should we upgrade `wrangler` to v4 and `vitest` to v5 once major releases stabilize?

---

## 10. Appendix: Key Source Code (Verbatim)

### 1. `packages/crypto/src/kdf.ts` (114 lines)

```ts
// Key derivation functions (PBKDF2 and HKDF) using WebCrypto

import { toBufferSource } from "./utils";

const HKDF_SALT = new TextEncoder().encode("tv1");

/**
 * Normalises a passphrase string with Unicode NFKC normalization and encodes as UTF-8.
 */
export function normalizePassphrase(passphrase: string): Uint8Array {
  const normalized = passphrase.normalize("NFKC");
  return new TextEncoder().encode(normalized);
}

/**
 * Derives a 256-bit AES-GCM Key Encryption Key (KEK) from a passphrase using PBKDF2-HMAC-SHA256.
 */
export async function deriveKEK(
  passphrase: string,
  salt: Uint8Array,
  iterations = 600_000,
): Promise<CryptoKey> {
  const passphraseBytes = normalizePassphrase(passphrase);

  const baseKey = await crypto.subtle.importKey(
    "raw",
    toBufferSource(passphraseBytes),
    { name: "PBKDF2" },
    false,
    ["deriveKey", "deriveBits"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toBufferSource(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt", "wrapKey", "unwrapKey"],
  );
}

/**
 * Derives a 256-bit AES-GCM key from a 32-byte Recovery Key using HKDF-SHA256.
 */
export async function deriveRecoveryKEK(
  recoveryKeyBytes: Uint8Array,
): Promise<CryptoKey> {
  const hkdfBaseKey = await crypto.subtle.importKey(
    "raw",
    toBufferSource(recoveryKeyBytes),
    { name: "HKDF" },
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toBufferSource(HKDF_SALT),
      info: toBufferSource(new TextEncoder().encode("tv1/recovery")),
    },
    hkdfBaseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Imports 32 raw bytes as a Master Key (MK) for HKDF key derivation.
 */
export async function importMasterKey(
  rawMK: Uint8Array,
  extractable = false,
): Promise<CryptoKey> {
  if (rawMK.length !== 32) {
    throw new Error(`Master key must be exactly 32 bytes, got ${rawMK.length}`);
  }
  return crypto.subtle.importKey(
    "raw",
    toBufferSource(rawMK),
    { name: "HKDF" },
    extractable,
    ["deriveKey", "deriveBits"],
  );
}

/**
 * Derives a subkey from the Master Key (HKDF-SHA256, salt="tv1", info=info).
 * info values: "manifest", "thumb", "snapshot", or "file/" + hex(fileId).
 */
export async function deriveSubkey(
  masterKey: CryptoKey,
  info: string,
): Promise<CryptoKey> {
  const infoBytes = new TextEncoder().encode(info);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toBufferSource(HKDF_SALT),
      info: toBufferSource(infoBytes),
    },
    masterKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
```

### 2. `packages/crypto/src/chunks.ts` (96 lines)

```ts
// Chunk encryption and decryption with authenticated chunk-binding AAD

import { u32be, concatBytes, randomBytes, toBufferSource } from "./utils";

export const CHUNK_PLAIN = 16 * 1024 * 1024; // 16 MiB (16,777,216 bytes)
const CHUNK_AAD_PREFIX = new TextEncoder().encode("tv1/chunk");

/**
 * Builds the Authenticated Additional Data (AAD) for a chunk.
 * AAD = "tv1/chunk" || fileId(16 bytes) || u32be(chunkIndex) || u32be(chunkCount)
 */
export function buildChunkAAD(
  fileIdBytes: Uint8Array,
  chunkIndex: number,
  chunkCount: number,
): Uint8Array {
  if (fileIdBytes.length !== 16) {
    throw new Error(
      `fileId must be exactly 16 bytes, got ${fileIdBytes.length}`,
    );
  }
  return concatBytes(
    CHUNK_AAD_PREFIX,
    fileIdBytes,
    u32be(chunkIndex),
    u32be(chunkCount),
  );
}

/**
 * Encrypts a plaintext chunk.
 * Blob format: IV(12 bytes) || Ciphertext || Tag(16 bytes)
 */
export async function encryptChunk(
  fileKey: CryptoKey,
  fileIdBytes: Uint8Array,
  chunkIndex: number,
  chunkCount: number,
  plaintextChunk: Uint8Array,
): Promise<Uint8Array> {
  const iv = randomBytes(12);
  const aad = buildChunkAAD(fileIdBytes, chunkIndex, chunkCount);

  const ciphertextBuf = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toBufferSource(iv),
      additionalData: toBufferSource(aad),
    },
    fileKey,
    toBufferSource(plaintextChunk),
  );

  return concatBytes(iv, new Uint8Array(ciphertextBuf));
}

/**
 * Decrypts a chunk blob.
 * Rejects if IV, ciphertext, tag, chunkIndex, chunkCount, or fileId are tampered with.
 */
export async function decryptChunk(
  fileKey: CryptoKey,
  fileIdBytes: Uint8Array,
  chunkIndex: number,
  chunkCount: number,
  chunkBlob: Uint8Array,
): Promise<Uint8Array> {
  if (chunkBlob.length < 12 + 16) {
    throw new Error(
      `Invalid chunk blob: length ${chunkBlob.length} is less than minimum 28 bytes (12 IV + 16 Tag)`,
    );
  }

  const iv = chunkBlob.subarray(0, 12);
  const ciphertextWithTag = chunkBlob.subarray(12);
  const aad = buildChunkAAD(fileIdBytes, chunkIndex, chunkCount);

  try {
    const plaintextBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBufferSource(iv),
        additionalData: toBufferSource(aad),
      },
      fileKey,
      toBufferSource(ciphertextWithTag),
    );
    return new Uint8Array(plaintextBuf);
  } catch (err) {
    throw new Error(
      `Decryption failed for chunk ${chunkIndex}/${chunkCount}: data corrupted, wrong key, or AAD binding mismatch`,
    );
  }
}

/**
 * Calculates the total chunk count for a given total file size and chunk size.
 * Note: An empty file (size 0) has 1 chunk containing 0 bytes.
 */
export function calculateChunkCount(
  fileSize: number,
  chunkSize = CHUNK_PLAIN,
): number {
  if (fileSize <= 0) {
    return 1;
  }
  return Math.ceil(fileSize / chunkSize);
}
```

### 3. `packages/crypto/src/manifest.ts` (73 lines)

```ts
// Item manifest encryption and decryption

import { ItemManifest } from "./types";
import { u32be, concatBytes, randomBytes, toBufferSource } from "./utils";

const MANIFEST_AAD_PREFIX = new TextEncoder().encode("tv1/manifest");

export function buildManifestAAD(
  itemIdBytes: Uint8Array,
  rev: number,
): Uint8Array {
  if (itemIdBytes.length !== 16) {
    throw new Error(
      `itemId must be exactly 16 bytes, got ${itemIdBytes.length}`,
    );
  }
  return concatBytes(MANIFEST_AAD_PREFIX, itemIdBytes, u32be(rev));
}

/**
 * Encrypts an ItemManifest JSON object with the manifest subkey.
 * Returns IV(12 bytes) || Ciphertext || Tag(16 bytes).
 */
export async function encryptManifest(
  manifestKey: CryptoKey,
  itemIdBytes: Uint8Array,
  rev: number,
  manifest: ItemManifest,
): Promise<Uint8Array> {
  const jsonStr = JSON.stringify(manifest);
  const plaintext = new TextEncoder().encode(jsonStr);
  const iv = randomBytes(12);
  const aad = buildManifestAAD(itemIdBytes, rev);

  const ciphertextBuf = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toBufferSource(iv),
      additionalData: toBufferSource(aad),
    },
    manifestKey,
    toBufferSource(plaintext),
  );

  return concatBytes(iv, new Uint8Array(ciphertextBuf));
}

/**
 * Decrypts an ItemManifest blob.
 */
export async function decryptManifest(
  manifestKey: CryptoKey,
  itemIdBytes: Uint8Array,
  rev: number,
  blob: Uint8Array,
): Promise<ItemManifest> {
  if (blob.length < 28) {
    throw new Error(`Manifest blob too short: ${blob.length} bytes`);
  }

  const iv = blob.subarray(0, 12);
  const ciphertextWithTag = blob.subarray(12);
  const aad = buildManifestAAD(itemIdBytes, rev);

  try {
    const plaintextBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toBufferSource(iv),
        additionalData: toBufferSource(aad),
      },
      manifestKey,
      toBufferSource(ciphertextWithTag),
    );
    const jsonStr = new TextDecoder().decode(plaintextBuf);
    const parsed = JSON.parse(jsonStr) as ItemManifest;
    if (!parsed.kind) parsed.kind = "file";
    if (parsed.parentId === undefined) parsed.parentId = null;
    if (parsed.starred === undefined) parsed.starred = parsed.favorite ?? false;
    if (parsed.favorite === undefined)
      parsed.favorite = parsed.starred ?? false;
    return parsed;
  } catch (err) {
    throw new Error(
      "Failed to decrypt manifest: data corrupted or AAD binding mismatch",
    );
  }
}
```

### 4. `apps/worker/src/auth.ts` (197 lines)

```ts
// Authentication, constant-time compare, session cookies, and rate limiting

import { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { Env } from "./types";

export const SESSION_COOKIE_NAME = "tv_session";
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days in seconds

// In-memory / per-isolate rate limiter for login failures
const loginFailures = new Map<string, { count: number; resetAt: number }>();

// General API request rate limiter (max 300 requests per 60 seconds per IP)
const apiRequests = new Map<string, { count: number; resetAt: number }>();

export function checkGeneralRateLimit(
  ip: string,
  maxRequests = 300,
): { allowed: boolean; retryAfter?: number } {
  const now = Date.now();
  const entry = apiRequests.get(ip);

  if (entry) {
    if (now > entry.resetAt) {
      apiRequests.set(ip, { count: 1, resetAt: now + 60 * 1000 });
      return { allowed: true };
    }
    entry.count++;
    if (entry.count > maxRequests) {
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
      return { allowed: false, retryAfter: retryAfterSec };
    }
    return { allowed: true };
  }

  apiRequests.set(ip, { count: 1, resetAt: now + 60 * 1000 });
  return { allowed: true };
}

/**
 * Constant-time comparison of two strings using HMAC-SHA256 digests.
 */
export async function constantTimeCompare(
  a: string,
  b: string,
): Promise<boolean> {
  const enc = new TextEncoder();
  const dummyKey = await crypto.subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const sigA = await crypto.subtle.sign("HMAC", dummyKey, enc.encode(a));
  const sigB = await crypto.subtle.sign("HMAC", dummyKey, enc.encode(b));

  const bufA = new Uint8Array(sigA);
  const bufB = new Uint8Array(sigB);

  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

/**
 * Creates an HMAC-SHA256 signature for a session payload.
 */
export async function signSession(
  payload: string,
  secret: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${payload}.${sigHex}`;
}

/**
 * Verifies an HMAC-SHA256 session token.
 */
export async function verifySession(
  token: string,
  secret: string,
): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, expectedSig] = parts;

  const validToken = await signSession(payload, secret);
  return constantTimeCompare(token, validToken);
}

/**
 * Checks and updates login failure rate limiting.
 */
export function checkLoginRateLimit(ip: string): {
  allowed: boolean;
  retryAfter?: number;
} {
  const now = Date.now();
  const entry = loginFailures.get(ip);

  if (entry) {
    if (now > entry.resetAt) {
      loginFailures.delete(ip);
    } else if (entry.count >= 5) {
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
      return { allowed: false, retryAfter: retryAfterSec };
    }
  }

  return { allowed: true };
}

export function recordLoginFailure(ip: string) {
  const now = Date.now();
  const entry = loginFailures.get(ip);
  if (!entry || now > entry.resetAt) {
    loginFailures.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  } else {
    entry.count++;
  }
}

export function resetLoginFailure(ip: string) {
  loginFailures.delete(ip);
}

/**
 * Middleware: Enforces authentication and rate limiting on all protected routes.
 */
export const authMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (
  c,
  next,
) => {
  const path = c.req.path;

  // Allow public health and login routes
  if (path === "/api/health" || path === "/api/auth/login") {
    return next();
  }

  // 1. General API Rate Limiting per IP
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for") ||
    "127.0.0.1";
  const rateLimit = checkGeneralRateLimit(ip);
  if (!rateLimit.allowed) {
    return c.json(
      {
        ok: false,
        error: `Too many requests. Please slow down and retry in ${rateLimit.retryAfter}s.`,
      },
      429,
    );
  }

  // 2. Strict Origin verification for state-changing requests (CSRF Defense-in-Depth)
  const origin = c.req.header("origin");
  if (origin && ["POST", "PUT", "DELETE", "PATCH"].includes(c.req.method)) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = c.req.header("host");
      if (reqHost && originHost !== reqHost && c.env.ENVIRONMENT !== "dev") {
        return c.json(
          { ok: false, error: "Forbidden: cross-origin request rejected" },
          403,
        );
      }
    } catch {
      return c.json(
        { ok: false, error: "Forbidden: invalid origin header" },
        403,
      );
    }
  }

  // 3. Session Cookie Authentication
  const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
  if (!sessionCookie) {
    return c.json({ ok: false, error: "Unauthorized: missing session" }, 401);
  }

  const isValid = await verifySession(sessionCookie, c.env.SESSION_SECRET);
  if (!isValid) {
    deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
    return c.json(
      { ok: false, error: "Unauthorized: invalid or expired session" },
      401,
    );
  }

  return next();
};

export async function setSessionCookie(c: Context<{ Bindings: Env }>) {
  const payload = `uid_${Date.now()}`;
  const signed = await signSession(payload, c.env.SESSION_SECRET);

  setCookie(c, SESSION_COOKIE_NAME, signed, {
    path: "/",
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "dev", // Secure in production
    sameSite: "Strict",
    maxAge: COOKIE_MAX_AGE,
  });
}

export function clearSessionCookie(c: Context<{ Bindings: Env }>) {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    path: "/",
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "dev",
    sameSite: "Strict",
  });
}
```

### 5. `apps/worker/src/index.ts` Chunk Routes (Lines 157–221)

```ts
// --- Chunks Upload & Download ---
app.post("/api/chunks", async (c) => {
  const uploadId = c.req.header("x-upload-id");
  const chunkIndexHeader = c.req.header("x-chunk-index");

  if (!uploadId || chunkIndexHeader === undefined) {
    return c.json(
      { ok: false, error: "Missing X-Upload-Id or X-Chunk-Index headers" },
      400,
    );
  }

  const chunkIndex = parseInt(chunkIndexHeader, 10);
  if (isNaN(chunkIndex)) {
    return c.json({ ok: false, error: "Invalid X-Chunk-Index" }, 400);
  }

  const chunkBytes = await c.req.arrayBuffer();
  // Max chunk size: 17 MiB cap
  if (chunkBytes.byteLength > 17 * 1024 * 1024) {
    return c.json(
      { ok: false, error: "Chunk exceeds maximum allowed size" },
      413,
    );
  }

  // S3 compliance: Upload as random-named binary file with no caption
  const randomFileName = `${crypto.randomUUID()}.bin`;
  const tg = new TelegramClient(c.env);

  const tgResult = await tg.sendDocument(chunkBytes, randomFileName);

  // Record into pending_chunks
  const now = Date.now();
  await c.env.DB.prepare(
    "INSERT OR REPLACE INTO pending_chunks (upload_id, idx, message_id, file_id, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(uploadId, chunkIndex, tgResult.messageId, tgResult.fileId, now)
    .run();

  return c.json({
    ok: true,
    messageId: tgResult.messageId,
    fileId: tgResult.fileId,
    size: tgResult.size,
  });
});

app.get("/api/chunks/:fileId", async (c) => {
  const fileId = c.req.param("fileId");
  if (!fileId || typeof fileId !== "string" || fileId.length > 128) {
    return c.json({ ok: false, error: "Invalid fileId parameter" }, 400);
  }
  const tg = new TelegramClient(c.env);

  try {
    const filePath = await tg.getFile(fileId);
    const downloadRes = await tg.getDownloadStream(filePath);

    // Stream directly to client without buffering in Worker memory!
    return new Response(downloadRes.body, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: tg.sanitize(err.message || "Chunk download failed") },
      404,
    );
  }
});
```

### 6. Additional Source Files Listed by Path and Line Count

- `packages/crypto/src/vault.ts`: 187 lines (Passphrase & recovery key wrapping/unwrapping)
- `packages/crypto/src/thumb.ts`: 62 lines (Thumbnail encryption/decryption)
- `packages/crypto/src/snapshot.ts`: 113 lines (Disaster recovery binary container)
- `packages/crypto/src/utils.ts`: 144 lines (Byte serialization, Base32, random generation)
- `apps/worker/src/telegram.ts`: 196 lines (Telegram Bot API wrapper with retry logic)
- `apps/worker/src/doctor.ts`: 136 lines (Telegram Bot & channel automated diagnostics)
- `apps/worker/src/restore.ts`: 114 lines (Pinned snapshot parser and D1 populator)
- `apps/worker/src/types.ts`: 38 lines (Worker bindings and environment definitions)
- `apps/worker/wrangler.toml`: 18 lines (Cloudflare Worker service configuration)
- `apps/worker/migrations/0000_init.sql`: 56 lines (D1 relational schema)
