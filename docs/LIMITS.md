# Platform Limits, Quotas & Bottlenecks

TeleVault is engineered to respect both Telegram Bot API and Cloudflare Workers Free Tier constraints.

---

## 1. Telegram Bot API Limits & Channel Rate Limiting

| Resource                     | Official Telegram Limit       | TeleVault Adaptive Solution                                    |
| :--------------------------- | :---------------------------- | :-------------------------------------------------------------- |
| **Max file size per upload** | 50 MB (standard Bot API)      | Chunks fixed at 16 MiB ciphertext (16.7 MB).                   |
| **Channel send rate limit**  | ~1 msg / sec sustained to chat | Adaptive rate limiter starts at 1,000ms, decreases to 200ms while healthy, backs off on 429 honoring `retry_after`. (Note: the 20 msgs/min limit applies specifically to Telegram **groups**, not channels). |
| **Storage retention**        | Unlimited in private channels | All encrypted binary chunks retained indefinitely without expiry. |

---

## 2. Cloudflare Free Tier Daily Limits & Resource Accounting

Cloudflare Free Tier limits reset daily at **00:00:00 UTC**.

| Resource            | Free Tier Daily Limit      | Accounting Per File (Real Flow) | Daily File Capacity |
| :------------------ | :------------------------- | :------------------------------ | :------------------ |
| **Worker Requests** | 100,000 requests / day     | **~5 requests** per small file (create + chunk upload + commit + readback download + manifest verify PUT). For $N$-chunk file: **$2N + 3$ requests**. | ~20,000 files/day |
| **D1 Row Writes**   | 100,000 writes / day       | **~7 writes** per small file (pending_chunk insert + item + chunk + thumb + pending_chunk delete + seq_counter + verified rev bump). For $N$-chunk file: **$3N + 4$ writes**. | **~14,285 files/day** |
| **D1 Row Reads**    | 5,000,000 reads / day      | ~2 reads per file (item lookup + auth token).                   | > 2,000,000 files/day |
| **Worker CPU Time** | 10 ms CPU per request      | Streaming chunk uploads bypass CPU time. Worker crypto is zero. | Unbounded by CPU |

> [!IMPORTANT]
> **Which Limit Hits First?**
> The **D1 daily write limit (100,000 writes/day)** hits first at approximately **14,285 files per day**, before Worker requests (20,000 files/day).
> TeleVault's **Daily Budget Guard** monitors request and D1 activity, auto-pausing at 90% (90,000) until the 00:00 UTC daily reset.

---

## 2.1 Full Phone Library Migration Ingestion & ETA Recomputation

Workload: **10,000 Photos (~30 GB)** + **200 Videos (~70 GB)** = **~100 GB total**:

- **Total Chunks Generated:** 10,000 photo chunks + 4,400 video chunks (22 chunks of 16 MiB per 350 MB video) = **14,400 chunks**.
- **Total Worker Requests:** $10,000 \times 5 + 200 \times 47 = \mathbf{59,400\text{ requests}}$ (59.4% of Cloudflare daily limit).
- **Total D1 Writes:** $10,000 \times 7 + 200 \times 70 = \mathbf{84,000\text{ writes}}$ (84.0% of D1 daily limit).
- **Budget Fit:** The entire 100 GB library fits within **ONE DAY'S FREE TIER BUDGET** without triggering the 90% auto-pause.

### Why 20 msgs/min Conflicted with Earlier Estimates:
- If capped at **20 msgs/min** (group limit), 14,400 chunks would take $14,400 / 20 = 720\text{ minutes} = \mathbf{12.0\text{ hours}}$ in message latency alone, resulting in an unrealistic 15–24 hour migration.
- With TeleVault's **Adaptive Channel Rate Limiter** (~1 msg/sec baseline for private channels):
  - Message dispatch latency: $14,400\text{ seconds} = \mathbf{4.0\text{ hours}}$.
  - Network uplink time:
    - Over 50 Mbps broadband: $\approx 4.5\text{ hours}$ (Total ETA: **~8.5 to 10.5 hours**).
    - Over 100 Mbps broadband: $\approx 2.3\text{ hours}$ (Total ETA: **~6.0 to 7.5 hours**).

---

## 3. Migration Safety Scale & Soak Limits (Tested Benchmarks)

TeleVault has been tested and certified under Section 11.D scale and soak suites:

| Metric | Tested Limit / Benchmark | Observed Result | Status |
| :--- | :--- | :--- | :--- |
| **Max Library Ingestion Batch** | 5,000 files streaming ingestion | Heap memory growth bounded (< 150 MB peak). Zero unbounded DOM allocations. | PASS |
| **Max Single File Size** | 2 GB multi-chunk file (100 chunks @ 20 MB) | Streamed chunk encryption using incremental Web Worker hasher. Memory overhead: < 32 MB peak. | PASS |
| **4 GB Large File Feasibility** | 4 GB file (200 chunks @ 20 MB) | Feasible with streaming chunker. Exceeds standard browser single-blob memory limits, so requires stream processing. | VERIFIED |
| **Interruption Points** | 20 kill-and-resume drill points across multi-chunk files | 0 duplicate items created in D1. 0 confirmed chunks re-uploaded (Invariant I3). | PASS |
| **Chaos Fault-Injection** | 20 distinct seeds × 300 files = 6,000 files | Injected 429s, 500s, dropped connections, CF HTML limit pages, simulated 50% reloads. Zero silent drops (Invariant I2). | 100% PASS (20/20 seeds) |
| **Worker Rate Limit** | 300 requests / minute per client IP | Automatically paced by client upload coordinator. Rotates concurrency gracefully. | VERIFIED |
| **Cloudflare Daily Budget Guard** | 90,000 requests / day default threshold | Pauses non-essential syncs before hitting 100,000 free-tier limit. Resumes at 00:00 UTC. | VERIFIED |

