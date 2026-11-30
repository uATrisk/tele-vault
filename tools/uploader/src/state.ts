import * as fs from "node:fs";
import * as path from "node:path";
import { UploaderStateFile, PersistentJobState, CloudflarePlan } from "./types";

export class StateManager {
  private filePath: string;
  private state: UploaderStateFile;

  constructor(
    rootFolder: string,
    plan: CloudflarePlan = "free",
    customPath?: string,
  ) {
    this.filePath =
      customPath || path.resolve(rootFolder, ".televault-uploader-state.json");
    this.state = this.load(rootFolder, plan);
  }

  private load(
    rootFolder: string,
    defaultPlan: CloudflarePlan,
  ): UploaderStateFile {
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed.version === 1 && typeof parsed.jobs === "object") {
          return parsed as UploaderStateFile;
        }
      } catch (err) {
        console.warn(
          `[StateManager] Warning: could not parse state file, re-initializing: ${err}`,
        );
      }
    }

    return {
      version: 1,
      folderPath: path.resolve(rootFolder),
      plan: defaultPlan,
      jobs: {},
    };
  }

  public getJob(relativePath: string): PersistentJobState | undefined {
    return this.state.jobs[relativePath];
  }

  public setJob(relativePath: string, job: PersistentJobState): void {
    this.state.jobs[relativePath] = job;
    this.persist();
  }

  public removeJob(relativePath: string): void {
    delete this.state.jobs[relativePath];
    this.persist();
  }

  public getAllJobs(): Record<string, PersistentJobState> {
    return this.state.jobs;
  }

  public getPlan(): CloudflarePlan {
    return this.state.plan;
  }

  public setPlan(plan: CloudflarePlan): void {
    this.state.plan = plan;
    this.persist();
  }

  public persist(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      const tmpPath = `${this.filePath}.tmp.${uniqueSuffix}`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), {
        encoding: "utf8",
        mode: 0o600, // Enforce 0600 on creation
      });

      // Explicitly chmod 0600 to be completely certain
      try {
        fs.chmodSync(tmpPath, 0o600);
      } catch {}

      fs.renameSync(tmpPath, this.filePath);

      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch {}
    } catch (err) {
      console.error(`[StateManager] Failed to write state file:`, err);
    }
  }
}
