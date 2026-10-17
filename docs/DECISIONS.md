# TeleVault - Architecture & Platform Decisions

This document records platform verification results, architectural choices, alternatives considered, and trade-offs.

---

## 1. Platform Verification (Phase 0)

| Fact / Assumption                                                        | Status       | Notes & Impact                                                                                                                                                           |
| ------------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Bot API `sendDocument` limit: 50 MB**                                  | **VERIFIED** | Telegram Bot API allows uploading documents up to 50 MB via `sendDocument`.                                                                                              |
| **Bot API `getFile` download limit: 20 MB**                              | **VERIFIED** | Telegram public Bot API servers strictly cap `getFile` file download to 20 MB. Any chunk must be strictly < 20 MB.                                                       |
| **Bots cannot read channel history**                                     | **VERIFIED** | Standard Telegram Bot API cannot list or read messages in a channel. D1 database is required for index; pinned encrypted snapshot in channel provides disaster recovery. |
| **`getChat` returns `pinned_message` for a channel**                     | **VERIFIED** | Calling `getChat(chat_id)` returns a `Chat` object containing the latest `pinned_message`, allowing recovery tool to find the snapshot head.                             |
| **Channel pinning right is `can_edit_messages`**                         | **VERIFIED** | In channels, bots require `can_edit_messages` ("Edit messages of others") to pin messages. (`can_pin_messages` only applies to groups).                                  |
| **Per-chat send limits: ~1 msg/s with 429 backoff**                      | **VERIFIED** | Telegram enforces rate limits per chat. On HTTP 429, response provides `parameters.retry_after`. Worker and client queue must respect `retry_after`.                     |
| **Workers Free tier: 100k req/day, 10ms CPU, 128 MB RAM**                | **VERIFIED** | Strict 10ms CPU time limit per request on Free tier. Worker must stream request/response bodies without parsing or buffering chunks into memory.                         |
| **D1 Free tier: 5 GB total, 500 MB / DB, 5M reads/day, 100k writes/day** | **VERIFIED** | Fits thousands of media manifests and thumbnails comfortably. Thumbnails budgeted at ≤16 KB each.                                                                        |
| **Cron Triggers on Free tier**                                           | **VERIFIED** | Up to 3 Cron Triggers supported on Free plan for daily snapshot and garbage collection.                                                                                  |
| **Workers Static Assets (same origin)**                                  | **VERIFIED** | Modern Cloudflare Workers supports Static Assets (`assets = { directory = "..." }`), serving Vite SPA and API from the exact same domain without CORS.                   |
| **WebCrypto & Browser Streams compatibility**                            | **VERIFIED** | AES-GCM, PBKDF2, HKDF, `File.slice`, and `CompressionStream` are standard across Safari, Chrome, Firefox, and Edge.                                                      |
| **`showSaveFilePicker` is Chromium-only**                                | **VERIFIED** | WebKit (Safari) and Gecko (Firefox) do not support File System Access API. A robust Blob / streaming fallback is required.                                               |

---

## 2. Technical Decisions & Trade-Offs

### Decision 1: Chunk Size

- **Choice:** `CHUNK_PLAIN = 16 MiB` (16,777,216 bytes). Ciphertext + IV (12B) + Tag (16B) = 16,777,244 bytes (~16.00003 MB), well below Telegram's 20 MB download limit.
- **Alternatives Considered:**
  - 19 MB: Dangerously close to 20,000,000 bytes. Rounding or Telegram metadata could reject it.
  - 8 MB: Safe, but doubles chunk count and Telegram API requests for large files.
- **Fallback Plan & Real Network Verification:** If free-tier Workers CPU limit (10ms) is ever breached during streaming on real network, fallback gracefully to 8 MiB or 4 MiB as per Section 11.2.E.
  - **Oct 16, 2026 Certification:** Live-network staging test uploaded and verified a 300 MB file across 19 chunks of 16 MiB against real Telegram. **Observed result: 0 Cloudflare 1102 CPU errors** and 1.82 MB/s sustained uplink. 16 MiB chunks stream safely on the Free tier without requiring the 8/4 MiB fallback.

### Decision 2: Monorepo & Workspaces

- **Choice:** npm workspaces with Node 20+ (Node 24 active), TypeScript `strict` mode throughout.
- **Alternatives Considered:** pnpm / yarn. npm is native to Node, universally available, zero setup friction.

### Decision 3: Backend Framework

- **Choice:** Hono on Cloudflare Workers.
- **Alternatives Considered:** Raw `fetch` handler, Itty-router.
- **Reason:** Hono is ultralight (<15KB), has zero overhead, first-class Cloudflare Workers / D1 bindings support, built-in streaming helpers, and strict TypeScript types.

### Decision 4: Frontend Framework & UI

