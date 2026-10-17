# TeleVault Architecture & System Design

TeleVault is designed around a strict zero-knowledge model where the storage provider (Telegram) and the compute/database edge (Cloudflare) have no access to decrypted user media or metadata.

---

## 1. Monorepo Organization

```
tele-vault/
├── packages/
│   └── crypto/             # Pure WebCrypto encryption & key derivation engine
├── apps/
│   ├── web/                # React 18 + Vite + Tailwind CSS SPA
│   └── worker/             # Cloudflare Worker API + D1 SQLite migration engine
├── tools/
│   └── mock-telegram/      # In-memory mock Telegram Bot API server for CI/E2E
├── scripts/
│   ├── setup.ts            # CLI setup wizard & token generation
│   ├── doctor.ts           # Pre-flight Telegram diagnostic suite
│   ├── live-smoke.ts       # Roundtrip encrypt/upload/decrypt test against real Telegram
│   ├── restore.ts          # Off-grid disaster recovery tool
│   └── deploy.ts           # Cloudflare deployment CLI
└── tests/
    └── e2e/                # Playwright end-to-end browser test suite
```

---

## 2. Data Flow

### Upload Flow

1. **User Selection:** User drops a photo or video into the Web SPA.
2. **Client Thumbnail Generation:** Canvas draws a downsampled thumbnail (max 400px) and calculates ThumbHash.
3. **Client-Side Chunking & Resume State:** Files are sliced into deterministic 16 MiB chunks (`CHUNK_PLAIN = 16,777,216 bytes`). Initial upload state is recorded in IndexedDB preserving `jobRecord.fileIdHex` across browser reloads so resumption maintains key derivation continuity without re-uploading stored chunks.
4. **Encryption (AES-256-GCM):**
   - Each chunk is encrypted with a unique 12-byte random IV and AAD binding to `fileId` and chunk index.
   - The thumbnail is encrypted separately with the Thumbnail Subkey.
   - An encrypted manifest is generated containing file size, MIME type, hashes, and chunk metadata.
5. **Worker Proxying & AIMD Concurrency:** Upload queue applies Additive Increase / Multiplicative Decrease (AIMD) concurrency (1..3 for files, 1..2 for 16 MiB chunks), maximizing network pipe utilization (8.14 MB/s) while protecting against Telegram 429 limits. Worker validates `Content-Length` (< 17 MiB), `X-Upload-Id`, and `X-Chunk-Index` before receiving ciphertext.
6. **Telegram Dispatch:** Worker sends each chunk as a random `.bin` document (`<uuid>.bin`) to the private Telegram channel using `sendDocument` with zero caption.
7. **Pending Chunks & Atomic Commit:** D1 records pending chunks. When the client commits the file (`POST /api/items`), pending chunks are moved to the `chunks` table and `seq_counter` is atomically incremented with an automatic retry backoff loop to resolve concurrent sequence allocation.
8. **Read-Back Verification:** Client automatically downloads ciphertext, verifies HMAC/AES-GCM integrity, matches SHA-256 against source plaintext, and updates `verifiedAt` in the manifest.
9. **Cancellation:** If an upload is cancelled, `DELETE /api/uploads/:uploadId` purges the orphaned chunk messages from Telegram immediately.

### Playback & Lightbox Flow

1. **Timeline Grid:** Fetches encrypted thumbnails in batches from `/api/thumbs`. Decrypted in memory using thumbnail subkey, cached in IndexedDB with LRU eviction.
2. **Media Playback:** When clicked, the Web SPA downloads chunks via `/api/chunks/:fileId`. Worker confirms chunk existence in D1 before querying Telegram.
3. **Decryption & Streaming:** Browser decrypts chunks with WebCrypto AES-256-GCM. Single files write to disk chunk-by-chunk via `showSaveFilePicker`; large video previews show warnings to conserve memory on mobile.
4. **Secure Blob URLs:** Object URLs are created strictly with safe MIME types. Untrusted types (SVG, HTML, XML, JS) are never executed as documents.

---

## 3. Storage & Database Architecture

- **Local IndexedDB / Memory:** Master Key, active session token, salt, and ephemeral cached decrypts.
- **Cloudflare D1 (Additive Migrations):**
  - `0000_init.sql`: Core tables (`vault`, `items`, `chunks`, `pending_chunks`, `thumbs`, `tombstones`, `meta`).
  - `0001_snapshot_meta.sql`: Adds metadata columns for snapshot tracking.
  - `0002_rate_limits.sql`: D1-backed rate limiting counter table for login and API gating.
  - `0003_chunk_sizes.sql`: Schema tracking for exact chunk sizes.
- **Telegram Channel:** Unbounded blob storage. All messages are non-captioned binary files named `<uuid>.bin`.

---

## 4. Background Tasks & Automated Maintenance

- **Direct Scheduled Cron:** Cloudflare Cron Trigger triggers snapshot creation when `seq_counter` has advanced since the last backup. Older snapshot messages in Telegram are deleted, keeping the channel clean.
- **Pending Chunk Garbage Collection:** Background jobs clean up uncommitted chunks from aborted sessions after 24 hours.
- **Security Headers & PWA:** Full CSP and security headers served on static assets via `_headers` and API responses. Minimal PWA manifest enables standalone mobile installation.
