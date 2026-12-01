// Web Locks API multi-tab coordination for upload execution (Section 4)
// Holds the shared upload lock ONLY while this tab actually has upload work in flight,
// preventing an idle tab from starving uploads in other tabs or PWA windows.

export type LockStatusListener = (isLeader: boolean) => void;

export class WebLockCoordinator {
  private isLeader = false;
  private isStarted = false;
  private wantLock = false;
  private requestInFlight = false;
  private isBlockedByOtherTab = false;
  private releaseCurrentLock: (() => void) | null = null;
  private listeners: Set<LockStatusListener> = new Set();

  public getIsLeader(): boolean {
    if (typeof navigator === "undefined" || !("locks" in navigator)) {
      return true;
    }
    return this.isLeader;
  }

  public getIsBlockedByOtherTab(): boolean {
    return this.isBlockedByOtherTab;
  }

  public subscribe(listener: LockStatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getIsLeader());
    return () => this.listeners.delete(listener);
  }

  private notify() {
    const leader = this.getIsLeader();
    for (const l of this.listeners) {
      try {
        l(leader);
      } catch {}
    }
  }

  public start() {
    if (this.isStarted || typeof navigator === "undefined") return;
    this.isStarted = true;

    if (!("locks" in navigator)) {
      this.isLeader = true;
      this.notify();
      return;
    }

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", () => this.release());
      window.addEventListener("unload", () => this.release());
    }
  }

  /**
   * Requests or releases the multi-tab upload lock based on whether this tab
   * currently has active or queued uploads to run.
   */
  public setActive(hasWork: boolean) {
    if (!this.isStarted) {
      this.start();
    }
    this.wantLock = hasWork;

    if (typeof navigator === "undefined" || !("locks" in navigator)) {
      this.isLeader = hasWork;
      this.isBlockedByOtherTab = false;
      return;
    }

    if (hasWork) {
      this.acquireLock();
    } else {
      this.release();
    }
  }

  private acquireLock() {
    if (this.isLeader || this.requestInFlight || !this.wantLock) return;
    if (typeof navigator === "undefined" || !("locks" in navigator)) return;

    this.requestInFlight = true;

    // Flag if another tab genuinely holds the lock after a brief grace window
    const blockedTimer = setTimeout(() => {
      if (this.wantLock && !this.isLeader) {
        this.isBlockedByOtherTab = true;
        this.notify();
      }
    }, 200);

    navigator.locks
      .request("televault_upload_leader", async () => {
        clearTimeout(blockedTimer);
        this.requestInFlight = false;
        this.isBlockedByOtherTab = false;

        // If queue became empty or cancelled while waiting, release immediately
        if (!this.wantLock) {
          this.isLeader = false;
          this.notify();
          return;
        }

        this.isLeader = true;
        this.notify();

        await new Promise<void>((resolve) => {
          if (!this.wantLock) {
            resolve();
            return;
          }
          this.releaseCurrentLock = resolve;
        });

        this.releaseCurrentLock = null;
        this.isLeader = false;
        this.notify();
      })
      .catch(() => {
        clearTimeout(blockedTimer);
        this.requestInFlight = false;
        this.isBlockedByOtherTab = false;
        this.isLeader = false;
        this.notify();
      })
      .finally(() => {
        if (this.wantLock && !this.isLeader && !this.requestInFlight) {
          this.acquireLock();
        }
      });
  }

  private release() {
    this.wantLock = false;
    this.isBlockedByOtherTab = false;
    if (this.releaseCurrentLock) {
      const fn = this.releaseCurrentLock;
      this.releaseCurrentLock = null;
      fn();
    }
  }

  public stop() {
    this.release();
    this.isStarted = false;
    this.isLeader = false;
    this.notify();
  }
}

export const webLockCoordinator = new WebLockCoordinator();
