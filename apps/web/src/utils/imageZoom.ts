/**
 * Image Zoom & Pan Math Utilities
 * Powers pointer-centered zooming, trackpad pinch sensitivity,
 * and boundary-constrained image panning for DrivePreview.
 */

export interface Dimensions {
  width: number;
  height: number;
}

export interface Coordinates {
  x: number;
  y: number;
}

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 6;
export const OVERSCROLL_MARGIN = 120;

/**
 * Calculates zoom multiplier based on wheel or trackpad pinch event.
 * Handles:
 * 1. Trackpad pinch gestures in Chrome/Edge/Firefox (ctrlKey=true, continuous deltaY).
 * 2. Continuous two-finger scroll on trackpads / Magic Mouse (small deltaY without modifier).
 * 3. Stepped physical mouse wheel notches (discrete deltaY >= 50).
 */
export function calculateZoomFactor(
  deltaY: number,
  isTrackpadPinch: boolean,
): number {
  if (isTrackpadPinch) {
    return Math.exp(-deltaY * 0.015);
  }

  // Continuous two-finger swipe or smooth touch-surface mouse scroll
  if (Math.abs(deltaY) < 50) {
    return Math.exp(-deltaY * 0.005);
  }

  // Stepped physical mouse wheel notch (standard clicky mouse wheel sends ~100 deltaY)
  return deltaY < 0 ? 1.15 : 0.87;
}

/**
 * Clamps zoom value between min and max.
 * Automatically snaps to 1 when within 0.03 of 100% scale.
 */
export function clampZoom(
  zoom: number,
  min: number = MIN_ZOOM,
  max: number = MAX_ZOOM,
): number {
  const bounded = Math.min(Math.max(zoom, min), max);
  if (Math.abs(bounded - 1) < 0.03) {
    return 1;
  }
  return parseFloat(bounded.toFixed(2));
}

/**
 * Calculates new pan coordinates centered on cursor position,
 * so zooming in stays anchored on the user's focus point.
 */
export function calculatePointerCenteredPan(
  prevPan: Coordinates,
  cursorCenterOffset: Coordinates,
  prevZoom: number,
  nextZoom: number,
): Coordinates {
  if (nextZoom <= 1) {
    return { x: 0, y: 0 };
  }
  const zoomRatio = nextZoom / prevZoom;
  return {
    x: cursorCenterOffset.x - (cursorCenterOffset.x - prevPan.x) * zoomRatio,
    y: cursorCenterOffset.y - (cursorCenterOffset.y - prevPan.y) * zoomRatio,
  };
}

/**
 * Computes the aspect-fit base dimensions of an image within a container.
 */
export function calculateBaseFitDimensions(
  container: Dimensions,
  image: Dimensions,
): Dimensions {
  const containerW = container.width || 800;
  const containerH = container.height || 600;
  const naturalW = image.width || containerW;
  const naturalH = image.height || containerH;

  const containerAspect = containerW / (containerH || 1);
  const imgAspect = naturalW / (naturalH || 1);

  let baseW = containerW * 0.9;
  let baseH = containerH * 0.8;
  if (imgAspect > containerAspect) {
    baseW = Math.min(containerW * 0.9, naturalW);
    baseH = baseW / imgAspect;
  } else {
    baseH = Math.min(containerH * 0.8, naturalH);
    baseW = baseH * imgAspect;
  }

  return { width: baseW, height: baseH };
}

/**
 * Clamps pan coordinates so the image cannot be dragged completely off-screen.
 */
export function clampPanToViewport(
  candidatePan: Coordinates,
  zoom: number,
  container: Dimensions,
  image: Dimensions,
  overscrollMargin: number = OVERSCROLL_MARGIN,
): Coordinates {
  if (zoom <= 1.01) {
    return { x: 0, y: 0 };
  }

  const base = calculateBaseFitDimensions(container, image);
  const scaledW = base.width * zoom;
  const scaledH = base.height * zoom;

  const maxPanX = Math.max(
    0,
    (scaledW - container.width) / 2 + overscrollMargin,
  );
  const maxPanY = Math.max(
    0,
    (scaledH - container.height) / 2 + overscrollMargin,
  );

  return {
    x: Math.max(-maxPanX, Math.min(maxPanX, candidatePan.x)),
    y: Math.max(-maxPanY, Math.min(maxPanY, candidatePan.y)),
  };
}
