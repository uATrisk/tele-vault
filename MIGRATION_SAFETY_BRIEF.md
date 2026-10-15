# MIGRATION SAFETY BRIEF: make TeleVault safe enough to move a whole phone into it

The owner is about to **reset their phone** and wants to upload all their photos, videos and files into TeleVault first. They will not be available while you work and will only test at the end. Your job: make the upload and storage path **provably reliable**, so that at the end the owner can **see proof** that every file is stored intact, and can recover it even if the website disappears.

All earlier briefs still apply (zero-knowledge crypto, S1 to S10 privacy rules, evidence over claims). Do not change the encryption design or weaken any security property.

---

## 0. For the human

1. Save this file in the project root as `MIGRATION_SAFETY_BRIEF.md`.
2. Send Antigravity:

   > Read `MIGRATION_SAFETY_BRIEF.md` completely, then execute it end to end and autonomously. Keep a log in `PROGRESS.md`. Never claim anything works unless you ran it and saw the result. Make no stop until the final report in section 13.

3. **Optional but safer (2 minutes):** create a second **private** Telegram channel, add your bot as admin (post, edit, delete), find its ID with `npm run find-channel-id`, and add `TEST_TELEGRAM_CHAT_ID=<id>` to `.dev.vars`. The agent will then run its real-Telegram tests there instead of in your real channel. If you skip this, the agent uses your real channel in a guarded mode (section 2).
4. Keep your phone data **untouched** until the app shows the "Ready to wipe" checks (section 6.3) **and** you have a second copy somewhere (laptop disk, external drive). Do a small pilot first (see `docs/MIGRATION_GUIDE.md`, written by the agent).

---

## 1. What "foolproof" means here (be honest, prove it)

No software can promise perfection. We therefore build **proofs and tripwires**, so that nothing can be silently lost or corrupted. These are the invariants. Each needs automated tests and evidence:

| #   | Invariant                                                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | A file is **never shown as stored** until all its chunks are uploaded, committed, **read back from Telegram, decrypted and hash-checked** against the hash of the bytes that were read from the source file.                                                                                                                             |
| I2  | Every source file the owner gives ends in exactly one **visible, reportable** final state: **Verified**, **Skipped (identical file already verified)**, **Failed (with reason)** or **Ignored (system junk, with list)**. **Nothing is ever dropped silently.**                                                                          |
| I3  | An interruption at **any** moment (refresh, closing the tab, crash, sleep, network loss, Worker error, Telegram error, quota limit) can never corrupt stored data, create a visible half-file, or lose a confirmed file. After an interruption, retrying **never re-uploads chunks already safely stored** and never creates duplicates. |
| I4  | Stored bytes are **identical** to the source bytes (no re-encoding, no metadata stripping, no renaming) and filenames, folder structure and modified dates are preserved.                                                                                                                                                                |
| I5  | The owner can **prove** completeness: pick the original folder again and get a report listing, per file, whether it is in the vault and verified.                                                                                                                                                                                        |
| I6  | If the website, Cloudflare and the database all vanish, the owner can still **get every file back** using only the Telegram channel (or an offline recovery file) plus the passphrase, with an open, documented tool.                                                                                                                    |

---

## 2. Authority and safety rules

You **may**, without asking: deploy to a **staging** Worker with its own D1; run real-Telegram tests as defined below; and, **only after every gate in section 11 passes**, deploy to production.

You **must**:

1. **Never** run `npm run purge`, never delete any message you did not create in this session, never edit or delete existing migrations, never write to the production D1 except through the normal `npm run deploy` (additive migrations).
2. **Real-Telegram test isolation.** If `TEST_TELEGRAM_CHAT_ID` is set, run all real tests in that channel. If not, use the production channel in **guarded mode**: staging Worker with its **own** D1 and its own test vault, **snapshots and pinning disabled** (so the real pinned snapshot can never be replaced or deleted), every message you create recorded by ID, and cleanup deletes **only** those IDs. State in the final report which mode was used.
3. Before touching production, record a **D1 Time Travel restore point** (verify the current wrangler command in the docs) and write the rollback steps into `docs/LIVE_TEST.md`.
4. Never print, log, commit or paste secrets (bot token, access token, session secret, passphrases, recovery keys). Do not attempt to unlock the owner's production vault (you do not know the passphrase and must not try). After deploying, only call `GET /api/health` and check headers on production.
5. Make every new D1 migration **additive** and safe on a database that already holds data.
6. Never delete, skip or weaken an existing test. Never lower a budget to make something pass.

---

## 3. Phase 0: find out what actually happens today (the owner asked)

