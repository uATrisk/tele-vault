import { CloudflarePlan } from "./types";

export interface BudgetConfig {
  dailyRequestLimit: number;
  pauseThresholdRequests: number;
  dailyWritesLimit: number;
  pauseThresholdWrites: number;
}

export const PLAN_BUDGET_CONFIGS: Record<CloudflarePlan, BudgetConfig> = {
  free: {
    dailyRequestLimit: 100_000,
    pauseThresholdRequests: 85_000, // 85% safety threshold (100k hard limit)
    dailyWritesLimit: 100_000,
    pauseThresholdWrites: 85_000, // 85% safety threshold (100k hard limit)
  },
  paid: {
    dailyRequestLimit: 1_000_000, // Safe daily pace (10M requests & 50M D1 writes / month included)
    pauseThresholdRequests: 950_000,
    dailyWritesLimit: 1_666_666, // 50M D1 writes / 30 days
    pauseThresholdWrites: 1_583_333, // 95% safety threshold
  },
};

export function getNextResetDate(now: Date = new Date()): Date {
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );
}

export function getMsUntilReset(
  now: Date = new Date(),
  targetReset?: Date,
): number {
  const target = targetReset || getNextResetDate(now);
  return Math.max(0, target.getTime() - now.getTime());
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export async function waitForDailyReset(options?: {
  getNow?: () => Date;
  sleepMs?: (ms: number) => Promise<void>;
  onTick?: (remainingMs: number, formatted: string) => void;
  tickIntervalMs?: number;
}): Promise<void> {
  const getNow = options?.getNow || (() => new Date());
  const sleepMs =
    options?.sleepMs ||
    ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const tickInterval = options?.tickIntervalMs || 1000;

  // Fix the target reset timestamp at the start of the wait
  const targetResetTime = getNextResetDate(getNow()).getTime();

  while (true) {
    const nowTime = getNow().getTime();
    const remaining = Math.max(0, targetResetTime - nowTime);
    if (remaining <= 0) {
      break;
    }
    if (options?.onTick) {
      options.onTick(remaining, formatCountdown(remaining));
    }
    const step = Math.min(remaining, tickInterval);
    await sleepMs(step);
  }
}

export class CliBudgetGuard {
  private plan: CloudflarePlan;
  private requestsUsed = 0;
  private writesUsed = 0;

  constructor(plan: CloudflarePlan = "free") {
    this.plan = plan;
  }

  public setPlan(plan: CloudflarePlan): void {
    this.plan = plan;
  }

  public record(requests = 1, writes = 1): void {
    this.requestsUsed += requests;
    this.writesUsed += writes;
  }

  public resetDailyBudget(): void {
    this.requestsUsed = 0;
    this.writesUsed = 0;
  }

  public getStatus() {
    const config = PLAN_BUDGET_CONFIGS[this.plan];
    const reqPct = (this.requestsUsed / config.dailyRequestLimit) * 100;
    const writePct = (this.writesUsed / config.dailyWritesLimit) * 100;
    const pct = Math.min(100, Math.round(Math.max(reqPct, writePct)));
    const isPaused =
      this.requestsUsed >= config.pauseThresholdRequests ||
      this.writesUsed >= config.pauseThresholdWrites;

    return {
      plan: this.plan,
      requestsUsed: this.requestsUsed,
      requestLimit: config.dailyRequestLimit,
      writesUsed: this.writesUsed,
      writesLimit: config.dailyWritesLimit,
      percentageUsed: pct,
      isPaused,
    };
  }

  public canProceed(): boolean {
    const config = PLAN_BUDGET_CONFIGS[this.plan];
    return (
      this.requestsUsed < config.pauseThresholdRequests &&
      this.writesUsed < config.pauseThresholdWrites
    );
  }
}
