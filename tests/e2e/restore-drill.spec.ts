import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";

test.describe("Phase 2.5: Disaster Recovery Restore Drill", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    page = await context.newPage();

    // Prevent showSaveFilePicker so Playwright waitForEvent('download') captures file
    await page.addInitScript(() => {
      delete (window as any).showSaveFilePicker;
      (window as any).showSaveFilePicker = undefined;
      try {
        delete (Window.prototype as any).showSaveFilePicker;
      } catch {}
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

  test("Full disaster recovery drill: upload -> snapshot -> wipe D1 -> restore -> verify decrypt & download", async () => {
    // 1. Upload a test file (vacation-photo.jpg)
    const fixturePath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/vacation-photo.jpg",
    );
    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    // Clear items/chunks so drill uploads freshly into current mock-telegram instance
    execSync(
      'sqlite3 apps/worker/.local-dev.sqlite "DELETE FROM items; DELETE FROM thumbs; DELETE FROM chunks; DELETE FROM pending_chunks; DELETE FROM tombstones;"',
    );
    await page.reload();
    const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
    const mainHeader = page.locator("header").getByText("TeleVault");
    await expect(unlockHeading.or(mainHeader)).toBeVisible({ timeout: 15000 });
    if (await unlockHeading.isVisible()) {
      await page.fill(
        'input[placeholder="Enter your master passphrase"]',
        PASSPHRASE,
      );
      await page.click('button[type="submit"]');
      await expect(mainHeader).toBeVisible({ timeout: 15000 });
    }

    await fileInput.setInputFiles(fixturePath);
    await expect(page.locator("text=/upload.*complete/i").first()).toBeVisible({
      timeout: 20000,
    });
    await expect(
      page.locator('main span[title*="vacation-photo"]').first(),
    ).toBeVisible({ timeout: 20000 });

    // 2. Open Settings -> Advanced -> click "Create snapshot now"
    const avatarBtn = page
      .locator('button[aria-label="Account options"]')
      .first();
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();
    await expect(page.locator("h2").getByText("Settings")).toBeVisible({
      timeout: 5000,
    });

    const diagnosticsTab = page.getByRole("tab", { name: "Diagnostics" });
    if (await diagnosticsTab.isVisible().catch(() => false)) {
      await diagnosticsTab.click();
    } else {
      const advancedBtn = page.locator('button:has-text("Advanced")').first();
      if (await advancedBtn.isVisible().catch(() => false)) {
        await advancedBtn.click();
      }
    }

    const snapBtn = page
      .locator(
        'button:has-text("Create snapshot now"), button:has-text("Pin Snapshot in Telegram")',
      )
      .first();
    await expect(snapBtn).toBeVisible({ timeout: 5000 });
    await snapBtn.click();
    await expect(
      page.locator("text=Snapshot manifest pinned to Telegram channel!"),
    ).toBeVisible({ timeout: 15000 });

    // Close Settings
    await page.click('button[aria-label="Close settings"]');

    // 3. Disaster simulation: wipe local D1 database completely
    execSync(
      'sqlite3 apps/worker/.local-dev.sqlite "DELETE FROM vault; DELETE FROM items; DELETE FROM thumbs; DELETE FROM chunks; DELETE FROM pending_chunks; DELETE FROM tombstones; DELETE FROM meta;"',
    );

    // 4. Run disaster recovery restore via authenticated endpoint (page.request shares HttpOnly session cookie)
    const restoreRes = await page.request.post("/api/restore", {
      data: { force: true },
    });
    if (!restoreRes.ok()) {
      console.error(
        "RESTORE FAILED STATUS:",
        restoreRes.status(),
        await restoreRes.text(),
      );
    }
    expect(restoreRes.ok()).toBe(true);
    const restoreData = await restoreRes.json();
    expect(restoreData.ok).toBe(true);
    expect(restoreData.itemsRestored).toBeGreaterThanOrEqual(1);
    expect(restoreData.chunksRestored).toBeGreaterThanOrEqual(1);

    // 5. Reload page & unlock vault (or verify auto-unlock via remembered key)
    await page.goto("/");
    const unlockAfterRestore = page.locator('h1:has-text("Unlock TeleVault")');
    const mainHeaderAfterRestore = page
      .locator("header")
      .getByText("TeleVault");
    await expect(unlockAfterRestore.or(mainHeaderAfterRestore)).toBeVisible({
      timeout: 15000,
    });
    if (await unlockAfterRestore.isVisible()) {
      await page.fill(
        'input[placeholder="Enter your master passphrase"]',
        PASSPHRASE,
      );
      await page.click('button[type="submit"]');
    }

    await expect(mainHeaderAfterRestore).toBeVisible({
      timeout: 15000,
    });

    // 6. Verify restored file is present in grid
    await expect(
      page.locator('main span[title*="vacation-photo"]').first(),
    ).toBeVisible({ timeout: 15000 });

    // 7. Open file in Lightbox (decrypt chunks from Telegram!)
    await page.locator('main span[title*="vacation-photo"]').first().click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 15000,
    });

    // 8. Download and assert exact byte equality
    const downloadPromise = page.waitForEvent("download");
    const downloadBtn = page.locator('button[aria-label="Download"]').first();
    await downloadBtn.click();
    const download = await downloadPromise;

    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    if (downloadPath) {
      const downloadedBytes = fs.readFileSync(downloadPath);
      const fixtureBytes = fs.readFileSync(fixturePath);
      expect(downloadedBytes.equals(fixtureBytes)).toBe(true);
    }

    // Close dialog
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
  });
});
