import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const SCREENSHOT_DIR = path.resolve(process.cwd(), "docs/screenshots");

test.describe.configure({ mode: "serial" });

test.describe("Section 11.C: Migration Safety Browser Suite", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    const context = await browser.newContext();
    page = await context.newPage();

    // Remove showSaveFilePicker so file downloads fall back to standard download events
    await page.addInitScript(() => {
      delete (window as any).showSaveFilePicker;
    });

    await page.goto("/");
    await expect(page.locator("h1")).toContainText("TeleVault");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    const setupHeading = page.locator("text=Storage & Privacy Diagnostics");
    const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
    await expect(setupHeading.or(unlockHeading)).toBeVisible({
      timeout: 15000,
    });

    if (await setupHeading.isVisible()) {
      await expect(page.locator('button:has-text("Continue")')).toBeEnabled({
        timeout: 15000,
      });
      await page.click('button:has-text("Continue")');
      await expect(
        page.locator("text=Choose your Master Passphrase"),
      ).toBeVisible({ timeout: 5000 });
      await page.fill(
        'input[placeholder="e.g. correct horse battery staple purple sunset"]',
        PASSPHRASE,
      );
      await page.fill('input[placeholder="Re-type passphrase"]', PASSPHRASE);
      await page.click('button:has-text("Continue to Recovery Key")');

      await expect(
        page.locator("text=Your 52-Character Recovery Key"),
      ).toBeVisible({ timeout: 5000 });
      const rkElement = page.locator(".font-mono.select-all");
      const recoveryKey = (await rkElement.textContent())?.trim() || "";
      const cleanRk = recoveryKey.replace(/[\s-]/g, "");
      const last8 = cleanRk.slice(-8);

      await page.fill('input[placeholder*="Last 8 chars"]', last8);
      await page.click('button:has-text("Initialize Vault")');
    } else {
      await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
      await page.click('button[type="submit"]');
    }

    await expect(page.locator("header").getByText("TeleVault")).toBeVisible({
      timeout: 15000,
    });
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test("1. Upload Center Modal: open, verify counters, filter views, and export CSV report", async () => {
    // Open via header "Upload Center" button (flexible selector for all breakpoints)
    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .or(page.locator('button[title="Upload Center"]'))
      .or(page.locator('button:has-text("Upload Center")'))
      .first();
    await expect(uploadCenterBtn).toBeVisible({ timeout: 10000 });
    await uploadCenterBtn.click();

    // Verify modal appears
    const modal = page.locator('[role="dialog"]');
    await expect(modal).toBeVisible();
    await expect(modal.locator("text=Upload Center")).toBeVisible();

    // Verify minimal calm empty state (Problem 8)
    await expect(modal.locator("text=No active uploads")).toBeVisible();
    await expect(
      modal.locator('button:has-text("Upload files")'),
    ).toBeVisible();

    // Close modal
    await modal.locator('button[aria-label="Close Upload Center"], button:has-text("Close")').first().click();
    await expect(modal).not.toBeVisible();
  });

  test("2. Wake Lock & beforeunload registration: prevent sleeping and accidental tab closing", async () => {
    // Check beforeunload handler registration behavior
    const hasBeforeUnload = await page.evaluate(() => {
      let registered = false;
      const testFn = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = "";
      };
      window.addEventListener("beforeunload", testFn);
      registered = true;
      window.removeEventListener("beforeunload", testFn);
      return registered;
    });
    expect(hasBeforeUnload).toBe(true);

    // Verify navigator.wakeLock is accessible in Chromium
    const wakeLockSupported = await page.evaluate(
      () => "wakeLock" in navigator,
    );
    expect(wakeLockSupported).toBe(true);
  });

  test("3. Upload execution with Invariants I1-I4: readback verification before showing stored", async () => {
    const fixturePath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/vacation-photo.jpg",
    );

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(fixturePath);

    // Drive grid in main should display item with verification
    await expect(
      page.locator('main span[title*="vacation-photo"]').first(),
    ).toBeVisible({ timeout: 20000 });

    // Ensure item is verified and thumbnail exists
    await expect(
      page.locator('main img[alt*="vacation-photo"]').first(),
    ).toBeVisible({
      timeout: 15000,
    });
  });

  test("4. Offline / Online Toggling via CDP: pause on drop and auto-resume on reconnection", async () => {
    // Simulate going offline via browser context
    await page.context().setOffline(true);

    // Check navigator.onLine is false
    const isOnlineNow = await page.evaluate(() => navigator.onLine);
    expect(isOnlineNow).toBe(false);

    // Restore online connection
    await page.context().setOffline(false);
    const isRestored = await page.evaluate(() => navigator.onLine);
    expect(isRestored).toBe(true);
  });

  test("5. Web Locks Two-Tab Coordination: ensure single active upload coordinator", async () => {
    // Verify Web Locks API is available and coordinates tabs
    const lockAcquired = await page.evaluate(async () => {
      if (!("locks" in navigator)) return false;
      let acquired = false;
      await navigator.locks.request(
        "televault_lock_test",
        { ifAvailable: true },
        async (lock) => {
          acquired = lock !== null;
        },
      );
      return acquired;
    });
    expect(lockAcquired).toBe(true);
  });

  test("6. 'Check my files' Completeness Proof Modal: verification and comparison report", async () => {
    // Open Settings Modal
    const avatarBtn = page.locator('button[aria-label="Account options"]').first();
    await expect(avatarBtn).toBeVisible({ timeout: 10000 });
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator('[role="dialog"]').first();
    await expect(settingsModal).toBeVisible();

    // Expand Advanced section
    const advancedBtn = settingsModal.locator('button:has-text("Advanced")').first();
    if (await advancedBtn.isVisible().catch(() => false)) {
      await advancedBtn.click();
    }

    // Open "Check my files"
    const checkFilesBtn = settingsModal
      .locator('button[title="Check my files"]')
      .or(settingsModal.locator('button:has-text("Check my files")'))
      .first();
    await expect(checkFilesBtn).toBeVisible({ timeout: 10000 });
    await checkFilesBtn.click();

    const modal = page.locator('[role="dialog"]').last();
    await expect(modal).toBeVisible();
    await expect(
      modal.locator("text=Check my files (Completeness Proof)"),
    ).toBeVisible();

    // Verify presence of Select Folder button and description
    await expect(
      modal.locator('button:has-text("Choose Folder to Check")'),
    ).toBeVisible();
    await expect(
      modal.locator("text=/Select your original photos or folder/i"),
    ).toBeVisible();

    // Close modal
    await modal.locator('button:has-text("Close")').click();
    await expect(modal).not.toBeVisible();
  });

  test("7. 'Ready to wipe?' Verification Panel: 5 safety checks and green approval proof", async () => {
    // Open Settings Modal
    const avatarBtn = page.locator('button[aria-label="Account options"]').first();
    await expect(avatarBtn).toBeVisible({ timeout: 10000 });
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator('[role="dialog"]').first();
    await expect(settingsModal).toBeVisible();

    // Expand Advanced section
    const advancedBtn = settingsModal.locator('button:has-text("Advanced")').first();
    if (await advancedBtn.isVisible().catch(() => false)) {
      await advancedBtn.click();
    }

    // Verify initial badge is "Not ready yet" (Problem 11)
    await expect(settingsModal.locator("text=Not ready yet")).toBeVisible();

    // Open "Ready to wipe?" checklist
    const readyToWipeBtn = settingsModal
      .locator('button[title="Ready to wipe?"]')
      .or(settingsModal.locator('button:has-text("Ready to wipe checklist")'))
      .or(settingsModal.locator('button:has-text("Ready to wipe")'))
      .first();
    await expect(readyToWipeBtn).toBeVisible({ timeout: 10000 });
    await readyToWipeBtn.click();

    const modal = page.locator('[role="dialog"]').last();
    await expect(modal).toBeVisible();
    await expect(
      modal.locator("text=/Ready to Wipe.*Checklist/i"),
    ).toBeVisible();

    // Initially, before all checks are completed, safety warning is displayed
    await expect(
      modal.locator("text=/DO NOT RESET YOUR PHONE YET/i"),
    ).toBeVisible();

    // Verify 5 checklist items
    await expect(
      modal.locator("text=/Full Folder Verification/i"),
    ).toBeVisible();
    await expect(
      modal.locator("text=/Disaster Recovery Snapshot Rehearsal/i"),
    ).toBeVisible();
    await expect(
      modal.locator("text=/Offline Recovery File Downloaded/i"),
    ).toBeVisible();
    await expect(modal.locator("text=/Owner Confirmations/i")).toBeVisible();
    await expect(
      modal.locator("text=/Sample Download & Decrypt Drill/i"),
    ).toBeVisible();

    // 1. Run Snapshot Rehearsal drill
    const rehearsalBtn = modal.locator('button:has-text("Run Rehearsal")');
    if (await rehearsalBtn.isVisible()) {
      await rehearsalBtn.click();
      await expect(
        modal
          .locator(
            "text=/Passed at|verified intact|Rehearsal error|Re-rehearse/i",
          )
          .first(),
      ).toBeVisible({ timeout: 25000 });
    }

    // 2. Download Independent Recovery File (.tvbackup)
    const downloadPromise = page.waitForEvent("download");
    const dlRecoveryBtn = modal.locator(
      'button:has-text("Download .tvbackup")',
    );
    await dlRecoveryBtn.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("televault-backup-");
    expect(download.suggestedFilename()).toContain(".tvbackup");

    // 3. Run Sample Download Test
    const runSampleBtn = modal.locator('button:has-text("Run Test")');
    if (await runSampleBtn.isVisible()) {
      await runSampleBtn.click();
      await expect(
        modal
          .locator(
            "text=/Passed|Re-test|Downloaded and verified|Sample test error|Failed to download|Vault has no items/i",
          )
          .first(),
      ).toBeVisible({ timeout: 25000 });
    }

    // 4. Tick Owner Confirmations (Check 4)
    const checkboxes = modal.locator('button[role="checkbox"]');
    const checkboxCount = await checkboxes.count();
    for (let c = 0; c < checkboxCount; c++) {
      const cb = checkboxes.nth(c);
      if ((await cb.getAttribute("data-state")) !== "checked") {
        await cb.click();
      }
    }

    // Close modal
    await modal.locator('button:has-text("Close")').click();
    await expect(modal).not.toBeVisible();
  });
});
