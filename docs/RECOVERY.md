# Disaster Recovery & Off-Grid Restoration

Even in the catastrophic scenario where the Cloudflare D1 database is deleted or Cloudflare is completely inaccessible, your media is never lost.

---

## 1. Pinned Snapshot Architecture (v2 Container)

Every 24 hours via scheduled Cron (or on demand from Settings), TeleVault builds a comprehensive encrypted library snapshot:

1. **Container Structure (v2):** Contains the encrypted vault header, all encrypted `items` manifests, plus the complete `chunks` table records (`idx`, `messageId`, `fileId`, `size`) for every file.
2. **Encryption:** Encrypted using the Snapshot Subkey derived from the Master Key.
3. **Storage & Pinning:** Uploaded as an anonymous binary file to Telegram, and pinned to the channel head (`pinChatMessage`). Any older snapshot messages are automatically deleted to keep the channel uncluttered.
4. **Metadata Tracking:** The server records `last_snapshot_at` and `last_snapshot_seq` in D1 `meta` table (visible in Settings).

---

## 2. Recovery Procedures

### Option A: Complete Database Restore via CLI (`npm run restore`)

When D1 is wiped or you are spinning up a fresh instance:

1. Ensure your Worker is running and configured with your `ACCESS_TOKEN` and credentials.
2. Run the interactive restore script:
   ```bash
   npm run restore
   ```
3. The script:
   - Fetches the pinned snapshot from Telegram via the Worker API.
   - Parses the snapshot container, displaying item count and timestamp.
   - Prompts for confirmation.
   - Executes atomic restoration into D1 via `POST /api/restore`.
   - Restores items, chunks, and vault headers, advancing `seq_counter`.

### Option B: Backward Compatibility & Client-Side Repair (v1 Snapshots)

If restoring from an older v1 snapshot (which lacked chunk table rows):

1. The user logs in and unlocks with their passphrase or recovery key.
2. TeleVault automatically detects items without chunk entries in D1.
3. TeleVault decrypts the client manifest and dispatches chunk metadata (`messageId`, `fileId`, `size`) to `POST /api/repair/chunks`.
4. D1 chunk rows are immediately reconstructed, enabling instant downloads.

---

## 3. Session Revocation & Emergency Logout

TeleVault uses HMAC-SHA256 stateless session cookies signed with `SESSION_SECRET`.

If a device is lost, stolen, or compromised:

- **Rotating `SESSION_SECRET` immediately invalidates all active sessions across all devices.**
- Any subsequent request with an existing session cookie will fail signature verification, causing the server to reject the request with HTTP 401 and instruct the client to log out.
- To rotate `SESSION_SECRET` in Cloudflare Workers:
  ```bash
  npx wrangler secret put SESSION_SECRET
  ```
  Enter a newly generated random 64-character secret. All active sessions will be terminated instantly.
