# TeleVault Threat Model & Risk Register

This document outlines critical operational, cryptographic, and provider risks associated with storing encrypted data in Telegram via TeleVault, along with required mitigations and acknowledgements.

---

## 1. Telegram Account Auto-Deletion (Account Self-Destruct)

### The Risk

Telegram enforces an automatic account self-destruction policy for inactive accounts. By default, Telegram accounts are permanently deleted if the user does not log in for **6 months**. If your account self-destructs:

- All private channels owned by the account are permanently wiped.
- All stored media files, documents, and chunk attachments are deleted by Telegram.
- All Telegram bots owned by the account cease functioning.
- **Your entire vault is irrevocably lost.**

### Required Mitigation

1. **Extend Inactivity Window**: In the Telegram client, navigate to **Settings → Privacy & Security → If away for / Delete my account if away for** and set it to **12 months** (or 24 months if Telegram Premium).
2. **Log In Regularly**: Open your Telegram app on mobile or desktop at least once every 1–2 months to ensure your account activity timestamp remains active.
3. **Mandatory Acknowledgment**: TeleVault enforces an explicit confirmation before enabling the "Ready to wipe" workflow on local devices.

---

## 2. Accidental Channel Deletion

### The Risk

TeleVault stores encrypted chunks in a dedicated private Telegram channel. If this channel is manually or accidentally deleted, Telegram immediately cascades and purges all messages and attached media documents. Telegram channel deletions cannot be undone by support.

### Required Mitigation

- Do not add administrative bots or third-party bots to your private storage channel.
- Restrict channel permissions: Only your TeleVault bot needs Administrator privileges (specifically `Post Messages`, `Edit Messages`, `Delete Messages`, and `Pin Messages`).
- Do not use the storage channel for casual chat or file forwarding.

---

## 3. Bot Token Revocation or Leakage

### The Risk

If your `TELEGRAM_BOT_TOKEN` is revoked (e.g., reset via `@BotFather`), the Cloudflare Worker cannot push or pull chunks. If the token is leaked publicly, an unauthorized party could delete messages in the storage channel (though they **cannot** decrypt any payload without your zero-knowledge master key).

### Required Mitigation

- If revoked, update the secret in Cloudflare Workers immediately using:
  ```bash
  npx wrangler secret put TELEGRAM_BOT_TOKEN
  ```
- TeleVault enforces strict log scrubbing: bot tokens, channel IDs, access tokens, and passphrases are never printed to terminal or saved in telemetry.

---

## 4. Forgotten Passphrase and Lost Recovery Key

### The Risk

TeleVault utilizes zero-knowledge end-to-end cryptography (Argon2id/PBKDF2 + HKDF + AES-GCM-256). The server (Cloudflare Worker) and the storage layer (Telegram) never see your passphrase or plaintext file keys.

- **If you lose your passphrase AND your 24-word/hex recovery key, your vault CANNOT be recovered.**
- There is no "Forgot Passphrase" reset email or back-door master key.

### Required Mitigation

- Store your passphrase in a password manager (e.g., 1Password, Bitwarden, KeePassXC).
- Store your offline Recovery Key in a **separate physical or digital location** (e.g., printed on paper in a fireproof safe, or stored on an encrypted USB drive).
- TeleVault enforces an explicit acknowledgement before allowing device wipe confirmation.

---

## 5. Cloudflare Account / D1 Database Loss

### The Risk

If your Cloudflare account is suspended, deleted, or your D1 database is corrupted, the database index mapping files to chunk message IDs is unavailable.

### Required Mitigation: Disaster Recovery Snapshots & `tools/recover`

TeleVault is architected so that **Cloudflare D1 is an acceleration index, not the single source of truth**:

1. **Pinned Snapshots**: Every snapshot creates an encrypted manifest pinned to the Telegram storage channel (Pinned Message #255 in staging/production).
2. **Autonomous Offline Recovery**: The `tools/recover` script can connect directly to Telegram via MTProto/Bot API, read the pinned snapshot or crawl chunk headers, and restore the entire vault to a local disk or new database without Cloudflare.

---

## 6. Previews Are Not Backups

### The Risk

TeleVault generates fast 720p SDR video previews (H.264/AAC, ~2 Mbps) and downscaled JPEG previews for quick browsing in browsers and lightboxes.

- Previews are lossy, compressed representations.
- Previews do **not** preserve HDR metadata, multi-channel audio tracks, raw sensor samples, or EXIF camera profiles.

### Required Mitigation

- Always rely on the **Original File** for permanent archival.
- TeleVault lightbox features a prominent **"Download original"** button that re-assembles the exact byte-for-byte original file and verifies its SHA-256 hash.
- The `tools/check` CLI tool verifies full SHA-256 hashes of original files against local disk sources.

---

## 7. The 3-2-1 Rule: Keep a Second Copy

### The Risk

No single cloud service—regardless of encryption or redundancy—should be the sole repository of irreplaceable memories. If Telegram changes its terms of service, blocks an IP range, or terminates service, access may be interrupted.

### Required Mitigation

- Adhere to the **3-2-1 backup strategy**:
  - **3** copies of your data (e.g., Local Mac drive + TeleVault Telegram cloud + External SSD / secondary backup).
  - **2** different storage media types.
  - **1** copy stored offsite (TeleVault on Telegram Cloud fulfills the offsite copy).
- Never execute a destructive local wipe without verifying your vault using the web app's "Check my files" integrity tool or `npm run check`.
