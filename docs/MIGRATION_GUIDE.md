# Phone Data Migration Guide: Pre-Reset & Migration Safety

This guide provides step-by-step instructions for preserving and verifying your photos, videos, documents, and folders in TeleVault before wiping or factory resetting your phone.

---

## The 6 Core Safety Invariants

TeleVault migration adheres to six non-negotiable guarantees:

- **Invariant I1 (Read-Back Verification):** TeleVault never marks a file as stored until it has performed an immediate chunk-by-chunk download from Telegram, verified cryptographic checksums, and proven round-trip decryptability.
- **Invariant I2 (Zero Silent Drops):** Every single file selected reaches one of four visible states: **Verified**, **Skipped** (duplicate hash), **Ignored** (OS junk), or **Failed** (actionable retry).
- **Invariant I3 (Interruption Recovery):** If your upload is interrupted by battery drain, Wi-Fi disconnection, or browser closure, TeleVault resumes from IndexedDB checkpoints without re-uploading confirmed chunks or duplicating database entries.
- **Invariant I4 (Byte-Identical Storage):** Stored files preserve exact file names, folder hierarchies, byte sizes, SHA-256 hashes, and original modification timestamps (`modifiedAt`).
- **Invariant I5 (Completeness Proof):** The built-in "Check my files" tool compares your local source folder against vault records, displaying an exact match report.
- **Invariant I6 (Off-Grid Independent Recovery):** You can recover all files even if TeleVault, Cloudflare, or the web app ceases to exist, using the standalone offline CLI recovery tool, `.tvbackup` file, or standard Telegram Desktop chat export.

---

## Step 1: Pre-Migration Preparation (Exporting from Phone)

To prevent metadata degradation, image recompression, or timestamp stripping:

### Recommended: Direct USB / Cable Export

1. **Connect your phone to your computer via USB:**
   - **Android:** Select **File Transfer / MTP** on the phone. Use Android File Transfer, `adb pull`, or your computer's native file manager to copy your entire `DCIM`, `Pictures`, and `Documents` folders to an external drive or computer folder.
   - **iPhone:** Connect via Lightning/USB-C. Use the native Photos app, Image Capture (macOS), or File Explorer (Windows) to import "Original" unmodified media (ensure Settings > Photos > "Keep Originals" is active).
2. **Preserve Metadata:**
   - **DO NOT** send files via WhatsApp, Telegram chat, or messenger apps as ordinary photos/videos — messaging apps recompress media and strip EXIF dates.
   - Verify that your copied folder preserves folder hierarchy and original `modifiedAt` timestamps.

---

## Step 2: The Pilot Verification (Web or Mac CLI)

Before uploading your entire multi-gigabyte library, run a pilot batch (~50 photos and 1 large video) to verify network, chunking, and preview generation end-to-end.

### Option A: Using the Mac Bulk Uploader CLI (`tools/uploader`)

For large libraries (e.g. 10,000 photos and 200 videos), the native Mac CLI uploader is recommended:

1. **Prepare your pilot folder:**
   Create a folder with ~50 photos (`.jpg`, `.png`, `.heic`, `.dng`) and 1 large video (>100 MB `.mov` or `.mp4`).

   ```bash
   mkdir -p ~/Desktop/televault-pilot
   # copy 50 photos and 1 large video into ~/Desktop/televault-pilot
   ```

2. **Run the upload command:**

   ```bash
   npm run upload -- ~/Desktop/televault-pilot
   ```
   - Prompts securely (hidden input) for your Worker Access Token and Master Passphrase (never stored on disk or logged).
   - Automatically activates `caffeinate -i` to prevent system sleep.
   - Filters OS junk files (`.DS_Store`, `Thumbs.db`, `._*`).
   - Automatically generates fast 720p SDR video previews (`avconvert`) and JPEG previews for HEIC/DNG (`sips`).
   - Performs immediate read-back verification (Invariant I1).
   - State is preserved in `.televault-uploader-state.json` (chmod 600). If interrupted (`Ctrl+C` or `kill -9`), re-running resumes from the last server-confirmed chunk with 0 duplicates.

