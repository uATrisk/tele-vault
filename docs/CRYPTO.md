# Cryptographic Specifications & Verification

TeleVault uses only standard WebCrypto APIs available natively in modern browsers (`crypto.subtle`), avoiding external untrusted third-party crypto libraries.

---

## 1. Key Derivation Hierarchy

```
Passphrase (User secret)
    │
    ▼ PBKDF2 (HMAC-SHA256, 600,000 iterations, 32-byte CSPRNG salt)
Master Key (256-bit AES-GCM key)
    │
    ├── HKDF-Expand (Info: "televault-chunk-v1") ───> Chunk Encryption Key (CEK)
    ├── HKDF-Expand (Info: "televault-manifest-v1") ─> Manifest Encryption Key (MEK)
    ├── HKDF-Expand (Info: "televault-thumb-v1") ────> Thumbnail Encryption Key (TEK)
    └── HKDF-Expand (Info: "televault-blind-index") ─> Blind Search Key (BSK)
```

---

## 2. Encryption Scheme

- **Algorithm:** AES-256-GCM (`AES-GCM` in WebCrypto)
- **Key Length:** 256 bits
- **IV / Nonce:** 96 bits (12 bytes) cryptographically random (`crypto.getRandomValues`). An IV is strictly used only once per key.
- **Authentication Tag:** 128 bits (16 bytes), appended directly to ciphertext.
- **Wire Format for Chunks & Manifests:**
  ```
  [ 12-byte IV ] || [ Ciphertext ] || [ 16-byte GCM Tag ]
  ```

---

## 3. Cryptographic Verification & Tests

The crypto engine in `packages/crypto` is validated against:

1. **NIST SP 800-38D Known-Answer Tests (KAT):** Validates AES-GCM against official test vectors.
2. **RFC 5869 Test Vectors:** Validates HKDF extraction and expansion.
3. **RFC 6070 Test Vectors:** Validates PBKDF2 HMAC-SHA256.
4. **Tamper Detection:** Changing any single byte in the ciphertext or tag fails decryption with `OperationError` (GCM authentication failure).

---

## 4. Manifest Schema (v1 to v2 Evolution)

TeleVault manifests are encrypted client-side using the Manifest Encryption Key (MEK) and bound to `itemId` and revision `rev` via Authenticated Additional Data (AAD).

### Manifest v2 Format:

```typescript
export type ItemKind = "file" | "folder";

export interface ItemManifest {
  v: 1 | 2;
  id: string; // 16-byte random hex string
  kind?: ItemKind; // 'file' (default) or 'folder'
  parentId?: string | null; // folder ID or null (root)
  name: string; // Plaintext name (encrypted within manifest)
  mime: string; // MIME type (e.g. 'image/jpeg' or 'application/x-directory')
  size: number; // Total plaintext bytes (0 for folders)
  sha256: string; // Plaintext SHA-256 hash (empty string for folders)
  chunkSize: number; // Typically 16 MiB (0 for folders)
  chunks: ChunkInfo[]; // Array of chunk descriptors (empty [] for folders)
  takenAt: string | null; // ISO 8601 creation/EXIF timestamp
  uploadedAt: string; // ISO 8601 upload timestamp
  width: number | null; // Image/video dimensions
  height: number | null;
  durationMs: number | null;
  favorite?: boolean; // Legacy v1 field
  starred?: boolean; // v2 field (aliased to favorite)
  trashed: boolean; // Soft-delete flag
  albumIds: string[];
  preview?: PreviewInfo | null; // Optional fast preview (720p SDR video or JPEG image)
}

export interface PreviewInfo {
  kind: "video" | "photo";
  mime: string;
  width: number;
  height: number;
  bitrate?: number;
  durationMs?: number;
  size: number;
  sha256: string;
  chunks: ChunkInfo[];
  generator: "avconvert" | "sips" | "ffmpeg";
  version: 1;
  generatedAt: string;
}
```

### Preview Cryptography & Key Derivation:

- **Distinct Subkey:** Preview chunks are encrypted with their own independent AES-256-GCM key derived via HKDF-Expand with info string:
  $$\text{Info} = \text{"file/"} \parallel \text{fileId} \parallel \text{"/preview"}$$
- **Independence & Isolation:**
  - Original file chunks and preview chunks use separate key streams.
  - Absence of a preview never impacts decryption or verification of the original file.
  - Readers gracefully fall back to original playback/display if `preview` is omitted.
  - Originals are strictly never transcoded, decoded, or altered during preview creation.

### Zero-Knowledge Guarantee:

- Folder hierarchies, item names, and relationships exist solely inside the encrypted manifest ciphertext.
- Cloudflare and Telegram only observe random hex IDs (`id: "16-byte-hex"`).
- Legacy v1 manifests without `kind` or `parentId` are transparently normalized to `kind: 'file'`, `parentId: null`, and `starred: false` on client-side decryption.

---

## 5. Passphrase Rewrapping (BUG-01)

When the user changes their passphrase in Settings:

1. **Current Passphrase Required:** The user must enter their current passphrase, new passphrase, and confirmation.
2. **Key Derivation & Unwrapping:**
   - KEK (`Key Encryption Key`) is derived from the _current_ passphrase using the existing vault salt (`PBKDF2`, 600,000 iterations).
   - The raw 256-bit Master Key is unwrapped from `passphrase_wrapper`.
