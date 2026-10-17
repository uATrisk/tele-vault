# Platform Limits, Quotas & Bottlenecks

TeleVault is engineered to respect both Telegram Bot API and Cloudflare Workers constraints.

---

## 1. Official Cloudflare Platform Limits: Free vs Paid Tier

| Resource / Parameter         | Cloudflare Free Tier                                 | Cloudflare Workers Paid ($5/mo)                                                 | TeleVault Reality & Verification                                                                                                                                                                |
| :--------------------------- | :--------------------------------------------------- | :------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker CPU Time**          | **10 ms** per HTTP request / cron                    | **30,000 ms (30s)** default (up to 5 min)                                       | Earlier report claimed 50 ms on Free. That was **WRONG** (legacy Bundled figure). Free is strictly 10 ms. Streaming chunk proxying uses < 2 ms CPU; verified 0 CF 1102 errors on 16 MiB chunks. |
| **Worker Requests**          | **100,000 requests / day** (resets 00:00 UTC)        | **10,000,000 / month** included (then $0.30/M)                                  | Small files consume ~4 requests (upload chunk + commit item + readback verify + manifest rev update).                                                                                           |
| **Worker Subrequests**       | **50** per invocation                                | **10,000** per invocation                                                       | TeleVault uses 1-2 subrequests per request (Telegram forward + D1).                                                                                                                             |
| **Request Body Size**        | **100 MB** (Zone Free/Pro plan)                      | **100 MB** (Zone Free/Pro plan; 200 MB on Business)                             | Governed by Cloudflare Zone plan, not Workers tier. TeleVault chunk size is 16 MiB (16,777,216 bytes ciphertext), well within all plans.                                                        |
| **D1 Daily Writes**          | **100,000 writes / day** (hard stop until 00:00 UTC) | **50,000,000 / month** included (then $1.00/M overage)                          | Earlier claim of "25 million writes" was **WRONG** (confused with 25B reads). Free daily capacity binds at **~14,285 files/day**.                                                               |
| **D1 Daily Reads**           | **5,000,000 reads / day**                            | **25,000,000,000 / month** included ($0.001/M overage)                          | Lightweight item lookups.                                                                                                                                                                       |
| **D1 Database Storage**      | **500 MB** per DB (5 GB total account storage)       | **10 GB** per DB (5 GB included in $5/mo, then $0.75/GB-mo; 1 TB account limit) | Free has a 500 MB single-database ceiling. Paid increases this to 10 GB per database.                                                                                                           |
| **D1 Time Travel Retention** | **7 days**                                           | **30 days**                                                                     | Point-in-time rollback retention. Free tier retention is strictly **7 days**, Paid is **30 days**.                                                                                              |

---

## 2. Telegram Bot API Limits & Channel Rate Limiting

| Resource                     | Official Telegram Limit        | TeleVault Adaptive Solution                                                                                                                                                                               | Measured Real Result (Oct 16 Staging)                                                                                                             |
| :--------------------------- | :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Max file size per upload** | 50 MB (standard Bot API)       | Chunks fixed at 16 MiB ciphertext (16.7 MB).                                                                                                                                                              | 100% verified on live channel across 19 chunks.                                                                                                   |
| **Channel send rate limit**  | ~1 msg / sec sustained to chat | Adaptive rate limiter starts at 1,000ms, decreases to 200ms while healthy, backs off on 429 honoring `retry_after`. AIMD concurrency engine adjusts file concurrency (1..3) and chunk concurrency (1..2). | Small files (c=3): **27.4 msgs/min** (paced by 4-step verify flow). 16 MiB chunks (c=2): **30.5 chunks/min (8.14 MB/s)**. **0 429s encountered**. |
| **Storage retention**        | Unlimited in private channels  | All encrypted binary chunks retained indefinitely without expiry.                                                                                                                                         | Zero expiry observed.                                                                                                                             |

---

## 3. Real-Telegram Staging Test Measurements (Section 11-E & Follow-up Certified)

Measured on October 16, 2026, using staging Worker `televault-staging` and isolated D1 `televault-staging-db` against the production Telegram channel:

