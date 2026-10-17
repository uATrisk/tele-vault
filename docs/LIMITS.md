# Platform Limits, Quotas & Bottlenecks

TeleVault is engineered to respect both Telegram Bot API and Cloudflare Workers constraints.

---

## 1. Official Cloudflare Platform Limits: Free vs Paid Tier

| Resource / Parameter         | Cloudflare Free Tier                                 | Cloudflare Workers Paid ($5/mo)                        | TeleVault Reality & Verification                                                                                                                                                                      |
| :--------------------------- | :--------------------------------------------------- | :----------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Worker CPU Time**          | **10 ms** per HTTP request / cron                    | **30,000 ms (30s)** default (up to 5 min)              | Earlier report claimed 50 ms on Free. That was **WRONG** (legacy Pages/bundled figure). Free is strictly 10 ms. Streaming chunk proxying uses < 2 ms CPU; verified 0 CF 1102 errors on 16 MiB chunks. |
| **Worker Requests**          | **100,000 requests / day** (resets 00:00 UTC)        | **10,000,000 / month** included (then $0.30/M)         | Small files consume ~4 requests (upload chunk + commit item + readback verify + manifest rev update).                                                                                                 |
| **Worker Subrequests**       | **50** per invocation                                | **10,000** per invocation                              | TeleVault uses 1-2 subrequests per request (Telegram forward + D1).                                                                                                                                   |
| **Request Body Size**        | **100 MB**                                           | **200 MB**                                             | TeleVault chunk size is 16 MiB (16,777,216 bytes ciphertext), well within both tiers.                                                                                                                 |
| **D1 Daily Writes**          | **100,000 writes / day** (hard stop until 00:00 UTC) | **50,000,000 / month** included (then $1.00/M overage) | Earlier claim of "unlimited paid D1 writes" was **WRONG**; paid D1 writes are metered. Free daily capacity binds at **~14,285 files/day**.                                                            |
| **D1 Daily Reads**           | **5,000,000 reads / day**                            | **25,000,000,000 / month** included ($0.001/M overage) | Lightweight item lookups.                                                                                                                                                                             |
| **D1 Time Travel Retention** | **7 days**                                           | **30 days**                                            | Earlier report claimed 30 days or unavailable on Free. Official Cloudflare docs confirm Free tier retention is strictly **7 days**, Paid is **30 days**.                                              |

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
| **16 MiB Chunks (c=2)**       | 64 MiB (4 chunks of 16 MiB)                       | 7.9s               | **8.14 MB/s uplink** (2.54x speedup) | 0          | 0                      | **100% PASS**; approaches physical Mac uplink (10.78 MB/s).                                   |
| **Browser Resume (Chromium)** | 150 MB upload interrupted at 50%, resumed         | Full cycle         | Chunks 0..4 retained, 5..9 sent      | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `6d0173...`.                 |
| **Browser Resume (WebKit)**   | 150 MB upload interrupted at 50%, resumed         | Full cycle         | Chunks 0..4 retained, 5..9 sent      | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `0c4c00...`.                 |
| **Disaster Recovery**         | `tools/recover` off-grid run against channel      | 102 items (319 MB) | 102/102 restored                     | 0          | 0                      | **100% PASS**; restored files byte-identical to source (Invariant I6).                        |
| **Strict Teardown Cleanup**   | 100% isolated staging resources                   | Instant            | Created == Deleted across all drills | 0          | 0                      | Staging Worker and D1 deleted; 0 stray Telegram messages; pinned message 255 intact.          |

---

## 4. Full Library Migration Ingestion Budget & ETA (10,000 Photos + 200 Videos)

Workload: **10,000 Photos (~30 GB)** + **200 Videos (~70 GB)** + **Previews (~6.9 GB)** = **~106.9 GB total uplink**:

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
- **D1 Writes:** 100,000 / day.
- **D1 Reads:** 5,000,000 / day.
- **D1 Storage:** 5 GB database index size.
- **Daily Capacity:**
  - Photos only: ~14,166 photos/day (at 85k write pause).
  - Videos only (avg 22 chunks): ~1,231 videos/day.
  - Full personal library fits in **1 day** if clean, but provides only ~10.2k write headroom against retries or bulk HEIC preview backfills.

### Cloudflare Workers Paid ($5/mo):

- **Worker Requests:** 10,000,000 / month included ($0.30/M thereafter). Safe daily pacing: 1,000,000 req/day.
- **D1 Writes:** 50,000,000 / month included ($1.00/M thereafter).
- **D1 Reads:** 25,000,000,000 / month included ($0.001/M thereafter).
- **D1 Storage:** 5 GB included ($0.75/GB/mo thereafter).
- **Daily Capacity:** >150,000 photos/day and >14,000 videos/day.
- **Recommendation:** Activating Workers Paid for the migration month ($5) completely eliminates the 100,000 daily write bottleneck and extends D1 Time Travel recovery from 7 days to 30 days.

---

## 6. Real-World ETA on Owner's 20 Mbps Uplink (Jio)

Earlier staging tests measured **8.14 MB/s** (~65 Mbps) with momentary bursts up to **86 Mbps** on a high-speed broadband connection in staging. Those figures were **upload-only** on high-speed Wi-Fi and do **not** represent performance on the owner's cellular/broadband connection.

### Owner Network Parameters:

- **Measured Uplink:** 20 Mbps on Jio with Fast.com ($\approx 2.5\text{ MB/s}$ raw theoretical line speed).
- **Effective Sustained Upload Speed:** $\approx 2.1 - 2.3\text{ MB/s}$ (~17–18.4 Mbps) after TCP/TLS, MTProto proxying, and cellular packet jitter.

### Total Data & Network Traffic:

- **Uplink Data:** 30 GB (photos) + 70 GB (videos) + ~6.9 GB (720p previews & downscaled JPEGs) = **106.9 GB**.
- **Downlink Read-Back Verification:** Every chunk and preview is downloaded back to verify SHA-256 (Invariant I1) = **106.9 GB**.
- **Total Network Traffic:** $\approx \mathbf{214 - 218\text{ GB}}$ combined transfer.

### Calculated Ingestion ETA:

1. **Theoretical Minimum (100% continuous uplink saturation at 2.5 MB/s, overlapping read-back on fast downlink):**
   $$\frac{106.9\text{ GB} \times 1024\text{ MB/GB}}{2.5\text{ MB/s}} = 43,786\text{ seconds} \approx \mathbf{12.2\text{ hours}}$$
2. **Realistic Range (cellular latency, AIMD rate pacing, chunk commit round-trips, preview transcode, and read-back verification):**
   $$\mathbf{16\text{ to }20\text{ hours}}$$
   - _Recommendation:_ Run migration via `tools/uploader` (`npm run upload`) in two overnight sessions or let it run continuously with its automated `caffeinate` power assertion.
