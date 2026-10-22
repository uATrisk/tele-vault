import { test, expect, Page } from "@playwright/test";
import * as path from "node:path";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";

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
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "login")
      .catch(() => null),
    setupHeading
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "setup")
      .catch(() => null),
    unlockHeading
      .waitFor({ state: "visible", timeout: 10000 })
      .then(() => "unlock")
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
      setupHeading
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "setup")
        .catch(() => null),
      unlockHeading
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "unlock")
        .catch(() => null),
      mainHeader
        .waitFor({ state: "visible", timeout: 10000 })
        .then(() => "main")
        .catch(() => null),
    ]);

    if (nextScreen === "setup") {
      await page.fill('input[type="password"]', PASSPHRASE);
      await page.click('button:has-text("Create Vault & Keys")');
      await page.waitForSelector('nav[aria-label="Mobile navigation"]', {
        timeout: 20000,
      });
    } else if (nextScreen === "unlock") {
      await page.fill('input[type="password"]', PASSPHRASE);
      await page.click('button:has-text("Unlock Vault")');
      await page.waitForSelector('nav[aria-label="Mobile navigation"]', {
        timeout: 20000,
      });
    }
  } else if (firstScreen === "setup") {
    await page.fill('input[type="password"]', PASSPHRASE);
    await page.click('button:has-text("Create Vault & Keys")');
    await page.waitForSelector('nav[aria-label="Mobile navigation"]', {
      timeout: 20000,
    });
  } else if (firstScreen === "unlock") {
    await page.fill('input[type="password"]', PASSPHRASE);
    await page.click('button:has-text("Unlock Vault")');
    await page.waitForSelector('nav[aria-label="Mobile navigation"]', {
      timeout: 20000,
    });
  }
}

