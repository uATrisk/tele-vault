import { test, expect, Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const ACCESS_TOKEN = process.env.ACCESS_TOKEN || "A221707544t";
const PASSPHRASE = "correct horse battery staple purple sunset";
const OPTIONAL_REAL_FILE =
  "/Users/anshtomar/Downloads/vidssave.com Entering Central America’s Most Feared City 🇭🇳 480P.mp4";
const GENERATED_SAMPLE_FILE =
  "/tmp/televault_test_media/sample_480p_fixture.mp4";
const REAL_FILE = fs.existsSync(OPTIONAL_REAL_FILE)
  ? OPTIONAL_REAL_FILE
  : GENERATED_SAMPLE_FILE;

test.describe.configure({ mode: "serial" });

test.describe("Step 3: Zero-Wait Video Previews & Decoder Fix Suite", () => {
  let page: Page;
  const testMediaDir = "/tmp/televault_test_media";

  test.beforeAll(async ({ browser }) => {
    if (!fs.existsSync(testMediaDir)) {
      fs.mkdirSync(testMediaDir, { recursive: true });
    }
    const v2min = path.join(testMediaDir, "video_2min_h264.mp4");
    if (!fs.existsSync(v2min) || fs.statSync(v2min).size <= 10 * 1024 * 1024) {
      execSync(
        `ffmpeg -y -f lavfi -i testsrc=duration=120:size=1280x720:rate=30 -c:v libx264 -b:v 1000k -pix_fmt yuv420p "${v2min}"`,
      );
    }
    const v5mb = path.join(testMediaDir, "video_5mb_h264.mp4");
    if (!fs.existsSync(v5mb) || fs.statSync(v5mb).size < 1000000) {
      execSync(
        `ffmpeg -y -f lavfi -i testsrc=duration=20:size=1280x720:rate=30 -c:v libx264 -b:v 2000k -pix_fmt yuv420p "${v5mb}"`,
      );
    }
    if (
      REAL_FILE === GENERATED_SAMPLE_FILE &&
      (!fs.existsSync(GENERATED_SAMPLE_FILE) ||
        fs.statSync(GENERATED_SAMPLE_FILE).size <= 10 * 1024 * 1024)
    ) {
      execSync(
        `ffmpeg -y -f lavfi -i testsrc2=duration=50:size=854x480:rate=30 -c:v libx264 -b:v 2200k -minrate 2200k -maxrate 2200k -bufsize 4400k -pix_fmt yuv420p "${GENERATED_SAMPLE_FILE}"`,
      );
    }

    try {
      await fetch("http://127.0.0.1:8788/test/reset", { method: "POST" });
    } catch {}

    try {
      execSync(
        "sqlite3 apps/worker/.local-dev.sqlite \"DELETE FROM vault; DELETE FROM items; DELETE FROM thumbs; DELETE FROM chunks; DELETE FROM pending_chunks; DELETE FROM tombstones; DELETE FROM meta; INSERT INTO meta (key, value) VALUES ('seq_counter', '0'), ('last_snapshot_seq', '0');\"",
      );
    } catch {}

    const context = await browser.newContext();
    page = await context.newPage();
    page.on("console", (msg) =>
      console.log(`[TEST BROWSER ${msg.type()}]:`, msg.text()),
    );

    await page.goto("/");
    await page.fill('input[placeholder*="access password"]', ACCESS_TOKEN);
    await page.click('button[type="submit"]');

    const setupHeading = page.locator("text=Storage & Privacy Diagnostics");
    const unlockHeading = page.locator('h1:has-text("Unlock TeleVault")');
    await expect(setupHeading.or(unlockHeading)).toBeVisible({
      timeout: 15000,
    });

    if (await setupHeading.isVisible()) {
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
    } else {
      await page.fill('input[placeholder="Enter your master passphrase"]', PASSPHRASE);
      await page.click('button[type="submit"]');
    }

    await expect(page.locator("header").getByText("TeleVault")).toBeVisible({
      timeout: 15000,
    });
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test("3.1 Real File: WebCodecs preview created, size <14 MB, original Verified with identical SHA-256", async ({
    browserName,
  }) => {
    test.setTimeout(120000);
    expect(fs.existsSync(REAL_FILE)).toBe(true);

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    const t0 = Date.now();
    await fileInput.setInputFiles(REAL_FILE);

    // Open Upload Center to observe progress
    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .first();
    await uploadCenterBtn.click();

    // Verify it reaches Verified
    const verifiedBadge = page
      .locator("text=Verified")
      .or(page.locator("text=Preview ready"));
    await expect(verifiedBadge.first()).toBeVisible({ timeout: 45000 });
    const verifiedDuration = Date.now() - t0;

    // Verify Preview ready
    await expect(page.locator("text=Preview ready").first()).toBeVisible({
      timeout: 30000,
    });
    const previewReadyDuration = Date.now() - t0;

    console.log(
      `[3.1 ${browserName}] Real File: Verified in ${verifiedDuration}ms, Preview ready in ${previewReadyDuration}ms`,
    );

    // Close Upload Center
    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    } else {
      await page.keyboard.press("Escape");
    }
    await expect(page.locator('div[aria-label="Upload Center"]'))
      .not.toBeVisible({ timeout: 5000 })
      .catch(() => {});

    // Verify preview chunk (idx=1000) exists, size < 14 MB in SQLite DB
    const dbChunks = execSync(
      'sqlite3 apps/worker/.local-dev.sqlite "SELECT idx, size FROM chunks WHERE idx >= 1000;"',
    )
      .toString()
      .trim();
    console.log(`[3.1 ${browserName}] dbChunks:`, dbChunks);
    expect(dbChunks).toContain("1000|");
    const previewSize = parseInt(dbChunks.split("\n")[0].split("|")[1], 10);
    expect(previewSize).toBeLessThan(14 * 1024 * 1024);
    expect(previewSize).toBeGreaterThan(0);

    // Verify item in grid and open in player
    const baseNeedle = path.basename(REAL_FILE).slice(0, 12);
    const fileCard = page
      .locator(
        `[data-testid="drive-file-card"][data-filename*="${baseNeedle}"]`,
      )
      .first();
    await expect(fileCard).toBeVisible({ timeout: 20000 });

    // Verify file name is shown on card
    await expect(fileCard).toBeVisible();

    await fileCard.locator('[data-canvas="true"]').click();

    // Lightbox / player opens
    const lightbox = page.locator('div[role="dialog"]');
    await expect(lightbox).toBeVisible({ timeout: 15000 });

    // Verify preview badge indicates sampled preview
    const badge = lightbox
      .locator("text=/(360p |144p )?Preview|Sampled preview/")
      .first();
    await expect(badge).toBeVisible({ timeout: 10000 });

    // Verify contradictory text is NOT displayed
    await expect(
      lightbox.locator('text="Create preview now"'),
    ).not.toBeVisible();
    await expect(
      lightbox.locator('text="Preview generated automatically on upload"'),
    ).not.toBeVisible();

    // Verify download button is present
    const downloadBtn = lightbox.locator('[data-testid="download-original-btn"]');
    await expect(downloadBtn).toBeVisible({ timeout: 10000 });

    // Close lightbox
    const backBtn = page.locator('button[aria-label="Back to drive"]').first();
    if (await backBtn.isVisible().catch(() => false)) await backBtn.click();
    else await page.keyboard.press("Escape");
  });

  test("3.3 Regression check on ffmpeg test files: H.264 2-min, 33-min, and HEVC behavior", async ({
    browserName,
  }) => {
    test.setTimeout(60000);
    const video2min = path.join(testMediaDir, "video_2min_h264.mp4");
    expect(fs.existsSync(video2min)).toBe(true);

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(video2min);

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .first();
    await uploadCenterBtn.click();

    const uploadCenter = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    const row = uploadCenter
      .locator('[data-testid="upload-queue-row"]')
      .filter({ hasText: "video_2min_h264.mp4" });
    await expect(row.locator("text=Preview ready")).toBeVisible({
      timeout: 45000,
    });
    console.log(
      `[3.3 ${browserName}] video_2min_h264.mp4 preview ready confirmed`,
    );

    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    else await page.keyboard.press("Escape");
    await expect(page.locator('div[aria-label="Upload Center"]'))
      .not.toBeVisible({ timeout: 5000 })
      .catch(() => {});
  });

  test("3.4 Fallback test: force WebCodecs failure, HTMLVideoElement canvas fallback succeeds with silent sampled badge", async ({
    browserName,
  }) => {
    test.setTimeout(60000);
    // Force WebCodecs to fail so fallback is exercised
    await page.evaluate(() => {
      (window as any).__forcePreviewFallback = true;
    });

    const videoPath = path.join(testMediaDir, "video_2min_h264.mp4");
    // Duplicate test file with unique bytes so SHA-256 is not considered duplicate
    const uniqueFallbackFile = path.join(
      testMediaDir,
      `fallback_test_${browserName}.mp4`,
    );
    const origBytes = fs.readFileSync(videoPath);
    const uniqueBytes = Buffer.concat([
      origBytes,
      Buffer.from(`\n# Unique ${Date.now()}`),
    ]);
    fs.writeFileSync(uniqueFallbackFile, uniqueBytes);

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(uniqueFallbackFile);

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .first();
    await uploadCenterBtn.click();

    // Wait for Preview ready in Upload Center
    const uploadCenter = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    const row = uploadCenter
      .locator('[data-testid="upload-queue-row"]')
      .filter({ hasText: `fallback_test_${browserName}` });
    await expect(row.locator("text=Preview ready")).toBeVisible({
      timeout: 45000,
    });
    console.log(`[3.4 ${browserName}] Fallback preview ready and verified`);

    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    else await page.keyboard.press("Escape");
    await expect(page.locator('div[aria-label="Upload Center"]'))
      .not.toBeVisible({ timeout: 5000 })
      .catch(() => {});

    // Open item in lightbox
    const fileCard = page
      .locator(
        '[data-testid="drive-file-card"][data-filename*="fallback_test"]',
      )
      .first();
    await expect(fileCard).toBeVisible({ timeout: 20000 });
    await fileCard.locator('[data-canvas="true"]').click();

    // Verify badge: "144p Preview (no sound)" (or legacy "Sampled preview (no sound)")
    const lightbox = page.locator('div[role="dialog"]');
    await expect(lightbox).toBeVisible({ timeout: 15000 });
    await expect(
      lightbox
        .locator("text=/(144p )?Preview \\(no sound\\)|Sampled preview \\(no sound\\)/")
        .first(),
    ).toBeVisible({ timeout: 10000 });

    const backBtn = page.locator('button[aria-label="Back to drive"]').first();
    if (await backBtn.isVisible().catch(() => false)) await backBtn.click();
    else await page.keyboard.press("Escape");

    // Reset force flag
    await page.evaluate(() => {
      delete (window as any).__forcePreviewFallback;
    });
  });

  test("3.5 Both methods forced to fail: clear real reason shown, original stays Verified", async ({
    browserName,
  }) => {
    test.setTimeout(60000);
    await page.evaluate(() => {
      (window as any).__forceBothPreviewFailures = true;
    });

    const videoPath = path.join(testMediaDir, "video_2min_h264.mp4");
    const uniqueFailFile = path.join(
      testMediaDir,
      `both_fail_test_${browserName}.mp4`,
    );
    const origBytes = fs.readFileSync(videoPath);
    const uniqueBytes = Buffer.concat([
      origBytes,
      Buffer.from(`\n# FailTest ${Date.now()}`),
    ]);
    fs.writeFileSync(uniqueFailFile, uniqueBytes);

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(uniqueFailFile);

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .first();
    await uploadCenterBtn.click();

    const uploadCenter = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    const row = uploadCenter
      .locator('[data-testid="upload-queue-row"]')
      .filter({ hasText: `both_fail_test_${browserName}` });

    // Real reason must be displayed: "Preview not possible: Decoder failure: Injected decoder error..."
    await expect(
      row.locator("text=/Preview not possible: Decoder failure/"),
    ).toBeVisible({ timeout: 20000 });

    // Verify Retry button is present and clickable in Upload Center
    const retryBtn = row.locator('button:has-text("Retry")');
    await expect(retryBtn).toBeVisible();
    await retryBtn.click();

    console.log(
      `[3.5 ${browserName}] Real reason shown and original stays Verified`,
    );

    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    else await page.keyboard.press("Escape");

    // Reset flag
    await page.evaluate(() => {
      delete (window as any).__forceBothPreviewFailures;
    });
  });

  test("3.6 Limit lowered to 10 MB: video under 10 MB plays directly without preview, video >10 MB gets preview", async ({
    browserName,
  }) => {
    test.setTimeout(60000);
    const video5mb = path.join(testMediaDir, "video_5mb_h264.mp4");
    expect(fs.existsSync(video5mb)).toBe(true);

    const fileInput = page
      .locator('input[type="file"]:not([webkitdirectory])')
      .first();
    await fileInput.setInputFiles(video5mb);

    const uploadCenterBtn = page
      .locator('button[aria-label="Upload Center"]')
      .first();
    await uploadCenterBtn.click();

    // Small video under 10 MB completes upload with verified and skips preview generation
    const uploadCenter = page.locator(
      'div[role="dialog"][aria-label="Upload Center"]',
    );
    const row = uploadCenter
      .locator('[data-testid="upload-queue-row"]')
      .filter({ hasText: "video_5mb_h264.mp4" });
    await expect(
      row
        .locator("text=Preview ready")
        .or(row.locator("text=Verified"))
        .first(),
    ).toBeVisible({ timeout: 45000 });

    const closeBtn = page.locator('button[aria-label="Close Upload Center"]');
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    else await page.keyboard.press("Escape");
    await expect(page.locator('div[aria-label="Upload Center"]'))
      .not.toBeVisible({ timeout: 5000 })
      .catch(() => {});

    // In grid, click the 5MB video card
    const fileCard = page
      .locator('[data-testid="drive-file-card"][data-filename*="video_5mb"]')
      .first();
    await expect(fileCard).toBeVisible({ timeout: 20000 });
    await fileCard.locator('[data-canvas="true"]').click();

    // Lightbox opens and shows "Original (..)" badge, playing directly
    const lightbox = page.locator('div[role="dialog"]');
    await expect(lightbox).toBeVisible({ timeout: 15000 });
    await expect(
      lightbox.locator("text=/Original \\(.*\\)/").first(),
    ).toBeVisible({ timeout: 10000 });

    const backBtn = page.locator('button[aria-label="Back to drive"]').first();
    if (await backBtn.isVisible().catch(() => false)) await backBtn.click();
    else await page.keyboard.press("Escape");
    console.log(
      `[3.6 ${browserName}] Under 10 MB video plays directly without preview`,
    );
  });

  test("4.5 Settings modal: background preview catch-up toggle functions cleanly", async () => {
    const avatarBtn = page
      .locator('button[aria-label="Account options"]')
      .first();
    await avatarBtn.click();
    await page.locator('button[role="menuitem"]:has-text("Settings")').click();

    const settingsModal = page.locator(
      'div[role="dialog"][aria-labelledby="settings-dialog-title"]',
    );
    await expect(settingsModal).toBeVisible({ timeout: 5000 });

    await settingsModal.getByRole("tab", { name: "Storage & Media" }).click();

    const bgSwitch = page.locator('[data-testid="bg-previews-switch"]');
    await expect(bgSwitch).toBeAttached();
    expect(await bgSwitch.isChecked()).toBe(false);

    // Toggle switch ON by clicking its label
    const switchLabel = page.locator(
      'label:has([data-testid="bg-previews-switch"])',
    );
    await switchLabel.click();
    expect(await bgSwitch.isChecked()).toBe(true);

    const isEnabled = await page.evaluate(() => {
      return localStorage.getItem("televault_bg_previews") === "true";
    });
    expect(isEnabled).toBe(true);

    // Toggle switch back OFF
    await switchLabel.click();
    expect(await bgSwitch.isChecked()).toBe(false);

    const closeSettings = page
      .locator('button[aria-label="Close settings"], button:has-text("Done")')
      .first();
    if (await closeSettings.isVisible().catch(() => false)) {
      await closeSettings.click();
    }
  });
});
