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
| **Channel send rate limit**  | ~1 msg / sec sustained to chat | Adaptive rate limiter starts at 1,000ms, decreases to 200ms while healthy, backs off on 429 honoring `retry_after`. AIMD concurrency engine adjusts file concurrency (1..3) and chunk concurrency (1..2). | Small files (c=3): **27.4 msgs/min** (paced by 4-step verify flow). 16 MiB chunks (c=2): **30.5 chunks/min (8.14 MB/s)**. **0 429s encountered**. |
| **Storage retention**        | Unlimited in private channels  | All encrypted binary chunks retained indefinitely without expiry.                                                                                                                                            | Zero expiry observed.                                                                                                              |

---

## 3. Real-Telegram Staging Test Measurements (Section 11-E & Follow-up Certified)

Measured on October 16, 2026, using staging Worker `televault-staging` and isolated D1 `televault-staging-db` against the production Telegram channel:

| Step / Drill                 | Scope & Payload                                   | Measured Duration | Measured Throughput / Rate                 | 429 Errors | Cloudflare 1102 Errors | Result & Evidence                                                                                     |
| :--------------------------- | :------------------------------------------------ | :---------------- | :----------------------------------------- | :--------- | :--------------------- | :---------------------------------------------------------------------------------------------------- |
| **100 Small Files (c=1)**    | 100 unique files (15 KB to ~95 KB, 5.06 MB total) | 323.2s (~5.4 min) | 18.6 msgs/min (4.0 Worker req/file)        | 0          | 0                      | **100% PASS**; 100/100 read-back verified byte-for-byte (Invariant I1).                               |
| **Small Files Bench (c=3)**  | 25 unique small files                             | 54.7s             | **27.4 files/min** (+41% speedup)          | 0          | 0                      | **100% PASS**; optimal concurrency level before D1 lock contention at c=4.                            |
| **300 MB Sequential (c=1)**  | 19 chunks of 16 MiB (314.57 MB total)             | 164.4s (~2.7 min) | 1.82 MB/s uplink (6.9 msgs/min)            | 0          | 0                      | **100% PASS**; 0 1102 errors proves 16 MiB chunks stream on Free tier without CPU exhaustion.         |
| **16 MiB Chunks (c=2)**      | 64 MiB (4 chunks of 16 MiB)                       | 7.9s              | **8.14 MB/s uplink** (2.54x speedup)       | 0          | 0                      | **100% PASS**; approaches physical Mac uplink (10.78 MB/s).                                           |
| **Browser Resume (Chromium)**| 150 MB upload interrupted at 50%, resumed         | Full cycle        | Chunks 0..4 retained, 5..9 sent            | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `6d0173...`.                         |
| **Browser Resume (WebKit)**  | 150 MB upload interrupted at 50%, resumed         | Full cycle        | Chunks 0..4 retained, 5..9 sent            | 0          | 0                      | **100% PASS**; 0 duplicate chunks (I3), 1 D1 item, SHA-256 match `0c4c00...`.                         |
| **Disaster Recovery**        | `tools/recover` off-grid run against channel      | 102 items (319 MB)| 102/102 restored                           | 0          | 0                      | **100% PASS**; restored files byte-identical to source (Invariant I6).                                |
| **Strict Teardown Cleanup**  | 100% isolated staging resources                   | Instant           | Created == Deleted across all drills       | 0          | 0                      | Staging Worker and D1 deleted; 0 stray Telegram messages; pinned message 255 intact.                   |

---

## 4. Full Library Migration Ingestion Budget & ETA (10,000 Photos + 200 Videos)

Workload: **10,000 Photos (~30 GB)** + **200 Videos (~70 GB)** = **~100 GB total**:

- **Total Chunks Generated:** 10,000 photo chunks + 4,480 video chunks (22.4 chunks of 16 MiB per 350 MB video) = **14,480 chunks**.
- **Total Worker Requests:** $10,000 \times 4 + 4,480 \times 2 + 200 \times 2 = \mathbf{49,360\text{ requests}}$ (49.4% of Cloudflare daily limit).
- **Total D1 Writes:** $10,000 \times 7 + 4,480 \times 2 + 200 \times 2 = \mathbf{79,360\text{ writes}}$ (79.4% of Cloudflare Free daily limit of 100,000).
- **Free Tier Daily Safety Margin:**
  - Hard stop: 100,000 writes/day -> 20,640 writes (20.6% headroom).
  - 90% Auto-pause safety trip: 90,000 writes/day -> **10,640 writes (10.6% headroom)**.

### Real Ingestion ETA Breakdown (Measured with Adaptive Concurrency):

1. **10,000 Photos (c=3):** $10,000\text{ files} / 27.4\text{ files/min} = 365.0\text{ min} = \mathbf{6.08\text{ hours}}$.
2. **200 Videos (c=2):** $4,480\text{ chunks} / 30.5\text{ chunks/min} = 146.9\text{ min} = \mathbf{2.45\text{ hours}}$ (transferring 70 GB at 8.14 MB/s).
3. **Total Migration Ingestion Time:** **~8.5 hours** continuous transfer (down from 18.5 hours sequential).

### Free Tier vs Paid Tier Recommendation:

- **Cloudflare Free Tier:** Capable of handling the full ~100 GB migration in a single calendar day under ideal conditions. However, the **10.6% write margin** leaves little room for network retries, bulk tagging updates, or repeated read-back failures.
- **Cloudflare Workers Paid ($5 for 1 month):** **STRONGLY ADVISABLE** for initial bulk migration.
  - Grants **50,000,000 D1 writes/month** (eliminates the 100,000/day throttle).
  - Extends D1 Time Travel retention from **7 days to 30 days** for migration rollbacks.
  - Expands Worker CPU limit from **10 ms to 30,000 ms**.
  - Increases subrequests from **50 to 10,000**.
  - Once the initial library ingestion completes, the user can safely revert to the Free tier for ongoing personal sync.