test.describe("Mobile Viewport & Touch Ergonomics E2E", () => {
  test("Mobile navigation, bottom sheet, touch folder navigation", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // 4. Verify Mobile Bottom Navigation Bar is visible
    const bottomNav = page.locator('nav[aria-label="Mobile navigation"]');
    await expect(bottomNav).toBeVisible();

    // Verify nav items
    await expect(bottomNav.locator("text=Files")).toBeVisible();
    await expect(bottomNav.locator("text=Photos")).toBeVisible();
    await expect(bottomNav.locator("text=Videos")).toBeVisible();
    await expect(bottomNav.locator("text=Recent")).toBeVisible();
    await expect(bottomNav.locator("text=Starred")).toBeVisible();
    await expect(bottomNav.locator("text=Trash")).toBeVisible();

    // 5. Tap "Starred" in bottom nav
    await bottomNav.locator("text=Starred").click();
    await expect(page.locator("h2")).toContainText("starred");
    const hasPhoto = await page
      .locator('main span[title*="vacation-photo"]')
      .count();
    if (hasPhoto > 0) {
      await expect(
        page.locator('main span[title*="vacation-photo"]').first(),
      ).toBeVisible();
    } else {
      await expect(page.locator("text=No starred items")).toBeVisible();
    }

    // Tap "Trash" in bottom nav
    await bottomNav.locator("text=Trash").click();
    await expect(page.locator("h2")).toContainText("trash");

    // 6. Tap "Files" to return to Drive
    await bottomNav.locator("text=Files").click();
    await expect(page.locator("main").getByText("My Drive")).toBeVisible();

    // 7. Verify Mobile Floating Action Button (FAB)
    const mobileFab = page.locator('button[aria-label="Create or upload"]');
    await expect(mobileFab).toBeVisible();

    // 8. Tap Mobile FAB -> Material 3 Bottom Sheet slides up
    await mobileFab.click();
    await expect(page.locator("h3:has-text('Create new')")).toBeVisible();
    const sheet = page
      .locator('div:has(> div > h3:has-text("Create new"))')
      .last();
    await expect(sheet.getByText("Upload files").first()).toBeVisible();
    await expect(sheet.getByText("Photos & Videos").first()).toBeVisible();
    await expect(sheet.getByText("New folder").first()).toBeVisible();
    await expect(sheet.getByText("Folder upload").first()).toBeVisible();

    // 9. Tap "New folder" in Bottom Sheet
    await sheet.locator('button:has-text("New folder")').click();
    await expect(page.locator("text=New Folder")).toBeVisible();

    // Create a new folder
    const folderName = `Mobile Vault ${Date.now()}`;
    const folderInput = page.locator('input[placeholder="Folder name"]');
    await folderInput.fill(folderName);
    await page.click('button:has-text("Create")');

    // 10. Verify folder appeared in file list
    const folderCard = page.locator("main").getByText(folderName).first();
    await expect(folderCard).toBeVisible();

    // 11. Single-tap folder on mobile to open
    await folderCard.click();
    await expect(page.locator("text=This folder is empty")).toBeVisible();
    // Verify direct upload button in empty folder
    await expect(page.locator('button:has-text("Upload files")')).toBeVisible();
  });

  test("Full mobile user journey: login, unlock, upload, preview, trash & restore, delete forever, lock & unlock", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    // 1. Ensure vault is unlocked
    await ensureUnlocked(page);

    const bottomNav = page.locator('nav[aria-label="Mobile navigation"]');
    await expect(bottomNav).toBeVisible();

    // Ensure we are in root Files view
    await bottomNav.locator("text=Files").click();
    await expect(page.locator("main").getByText("My Drive")).toBeVisible({
      timeout: 10000,
    });

    // 3. Upload file via mobile file input
    const fixturePath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/mobile-test-photo.jpg",
    );
    const fileInput = page.locator("#televault-file-input");
    await fileInput.setInputFiles(fixturePath);

    // Wait for upload to complete and appear as committed file card
    const fileCard = page
      .locator('[data-testid="drive-file-card"]')
      .filter({ hasText: "mobile-test-photo" })
      .first();
    await expect(fileCard).toBeVisible({
      timeout: 45000,
    });

    // Dismiss upload progress card so it does not intercept pointer clicks
    const uploadAside = page.locator('aside[aria-label="Upload progress"]');
    if (await uploadAside.isVisible().catch(() => false)) {
      const closeBtn = uploadAside.locator(
        'button[aria-label="Close upload card"]',
      );
      await closeBtn.click().catch(() => {});
      await uploadAside
        .waitFor({ state: "hidden", timeout: 5000 })
        .catch(() => {});
    }

    const itemSpan = page
      .locator('main span[title*="mobile-test-photo"]')
      .first();

    // 4. Preview / Lightbox - tap card to open
    await fileCard.click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 15000,
    });

    // 5. Move to trash from inside Preview
    await page.locator('button[aria-label="Move to trash"]').first().click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
    await expect(itemSpan).not.toBeVisible({ timeout: 10000 });

    // 6. Navigate to Trash via mobile bottom bar
    await bottomNav.locator("text=Trash").click();
    await expect(page.locator("h2")).toContainText("trash");
    const trashedCard = page
      .locator('[data-testid="drive-file-card"]')
      .filter({ hasText: "mobile-test-photo" })
      .first();
    await expect(trashedCard).toBeVisible({ timeout: 10000 });

    // 7. Restore from Trash
    await trashedCard.scrollIntoViewIfNeeded();
    await trashedCard
      .locator('button[aria-label="File options"]')
      .first()
      .click();
    await page.locator('[role="menuitem"]:has-text("Restore")').click();
    await expect(trashedCard).not.toBeVisible({ timeout: 10000 });

    // 8. Return to Files, verify item restored
    await bottomNav.locator("text=Files").click();
    await expect(itemSpan).toBeVisible({ timeout: 10000 });

    // 9. Move to Trash again & Delete Forever
    const restoredCard = page
      .locator('[data-testid="drive-file-card"]')
      .filter({ hasText: "mobile-test-photo" })
      .first();
    await restoredCard.click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 15000,
    });
    await page.locator('button[aria-label="Move to trash"]').first().click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
    await expect(itemSpan).not.toBeVisible({ timeout: 10000 });

    await bottomNav.locator("text=Trash").click();
    await expect(trashedCard).toBeVisible({ timeout: 10000 });

    await trashedCard.scrollIntoViewIfNeeded();
    await trashedCard
      .locator('button[aria-label="File options"]')
      .first()
      .click();
    await page
      .locator('[role="menuitem"]:has-text("Delete permanently")')
      .click();
    const confirmDeleteBtn = page
      .locator('[role="dialog"] button:has-text("Delete permanently"), [role="dialog"] button:has-text("Delete forever")')
      .first();
    await expect(confirmDeleteBtn).toBeVisible({ timeout: 5000 });
    await confirmDeleteBtn.click();
    await expect(trashedCard).not.toBeVisible({ timeout: 10000 });

    // 10. Lock vault & Unlock
    const lockBtn = page.locator('button[aria-label="Lock vault"]').first();
    if (await lockBtn.isVisible().catch(() => false)) {
      await lockBtn.click();
    } else {
      await page.locator('button[aria-label="Account options"]').click();
      await page.locator('[role="menuitem"]:has-text("Lock Vault")').click();
    }
    await expect(page.locator("h1")).toContainText("Unlock TeleVault");
    await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');
    await expect(bottomNav).toBeVisible();
  });
});
