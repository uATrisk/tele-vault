import { describe, it, expect } from "vitest";
import {
  calculateZoomFactor,
  clampZoom,
  calculatePointerCenteredPan,
  calculateBaseFitDimensions,
  clampPanToViewport,
} from "./imageZoom";

describe("Image Zoom & Pan Utilities", () => {
  it("calculates exponential zoom factors for macOS trackpad pinch gestures", () => {
    // Negative deltaY on pinch out (zoom in)
    const zoomInFactor = calculateZoomFactor(-10, true);
    expect(zoomInFactor).toBeGreaterThan(1);
    expect(zoomInFactor).toBeCloseTo(1.1618, 3);

    // Positive deltaY on pinch in (zoom out)
    const zoomOutFactor = calculateZoomFactor(10, true);
    expect(zoomOutFactor).toBeLessThan(1);
    expect(zoomOutFactor).toBeCloseTo(0.8607, 3);
  });

  it("calculates standard wheel zoom step factors", () => {
    expect(calculateZoomFactor(-100, false)).toBe(1.15);
    expect(calculateZoomFactor(100, false)).toBe(0.87);
  });

  it("calculates smooth continuous two-finger scroll zoom factors", () => {
    // Micro tick from trackpad two-finger scroll
    const factorIn = calculateZoomFactor(-8, false);
    expect(factorIn).toBeGreaterThan(1);
    expect(factorIn).toBeCloseTo(Math.exp(8 * 0.005), 4);

    const factorOut = calculateZoomFactor(8, false);
    expect(factorOut).toBeLessThan(1);
    expect(factorOut).toBeCloseTo(Math.exp(-8 * 0.005), 4);
  });

  it("clamps zoom within bounds and cleanly snaps near 1.0", () => {
    expect(clampZoom(0.3)).toBe(0.5);
    expect(clampZoom(0.5)).toBe(0.5);
    expect(clampZoom(0.75)).toBe(0.75);
    expect(clampZoom(1.02)).toBe(1);
    expect(clampZoom(0.98)).toBe(1);
    expect(clampZoom(2.555)).toBe(2.56);
    expect(clampZoom(10)).toBe(6);
  });

  it("calculates pointer-centered pan projections accurately", () => {
    const prevPan = { x: 0, y: 0 };
    // Cursor located 100px to the right of container center
    const cursorOffset = { x: 100, y: 50 };
    const prevZoom = 1;
    const nextZoom = 2;

    const newPan = calculatePointerCenteredPan(
      prevPan,
      cursorOffset,
      prevZoom,
      nextZoom,
    );

    // When zooming 2x centered at +100px, pan moves by -100px so the point stays under cursor
    expect(newPan.x).toBe(-100);
    expect(newPan.y).toBe(-50);
  });

  it("resets pan to (0, 0) when zooming back to 1x or below", () => {
    const prevPan = { x: -150, y: -80 };
    const cursorOffset = { x: 100, y: 50 };
    const newPan = calculatePointerCenteredPan(prevPan, cursorOffset, 2, 1);
    expect(newPan).toEqual({ x: 0, y: 0 });
  });

  it("calculates base aspect-fit dimensions correctly for landscape and portrait", () => {
    const container = { width: 1000, height: 800 };

    // Landscape image
    const landscape = { width: 2000, height: 1000 };
    const fitLandscape = calculateBaseFitDimensions(container, landscape);
    expect(fitLandscape.width).toBe(900);
    expect(fitLandscape.height).toBe(450);

    // Portrait image
    const portrait = { width: 1000, height: 2000 };
    const fitPortrait = calculateBaseFitDimensions(container, portrait);
    expect(fitPortrait.height).toBe(640);
    expect(fitPortrait.width).toBe(320);
  });

  it("clamps pan so image cannot be dragged completely off-screen", () => {
    const container = { width: 1000, height: 800 };
    const image = { width: 1000, height: 1000 };

    // At zoom 1, pan is always locked to (0, 0)
    expect(
      clampPanToViewport({ x: 500, y: 500 }, 1, container, image),
    ).toEqual({ x: 0, y: 0 });

    // At zoom 3, excessive pan is constrained within allowable bounds
    const extremePan = { x: 99999, y: -99999 };
    const clamped = clampPanToViewport(extremePan, 3, container, image);

    expect(clamped.x).toBeLessThan(extremePan.x);
    expect(clamped.y).toBeGreaterThan(extremePan.y);
  });
});
