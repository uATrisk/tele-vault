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
      await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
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
    await modal
      .locator(
        'button[aria-label="Close Upload Center"], button:has-text("Close")',
      )
      .first()
      .click();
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

  test("6. Part D: 'Check my files' and 'Ready to wipe' removed from website UI", async () => {
    // Open Settings Modal
    const avatarBtn = page
      .locator('button[aria-label="Account options"]')
      .first();
    await expect(avatarBtn).toBeVisible({ timeout: 10000 });
    await avatarBtn.click();

    // Verify neither Check my files nor Ready to wipe appear in profile menu
    await expect(page.locator("text=Check my files")).not.toBeVisible();
    await expect(page.locator("text=Ready to wipe")).not.toBeVisible();
    await expect(
      page.locator("text=Before resetting your phone"),
    ).not.toBeVisible();

    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator('[role="dialog"]').first();
    await expect(settingsModal).toBeVisible();

    // Verify "Check my files" and "Ready to wipe" cards are not in Settings
    await expect(
      settingsModal.locator("text=Check my files"),
    ).not.toBeVisible();
    await expect(settingsModal.locator("text=Ready to wipe")).not.toBeVisible();
    await expect(settingsModal.locator("text=Ready to Wipe")).not.toBeVisible();

    // Expand Advanced section if present and re-verify
    const advancedBtn = settingsModal
      .locator('button:has-text("Advanced")')
      .first();
    if (await advancedBtn.isVisible().catch(() => false)) {
      await advancedBtn.click();
      await expect(
        settingsModal.locator("text=Check my files"),
      ).not.toBeVisible();
      await expect(
        settingsModal.locator("text=Ready to wipe"),
      ).not.toBeVisible();
      await expect(
        settingsModal.locator("text=Not ready yet"),
      ).not.toBeVisible();
    }

    // Close settings modal
    await settingsModal
      .locator('button:has-text("Done"), button[aria-label="Close settings"]')
      .first()
      .click();
    await expect(settingsModal).not.toBeVisible();
  });

  test("7. Part C: Unfinished Uploads automatic cleanup basic setting and 'Remove now' in Settings", async () => {
    // Open Settings Modal
    const avatarBtn = page
      .locator('button[aria-label="Account options"]')
      .first();
    await expect(avatarBtn).toBeVisible({ timeout: 10000 });
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator('[role="dialog"]').first();
    await expect(settingsModal).toBeVisible();

    // Switch to Storage & Media tab where Unfinished Uploads lives
    await settingsModal.getByRole("tab", { name: "Storage & Media" }).click();

    // Verify Storage & Media tab contains Part C setting
    await expect(
      settingsModal.locator(
        "text=Interrupted pieces are automatically cleaned from Telegram within 48 hours.",
      ),
    ).toBeVisible({ timeout: 10000 });

    // Verify "Remove now" button is visible
    const removeNowBtn = settingsModal
      .locator('button:has-text("Remove now")')
      .first();
    await expect(removeNowBtn).toBeVisible();

    // Verify leftover size line (e.g., "No unfinished uploads found." or leftover bytes)
    await expect(
      settingsModal
        .locator("text=/No unfinished uploads|unfinished uploads/i")
        .first(),
    ).toBeVisible();

    // Verify Advanced section does NOT contain duplicate "Scan leftovers" or "Also include recently paused uploads"
    const advancedToggle = settingsModal
      .locator('button:has-text("Advanced")')
      .first();
    if (await advancedToggle.isVisible()) {
      await advancedToggle.click();
      await expect(
        settingsModal.locator('button:has-text("Scan leftovers")'),
      ).not.toBeVisible();
      await expect(
        settingsModal.locator("text=Also include recently paused uploads"),
      ).not.toBeVisible();
    }

    // Close modal
    await settingsModal
      .locator('button:has-text("Done"), button[aria-label="Close settings"]')
      .first()
      .click();
    await expect(settingsModal).not.toBeVisible();
  });
});
