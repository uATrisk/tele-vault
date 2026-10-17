import { test, expect } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const SCREENSHOT_DIR = path.resolve(process.cwd(), "docs/screenshots/icon");

test.describe("BrandLogo & App Icon Visual Verification (Part D)", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test("captures BrandLogo on light and dark backgrounds", async ({ page }) => {
    await page.goto("/");

    // Login to access Drive view
    const tokenInput = page.locator('input[placeholder*="access password"]');
    if (await tokenInput.isVisible({ timeout: 3000 }).catch(() => false)) {
      await tokenInput.fill("A221707544t");
      await page.click('button[type="submit"]');
      await page.waitForTimeout(1000);
    }

    // Locate BrandLogo in DriveHeader / Sidebar
    const logo = page.locator('img[alt="TeleVault Logo"]').first();
    await expect(logo).toBeVisible({ timeout: 15000 });

    // Capture dark mode header logo
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "icon-header-dark.png"),
      fullPage: false,
    });

    // Toggle to light mode or set theme
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.add("light");
    });

    // Wait for transition
    await page.waitForTimeout(300);

    // Capture light mode header logo
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "icon-header-light.png"),
      fullPage: false,
    });

    // Close-up clip of the logo itself
    const box = await logo.boundingBox();
    if (box) {
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "icon-closeup.png"),
        clip: {
          x: Math.max(0, box.x - 20),
          y: Math.max(0, box.y - 20),
          width: box.width + 40,
          height: box.height + 40,
        },
      });
    }
  });
});
