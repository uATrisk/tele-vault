import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const SCREENSHOT_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/minimal_ui",
);

async function ensureUnlocked(page: Page) {
  await page.goto("/");

  const tokenInput = page.locator('input[placeholder*="access password"]');
  const setupHeading = page.locator("text=Storage & Privacy Diagnostics");
  const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
  const mainHeader = page
    .locator('button[aria-label="Account options"]')
    .first();

  const firstScreen = await Promise.race([
    tokenInput
      .waitFor({ state: "visible", timeout: 15000 })
      .then(() => "login")
      .catch(() => null),
    setupHeading
      .waitFor({ state: "visible", timeout: 15000 })
      .then(() => "setup")
      .catch(() => null),
    unlockHeading
      .waitFor({ state: "visible", timeout: 15000 })
      .then(() => "unlock")
      .catch(() => null),
    mainHeader
      .waitFor({ state: "visible", timeout: 15000 })
      .then(() => "main")
      .catch(() => null),
  ]);

  if (firstScreen === "login") {
    await tokenInput.fill(ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    const nextScreen = await Promise.race([
      setupHeading
        .waitFor({ state: "visible", timeout: 15000 })
        .then(() => "setup")
        .catch(() => null),
      unlockHeading
        .waitFor({ state: "visible", timeout: 15000 })
        .then(() => "unlock")
        .catch(() => null),
      mainHeader
        .waitFor({ state: "visible", timeout: 15000 })
        .then(() => "main")
        .catch(() => null),
    ]);

    if (nextScreen === "setup") {
      await expect(page.locator('button:has-text("Continue")')).toBeEnabled({
        timeout: 15000,
      });
      await page.click('button:has-text("Continue")');
      await expect(
        page.locator("text=Choose your Master Passphrase"),
      ).toBeVisible({ timeout: 10000 });
      await page.fill(
        'input[placeholder="e.g. correct horse battery staple purple sunset"]',
        PASSPHRASE,
      );
      await page.fill('input[placeholder="Re-type passphrase"]', PASSPHRASE);
      await page.click('button:has-text("Continue to Recovery Key")');

      await expect(
        page.locator("text=Your 52-Character Recovery Key"),
      ).toBeVisible({ timeout: 10000 });
      const rkElement = page.locator(".font-mono.select-all");
      const recoveryKey = (await rkElement.textContent())?.trim() || "";
      const cleanRk = recoveryKey.replace(/[\s-]/g, "");
      const last8 = cleanRk.slice(-8);

      await page.fill('input[placeholder*="Last 8 chars"]', last8);
      await page.click('button:has-text("Initialize Vault")');
    } else if (nextScreen === "unlock") {
      await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
      await page.click('button[type="submit"]');
    }
  } else if (firstScreen === "unlock") {
    await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');
  }

  await expect(mainHeader).toBeVisible({ timeout: 15000 });
}

async function setTheme(page: Page, mode: "light" | "dark") {
  await page.evaluate((themeMode) => {
    localStorage.setItem("tv_theme", themeMode);
    document.documentElement.classList.toggle("dark", themeMode === "dark");
    document.documentElement.setAttribute("data-theme", themeMode);
  }, mode);
  await page.waitForTimeout(300);
}

test.describe("Minimal UI Redesign Screenshots Suite", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop View (${mode}) - Grid, Sidebar, Upload Center & Settings Wipe`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: mode,
      });
      const page = await context.newPage();

      await ensureUnlocked(page);
      await setTheme(page, mode);

      // 1. Main Grid Screenshot
      await page.waitForTimeout(500);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `grid_desktop_${mode}.png`),
        fullPage: false,
      });

      // 2. Sidebar Screenshot (clip left navigation sidebar)
      const sidebar = page.locator("aside").first();
      if (await sidebar.isVisible().catch(() => false)) {
        await sidebar.screenshot({
          path: path.join(SCREENSHOT_DIR, `sidebar_desktop_${mode}.png`),
        });
      }

      // 3. Upload Center Modal (Empty State)
      const uploadCenterBtn = page
        .locator(
          'button[aria-label="Upload Center"], button[title="Upload Center"]',
        )
        .first();
      await uploadCenterBtn.click();
      const modal = page.locator('[role="dialog"]').last();
      await expect(modal).toBeVisible();
      await expect(modal.locator("text=Upload Center")).toBeVisible();
      await page.waitForTimeout(400);

      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_empty_desktop_${mode}.png`,
        ),
      });

      // 4. Upload Center Modal (Uploading / Active State)
      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([
          {
            id: "upl_1",
            name: "IMG_20261017_140211.heic",
            size: 4200000,
            bytesUploaded: 2100000,
            progress: 50,
            status: "uploading",
            speed: 1250000,
            etaSeconds: 2,
          },
          {
            id: "upl_2",
            name: "IMG_20261017_140212.heic",
            size: 3800000,
            bytesUploaded: 3800000,
            progress: 100,
            status: "verified",
          },
          {
            id: "upl_3",
            name: "VID_20261017_140500.mov",
            size: 45000000,
            bytesUploaded: 0,
            progress: 0,
            status: "queued",
          },
        ]);
      });
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_active_desktop_${mode}.png`,
        ),
      });

      // 5. Upload Center Modal (With 1 Failure State)
      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([
          {
            id: "upl_failed",
            name: "DSC_0042.RAW",
            size: 24000000,
            bytesUploaded: 8000000,
            progress: 33,
            status: "failed",
            error: "Telegram API 502 Bad Gateway — retry available",
          },
          {
            id: "upl_ok",
            name: "DSC_0041.JPG",
            size: 5000000,
            bytesUploaded: 5000000,
            progress: 100,
            status: "verified",
          },
        ]);
      });
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_failed_desktop_${mode}.png`,
        ),
      });

      // Reset test queue
      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([]);
      });

      // Close Upload Center modal
      const closeUploadBtn = page.locator('button[aria-label="Close Upload Center"]').first();
      if (await closeUploadBtn.isVisible().catch(() => false)) {
        await closeUploadBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(300);

      // 6. Settings Modal > "Before resetting your phone"
      const avatarBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await avatarBtn.click();
      await page
        .locator('button[role="menuitem"]:has-text("Settings")')
        .click();
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();

      // Expand Advanced section to show "Before resetting your phone"
      const advancedBtn = settingsModal.locator('button:has-text("Advanced")').first();
      if (await advancedBtn.isVisible().catch(() => false)) {
        await advancedBtn.click();
      }
      await expect(
        settingsModal.locator("h3:has-text('Before resetting your phone')"),
      ).toBeVisible();
      await page.waitForTimeout(400);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `settings_wipe_desktop_${mode}.png`),
      });

      await page.keyboard.press("Escape");
      await context.close();
    });

    test(`Mobile View (${mode}) - Grid, Sidebar Drawer, Upload Center & Settings Wipe`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();

      await ensureUnlocked(page);
      await setTheme(page, mode);

      // 1. Mobile Main Grid
      await page.waitForTimeout(500);
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `grid_mobile_${mode}.png`),
      });

      // 2. Mobile Sidebar Drawer
      const menuBtn = page
        .locator('button[aria-label="Navigation menu"]')
        .first();
      if (await menuBtn.isVisible().catch(() => false)) {
        await menuBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `sidebar_mobile_${mode}.png`),
        });
        // Close drawer
        const closeMenuBtn = page.locator('button[aria-label="Close menu"]');
        if (await closeMenuBtn.isVisible().catch(() => false)) {
          await closeMenuBtn.click();
        } else {
          await page.keyboard.press("Escape");
        }
        await page.waitForTimeout(300);
      }

      // 3. Mobile Upload Center (Empty State)
      const avatarBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await avatarBtn.click();
      await page
        .locator('button[role="menuitem"]:has-text("Upload Center")')
        .click();
      const modal = page.locator('[role="dialog"]').last();
      await expect(modal).toBeVisible();
      await page.waitForTimeout(400);

      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_empty_mobile_${mode}.png`,
        ),
      });

      // 4. Mobile Upload Center (Active State)
      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([
          {
            id: "upl_1",
            name: "IMG_20261017_140211.heic",
            size: 4200000,
            bytesUploaded: 2100000,
            progress: 50,
            status: "uploading",
            speed: 1250000,
            etaSeconds: 2,
          },
          {
            id: "upl_2",
            name: "IMG_20261017_140212.heic",
            size: 3800000,
            bytesUploaded: 3800000,
            progress: 100,
            status: "verified",
          },
        ]);
      });
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_active_mobile_${mode}.png`,
        ),
      });

      // 5. Mobile Upload Center (Failed State)
      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([
          {
            id: "upl_failed",
            name: "DSC_0042.RAW",
            size: 24000000,
            bytesUploaded: 8000000,
            progress: 33,
            status: "failed",
            error: "Telegram API 502 Bad Gateway — retry available",
          },
        ]);
      });
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SCREENSHOT_DIR,
          `upload_center_failed_mobile_${mode}.png`,
        ),
      });

      await page.evaluate(() => {
        (window as any).__uploadManager?._setTestQueue([]);
      });
      const closeUploadBtn = page.locator('button[aria-label="Close Upload Center"]').first();
      if (await closeUploadBtn.isVisible().catch(() => false)) {
        await closeUploadBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(300);

      // 6. Mobile Settings > "Before resetting your phone"
      await avatarBtn.click();
      await page
        .locator('button[role="menuitem"]:has-text("Settings")')
        .click();
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();

      // Expand Advanced section to show "Before resetting your phone"
      const advancedBtn = settingsModal.locator('button:has-text("Advanced")').first();
      if (await advancedBtn.isVisible().catch(() => false)) {
        await advancedBtn.click();
      }
      await expect(
        settingsModal.locator("h3:has-text('Before resetting your phone')"),
      ).toBeVisible();
      await page.waitForTimeout(400);

      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `settings_wipe_mobile_${mode}.png`),
      });

      await page.keyboard.press("Escape");
      await context.close();
    });
  }
});
