import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const BEFORE_DIR = path.resolve(process.cwd(), "docs/screenshots/menus/before");
const SETTINGS_BEFORE_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/settings/before",
);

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

test.describe.serial("Capture BEFORE Screenshots", () => {
  test.beforeAll(() => {
    fs.mkdirSync(BEFORE_DIR, { recursive: true });
    fs.mkdirSync(SETTINGS_BEFORE_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop Menus Before (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // Click New button
      const newBtn = page.getByRole("button", { name: "New" }).first();
      await newBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(BEFORE_DIR, `new_menu_desktop_${mode}.png`),
      });

      // Click New folder
      await page.click('button[role="menuitem"]:has-text("New folder")');
      const folderInput = page
        .locator('input[placeholder="Folder name"]')
        .first();
      await expect(folderInput).toBeVisible({ timeout: 5000 });
      await folderInput.fill("Vacation");
      await page.click('button:has-text("Create")');
      await page.waitForTimeout(600);

      // Upload vacation-photo.jpg
      const fileInput = page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first();
      await fileInput.setInputFiles(
        path.resolve(process.cwd(), "tests/e2e/fixtures/vacation-photo.jpg"),
      );
      await page.waitForTimeout(1500);

      // 1. Folder Menu
      const folderCard = page.locator('[data-filename="Vacation"]').first();
      if (await folderCard.isVisible().catch(() => false)) {
        const folderMenuBtn = folderCard.locator(
          'button[aria-label="Folder options"]',
        );
        await folderMenuBtn.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `folder_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 2. File Menu
      const fileCard = page.locator('[data-testid="drive-file-card"]').first();
      if (await fileCard.isVisible().catch(() => false)) {
        const fileMenuBtn = fileCard.locator(
          'button[aria-label="File options"]',
        );
        await fileMenuBtn.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `file_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 3. Type Filter Dropdown
      const typeChip = page.locator('button:has-text("Type")').first();
      if (await typeChip.isVisible().catch(() => false)) {
        await typeChip.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `type_filter_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 4. Modified Filter Dropdown
      const modChip = page.locator('button:has-text("Modified")').first();
      if (await modChip.isVisible().catch(() => false)) {
        await modChip.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `mod_filter_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 5. Account Profile Menu
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(300);
      await page.screenshot({
        path: path.join(BEFORE_DIR, `profile_menu_desktop_${mode}.png`),
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);

      // 6. Settings Modal Main Page
      await accountBtn.click();
      await page.waitForTimeout(300);
      await page.click('button[role="menuitem"]:has-text("Settings")');
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SETTINGS_BEFORE_DIR,
          `settings_main_desktop_${mode}.png`,
        ),
      });

      // Click "Storage & Backup" or "Telegram Health"
      const storageTab = page.locator('button:has-text("Storage & Backup")');
      if (await storageTab.isVisible().catch(() => false)) {
        await storageTab.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(
            SETTINGS_BEFORE_DIR,
            `settings_storage_desktop_${mode}.png`,
          ),
        });
      }

      const wipeTab = page.locator(
        'button:has-text("Before resetting your phone")',
      );
      if (await wipeTab.isVisible().catch(() => false)) {
        await wipeTab.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(
            SETTINGS_BEFORE_DIR,
            `settings_wipe_desktop_${mode}.png`,
          ),
        });
      }

      const closeSettings = page
        .locator('button[aria-label="Close settings"], button:has-text("Done")')
        .first();
      if (await closeSettings.isVisible().catch(() => false)) {
        await closeSettings.click();
        await page.waitForTimeout(400);
      }

      // 7. Trash item menu
      // Move a file or folder to trash
      if (await fileCard.isVisible().catch(() => false)) {
        const fileMenuBtn = fileCard.locator(
          'button[aria-label="File options"]',
        );
        await fileMenuBtn.click();
        await page.waitForTimeout(300);
        await page.click('button[role="menuitem"]:has-text("Move to trash")');
        await page.waitForTimeout(600);
      }

      // Navigate to Trash
      const trashNav = page.locator('button:has-text("Trash")').first();
      await trashNav.click();
      await page.waitForTimeout(600);

      const trashedItem = page
        .locator('[data-testid="drive-file-card"]')
        .first();
      if (await trashedItem.isVisible().catch(() => false)) {
        const trashMenuBtn = trashedItem.locator(
          'button[aria-label="File options"]',
        );
        await trashMenuBtn.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `trash_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      await context.close();
    });

    test(`Mobile Menus Before (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Mobile Account Profile Menu
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(300);
      await page.screenshot({
        path: path.join(BEFORE_DIR, `profile_menu_mobile_${mode}.png`),
      });

      // 2. Mobile Settings Modal
      await page.click('button[role="menuitem"]:has-text("Settings")');
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(
          SETTINGS_BEFORE_DIR,
          `settings_main_mobile_${mode}.png`,
        ),
      });
      const closeSettings = page
        .locator('button[aria-label="Close settings"], button:has-text("Done")')
        .first();
      if (await closeSettings.isVisible().catch(() => false)) {
        await closeSettings.click();
        await page.waitForTimeout(400);
      }

      // 3. Mobile Filter Chips
      const typeChip = page.locator('button:has-text("Type")').first();
      if (await typeChip.isVisible().catch(() => false)) {
        await typeChip.click();
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `type_filter_mobile_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 4. Mobile Drawer New Menu
      const menuBtn = page
        .locator('button[aria-label="Navigation menu"]')
        .first();
      if (await menuBtn.isVisible().catch(() => false)) {
        await menuBtn.click();
        await page.waitForTimeout(400);
        const drawerNewBtn = page
          .locator(
            'aside button:has-text("New"), [role="dialog"] button:has-text("New")',
          )
          .first();
        if (await drawerNewBtn.isVisible().catch(() => false)) {
          await drawerNewBtn.click();
          await page.waitForTimeout(300);
          await page.screenshot({
            path: path.join(BEFORE_DIR, `new_menu_mobile_${mode}.png`),
          });
        }
        const closeDrawer = page
          .locator('button[aria-label="Close menu"]')
          .first();
        if (await closeDrawer.isVisible().catch(() => false)) {
          await closeDrawer.click();
        } else {
          await page.keyboard.press("Escape");
        }
        await page.waitForTimeout(300);
      }

      // 5. Mobile File / Folder / Trash Menu
      const fileCard = page.locator('[data-testid="drive-file-card"]').first();
      if (await fileCard.isVisible().catch(() => false)) {
        const fileMenuBtn = fileCard.locator(
          'button[aria-label="File options"]',
        );
        await fileMenuBtn.click({ force: true });
        await page.waitForTimeout(300);
        await page.screenshot({
          path: path.join(BEFORE_DIR, `file_menu_mobile_${mode}.png`),
        });
        await page.keyboard.press("Escape");
      }

      await context.close();
    });
  }
});
