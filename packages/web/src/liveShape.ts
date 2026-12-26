import type { Shape } from "@sniptoss/core";

// The preview of a mark while it is being drawn: one way of drawing it, wherever the drag is (on the picture in AnnotationLayer, over a
// waveform in soundBox.ts)

/** Line width in screen px: multiplied by --inv-zoom to cancel the canvas zoom (1 outside a zoomed canvas) */
export function screenWidth(px: number) {
  return `calc(${px}px * var(--inv-zoom, 1))`;
}

/**
 * SVG string for the preview while dragging (drawn the same way as ShapeView): the line in the mark color on a dark casing. A rectangle
 * or an ellipse is a solid frame, as it is in the capture overlay and once it is placed. Coordinates are 0–1 of a w × h area (pass 1 × 1 for
 * coordinates already in the SVG's own units)
 */
export function shapeMarkup(s: Shape, w: number, h: number, color: string, width: number): string {
  let geo: string;
  switch (s.type) {
    case "rect":
      geo = `<rect x="${s.x * w}" y="${s.y * h}" width="${s.w * w}" height="${s.h * h}"`;
      break;
    case "ellipse":
      geo = `<ellipse cx="${(s.x + s.w / 2) * w}" cy="${(s.y + s.h / 2) * h}" rx="${(s.w / 2) * w}" ry="${(s.h / 2) * h}"`;
      break;
    case "arrow":
      geo = `<line x1="${s.from[0] * w}" y1="${s.from[1] * h}" x2="${s.to[0] * w}" y2="${s.to[1] * h}"`;
      break;
    case "path":
      geo = `<polyline points="${s.points.map(([x, y]) => `${x * w},${y * h}`).join(" ")}"`;
      break;
    default:
      return "";
  }
  const line = `fill="none" stroke-linecap="round" stroke-linejoin="round"`;
  return (
    `${geo} ${line} style="stroke: var(--casing); stroke-width: ${screenWidth(width + 2)}"/>` +
    `${geo} ${line} stroke="${color}" style="stroke-width: ${screenWidth(width)}"/>` +
    (s.type === "arrow" ? headMarkup(s.from[0] * w, s.from[1] * h, s.to[0] * w, s.to[1] * h, color) : "")
  );
}

/**
 * An arrow's head, at its end and pointing along it: the same head as on a placed arrow (ShapeView), a fixed size on screen. It is there
 * while the arrow is being pulled out too, so it can be seen what it points at
 */
function headMarkup(x1: number, y1: number, x2: number, y2: number, color: string): string {
  const deg = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
  return (
    `<path d="M0 0 L-14 -7 L-14 7 Z" fill="${color}" style="transform: translate(${x2}px, ${y2}px) rotate(${deg}deg) ` +
    `scale(var(--inv-zoom, 1)); stroke: var(--casing); stroke-width: 2; stroke-linejoin: round; paint-order: stroke"/>`
  );
}
