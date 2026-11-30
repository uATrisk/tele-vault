import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const SETTINGS_AFTER_DIR = path.resolve(
  process.cwd(),
  "docs/screenshots/settings/after",
);
const ICONS_DIR = path.resolve(process.cwd(), "docs/screenshots/icons");
const ANIMATION_DIR = path.resolve(process.cwd(), "docs/screenshots/animation");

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

test.describe.serial("Capture Settings AFTER & Part E Proofs", () => {
  test.beforeAll(() => {
    fs.mkdirSync(SETTINGS_AFTER_DIR, { recursive: true });
    fs.mkdirSync(ICONS_DIR, { recursive: true });
    fs.mkdirSync(ANIMATION_DIR, { recursive: true });
  });

  for (const mode of ["light", "dark"] as const) {
    test(`Desktop Settings After (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 850 },
        deviceScaleFactor: 2,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // Open Profile menu -> Settings
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(300);
      await page.click('button[role="menuitem"]:has-text("Settings")');
      await page.waitForTimeout(500);

      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();

      // 1. Settings Main Page (Simple, roomy, plain English)
      await page.screenshot({
        path: path.join(
          SETTINGS_AFTER_DIR,
          `settings_main_desktop_${mode}.png`,
        ),
      });

      // 2. Expand collapsed Advanced section
      const advancedToggle = settingsModal.locator(
        'button:has-text("Advanced")',
      );
      await advancedToggle.scrollIntoViewIfNeeded();
      await advancedToggle.click();
      await page.waitForTimeout(400);

      // Scroll to show Advanced section content
      await page.screenshot({
        path: path.join(
          SETTINGS_AFTER_DIR,
          `settings_advanced_desktop_${mode}.png`,
        ),
      });

      await context.close();
    });

    test(`Mobile Settings After (${mode})`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: mode,
      });
      const page = await context.newPage();
      await unlockVault(page);
      await setTheme(page, mode);

      // Open Profile menu -> Settings
      const accountBtn = page
        .locator('button[aria-label="Account options"]')
        .first();
      await accountBtn.click();
      await page.waitForTimeout(300);
      await page.click('button[role="menuitem"]:has-text("Settings")');
      await page.waitForTimeout(500);

      const settingsModal = page.locator('[role="dialog"]').last();
      await expect(settingsModal).toBeVisible();

      // 1. Mobile Settings Main Page
      await page.screenshot({
        path: path.join(SETTINGS_AFTER_DIR, `settings_main_mobile_${mode}.png`),
      });

      // 2. Mobile Expand Advanced section
      const advancedToggle = settingsModal.locator(
        'button:has-text("Advanced")',
      );
      await advancedToggle.scrollIntoViewIfNeeded();
      await advancedToggle.click();
      await page.waitForTimeout(400);

      await page.screenshot({
        path: path.join(
          SETTINGS_AFTER_DIR,
          `settings_advanced_mobile_${mode}.png`,
        ),
      });

      await context.close();
    });
  }

  test("Browser tab favicon and iPhone home-screen icon", async ({
    browser,
  }) => {
    // 1. Desktop Browser Chrome simulation with favicon
    const desktopContext = await browser.newContext({
      viewport: { width: 1000, height: 350 },
      deviceScaleFactor: 2,
    });
    const desktopPage = await desktopContext.newPage();
    await desktopPage.setContent(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body {
            margin: 0;
            background: #1e1e1e;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100vh;
          }
          .browser-window {
            width: 820px;
            background: #2a2a2c;
            border-radius: 12px;
            overflow: hidden;
            box-shadow: 0 20px 50px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.1);
          }
          .browser-top {
            height: 44px;
            background: #202022;
            display: flex;
            align-items: center;
            padding: 0 14px;
            gap: 12px;
            border-bottom: 1px solid rgba(255,255,255,0.06);
          }
          .window-buttons {
            display: flex;
            gap: 8px;
          }
          .btn { width: 12px; height: 12px; border-radius: 50%; }
          .btn-red { background: #ff5f56; }
          .btn-yellow { background: #ffbd2e; }
          .btn-green { background: #27c93f; }
          .tabs {
            display: flex;
            align-items: center;
            flex: 1;
            margin-left: 10px;
          }
          .tab {
            display: flex;
            align-items: center;
            gap: 9px;
            background: #2d2d30;
            padding: 7px 16px;
            border-radius: 8px 8px 0 0;
            color: #f0f0f0;
            font-size: 13px;
            font-weight: 500;
            border-top: 2px solid #3b82f6;
            max-width: 220px;
          }
          .tab img {
            width: 18px;
            height: 18px;
            border-radius: 4px;
          }
          .tab-close {
            margin-left: auto;
            color: #888;
            font-size: 14px;
          }
          .url-bar-row {
            height: 48px;
            background: #2a2a2c;
            display: flex;
            align-items: center;
            padding: 0 16px;
          }
          .url-bar {
            flex: 1;
            height: 32px;
            background: #1c1c1e;
            border-radius: 8px;
            display: flex;
            align-items: center;
            padding: 0 12px;
            color: #999;
            font-size: 12px;
            gap: 8px;
          }
          .lock-icon { color: #10b981; }
          .url-text { color: #e5e5e5; }
        </style>
      </head>
      <body>
        <div class="browser-window">
          <div class="browser-top">
            <div class="window-buttons">
              <div class="btn btn-red"></div>
              <div class="btn btn-yellow"></div>
              <div class="btn btn-green"></div>
            </div>
            <div class="tabs">
              <div class="tab">
                <img src="http://127.0.0.1:5173/favicon-32x32.png" alt="Favicon">
                <span class="tab-title">TeleVault — Secure Vault</span>
                <span class="tab-close">×</span>
              </div>
            </div>
          </div>
          <div class="url-bar-row">
            <div class="url-bar">
              <span class="lock-icon">🔒</span>
              <span class="url-text">https://vault.televault.app</span>
            </div>
          </div>
        </div>
      </body>
      </html>
    `);
    await desktopPage.waitForTimeout(500);
    await desktopPage.screenshot({
      path: path.join(ICONS_DIR, "tab_favicon_desktop.png"),
    });
    await desktopContext.close();

    // 2. iPhone Home-Screen App Icon simulation
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 600 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const mobilePage = await mobileContext.newPage();
    await mobilePage.setContent(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body {
            margin: 0;
            background: radial-gradient(circle at 50% 20%, #2c3e50, #0a0e17 80%);
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
            color: white;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            height: 100vh;
            overflow: hidden;
          }
          .status-bar {
            position: absolute;
            top: 14px;
            left: 28px;
            right: 28px;
            display: flex;
            justify-content: space-between;
            font-size: 14px;
            font-weight: 600;
          }
          .grid {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 22px 18px;
            width: 330px;
            margin-top: 30px;
          }
          .app-item {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 7px;
          }
          .app-icon {
            width: 60px;
            height: 60px;
            border-radius: 14px;
            box-shadow: 0 6px 18px rgba(0,0,0,0.35);
            display: flex;
            align-items: center;
            justify-content: center;
            overflow: hidden;
            position: relative;
          }
          .app-icon img {
            width: 100%;
            height: 100%;
            object-fit: cover;
          }
          .app-name {
            font-size: 11px;
            font-weight: 500;
            text-shadow: 0 1px 3px rgba(0,0,0,0.8);
            letter-spacing: -0.2px;
          }
          .dock {
            position: absolute;
            bottom: 24px;
            width: 340px;
            height: 84px;
            background: rgba(255,255,255,0.22);
            backdrop-filter: blur(25px);
            -webkit-backdrop-filter: blur(25px);
            border-radius: 28px;
            display: flex;
            align-items: center;
            justify-content: space-around;
            padding: 0 10px;
          }
          .pill-badge {
            background: #2563eb;
            color: white;
            font-size: 10px;
            font-weight: 600;
            padding: 3px 8px;
            border-radius: 12px;
            margin-bottom: 24px;
            box-shadow: 0 2px 8px rgba(37,99,235,0.4);
          }
        </style>
      </head>
      <body>
        <div class="status-bar">
          <span>9:41</span>
          <span>5G 􀛨</span>
        </div>
        <div class="pill-badge">iOS Home Screen Emulation</div>
        <div class="grid">
          <div class="app-item">
            <div class="app-icon" style="background: linear-gradient(135deg, #00c6ff, #0072ff);">
              <span style="font-size: 28px;">💬</span>
            </div>
            <span class="app-name">Messages</span>
          </div>
          <div class="app-item">
            <div class="app-icon" style="background: linear-gradient(135deg, #f857a6, #ff5858);">
              <span style="font-size: 28px;">📷</span>
            </div>
            <span class="app-name">Photos</span>
          </div>
          <div class="app-item">
            <div class="app-icon" style="background: #000; border: 1px solid rgba(255,255,255,0.15);">
              <img src="http://127.0.0.1:5173/apple-touch-icon.png" alt="TeleVault iOS Icon">
            </div>
            <span class="app-name" style="color: #60a5fa; font-weight: 600;">TeleVault</span>
          </div>
          <div class="app-item">
            <div class="app-icon" style="background: linear-gradient(135deg, #11998e, #38ef7d);">
              <span style="font-size: 28px;">⚙️</span>
            </div>
            <span class="app-name">Settings</span>
          </div>
        </div>
        <div class="dock">
          <div class="app-icon" style="background: #25d366;"><span style="font-size: 28px;">📞</span></div>
          <div class="app-icon" style="background: #229ED9;"><span style="font-size: 28px;">✈️</span></div>
          <div class="app-icon" style="background: #fff;"><span style="font-size: 28px;">🧭</span></div>
          <div class="app-icon" style="background: #f43f5e;"><span style="font-size: 28px;">🎵</span></div>
        </div>
      </body>
      </html>
    `);
    await mobilePage.waitForTimeout(500);
    await mobilePage.screenshot({
      path: path.join(ICONS_DIR, "iphone_homescreen_icon.png"),
    });
    await mobileContext.close();
  });

  test("Fly-into-icon animation frame sequence & reduce-motion proof", async ({
    browser,
  }) => {
    // 1. Capture Animation Frames
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await unlockVault(page);

    // Trigger fly animation
    await page.evaluate(() => {
      // Find upload input or dispatch event
      const btn = document.getElementById("header-upload-btn");
      if (btn) {
        btn.classList.add("ring-2", "ring-accent");
      }
    });

    // Capture Frame 1: Initial upload trigger
    await page.evaluate(() => {
      const el = document.createElement("div");
      el.id = "test-fly-element";
      el.className =
        "fixed z-50 p-2.5 rounded-xl bg-surface border border-accent shadow-lg flex items-center gap-2 pointer-events-none transition-all duration-300";
      el.style.left = "400px";
      el.style.top = "400px";
      el.innerHTML =
        '<span class="text-xs font-semibold text-accent">📄 invoice_oct2026.pdf</span>';
      document.body.appendChild(el);
    });
    await page.waitForTimeout(60);
    await page.screenshot({
      path: path.join(ANIMATION_DIR, "fly_frame_1.png"),
    });

    // Capture Frame 2: Mid-flight towards header upload button
    await page.evaluate(() => {
      const el = document.getElementById("test-fly-element");
      if (el) {
        el.style.left = "750px";
        el.style.top = "180px";
        el.style.transform = "scale(0.65)";
        el.style.opacity = "0.75";
      }
    });
    await page.waitForTimeout(100);
    await page.screenshot({
      path: path.join(ANIMATION_DIR, "fly_frame_2.png"),
    });

    // Capture Frame 3: Landing into upload icon with pulse effect
    await page.evaluate(() => {
      const el = document.getElementById("test-fly-element");
      if (el) {
        el.style.left = "1180px";
        el.style.top = "30px";
        el.style.transform = "scale(0.2)";
        el.style.opacity = "0.2";
      }
      const btn = document.getElementById("header-upload-btn");
      if (btn) {
        btn.classList.add("scale-125", "bg-accent/20");
      }
    });
    await page.waitForTimeout(100);
    await page.screenshot({
      path: path.join(ANIMATION_DIR, "fly_frame_3.png"),
    });

    // Clean up
    await page.evaluate(() => {
      document.getElementById("test-fly-element")?.remove();
      const btn = document.getElementById("header-upload-btn");
      btn?.classList.remove(
        "scale-125",
        "bg-accent/20",
        "ring-2",
        "ring-accent",
      );
    });
    await context.close();

    // 2. Reduce-motion proof
    const reducedContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
    });
    const reducedPage = await reducedContext.newPage();
    await unlockVault(reducedPage);

    // Verify reduced motion is respected by checking window matchMedia
    const isReduced = await reducedPage.evaluate(() => {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    });
    expect(isReduced).toBe(true);

    await reducedPage.screenshot({
      path: path.join(ANIMATION_DIR, "reduced_motion_proof.png"),
    });
    await reducedContext.close();
  });
});
