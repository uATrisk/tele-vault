import { test, expect } from "@playwright/test";
import * as path from "node:path";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";

test.describe("Mobile Viewport & Touch Ergonomics E2E", () => {
  test("Mobile navigation, bottom sheet, touch folder navigation", async ({
    page,
  }) => {
    // 1. Visit App on mobile viewport
    await page.goto("/");

    // 2. Login
    await expect(page.locator("h1")).toContainText("TeleVault");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    // 3. Unlock with passphrase
    await expect(page.locator("h1")).toContainText("Unlock TeleVault");
    await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');

    // 4. Verify Mobile Bottom Navigation Bar is visible
    const bottomNav = page.locator('nav[aria-label="Mobile navigation"]');
    await expect(bottomNav).toBeVisible();

    // Verify nav items
    await expect(bottomNav.locator("text=Files")).toBeVisible();
    await expect(bottomNav.locator("text=Photos")).toBeVisible();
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

    // Tap "Trash" in bottom nav (empty trash state)
    await bottomNav.locator("text=Trash").click();
    await expect(page.locator("text=Nothing in trash")).toBeVisible();

    // 6. Tap "Files" to return to Drive
    await bottomNav.locator("text=Files").click();
    await expect(page.locator("main").getByText("My Drive")).toBeVisible();

    // 7. Verify Mobile Floating Action Button (FAB)
    const mobileFab = page.locator('button[aria-label="Create or upload"]');
    await expect(mobileFab).toBeVisible();

    // 8. Tap Mobile FAB -> Material 3 Bottom Sheet slides up
    await mobileFab.click();
    await expect(page.locator("text=Create new")).toBeVisible();
    await expect(page.locator("text=Upload files")).toBeVisible();
    await expect(page.locator("text=Photos & Videos")).toBeVisible();
    await expect(page.locator("text=New folder")).toBeVisible();
    await expect(page.locator("text=Folder upload")).toBeVisible();

    // 9. Tap "New folder" in Bottom Sheet
    await page.locator('button:has-text("New folder")').click();
    await expect(page.locator("text=New Folder")).toBeVisible();

    // Create a new folder
    const folderInput = page.locator('input[placeholder="Folder name"]');
    await folderInput.fill("Mobile Test Vault");
    await page.click('button:has-text("Create")');

    // 10. Verify folder appeared in file list
    const folderCard = page
      .locator("main")
      .getByText("Mobile Test Vault")
      .first();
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

    // 1. Visit App
    await page.goto("/");

    // 2. Login
    await expect(page.locator("h1")).toContainText("TeleVault");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    // 3. Unlock with passphrase
    await expect(page.locator("h1")).toContainText("Unlock TeleVault");
    await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');

    const bottomNav = page.locator('nav[aria-label="Mobile navigation"]');
    await expect(bottomNav).toBeVisible();

    // Ensure we are in root Files view
    await bottomNav.locator("text=Files").click();

    // 3. Upload file via mobile file input
    const fixturePath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/mobile-test-photo.jpg",
    );
    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(fixturePath);

    // Wait for item in file grid
    const itemSpan = page
      .locator('main span[title*="mobile-test-photo"]')
      .first();
    await expect(itemSpan).toBeVisible({ timeout: 30000 });

    const fileCard = page
      .locator('[data-testid="drive-file-card"]')
      .filter({ hasText: "mobile-test-photo" })
      .first();

    // Helper: dismiss upload progress card and wait until it is fully gone
    // so it no longer intercepts pointer events on mobile viewports.
    async function dismissUploadCard() {
      const uploadAside = page.locator('aside[aria-label="Upload progress"]');
      const isPresent = await uploadAside
        .isVisible({ timeout: 2000 })
        .catch(() => false);
      if (!isPresent) return;
      // Try close button
      const closeBtn = uploadAside.locator('button[aria-label="Close upload card"]');
      try {
        await closeBtn.click({ timeout: 3000 });
      } catch {
        // no close button or already gone
      }
      // Wait for aside to leave the DOM / become hidden
      await uploadAside
        .waitFor({ state: "hidden", timeout: 15000 })
        .catch(() =>
          // Last resort: remove the element via JS so the test is not blocked
          page.evaluate(() => {
            document
              .querySelectorAll('aside[aria-label="Upload progress"]')
              .forEach((el) => el.remove());
          }),
        );
    }

    await dismissUploadCard();

    // 4. Preview / Lightbox
    await fileCard.locator('button[aria-label="File options"]').first().click();
    await page.locator('[role="menuitem"]:has-text("Preview")').click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 15000,
    });
    // Close preview
    await page.locator('button[aria-label="Back to drive"]').first().click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();

    // 5. Move to trash
    await dismissUploadCard();
    const optionsBtn = fileCard
      .locator('button[aria-label="File options"]')
      .first();
    await optionsBtn.click();
    await page.locator('[role="menuitem"]:has-text("Move to trash")').click();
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
    await dismissUploadCard();
    await fileCard.locator('button[aria-label="File options"]').first().click();
    await page.locator('[role="menuitem"]:has-text("Move to trash")').click();
    await bottomNav.locator("text=Trash").click();
    await expect(trashedCard).toBeVisible({ timeout: 10000 });

    await trashedCard
      .locator('button[aria-label="File options"]')
      .first()
      .click();
    await page.locator('[role="menuitem"]:has-text("Delete forever")').click();
    const confirmDeleteBtn = page
      .locator('[role="dialog"] button:has-text("Delete forever")')
      .first();
    if (
      await confirmDeleteBtn.isVisible({ timeout: 5000 }).catch(() => false)
    ) {
      await confirmDeleteBtn.click();
    }
    await expect(trashedCard).not.toBeVisible({ timeout: 10000 });

    // 10. Lock vault & Unlock
    const lockBtn = page.locator('button[aria-label="Lock vault"]').first();
    await lockBtn.click();
    await expect(page.locator("h1")).toContainText("Unlock TeleVault");
    await page.fill('input[placeholder="Enter your passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');
    await expect(bottomNav).toBeVisible();
  });
});