Before changing anything, **test the current behaviour** in Chromium and WebKit with the mock stack and write the results (observed, not assumed) in `docs/WHAT_HAPPENS_IF.md`, as a table: scenario, what happens today, per browser. Scenarios:

refresh during a large upload; refresh during hashing; refresh between chunk upload and commit; close the tab and reopen later (same day, next day); browser crash/kill; laptop sleeps for 30 minutes; Wi-Fi off for 2 minutes; Wi-Fi switch; Worker returns 5xx; Worker returns Cloudflare quota/limit errors (HTML or non-JSON); Telegram 429 storm; server restarts; two tabs open; same file chosen twice; file modified or deleted while uploading; file unreadable (permissions); upload of 3,000 small files; upload of a 2 GB video; user hits Cancel; user locks the vault mid-upload; session cookie expires mid-upload; passphrase auto-lock fires mid-upload.

Also answer plainly, with evidence: **after a refresh, can the browser continue the upload by itself?** (Expected: no, browsers cannot reopen local files without the user choosing them again, except Chromium with stored file handles and one permission click.) Then implement section 4.

---

## 4. Required behaviour after interruptions

**Target experience:**

- Closing or refreshing never damages anything. On the next visit the app shows a banner: **"37 uploads were interrupted. Resume?"** with a list.
- **Chromium (Chrome, Edge, Brave):** store `FileSystemFileHandle`s (from `showOpenFilePicker` / `showDirectoryPicker`) in IndexedDB when files are chosen through those pickers, so Resume needs only one permission click and **no re-selecting**.
- **Safari and Firefox (and phones):** Resume asks the user to **choose the same folder or files again**. The app **matches them automatically** (name, size, last-modified, plus a fingerprint such as the hash of the first MiB) to the interrupted jobs, **continues from the last confirmed chunk**, and silently **skips files that are already verified**. If the user chooses a different file with the same name, it is detected and treated as a new file.
- While uploads are active: `beforeunload` warning; **Screen Wake Lock** requested (so laptops and phones do not sleep); `navigator.storage.persist()` requested; the tab title shows progress.
- **Offline or network drop:** pause automatically, show "Waiting for connection", resume on its own with backoff and jitter. No file is marked failed because of a temporary network error.
- **Worker/Cloudflare errors or quota responses (including non-JSON bodies):** classified as _temporary_, upload pauses with a clear message and retries (see 5.5). Only permanent errors (for example the file cannot be read) mark a file failed, with a reason and a Retry button.
- **Two tabs:** use the **Web Locks API** so only one tab runs uploads; the other shows "Uploads are running in another tab" and can take over when the first closes.
- **File changed during upload** (size or last-modified differs when checked at the end, or read errors): abort that file, mark **"Changed during upload"**, and offer to re-upload it. Never commit mixed content.
- **Cancel:** cleans up partial chunks (existing cancel endpoint) and leaves no visible item.
- **Auto-lock mid-upload:** keys must not be dropped while uploads are active. Warn before locking; either defer the lock until the queue is idle or let the user choose.
- **Session expiry mid-upload:** pause, ask the user to log in again, then continue without losing state.

---

## 5. Upload engine requirements

### 5.1 Per-file state machine (persisted)

`queued → hashing+encrypting+uploading (n/m chunks) → committing → verifying → verified` or `failed(reason)` or `skipped(duplicate)` or `ignored(reason)`.
Persist in IndexedDB **and** make the server the second source of truth: add `GET /api/uploads/:uploadId` returning confirmed chunk indices (from `pending_chunks`), so resume still works if IndexedDB is cleared. Reuse the same `fileId`, chunk count and chunk size on resume.

### 5.2 Idempotency and atomicity

- `POST /api/items` commit is idempotent by item ID (a repeat after a lost response returns success, no duplicate).
- If a chunk upload response is lost but Telegram stored it, the retry must not leave a stray message: when the server replaces a `pending_chunks` row it deletes the superseded Telegram message (best effort) and records it for the cron cleanup if deletion fails.
- Nothing is visible to the user until commit; nothing is marked verified until read-back succeeds.

### 5.3 Hashing without loading files into memory

`crypto.subtle.digest` is one-shot and would force whole-file buffering. Use a small, audited, MIT/Apache **incremental SHA-256** (for example `@noble/hashes`) inside the Web Worker, fed chunk by chunk during the **same single read pass** that encrypts the chunks (so the hash describes exactly the bytes that were encrypted). Test against Node `crypto` for random sizes and known vectors. Prove with a test that a **2 GB** file never allocates more than a bounded amount (record peak memory).

