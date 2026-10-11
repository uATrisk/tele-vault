import { describe, it, expect } from "vitest";
import { AdaptiveTelegramRateLimiter } from "./telegram";

describe("AdaptiveTelegramRateLimiter", () => {
  it("initializes with 1000ms (~1 msg/sec) baseline interval", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    expect(limiter.getIntervalMs()).toBe(1000);
  });

  it("decreases interval additively on consecutive successes down to minIntervalMs", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    limiter.recordSuccess();
    expect(limiter.getIntervalMs()).toBe(950);

    // Simulate 20 consecutive successes
    for (let i = 0; i < 20; i++) {
      limiter.recordSuccess();
    }
    expect(limiter.getIntervalMs()).toBe(200); // Hit floor at 200ms (5 msgs/sec)
  });

  it("backs off multiplicatively on rate limit (429) honoring retry_after", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    limiter.recordSuccess(); // 950ms
    limiter.recordRateLimit(3); // 3 seconds retry_after -> max(950*2, 3000) = 3000ms
    expect(limiter.getIntervalMs()).toBe(3000);

    limiter.recordRateLimit(1); // 1 second -> max(3000*2, 1000) = 6000ms
    expect(limiter.getIntervalMs()).toBe(6000);
  });

  it("caps interval at maxIntervalMs (10000ms)", () => {
    const limiter = new AdaptiveTelegramRateLimiter();
    limiter.recordRateLimit(10); // 10000ms
    limiter.recordRateLimit(15);
    expect(limiter.getIntervalMs()).toBe(10000);
  });
});