3. **Fresh Salt & Rewrapping:**
   - A fresh 32-byte cryptographic salt is generated via `crypto.getRandomValues`.
   - A new KEK is derived from the _new_ passphrase.
   - The Master Key is rewrapped into a new `passphrase_wrapper` with a fresh 12-byte IV.
   - The `recovery_wrapper` remains completely untouched (recovery key continues to function).
4. **Optimistic Revision Check:**
   - The client calls `/api/vault/rewrap` with `expectedRev`. If revision has advanced (e.g., changed on another device), the server rejects with HTTP 409 Conflict.
5. **Memory Sanitization:**
   - All raw key buffers are immediately zeroed out upon rewrapping.

---

## 6. Snapshot Container v2 & Disaster Recovery (BUG-03)

Snapshots bundle the state of the encrypted vault for disaster recovery.

- **Snapshot v2 Payload:**
  Includes `vault` header, all encrypted `items` manifests, plus the complete `chunks` table records (`idx`, `messageId`, `fileId`, `size`) for every item.
- **Disaster Recovery Restore:**
  Allows restoring a completely wiped D1 database directly from Telegram pinned snapshot messages without requiring client-side decryption of individual manifests.
- **V1 Backward Compatibility & Repair:**
  Legacy v1 snapshots (which lacked chunk table rows) are automatically upgraded on the client: upon unlocking, the client inspects items without chunks in D1 and backfills them via `POST /api/repair/chunks`.

---

## 7. Bounded Memory Streaming & Large Payloads

- **Chunk Boundary:** Standard chunk size is `CHUNK_PLAIN = 16 * 1024 * 1024` (16 MiB). Chunks on wire are $16 \text{ MiB} + 28 \text{ bytes}$ (12 IV + 16 Tag).
- **Large File Bounded Streaming:** Files up to 300 MB (and larger) stream chunk-by-chunk. Memory footprint remains bounded to $< 45 \text{ MB}$ heap delta without holding the complete file in memory.
- **Streaming ZIP Download:** Bulk folder exports stream through `client-zip` using async iterables, piping decrypted chunks directly into browser download streams.

---

## 8. Cryptographic Library Integrity Verification

Settings features a built-in cryptographic integrity audit (`verifyCryptoIntegrity`) that executes on-demand:

1. Performs an in-memory AES-GCM round-trip against a NIST test vector.
2. Performs an HKDF-SHA256 test against an RFC 5869 vector.
3. Tests GCM authentication tag tampering detection.
4. Generates an instant pass/fail report in the user interface.

---

## 9. Migration Safety Cryptographic Invariants (I1 – I6)

In addition to base vault encryption, the migration safety architecture enforces six mathematical invariants:

### Invariant I1: Immediate Read-Back Proof Before Storing

- A file is **never** presented as stored until TeleVault has downloaded every encrypted chunk back from Telegram via the worker proxy, decrypted the chunks, and confirmed that the reconstructed SHA-256 matches the original plaintext hash.
- The manifest records `verifiedAt: ISO8601` and `verifyMethod: "readback"`. Revision is bumped from 1 to 2 upon verification.

### Invariant I2: Zero Silent Drops (Exhaustive Final States)

- Every input file reaches one of four explicit final states:
  - `verified`: Read-back verified, round-trip decryptable.
  - `skipped`: Duplicate file whose SHA-256 already exists in the library or queue.
  - `ignored`: Operating system junk file (e.g., `.DS_Store`, `Thumbs.db`).
  - `failed`: Explicit error status with an actionable retry button and human-readable cause.

### Invariant I3: Interruption Recovery with Nonce & AAD Binding

- Chunk encryption uses AAD bound to the item and chunk index:
  $$\text{AAD} = \text{"televault:chunk:v1"} \parallel \text{fileId} \parallel \text{chunkIndex}$$
- Swapping chunk order or replaying chunks from another file fails AES-GCM authentication tag verification.
- Interrupted multi-chunk uploads persist confirmed chunk mappings in IndexedDB and server `pending_chunks`. Resumed sessions re-use confirmed chunks without re-uploading or duplicating D1 rows.

### Invariant I4: Byte-Identical Preservation

- File storage preserves:
  - Exact file name (Unicode NFC/NFD normalized)
  - Relative folder hierarchy (`parentId` linking)
  - Original file size in bytes
  - Plaintext SHA-256 checksum
  - Source creation/modification timestamp (`modifiedAt`)

### Invariant I5: Mathematical Completeness Proof

- The "Check my files" tool traverses the local disk folder, computes streaming SHA-256 hashes locally in the browser, and compares against vault records.
- Generates an exportable CSV report certifying 100% matched files, 0 missing files, and 0 corrupted files.

### Invariant I6: Off-Grid Decryption & Standalone `.tvbackup`

- **`.tvbackup` Container Structure:**
  An AES-256-GCM encrypted JSON container containing:
  - `version: 1`
  - `exportedAt: ISO8601`
  - `vault`: Vault salt, wrappers, iteration count
  - `items`: All encrypted item manifests
  - `chunks`: Complete mapping of `itemId` -> `[ { idx, messageId, fileId, size } ]`
- Can be decrypted offline via `npm run recover -- --tvbackup` or the standalone <200 line `reference_decryptor.mjs` script with zero dependencies.
