import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

describe('PWA Manifest & Configuration Verification (Section 3.3)', () => {
  const publicDir = path.resolve(__dirname, '../public');
  const manifestPath = path.join(publicDir, 'manifest.webmanifest');
  const indexHtmlPath = path.resolve(__dirname, '../index.html');

  it('provides a valid manifest.webmanifest with all required PWA fields', () => {
    expect(fs.existsSync(manifestPath)).toBe(true);

    const rawContent = fs.readFileSync(manifestPath, 'utf8');
    let manifest: any;
    expect(() => {
      manifest = JSON.parse(rawContent);
    }).not.toThrow();

    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#1E1F20');
    expect(manifest.background_color).toBeTruthy();

    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

    const has192 = manifest.icons.some((i: any) => i.sizes.includes('192x192'));
    const has512 = manifest.icons.some((i: any) => i.sizes.includes('512x512'));
    expect(has192).toBe(true);
    expect(has512).toBe(true);

    // Verify all referenced icon files exist in public/
    for (const icon of manifest.icons) {
      const relPath = icon.src.replace(/^\//, '');
      const iconPath = path.join(publicDir, relPath);
      expect(fs.existsSync(iconPath)).toBe(true);
    }
  });

  it('links manifest.webmanifest and theme-color meta tags in index.html', () => {
    expect(fs.existsSync(indexHtmlPath)).toBe(true);
    const html = fs.readFileSync(indexHtmlPath, 'utf8');

    expect(html).toContain('rel="manifest"');
    expect(html).toContain('href="/manifest.webmanifest"');
    expect(html).toContain('name="theme-color"');
    expect(html).toContain('#1E1F20');
  });
});
