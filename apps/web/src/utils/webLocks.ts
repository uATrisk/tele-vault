// Web Locks API multi-tab coordination for upload execution (Section 4)

export type LockStatusListener = (isLeader: boolean) => void;

export class WebLockCoordinator {
  private isLeader = false;
  private listeners: Set<LockStatusListener> = new Set();
  private lockAbortController: AbortController | null = null;
  private isStarted = false;

  public getIsLeader(): boolean {
    return this.isLeader;
  }

  public subscribe(listener: LockStatusListener): () => void {
    this.listeners.add(listener);
    listener(this.isLeader);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const l of this.listeners) {
      try {
        l(this.isLeader);
      } catch {}
    }
  }

  public start() {
    if (this.isStarted || typeof navigator === "undefined") return;
    this.isStarted = true;

    if (!("locks" in navigator)) {
      // Fallback: assume leader if Web Locks not supported
      this.isLeader = true;
      this.notify();
      return;
    }

    this.lockAbortController = new AbortController();

    // Request the exclusive lock
    navigator.locks
      .request(
        "televault_upload_leader",
        { signal: this.lockAbortController.signal },
        async () => {
          // Lock acquired! This tab is now the upload leader.
          this.isLeader = true;
          this.notify();

          // Keep the lock held until page unload or stop()
          return new Promise<void>((resolve) => {
            if (this.lockAbortController) {
              this.lockAbortController.signal.addEventListener("abort", () => {
                this.isLeader = false;
                this.notify();
                resolve();
              });
            }
            if (typeof window !== "undefined") {
              window.addEventListener("unload", () => {
                this.isLeader = false;
                resolve();
              });
            }
          });
        },
      )
      .catch(() => {
        // Lock request was aborted
        this.isLeader = false;
        this.notify();
      });
  }

  public stop() {
    if (this.lockAbortController) {
      this.lockAbortController.abort();
      this.lockAbortController = null;
    }
    this.isStarted = false;
    this.isLeader = false;
    this.notify();
  }
}

export const webLockCoordinator = new WebLockCoordinator();
