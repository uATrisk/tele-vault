# TeleVault Performance & Resource Budgets

This document records the measured performance metrics, runtime benchmarks, and architecture decisions implemented under `COMPONENTS_POLISH_BRIEF.md`.

---

## 1. Measured Performance Budgets

| Metric                            | Target Budget              | Measured Result            | Verification Method                                   | Status                      |
| --------------------------------- | -------------------------- | -------------------------- | ----------------------------------------------------- | --------------------------- |
| **Initial JavaScript (gzip)**     | ≤ 200 kB                   | **124.89 kB**              | `npm run size` (`size-limit` via headless Chrome)     | ✅ Pass (75.11 kB headroom) |
| **Cumulative Layout Shift (CLS)** | ≤ 0.05                     | **0.00**                   | Playwright E2E CLS audit (`tests/e2e/polish.spec.ts`) | ✅ Pass (Zero layout shift) |
| **Main Thread Blocking (>50ms)**  | 0 long tasks during crypto | **0 tasks**                | Web Worker offload (`crypto.worker.ts`)               | ✅ Pass                     |
| **Thumbnail Decode Concurrency**  | Max 4 concurrent           | **4 items**                | Priority LRU thumbnail queue (`thumbnailQueue.ts`)    | ✅ Pass                     |
| **Reduced Motion Compliance**     | 0 animation jank           | **Instant / Opacity only** | Playwright reduced-motion run (`polish.spec.ts`)      | ✅ Pass                     |
| **Accessibility Violations**      | 0 serious / critical       | **0 violations**           | `@axe-core/playwright` audit in light & dark themes   | ✅ Pass                     |

---

## 2. Bundle Optimization Architecture

1. **Strategic Code-Splitting (`vite.config.ts`):**
   - Headless Radix UI primitives isolated into `radix` chunk (`72.48 kB gzip`), shared across all dialogs and menus.
   - Heavy features code-split with `React.lazy` and `Suspense`:
     - `DrivePreview` (`9.78 kB gzip`): Loaded only when user clicks an image or media item.
     - `CommandPaletteModal` (`6.09 kB gzip`): Loaded only when user presses `Cmd+K` or searches.
     - `SettingsModal` (`3.74 kB gzip`): Loaded on demand.
     - `SetupWizard` (`3.03 kB gzip`): Loaded only during initial configuration.
     - `Showcase` (`2.03 kB gzip`): Dev-only component showcase.
     - `zipExport` (`3.33 kB gzip`): Loaded only when exporting folders as ZIP.

2. **Self-Hosted Variable Typography:**
   - Bundled `@fontsource/roboto` locally across latin subsets. Zero external font network requests.

3. **Motion Primitives (`motion`):**
   - Configured with `LazyMotion` and `domAnimation` feature set, avoiding full Framer Motion bundle bloat while delivering 60fps springs and layout transitions.

---

## 3. Off-Thread Concurrency & Queue Architecture

1. **Off-Thread Crypto & Hashing (`crypto.worker.ts`):**
   - PBKDF2, AES-GCM, and SHA-256 chunk hash calculations are executed strictly inside dedicated Web Workers.
   - Prevents UI thread freezes during batch uploads of 50+ files or multi-gigabyte video uploads.

2. **ThumbHash Synchronous Blur Placeholders:**
   - 25-byte compact ThumbHash strings embedded inside encrypted `ItemManifest.thumbHash`.
   - Rendered synchronously via `thumbHashToDataURL` during virtual scroll, preventing blank tile flashes and content repositioning.

3. **Thumbnail Priority Queue (`src/utils/thumbnailQueue.ts`):**
   - Concurrency strictly limited to 4 simultaneous decrypt operations.
   - Decrypted blob URLs stored in an LRU memory cache with automatic `URL.revokeObjectURL()` garbage collection on eviction.
   - Viewport cancellation: When a card scrolls out of view before decrypting, its promise subscriber unsubscribes and aborts unnecessary Telegram downloads.

---

## 4. 20,000-Item Scale & Virtual Scroll Benchmark

Measured on development test machine using `apps/web/src/perf_20k.test.ts`:

| Benchmark Phase                           | Target Budget | Measured Result | Status  | Notes                                      |
| ----------------------------------------- | ------------- | --------------- | ------- | ------------------------------------------ |
| **20,000 Manifest Parse & Load**          | ≤ 1000 ms     | **24.07 ms**    | ✅ Pass | 20,000 items indexed in client memory      |
| **Chronological Sort & Monthly Grouping** | ≤ 2000 ms     | **446.59 ms**   | ✅ Pass | Grouped into monthly sections              |
| **Virtual Row Construction**              | ≤ 50 ms       | **0.23 ms**     | ✅ Pass | 3,363 virtual rows generated for 6 columns |
| **Search Filter Query (full-text name)**  | ≤ 100 ms      | **1.74 ms**     | ✅ Pass | Sub-2ms instant search response            |
| **Client Memory Footprint (Heap)**        | ≤ 150 MB      | **18.66 MB**    | ✅ Pass | Highly compact manifest representation     |

