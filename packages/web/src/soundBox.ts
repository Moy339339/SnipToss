import type { Shape } from "@sniptoss/core";
import type { Tool } from "./annotate";
import { cssZoom } from "./cssZoom";
import { shapeMarkup } from "./liveShape";

// Drawing a mark on the sound. The tools work over a waveform exactly as over the picture: a rectangle or an ellipse is dragged out, a freehand line
// follows the hand, an arrow is pulled from its tail to its head, and any of them may start anywhere (on the waveform, beside it, or in
// the canvas area outside a video's picture). Only what comes of it differs, because sound has a time and no place: the stretch of the
// waveform the stroke covers gets the mark (a box), or the moment an arrow points at (a pin).
// Two places take such a drag: the player (a press on or around the waveform) and the annotation layer (a press in a video's canvas area
// outside the picture); both draw the same stroke here and hand the result to the player

/** A point on screen */
export type ScreenPt = [number, number];

/** What a stroke comes to on the waveform, in screen x: a stretch, or a moment (left = right) */
export interface Landing {
  left: number;
  right: number;
}

/** The player with a waveform that can be marked right now (registered by VideoPlayer while it has one) */
export interface SoundHost {
  /** Where the waveform is on screen */
  band: () => DOMRect | undefined;
  /**
   * The stroke comes to this now (none: it is not on the waveform, or the drag ended); pointerX: where the hand is. Returns the
   * time or the two times it comes to, as text, for the readout beside the pointer
   */
  preview: (at?: Landing, pointerX?: number) => string | undefined;
  /** Released: the mark goes there */
  commit: (at: Landing) => void;
}
export const soundHost: { current?: SoundHost } = {};

/** The tools that draw a stroke on the sound (the pin is put with a click) */
export type StrokeTool = "rect" | "ellipse" | "pen" | "arrow";
export const strokeTool = (tool: Tool): StrokeTool | undefined =>
  tool === "rect" || tool === "ellipse" || tool === "pen" || tool === "arrow" ? tool : undefined;

/** Smaller than this (screen pixels) is a shaky click: the same sizes as for marks on the picture */
const MIN_BOX = 6;
const MIN_ARROW = 8;

/** The stroke as a shape in screen coordinates, as it is drawn while dragging. pts: from the press to where the hand is now */
export function strokeShape(tool: StrokeTool, pts: readonly ScreenPt[]): Shape {
  const [a, b] = [pts[0], pts[pts.length - 1]];
  if (tool === "rect" || tool === "ellipse")
    return { type: tool, x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) };
  if (tool === "arrow") return { type: "arrow", from: a, to: b };
  return { type: "path", points: pts as ScreenPt[] };
}

/**
 * What the stroke comes to on the waveform, if it reaches it at all. A rectangle, an ellipse or a freehand line: the stretch it covers, cut to the
 * waveform's width (a freehand line too narrow to be a stretch is a moment, at its middle). An arrow: the moment its head is at
 */
export function landing(tool: StrokeTool, pts: readonly ScreenPt[], band: DOMRect | undefined): Landing | undefined {
  if (!band || pts.length < 2) return undefined;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  if (box.bottom < band.top || box.top > band.bottom || box.right < band.left || box.left > band.right) return undefined;
  const inside = (x: number) => Math.min(Math.max(x, band.left), band.right);
  if (tool === "arrow") {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_ARROW) return undefined;
    return { left: inside(b[0]), right: inside(b[0]) };
  }
  const [left, right] = [inside(box.left), inside(box.right)];
  if (right - left >= MIN_BOX) return { left, right };
  if (tool !== "pen" || pts.length < 3) return undefined;
  const mid = (left + right) / 2;
  return { left: mid, right: mid };
}

const ENDS = ["pointerup", "pointercancel", "blur"] as const;
/** After the handlers of this event have run: a stroke still on the screen then was left behind */
const sweep = () =>
  setTimeout(() => {
    if (!live) return;
    soundHost.current?.preview();
    paintStroke();
  }, 0);

let live: SVGSVGElement | undefined;
let readout: HTMLDivElement | undefined;

/**
 * Draws the stroke being dragged, over everything and following the hand, the way AnnotationLayer draws one on the picture (the same
 * markup), and beside the pointer the readout: on the picture it gives pixels, here the time the stroke comes to (`label`; none while
 * the stroke is not on the waveform). No tool = the drag is over
 */
export function paintStroke(tool?: StrokeTool, pts: readonly ScreenPt[] = [], color = "", width = 2, label?: string) {
  if (!tool || pts.length < 2) {
    live?.remove();
    readout?.remove();
    live = readout = undefined;
    for (const type of ENDS) removeEventListener(type, sweep, true);
    return;
  }
  // Whoever draws it takes it away when the drag ends. Should that release never reach them (the window lost the mouse, the press was
  // interrupted), it goes with the next release anywhere, rather than stay on the screen
  if (!live) for (const type of ENDS) addEventListener(type, sweep, true);
  if (!readout) {
    readout = document.createElement("div");
    readout.className = "annot-readout sound-readout";
    readout.append(document.createElement("b"));
    document.body.append(readout);
  }
  const [x, y] = pts[pts.length - 1];
  const zoom = cssZoom();
  readout.firstElementChild!.textContent = label ?? "";
  readout.style.left = `${x / zoom}px`;
  readout.style.top = `${y / zoom}px`;
  readout.classList.toggle("is-on", !!label);
  // Near the right / bottom edge of the window it flips to the other side of the pointer, as on the picture
  readout.classList.toggle("flip-x", x + (18 + readout.offsetWidth) * zoom > innerWidth - 4);
  readout.classList.toggle("flip-y", y + (30 + readout.offsetHeight) * zoom > innerHeight - 4);
  if (!live) {
    live = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    live.setAttribute("class", "sound-stroke-live");
    live.append(document.createElementNS("http://www.w3.org/2000/svg", "g"));
    document.body.append(live);
  }
  // Screen pixels inside: the interface size is a CSS zoom on the page, which would scale the stroke and its width with it
  const g = live.firstElementChild!;
  g.setAttribute("transform", `scale(${1 / cssZoom()})`);
  g.innerHTML = shapeMarkup(strokeShape(tool, pts), 1, 1, color || "var(--mark)", width + 0.5);
}
