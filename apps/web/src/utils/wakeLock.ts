// Screen Wake Lock, Storage Persistence, and BeforeUnload guards (Section 4)

let wakeLockSentinel: any = null;
let isWakeLockRequested = false;

export async function requestPersistentStorage(): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.storage &&
    navigator.storage.persist
  ) {
    try {
      const isPersisted = await navigator.storage.persist();
      return isPersisted;
    } catch {
      return false;
    }
  }
  return false;
}

export async function acquireWakeLock(): Promise<boolean> {
  isWakeLockRequested = true;
  if (typeof navigator === "undefined" || !("wakeLock" in navigator)) {
    return false;
  }

  try {
    if (!wakeLockSentinel) {
      wakeLockSentinel = await (navigator as any).wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockSentinel = null;
      });
    }
    return true;
  } catch {
    return false;
  }
}

export async function releaseWakeLock(): Promise<void> {
  isWakeLockRequested = false;
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {}
    wakeLockSentinel = null;
  }
}

// Re-acquire wake lock if tab visibility changes back to visible while uploads active
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", async () => {
    if (
      document.visibilityState === "visible" &&
      isWakeLockRequested &&
      !wakeLockSentinel
    ) {
      await acquireWakeLock();
    }
  });
}

let beforeUnloadRegistered = false;

export function setupBeforeUnloadGuard(hasActiveJobs: () => boolean) {
  if (beforeUnloadRegistered || typeof window === "undefined") return;
  beforeUnloadRegistered = true;

  window.addEventListener("beforeunload", (e) => {
    if (hasActiveJobs()) {
      e.preventDefault();
      e.returnValue =
        "Uploads are in progress. Leaving this page will pause them.";
      return e.returnValue;
    }
  });
}
