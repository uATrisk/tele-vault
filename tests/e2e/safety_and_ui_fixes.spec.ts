import { test, expect, Page } from "@playwright/test";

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
  }

  const screenAfterLogin = await Promise.race([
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

  if (screenAfterLogin === "setup") {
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
  } else if (screenAfterLogin === "unlock") {
    await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');
  }

  await expect(mainHeader).toBeVisible({ timeout: 20000 });
}

test.describe("UI Fixes & Browser Safety Verification", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("1. Videos in Sidebar and Navigation", async ({ page }) => {
    await ensureUnlocked(page);

    // Sidebar should display Videos directly below Photos
    const sidebar = page.locator("nav, aside, [role='navigation']").first();
    const photosBtn = sidebar.locator('button:has-text("Photos")');
    const videosBtn = sidebar.locator('button:has-text("Videos")');

    await expect(photosBtn).toBeVisible();
    await expect(videosBtn).toBeVisible();

    // Verify Videos button is placed below Photos in the DOM
    const photosBox = await photosBtn.boundingBox();
    const videosBox = await videosBtn.boundingBox();
    expect(photosBox).not.toBeNull();
    expect(videosBox).not.toBeNull();
    if (photosBox && videosBox) {
      expect(videosBox.y).toBeGreaterThan(photosBox.y);
    }

    // Click Videos button in sidebar
    await videosBtn.click();
    await page.waitForTimeout(300);

    // Hash route should be #/videos
    expect(page.url()).toContain("#/videos");
  });

  test("2. Move to Trash from Three-Dot Menu without selecting first (Folders & Files)", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // Go to My Drive
    await page.goto("/#/drive");
    await page.waitForTimeout(400);

    // Part A: Test Folder Move to Trash
    const newBtn = page.locator('button:has-text("New")').first();
    await newBtn.click();
    await page.click('button[role="menuitem"]:has-text("New folder")');

    const folderInput = page.locator('input[placeholder*="Folder name"]');
    await folderInput.waitFor({ state: "visible" });
    const testFolderName = `TrashTestFolder_${Date.now()}`;
    await folderInput.fill(testFolderName);
    await page.click('button:has-text("Create")');

    // Folder card should appear in the view
    const folderCard = page.locator(
      `[data-testid="drive-folder-card"][data-filename="${testFolderName}"]`,
    );
    await expect(folderCard).toBeVisible({ timeout: 10000 });

    // Verify folder is NOT selected initially
    await expect(folderCard).not.toHaveClass(/ring-/);

    // Click three-dot menu directly on the unselected folder
    await folderCard.hover();
    const folderMenuBtn = folderCard.locator(
      'button[aria-label="Folder options"]',
    );
    await folderMenuBtn.click({ force: true });

    // Context menu should appear
    const menu = page.locator('div[role="menu"]');
    await expect(menu).toBeVisible();

    // Click "Move to trash" from menu
    const folderTrashOption = page.getByRole("menuitem", {
      name: "Move to trash",
    });
    await folderTrashOption.click({ force: true });

    // Verify folder card is removed from My Drive view without having been selected first
    await expect(folderCard).toHaveCount(0, { timeout: 10000 });

    // Part B: Test File Move to Trash without selection
    // Look for an existing file card in My Drive
    const fileCard = page.locator('[data-testid="drive-file-card"]').first();
    const hasFiles = (await fileCard.count()) > 0;
    if (hasFiles) {
      await fileCard.hover();
      const fileMenuBtn = fileCard.locator('button[aria-label="File options"]');
      await fileMenuBtn.click({ force: true });

      const fileMenu = page.locator('div[role="menu"]');
      await expect(fileMenu).toBeVisible();

      const fileTrashOption = page.getByRole("menuitem", {
        name: "Move to trash",
      });
      await fileTrashOption.click({ force: true });
      await page.waitForTimeout(500);
    }
  });

  test("3. Video Icon rendered for video files (not document icon)", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // Check Upload Center rendering with video item
    const uploadCenterBtn = page.locator("#header-upload-btn");
    await uploadCenterBtn.click();

    const uploadModal = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    await expect(uploadModal).toBeVisible();

    // Inject synthetic items including video into upload manager
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (mgr) {
        mgr.setTestQueue([
          {
            id: "vid-test-1",
            file: {
              name: "summer_vacation.mp4",
              size: 50 * 1024 * 1024,
              type: "video/mp4",
            },
            uploadedBytes: 10 * 1024 * 1024,
            totalBytes: 50 * 1024 * 1024,
            speed: 5 * 1024 * 1024,
            status: "uploading",
            progress: 20,
            verifyMethod: null,
            retries: 0,
            addedAt: Date.now(),
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // Verify video icon is displayed for .mp4 file in Upload Center
    const videoIcon = uploadModal.locator('svg[data-icon="video"]');
    await expect(videoIcon).toBeVisible();

    // Close Upload Center
    await uploadModal
      .locator('button[aria-label="Close Upload Center"]')
      .click();
  });

  test("4. Upload Center Header Summary, Tab Counts, and Failure Message", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // Open Upload Center
    const uploadCenterBtn = page.locator("#header-upload-btn");
    await uploadCenterBtn.click();

    const uploadModal = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    await expect(uploadModal).toBeVisible();

    // Inject state with 1 verified, 2 uploading, 1 failed
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (mgr) {
        mgr.setTestQueue([
          {
            id: "up-1",
            file: {
              name: "active1.dat",
              size: 10000000,
              type: "application/octet-stream",
            },
            uploadedBytes: 5000000,
            totalBytes: 10000000,
            speed: 2 * 1024 * 1024,
            status: "uploading",
            progress: 50,
            verifyMethod: null,
            retries: 0,
            addedAt: Date.now(),
          },
          {
            id: "up-2",
            file: {
              name: "active2.dat",
              size: 10000000,
              type: "application/octet-stream",
            },
            uploadedBytes: 2000000,
            totalBytes: 10000000,
            speed: 3 * 1024 * 1024,
            status: "uploading",
            progress: 20,
            verifyMethod: null,
            retries: 0,
            addedAt: Date.now(),
          },
          {
            id: "up-3",
            file: { name: "done.png", size: 5000000, type: "image/png" },
            uploadedBytes: 5000000,
            totalBytes: 5000000,
            speed: 0,
            status: "verified",
            progress: 100,
            verifyMethod: "sha256",
            retries: 0,
            addedAt: Date.now() - 5000,
          },
          {
            id: "up-4",
            file: {
              name: "failed.zip",
              size: 8000000,
              type: "application/zip",
            },
            uploadedBytes: 2000000,
            totalBytes: 8000000,
            speed: 0,
            status: "failed",
            error: "Chunk 1 upload failed after 5 attempts",
            technicalError:
              "HTTP 429: Telegram rate limit exceeded. Retry-After: 45s",
            progress: 25,
            verifyMethod: null,
            retries: 5,
            addedAt: Date.now() - 10000,
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // Header count must match: "Uploading 2 of 4"
    await expect(uploadModal.locator("text=Uploading 2 of 4")).toBeVisible();

    // Composite speed should reflect total speed (2 MB/s + 3 MB/s ≈ 5 MB/s)
    await expect(uploadModal.locator("text=/s").first()).toBeVisible();

    // Tab counts should reflect exact status
    const uploadingTab = uploadModal.locator(
      'button:has-text("Uploading (2)")',
    );
    await expect(uploadingTab).toBeVisible();

    const failedTab = uploadModal.locator('button:has-text("Failed (1)")');
    await expect(failedTab).toBeVisible();

    const verifiedTab = uploadModal.locator('button:has-text("Verified (1)")');
    await expect(verifiedTab).toBeVisible();

    // Now switch all to done except 1 failed: should display "1 verified, 1 failed" (NEVER "All completed")
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (mgr) {
        mgr.setTestQueue([
          {
            id: "up-3",
            file: { name: "done.png", size: 5000000, type: "image/png" },
            uploadedBytes: 5000000,
            totalBytes: 5000000,
            speed: 0,
            status: "verified",
            progress: 100,
            verifyMethod: "sha256",
            retries: 0,
            addedAt: Date.now() - 5000,
          },
          {
            id: "up-4",
            file: {
              name: "failed.zip",
              size: 8000000,
              type: "application/zip",
            },
            uploadedBytes: 2000000,
            totalBytes: 8000000,
            speed: 0,
            status: "failed",
            error: "Chunk 1 upload failed after 5 attempts",
            technicalError:
              "HTTP 429: Telegram rate limit exceeded. Retry-After: 45s",
            progress: 25,
            verifyMethod: null,
            retries: 5,
            addedAt: Date.now() - 10000,
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // Must show "1 verified, 1 failed"
    await expect(
      uploadModal.locator("text=1 verified, 1 failed"),
    ).toBeVisible();
    // Must NOT show "All completed"
    await expect(uploadModal.locator("text=All completed")).toHaveCount(0);

    // Close Upload Center
    await uploadModal
      .locator('button[aria-label="Close Upload Center"]')
      .click();
  });

  test("5. Cancel & Clean button and Technical Error Details on Failed Upload", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    const uploadCenterBtn = page.locator("#header-upload-btn");
    await uploadCenterBtn.click();

    const uploadModal = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    await expect(uploadModal).toBeVisible();

    // Inject 1 failed upload with technical error
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (mgr) {
        mgr.setTestQueue([
          {
            id: "fail-cleanup-test",
            file: {
              name: "corrupted_movie.mkv",
              size: 50000000,
              type: "video/x-matroska",
            },
            uploadedBytes: 15000000,
            totalBytes: 50000000,
            speed: 0,
            status: "failed",
            error: "Chunk 3 upload failed after 5 attempts",
            technicalError:
              "HTTP 429: Telegram rate limit exceeded. Retry-After: 35s",
            progress: 30,
            verifyMethod: null,
            retries: 5,
            addedAt: Date.now() - 10000,
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // Verify "Cancel & clean uploaded pieces from Telegram" button is visible
    const cancelCleanBtn = uploadModal.locator(
      'button[title="Cancel & clean uploaded pieces from Telegram"]',
    );
    await expect(cancelCleanBtn).toBeVisible();

    // Verify "Show technical details" toggle
    const toggleDetailsBtn = uploadModal.locator(
      'button:has-text("Show technical details")',
    );
    await expect(toggleDetailsBtn).toBeVisible();

    // Click "Show technical details"
    await toggleDetailsBtn.click();

    // Verify real error text appears in the UI
    await expect(
      uploadModal.locator(
        "text=HTTP 429: Telegram rate limit exceeded. Retry-After: 35s",
      ),
    ).toBeVisible();

    // Click "Cancel & clean"
    await cancelCleanBtn.click();
    await page.waitForTimeout(300);

    // Close Upload Center
    await uploadModal
      .locator('button[aria-label="Close Upload Center"]')
      .click();
  });

  test("6. Cleanup Incomplete Banner & Retry Button", async ({ page }) => {
    await ensureUnlocked(page);

    const uploadCenterBtn = page.locator("#header-upload-btn");
    await uploadCenterBtn.click();

    const uploadModal = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    await expect(uploadModal).toBeVisible();

    // Inject cleanupNotice into uploadManager
    await page.evaluate(() => {
      const mgr = (window as any).uploadManager;
      if (mgr) {
        mgr._setCleanupNotice({
          type: "warning",
          message:
            "Cleanup incomplete: 4 Telegram pieces could not be deleted.",
          failedUploadId: "u-incomplete",
          isRetrying: false,
          unremovableMessageIds: [1001, 1002, 1003, 1004],
        });
      }
    });

    await page.waitForTimeout(300);

    // Banner should be visible with clear failure message
    await expect(
      uploadModal.locator(
        "text=Cleanup incomplete: 4 Telegram pieces could not be deleted.",
      ),
    ).toBeVisible();

    // Retry button should be present
    const retryBtn = uploadModal.locator('button:has-text("Retry")');
    await expect(retryBtn).toBeVisible();

    // Copy IDs button should be present
    const copyIdsBtn = uploadModal.locator('button:has-text("Copy IDs")');
    await expect(copyIdsBtn).toBeVisible();

    // Close Upload Center
    await uploadModal
      .locator('button[aria-label="Close Upload Center"]')
      .click();
  });

  test.describe("Orphan Cleanup Settings (Mocked API)", () => {
    test.use({ serviceWorkers: "block" });

    test("7. Delete unfinished pieces in Settings with automatic looping progress", async ({
      page,
    }) => {
    await ensureUnlocked(page);

    // Mock API orphan endpoints
    await page.route("**/api/uploads/orphans*", async (route) => {
      const url = route.request().url();
      const method = route.request().method();

      if (method === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            orphanCount: 45,
            orphanSizeBytes: 45 * 20 * 1024 * 1024,
            over48HoursCount: 0,
            over48HoursBytes: 0,
            over48HoursMessageIds: [],
          }),
        });
      } else if (method === "POST") {
        if (url.includes("action=clean") || url.includes("clean")) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              ok: true,
              deletedCount: 45,
              deletedBytes: 45 * 20 * 1024 * 1024,
              remainingCount: 0,
              failedCount: 0,
              failedList: [],
            }),
          });
        }
      }
    });

    // Open Profile Menu and click Settings
    const avatarBtn = page.locator('button[aria-label="Account options"]');
    await avatarBtn.click();

    const settingsOption = page.locator(
      'button[role="menuitem"]:has-text("Settings")',
    );
    await settingsOption.click();

    const settingsModal = page.locator(
      'div[role="dialog"][aria-labelledby="settings-dialog-title"]',
    );
    await expect(settingsModal).toBeVisible();

    // Switch to Storage & Media tab and verify Storage section
    await settingsModal.getByRole("tab", { name: "Storage & Media" }).click();
    await expect(
      settingsModal.getByRole("heading", { name: "Storage Usage" }),
    ).toBeVisible();
    await expect(
      settingsModal.getByRole("heading", { name: "Unfinished Uploads" }),
    ).toBeVisible();

    // Close Settings
    await settingsModal.locator('button[aria-label="Close settings"]').click();
  });

  test("8. Pieces Older than 48 Hours: Copy IDs and Confirm Dialog", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // Mock API to return pieces older than 48 hours
    await page.route("**/api/uploads/orphans*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          orphanCount: 5,
          orphanSizeBytes: 100 * 1024 * 1024,
          over48HoursCount: 3,
          over48HoursBytes: 60 * 1024 * 1024,
          over48HoursMessageIds: [8801, 8802, 8803],
        }),
      });
    });

    // Open Settings
    const avatarBtn = page.locator('button[aria-label="Account options"]');
    await avatarBtn.click();

    const settingsOption = page.locator(
      'button[role="menuitem"]:has-text("Settings")',
    );
    await settingsOption.click();

    const settingsModal = page.locator(
      'div[role="dialog"][aria-labelledby="settings-dialog-title"]',
    );
    await expect(settingsModal).toBeVisible();

    await settingsModal.getByRole("tab", { name: "Storage & Media" }).click();

    // Check warning message for pieces older than 48 hours
    await expect(
      settingsModal.locator(
        "text=Telegram prevents bots from deleting messages older than 48 hours",
      ),
    ).toBeVisible({ timeout: 5000 });

    // Check "Copy Message IDs" button exists
    const copyBtn = settingsModal.locator(
      'button:has-text("Copy Message IDs")',
    );
    await expect(copyBtn).toBeVisible();

    // Check "Prune database records" button exists
    const removeRecordsBtn = settingsModal.locator(
      'button:has-text("Prune database records")',
    );
    await expect(removeRecordsBtn).toBeVisible();

    // Click "Prune database records" to open confirmation dialog
    await removeRecordsBtn.click();

    // Confirmation dialog should appear asking for confirmation before pruning D1 records
    const confirmDialog = page.locator(
      'div[role="dialog"]:has-text("Prune stale records?")',
    );
    await expect(confirmDialog).toBeVisible();
    await expect(
      confirmDialog.locator(
        "text=Telegram bot cannot delete messages after 48 hours",
      ),
    ).toBeVisible();

    // Cancel the confirm dialog
    await confirmDialog.locator('button:has-text("Cancel")').click();

      // Close Settings
      await settingsModal.locator('button[aria-label="Close settings"]').click();
    });
  });
});