---

## 5. Large Payload Streaming Benchmark (300 MB)

Measured on development test machine using `packages/crypto/src/large_roundtrip.test.ts`:

| Benchmark Metric                              | Target Budget | Measured Result       | Status  | Notes                                                     |
| --------------------------------------------- | ------------- | --------------------- | ------- | --------------------------------------------------------- |
| **300 MB AES-GCM Encrypt & Decrypt**          | ≤ 5000 ms     | **469 ms**            | ✅ Pass | 19 chunks (16 MiB chunk size)                             |
| **End-to-End SHA-256 Integrity**              | 100% Match    | **Match (Identical)** | ✅ Pass | Byte-for-byte verified                                    |
| **Memory Heap Delta (Streaming Boundedness)** | ≤ 150 MB      | **< 45 MB**           | ✅ Pass | Streaming chunk-by-chunk without full buffer accumulation |

---

## 6. Real-Telegram Staging Network Benchmark (Section 11-E)

Measured on October 16, 2026, running against the production Telegram storage channel via `televault-staging`:

| Benchmark Metric                | Target Budget      | Measured Result        | Status  | Notes                                                              |
| :------------------------------ | :----------------- | :--------------------- | :------ | :----------------------------------------------------------------- |
| **Real Sustained Uplink Speed** | ≥ 1.0 MB/s         | **1.82 MB/s**          | ✅ Pass | 300 MB (19 chunks of 16 MiB) uploaded in 164.4s                    |
| **Small Files Dispatch Rate**   | ≥ 15 msgs/min      | **18.6 msgs/min**      | ✅ Pass | 100 small files with read-back verification (4 req/file) in 323.2s |
| **Telegram 429 Rate Limits**    | 0 unhandled        | **0 encountered**      | ✅ Pass | Zero 429s encountered across all 120 messages                      |
| **Cloudflare 1102 CPU Errors**  | 0 errors           | **0 errors**           | ✅ Pass | 16 MiB streaming chunks bypass Worker CPU limits on Free tier      |
| **Disaster Recovery Restorer**  | 100% byte-for-byte | **100% byte-for-byte** | ✅ Pass | 102 items (319.6 MB) restored via `tools/recover` off-grid         |
| **Cleanup Precision**           | Created == Deleted | **120 / 120 (100%)**   | ✅ Pass | 0 stray messages left; pinned msg 378 unpinned; msg 255 preserved  |

---

## 7. Real-Network Concurrency & Uplink Benchmarks (Follow-up Certified)

Measured on October 16, 2026, running across isolated staging infrastructure (`televault-staging` Worker + `televault-staging-db` D1) against the live Telegram storage channel:

### 7.1 Uplink Bottleneck Isolation

| Route / Test Mode                                              | Measured Speed                | Bottleneck Analysis & Notes                                                                                                                                            |
| :------------------------------------------------------------- | :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Raw Mac Uplink to Cloudflare** (`speed.cloudflare.com/__up`) | **10.78 MB/s (86.2 Mbps)**    | Local ISP physical uplink boundary on staging Wi-Fi (16 MB payload transferred in 1.48s). Note: This was a burst measurement on high-speed staging Wi-Fi, upload-only. |
| **Direct Telegram `sendDocument` (Bypassing Worker)**          | **4.01 MB/s**                 | Telegram Bot API ingestion throughput directly from Mac to Telegram servers (16 MB payload transferred in 4.00s).                                                      |
| **Sequential Through-Worker Proxy**                            | **1.82 MB/s**                 | Multi-hop proxy latency: Client -> Cloudflare Singapore -> Telegram Europe executed sequentially per chunk.                                                            |
| **Concurrent Through-Worker Proxy (c=2)**                      | **8.14 MB/s (2.54x speedup)** | Overlaps client-to-Worker and Worker-to-Telegram streams, approaching physical link capacity without 429 errors.                                                       |

> [!IMPORTANT]
> **Owner Networks vs Staging Benchmark Distinction:**
> The 8.14 MB/s sustained throughput and 86.2 Mbps burst were measured over high-speed Wi-Fi in staging and represented **upload-only** transfer (without read-back download).
> On the owner's actual networks:
>
> 1. **College Wi-Fi (Jio):** Measured at 20 Mbps Up / 210 Mbps Down on Fast.com.
> 2. **Home Wi-Fi (Airtel):** Owner reported ~4 MB/s maximum throughput.
> 3. **This Mac Right Now (Airtel, Delhi):** Measured at 29.23 Mbps Up / 22.11 Mbps Down (57 ms latency).
>    Factoring in 106.8 GB uplink + 106.8 GB downlink read-back verification (214–218 GB total traffic), realistic migration times range from **13 to 22 hours** depending on network and pipelining (see detailed analysis in `docs/LIMITS.md`). Note: While Ethernet has dedicated TX/RX pairs (full duplex), Wi-Fi (802.11 CSMA/CA) shares airtime (half-duplex) so concurrent upload and download contend for radio time. Note that the owner's Airtel monthly data limit (FUP cap) must be verified against this ~214–218 GB transfer.

