import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const SCREENSHOT_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/upload_center_redesign",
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
      await page.fill('input[type="password"]', PASSPHRASE);
      await page.click('button:has-text("Create Vault & Keys")');
      await page.waitForSelector('button[aria-label="Account options"]', {
        timeout: 20000,
      });
    } else if (nextScreen === "unlock") {
      await page.fill('input[type="password"]', PASSPHRASE);
      await page.click('button:has-text("Unlock Vault")');
      await page.waitForSelector('button[aria-label="Account options"]', {
        timeout: 20000,
      });
    }
  } else if (firstScreen === "setup") {
    await page.fill('input[type="password"]', PASSPHRASE);
    await page.click('button:has-text("Create Vault & Keys")');
    await page.waitForSelector('button[aria-label="Account options"]', {
      timeout: 20000,
    });
  } else if (firstScreen === "unlock") {
    await page.fill('input[type="password"]', PASSPHRASE);
    await page.click('button:has-text("Unlock Vault")');
    await page.waitForSelector('button[aria-label="Account options"]', {
      timeout: 20000,
    });
  }
}

test.describe("Upload Center Redesign, Profile Menu, Storage Bar (Parts B, C, D, E)", () => {
  test.beforeAll(() => {
    if (!fs.existsSync(SCREENSHOT_DIR)) {
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    }
  });

  test("01 - Desktop Main View with Header Upload Icon, Profile Avatar 'T', and Storage Bar", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Verify gear icon is removed from header (Part D)
    const gearIcon = page.locator('header button[aria-label="Settings"]');
    await expect(gearIcon).toHaveCount(0);

    // Verify upload icon in header (Part B)
    const uploadBtn = page.locator('#header-upload-btn');
    await expect(uploadBtn).toBeVisible();

    // Verify profile avatar button "T" (Part D)
    const avatarBtn = page.locator('button[aria-label="Account options"]');
    await expect(avatarBtn).toBeVisible();
    await expect(avatarBtn).toHaveText("T");

    // Verify bottom-right floating card is removed (B1)
    const floatingCard = page.locator('text=Uploading');
    // should not have a fixed bottom-right floating card
    await expect(page.locator('.fixed.bottom-6.right-6')).toHaveCount(0);

    // Verify Storage indicator at bottom of sidebar (Part E)
    const storageBtn = page.locator('button[title="Click for storage details"]');
    await expect(storageBtn).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01_desktop_main_minimal.png"),
    });
  });

  test("02 - Profile Popover Menu (Part D: Authenticated Session, Settings, Dark Theme, Lock Vault)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Click profile avatar to open menu
    const avatarBtn = page.locator('button[aria-label="Account options"]');
    await avatarBtn.click();

    // Verify Popover Menu contents
    const menu = page.locator('div[role="menu"]');
    await expect(menu).toBeVisible();
    await expect(menu.locator('text=TeleVault')).toBeVisible();
    await expect(menu.locator('text=Session Active & Encrypted')).toBeVisible();
    await expect(menu.locator('text=Dark theme')).toBeVisible();
    await expect(menu.locator('text=Upload Center')).toBeVisible();
    await expect(menu.locator('text=Settings')).toBeVisible();
    await expect(menu.locator('text=Before resetting your phone')).toBeVisible();
    await expect(menu.locator('text=Lock Vault')).toBeVisible();
    await expect(menu.locator('text=Log out')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02_profile_menu_open.png"),
    });
  });

  test("03 - Storage Details Modal (Part E: Breakdown by Category, Bar, Originals/Previews)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Click storage indicator in sidebar
    const storageBtn = page.locator('button[title="Click for storage details"]');
    await storageBtn.click();

    // Storage Details modal appears
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Storage Details")).toBeVisible();
    await expect(dialog.getByText("Unlimited Telegram Storage")).toBeVisible();
    await expect(dialog.getByText("Original files:")).toBeVisible();
    await expect(dialog.getByText("Photos")).toBeVisible();
    await expect(dialog.getByText("Videos")).toBeVisible();
    await expect(dialog.getByText("Other files")).toBeVisible();
    await expect(dialog.getByText("Trash")).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "03_storage_details_modal.png"),
    });

    // Close modal
    await dialog.locator('button:has-text("Close")').click();
  });

  test("04 - Upload Center Dropdown in Header (Part B: Tabs, Summary, Empty State / Dropped Files)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Click header upload button
    const uploadBtn = page.locator('#header-upload-btn');
    await uploadBtn.click();

    // Verify Upload Center panel opens under header
    await expect(page.locator('text=Upload Center')).toBeVisible();
    await expect(page.locator('text=No uploads in queue')).toBeVisible();
    await expect(page.locator('text=No active uploads')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "04_upload_center_panel.png"),
    });

    // Close Upload Center
    await page.locator('button[aria-label="Close Upload Center"]').click();
  });

  test("05 - Dark Theme Support across Header, Profile Menu, and Upload Center", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Close any lingering modals
    const closeUploadBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeUploadBtn.isVisible()) {
      await closeUploadBtn.click();
    }

    // Open profile menu and toggle Dark theme
    const avatarBtn = page.locator('button[aria-label="Account options"]');
    await avatarBtn.click();
    await page.locator('text=Dark theme').click();

    // Verify dark class applied to root
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    expect(isDark).toBe(true);

    // Open Upload Center in dark mode
    const uploadBtn = page.locator('#header-upload-btn');
    await uploadBtn.click();
    await expect(page.locator('text=Upload Center')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "05_dark_mode_upload_center.png"),
    });

    // Close Upload Center and toggle back to light mode
    await closeUploadBtn.click();
    await avatarBtn.click();
    await page.locator('text=Dark theme').click();
  });

  test("06 - Mobile Responsive View (Full Sheet Upload Center, Bottom Bar, Floating Action Button)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await ensureUnlocked(page);

    // Mobile layout has bottom nav bar and header upload button
    const uploadBtn = page.locator('#header-upload-btn');
    await expect(uploadBtn).toBeVisible();

    // Open Upload Center on mobile (displays as full sheet)
    await uploadBtn.click();
    await expect(page.locator('text=Upload Center')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "06_mobile_upload_center_sheet.png"),
    });
  });

  test("07 - Active Uploads, Failed Section in Red, Summary Line & Actions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await ensureUnlocked(page);

    // Inject active and failed upload items into uploadManager
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (!mgr) return;
      mgr.queue = [
        {
          id: "u-active",
          name: "vacation-4k.mov",
          size: 150_000_000,
          status: "uploading",
          progress: 58,
          chunksTotal: 8,
          chunksUploaded: 4,
          uploadedChunkIds: ["c1", "c2", "c3", "c4"],
          bytesUploaded: 87_000_000,
          speed: 4_200_000,
          etaSeconds: 15,
        },
        {
          id: "u-failed",
          name: "sunset-raw.dng",
          size: 45_000_000,
          status: "failed",
          progress: 25,
          chunksTotal: 4,
          chunksUploaded: 1,
          uploadedChunkIds: ["c1"],
          bytesUploaded: 11_250_000,
          speed: 0,
          error: "Telegram busy, try again",
          technicalError: "429 Too Many Requests: retry after 25s",
          failedAt: Date.now() - 120_000,
          retryCount: 1,
        },
        {
          id: "u-verified",
          name: "passport-copy.pdf",
          size: 2_400_000,
          status: "verified",
          progress: 100,
          chunksTotal: 1,
          chunksUploaded: 1,
          uploadedChunkIds: ["c_done"],
          bytesUploaded: 2_400_000,
          speed: 0,
          verifiedAt: new Date().toISOString(),
        },
      ];
      mgr.notify();
    });

    // Check home indicator banner under header
    await expect(page.locator("text=upload failed")).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "07_home_indicator_banner_red.png"),
    });

    // Open Upload Center
    const uploadBtn = page.locator("#header-upload-btn");
    await uploadBtn.click();

    await expect(page.getByText("Upload Center", { exact: true })).toBeVisible();
    await expect(page.locator("text=FAILED (1)")).toBeVisible();
    await expect(page.locator("text=Telegram busy, try again")).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "08_upload_center_active_and_failed.png"),
    });
  });
});
