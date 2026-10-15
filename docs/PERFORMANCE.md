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