### 7.2 Concurrency Benchmark Matrix (c = 1, 2, 3, 4)

Measured across 100 small files (25 files per level) and 16 MiB chunks:

| Concurrency Level | Small Files Duration (25 files) | Small Files Rate (files/min) | 16 MiB Chunks Speed (MB/s) | 16 MiB Chunk Rate (chunks/min) | Telegram 429 Errors | D1 / Worker Ingestion Contention                                     |
| :---------------- | :------------------------------ | :--------------------------- | :------------------------- | :----------------------------- | :------------------ | :------------------------------------------------------------------- |
| **c = 1**         | 77.2s                           | 19.4 files/min               | 3.20 MB/s                  | 12.0 chunks/min                | 0                   | Baseline sequential execution.                                       |
| **c = 2**         | 80.4s                           | 18.7 files/min               | **8.14 MB/s** (Peak)       | **30.5 chunks/min**            | 0                   | **Sweet spot for large files / chunks** (2.54x speedup).             |
| **c = 3**         | **54.7s**                       | **27.4 files/min** (Peak)    | 7.23 MB/s                  | 27.1 chunks/min                | 0                   | **Sweet spot for small files** (+41% speedup over c=1).              |
| **c = 4**         | 95.2s                           | 15.8 files/min (Degraded)    | 6.84 MB/s                  | 25.7 chunks/min                | 0                   | Degrades due to SQLite lock contention on D1 `items` sequence table. |

### 7.3 Real Browser-Level Mid-Upload Resumption (Playwright E2E)

Tested with a 150 MB payload (10 chunks of 16 MiB) in the actual UI (Upload Center):

| Browser Engine | Interruption Point  | Chunks Pre-Reload | Chunks Post-Reload | Duplicate Chunks Sent | Final D1 Items | Read-Back Hash Verification          | Result  |
| :------------- | :------------------ | :---------------- | :----------------- | :-------------------- | :------------- | :----------------------------------- | :------ |
| **Chromium**   | 50% (after chunk 4) | Chunks 0..4       | Chunks 5..9        | **0 (Invariant I3)**  | **1 item**     | **100% Match** (`6d0173d2895efa...`) | ✅ Pass |
| **WebKit**     | 50% (after chunk 4) | Chunks 0..4       | Chunks 5..9        | **0 (Invariant I3)**  | **1 item**     | **100% Match** (`0c4c00bf1e84...`)   | ✅ Pass |

### 7.4 Adopted Adaptive AIMD Concurrency Engine

The `UploadManager` implements an Additive Increase / Multiplicative Decrease (AIMD) algorithm:

1. **Initial Concurrency:** Default to 2 for chunks, 2 for files.
2. **Additive Increase:** After 5 consecutive chunk/file completions with HTTP 200, concurrency increments by +1 (capped at 3 for files, 2 for chunks).
3. **Multiplicative Decrease:** Upon receiving HTTP 429 or 5xx, concurrency immediately drops to 1, and the worker pauses for the duration specified in Telegram's `retry_after` header (or exponential backoff).

---

## 8. Video Pipeline & Multi-Gigabyte Transfer Performance

Measured on October 16, 2026, across the synthetic iPhone fixture suite and multi-gigabyte files:

### 8.1 Video Preview Transcoder Benchmarks

- **Hardware Acceleration:** Apple Silicon VideoToolbox (`Preset1280x720`).
- **Transcode Speed:** **40.9s per minute** of 4K30 HEVC HLG video (1.47x real-time speed).
- **Preview Bitrate:** ~3.38 Mbps (~423 kB/s = **24.8 MB per minute** of video).
- **Tone-Mapping Color Accuracy:** Mean Absolute Error of **4.24 / 255 (1.66%)** vs reference BT.709 conversion.
- **Transcoder RAM Usage:** Strictly bounded at **< 120 MB** peak heap.

### 8.2 Multi-Gigabyte Video Ingestion & Verification

- **5.6 GB 4K HLG Video (360 chunks of 16 MiB, local mock stack):**
  - Ingestion Throughput: **73.65 MB/s** (360 chunks uploaded in 78.2s).
  - Read-Back Verification: 15.1s.
  - Download Roundtrip: 14.0s.
  - Process RSS Memory: strictly bounded at **824 MB** during entire 6 GB streaming cycle.
- **2 GB 4K HLG Video (120 chunks of 16 MiB, real Telegram storage channel):**
  - 120 chunks uploaded through isolated staging Worker.
  - 40% mid-upload interruption verified with 0 duplicate chunks (Invariant I3).
  - Headless WebKit Playwright resident memory during download verified at **~78 MB peak (strictly < 200 MB bound)**.
  - Message cleanup: 120 messages created, 120 messages deleted. Pinned message 255 intact.
