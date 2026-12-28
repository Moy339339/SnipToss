import { useEffect, useRef, useState } from "react";
import { barsInView, fullScale } from "./audioTrack";
import { watchPeaks, type Peaks } from "./audioPeaks";

/**
 * The waveform of the item at `url` as it is read (audioPeaks.ts): undefined = not known yet (or not asked for: no url), null = the file
 * has no sound that can be drawn
 */
export function usePeaks(url: string | undefined, bytes: number): Peaks | null | undefined {
  const [state, setState] = useState<{ url: string; peaks: Peaks | null }>();
  useEffect(() => {
    if (!url) return;
    return watchPeaks(url, bytes, (peaks) => setState({ url, peaks }));
  }, [url, bytes]);
  return state && state.url === url ? state.peaks : undefined;
}

/** One bar and the gap after it, in CSS pixels: thin bars read as a waveform at 24 pixels high as well as at 160 */
const BAR = 2;
const PITCH = 3;

/**
 * The waveform as thin bars, on two canvases one over the other: all of it in a quiet neutral, and the same again in the accent color,
 * clipped at the playhead. The clip follows --played-view (0–1 across what is in view), which the player sets on an ancestor every
 * frame: nothing is redrawn while playing. The colors are each canvas's CSS `color`.
 * from / to (0–1 of the duration): the part in view when the player is zoomed in; all of it by default
 */
export function Waveform(props: { peaks: Peaks; from?: number; to?: number; standing?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLCanvasElement>(null);
  const lit = useRef<HTMLCanvasElement>(null);
  const { peaks, from = 0, to = 1, standing = false } = props;

  useEffect(() => {
    const el = box.current!;
    const draw = () => {
      // The canvas has as many pixels as the screen shows it with (the interface size and the display's scale both count), so bars stay sharp
      const r = el.getBoundingClientRect();
      const unit = r.width / (el.clientWidth || 1);
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(r.width * dpr);
      const h = Math.round(r.height * dpr);
      if (!w || !h) return;
      const pitch = PITCH * unit * dpr;
      const bar = Math.max(1, Math.round(BAR * unit * dpr));
      const count = Math.max(1, Math.floor(w / pitch));
      const { heights, shift } = barsInView(peaks.amp, from, to, count, fullScale(peaks.amp));
      // Bars beyond what has been read so far are not drawn yet: the waveform of a long file grows from the left
      const upTo = ((peaks.read - from) / (to - from)) * count + shift;
      for (const canvas of [all.current!, lit.current!]) {
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext("2d")!;
        g.fillStyle = getComputedStyle(canvas).color;
        for (let i = 0; i < heights.length && i < upTo; i++) {
          if (heights[i] < 0) break; // past the end of the sound
          // Silence is a row of dots, so the line of time is there even where nothing sounds
          const height = Math.max(bar, Math.round(heights[i] * h));
          g.beginPath();
          g.roundRect(Math.round((i - shift) * pitch), standing ? h - height : Math.round((h - height) / 2), bar, height, bar / 2);
          g.fill();
        }
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [peaks, from, to, standing]);

  return (
    <div className="wave" ref={box} data-read={peaks.read >= 1 ? "all" : "part"}>
      <canvas className="wave-all" ref={all} />
      <div className="wave-played">
        <canvas className="wave-lit" ref={lit} />
      </div>
    </div>
  );
}