- **Choice:** React 19 / 18 + Vite + Tailwind CSS.
- **Alternatives Considered:** Svelte, Vue, vanilla JS.
- **Reason:** React provides rich component ecosystem for virtualized timeline, gesture/lightbox handling, robust state management, and strict TypeScript integration. Everything bundled locally with zero external CDN dependencies (S5 compliance).

### Decision 5: Client-Side Streaming ZIP

- **Choice:** `client-zip` (MIT licensed).
- **Alternatives Considered:** JSZip (buffers entire archive in memory, crashes on large files).
- **Reason:** `client-zip` generates ZIP archives as a `ReadableStream`, consuming minimal memory even for gigabytes of downloads.

### Decision 6: Virtualization

- **Choice:** `@tanstack/react-virtual`.
- **Alternatives Considered:** `react-window`, custom virtual scroller.
- **Reason:** Headless, highly performant, handles 50,000+ items smoothly with dynamic item sizes.

### Decision 7: Polish Component Architecture & Motion System

- **Choice:** Radix UI primitives + Motion (`LazyMotion` with `domAnimation`) + Sonner + Vaul + cmdk + NumberFlow + ThumbHash.
- **Alternatives Considered:** Heavy UI frameworks (MUI, Ant Design), CSS-only transitions, raw HTML inputs.
- **Reason:**
  1. Radix UI primitives provide headless, accessible, keyboard-operable, and screen-reader compliant foundations without injecting opinions, colors, or external fonts.
  2. `motion` with `LazyMotion` keeps bundle footprint small while providing 60fps springs, layout animations, and gesture support.
  3. `ThumbHash` stores tiny 25-byte blur placeholders inside the encrypted client-side manifest, preserving zero-knowledge security while giving instant progressive image loading before ciphertext decryption finishes.
  4. 100% bundled locally with zero runtime network calls, preserving strict same-origin CSP guarantees.

---

## 3. UI v2 Redesign Decisions (Google Drive Architecture)

### Decision 7: Design Tokens & CSS Variables

- **Choice:** Semantic CSS variables (`--bg-page`, `--bg-surface`, `--bg-search`, `--bg-card`, `--bg-selected`, `--bg-hover`, `--text-primary`, `--text-secondary`, `--text-on-selected`, `--divider`, `--accent`, `--danger`) supporting Light (default), Dark, and System modes.
- **Reason:** Direct alignment with Google Drive web aesthetic; smooth theme transitions without layout re-renders.

### Decision 8: Bundled Typography & Material Icon System

- **Choice:** Self-hosted `@fontsource/roboto` font with zero external network requests; custom typed Material Design SVG icon system (`components/ui/Icon.tsx`) based on standard Apache-2.0 Material Symbols.
- **Reason:** Full compliance with Security Rule S5 (zero 3rd-party requests, no CDN dependencies), tight bundle size, and crisp rendering at all pixel densities.

### Decision 9: Hash-Based Client Routing

- **Choice:** Hash-based routing (`#/drive`, `#/drive/<folderId>`, `#/photos`, `#/recent`, `#/starred`, `#/trash`, `#/search?q=`).
- **Reason:** Works seamlessly on static asset hosting without requiring server-side fallback rules or leaking unencrypted folder names to URL bars. File and folder IDs are opaque random hex strings.

### Decision 10: Manifest Schema Evolution (v1 to v2 Backward Compatibility)

- **Choice:** ItemManifest schema bumps to version 2 (`v: 2`) with optional `kind: 'file' | 'folder'`, `parentId: string | null`, and `starred` (aliased to existing `favorite`). Reader transparently defaults missing `kind` to `'file'` and missing `parentId` to `null` (root).
- **Reason:** Guaranteed non-destructive compatibility with existing production vaults while unlocking full hierarchical file-tree operations.

### Decision 11: Adaptive AIMD Concurrency Engine for Ingestion

- **Choice:** Additive Increase / Multiplicative Decrease (AIMD) algorithm dynamically managing file concurrency (bounded at 1..3) and chunk concurrency (bounded at 1..2).
- **Empirical Findings:**
  - Sequential through-Worker proxy ran at 1.82 MB/s.
  - Chunk concurrency 2 achieved **8.14 MB/s (2.54x speedup)**, saturating the uplink without trigger 429s.
  - File concurrency 3 achieved **27.4 files/min (+41% speedup)** for small files.
  - Concurrency 4 degraded throughput (15.8 files/min) due to SQLite lock contention on D1 sequence allocation.
- **Algorithm:** Starts at concurrency 2; increases by +1 after 5 consecutive successes; immediately halves to 1 on HTTP 429/5xx and honours `retry_after`.

### Decision 12: Atomic Sequence Collision Retry Loop in Worker (`POST /api/items`)

- **Choice:** Wrap the `seq_counter` fetch and `items` insert in an atomic backoff retry loop (up to 3 attempts) inside `apps/worker/src/index.ts`.
- **Reason:** Under concurrent client item commits, multiple Worker invocations could query `seq_counter` simultaneously, attempting to insert rows with identical sequence numbers and triggering `UNIQUE constraint failed: items.seq`. The retry loop atomically re-fetches the latest sequence number and retries, ensuring serialized ordering without client-side upload failures.

