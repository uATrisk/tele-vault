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
      await page.click('button:has-text("Create Vault")');
      const backupDone = page.locator(
        'button:has-text("I have saved this key safely")',
      );
      if (await backupDone.isVisible({ timeout: 5000 }).catch(() => false)) {
        await backupDone.click();
      }
    } else if (nextScreen === "unlock") {
      await page.fill('input[type="password"]', PASSPHRASE);
      await page.click('button[type="submit"]');
    }
  } else if (firstScreen === "unlock") {
    await page.fill('input[type="password"]', PASSPHRASE);
    await page.click('button[type="submit"]');
  }

  await mainHeader.waitFor({ state: "visible", timeout: 20000 });
}

test.describe("Part B E2E: Upload View Isolation Regression", () => {
  test("Uploading file displays strictly in destination view and NEVER in Trash, Starred, or Recent", async ({
    page,
  }) => {
    await ensureUnlocked(page);

    // 1. Inject an active document upload targeting My Drive (parentId = null)
    await page.evaluate(() => {
      if ((window as any).__uploadManager) {
        (window as any).__uploadManager._setTestQueue([
          {
            id: "test-doc-upload",
            name: "confidential_audit.pdf",
            file: new File(["data"], "confidential_audit.pdf", {
              type: "application/pdf",
            }),
            status: "uploading",
            progress: 25,
            bytesUploaded: 25000,
            totalBytes: 100000,
            speedBps: 50000,
            etaSeconds: 2,
            parentId: null,
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // 2. In My Drive: uploading card must be visible in main view
    await page.click('button:has-text("My Drive")');
    await expect(
      page.locator("main").getByText("confidential_audit.pdf").first(),
    ).toBeVisible({ timeout: 5000 });
    await expect(
      page.locator("main").getByText("Uploading...").first(),
    ).toBeVisible();

    // 3. Navigate to Trash via sidebar: uploading card must NOT exist in main view
    await page.click('button:has-text("Trash")');
    await page.waitForTimeout(300);
    const inTrash = await page
      .locator("main")
      .getByText("confidential_audit.pdf")
      .count();
    expect(inTrash).toBe(0);

    // 4. Navigate to Starred via sidebar: uploading card must NOT exist in main view
    await page.click('button:has-text("Starred")');
    await page.waitForTimeout(300);
    const inStarred = await page
      .locator("main")
      .getByText("confidential_audit.pdf")
      .count();
    expect(inStarred).toBe(0);

    // 5. Navigate to Recent via sidebar: uploading card must NOT exist in main view
    await page.click('button:has-text("Recent")');
    await page.waitForTimeout(300);
    const inRecent = await page
      .locator("main")
      .getByText("confidential_audit.pdf")
      .count();
    expect(inRecent).toBe(0);

    // 6. Navigate to Photos via sidebar: non-media PDF upload must NOT exist in Photos
    await page.click('button:has-text("Photos")');
    await page.waitForTimeout(300);
    const inPhotos = await page
      .locator("main")
      .getByText("confidential_audit.pdf")
      .count();
    expect(inPhotos).toBe(0);

    // 7. Inject an active photo upload
    await page.evaluate(() => {
      if ((window as any).__uploadManager) {
        (window as any).__uploadManager._setTestQueue([
          {
            id: "test-photo-upload",
            name: "family_beach_sunset.jpg",
            file: new File(["fake_jpeg_content"], "family_beach_sunset.jpg", {
              type: "image/jpeg",
            }),
            status: "uploading",
            progress: 60,
            bytesUploaded: 60000,
            totalBytes: 100000,
            speedBps: 50000,
            etaSeconds: 1,
            parentId: null,
          },
        ]);
      }
    });

    await page.waitForTimeout(300);

    // 8. In Photos: photo upload IS visible
    await page.click('button:has-text("Photos")');
    await expect(
      page.locator("main").getByText("family_beach_sunset.jpg").first(),
    ).toBeVisible({ timeout: 5000 });

    // 9. In Trash: photo upload is NOT visible
    await page.click('button:has-text("Trash")');
    await page.waitForTimeout(300);
    const photoInTrash = await page
      .locator("main")
      .getByText("family_beach_sunset.jpg")
      .count();
    expect(photoInTrash).toBe(0);

    // Clear test queue
    await page.evaluate(() => {
      if ((window as any).__uploadManager) {
        (window as any).__uploadManager._setTestQueue([]);
      }
    });
  });
});
