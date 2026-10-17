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

### Real Measured D1 Row Writes (Including Primary Key & Unique Index Writes)

Cloudflare D1 bills database writes in `rows_written`, which strictly includes updates to primary keys and unique indexes ([Cloudflare D1 Pricing Docs](https://developers.cloudflare.com/d1/platform/pricing/)). Earlier SQL-statement formulas underestimated actual writes by omitting index updates:

- `INSERT OR REPLACE INTO pending_chunks`: **2 writes** (1 row + 1 primary key index).
- `INSERT OR REPLACE INTO items`: **3 writes** (1 row + 1 PK `id` index + 1 UNIQUE `seq` index).
- `INSERT OR REPLACE INTO thumbs`: **2 writes** (1 row + 1 PK `item_id` index).
- `INSERT OR REPLACE INTO chunks`: **2 writes** per chunk (1 row + 1 PK `(item_id, idx)` index).
- `DELETE FROM pending_chunks WHERE upload_id = ?`: **$M$ writes** (1 write per pending chunk cleaned up).
- `UPDATE meta SET value = value + 1 WHERE key = 'seq_counter'`: **1 write**.

#### Proven Formula vs Old SQL Statement Formula:

For an item with $N$ original chunks and $P$ preview chunks ($M = N + P$ total chunks):
$$\text{Real D1 Rows Written} = 2M + [1 + 3 + (2\text{ if thumb}) + 2M + M] = \mathbf{5(N + P) + 4 + (2\text{ if thumbnail})}$$

#### Remote D1 Measurement Benchmark Results:

| Scenario                                 | Payload / Structure                 | Old SQL Formula | Real Measured `rows_written` | Breakdown & Invariants                                                       |
| :--------------------------------------- | :---------------------------------- | :-------------- | :--------------------------- | :--------------------------------------------------------------------------- |
| **(a) 1-chunk photo + thumb**            | 1 chunk ($N=1, P=0$), thumbnail     | 6 writes        | **11 writes**                | Upload: 2; Commit: 1 seq + 3 item + 2 thumb + 2 chunk + 1 pending del        |
| **(b) 1-chunk photo + thumb + preview**  | 2 chunks ($N=1, P=1$), thumbnail    | 11 writes       | **16 writes**                | Upload: 4; Commit: 1 seq + 3 item + 2 thumb + 4 chunks + 2 pending del       |
| **(c) 22-chunk video + thumb + preview** | 23 chunks ($N=22, P=1$), thumbnail  | 74 writes       | **121 writes**               | Upload: 46; Commit: 1 seq + 3 item + 2 thumb + 46 chunks + 23 pending del    |
| **(d) 120-chunk large file (2 GB)**      | 120 chunks ($N=120, P=0$), no thumb | 363 writes      | **604 writes**               | Upload: 240; Commit: 1 seq + 3 item + 0 thumb + 240 chunks + 120 pending del |
| **(e) Tombstone delete**                 | 1 item deleted from vault           | 5 writes        | **5 writes**                 | 1 seq + 1 tombstone insert + 1 chunks del + 1 thumbs del + 1 items del       |

---

### Workload Write & Request Totals for 10,000 Photos + 200 Videos:

#### Case 1: "All HEIC" (Standard iPhone Camera Roll — All 10k Photos Generate 1 JPEG Preview Chunk)

Most iPhone photos are taken in HEIC/DNG format. For full cross-browser compatibility (e.g. Chrome/Firefox on desktop), the uploader generates a 1-chunk JPEG preview. Each photo consists of 1 original chunk + 1 thumbnail + 1 preview chunk ($N=1, P=1$); videos average 22 chunks + 1 preview chunk ($N=22, P=1$).

- **Photos (10,000 files):**
  - D1 Writes: $10,000 \times 16 = \mathbf{160,000\text{ writes}}$
  - Worker Requests: $10,000 \times 5\text{ req} = \mathbf{50,000\text{ requests}}$ (2 chunk uploads + 1 commit + 2 read-back verifications)
- **Videos (200 files):**
  - D1 Writes: $200 \times 121 = \mathbf{24,200\text{ writes}}$
  - Worker Requests: $200 \times 47\text{ req} = \mathbf{9,400\text{ requests}}$ (23 chunk uploads + 1 commit + 23 read-back verifications)
- **Case 1 Total:** **184,200 D1 Writes** and **59,400 Worker Requests**.
  - **Free Tier Capacity:** Requires **3 days** at the 85,000 daily write pause threshold (Day 1: 85,000; Day 2: 85,000; Day 3: 14,200 writes) or **2 calendar days** against the 100,000 hard ceiling.
  - **Workers Paid Plan ($5/mo):** Completed comfortably on **Day 1** (184,200 writes is only 11% of the ~1,666,666 daily allowance).

#### Case 2: "No Previews" (All Photos Are JPEG/WebP, No Video Previews)

All photos are already standard formats natively renderable by browsers without secondary preview chunks ($N=1, P=0$); videos uploaded without preview transcodes ($N=22, P=0$).

- **Photos (10,000 files):**
  - D1 Writes: $10,000 \times 11 = \mathbf{110,000\text{ writes}}$
  - Worker Requests: $10,000 \times 3\text{ req} = \mathbf{30,000\text{ requests}}$ (1 chunk upload + 1 commit + 1 read-back verification)
- **Videos (200 files):**
  - D1 Writes: $200 \times 116 = \mathbf{23,200\text{ writes}}$ ($5 \times 22 + 6 = 116$ writes)
  - Worker Requests: $200 \times 45\text{ req} = \mathbf{9,000\text{ requests}}$ (22 chunk uploads + 1 commit + 22 read-back verifications)
- **Case 2 Total:** **133,200 D1 Writes** and **39,000 Worker Requests**.
  - **Free Tier Capacity:** Requires **2 days** at the 85,000 daily write pause threshold (Day 1: 85,000; Day 2: 48,200 writes).
  - **Workers Paid Plan ($5/mo):** Completed comfortably on **Day 1**.

---

## 5. Daily Capacity & Limit Handling: Free vs Paid Plan

### Cloudflare Free Tier ($0/mo):

- **Worker Requests:** 100,000 / day (85,000 auto-pause threshold).
- **D1 Writes:** 100,000 / day (85,000 auto-pause threshold; hard cap resets at 00:00 UTC / 05:30 IST).
- **D1 Reads:** 5,000,000 / day.
- **D1 Storage:** 500 MB max database size; 5 GB total account storage.
- **Daily Capacity (at 85k write pause):**
  - HEIC Photos with Preview (16 writes/item): **5,312 photos / day**.
  - Standard Photos without Preview (11 writes/item): **7,727 photos / day**.
  - Videos only (avg 22 chunks + preview = 121 writes): **702 videos / day**.
- **D1 "Daily Limit Exceeded" Behavior:**
  - If D1 returns a daily write limit error (`daily limit exceeded` or Cloudflare error code `10042`), TeleVault treats this strictly as a **temporary pause, NEVER as a failed file**.
  - The CLI and Web uploader automatically halt processing, enter a persistent wait state, display a countdown until 00:00 UTC (05:30 IST), and cleanly resume execution upon reset without losing in-flight state or corrupting pending chunks.

### Cloudflare Workers Paid ($5/mo):

- **Worker Requests:** 10,000,000 / month included ($0.30/M thereafter). Safe daily pacing: 1,000,000 req/day.
- **D1 Writes:** 50,000,000 / month included ($1.00/M thereafter). Safe daily pacing: ~1,666,666 writes/day.
- **D1 Reads:** 25,000,000,000 / month included ($0.001/M thereafter).
- **D1 Storage:** 10 GB max database size; 5 GB included ($0.75/GB/mo thereafter).
- **Daily Capacity:** >100,000 HEIC photos/day and >13,000 videos/day.
- **Recommendation:** Activating Workers Paid for the migration month ($5) completely eliminates the daily write bottleneck, allows the entire 10,200-item library to upload in a single session without multi-day pauses, and extends D1 Time Travel point-in-time recovery from 7 days to 30 days.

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

| Scenario                  | Connection & Measured Speeds                                           | Theoretical Min (Uplink Saturation)     | Realistic Range (Pipelined Overlap)                               | Realistic Range (Current Sequential Half-Duplex)        |
| :------------------------ | :--------------------------------------------------------------------- | :-------------------------------------- | :---------------------------------------------------------------- | :------------------------------------------------------ |
| **1. This Mac Right Now** | Bharti Airtel (Delhi): **29.23 Mbps Up / 22.11 Mbps Down** (57 ms RTT) | **8.3 hours** (at 3.65 MB/s line rate)  | **13 – 16 hours** (downlink slightly constrains full duplex)      | **22 – 26 hours** (sequential upload + readback)        |
| **2. College Wi-Fi**      | Jio Wi-Fi: **20 Mbps Up / 210 Mbps Down** (Fast.com)                   | **12.2 hours** (at 2.50 MB/s line rate) | **15 – 18 hours** (fast 210 Mbps down hides readback in parallel) | **18 – 22 hours** (sequential upload + fast readback)   |
| **3. Home Wi-Fi**         | Airtel Wi-Fi: **4 MB/s Up** (if upload speed, 32 Mbps)                 | **7.6 hours** (at 4.00 MB/s line rate)  | **10 – 13 hours** (assuming symmetric 4 MB/s down)                | **19 – 24 hours** (sequential upload + 4 MB/s readback) |

### Notes on Duplexing & Concurrency:

1. **Duplexing and Medium Sharing:** While wired Ethernet has dedicated transmit and receive pairs that support true simultaneous bidirectional transfer (full duplex), Wi-Fi (802.11) uses CSMA/CA and shares the RF channel airtime (half-duplex). Pipelining read-back downloads while uploading subsequent chunks on Wi-Fi alternates channel contention rather than transmitting and receiving concurrently on the physical medium. On broadband links with asymmetrical bandwidth (such as College Wi-Fi at 210 Mbps down / 20 Mbps up), downlink verification completes rapidly and interleaves efficiently with upload traffic.
2. **Current Half-Duplex CLI Loop:** The current `tools/uploader` implementation verifies each chunk before advancing to the next, taking $T_{upload} + T_{readback}$ sequentially.
3. **Recommendation:** Run the migration via `tools/uploader` (`npm run upload`) in two overnight sessions or let it run continuously under `caffeinate`.
