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

## Step 2: The Pilot Verification

Before uploading your entire multi-gigabyte library, run a pilot batch to verify network and encryption end-to-end:

1. **Select 10–20 mixed sample files:**
   - 5 photos (`.jpg`, `.png`, `.heic`)
   - 3 videos (`.mp4`, `.mov`)
   - 2 documents (`.pdf`, `.docx`)
   - 1 large file (> 20 MB to verify multi-chunk splitting)
2. **Open TeleVault** in Chrome, Edge, or Safari. Unlock your vault with your master passphrase.
3. **Upload the pilot batch:**
   - Click **Create or upload > Upload files** (or drag the files into the window).
   - In the bottom-right Upload card, watch each item progress through `Hashing` -> `Encrypting` -> `Uploading chunks` -> `Verifying (I1)`.
4. **Inspect in Lightbox:**
   - Click a photo/video in the grid to open the lightbox.
   - Click the **Download** icon in the lightbox top bar.
   - Compare the downloaded file against your local original: verify byte-for-byte identity.
5. **Open "Check my files":**
   - Click your Avatar in the top header -> select **Check my files**.
   - Select the pilot folder on your computer.
   - Confirm that the status reports **All files accounted for (100%)**.
6. **(Optional) Certify iPhone 4K / HDR Video Files with CLI Proof Kit:**
   - For high-bitrate 4K, HLG, Dolby Vision, or multi-gigabyte iPhone video clips, you can obtain a cryptographic certificate before wiping your phone:
     ```bash
     npm run prove-video -- /path/to/my_video.mov
     ```
   - This verifies container parsing, 16 MiB chunking, hardware tone-mapping, faststart streaming, and byte-for-byte read-back roundtrip in a single automated command.

---

## Step 3: Full Library Ingestion

Once the pilot succeeds, initiate full library migration:

1. **Folder Upload:**
   - Click **Create or upload > Folder upload**.
   - Select your main exported folder (e.g., `Phone_Backup_2026`).
2. **Upload Center & Screen Wake Lock:**
   - TeleVault automatically requests a **Screen Wake Lock** (`navigator.wakeLock`) to prevent your computer from sleeping while uploads are active.
   - A `beforeunload` warning protects against accidental tab closing.
   - Open the **Upload Center** (via the icon on the floating progress card or the Account menu) to monitor:
     - Real-time throughput (MB/s) and estimated time remaining.
     - Individual file progress bars and chunk counts.
     - Filter tabs: **All**, **Active**, **Verified**, **Skipped (Duplicates)**, **Ignored (Junk)**, **Failed**.
3. **Handling Interruption:**
   - If your Wi-Fi disconnects or laptop sleeps, TeleVault safely pauses.
   - Upon reconnection, TeleVault resumes from IndexedDB state without duplicating chunks or items.
   - Multi-tab safety is governed by Web Locks (`navigator.locks`): opening a second tab will safely display passive monitoring without conflicting upload jobs.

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

## Step 5: "Ready to Wipe Phone?" Panel

Before you touch the "Erase All Content and Settings" button on your phone:

1. Click your Avatar in the top header -> select **Ready to wipe phone?**.
2. TeleVault executes an automated 5-point safety check:
   - [x] **0 Pending Uploads:** No items in progress, paused, or failed.
   - [x] **100% Read-back Verified:** Every file has a verified chunk receipt from Telegram.
   - [x] **Recent Encrypted Snapshot Pinned:** D1 snapshot committed and pinned to Telegram.
   - [x] **Snapshot Rehearsal Passed:** Test decrypts snapshot part into memory without touching D1.
   - [x] **Sample Download Test Passed:** Random sampling of encrypted files downloaded and verified against original hashes.
3. **Download `.tvbackup`:**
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
