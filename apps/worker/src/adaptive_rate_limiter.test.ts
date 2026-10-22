import { describe, it, expect } from "vitest";
import { AdaptiveTelegramRateLimiter } from "./telegram";

describe("AdaptiveTelegramRateLimiter", () => {
  it("initializes with 3000ms (~20 msg/min safe channel pacing) baseline interval", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    expect(limiter.getIntervalMs()).toBe(3000);
  });

  it("decreases interval additively on 25 consecutive successes down to minIntervalMs (2600ms)", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    // Less than 25 successes should not change interval
    for (let i = 0; i < 24; i++) {
      limiter.recordSuccess();
    }
    expect(limiter.getIntervalMs()).toBe(3000);

    // 25th success triggers 50ms reduction
    limiter.recordSuccess();
    expect(limiter.getIntervalMs()).toBe(2950);

    // Simulate additional batches until floor at 2600ms
    for (let batch = 0; batch < 10; batch++) {
      for (let i = 0; i < 25; i++) {
        limiter.recordSuccess();
      }
    }
    expect(limiter.getIntervalMs()).toBe(2600); // Hit floor at 2600ms
  });

  it("backs off multiplicatively on rate limit (429) honoring retry_after", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    limiter.recordRateLimit(2); // 2 seconds retry_after -> max(3000*2, 2000) = 6000ms
    expect(limiter.getIntervalMs()).toBe(6000);

    limiter.recordRateLimit(10); // 10 seconds -> max(6000*2, 10000) = 12000ms
    expect(limiter.getIntervalMs()).toBe(12000);
  });

  it("caps interval at maxIntervalMs (60000ms)", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    limiter.recordRateLimit(40); // max(3000*2, 40000) = 40000ms
    expect(limiter.getIntervalMs()).toBe(40000);
    limiter.recordRateLimit(40); // max(40000*2, 40000) = 80000 -> capped at 60000ms
    expect(limiter.getIntervalMs()).toBe(60000);
  });

  it("supports custom parameters if needed", () => {
    const limiter = new AdaptiveTelegramRateLimiter(1000, 500, 5000);
    expect(limiter.getIntervalMs()).toBe(1000);
  });
});