| Step / Drill                  | Scope & Payload                                   | Measured Duration  | Measured Throughput / Rate           | 429 Errors | Cloudflare 1102 Errors | Result & Evidence                                                                             |
| :---------------------------- | :------------------------------------------------ | :----------------- | :----------------------------------- | :--------- | :--------------------- | :-------------------------------------------------------------------------------------------- |
| **100 Small Files (c=1)**     | 100 unique files (15 KB to ~95 KB, 5.06 MB total) | 323.2s (~5.4 min)  | 18.6 msgs/min (4.0 Worker req/file)  | 0          | 0                      | **100% PASS**; 100/100 read-back verified byte-for-byte (Invariant I1).                       |
| **Small Files Bench (c=3)**   | 25 unique small files                             | 54.7s              | **27.4 files/min** (+41% speedup)    | 0          | 0                      | **100% PASS**; optimal concurrency level before D1 lock contention at c=4.                    |
| **300 MB Sequential (c=1)**   | 19 chunks of 16 MiB (314.57 MB total)             | 164.4s (~2.7 min)  | 1.82 MB/s uplink (6.9 msgs/min)      | 0          | 0                      | **100% PASS**; 0 1102 errors proves 16 MiB chunks stream on Free tier without CPU exhaustion. |
| **16 MiB Chunks (c=2)**       | 64 MiB (4 chunks of 16 MiB)                       | 7.9s               | **8.14 MB/s uplink** (2.54x speedup) | 0          | 0                      | **100% PASS**; approaches physical staging Wi-Fi link speed (10.78 MB/s burst).               |
| **Browser Resume (Chromium)** | 150 MB upload interrupted at 50%, resumed         | Full cycle         | Chunks 0..4 retained, 5..9 sent      | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `6d0173...`.                 |
| **Browser Resume (WebKit)**   | 150 MB upload interrupted at 50%, resumed         | Full cycle         | Chunks 0..4 retained, 5..9 sent      | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `0c4c00...`.                 |
| **Disaster Recovery**         | `tools/recover` off-grid run against channel      | 102 items (319 MB) | 102/102 restored                     | 0          | 0                      | **100% PASS**; restored files byte-identical to source (Invariant I6).                        |
| **Strict Teardown Cleanup**   | 100% isolated staging resources                   | Instant            | Created == Deleted across all drills | 0          | 0                      | Staging Worker and D1 deleted; 0 stray Telegram messages; pinned message 255 intact.          |

---

## 4. Full Library Migration Ingestion Budget & ETA (10,000 Photos + 200 Videos)

Workload: **10,000 Photos (~30 GB)** + **200 Videos (~70 GB)** + **Previews (~6.8 GB)** = **~106.8 GB total uplink**:

### Database Writes Breakdown:

- **Per photo (1 chunk + thumb):** 6 D1 writes (`pending_chunks` insert + `seq_counter` update + `items` insert + `thumbs` insert + `chunks` insert + `pending_chunks` delete).
- **Per video of $N$ chunks:** $3N + 3$ D1 writes (e.g., avg 350 MB video = 22 chunks = 69 writes).
- **Per preview chunk attachment:** $3P + 2$ D1 writes (1 chunk preview = 5 writes).

### Workload Write Total:

- 10,000 photos $\times$ 6 writes = 60,000 writes.
- 200 videos $\times$ 69 writes = 13,800 writes.
- 200 video previews $\times$ 5 writes = 1,000 writes.
- **Total D1 Writes:** **~74,800 writes** (fits within Cloudflare Free 100,000 daily limit and 85,000 auto-pause threshold, assuming no heavy retries).

---

## 5. Daily Capacity: Free vs Paid Plan

### Cloudflare Free Tier ($0/mo):

