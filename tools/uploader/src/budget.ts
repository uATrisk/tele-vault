import { CloudflarePlan } from "./types";

export interface BudgetConfig {
  dailyRequestLimit: number;
  pauseThresholdRequests: number;
  dailyWritesLimit: number;
}

export const PLAN_BUDGET_CONFIGS: Record<CloudflarePlan, BudgetConfig> = {
  free: {
    dailyRequestLimit: 100_000,
    pauseThresholdRequests: 85_000, // 85% safety threshold (100k hard limit)
    dailyWritesLimit: 100_000,
  },
  paid: {
    dailyRequestLimit: 1_000_000, // Safe daily pace (10M requests & 50M D1 writes / month included)
    pauseThresholdRequests: 950_000,
    dailyWritesLimit: 1_666_666, // 50M D1 writes / 30 days
  },
};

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

  public getStatus() {
    const config = PLAN_BUDGET_CONFIGS[this.plan];
    const isPaused = this.requestsUsed >= config.pauseThresholdRequests;
    const pct = Math.min(
      100,
      Math.round((this.requestsUsed / config.dailyRequestLimit) * 100),
    );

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
    return this.requestsUsed < config.pauseThresholdRequests;
  }
}
