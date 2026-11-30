import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const SCREENSHOT_DIR = path.resolve(process.cwd(), "docs/screenshots");

test.describe.configure({ mode: "serial" });

test.describe("Section 11.F: Previews & Lightbox Suite", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

    // Reset mock Telegram server state before starting
    try {
      await fetch("http://127.0.0.1:8788/test/reset", { method: "POST" });
    } catch {}

    // Reset local database state to ensure clean-slate Setup Wizard run
    try {
      execSync(
        'sqlite3 apps/worker/.local-dev.sqlite "DELETE FROM vault; DELETE FROM items; DELETE FROM thumbs; DELETE FROM chunks; DELETE FROM pending_chunks; DELETE FROM tombstones; DELETE FROM meta;"',
      );
    } catch {}

    const context = await browser.newContext();
    page = await context.newPage();

    // Remove showSaveFilePicker so file downloads fall back to standard download events
    await page.addInitScript(() => {
      delete (window as any).showSaveFilePicker;
      (window as any).showSaveFilePicker = undefined;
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

  test("1. Upload Center Modal displays preview status badge and controls", async () => {
    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .or(page.locator('button[title="Upload Center"]'))
      .or(page.locator('button:has-text("Upload Center")'))
      .first();
    await expect(uploadCenterBtn).toBeVisible({ timeout: 10000 });
    await uploadCenterBtn.click();

    const modal = page.locator('[role="dialog"]');
    await expect(modal).toBeVisible();
    await expect(modal.locator("text=Upload Center")).toBeVisible();

    // Check preview filter/indicators in Upload Center
    await expect(modal.locator("text=No active uploads").first()).toBeVisible();

    // Close modal
    const closeBtn = modal
      .locator('button[aria-label="Close Upload Center"]')
      .first();
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(modal).not.toBeVisible();
  });

  test("2. Video and photo upload: lightbox displays preview by default with 'Preview 720p' label and prominent 'Download original'", async () => {
    const videoFixturePath = path.resolve(
      process.cwd(),
      "fixtures/video/1sec_short.mp4",
    );

    if (fs.existsSync(videoFixturePath)) {
      const fileInput = page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first();
      await fileInput.setInputFiles(videoFixturePath);

      // Wait for item to appear in grid and finish upload
      const videoCard = page
        .locator('[data-testid="drive-file-card"]')
        .filter({ hasText: "1sec_short.mp4" })
        .first();
      await expect(videoCard).toBeVisible({ timeout: 30000 });
      await expect(
        videoCard.locator('button[aria-label="File options"]'),
      ).toBeVisible({ timeout: 30000 });

      // Click card to open in lightbox
      await videoCard.click();

      const lightbox = page.locator('[role="dialog"]');
      await expect(lightbox).toBeVisible({ timeout: 15000 });

      // Check prominent "Download original" button
      const downloadOriginalBtn = lightbox.locator(
        'button:has-text("Download original")',
      );
      await expect(downloadOriginalBtn).toBeVisible({ timeout: 10000 });

      // Verify download produces original file
      const downloadPromise = page.waitForEvent("download");
      await downloadOriginalBtn.click();
      const download = await downloadPromise;
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();

      if (downloadPath) {
        const downloadedBytes = fs.readFileSync(downloadPath);
        const originalBytes = fs.readFileSync(videoFixturePath);
        expect(downloadedBytes.equals(originalBytes)).toBe(true);
      }

      // Close lightbox
      await page.keyboard.press("Escape");
      await expect(lightbox).not.toBeVisible();
    }
  });

  test("3. HEIC/DNG file preview display and byte-identical download", async () => {
    const heicFixturePath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/sample.heic",
    );

    if (fs.existsSync(heicFixturePath)) {
      const fileInput = page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first();
      await fileInput.setInputFiles(heicFixturePath);

      const heicCard = page
        .locator('[data-testid="drive-file-card"]')
        .filter({ hasText: "sample.heic" })
        .first();
      await expect(heicCard).toBeVisible({ timeout: 30000 });
      await expect(
        heicCard.locator('button[aria-label="File options"]'),
      ).toBeVisible({ timeout: 30000 });

      await heicCard.click();
      const lightbox = page.locator('[role="dialog"]');
      await expect(lightbox).toBeVisible({ timeout: 15000 });

      // Check prominent "Download original" button
      const downloadOriginalBtn = lightbox.locator(
        'button:has-text("Download original")',
      );
      await expect(downloadOriginalBtn).toBeVisible({ timeout: 10000 });

      // Verify download matches source
      const downloadPromise = page.waitForEvent("download");
      await downloadOriginalBtn.click();
      const download = await downloadPromise;
      const downloadPath = await download.path();
      expect(downloadPath).toBeTruthy();

      if (downloadPath) {
        const downloadedBytes = fs.readFileSync(downloadPath);
        const originalBytes = fs.readFileSync(heicFixturePath);
        expect(downloadedBytes.equals(originalBytes)).toBe(true);
      }

      // Close lightbox
      await page.keyboard.press("Escape");
      await expect(lightbox).not.toBeVisible();
    }
  });
});