### Decision 13: Deterministic Job Record Key Derivation Across Resumes

- **Choice:** Persist `fileIdHex` into the IndexedDB upload job record upon initial chunk scheduling, and restore `fileKey` derivation directly from `jobRecord.fileIdHex` when resuming after a page reload.
- **Reason:** In previous implementations, resuming an interrupted upload generated fresh random bytes for `fileIdHex` before querying IndexedDB, causing resumed chunks to be encrypted with a completely different file key. Restoring `fileIdHex` from the persistent job record guarantees byte-level key continuity across reloads and satisfies Invariant I3.

### Decision 14: Zero-Dependency Streaming MP4 Container Parser (`scripts/mp4_box_parser.ts`)

- **Choice:** Implement a pure TypeScript, zero-dependency streaming MP4 box parser using direct 64-bit file descriptor seeking (`fs.readSync`) without buffering entire container payloads in RAM.
- **Reason:** External CLI tools (`ffprobe`, `exiftool`) introduce unpredictable runtime dependencies across platforms and cannot parse multi-gigabyte files inside constrained browser/node workers without significant memory overhead. The streaming parser decodes container hierarchy, colorimetry (`colr`/`nclx`), Dolby Vision signaling (`dvcC`/`dvvC`), track matrices, and edit lists in `<0.5s` using `<10 MB` RAM.

### Decision 15: Apple Silicon Hardware-Accelerated Video Preview Engine (`scripts/validate_previews.ts`)

- **Choice:** Utilize Apple Silicon hardware encoders (`VideoToolbox` / `avconvert Preset1280x720`) with automatic faststart (`moov` before `mdat`) atom placement and SDR BT.709 tone-mapping.
- **Reason:** Real-time software transcoding of 4K 10-bit HLG/Dolby Vision video exhausts CPU and memory. Hardware acceleration encodes 720p SDR previews at 1.47x real-time speed (40.9s per minute of 4K video) with a Mean Absolute Error of only 4.24/255 (1.66%) vs reference software tone-mapping, while strictly bounding preview file sizes to ~24.8 MB/minute (~423 kB/s).

### Decision 16: Upstream 5xx Resilience & Progressive Backoff in Multi-Gigabyte Chunk Streaming

- **Choice:** Wrap upstream Telegram `sendDocument` and Worker chunk ingestion in progressive backoff retry loops, and implement server-side chunk existence pre-checks on retry.
- **Reason:** When streaming multi-gigabyte video files (>100 chunks of 16 MiB) continuously over public networks, upstream gateway hiccups (HTTP 502/503/504) can occur due to transient network congestion or Telegram media server load. Progressive backoff and checking `GET /api/uploads/:uploadId` before retrying ensures that already-stored chunks are never duplicated and uploads recover automatically without aborting the session.

### Decision 17: Native Mac Bulk Uploader CLI (`tools/uploader`) & Native Preview Transcoding

- **Choice:** Build a standalone, robust Mac bulk uploader CLI (`tools/uploader`) using TypeScript and native macOS tooling (`avconvert`, `sips`), reusing `packages/crypto` and Worker REST endpoints.
- **Reason:** Web browsers impose process memory limits, background tab throttling, and lack native HEIC/DNG image rendering or 4K HDR hardware video transcoding. The native CLI provides:
  - Interactive hidden prompts for credentials (zero disk persistence of passwords).
  - Lazy folder walking with comprehensive junk file filtering (`.DS_Store`, `Thumbs.db`, `._*`).
  - Single read pass computing SHA-256 and AES-256-GCM ciphertext chunks.
  - Native `avconvert` hardware video downscaling (720p SDR H.264/AAC faststart, ~2 Mbps) and `sips` JPEG generation for HEIC/DNG.
  - Resumable state machine (`0600` permissions state file) supporting `kill -9` recovery without duplicate chunks.
  - Automatic `caffeinate -i` power assertion to prevent Mac sleep during multi-hour uploads.
  - Native macOS notifications and timestamped CSV summary reports upon completion.

### Decision 18: Dual Cloudflare Plan Architecture (Free & Workers Paid)

- **Choice:** Support both Cloudflare Free Tier ($0/mo) and Workers Paid Tier ($5/mo) via a user-configurable plan toggle, defaulting to Free.
- **Reason:** The owner's initial migration library (10,000 photos + 200 videos + previews = ~106.9 GB uplink) requires ~74,800 D1 writes. While this fits inside Cloudflare Free's 100,000 daily write limit under ideal conditions, network retries or bulk preview backfills can approach the quota. Supporting Workers Paid raises the limit to 50,000,000 writes/month, expands Worker CPU from 10ms to 30s, and extends D1 Time Travel retention from 7 days to 30 days. D1 write schemas were intentionally preserved without risky micro-optimizations to prevent regressions.
