import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const AFTER_DIR = path.resolve(process.cwd(), "docs/screenshots/menus/after");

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

test.describe.serial("Capture AFTER Screenshots (Part A)", () => {
  test.beforeAll(() => {
    fs.mkdirSync(AFTER_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop Menus After (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. New Menu
      const newBtn = page.getByRole("button", { name: "New" }).first();
      await newBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(AFTER_DIR, `new_menu_desktop_${mode}.png`),
      });

      // Create folder "Projects" if needed
      await page.click('button[role="menuitem"]:has-text("New folder")');
      const folderInput = page
        .locator('input[placeholder="Folder name"]')
        .first();
      if (await folderInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await folderInput.fill("Projects");
        await page.click('button:has-text("Create")');
        await page.waitForTimeout(500);
      }

      // Upload vacation-photo.jpg if not present
      const fileCard = page.locator('[data-testid="drive-file-card"]').first();
      if (!(await fileCard.isVisible().catch(() => false))) {
        const fileInput = page
          .locator('input[type="file"]:not([webkitdirectory])')
          .first();
        await fileInput.setInputFiles(
          path.resolve(process.cwd(), "tests/e2e/fixtures/vacation-photo.jpg"),
        );
        await page.waitForTimeout(1500);
      }

      // 2. Folder Menu
      const folderCard = page
        .locator('[data-filename="Projects"], [data-filename="Vacation"]')
        .first();
      if (await folderCard.isVisible().catch(() => false)) {
        const folderMenuBtn = folderCard.locator(
          'button[aria-label="Folder options"]',
        );
        await folderMenuBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `folder_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 3. File Menu
      if (await fileCard.isVisible().catch(() => false)) {
        const fileMenuBtn = fileCard.locator(
          'button[aria-label="File options"]',
        );
        await fileMenuBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `file_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 4. Type Filter Dropdown
      const typeChip = page.locator('button:has-text("Type")').first();
      if (await typeChip.isVisible().catch(() => false)) {
        await typeChip.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `type_filter_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 5. Modified Filter Dropdown
      const modChip = page.locator('button:has-text("Modified")').first();
      if (await modChip.isVisible().catch(() => false)) {
        await modChip.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `mod_filter_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      // 6. Account Profile Popover
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(AFTER_DIR, `profile_menu_desktop_${mode}.png`),
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);

      // 7. Trash item menu
      const trashNav = page.locator('button:has-text("Trash")').first();
      await trashNav.click();
      await page.waitForTimeout(600);

      const trashedItem = page
        .locator('[data-testid="drive-file-card"], [data-filename]')
        .first();
      if (await trashedItem.isVisible().catch(() => false)) {
        const trashMenuBtn = trashedItem
          .locator(
            'button[aria-label="File options"], button[aria-label="Folder options"]',
          )
          .first();
        await trashMenuBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `trash_menu_desktop_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(200);
      }

      await context.close();
    });

    test(`Mobile Menus After (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Mobile Account Profile Bottom Sheet
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(AFTER_DIR, `profile_menu_mobile_${mode}.png`),
      });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);

      // 2. Mobile Filter Bottom Sheet
      const typeChip = page.locator('button:has-text("Type")').first();
      if (await typeChip.isVisible().catch(() => false)) {
        await typeChip.click();
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `type_filter_mobile_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }

      // 3. Mobile File / Folder Bottom Sheet Menu
      // Go to My Drive
      const driveNav = page
        .locator(
          'nav[aria-label="Mobile navigation"] button:has-text("Files"), nav[aria-label="Mobile navigation"] button:has-text("Drive")',
        )
        .first();
      if (await driveNav.isVisible().catch(() => false)) {
        await driveNav.click();
        await page.waitForTimeout(500);
      }

      const fileCard = page.locator('[data-testid="drive-file-card"]').first();
      if (await fileCard.isVisible().catch(() => false)) {
        const fileMenuBtn = fileCard.locator(
          'button[aria-label="File options"]',
        );
        await fileMenuBtn.click({ force: true });
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(AFTER_DIR, `file_menu_mobile_${mode}.png`),
        });
        await page.keyboard.press("Escape");
        await page.waitForTimeout(300);
      }

      // 4. Mobile Trash Bottom Sheet Menu
      const trashBtn = page.locator('button:has-text("Trash")').first();
      if (await trashBtn.isVisible().catch(() => false)) {
        await trashBtn.click({ force: true });
        await page.waitForTimeout(500);
        const trashedItem = page
          .locator('[data-testid="drive-file-card"]')
          .first();
        if (await trashedItem.isVisible().catch(() => false)) {
          const trashMenuBtn = trashedItem.locator(
            'button[aria-label="File options"]',
          );
          await trashMenuBtn.click({ force: true });
          await page.waitForTimeout(400);
          await page.screenshot({
            path: path.join(AFTER_DIR, `trash_menu_mobile_${mode}.png`),
          });
          await page.keyboard.press("Escape");
        }
      }

      await context.close();
    });
  }
});
