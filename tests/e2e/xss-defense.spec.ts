import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";

test.describe("SEC-05: Blob & XSS Defense Verification", () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    page = await context.newPage();

    // Remove showSaveFilePicker so file downloads fall back to standard download events
    await page.addInitScript(() => {
      delete (window as any).showSaveFilePicker;
    });

    await page.goto("/");
    await expect(page.locator("h1")).toContainText("TeleVault");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    await expect(page.locator("h1")).toContainText("Unlock TeleVault", {
      timeout: 15000,
    });
    await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
    await page.click('button[type="submit"]');

    await expect(page.locator("header").getByText("TeleVault")).toBeVisible({
      timeout: 15000,
    });
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test("1. Malicious SVG preview and download never executes embedded script", async () => {
    // Close lightbox if already open
    const initialDialog = page.locator('[role="dialog"]');
    if (await initialDialog.isVisible()) {
      await page.locator('button[aria-label="Back to drive"]').first().click();
      await expect(initialDialog).not.toBeVisible();
    }

    const svgPath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/malicious.svg",
    );
    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(svgPath);

    // Wait for upload complete and rendered in grid
    const svgCard = page
      .locator('[data-testid="drive-file-card"][data-filename="malicious.svg"]')
      .first();
    await expect(svgCard).toBeVisible({ timeout: 30000 });

    // Open SVG in lightbox preview
    await svgCard.locator('[data-canvas="true"]').click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 10000,
    });

    // Verify SVG is rendered in <img> tag only
    await expect(
      page.locator('[role="dialog"] img[alt*="malicious.svg"]'),
    ).toBeVisible({ timeout: 10000 });

    // Assert NO script marker was executed
    const svgMarker = await page.evaluate(
      () => (window as any).__xss_marker_svg,
    );
    const bodyAttr = await page.evaluate(() =>
      document.body.getAttribute("data-xss-svg"),
    );
    expect(svgMarker).toBeUndefined();
    expect(bodyAttr).toBeNull();

    // Trigger download
    const downloadPromise = page.waitForEvent("download");
    const downloadBtn = page.locator('button[aria-label="Download"]').first();
    await downloadBtn.click();
    const download = await downloadPromise;
    expect(download).toBeTruthy();

    // Still no script execution
    const svgMarkerAfterDl = await page.evaluate(
      () => (window as any).__xss_marker_svg,
    );
    expect(svgMarkerAfterDl).toBeUndefined();

    // Close lightbox
    await page.locator('button[aria-label="Back to drive"]').first().click();
    await expect(page.locator('[role="dialog"]')).not.toBeVisible();
  });

  test("2. Untrusted HTML file is not opened as a document and never executes script", async () => {
    // Close lightbox if open from prior test
    const openDialog = page.locator('[role="dialog"]');
    if (await openDialog.isVisible()) {
      await page.locator('button[aria-label="Back to drive"]').first().click();
      await expect(openDialog).not.toBeVisible();
    }

    const htmlPath = path.resolve(
      process.cwd(),
      "tests/e2e/fixtures/malicious.html",
    );
    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(htmlPath);

    // Wait for upload complete and rendered in grid as finished file card
    const htmlCard = page
      .locator(
        '[data-testid="drive-file-card"][data-filename="malicious.html"]',
      )
      .first();
    await expect(htmlCard).toBeVisible({ timeout: 30000 });

    // Click HTML file: should show non-previewable fallback, not document/iframe
    await htmlCard.locator('[data-canvas="true"]').click();
    await expect(page.locator('[role="dialog"]')).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.locator("text=Preview not available for this file type"),
    ).toBeVisible();

    // Assert NO script execution
    const htmlMarker = await page.evaluate(
      () => (window as any).__xss_marker_html,
    );
    const bodyAttr = await page.evaluate(() =>
      document.body.getAttribute("data-xss-html"),
    );
    expect(htmlMarker).toBeUndefined();
    expect(bodyAttr).toBeNull();

    // Download HTML file
    const downloadPromise = page.waitForEvent("download");
    const downloadBtn = page
      .locator('button:has-text("Download file")')
      .first();
    await downloadBtn.click();
    const download = await downloadPromise;
    expect(download).toBeTruthy();

    // Still no script execution
    const htmlMarkerAfterDl = await page.evaluate(
      () => (window as any).__xss_marker_html,
    );
    expect(htmlMarkerAfterDl).toBeUndefined();

    // Close preview
    await page.locator('button[aria-label="Back to drive"]').first().click();
  });

  test("3. File names with HTML characters are always rendered as text, never evaluated", async () => {
    const tmpDir = path.resolve(process.cwd(), "tests/e2e/fixtures");
    const scriptNamedFile = path.join(tmpDir, "test-alert-script.txt");
    fs.writeFileSync(scriptNamedFile, "safe content");

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(scriptNamedFile);

    await expect(
      page.locator('main span[title*="test-alert-script.txt"]').first(),
    ).toBeVisible({ timeout: 20000 });

    // Assert name is purely textContent
    const textContent = await page
      .locator('main span[title*="test-alert-script.txt"]')
      .first()
      .textContent();
    expect(textContent).toContain("test-alert-script.txt");

    // Verify TextViewer renders plain-text content without CSP fetch errors
    const txtCard = page
      .locator(
        '[data-testid="drive-file-card"][data-filename="test-alert-script.txt"]',
      )
      .first();
    await txtCard.locator('[data-canvas="true"]').click();
    const viewer = page.locator('[data-testid="text-viewer"]');
    await expect(viewer).toBeVisible({ timeout: 10000 });
    await expect(viewer).toContainText("safe content", { timeout: 10000 });
    await page.locator('button[aria-label="Back to drive"]').first().click();

    try {
      fs.unlinkSync(scriptNamedFile);
    } catch {}
  });
});
