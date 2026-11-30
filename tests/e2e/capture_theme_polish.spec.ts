import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const TARGET_DIR = path.resolve(process.cwd(), "docs/screenshots/theme_polish");

async function unlockVault(page: Page) {
  await page.goto("/");
  const tokenInput = page.locator('input[placeholder*="access password"]');
  const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
  const setupHeading = page.locator("text=Storage & Privacy Diagnostics");
  const mainHeader = page
    .locator('button[aria-label="Account options"]')
    .first();

  const firstScreen = await Promise.race([
    tokenInput
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "login")
      .catch(() => null),
    unlockHeading
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "unlock")
      .catch(() => null),
    setupHeading
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "setup")
      .catch(() => null),
    mainHeader
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "main")
      .catch(() => null),
  ]);

  if (firstScreen === "login") {
    await tokenInput.fill(ACCESS_TOKEN);
    await page.click('button[type="submit"]');
    const nextScreen = await Promise.race([
      unlockHeading
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "unlock")
        .catch(() => null),
      setupHeading
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "setup")
        .catch(() => null),
      mainHeader
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "main")
        .catch(() => null),
    ]);
    if (nextScreen === "unlock") {
      await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
      await page.click('button[type="submit"]');
    }
  } else if (firstScreen === "unlock") {
    await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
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

test.describe.serial("Capture Unified Theme Screens Suite", () => {
  test.beforeAll(() => {
    fs.mkdirSync(TARGET_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop Unified Theme Screens (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Main Drive screen (Desktop)
      await page.screenshot({
        path: path.join(TARGET_DIR, `01_main_drive_desktop_${mode}.png`),
      });

      // 2. Profile Menu with Unified Theme & Light-blue Avatar
      const profileBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await profileBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(TARGET_DIR, `02_profile_menu_desktop_${mode}.png`),
      });

      // 3. Settings Modal showing Sidebar Storage Bar and Unfinished Uploads basic setting
      const settingsOption = page
        .locator('[role="menuitem"]:has-text("Settings")')
        .first();
      await settingsOption.click({ force: true });
      await page.waitForTimeout(600);
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();
      await page.screenshot({
        path: path.join(TARGET_DIR, `03_settings_modal_desktop_${mode}.png`),
      });

      // Close settings modal
      const closeSettingsBtn = settingsModal
        .locator('button:has-text("Done"), button[aria-label="Close settings"]')
        .first();
      await closeSettingsBtn.click({ force: true });
      await expect(settingsModal).not.toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(400);

      // 4. Upload Center Modal
      const uploadCenterBtn = page
        .locator('button[title*="Upload Center"]')
        .first();
      if (await uploadCenterBtn.isVisible().catch(() => false)) {
        await uploadCenterBtn.click();
        await page.waitForTimeout(500);
        await page.screenshot({
          path: path.join(TARGET_DIR, `04_upload_center_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }

      // 5. Calm Delete Forever Dialog
      const newBtn = page.getByRole("button", { name: "New" }).first();
      if (await newBtn.isVisible().catch(() => false)) {
        await newBtn.click();
        await page.waitForTimeout(300);
        await page
          .locator('[role="menuitem"]:has-text("New folder")')
          .first()
          .click({ force: true });
        const folderInput = page
          .locator('input[placeholder="Folder name"]')
          .first();
        if (await folderInput.isVisible({ timeout: 3000 }).catch(() => false)) {
          await folderInput.fill(`ThemeTest_${mode}`);
          await page.click('button:has-text("Create")');
          await page.waitForTimeout(800);

          // Move to trash
          const createdFolder = page
            .locator(`[data-filename="ThemeTest_${mode}"]`)
            .first();
          if (await createdFolder.isVisible().catch(() => false)) {
            await createdFolder.click();
            await page.keyboard.press("Delete");
            await page.waitForTimeout(800);
          }
        }
      }

      // Go to Trash view
      const trashNavLink = page.getByRole("button", { name: "Trash" }).first();
      await trashNavLink.click({ force: true });
      await page.waitForTimeout(600);

      // Check for Empty Trash button on banner
      const emptyTrashBtn = page
        .locator('button:has-text("Empty trash")')
        .first();
      if (await emptyTrashBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await emptyTrashBtn.click({ force: true });
        await page.waitForTimeout(400);
        const emptyModal = page.locator('[role="dialog"]').last();
        if (await emptyModal.isVisible().catch(() => false)) {
          await page.screenshot({
            path: path.join(
              TARGET_DIR,
              `05_empty_trash_dialog_desktop_${mode}.png`,
            ),
          });
          const cancelBtn = emptyModal
            .locator('button:has-text("Cancel")')
            .first();
          await cancelBtn.click({ force: true });
          await page.waitForTimeout(300);
        }
      }
    });

    test(`Mobile Unified Theme Screens (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 }, // iPhone 12/13/14 size
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Mobile Drive Main View
      await page.screenshot({
        path: path.join(TARGET_DIR, `06_main_drive_mobile_${mode}.png`),
      });

      // 2. Mobile Profile Menu
      const profileBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await profileBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(TARGET_DIR, `07_profile_menu_mobile_${mode}.png`),
      });

      // 3. Mobile Settings Modal
      const settingsOption = page
        .locator('[role="menuitem"]:has-text("Settings")')
        .first();
      await settingsOption.click({ force: true });
      await page.waitForTimeout(600);
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();
      await page.screenshot({
        path: path.join(TARGET_DIR, `08_settings_modal_mobile_${mode}.png`),
      });
    });
  }
});