- **Worker Requests:** 100,000 / day (85,000 auto-pause threshold).
- **D1 Writes:** 100,000 / day (resets 00:00 UTC / 05:30 IST).
- **D1 Reads:** 5,000,000 / day.
- **D1 Storage:** 500 MB max database size; 5 GB total account storage.
- **Daily Capacity:**
  - Photos only: ~14,166 photos/day (at 85k write pause).
  - Videos only (avg 22 chunks): ~1,231 videos/day.
  - Full personal library fits in **1 day** if clean, but provides only ~10.2k write headroom against retries or bulk HEIC preview backfills.

### Cloudflare Workers Paid ($5/mo):

- **Worker Requests:** 10,000,000 / month included ($0.30/M thereafter). Safe daily pacing: 1,000,000 req/day.
- **D1 Writes:** 50,000,000 / month included ($1.00/M thereafter).
- **D1 Reads:** 25,000,000,000 / month included ($0.001/M thereafter).
- **D1 Storage:** 10 GB max database size; 5 GB included ($0.75/GB/mo thereafter).
- **Daily Capacity:** >150,000 photos/day and >14,000 videos/day.
- **Recommendation:** Activating Workers Paid for the migration month ($5) completely eliminates the 100,000 daily write bottleneck and extends D1 Time Travel recovery from 7 days to 30 days.

---

## 6. Real-World Migration ETA Across 3 Network Scenarios

Workload: **10,000 photos (~30 GB) + 200 videos (~70 GB) + previews (~6.8 GB)**:

- **Total Uplink Volume:** **~106.8 GB** ($109,363\text{ MB}$).
- **Total Downlink Read-Back Verification Volume:** **~106.8 GB** ($109,363\text{ MB}$).
- **Total Network Traffic:** $\approx \mathbf{214 - 218\text{ GB}}$ combined transfer (including TCP/TLS & HTTP headers).

> [!WARNING]
> **Airtel Monthly Data Limit (FUP) Warning:**
> The owner's Airtel monthly data limit (FUP cap) is unknown and must be verified against this ~214–218 GB total traffic before launching the full run. If the plan has a strict monthly quota (e.g. 200 GB), the migration could exhaust it.

### Network Comparison & Ingestion Times

| Scenario                  | Connection & Measured Speeds                                           | Theoretical Min (Uplink Saturation)     | Realistic Range (Full Duplex / Pipelined)                         | Realistic Range (Current Sequential Half-Duplex)        |
| :------------------------ | :--------------------------------------------------------------------- | :-------------------------------------- | :---------------------------------------------------------------- | :------------------------------------------------------ |
| **1. This Mac Right Now** | Bharti Airtel (Delhi): **29.23 Mbps Up / 22.11 Mbps Down** (57 ms RTT) | **8.3 hours** (at 3.65 MB/s line rate)  | **13 – 16 hours** (downlink slightly constrains full duplex)      | **22 – 26 hours** (sequential upload + readback)        |
| **2. College Wi-Fi**      | Jio Wi-Fi: **20 Mbps Up / 210 Mbps Down** (Fast.com)                   | **12.2 hours** (at 2.50 MB/s line rate) | **15 – 18 hours** (fast 210 Mbps down hides readback in parallel) | **18 – 22 hours** (sequential upload + fast readback)   |
| **3. Home Wi-Fi**         | Airtel Wi-Fi: **4 MB/s Up** (if upload speed, 32 Mbps)                 | **7.6 hours** (at 4.00 MB/s line rate)  | **10 – 13 hours** (assuming symmetric 4 MB/s down)                | **19 – 24 hours** (sequential upload + 4 MB/s readback) |

### Notes on Duplexing & Concurrency:

1. **Full-Duplex (Parallel):** Because broadband connections have independent uplink and downlink channels, downloading read-back chunks while uploading subsequent chunks overlaps network transfers. On College Wi-Fi (210 Mbps down), read-back takes only ~1.4 hours total and is completely hidden behind the upload.
2. **Current Half-Duplex CLI Loop:** The current `tools/uploader` implementation verifies each chunk before advancing to the next, taking $T_{upload} + T_{readback}$ sequentially.
3. **Recommendation:** Run the migration via `tools/uploader` (`npm run upload`) in two overnight sessions or let it run continuously under `caffeinate`.
