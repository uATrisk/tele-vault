import { spawn, ChildProcess } from "node:child_process";

export class CaffeinateGuard {
  private proc: ChildProcess | null = null;

  public start(): void {
    if (process.platform !== "darwin") return;
    try {
      this.proc = spawn("caffeinate", ["-i"], {
        stdio: "ignore",
        detached: false,
      });

      this.proc.on("error", () => {
        this.proc = null;
      });

      const cleanup = () => {
        this.stop();
      };

      process.once("exit", cleanup);
      process.once("SIGINT", cleanup);
      process.once("SIGTERM", cleanup);
    } catch {
      this.proc = null;
    }
  }

  public stop(): void {
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {}
      this.proc = null;
    }
  }
}
