import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useIntl } from "react-intl";
import { useShortcuts } from "./commandKeys";
import { cssZoom } from "./cssZoom";
import { Demo, type DemoScene } from "./Demo";
import { KeepPunctuation } from "./KeepPunctuation";
import { useKeys } from "./keys";
import { platform } from "./host";
import { HINT_TARGETS, isNews, placeNear, visibleBox, type HintId, type Side } from "./onboarding";

/** 8 from the control and 8 from the window edge (scaled with the interface size) */
const GAP = 8;
const EDGE = 8;
/** The little caret stays at least this far from the left and right edges of the hint (so it doesn't hit the rounded corners) */
const CARET_INSET = 16;

/**
 * Which side of the control the hint goes on: the copy button is at the very bottom of the notes panel, so above; timestamped comment is
 * in the toolbar, and Capture in the title bar, so below; a waveform (a sound file's in the middle of the canvas, a video's on the play bar at the bottom) has room above; a drawing's hint goes wherever the canvas leaves room
 */
const SIDES: Record<HintId, Side[]> = {
  copy: ["above", "below"],
  video: ["below", "above"],
  audio: ["above", "below"],
  drawing: ["below", "above"],
  capture: ["below", "above"],
  pin: ["below", "above"],
  // The mark's box runs down and to the right of its badge, and the composer sits on its right: above, else to the left, leaves both in view
  color: ["above", "left", "below"],
  record: ["below", "above"],
};
/** The hints that play an animation of the feature above their words (Demo.tsx) */
const DEMOS: Partial<Record<HintId, DemoScene>> = {
  // Where the shell records the screen, Screen Capture is a screenshot or a recording: the animation acts out both, one after the other
  capture: platform === "mac" ? "capture" : "screen",
  record: "record",
  copy: "kinds",
  video: "video",
  audio: "audio",
  drawing: "drawing",
  pin: "pin",
  color: "color",
};

/**
 * A hint shown once next to a feature the first time it is used (onboarding.ts). No dimming, no focus stealing, no blocking:
 * a press elsewhere (which goes through as usual), Esc and "OK" all dismiss it; it also goes away when the control disappears
 * (notes panel collapsed, item switched). The little caret points at the middle of the control. Screen readers announce it (role="status").
 * Whoever has had enough of them turns them all off from any one: "Turn Off Beginner Mode" (onBeginnerOff)
 */
export function Hint(props: {
  id: HintId;
  target?: string;
  captureKeys?: string;
  onClose: () => void;
  onBeginnerOff?: () => void;
  /** A new feature's Try button (NEWS in onboarding.ts): what it does after the hint closes */
  onTry?: () => void;
}) {
  const intl = useIntl();
  const { text } = useShortcuts();
  const el = useRef<HTMLDivElement>(null);
  const news = isNews(props.id);
  const close = useEffectEvent(() => props.onClose());

  /** Position it; returns false when the control is gone */
  const place = useEffectEvent(() => {
    const box = el.current;
    const r = visibleBox(props.target ?? HINT_TARGETS[props.id]);
    if (!box) return true;
    if (!r) return false;
    const z = cssZoom();
    const area = { left: EDGE * z, top: EDGE * z, right: innerWidth - EDGE * z, bottom: innerHeight - EDGE * z };
    const size = { w: box.offsetWidth * z, h: box.offsetHeight * z };
    const at = placeNear(r, size, area, GAP * z, SIDES[props.id]);
    const caret = Math.max(CARET_INSET * z, Math.min((r.left + r.right) / 2 - at.x, size.w - CARET_INSET * z));
    box.style.left = `${Math.round(at.x / z)}px`;
    box.style.top = `${Math.round(at.y / z)}px`;
    box.style.setProperty("--caret-x", `${Math.round(caret / z)}px`);
    box.dataset.side = at.side;
    box.style.visibility = "";
    return true;
  });
  useLayoutEffect(() => {
    if (!place()) close();
  }, []);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      if (!place()) return close();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  // A press elsewhere dismisses it, and the press still reaches its target as usual (same as the color row after hitting a mark)
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!el.current?.contains(e.target as Node)) close();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);
  useKeys({ Escape: () => props.onClose() }, { first: true });

  return createPortal(
    <div
      ref={el}
      className="hint"
      role="status"
      data-hint={props.id}
      data-demo={DEMOS[props.id] ? "" : undefined}
      style={{ visibility: "hidden" }}
    >
      {DEMOS[props.id] && <Demo scene={DEMOS[props.id]!} />}
      <div className="hint-text">
        {/* A new feature: a quiet "New" over its name; the sentence below it is in the secondary color, so the name leads */}
        {news && (
          <>
            <div className="hint-new">{intl.formatMessage({ id: "hint.new" })}</div>
            <div className="hint-title">{intl.formatMessage({ id: `hint.${props.id}.title` })}</div>
          </>
        )}
        <div className={news ? "hint-body" : undefined}>
          <KeepPunctuation>
            {intl.formatMessage(
              { id: props.id === "capture" && !props.captureKeys ? "hint.captureNoKey" : `hint.${props.id}` },
              // Do not break the shortcut in the middle ("Ctrl Alt" / "A"): non-breaking spaces between key names
              {
                app: intl.formatMessage({ id: "brand.name" }),
                keys: (props.captureKeys ?? "").replaceAll(" ", String.fromCharCode(0xa0)),
                // The timestamped comment's key, for the hint on videos
                key: text("note.timed").replaceAll(" ", String.fromCharCode(0xa0)) || "none",
              },
            )}
          </KeepPunctuation>
        </div>
      </div>
      <div className="hint-actions">
        {/* A new feature is not a beginner's tip: no way to turn beginner mode off from it */}
        {props.onBeginnerOff && !news && (
          <button className="btn btn-ghost btn-small hint-off" onClick={props.onBeginnerOff}>
            {intl.formatMessage({ id: "hint.beginnerOff" })}
          </button>
        )}
        <button className="btn btn-secondary btn-small" onClick={props.onClose}>
          {intl.formatMessage({ id: "app.toast.gotIt" })}
        </button>
        {news && props.onTry && (
          <button
            className="btn btn-primary btn-small"
            onClick={() => {
              props.onClose();
              props.onTry!();
            }}
          >
            {intl.formatMessage({ id: `hint.${props.id}.try` })}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}