3. **Verify with the CLI Checker:**

   ```bash
   npm run check -- ~/Desktop/televault-pilot
   ```

   Computes local SHA-256 hashes and compares against the vault index. (Note: the web app's "Check my files" remains the final authority for Ready-to-wipe).

4. **Backfill or refresh previews anytime:**
   ```bash
   npm run previews -- --missing
   ```

---

## Step 3: Full Library Ingestion

Once the pilot succeeds, ingest your full library:

### Using the Mac Bulk Uploader CLI:

```bash
npm run upload -- /Volumes/ExternalDrive/Phone_Backup_2026
```

- Features adaptive AIMD concurrency (capped at 2 chunks, 3 files).
- Respects Cloudflare 429 `Retry-After` headers and daily budget meters (Free: 100k req / Paid: 1M daily pace).
- Generates a timestamped CSV report (`televault-upload-report-<timestamp>.csv`) and sends a native macOS notification upon completion.

### Or Using the Web App:

1. Click **Create or upload > Folder upload** and select your folder.
2. Monitor real-time status in the **Upload Center**, which displays preview generation status (`ready`, `missing`, `failed`) and retry buttons.

---

## Step 4: Verification Suite ("Check My Files")

After all files show as **Verified** in the Upload Center:

1. Click your Avatar in the top header -> select **Check my files**.
2. Select the local source folder from your computer.
3. TeleVault scans your directory locally in the browser and compares each file against the encrypted vault manifests:
   - **Status Breakdown:**
     - **Matched:** Exact SHA-256 match, verified read-back.
     - **Missing:** Files present locally that were not uploaded.
     - **Size/Hash Mismatch:** Corrupted or modified files.
     - **Ignored:** macOS `.DS_Store`, `Thumbs.db`, `.trashed` system junk.
4. Export the **Verification CSV Report** for your permanent records.

---

## Step 5: "Ready to Wipe Phone?" Panel & Mandatory Acknowledgements

Before you touch the "Erase All Content and Settings" button on your phone:

1. Click your Avatar in the top header -> select **Ready to wipe phone?**.
2. TeleVault executes an automated 5-point safety check:
   - [x] **0 Pending Uploads:** No items in progress, paused, or failed.
   - [x] **100% Read-back Verified:** Every file has a verified chunk receipt from Telegram.
   - [x] **Recent Encrypted Snapshot Pinned:** D1 snapshot committed and pinned to Telegram.
   - [x] **Snapshot Rehearsal Passed:** Test decrypts snapshot part into memory without touching D1.
   - [x] **Sample Download Test Passed:** Random sampling of encrypted files downloaded and verified against original hashes.
3. **Mandatory Risk Acknowledgements:**
   The "Confirm Ready to Wipe" button remains disabled until you explicitly check:
   - [x] **"My Telegram account auto-delete is set to 12 months or longer"** (Settings → Privacy & Security → If away for)
   - [x] **"My passphrase and recovery key are stored in two separate places"** (e.g., password manager + offline safe)
4. **Download `.tvbackup`:**
   - Click **Download .tvbackup**. This creates an encrypted, standalone local archive containing all chunk references, manifests, and vault header.
   - Save this `.tvbackup` file onto a USB thumb drive, external SSD, or computer backup folder.

---

## Step 6: Post-Reset Recovery Paths

After your phone is wiped, you have two independent ways to access or restore your files:

### Path A: Standard Web App Login

1. Open TeleVault on your new or reset phone/computer.
2. Enter your Access Password, then unlock with your **Master Passphrase** (or 52-character Recovery Key).
3. All files, folders, photos, and documents are instantly available and streamable.

### Path B: Off-Grid Standalone Recovery (No Server Needed)

If TeleVault servers are offline, Cloudflare is down, or you are completely off-grid:

1. Clone or download the TeleVault repository onto your computer.
2. Run the recovery CLI:
   ```bash
   npm run recover -- --tvbackup /path/to/my-vault.tvbackup
   ```
   Or recover directly from your Telegram channel:
   ```bash
   TELEGRAM_BOT_TOKEN="your_bot_token" TELEGRAM_CHAT_ID="your_channel_id" npm run recover
   ```
3. Enter your Master Passphrase or 52-character Recovery Key.
4. All photos, videos, and documents are downloaded from Telegram and decrypted directly onto your computer with original names and folder structures.