### 5.4 Throughput and rate limits

- Adaptive concurrency (start small, increase while healthy, back off on 429/5xx), honouring `retry_after`. Per-chat Telegram sending is limited (verify current numbers). Display **measured speed and a realistic ETA**.
- Throttle UI updates (about 10 per second) and thumbnail work so the page stays smooth during bulk uploads.
- **Do not implement file bundling** unless real measurements (section 11) show 10,000 small files would take more than roughly 8 hours; if so, write the proposal in `docs/DECISIONS.md` and stop short of building it.

### 5.5 Free-tier budget guard

Verify current Cloudflare free-tier limits (requests per day, D1 rows written per day, reset time) and compute **requests and D1 writes per file** for the real flow (upload, commit, read-back verify, thumbnails). Then:

- Show a **daily budget meter** in the Upload Center ("about 41,000 of 100,000 requests used today") based on counting the app's own calls.
- At about 90%, **pause automatically** with "Daily free limit nearly reached. Uploads resume automatically after the reset (time shown)", and keep state so nothing is lost.
- Treat Cloudflare limit responses (HTML pages, 1xxx errors, 429/503) as temporary and recoverable.
- Document in `docs/LIMITS.md` roughly how many files per day the free tier allows and when to consider Workers Paid.

### 5.6 Source file handling

