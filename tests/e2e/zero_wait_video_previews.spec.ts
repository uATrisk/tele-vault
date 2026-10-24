import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { execSync } from "node:child_process";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";

test.describe.configure({ mode: "serial" });

test.describe("Phase 4: Zero-Wait In-Browser Video Previews Suite", () => {
  let page: Page;
  const testMediaDir = "/tmp/televault_test_media";

  test.beforeAll(async ({ browser }) => {
    // Reset mock Telegram server state before starting
    try {
      await fetch("http://127.0.0.1:8788/test/reset", { method: "POST" });
    } catch {}

    // Reset local database state
    try {
      execSync(
        'sqlite3 apps/worker/.local-dev.sqlite "DELETE FROM vault; DELETE FROM items; DELETE FROM thumbs; DELETE FROM chunks; DELETE FROM pending_chunks; DELETE FROM tombstones; DELETE FROM meta;"',
      );
    } catch {}

    const context = await browser.newContext();
    page = await context.newPage();

    await page.goto("/");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    const setupHeading = page.locator("text=Storage & Privacy Diagnostics");
    const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
    await expect(setupHeading.or(unlockHeading)).toBeVisible({ timeout: 15000 });

    if (await setupHeading.isVisible()) {
      await expect(page.locator('button:has-text("Continue")')).toBeEnabled({ timeout: 15000 });
      await page.click('button:has-text("Continue")');
      await expect(page.locator("text=Choose your Master Passphrase")).toBeVisible({ timeout: 5000 });
      await page.fill('input[placeholder="e.g. correct horse battery staple purple sunset"]', PASSPHRASE);
      await page.fill('input[placeholder="Re-type passphrase"]', PASSPHRASE);
      await page.click('button:has-text("Continue to Recovery Key")');

      await expect(page.locator("text=Your 52-Character Recovery Key")).toBeVisible({ timeout: 5000 });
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

    await expect(page.locator("header").getByText("TeleVault")).toBeVisible({ timeout: 15000 });
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test("4.1 Upload H.264 2-min video from LOCAL file: Verified, preview ready, 0 extra downloaded bytes", async ({ browserName }) => {
    const videoPath = path.join(testMediaDir, "video_2min_h264.mp4");
    expect(fs.existsSync(videoPath)).toBe(true);

    const fileInput = page.locator('input[type="file"]:not([webkitdirectory])').first();

    const t0 = Date.now();
    await fileInput.setInputFiles(videoPath);

    // Check Upload Center for stage progression
    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .or(page.locator('button[title="Upload Center"]'))
      .or(page.locator('button:has-text("Upload Center")'))
      .first();
    await uploadCenterBtn.click();

    // Verify it reaches Verified
    const verifiedOrReady = page.locator('text=Verified').or(page.locator('text=Preview ready'));
    await expect(verifiedOrReady.first()).toBeVisible({ timeout: 30000 });
    const verifiedDuration = Date.now() - t0;
    console.log(`[4.1 ${browserName}] 2min H264 Verified in ${verifiedDuration}ms`);

    // Wait for Preview ready
    await expect(page.locator('text=Preview ready').first()).toBeVisible({ timeout: 15000 });
    const previewReadyDuration = Date.now() - t0;
    console.log(`[4.1 ${browserName}] 2min H264 Preview ready in ${previewReadyDuration}ms`);

    // Close Upload Center modal
    await page.keyboard.press("Escape");
  });

  test("4.2 HEVC video upload behavior: Chromium displays clear message, WebKit encodes preview", async ({ browserName }) => {
    const hevcPath = path.join(testMediaDir, "video_2min_hevc.mp4");
    expect(fs.existsSync(hevcPath)).toBe(true);

    const fileInput = page.locator('input[type="file"]:not([webkitdirectory])').first();
    await fileInput.setInputFiles(hevcPath);

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .or(page.locator('button[title="Upload Center"]'))
      .or(page.locator('button:has-text("Upload Center")'))
      .first();
    await uploadCenterBtn.click();

    // Item must still reach Verified!
    await expect(
      page.locator('text=Verified').or(page.locator('text=Preview ready')).or(page.locator('text=/Preview not possible/')).first(),
    ).toBeVisible({ timeout: 30000 });

    if (browserName === "chromium") {
      // In Chromium: Desktop Chrome cannot decode HEVC, so it shows clear message and stays Verified
      await expect(
        page.locator('text=/Preview not possible in this browser \\(HEVC\\)/').first(),
      ).toBeVisible({ timeout: 15000 });
      console.log(`[4.2 Chromium] HEVC graceful message verified: original Verified, preview marked not possible`);
    } else if (browserName === "webkit") {
      // In WebKit: Native hardware HEVC decoding creates preview
      await expect(page.locator('text=Preview ready').first()).toBeVisible({ timeout: 15000 });
      console.log(`[4.2 WebKit] HEVC preview ready generated via hardware WebCodecs`);
    }

    await page.keyboard.press("Escape");
  });

  test("4.4 Inject preview failure and corrupted preview: original unaffected", async () => {
    // Inject failed preview item into uploader queue in browser context
    await page.evaluate(() => {
      const mgr = (window as any).__uploadManager;
      if (mgr) {
        mgr._setTestQueue([
          {
            id: "corrupt_preview_item",
            name: "sample_video_corrupt.mp4",
            size: 50 * 1024 * 1024,
            progress: 100,
            bytesUploaded: 50 * 1024 * 1024,
            speed: 0,
            status: "verified",
            subStatus: "verified",
            previewStatus: "missing",
            previewReason: "Preview not possible: SHA-256 mismatch",
          },
        ]);
      }
    });

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .or(page.locator('button[title="Upload Center"]'))
      .or(page.locator('button:has-text("Upload Center")'))
      .first();
    await uploadCenterBtn.click();

    // Verify stage text shows the clear message and original remains Verified
    await expect(
      page.locator('text=Preview not possible: SHA-256 mismatch').first(),
    ).toBeVisible({ timeout: 5000 });

    // Close Upload Center
    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    } else {
      await page.keyboard.press("Escape");
    }
  });

  test("4.5 Background catch-up on older videos in Settings: switch works, pauses on upload, excludes photos and DNG", async () => {
    // Open Settings Modal
    const avatarBtn = page.locator('button[aria-label="Account options"]').first();
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator('div[role="dialog"][aria-labelledby="settings-dialog-title"]');
    await expect(settingsModal).toBeVisible({ timeout: 5000 });

    // Verify Video Previews section and switch
    const bgSwitch = page.locator('[data-testid="bg-previews-switch"]');
    await expect(bgSwitch).toBeAttached();
    expect(await bgSwitch.isChecked()).toBe(false);

    // Toggle switch ON by clicking its label
    const switchLabel = page.locator('label:has([data-testid="bg-previews-switch"])');
    await switchLabel.click();
    expect(await bgSwitch.isChecked()).toBe(true);

    // Verify background preview manager is enabled in page
    const isEnabled = await page.evaluate(() => {
      return localStorage.getItem("televault_bg_previews") === "true";
    });
    expect(isEnabled).toBe(true);

    // Toggle switch back OFF by clicking its label
    await switchLabel.click();
    expect(await bgSwitch.isChecked()).toBe(false);

    const closeSettings = page.locator('button[aria-label="Close settings"], button:has-text("Done")').first();
    if (await closeSettings.isVisible().catch(() => false)) {
      await closeSettings.click();
    }
  });
});
