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

| Resource                     | Official Telegram Limit        | TeleVault Adaptive Solution                                                                                                                                                                                  | Measured Real Result (Oct 16 Staging)                                                                                              |
| :--------------------------- | :----------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **Max file size per upload** | 50 MB (standard Bot API)       | Chunks fixed at 16 MiB ciphertext (16.7 MB).                                                                                                                                                                 | 100% verified on live channel across 19 chunks.                                                                                    |
| **Channel send rate limit**  | ~1 msg / sec sustained to chat | Adaptive rate limiter starts at 1,000ms, decreases to 200ms while healthy, backs off on 429 honoring `retry_after`. (Note: the 20 msgs/min limit applies specifically to Telegram **groups**, not channels). | Small files: **18.6 msgs/min** (paced by 4-step verify flow). Chunks: **6.9 msgs/min** (1.82 MB/s uplink). **0 429s encountered**. |
| **Storage retention**        | Unlimited in private channels  | All encrypted binary chunks retained indefinitely without expiry.                                                                                                                                            | Zero expiry observed.                                                                                                              |

---

## 3. Real-Telegram Staging Test Measurements (Section 11-E Certified)

Measured on October 16, 2026, using staging Worker `televault-staging` and isolated D1 `televault-staging-db` against the production Telegram channel:

| Step / Drill           | Scope & Payload                                   | Measured Duration    | Measured Throughput / Rate          | 429 Errors | Cloudflare 1102 Errors | Result & Evidence                                                                                     |
| :--------------------- | :------------------------------------------------ | :------------------- | :---------------------------------- | :--------- | :--------------------- | :---------------------------------------------------------------------------------------------------- |
| **100 Small Files**    | 100 unique files (15 KB to ~95 KB, 5.06 MB total) | 323.2s (~5.4 min)    | 18.6 msgs/min (4.0 Worker req/file) | 0          | 0                      | **100% PASS**; 100/100 read-back verified byte-for-byte (Invariant I1).                               |
| **300 MB Video Drill** | 19 chunks of 16 MiB (314.57 MB total)             | 164.4s (~2.7 min)    | **1.82 MB/s uplink** (6.9 msgs/min) | 0          | 0                      | **100% PASS**; 0 1102 errors proves 16 MiB chunks stream on Free tier without CPU exhaustion.         |
| **Interruption Drill** | Disconnect at chunk 10, resume chunks 10-18       | Included above       | Resumed seamlessly                  | 0          | 0                      | **100% PASS**; server confirmed 10 chunks, 0 re-uploaded (Invariant I3).                              |
| **Read-Back Hash**     | Full 300 MB stream download & SHA-256 compare     | Included above       | 100% byte-for-byte match            | 0          | 0                      | SHA-256: `00ed1f9b5fd9fe43969bcde26eaec1c678a7e90a2e915308fe70c5858bf37a6c`.                          |
| **Disaster Recovery**  | `tools/recover` off-grid run against channel      | 102 items (319.6 MB) | 102/102 restored                    | 0          | 0                      | **100% PASS**; restored files byte-identical to source (Invariant I6).                                |
| **Strict Cleanup**     | 120 messages created                              | ~12 seconds          | 120 deleted, 0 failed               | 0          | 0                      | **Created = Deleted (120 = 120)**; pinned message 378 unpinned; pre-existing snapshot msg 255 intact. |

---

## 4. Full Library Migration Ingestion Budget & ETA (10,000 Photos + 200 Videos)

Workload: **10,000 Photos (~30 GB)** + **200 Videos (~70 GB)** = **~100 GB total**:

- **Total Chunks Generated:** 10,000 photo chunks + 4,400 video chunks (22 chunks of 16 MiB per 350 MB video) = **14,400 chunks**.
- **Total Worker Requests:** $10,000 \times 4 + 200 \times 47 = \mathbf{49,400\text{ requests}}$ (49.4% of Cloudflare daily limit).
- **Total D1 Writes:** $10,000 \times 7 + 200 \times 70 = \mathbf{84,000\text{ writes}}$ (84.0% of Cloudflare Free daily limit of 100,000).
- **Free Tier Daily Capacity:** Binds on D1 writes at **~14,285 files/day**. The 10,200 item migration fits into **one day's Free tier budget** (84.0% utilization), leaving 16% safety margin before the 90% auto-pause.

### Real ETA Breakdown (Based on Measured 1.82 MB/s Uplink):

1. **Network Uplink Time:** $100\text{ GB} / 1.82\text{ MB/s} \approx \mathbf{15.25\text{ hours}}$.
2. **Read-Back Verification Download:** ~3–4 hours depending on concurrent downlink.
3. **Total Migration ETA:** **~18.5 to 19.5 hours** continuous running.
4. **Recommendation:**
   - **Cloudflare Free Tier:** Mathematically possible in a single 24-hour cycle if network speed remains $\ge 1.8\text{ MB/s}$ and no large retries consume extra D1 writes.
   - **Workers Paid ($5 for 1 month):** **STRONGLY ADVISABLE** for the initial migration. For \$5, D1 write limit jumps from 100k/day to 50,000,000/month, D1 Time Travel retention extends from 7 days to 30 days, CPU limit increases from 10 ms to 30s, and subrequests expand to 10,000. After the initial migration is complete, the user can safely revert to the Free tier for ongoing personal sync.