- Re-check `size` and `lastModified` of the source when the last chunk is done; mismatch means "Changed during upload" (5.4 in section 4).
- Handle unreadable files, zero-byte files, files above 4 GB, thousands of files (do not hold all `File` objects' contents in memory; walk directories lazily).
- Directory uploads preserve structure. Empty folders cannot be captured by `webkitdirectory`; with `showDirectoryPicker` they can: preserve them when possible and say so in the guide.

---

## 6. Verification and proof

### 6.1 Read-back verification (invariant I1)

After commit, for each chunk: download through the Worker, decrypt (AES-GCM tag check), feed an incremental SHA-256, and compare to the source hash. Also confirm the manifest decrypts. On success, write `verifiedAt` and `verifyMethod: "readback"` into the encrypted manifest (field added, readers tolerate its absence, rev bump via the normal PUT with 409 handling). On mismatch: mark **Failed (verification)**, keep the item **invisible or flagged** (never "verified"), and offer an automatic re-upload. "Verify after upload" is **on by default** (a "Migration mode" setting can turn it off with a clear warning).

### 6.2 "Check my files" (invariant I5)

A screen where the owner picks a folder (or files) and gets, per file, by **full local hash** compared with the vault:

- ✅ In vault and verified
- ⚠️ In vault but not verified yet (button: verify now)
- 🗑️ Only in Trash (button: restore)
- ❌ Not in vault (button: upload now)
- ⛔ Unreadable, with reason

Streaming hashing off the main thread, throttled, resumable, cached by (name, size, lastModified) so re-checks are fast, progress and cancel. Summary counts at the top, filter by status, and **Export report (CSV)** saved locally (never sent to the server). Test with 5,000 files.

### 6.3 "Ready to wipe" panel

A checklist computed by the app, **green only when each check really passes**:

1. Latest "Check my files" run found **0 missing, 0 unreadable, 0 unverified** (show when it ran).
2. A **fresh snapshot** exists (created after the last upload) and its **restore rehearsal passed** (6.4).
3. A local **recovery file** was downloaded after the last upload (7.2).
4. Owner ticked: "I saved my recovery key" and "I have a second copy of my files elsewhere".
5. A sample **download test** was done: the app downloads 3 random items (including the largest) and compares their hashes with the vault.
   If any item is not green, show exactly what to do. **Never say "safe" in a way the checks do not prove.**

### 6.4 Snapshot rehearsal

After each large upload session (idle for a few minutes, debounced) automatically create a new snapshot, then **verify it**: read the pinned head and parts back from Telegram, decrypt the manifests with the unlocked key, and confirm item counts, sizes and chunk rows match the live index. Show the result in Settings and in the readiness panel.

---

## 7. Exit strategy (invariant I6)

### 7.1 Independent recovery tool

Create `tools/recover` (`npm run recover`), a standalone Node CLI that **does not use the website, Worker or D1**. Input: bot token, channel ID, passphrase (or recovery key), output folder. It reads the pinned snapshot from the channel, decrypts manifests, downloads chunks through the Bot API (respecting limits), decrypts, verifies every SHA-256, and writes files with **original names, folder structure and modified dates**; resumable; prints a summary and a list of any failures. Reuse `packages/crypto`, but also write a **second, tiny independent reference decryptor** (for example Python or plain Node, under 200 lines) from `docs/CRYPTO.md` only, and test that it decrypts a vault created by the app, so the format is provably documented and not tied to this codebase.

### 7.2 Local recovery file

Settings → **Download recovery file** (`.tvbackup`): the latest snapshot (encrypted manifests, chunk references, wrapped keys) as a local file. Remind the user after uploads ("Download a fresh recovery file"). The recovery tool accepts it as an alternative to reading the snapshot from Telegram.

### 7.3 Telegram export mode

Support recovery from a **Telegram Desktop "Export chat history"** folder of the channel, so the owner can rescue data with no API at all. Verify the real export format from Telegram's documentation (`result.json` and the files folder, mapping message IDs to files), implement it, and test with a synthetic export. Mark the real-export test **NOT TESTED** until the owner runs a small real export, and put those steps in the manual checklist.

### 7.4 Recovery drills (automated)

Wipe local D1 and run: (a) restore from the pinned snapshot in the channel (mock) then download and compare everything; (b) `npm run recover` from channel only; (c) `npm run recover` from a `.tvbackup`; (d) the reference decryptor; (e) the Telegram-export mode. All must reproduce **byte-identical** files for a library containing folders, many small files, and a multi-chunk video.

---

## 8. Fidelity and what must never change

- **Never transcode, resize, strip or rewrite** the original bytes. Test byte-equality round trips for JPEG, PNG, HEIC/HEIF, DNG/RAW, GIF, WebP, MP4/MOV, MKV, PDF, ZIP, zero-byte, files with very long and Unicode names.
- Preserve **original file name**, **folder path**, and **modified date** (store `modifiedAt` in the encrypted manifest and restore it on recovery downloads where the platform allows).
- macOS Unicode normalisation (NFD names): store the name exactly as given; compare names with normalisation when matching, never rename silently.
- Treat **sidecar files** (`.xmp`, `.json`, `.aae`, `.srt`, Live Photo `.mov` partners) as normal files.
- **Junk filter:** by default ignore only `.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*` (AppleDouble). Everything else, including `.nomedia` and dotfiles, is uploaded. Every ignored file appears in the report with the reason, and the user can turn the filter off.
- **Duplicates:** same-content files are stored once only if the existing copy is **verified**; the report shows "Skipped (identical to /path/in/vault)". A same-name file with different content is a new item. Duplicate names in one folder get a visible suffix, never overwrite.
- Videos and photos from phones can be large: no size cap in the app; verify behaviour at 2 GB and 4+ GB (see section 11).

---

## 9. Getting data out reliably (large files too)

- Single-file download and folder ZIP **stream to disk** where `showSaveFilePicker` exists (Chrome, Edge, Brave) with hash verification after.
- For Safari/Firefox (no streaming save), implement a safe fallback (for example a service-worker streaming download) **or** clearly document the limit and recommend a Chromium browser for large downloads; show a warning in the UI above a size threshold. Test the real behaviour and record it in `docs/LIMITS.md`.
- **Bulk "Download folder as ZIP"** must work for thousands of files without loading everything into memory.

---

## 10. Upload Center UI (for a non-technical owner)

A clear **Upload Center** (reachable from the upload tray and the sidebar):

- Big summary counters: **Verified · Uploading · Waiting · Failed · Skipped · Ignored**, total size, speed, ETA, daily budget meter.
- Buttons: **Pause all**, **Resume**, **Retry failed**, **Verify now**, **Export report**, **Check my files**, **Ready to wipe**.
- The interrupted-uploads banner (section 4) on every screen.
- A per-file list (virtualised for thousands) with status, size, chunk progress, reason and action for failures; filters by status.
- Plain language, no jargon, consistent with the existing design system and motion rules; respects reduced motion; accessible.
- Tab title and favicon reflect progress; completion notification (Notifications API, optional) when a large batch finishes.

---

## 11. Testing (required, with evidence)

Update and extend the existing suites; never remove tests.

**A. Unit and property tests**: incremental SHA-256 vs Node; chunk resume logic; state machine transitions; fingerprint matching (including same name/different content); idempotent commit; superseded chunk cleanup; budget counter; recovery tool and reference decryptor against app-made vaults; manifest field compatibility (old manifests without the new fields).

**B. Chaos tests (mock Telegram + local Worker)**: a **seeded fault-injection test** that uploads 300 files (mixed sizes, several multi-chunk) while randomly injecting: 429 with retry_after, 500s, dropped connections after Telegram stored the chunk but before the response, slow responses, Worker errors, Cloudflare-style HTML limit pages, session expiry, and random **page reloads/kills** (re-selecting files on resume). Run at least **20 seeds**. Invariants checked after each run: every source file is Verified/Skipped/Failed(reason)/Ignored; **zero** silently missing files; stored bytes hash-identical to sources; no visible partial items; no duplicate items for identical files; no orphan messages after cleanup; counts reconcile with the report. Print the seeds and results.

**C. Browser tests (Playwright, Chromium + WebKit + mobile presets)**: refresh and close-reopen during upload, then resume without re-uploading finished chunks (assert via server upload counters); offline/online toggling via CDP; two tabs (Web Locks); cancel; lock/session expiry mid-upload; wake lock and `beforeunload` registered; file-changed-during-upload; the Upload Center states; "Check my files" with 5,000 files; Ready-to-wipe panel turning green only when every check passes (and each failure turning it red). For Chromium file handles, test with OPFS-backed handles or a stubbed picker; mark anything that cannot be automated as **NOT TESTED** with the manual steps.

**D. Scale and soak**: 5,000 small files plus 10 large files (500 MB to 2 GB, generated on disk, not in memory) through the mock; kill and resume at random points **20 times**; record peak memory, total time, Worker requests and D1 writes per file, and the budget meter's accuracy. Also a 4 GB file if the machine allows (else say why not).

**E. Real Telegram on staging** (section 2 rules): deploy a **staging** Worker with its own D1 and test vault, then via Playwright against the staging URL: upload 100 small files, one ~300 MB file and, if bandwidth allows, one ~1 GB file; refresh mid-upload and resume; verify read-back; download and compare hashes; run Check my files; create and rehearse a snapshot (only if a separate test channel is used; otherwise snapshots stay disabled); run `npm run recover` and the Telegram-export steps that can be done without the owner. Measure **real sustained Telegram throughput**, any 429 behaviour, Cloudflare errors (including 1102), and the daily-limit behaviour; write results in `docs/LIVE_TEST.md`. Then **clean up only the messages you created** and confirm the count deleted equals the count created. If a 16 MiB chunk fails on the real free-tier Worker, apply the fallback (8 then 4 MiB chunk size stored per item), re-test, and record it.

**F. Regression**: all existing suites green on Chromium and WebKit; axe clean; same-origin and CSP tests pass; secret scan clean; bundle budget respected (lazy-load the Upload Center, hashing and recovery code where possible).

---

## 12. Deployment (only after A to F are green)

1. Record the D1 Time Travel restore point; save the bookmark in `docs/LIVE_TEST.md`.
2. `npm run deploy` (additive migrations, post-deploy header/CSP check that fails the deploy if missing).
3. Run the production-safe checks only: `GET /api/health`, header check, and confirm the deployed bundle matches the local build. **Do not unlock or modify the owner's vault.**
4. If anything fails, follow the rollback plan and report instead of continuing.

---

## 13. Documentation and final report

Write or update, accurate to what was built and tested:

- `docs/MIGRATION_GUIDE.md`: a plain-language guide for the owner: how to copy phone data to the Mac **without altering it** (Android: USB file transfer or `adb pull` of DCIM and other folders; iPhone: export **Unmodified Originals** or Image Capture; warn that browser file pickers on phones can convert photos, so upload from the Mac), count files before and after, run a **pilot** of about 50 photos plus 1 large video, download them back and compare, then the bulk upload, then **Check my files**, **Ready to wipe**, download the recovery file, keep a second copy, and what **not** to do (do not wipe the phone before all checks are green).
- `docs/WHAT_HAPPENS_IF.md` (Phase 0 plus final behaviour per browser), `docs/RECOVERY.md`, `docs/CRYPTO.md` (formats, enough to write a decryptor), `docs/LIMITS.md`, `docs/LIVE_TEST.md`, `docs/TESTING_REPORT.md`, `docs/MANUAL_TEST_CHECKLIST.md` (about 20 minutes: pilot upload, refresh test, offline test, Check my files, Ready to wipe, recovery file, optional real Telegram export test).

**Final report to the owner (plain language, honest):**

- A table of every invariant I1 to I6 with the evidence and test names.
- Exactly what happens on refresh, close, sleep, offline, per browser, in two sentences each.
- Measured real-world speed and a realistic estimate for the owner's upload ("10,000 photos plus 200 videos would take about ...") and the free-tier daily limit.
- What was **NOT TESTED** and why, and any known limits (browser, size, free tier).
- Test counts per suite and per browser, chaos seeds, soak results.
- A clear "Before you wipe your phone" list.
- Whether the deployment to production happened, with the rollback bookmark location.
