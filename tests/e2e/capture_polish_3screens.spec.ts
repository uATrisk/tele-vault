import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const TARGET_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/polish_3screens",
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

test.describe.serial("Capture Polish 3 Screens Suite", () => {
  test.beforeAll(() => {
    fs.mkdirSync(TARGET_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop Polish Screens (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Profile Menu Screenshot
      const profileBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await profileBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(TARGET_DIR, `profile_menu_desktop_${mode}.png`),
      });

      // 2. Settings Storage Summary & Help/About Screenshot
      const settingsOption = page
        .locator('[role="menuitem"]:has-text("Settings")')
        .first();
      await settingsOption.click({ force: true });
      await page.waitForTimeout(500);
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();
      await page.screenshot({
        path: path.join(TARGET_DIR, `settings_storage_desktop_${mode}.png`),
      });

      // Close settings modal
      const closeSettingsBtn = settingsModal
        .locator('button[aria-label="Close settings"], button:has-text("Done")')
        .first();
      if (await closeSettingsBtn.isVisible().catch(() => false)) {
        await closeSettingsBtn.click({ force: true });
      } else {
        await page.keyboard.press("Escape");
      }
      await expect(settingsModal).not.toBeVisible({ timeout: 5000 });
      await page.waitForTimeout(400);

      // 3. Create a folder and move it to Trash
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
          await folderInput.fill(`TrashFolder_${mode}`);
          await page.click('button:has-text("Create")');
          await page.waitForTimeout(800);
          const createdFolder = page
            .locator(`[data-filename="TrashFolder_${mode}"]`)
            .first();
          if (await createdFolder.isVisible().catch(() => false)) {
            await createdFolder.click();
            await page.keyboard.press("Delete");
            await page.waitForTimeout(800);
          }
        }
      }

      // Navigate to Trash
      const trashNavLink = page.getByRole("button", { name: "Trash" }).first();
      await trashNavLink.click({ force: true });
      await page.waitForTimeout(600);

      // 4. Trash Banner Button Screenshot
      const emptyTrashBtn = page
        .locator('button:has-text("Empty trash")')
        .first();
      if (await emptyTrashBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await page.screenshot({
          path: path.join(
            TARGET_DIR,
            `trash_banner_button_desktop_${mode}.png`,
          ),
        });

        // 5. Empty Trash Dialog Screenshot
        await emptyTrashBtn.click({ force: true });
        await page.waitForTimeout(400);
        const emptyModal = page.locator('[role="dialog"]').last();
        await expect(emptyModal).toBeVisible();
        await page.screenshot({
          path: path.join(TARGET_DIR, `empty_trash_dialog_desktop_${mode}.png`),
        });
        const cancelBtn = emptyModal
          .locator('button:has-text("Cancel")')
          .first();
        await cancelBtn.click({ force: true });
        await page.waitForTimeout(300);
      }

      // 6. Delete Permanently Dialog Screenshot
      const trashedFolder = page
        .locator(`[data-filename="TrashFolder_${mode}"]`)
        .first();
      if (await trashedFolder.isVisible({ timeout: 3000 }).catch(() => false)) {
        const itemMenuBtn = trashedFolder
          .locator('button[aria-label="Folder options"]')
          .first();
        await itemMenuBtn.click();
        await page.waitForTimeout(400);
        const delOption = page
          .locator('button[role="menuitem"]:has-text("Delete permanently")')
          .first();
        if (await delOption.isVisible().catch(() => false)) {
          await delOption.dispatchEvent("click");
          await page.waitForTimeout(500);
          const delModal = page.locator('[role="dialog"]').last();
          if (await delModal.isVisible().catch(() => false)) {
            await page.screenshot({
              path: path.join(
                TARGET_DIR,
                `folder_delete_dialog_desktop_${mode}.png`,
              ),
            });
            const cancelDelBtn = delModal
              .locator('button:has-text("Cancel")')
              .first();
            await cancelDelBtn.click();
            await page.waitForTimeout(300);
          }
        }
      }

      await context.close();
    });

    test(`Mobile Polish Screens (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // 1. Mobile Profile Menu (Bottom Sheet)
      const profileBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await profileBtn.click();
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(TARGET_DIR, `profile_menu_mobile_${mode}.png`),
      });

      // 2. Mobile Settings Storage Summary
      const settingsOption = page
        .locator(
          'button:has-text("Settings"), [role="menuitem"]:has-text("Settings")',
        )
        .first();
      await settingsOption.click({ force: true });
      await page.waitForTimeout(500);
      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();
      await page.screenshot({
        path: path.join(TARGET_DIR, `settings_storage_mobile_${mode}.png`),
      });

      const closeSettingsBtn = settingsModal
        .locator('button[aria-label="Close settings"], button:has-text("Done")')
        .first();
      if (await closeSettingsBtn.isVisible().catch(() => false)) {
        await closeSettingsBtn.click({ force: true });
      } else {
        await page.keyboard.press("Escape");
      }
      await page.waitForTimeout(300);

      // 3. Mobile Trash Banner & Dialog
      const mobileTrashNav = page
        .locator('nav[aria-label="Mobile navigation"] button:has-text("Trash")')
        .first();
      await mobileTrashNav.click({ force: true });
      await page.waitForTimeout(600);

      const emptyTrashBtn = page
        .locator('button:has-text("Empty trash")')
        .first();
      if (await emptyTrashBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await page.screenshot({
          path: path.join(TARGET_DIR, `trash_banner_button_mobile_${mode}.png`),
        });
        await emptyTrashBtn.click({ force: true });
        await page.waitForTimeout(400);
        await page.screenshot({
          path: path.join(TARGET_DIR, `empty_trash_dialog_mobile_${mode}.png`),
        });
        const cancelBtn = page
          .locator('[role="dialog"]')
          .last()
          .locator('button:has-text("Cancel")')
          .first();
        await cancelBtn.click({ force: true });
        await page.waitForTimeout(300);
      }

      // Folder delete dialog on mobile
      const itemMenuBtn = page
        .locator(
          'button[aria-label="File options"], button[aria-label="Folder options"]',
        )
        .first();
      if (await itemMenuBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await itemMenuBtn.click({ force: true });
        await page.waitForTimeout(400);
        const delOption = page
          .locator(
            'button:has-text("Delete permanently"), [role="menuitem"]:has-text("Delete permanently")',
          )
          .first();
        if (await delOption.isVisible().catch(() => false)) {
          await delOption.dispatchEvent("click");
          await page.waitForTimeout(500);
          await page.screenshot({
            path: path.join(
              TARGET_DIR,
              `folder_delete_dialog_mobile_${mode}.png`,
            ),
          });
        }
      }

      await context.close();
    });
  }
});
