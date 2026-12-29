import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useIntl } from "react-intl";
import { fpsLabel, onSound, type Annotation } from "@sniptoss/core";
import { Ambient } from "./Ambient";
import type { Tool } from "./annotate";
import { logError, platform } from "./host";
import { useCommands, useShortcuts } from "./commandKeys";
import { placeStyle } from "./markColors";
import { landing, paintStroke, soundHost, strokeTool, type Landing, type ScreenPt, type SoundHost, type StrokeTool } from "./soundBox";
import { markFade } from "./markFade";
import { cssZoom } from "./cssZoom";
import { DEFAULT_PREFS, usePrefs, WAVE_HEIGHTS } from "./prefs";
import { scrubber, wantedTime, type Scrubber } from "./scrub";
import { clock, nextTimeFormat, timeText as noteTime, type TimeFormat } from "./timeFormat";
import { ContextMenu } from "./Menu";
import { layoutBadges } from "./trackBadges";
import { setExactFrameRate, videoHeader } from "./videoHeader";
import { usePeaks, Waveform } from "./Waveform";
import { ZoomView } from "./ZoomView";

const RATES = [0.25, 0.5, 1, 1.5, 2];
/** On a waveform, a press this close to the playhead (screen pixels, either side) takes hold of it */
const HEAD_GRAB = 6;
/** How close (screen pixels) to an end of a box on the waveform, or to a pin, the pointer takes hold of it */
const MARK_GRAB = 5;

/**
 * Where each video last stopped (keyed by URL, valid while the app is open). The player is unmounted entirely when the item changes,
 * so coming back resumes from the last position (otherwise after scrubbing, moving to the next item and returning, it would start over from the beginning)
 */
const lastTime = new Map<string, number>();

/** How far in a waveform is zoomed: zoomed = less than all of it is in view; closest = as far in as it goes */
export interface WaveView {
  zoomed: boolean;
  closest: boolean;
}

export interface SeekRequest {
  time: number;
  /** Makes a request count even when the same time is requested twice in a row */
  nonce: number;
}

/**
 * The address the player loads a sound file from. The Mac shell is asked for a version its system player reads safely (`play=1`): it
 * hands a WAV over in a QuickTime movie, the same samples (the system's WAVE reader can deadlock WebKit's media process when the file
 * comes from the app's own scheme; PlayableAudio.swift). The waveform still reads the file itself
 */
function playableSrc(src: string) {
  return platform === "mac" ? `${src}${src.includes("?") ? "&" : "?"}play=1` : src;
}

/** Seconds before the end that still count as standing at the end when Play is pressed (less than a frame) */
const END_SLACK = 0.01;

/** The bar shows all of the duration (view) */
const ALL = { zoom: 1, from: 0 };

/**
 * A video player with a custom control bar. A sound file is played by it too (`audio`): there is no picture, so the bar itself, drawn
 * large as the file's waveform, is what the canvas shows.
 * Things that change every frame, such as the playhead and timecode, are set on the DOM directly, not through React state, to avoid re-rendering the whole page during playback.
 */
export function VideoPlayer(props: {
  src: string;
  /** The file's size in bytes: how its waveform is read depends on it (audioPeaks.ts) */
  bytes: number;
  /** A sound file: no picture and no marks on it; the waveform fills the canvas, and dragging across it marks a span of time */
  audio?: boolean;
  /** A span was dragged out on the waveform of a sound file (seconds; box = where it is on screen, for placing the composer next to it) */
  onRange?: (time: { start: number; end?: number }, box: { left: number; top: number; right: number; bottom: number }) => void;
  /** A mark on the sound was double-clicked (Select tool): its note is opened for editing */
  onMarkEdit?: (id: string) => void;
  /** A mark on the sound was moved or resized on the waveform (Select tool): its new time */
  onMarkMove?: (id: string, time: { start: number; end?: number }) => void;
  /** The mouse cursor of the marking tool in use (cursors.ts): on the waveform it is the same one as on the picture */
  waveCursor?: string;
  /** How far in the waveform is zoomed, for the menu (undefined: no waveform to zoom) */
  onWaveView?: (view: WaveView | undefined) => void;
  /**
   * What the tool in use does on the waveform (see press): "pin" puts a pin, "box" (rectangle, pen, arrow) draws a box, "hand" scrubs,
   * "select" (the default) seeks on a click, draws a box on a drag, moves and picks the marks, and scrubs by the playhead
   */
  waveTool?: Tool;
  /**
   * The time of the note being written: shown on the bar like a note's, without a number. sound: it is a mark on the sound (a pin or a
   * box on the waveform), drawn as one, with the number it will have and in its color
   */
  pending?: { start: number; end?: number; plain?: boolean; sound?: boolean; id?: string; index?: number; color?: string };
  annotations: Annotation[];
  seek?: SeekRequest;
  /** The caller needs the video element (screenshots, reading the current time): told when it is attached / detached, and the caller's ref is the caller's to write (same as Viewer's onMedia) */
  onMedia?: (el: HTMLVideoElement | null) => void;
  /**
   * The note layer on the canvas; t is the current time (refreshed a few times a second, enough to decide which notes to show), playing = currently playing
   * (marks light up briefly during playback, and only on their own frame when paused), fps = frame rate (to tell whether the paused frame is the mark's frame)
   */
  overlay?: (t: number, size: { w: number; h: number }, playing: boolean, fps: number) => ReactNode;
  onSize?: (size: { w: number; h: number }) => void;
  selectedId?: string;
  onMarkClick?: (id: string) => void;
  /** Cannot play (broken file, unsupported codec): code is the MediaError code */
  onError?: (code?: number) => void;
  /**
   * A click on blank canvas: if a note is selected, deselect it first (return true, and this click does not play); otherwise play / pause.
   * Consistent with images; if it played directly, clicking a blank spot while looking at a note on a paused frame would make the video run away from that frame
   */
  onBackgroundClick?: () => boolean;
  /**
   * The number each note has in the notes panel (index within its section; plain = a timestamped comment, a gray square there rather than
   * a colored circle): the play bar shows the same number on each note, so "1" on the bar is "1" in the panel
   */
  labels?: ReadonlyMap<string, { index: number; plain: boolean }>;
  /** The constant frame rate read from the file header (timeFormat.ts); null = read, but the rate varies or can't be had; undefined = not read yet */
  onFrameRate?: (fps: number | null | undefined) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const timeText = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const hoverTip = useRef<HTMLDivElement>(null);
  /** The hairline under the pointer on a waveform: the exact moment the bubble names */
  const hair = useRef<HTMLDivElement>(null);
  const rangeBand = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const hudTimer = useRef<number>(undefined);
  /**
   * Frame rate: for MP4 / MOV it is read from the file header (videoHeader.ts); when that fails it is estimated during playback from requestVideoFrameCallback, and 30 until estimated.
   * fromFile = it was read from the file, so no more estimating
   */
  const fps = useRef(30);
  const fromFile = useRef(false);
  /** The same frame rate for the note layer (refs are not read while rendering) */
  const [fpsNow, setFpsNow] = useState(30);
  const setFrameRate = (f: number) => {
    fps.current = f;
    setFpsNow(f);
  };
  /**
   * The frame rate when the header says it is constant: only then are timecode and frame numbers shown (timeFormat.ts). Kept apart from
   * fps, which stepping uses even when it was only estimated
   */
  const [exactFps, setExactFps] = useState<number>();
  /** The bar's width (pre-zoom pixels): how many numbers fit side by side above it (trackBadges.ts) */
  const [trackWidth, setTrackWidth] = useState(0);
  /** The note whose number the mouse is on (its span stands out), and the list a stack opened */
  const [hoverIds, setHoverIds] = useState<readonly string[]>([]);
  const [stackMenu, setStackMenu] = useState<{ x: number; y: number; ids: string[] }>();
  /** What paint writes the times in (it runs every frame outside React, so it reads this rather than state) */
  const shown = useRef<{ format: TimeFormat; fps?: number }>({ format: "seconds" });

  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [duration, setDuration] = useState(0);
  /** As wide as the whole duration at this zoom: what sits at a time is laid out on it, and the bar shows a window of it */
  const lane = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Where the playhead was (0–1) the last time it was drawn */
  const lastPlayed = useRef(0);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const [now, setNow] = useState(0);
  const syncNow = () => video.current && setNow(video.current.currentTime);
  /** The moments marks come on (shownAt's start - 0.04) and ranges end; paint refreshes `now` when playback crosses one */
  const markEdges = useRef<number[]>([]);
  const painted = useRef(0);
  useEffect(() => {
    markEdges.current = props.annotations.flatMap(({ anchor: { time } }) =>
      time ? [time.start - 0.04, ...(time.end !== undefined ? [time.end] : [])] : [],
    );
  }, [props.annotations]);
  const { prefs, setPrefs } = usePrefs();
  const intl = useIntl();
  const { tip: keyTip } = useShortcuts();
  // The sound's waveform, on the progress bar once it is asked for (the button beside the volume, the Playback menu, Settings; a sound file
  // always shows it, as its picture). null = no sound to draw: only the bar
  const wave = props.audio || prefs.waveform;
  const peaks = usePeaks(wave ? props.src : undefined, props.bytes);
  /**
   * What the bar shows of the duration: zoom (1 = all of it) and where the part in view starts (0–1 of the duration). Only a waveform
   * zooms: once it is put away the bar is all of the duration again, and so is the waveform when it comes back
   */
  // A video opened with the waveform on keeps room for it while its sound is read. When there turns out to be nothing to draw, the bar is
  // the plain one; but once the picture is up it does not move for that (a long recording with a silent track is read for a while)
  const [cameOn, setCameOn] = useState(prefs.waveform);
  if (cameOn && !prefs.waveform) setCameOn(false);
  // What was decided stays while the file is read again (replaced in place)
  const [pictureUp, setPictureUp] = useState(false);
  const [keepsRoom, setKeepsRoom] = useState<boolean>();
  // (a sound file is laid out by its waveform alone, whatever the switch for videos says)
  if (!props.audio && prefs.waveform && peaks === null && keepsRoom === undefined) setKeepsRoom(cameOn && pictureUp);
  if ((!prefs.waveform || peaks) && keepsRoom !== undefined) setKeepsRoom(undefined);
  const waveRoom = wave && (!!peaks || (peaks === undefined ? (keepsRoom ?? true) : !props.audio && cameOn && !!keepsRoom));
  const [zoomed, setView] = useState(ALL);
  if (!peaks && zoomed !== ALL) setView(ALL);
  const view = peaks ? zoomed : ALL;
  const viewRef = useRef(view);
  viewRef.current = view;

  // Volume and mute are stored in Settings (kept across videos and restarts). While dragging the slider only the video changes; the value is stored 300ms after the drag stops, so the settings file is not written at every step
  const [volume, setVolume] = useState(prefs.volume);
  useEffect(() => setVolume(prefs.volume), [prefs.volume]);
  useEffect(() => {
    const v = video.current;
    if (v) {
      v.volume = volume;
      v.muted = prefs.muted;
    }
  }, [volume, prefs.muted]);
  useEffect(() => {
    if (volume === prefs.volume) return;
    const t = window.setTimeout(() => setPrefs({ volume }), 300);
    return () => clearTimeout(t);
  }, [volume, prefs.volume, setPrefs]);
  const silent = prefs.muted || volume === 0;

  // The playhead and timecode show the moment being sought: while scrubbing, the picture may lag a bit behind, and the playhead follows the mouse first (scrub.ts)
  const paint = useCallback(() => {
    const v = video.current;
    if (!v || !v.duration) return;
    const t = wantedTime(v);
    const p = t / v.duration;
    if (fill.current) fill.current.style.transform = `scaleX(${p})`;
    head.current!.style.left = `${p * 100}%`;
    // The played part of the waveform is clipped at this (Waveform.tsx)
    track.current!.style.setProperty("--played", String(p));
    seekBar.current?.style.setProperty("--played", String(p));
    const vw = viewRef.current;
    track.current!.style.setProperty("--played-view", String(Math.min(1, Math.max(0, (p - vw.from) * vw.zoom))));
    // Zoomed in, the playhead has moved out of what is in view (playback ran past it, a jump went elsewhere): the view turns to it, a
    // little of what came before it still showing. Only when the playhead moved (zooming and panning away from it leave it where it
    // is), and not while the user holds the bar or the strip. After a jump the time read back is a rounding away from the one asked for:
    // that is not a move (it turned the view back to the playhead as soon as one zoomed in somewhere else)
    const moved = lastPlayed.current === undefined || Math.abs(p - lastPlayed.current) * v.duration >= 1e-3;
    if (moved) lastPlayed.current = p;
    if (moved && vw.zoom > 1 && !drag.current && !strip.current && (p < vw.from || p > vw.from + 1 / vw.zoom))
      setView((was) => ({ zoom: was.zoom, from: Math.min(Math.max(0, p - 0.1 / was.zoom), 1 - 1 / was.zoom) }));
    timeText.current!.textContent = clock(t, shown.current.format, shown.current.fps, v.duration >= 3600);
    // Marks lit for a moment during playback (Workspace's shownAt puts data-fade on them) fade out by media time, frame by frame
    for (const el of v.parentElement?.querySelectorAll<HTMLElement | SVGElement>("[data-fade]") ?? [])
      el.style.setProperty("--fade", String(markFade(t - Number(el.dataset.fade))));
    // Playback just crossed the moment a mark comes on: hand the overlay the time now rather than at the next timeupdate (up to 250 ms
    // later, some 7 frames, which showed the pin late and cut its lit second short)
    const before = painted.current;
    painted.current = t;
    if (!v.paused && t > before && markEdges.current.some((e) => e > before && e <= t)) setNow(v.currentTime);
    // No "buffered up to here" bar: the files are local, so buffering is meaningless, and a lit segment sitting at 0 seconds would look as if some of it had already played
  }, []);

  // Refresh the playhead every frame during playback
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      paint();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, paint]);

  // Estimate the frame rate: the media-time difference between adjacent frames during playback. Only estimate while playing: when stepping frame by frame while paused,
  // the difference between adjacent frames is exactly the step computed from the old frame rate, so the estimate would just confirm the old rate
  // (a 60fps video never played would keep stepping at 30, skipping two frames at a time)
  useEffect(() => {
    const v = video.current;
    if (!v || !("requestVideoFrameCallback" in v)) return;
    let last: { frames: number; time: number } | undefined;
    let handle = 0;
    const onFrame: VideoFrameRequestCallback = (_, meta) => {
      if (last && !v.paused && !fromFile.current && meta.presentedFrames - last.frames === 1) {
        const dt = meta.mediaTime - last.time;
        if (dt > 0.004 && dt < 0.2 && Math.round(1 / dt) !== fps.current) setFrameRate(Math.round(1 / dt));
      }
      last = { frames: meta.presentedFrames, time: meta.mediaTime };
      handle = v.requestVideoFrameCallback(onFrame);
    };
    handle = v.requestVideoFrameCallback(onFrame);
    return () => v.cancelVideoFrameCallback(handle);
  }, []);

  useEffect(() => {
    const v = video.current;
    if (v && props.seek) {
      v.pause();
      v.currentTime = props.seek.time;
    }
  }, [props.seek]);

  const { src } = props;
  // How to jump when scrubbing or holding an arrow key (scrub.ts). Ordered after the "remember where it stopped on unmount" effect: on unmount that one reads the target moment first, then this one cleans up
  const scrub = useRef<Scrubber>(undefined);

  // Read the frame rate and keyframes from the file header (re-read when the file changes, since the URL carries the modified time)
  /** exact: a constant rate; null = the header was read and gives none; undefined = not read yet */
  const tellFrameRate = useEffectEvent((exact: number | null | undefined) => {
    setExactFps(exact ?? undefined);
    if (video.current) setExactFrameRate(video.current, exact);
    props.onFrameRate?.(exact);
  });
  useEffect(() => {
    let alive = true;
    setFrameRate(30);
    fromFile.current = false;
    tellFrameRate(undefined);
    if (scrub.current) scrub.current.keyframes = undefined;
    void videoHeader(src).then((h) => {
      if (!alive) return;
      if (scrub.current) scrub.current.keyframes = h.keyframes;
      // Eight decimals keep an NTSC rate exact enough (30000/1001 → 29.97002997) without a float tail in the notes file
      tellFrameRate(h.fps && h.constant ? Number(h.fps.toFixed(8)) : null);
      if (!h.fps) return;
      setFrameRate(h.fps);
      fromFile.current = true;
    });
    return () => {
      alive = false;
    };
  }, [src]);

  // Return to the last position (an explicit time to seek to wins, e.g. coming from a note card); on unmount, remember where it stopped this time
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const saved = lastTime.get(src);
    if (saved && !props.seek) v.currentTime = saved;
    return () => {
      lastTime.set(src, wantedTime(v));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  // The time format follows Settings (or a click on the time below); a video without a constant frame rate stays in seconds
  useEffect(() => {
    shown.current = { format: prefs.timeFormat, fps: exactFps };
    paint();
  }, [prefs.timeFormat, exactFps, paint]);
  const formatName = (f: TimeFormat) =>
    intl.formatMessage({
      id:
        f === "seconds"
          ? "settings.annotate.timeSeconds"
          : f === "timecode"
            ? "settings.annotate.timeTimecode"
            : "settings.annotate.timeFrames",
    });
  const switchFormat = () => {
    const next = nextTimeFormat(prefs.timeFormat);
    setPrefs({ timeFormat: next });
    flash(formatName(next));
  };

  useEffect(() => {
    const el = lane.current!;
    const ro = new ResizeObserver(() => setTrackWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const s = scrubber(video.current!);
    scrub.current = s;
    return () => s.dispose();
  }, []);

  const flash = (text: string) => {
    const el = hud.current!;
    el.textContent = text;
    el.classList.add("is-on");
    clearTimeout(hudTimer.current);
    hudTimer.current = window.setTimeout(() => el.classList.remove("is-on"), 600);
  };

  /**
   * Play. When pause follows play right away (repeated Space, a single click followed by a double click), the browser ends play() with AbortError: that is expected and not logged;
   * other reasons (cannot decode, blocked by the system) are logged. Left uncaught, they would end up as "unhandled Promise" errors in the log
   */
  const play = (v: HTMLVideoElement) =>
    void v.play().catch((e: unknown) => {
      if (!(e instanceof DOMException && e.name === "AbortError")) logError("Playing video", e, "warn");
    });
  const toggle = () => {
    const v = video.current!;
    if (v.paused || v.ended) {
      // Standing at the very end starts over, as it does right after playing to the end. Coming back to an item that was played to the
      // end puts the player there again, but the element does not count that as ended, and play() would stop at once
      if (v.duration && v.currentTime >= v.duration - END_SLACK) v.currentTime = 0;
      play(v);
    } else v.pause();
  };
  // A double-click on the canvas zooms, but the two single clicks before it each already toggled play / pause, so a paused picture would advance a few frames.
  // Record the state from before the first click of a run of clicks and return to it on double-click
  const beforeClicks = useRef<{ at: number; time: number; paused: boolean }>(undefined);
  const onStageClick = () => {
    const v = video.current!;
    const clickAt = performance.now();
    if (!beforeClicks.current || clickAt - beforeClicks.current.at > 600)
      beforeClicks.current = { at: clickAt, time: v.currentTime, paused: v.paused };
    if (props.onBackgroundClick?.()) return;
    toggle();
  };
  const onStageDoubleClick = () => {
    const b = beforeClicks.current;
    const v = video.current;
    beforeClicks.current = undefined;
    if (!b || !v || performance.now() - b.at > 1000) return;
    if (b.paused) {
      v.pause();
      v.currentTime = b.time;
    } else if (v.paused) play(v);
  };
  /** coarse = dragging the progress bar (when dragging fast it may jump to keyframes first, see scrub.ts) */
  const seekTo = (t: number, coarse = false) => {
    const v = video.current!;
    scrub.current!.to(Math.min(Math.max(0, t), v.duration || 0), coarse);
    paint();
  };
  // Computed from the moment being sought: while an arrow key is held the picture may lag a bit behind
  const at = () => wantedTime(video.current!);

  // The time bubble above the control bar: follows the mouse on hover, drag and click, and the playhead on keyboard jumps. One size larger than the timecode at the bottom left, so it is readable while dragging
  const tipTimer = useRef<number>(undefined);
  /** What the bubble was last put at (placeTip); x: over the waveform, where the pointer is (the moment there changes when the view turns) */
  const tipAt = useRef<{ t: number; across?: number; x?: number }>(undefined);
  /**
   * Put the bubble at t, clamped to the control bar's ends (it does not stick out over the timecode and playback rate). Width and position are in pre-zoom pixels (unaffected by the interface size).
   * across (0–1 along the bar): where the pointer is on the progress bar, which always shows the whole duration, also while the waveform is zoomed in
   */
  const placeTip = (t: number, across?: number, x?: number) => {
    tipAt.current = { t, across, x };
    const tip = hoverTip.current!;
    const d = video.current!.duration || 0;
    tip.textContent = clock(t, shown.current.format, shown.current.fps, d >= 3600);
    // On the lane, and kept inside the part of it that is in view
    const w = lane.current!.clientWidth;
    const left = viewRef.current.from * w;
    const half = tip.offsetWidth / 2;
    const px = across !== undefined ? left + across * track.current!.clientWidth : d ? (t / d) * w : 0;
    tip.style.left = `${Math.min(Math.max(px, left + half), left + track.current!.clientWidth - half)}px`;
    // The hairline is at the moment itself, not kept inside like the bubble
    if (hair.current) hair.current.style.left = `${px}px`;
    // The zoom control floats where the bubble comes up at the bar's right end: it steps aside while the bubble is over it (CSS)
    const control = root.current?.querySelector(".zoom-control")?.getBoundingClientRect();
    const bubble = tip.getBoundingClientRect();
    const over = !!control && bubble.right > control.left - 4 && bubble.left < control.right + 4 && bubble.top < control.bottom + 4;
    if (root.current) root.current.toggleAttribute("data-tip-over", over);
  };
  /** Lit (while dragging); with hold = false it fades out after 1 second. It stays up while the mouse rests on the control bar */
  const showTip = (hold: boolean) => {
    const tip = hoverTip.current!;
    clearTimeout(tipTimer.current);
    tip.classList.add("is-on");
    if (!hold) tipTimer.current = window.setTimeout(() => tip.classList.remove("is-on"), 1000);
  };
  /** Keyboard jump: seek there and flash the bubble on the playhead */
  const jump = (t: number) => {
    seekTo(t);
    placeTip(at());
    showTip(false);
  };
  const seekBy = (dt: number) => jump(at() + dt);
  const step = (dir: 1 | -1) => {
    video.current!.pause();
    const frame = Math.floor(at() * fps.current + 1e-6);
    // Land in the middle of a frame rather than on its boundary, so floating-point error does not show the adjacent frame
    jump((frame + dir + 0.5) / fps.current);
  };
  const applyRate = (r: number) => {
    // Set the default playback rate too: when the file is replaced in place (an agent re-exports it) the browser reloads and the rate returns to the default rate, so this keeps the one the user chose
    video.current!.defaultPlaybackRate = r;
    video.current!.playbackRate = r;
    setRate(r);
    flash(`${r}×`);
  };
  // Read the current rate from the video itself: with very fast repeated presses the React state has not updated yet
  const rateIndex = () => Math.max(0, RATES.indexOf(video.current!.playbackRate));
  const changeRate = (dir: 1 | -1) => applyRate(RATES[Math.min(RATES.length - 1, Math.max(0, rateIndex() + dir))]);
  const cycleRate = () => applyRate(RATES[(rateIndex() + 1) % RATES.length]);
  const toggleMute = () => {
    // Unmuting while the volume is dragged down to 0: go back to half, otherwise clicking would still give no sound
    if (silent && volume === 0) {
      setVolume(0.5);
      setPrefs({ muted: false, volume: 0.5 });
    } else setPrefs({ muted: !prefs.muted });
    flash(intl.formatMessage({ id: silent ? "video.unmuted" : "video.muted" }));
  };
  /** ↑ ↓: volume up / down 10%; while muted, ↑ also unmutes, and ↓ leaves the stored volume alone and only shows "Muted" (otherwise it quietly lowered the value and flashed "Volume N%" although neither the sound nor the slider changed) */
  const changeVolume = (delta: number) => {
    if (prefs.muted && delta < 0) return flash(intl.formatMessage({ id: "video.muted" }));
    const next = Math.round(Math.min(1, Math.max(0, volume + delta)) * 100) / 100;
    setVolume(next);
    if (prefs.muted && delta > 0) setPrefs({ muted: false });
    flash(intl.formatMessage({ id: "video.volume" }, { percent: Math.round(next * 100) }));
  };
  const toggleLoop = () => setPrefs({ loop: !video.current!.loop });
  // Changes made from the menu or Settings are announced too (not when a video opens)
  const loopShown = useRef(prefs.loop);
  // The announcement text uses an Effect Event to get the latest intl: announce only when the loop switch changes, not again after a language change
  const announceLoop = useEffectEvent((on: boolean) => flash(intl.formatMessage({ id: on ? "video.loopOn" : "video.loopOff" })));
  useEffect(() => {
    if (loopShown.current === prefs.loop) return;
    loopShown.current = prefs.loop;
    announceLoop(prefs.loop);
  }, [prefs.loop]);

  // The waveform was just asked for and there is none to show (no sound, or one that cannot be read): say so, or the press seems lost
  const waveWas = useRef(prefs.waveform);
  const waveAsked = useRef(false);
  const sayNoWave = useEffectEvent(() => flash(intl.formatMessage({ id: "video.noWaveform" })));
  useEffect(() => {
    if (waveWas.current !== prefs.waveform) waveAsked.current = waveWas.current = prefs.waveform;
    if (props.audio || !waveAsked.current || peaks === undefined) return;
    waveAsked.current = false;
    if (peaks === null) sayNoWave();
  }, [prefs.waveform, peaks, props.audio]);
  const toggleWave = () => setPrefs({ waveform: !prefs.waveform });

  // Holding a key makes the system repeat the press; only the first counts, otherwise it would keep toggling between play and pause
  const toggleOnce = (e?: KeyboardEvent) => {
    if (!e?.repeat) toggle();
  };

  useCommands({
    "play.toggle": toggleOnce,
    "play.back5": () => seekBy(-5),
    "play.forward5": () => seekBy(5),
    "play.prevFrame": () => step(-1),
    "play.nextFrame": () => step(1),
    "play.back1": () => seekBy(-1),
    "play.forward1": () => seekBy(1),
    "play.start": () => jump(0),
    "play.end": () => jump(Infinity),
    "play.slower": () => changeRate(-1),
    "play.faster": () => changeRate(1),
    "play.mute": toggleMute,
    "play.volumeUp": () => changeVolume(0.1),
    "play.volumeDown": () => changeVolume(-0.1),
    // A sound file always shows its waveform
    "play.waveform": (e) => {
      if (props.audio) return false;
      // Not while something on the bar is held: what is being dragged would go away under the hand
      if (!e?.repeat && !drag.current && !seeking.current && !strip.current && !tall.current) toggleWave();
    },
    // Each press doubles or halves what is in view
    "play.waveZoomIn": () => zoomKey(2),
    "play.waveZoomOut": () => zoomKey(0.5),
    "play.waveAll": () => showAll(),
    // Loop playback lives in Workspace: it can be toggled on images too
  });

  // Dragging the progress bar
  const timeAt = (clientX: number) => {
    const r = lane.current!.getBoundingClientRect();
    return (Math.min(Math.max(0, clientX - r.left), r.width) / r.width) * (video.current!.duration || 0);
  };
  /**
   * Currently dragging; resume = it was playing before the drag, so continue after release.
   * span (on a waveform): where the press was, and once the pointer has moved a few pixels from there, the span of time being dragged out.
   * The waveform is the sound's track: a drag across it marks a span to write a note on, a click seeks, and a drag of the playhead
   * scrubs. The progress bar under it only scrubs (seekDown). Without a waveform (no sound, or switched off) a drag anywhere here scrubs
   */
  const drag = useRef<{
    resume: boolean;
    at: number;
    /** Where the press was, when a release without movement is a click on what is there */
    x?: number;
    /** A click (no drag) picks this mark on the sound */
    pickOn?: string;
    /** The Pin tool: the pin lands where the button is released */
    pin?: boolean;
    /**
     * A stroke is being drawn with this tool (soundBox.ts; the Select tool draws a rectangle): its points on screen, from the press
     * (onBar: on the bar itself, where a click seeks). drawn: the pointer has moved far enough for it to be a stroke; lands: what it
     * comes to on the waveform now
     */
    draw?: { tool: StrokeTool; pts: ScreenPt[]; onBar: boolean; drawn?: boolean; lands?: Landing };
    /** A mark on the sound is being moved (its body, or a pin) or one end of a box dragged; now = where it is once the pointer has moved */
    move?: {
      id: string;
      part: "start" | "end" | "body";
      x: number;
      from: number;
      start: number;
      end?: number;
      now?: { start: number; end?: number };
    };
  }>(undefined);
  /**
   * Where the pointer was when the composer opened from the waveform. The composer says the time itself and sits right there, so the
   * time bubble stays away until the pointer moves on (it would show half covered behind the composer)
   */
  const quietAt = useRef<number>(undefined);
  /** The mark on the sound picked by the last click, and when: a second click right after is a double-click */
  const lastPick = useRef<{ id: string; at: number }>(undefined);
  const quiet = (x?: number) => {
    quietAt.current = x;
    track.current?.classList.toggle("is-quiet", x !== undefined);
  };
  /** A drag on the bar marks a span: there is a waveform to drag on, and notes can be written */
  const canSpan = !!peaks && !!props.onRange;
  const waveTool = props.waveTool ?? "select";
  /**
   * The press is on the playhead, the line across the waveform (within a few screen pixels of it). A video's waveform has the line only
   * while zoomed in: else it stands on the progress bar, whose knob is right under that moment
   */
  const nearHead = (clientX: number) => {
    if (!props.audio && viewRef.current.zoom <= 1) return false;
    const v = video.current!;
    const r = lane.current!.getBoundingClientRect();
    return Math.abs(clientX - (r.left + (wantedTime(v) / (v.duration || 1)) * r.width)) <= HEAD_GRAB;
  };
  /**
   * The mark on the sound under the pointer and which part of it: an end of a box (within a few pixels), or its body (a pin is all body).
   * With the Select tool such a mark is handled like one on the picture: a click picks it, a drag moves it, an end resizes it.
   * The selected one is found first, so its ends can be reached where marks touch
   */
  const soundHit = (clientX: number) => {
    if (!canSpan || !duration) return undefined;
    const r = lane.current!.getBoundingClientRect();
    const x = (t: number) => r.left + (t / duration) * r.width;
    const list = marks.filter((m) => m.sound).sort((a, b) => Number(b.id === props.selectedId) - Number(a.id === props.selectedId));
    for (const m of list) {
      const hit = (part: "start" | "end" | "body") => ({ id: m.id, part, start: m.start, end: m.end });
      if (m.end === undefined) {
        if (Math.abs(clientX - x(m.start)) <= MARK_GRAB) return hit("body");
        continue;
      }
      if (Math.abs(clientX - x(m.start)) <= MARK_GRAB) return hit("start");
      if (Math.abs(clientX - x(m.end)) <= MARK_GRAB) return hit("end");
      if (clientX > x(m.start) && clientX < x(m.end)) return hit("body");
    }
    return undefined;
  };
  /** The playhead is on top of an unselected mark (it scrubs); a selected mark is on top of the playhead (after a click on it the playhead is at its start) */
  const markAt = (clientX: number) => {
    const hit = soundHit(clientX);
    return hit && !(nearHead(clientX) && hit.id !== props.selectedId) ? hit : undefined;
  };
  /** Draws the mark being moved where it is now (straight on the elements; the notes change only on release). No times: back where React has it */
  const paintMove = (id: string, time?: { start: number; end?: number }) => {
    const bar = track.current;
    if (!bar || !duration) return;
    const mark = bar.querySelector<HTMLElement>(`.track-mark[data-id="${CSS.escape(id)}"]`);
    const badge = bar.querySelector<HTMLElement>(`.track-badge[data-id="${CSS.escape(id)}"]`);
    if (mark && time) {
      mark.dataset.left ??= mark.style.left;
      mark.dataset.width ??= mark.style.width;
      mark.style.left = `${(time.start / duration) * 100}%`;
      if (time.end !== undefined) mark.style.width = `${((time.end - time.start) / duration) * 100}%`;
    } else if (mark && mark.dataset.left !== undefined) {
      mark.style.left = mark.dataset.left;
      mark.style.width = mark.dataset.width ?? "";
      delete mark.dataset.left;
      delete mark.dataset.width;
    }
    if (badge && time) {
      const w = lane.current!.clientWidth;
      const x = (time.start / duration) * w;
      badge.dataset.left ??= badge.style.left;
      badge.style.left = `${badge.classList.contains("is-pin") ? x : Math.min(Math.max(x, 9), Math.max(w - 9, 9))}px`;
    } else if (badge && badge.dataset.left !== undefined) {
      badge.style.left = badge.dataset.left;
      delete badge.dataset.left;
    }
  };
  const paintSpan = (from?: number, to?: number) => {
    const band = rangeBand.current;
    if (!band) return;
    const d = video.current?.duration || 0;
    band.hidden = from === undefined || to === undefined || !d;
    if (band.hidden) return;
    band.style.left = `${(Math.min(from!, to!) / d) * 100}%`;
    band.style.width = `${(Math.abs(to! - from!) / d) * 100}%`;
  };
  /** The time of a point on screen along the bar, rounded to milliseconds */
  const ms = (t: number) => Math.round(t * 1000) / 1000;
  /**
   * A box is over this stretch of the waveform (screen coordinates; soundBox.ts): the stretch is tinted, the bubble gives its two times,
   * and a video's picture follows the end the pointer is at, so it can be found by eye. Nothing = the box left the waveform
   */
  const previewSpan = (span?: Landing, pointerX?: number) => {
    // The time is in the readout beside the pointer, as the pixels are when drawing on the picture: the bubble on the bar stays away
    track.current?.classList.toggle("is-drawing", !!span);
    if (!span) {
      paintSpan();
      return undefined;
    }
    const [from, to] = [timeAt(span.left), timeAt(span.right)];
    paintSpan(from, to);
    const edge = pointerX !== undefined && Math.abs(pointerX - span.left) < Math.abs(pointerX - span.right) ? from : to;
    const long = (video.current!.duration || 0) >= 3600;
    if (!props.audio) seekTo(edge, true);
    // A moment (an arrow's head): its time. A stretch: its two times
    const text = (s: number) => clock(s, shown.current.format, shown.current.fps, long);
    return span.right - span.left < 1 ? text(from) : `${text(from)} – ${text(to)}`;
  };
  /** A mark goes on this stretch of the waveform: the playhead waits at its start, and the composer opens by it */
  const commitSpan = (span: Landing) => {
    const [start, end] = [timeAt(span.left), timeAt(span.right)];
    paintSpan();
    track.current?.classList.remove("is-drawing");
    if (!props.onRange) return;
    // The note box keeps clear of the whole height of the bar there (the numbers above the waveform too)
    const bar = track.current!.getBoundingClientRect();
    video.current!.pause();
    seekTo(start);
    quiet(span.right);
    // A moment (an arrow's head, or too short to be a stretch) is a pin; a stretch is a box
    const time = end - start < 0.01 ? { start: ms(start) } : { start: ms(start), end: ms(end) };
    props.onRange(time, { left: span.left, top: bar.top, right: span.right, bottom: bar.bottom });
  };
  const waveBand = () => track.current?.querySelector(".wave")?.getBoundingClientRect();
  // A box that started in a video's canvas area outside the picture is drawn by the annotation layer; what it frames here comes through this
  useEffect(() => {
    if (!canSpan) return;
    const host: SoundHost = { band: waveBand, preview: previewSpan, commit: commitSpan };
    soundHost.current = host;
    return () => {
      if (soundHost.current === host) soundHost.current = undefined;
    };
  });

  /**
   * A press on the bar, or (onBar false) beside the waveform in a sound file's canvas, where a mark can start as well.
   * On a waveform that can be marked, by tool. Select: on a mark, a click picks it and a drag moves it or pulls an end; on the playhead a
   * drag scrubs; elsewhere a click seeks and a drag draws a box. Pin: the pin lands where the button is released. Box (rectangle, pen,
   * arrow): a drag draws a box, a click seeks. Hand: a drag scrubs. With a marking tool a click on a pin or on an end of a box picks that
   * mark, as a click on a mark on the picture does
   */
  const press = (e: React.PointerEvent, onBar: boolean) => {
    // Left button only: right-click is the canvas context menu and middle-click does nothing (otherwise a right-click would seek too)
    if (e.button !== 0) return;
    track.current!.setPointerCapture(e.pointerId);
    const v = video.current!;
    const t = timeAt(e.clientX);
    const resume = !v.paused && !v.ended;
    const marking = canSpan && waveTool !== "hand";
    const on = marking && onBar ? markAt(e.clientX) : undefined;
    quiet();
    if (on && waveTool === "select" && props.onMarkMove) {
      // On a mark on the sound: nothing happens until the release (a click picks it) or the pointer moves (it is being moved)
      drag.current = {
        resume: false,
        at: e.clientX,
        move: { id: on.id, part: on.part, x: e.clientX, from: t, start: on.start, end: on.end },
      };
      v.pause();
      return;
    }
    const pickOn = on && (on.end === undefined || on.part !== "body") ? on.id : undefined;
    if (marking && waveTool === "point") drag.current = { resume, at: e.clientX, pin: true, pickOn, x: e.clientX };
    else if (marking && !(waveTool === "select" && onBar && nearHead(e.clientX)))
      drag.current = {
        resume,
        at: e.clientX,
        // The Select tool draws a rectangle on a drag, as it does on blank canvas
        draw: { tool: strokeTool(waveTool) ?? "rect", pts: [[e.clientX, e.clientY]], onBar },
        pickOn,
        x: e.clientX,
      };
    else drag.current = { resume, at: e.clientX };
    // Beside the waveform nothing happens yet: a click there plays or pauses, and a box pauses once it is one
    if (!onBar) return;
    // Pause while dragging: seeking during playback makes it run a few frames forward after every jump, so the moment dragged to is hard to judge, and decoding is split too
    v.pause();
    placeTip(t, undefined, e.clientX);
    showTip(true);
    seekTo(t, true);
  };
  const onPointerDown = (e: React.PointerEvent) => press(e, true);
  const endDrag = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = undefined;
    track.current?.classList.remove("is-near-head");
    scrub.current!.release();
    showTip(false);
    if (d.move) {
      const { id, now: moved } = d.move;
      paintMove(id);
      // Its row of colors pops up right here: the time bubble stays away until the pointer moves on
      quiet(d.at);
      if (!moved) {
        // A second click on it right after opens its note, as a double-click on a mark on the picture does
        const again = lastPick.current?.id === id && performance.now() - lastPick.current.at < 400;
        lastPick.current = again ? undefined : { id, at: performance.now() };
        return again && props.onMarkEdit ? props.onMarkEdit(id) : pick(id);
      }
      if (!props.audio) seekTo(moved.start);
      props.onMarkMove!(id, moved.end !== undefined ? { start: ms(moved.start), end: ms(moved.end) } : { start: ms(moved.start) });
      return;
    }
    const clicked = d.x !== undefined && Math.abs(d.at - d.x) < 4 && !d.draw?.drawn;
    if (clicked && d.pickOn) {
      quiet(d.at);
      return pick(d.pickOn);
    }
    if (d.pin) {
      // The note is about the moment the pin was put on
      const bar = track.current!.getBoundingClientRect();
      const t = timeAt(d.at);
      const x = Math.min(Math.max(d.at, bar.left), bar.right);
      seekTo(t);
      quiet(d.at);
      props.onRange!({ start: ms(t) }, { left: x, top: bar.top, right: x, bottom: bar.bottom });
      return;
    }
    if (d.draw?.drawn) {
      const lands = d.draw.lands;
      paintStroke();
      track.current?.classList.remove("is-drawing");
      if (lands) return commitSpan(lands);
      paintSpan();
    } else if (d.draw && !d.draw.onBar && waveTool === "select") {
      // A click beside a sound file's waveform plays or pauses, as a click on a video's picture does
      return onStageClick();
    }
    if (d.resume) play(video.current!);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const t = timeAt(e.clientX);
    const d = drag.current;
    if (!d?.draw?.drawn) placeTip(t, undefined, e.clientX);
    if (quietAt.current !== undefined && Math.abs(e.clientX - quietAt.current) >= 4) quiet();
    if (d) d.at = e.clientX;
    // Over a mark on the sound the cursor says what a drag does there: move it, or pull that end
    const over = d ? d.move : waveTool === "select" ? markAt(e.clientX) : undefined;
    if (canSpan) track.current!.dataset.over = over ? (over.part === "body" ? "mark" : "end") : "";
    // Over the playhead the cursor says it can be dragged (and stays so while it is)
    if (canSpan)
      track.current!.classList.toggle("is-near-head", waveTool === "select" && !over && (d ? !d.draw && !d.move : nearHead(e.clientX)));
    if (!d) return;
    // The left button is no longer down (the release was not received, e.g. the window was switched away mid-drag): treat it as a release and stop following the hovering mouse
    if (!(e.buttons & 1)) return endDrag();
    if (d.move) {
      const m = d.move;
      if (!m.now && Math.abs(e.clientX - m.x) < 4) return;
      const dt = t - m.from;
      const len = m.end !== undefined ? m.end - m.start : 0;
      // A box keeps its length when moved, and at least a tenth of a second when an end is pulled; nothing leaves the file's length
      const start =
        m.part === "start"
          ? Math.min(Math.max(0, m.start + dt), m.end! - 0.1)
          : m.part === "end"
            ? m.start
            : Math.min(Math.max(0, m.start + dt), duration - len);
      const end =
        m.end === undefined
          ? undefined
          : m.part === "end"
            ? Math.max(Math.min(duration, m.end + dt), m.start + 0.1)
            : m.part === "start"
              ? m.end
              : start + len;
      m.now = { start, end };
      paintMove(m.id, m.now);
      // The time shown, and on a video the picture, are those of the end being pulled (the start when the whole mark moves)
      const edge = m.part === "end" ? end! : start;
      placeTip(edge);
      showTip(true);
      if (!props.audio) seekTo(edge, true);
      return;
    }
    if (d.draw) {
      const w = d.draw;
      const [x0, y0] = w.pts[0];
      // A few pixels of slack, so a click with a slightly unsteady hand is still a click
      if (!w.drawn && Math.hypot(e.clientX - x0, e.clientY - y0) < 4) return;
      if (!w.drawn) video.current!.pause();
      w.drawn = true;
      // The stroke follows the hand as it does on the picture: a rectangle from the press to here, an arrow likewise, a freehand line
      // through every point of the way. What it comes to on the waveform is the mark
      const last = w.pts[w.pts.length - 1];
      if (w.tool !== "pen") w.pts[1] = [e.clientX, e.clientY];
      else if (Math.hypot(e.clientX - last[0], e.clientY - last[1]) >= 2) w.pts.push([e.clientX, e.clientY]);
      w.lands = landing(w.tool, w.pts, waveBand());
      paintStroke(w.tool, w.pts, prefs.markColor, prefs.markWidth, previewSpan(w.lands, e.clientX));
      return;
    }
    if (d.pin) {
      if (!props.audio) seekTo(t, true);
      return;
    }
    seekTo(t, true);
  };

  /**
   * The progress bar, which a video's waveform stands on; a sound file has it with the controls, where a video's is. It scrubs, whatever
   * tool is in hand, and always shows the whole duration (zoomed in, the waveform turns to where the playhead goes: paint). It takes its
   * own presses, so nothing of the waveform's happens here
   */
  const seekBar = useRef<HTMLDivElement>(null);
  /** A sound file: the bubble is on the bar itself, the waveform's own is far above it */
  const seekTip = useRef<HTMLDivElement>(null);
  const seeking = useRef<{ resume: boolean }>(undefined);
  const seekHere = (clientX: number, go: boolean) => {
    const r = seekBar.current!.getBoundingClientRect();
    const across = Math.min(Math.max(0, (clientX - r.left) / r.width), 1);
    const t = across * (video.current!.duration || 0);
    const tip = seekTip.current;
    if (tip) {
      tip.textContent = clock(t, shown.current.format, shown.current.fps, (video.current!.duration || 0) >= 3600);
      const w = seekBar.current!.clientWidth;
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(Math.max(across * w, half), w - half)}px`;
    } else placeTip(t, across);
    if (go) seekTo(t, true);
  };
  const seekDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const v = video.current!;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add("is-held");
    seeking.current = { resume: !v.paused && !v.ended };
    v.pause();
    if (!seekTip.current) showTip(true);
    seekHere(e.clientX, true);
  };
  const seekMove = (e: React.PointerEvent) => {
    e.stopPropagation();
    // Coming from the waveform: what the pointer was over there no longer counts
    track.current!.dataset.over = "";
    track.current!.classList.remove("is-near-head");
    if (quietAt.current !== undefined) quiet();
    // The button came up where the release was not received (the window was switched away): the drag is over
    if (seeking.current && !(e.buttons & 1)) seekUp();
    seekHere(e.clientX, !!seeking.current);
  };
  const seekUp = () => {
    const s = seeking.current;
    if (!s) return;
    seeking.current = undefined;
    seekBar.current?.classList.remove("is-held");
    scrub.current!.release();
    if (!seekTip.current) showTip(false);
    if (s.resume) play(video.current!);
  };

  // ---------- Zooming in on the waveform, and how tall it is ----------
  // The bar shows all of the duration, or (zoomed in) the part of it that starts at view.from: everything that sits at a time (marks,
  // numbers, the playhead, the bubble) is laid out on a lane as wide as the whole duration, which the bar shows a window of; the
  // waveform itself is drawn for the window only (Waveform). Ctrl + wheel zooms around the pointer, the wheel alone pans, and the strip
  // under the waveform (shown only while zoomed in) is the window: drag it to pan, pull an end to choose what is in view, double-click
  // for all of it
  const zoomable = !!peaks && duration > 0;
  const windowOf = (v: { zoom: number; from: number }) => ({ zoom: v.zoom, from: Math.min(Math.max(0, v.from), 1 - 1 / v.zoom) });
  /** How far in it makes sense to go: until one bar is about one slice of the waveform data, and no closer than a second across the bar */
  const maxZoom = () => {
    const bars = Math.max(1, (track.current?.clientWidth ?? 0) / 3);
    return Math.max(1, Math.min((peaks?.amp.length ?? 0) / bars, duration));
  };
  /** Zoom by factor keeping the moment at x (0–1 across the bar) where it is */
  const zoomAround = (factor: number, x: number) =>
    setView((v) => {
      const zoom = Math.min(Math.max(1, v.zoom * factor), maxZoom());
      return windowOf({ zoom, from: v.from + x / v.zoom - x / zoom });
    });
  /** Ctrl + wheel: the moment under the pointer stays under it */
  const zoomAt = (factor: number, clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    zoomAround(factor, Math.min(Math.max(0, (clientX - r.left) / r.width), 1));
  };
  /** The menu and the keys (= - \): around the playhead while it is in view, else around the middle. Not handled without a waveform */
  const zoomKey = (factor: number) => {
    if (!zoomable) return false;
    const v = viewRef.current;
    const x = ((video.current!.currentTime || 0) / duration - v.from) * v.zoom;
    zoomAround(factor, x >= 0 && x <= 1 ? x : 0.5);
  };
  const showAll = () => {
    if (!zoomable || viewRef.current.zoom <= 1) return false;
    setView(ALL);
  };
  // The menu greys out what cannot be done (no waveform, already all of it, already as close as it goes)
  // (only when one of them changes: the report sets the parent's state)
  const { onWaveView } = props;
  const zoomedIn = zoomable && view.zoom > 1;
  const closest = zoomable && view.zoom >= maxZoom() - 1e-6;
  useEffect(() => {
    onWaveView?.(zoomable ? { zoomed: zoomedIn, closest } : undefined);
  }, [onWaveView, zoomable, zoomedIn, closest]);
  useEffect(() => () => onWaveView?.(undefined), [onWaveView]);
  const wheel = useEffectEvent((e: WheelEvent) => {
    if (!zoomable) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * 0.002), e.clientX);
    } else if (viewRef.current.zoom > 1) {
      e.preventDefault();
      const by = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / (track.current!.clientWidth || 1);
      setView((v) => windowOf({ zoom: v.zoom, from: v.from + by / v.zoom }));
    }
  });
  // Not React's onWheel: that listener is passive, and Ctrl + wheel would zoom the whole page
  useEffect(() => {
    const els = [track.current, track.current?.closest<HTMLElement>(".audio-area")].filter((el) => !!el);
    for (const el of els) el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      for (const el of els) el.removeEventListener("wheel", wheel);
    };
  }, []);
  // The played part of the waveform is clipped across what is in view
  // Also when the waveform comes or goes: the bar is drawn anew, and paused nothing else would paint the playhead on it. The bubble sits
  // on the lane, and the lane has just moved: put it back where it was (a click outside the part in view turns the view, and the bubble
  // went out of sight with it)
  const retip = useEffectEvent(() => {
    const was = tipAt.current;
    if (was) placeTip(was.x !== undefined ? timeAt(was.x) : was.t, was.across, was.x);
  });
  // What was held and has just gone (the strip once all of it is in view again, the progress bar of a file that was replaced): no release
  // comes from it any more
  const letGo = useEffectEvent(() => {
    if (view.zoom <= 1) stripUp();
    if (!seekBar.current) seekUp();
  });
  useLayoutEffect(() => {
    paint();
    retip();
    letGo();
  }, [view, peaks, paint]);
  useEffect(() => {
    if (peaks) return;
    // What the pointer was over on the waveform no longer counts
    if (track.current) track.current.dataset.over = "";
    track.current?.classList.remove("is-near-head");
  }, [peaks]);
  /** The strip under the waveform: the press is on the window (move it), on one of its ends (pull it), or beside it (bring the window there) */
  const strip = useRef<{ part: "move" | "from" | "to"; x: number; from: number; to: number }>(undefined);
  const stripUp = () => {
    strip.current = undefined;
  };
  const stripDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const v = viewRef.current;
    let [from, to] = [v.from, v.from + 1 / v.zoom];
    const grab = 6 / r.width;
    const part = Math.abs(px - from) <= grab ? "from" : Math.abs(px - to) <= grab ? "to" : "move";
    if (part === "move" && (px < from || px > to)) {
      // Beside the window: it jumps there, centered on the press, and can be dragged on from there
      const next = windowOf({ zoom: v.zoom, from: px - 0.5 / v.zoom });
      setView(next);
      [from, to] = [next.from, next.from + 1 / next.zoom];
    }
    strip.current = { part, x: e.clientX, from, to };
  };
  const stripMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = strip.current;
    const r = e.currentTarget.getBoundingClientRect();
    if (!s) {
      // The cursor says what a press here does
      const px = (e.clientX - r.left) / r.width;
      const v = viewRef.current;
      const end = Math.abs(px - v.from) <= 6 / r.width || Math.abs(px - (v.from + 1 / v.zoom)) <= 6 / r.width;
      e.currentTarget.dataset.over = end ? "end" : px > v.from && px < v.from + 1 / v.zoom ? "window" : "";
      return;
    }
    if (!(e.buttons & 1)) return stripUp();
    const by = (e.clientX - s.x) / r.width;
    const least = 1 / maxZoom();
    if (s.part === "move") setView(windowOf({ zoom: 1 / (s.to - s.from), from: s.from + by }));
    else {
      const from = s.part === "from" ? Math.min(Math.max(0, s.from + by), s.to - least) : s.from;
      const to = s.part === "to" ? Math.max(Math.min(1, s.to + by), s.from + least) : s.to;
      setView(windowOf({ zoom: 1 / (to - from), from }));
    }
  };
  /** The waveform's height is pulled by its upper edge; kept in the settings (a video's and a sound file's each on their own) */
  const tall = useRef<{ y: number; from: number; down: boolean }>(undefined);
  const heightKey = props.audio ? "audioWaveHeight" : "waveHeight";
  const waveHeight = prefs[heightKey];
  const tallDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    // down: the lower edge of a sound file's waveform, which grows downward
    tall.current = { y: e.clientY, from: waveHeight, down: e.currentTarget.classList.contains("is-lower") };
    e.currentTarget.classList.add("is-held");
  };
  const tallAt = (e: React.PointerEvent) => {
    const t = tall.current!;
    // A sound file's waveform is centered in its canvas and grows both ways; a video's grows upward
    const by = (((t.down ? -1 : 1) * (t.y - e.clientY)) / cssZoom()) * (props.audio ? 2 : 1);
    const [least, most] = WAVE_HEIGHTS[heightKey];
    return Math.round(Math.min(Math.max(least, t.from + by), most));
  };
  const tallMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!tall.current) return;
    if (!(e.buttons & 1)) return void (tall.current = undefined);
    // Straight onto the element while dragging; the settings take it on release
    root.current?.style.setProperty("--wave-size", `${tallAt(e)}px`);
  };
  /**
   * What is pulled to change the height: a line that shows under the mouse, like the dividers between the panels. Double-click = the
   * default height
   */
  const splitter = (className: string) => (
    <div
      key={className}
      className={className}
      onPointerDown={tallDown}
      onPointerMove={tallMove}
      onPointerUp={tallUp}
      onLostPointerCapture={tallUp}
      onDoubleClick={() => setPrefs({ [heightKey]: DEFAULT_PREFS[heightKey] })}
    />
  );
  const tallUp = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove("is-held");
    if (!tall.current) return;
    const h = tallAt(e);
    tall.current = undefined;
    if (h !== waveHeight) setPrefs({ [heightKey]: h });
  };

  // Notes beyond the video's duration (the item was trimmed) are not drawn; ones crossing the end are clipped to the end
  const marks = duration
    ? props.annotations
        .filter((a) => (a.status === "open" || a.id === props.selectedId) && a.anchor.time && a.anchor.time.start <= duration)
        // A mark on the sound that is being edited is drawn once, as the pending one (with its number)
        .filter((a) => !(props.pending?.sound && a.id === props.pending.id))
        .map((a) => {
          const label = props.labels?.get(a.id);
          const time = noteTime(intl, a.anchor.time!, prefs.timeFormat, exactFps);
          const body = a.body.length > 80 ? `${a.body.slice(0, 80)}…` : a.body;
          // Which note it is, as its card would say: number · category · time, then the words
          const line = `${label ? `${label.index} · ` : ""}${intl.formatMessage({ id: `category.${a.category}` })} · ${time}`;
          return {
            id: a.id,
            start: a.anchor.time!.start,
            end: a.anchor.time!.end && Math.min(a.anchor.time!.end, duration),
            style: placeStyle(a, 0),
            sound: onSound(a),
            label,
            line,
            body,
          };
        })
    : [];
  const markById = new Map(marks.map((m) => [m.id, m]));
  // The numbers above the bar: ones that would overlap merge into a stack (trackBadges.ts); the selected note keeps its own number, and its
  // neighbors make room for it
  const groups = layoutBadges(
    marks.map((m) => ({ id: m.id, start: m.start, text: String(m.label?.index ?? "") })),
    duration,
    trackWidth,
    props.selectedId,
  );
  const pick = (id: string) => props.onMarkClick?.(id);
  /** A stack's tooltip: its notes one per line (the first eight), then how many more. No line saying how many: the stack shows the number */
  const stackTip = (ids: string[]) =>
    [
      ...ids.slice(0, 8).map((id) => `${markById.get(id)!.line}  ${markById.get(id)!.body}`),
      ...(ids.length > 8 ? [intl.formatMessage({ id: "player.stackMore" }, { count: ids.length - 8 })] : []),
    ].join("\n");

  // The three icon-only buttons: the name also goes into aria-label. The window-wide tooltip takes the title off while the mouse rests (Tooltip.tsx), and at that moment the button would have no name
  const playLabel = keyTip(intl.formatMessage({ id: playing ? "video.pause" : "video.play" }), "play.toggle");
  // Whether it is on is shown by the lit button, not in words
  const loopLabel = keyTip(intl.formatMessage({ id: "video.loopTitle" }), "play.loop");
  const waveLabel = keyTip(intl.formatMessage({ id: "menu.play.waveform" }), "play.waveform");
  const muteLabel = keyTip(intl.formatMessage({ id: silent ? "video.unmute" : "video.mute" }), "play.mute");

  // The element that plays: inside the zoomable canvas for a video; a sound file has nothing to show, and the element is only there to play
  const media = (
    <video
      ref={(el) => {
        video.current = el;
        props.onMedia?.(el);
      }}
      className={props.audio ? "audio-media" : "zoom-media"}
      src={props.audio ? playableSrc(props.src) : props.src}
      crossOrigin="anonymous"
      preload="auto"
      loop={prefs.loop}
      onLoadedMetadata={(e) => {
        e.currentTarget.volume = volume;
        e.currentTarget.muted = prefs.muted;
        setDuration(e.currentTarget.duration);
        // A sound file has no picture: its size is 0 × 0, which tells the caller it is up
        const s = { w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight };
        if (!props.audio) setSize(s);
        props.onSize?.(props.audio ? { w: 0, h: 0 } : s);
        paint();
      }}
      onLoadedData={() => setPictureUp(true)}
      onTimeUpdate={syncNow}
      onPlay={() => setPlaying(true)}
      onPause={() => {
        setPlaying(false);
        paint();
        syncNow();
      }}
      onSeeked={() => {
        paint();
        syncNow();
      }}
      // The file was replaced in place and reloaded: the browser stops the video without firing pause, so the play button must switch back to "Play" itself
      onEmptied={() => setPlaying(false)}
      onProgress={paint}
      onError={(e) => props.onError?.(e.currentTarget.error?.code)}
    />
  );
  /** With a marking tool the mouse cursor over the waveform is the tool's own, as over the picture */
  const drawCursor =
    canSpan && waveTool !== "select" && waveTool !== "hand" && props.waveCursor
      ? ({ "--draw-cursor": props.waveCursor } as React.CSSProperties)
      : undefined;
  const pending = props.pending && duration && props.pending.start <= duration ? props.pending : undefined;
  const pendingStyle = pending?.color ? ({ "--mark": pending.color } as React.CSSProperties) : undefined;
  /**
   * Zoomed in, the lane is wider than the bar, and what is outside the part in view is cut off at the bar's ends (the lane is clipped, not
   * the bar: the progress bar's knob reaches past the ends)
   */
  const laneStyle: React.CSSProperties = {
    width: `${view.zoom * 100}%`,
    translate: `${-view.from * 100}% 0`,
    clipPath: view.zoom > 1 ? `inset(-100vh ${(1 - view.from - 1 / view.zoom) * 100}% -100vh ${view.from * 100}%)` : undefined,
  };
  /** The progress bar: where it is without a waveform too, so it stays put from one item to the next. A sound file has it from the start */
  const seekRow = (peaks || props.audio) && (
    <div
      className="track-seek"
      ref={seekBar}
      onPointerDown={seekDown}
      onPointerMove={seekMove}
      onPointerUp={seekUp}
      onLostPointerCapture={seekUp}
    >
      <div className="track-rail">
        <div className="track-fill" />
      </div>
      <div className="track-knob" />
      {props.audio && <div className="seek-tip" ref={seekTip} />}
    </div>
  );
  // The bar: under the picture for a video; for a sound file it is the picture
  const bar = (
    <div
      className={`track${waveRoom ? " is-wave" : ""}${props.audio ? " is-large" : ""}${view.zoom > 1 ? " is-zoomed" : ""}`}
      ref={track}
      data-wave={peaks ? "on" : peaks === null ? "none" : wave ? "reading" : undefined}
      data-span={canSpan ? waveTool : undefined}
      data-draw={drawCursor ? "" : undefined}
      style={drawCursor}

      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onLostPointerCapture={endDrag}
      onPointerLeave={() => {
        if (drag.current) return;
        track.current?.classList.remove("is-near-head");
        if (track.current) track.current.dataset.over = "";
        quiet();
      }}
    >
      {peaks ? (
        <Waveform peaks={peaks} from={view.from} to={view.from + 1 / view.zoom} standing={!props.audio} />
      ) : (
        // A sound file being read: the waveform comes here, and the progress is on the bar with the controls
        (!props.audio || peaks === null) && (
          <div className="track-rail">
            <div className="track-fill" ref={fill} />
          </div>
        )
      )}
      {/* A sound file: the upper and the lower edge of the waveform are pulled to make it taller or shorter (a video has the divider
          above its bar for that, see splitter) */}
      {peaks && props.audio && [false, true].map((lower) => splitter(lower ? "wave-grip is-lower" : "wave-grip"))}
      {/* What sits at a time: on the lane, which is as wide as the whole duration (wider than the bar when zoomed in) */}
      <div className="track-lane" ref={lane} style={laneStyle}>
        {/* The span being dragged out on a sound file, and the time of the note being written */}
        <div className="track-span" ref={rangeBand} hidden />
        {pending && (
          <div
            className={`track-mark is-draft is-selected${pending.plain ? " is-plain" : ""}${pending.sound ? " is-sound" : ""}${pending.end === undefined ? " is-moment" : ""}`}
            style={{
              left: `${(pending.start / duration) * 100}%`,
              width: pending.end !== undefined ? `${((Math.min(pending.end, duration) - pending.start) / duration) * 100}%` : undefined,
              ...pendingStyle,
            }}
          />
        )}
        {/* A mark on the sound being written already has its number, like a mark being drawn on the picture */}
        {pending?.sound && pending.index !== undefined && (
          <span
            className={`track-badge is-draft is-selected${pinClass(pending.end === undefined, (pending.start / duration) * trackWidth, trackWidth)}`}
            style={{
              left: `${pending.end === undefined ? (pending.start / duration) * trackWidth : Math.min(Math.max((pending.start / duration) * trackWidth, 9), Math.max(trackWidth - 9, 9))}px`,
              ...pendingStyle,
            }}
          >
            {pending.index}
          </span>
        )}
        {/* Each note's span of time lies on the bar (a short tick for a moment) and lets clicks through, so clicking the bar still seeks there */}
        {marks.map((m) => (
          <div
            key={m.id}
            data-id={m.id}
            className={`track-mark${m.label?.plain ? " is-plain" : ""}${m.sound ? " is-sound" : ""}${m.end === undefined ? " is-moment" : ""}${m.id === props.selectedId ? " is-selected" : ""}${hoverIds.includes(m.id) ? " is-hover" : ""}`}
            style={{
              left: `${(m.start / duration) * 100}%`,
              width: m.end !== undefined ? `${((m.end - m.start) / duration) * 100}%` : undefined,
              ...m.style,
            }}
          />
        ))}
        {/* Above the bar, the same number each note has in the notes panel; numbers that would overlap merge into a stack.
              A click on a number selects that note and seeks there (not a drag of the bar); a click on a stack lists its notes */}
        {groups.map((g) =>
          g.ids.length === 1 ? (
            <Badge
              key={g.ids[0]}
              mark={markById.get(g.ids[0])!}
              x={g.x}
              width={trackWidth}
              duration={duration}
              selected={g.ids[0] === props.selectedId}
              onPick={pick}
              onHover={setHoverIds}
            />
          ) : (
            <span
              key={g.ids[0]}
              className={`track-stack${stackMenu?.ids[0] === g.ids[0] ? " is-open" : ""}`}
              style={{ left: `${g.x}px` }}
              data-tip={stackTip(g.ids)}
              role="button"
              aria-label={intl.formatMessage({ id: "player.stack" }, { count: g.ids.length })}
              onPointerEnter={() => setHoverIds(g.ids)}
              onPointerLeave={() => setHoverIds([])}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                setStackMenu({ x: r.left, y: r.top, ids: g.ids });
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2">
                <rect x="0.6" y="3.6" width="6.8" height="5.8" rx="1.2" />
                <path d="M2.6 1.6h5.2a1.6 1.6 0 011.6 1.6v4.2" />
              </svg>
              {g.ids.length}
            </span>
          ),
        )}
        {peaks && <div className="track-hair" ref={hair} />}
        <div className="track-head" ref={head} />
        <div className="track-tip" ref={hoverTip} />
      </div>
      {/* Zoomed in: the whole duration as a strip, and on it the window that is in view */}
      {zoomable && view.zoom > 1 && (
        <div
          className="track-strip"
          onPointerDown={stripDown}
          onPointerMove={stripMove}
          onPointerUp={stripUp}
          onLostPointerCapture={stripUp}
          onDoubleClick={() => setView(ALL)}
        >
          <div className="track-window" style={{ left: `min(${view.from * 100}%, 100% - 12px)`, width: `${100 / view.zoom}%` }} />
          {/* The strip is the whole duration in small: where the notes are stays in sight while zoomed in (the playhead: on the progress bar right under it) */}
          {marks.map((m) => (
            <i
              key={m.id}
              className={`track-pip${m.label?.plain ? " is-plain" : ""}`}
              style={{
                left: `${(m.start / duration) * 100}%`,
                width: m.end !== undefined ? `${((m.end - m.start) / duration) * 100}%` : undefined,
                ...m.style,
              }}
            />
          ))}
        </div>
      )}
      {!props.audio && seekRow}
    </div>
  );

  return (
    <div
      className={`video-player${props.audio ? " is-audio" : ""}`}
      ref={root}
      style={{ "--wave-size": `${waveHeight}px` } as React.CSSProperties}
    >
      {props.audio ? (
        // A click beside the waveform plays or pauses, as a click on a video's picture does; the keyboard has Space
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
          className="audio-area"
          data-draw={drawCursor ? "" : undefined}
          style={drawCursor}
          onClick={(e) => e.target === e.currentTarget && onStageClick()}
          // A mark can start anywhere in the canvas, not only on the waveform (the bar takes its own presses)
          onPointerDown={(e) => canSpan && waveTool !== "hand" && !track.current?.contains(e.target as Node) && press(e, false)}
        >
          {media}
          {bar}
          <div className="hud" ref={hud} />
        </div>
      ) : (
        <>
          <Ambient source={size ? video.current : null} size={size} />
          <div className="video-area">
            <ZoomView size={size} onClick={onStageClick} onDoubleClick={onStageDoubleClick} margin={0}>
              {media}
              {size && props.overlay?.(now, size, playing, fpsNow)}
            </ZoomView>
            <div className="hud" ref={hud} />
          </div>
        </>
      )}

      {/* A stroke on the sound can start in the blank parts of the controls too (beside and under the waveform), and the tool's cursor
          stays on there; the controls themselves take their own clicks */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        className={`transport${props.audio ? " is-bare" : waveRoom ? " is-wave" : ""}${view.zoom > 1 ? " is-zoomed" : ""}`}
        data-draw={drawCursor ? "" : undefined}
        style={drawCursor}
        onPointerDown={(e) => {
          const on = e.target as Element;
          const blank = on === e.currentTarget || on.classList.contains("transport-row") || on.classList.contains("transport-gap");
          if (blank && drawCursor) press(e, false);
        }}
      >
        {/* The divider between the picture and the bar: pulled up or down, the waveform takes more or less of the window */}
        {!props.audio && peaks && splitter("wave-splitter")}
        {!props.audio && bar}
        {props.audio && seekRow}
        <div className="transport-row">
          <button className="icon-btn" onClick={toggle} title={playLabel} aria-label={playLabel}>
            {playing ? (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <rect x="3.5" y="2.5" width="3" height="11" rx="1" />
                <rect x="9.5" y="2.5" width="3" height="11" rx="1" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <path d="M4.5 2.8v10.4a.8.8 0 001.2.7l8.3-5.2a.8.8 0 000-1.4L5.7 2.1a.8.8 0 00-1.2.7z" />
              </svg>
            )}
          </button>
          {/* The text is set directly by paint (it changes every frame, not through React); after loading, the first paint switches to this video's format (with hours for an hour or longer).
            With a constant frame rate a click switches seconds → timecode → frames, as in editing software */}
          {exactFps ? (
            <button
              className="timecode is-switch"
              onClick={switchFormat}
              title={intl.formatMessage({ id: "player.timeFormatTip" }, { fps: fpsLabel(exactFps) })}
            >
              <span ref={timeText}>00:00.000</span>
              <span className="muted"> / {clock(duration, prefs.timeFormat, exactFps)}</span>
            </button>
          ) : (
            <div
              className="timecode"
              // Sound has no frames: its times are always in seconds, and there is nothing to explain
              title={prefs.timeFormat === "seconds" || props.audio ? undefined : intl.formatMessage({ id: "player.timeFormatSeconds" })}
            >
              <span ref={timeText}>00:00.000</span>
              <span className="muted"> / {clock(duration, "seconds", undefined)}</span>
            </div>
          )}
          <span className="transport-gap" />
          <button
            className="text-btn"
            onClick={cycleRate}
            title={keyTip(intl.formatMessage({ id: "video.rate" }), "play.slower", "play.faster")}
          >
            {rate}×
          </button>
          <button
            className={`icon-btn${prefs.loop ? " is-on" : ""}`}
            onClick={toggleLoop}
            title={loopLabel}
            aria-label={loopLabel}
            aria-pressed={prefs.loop}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.5 7.5v-1a2 2 0 012-2h8M10.5 2.5l2 2-2 2" />
              <path d="M13.5 8.5v1a2 2 0 01-2 2h-8M5.5 13.5l-2-2 2-2" />
            </svg>
          </button>
          {!props.audio && (
            <button
              className={`icon-btn${prefs.waveform ? " is-on" : ""}`}
              onClick={toggleWave}
              title={waveLabel}
              aria-label={waveLabel}
              aria-pressed={prefs.waveform}
            >
              {/* The same waveform as a sound file's icon in the library */}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
                <path d="M2.5 6.5v3M5.25 4v8M8 2.5v11M10.75 5v6M13.5 6.5v3" />
              </svg>
            </button>
          )}
          <button className="icon-btn" onClick={toggleMute} title={muteLabel} aria-label={muteLabel} aria-pressed={prefs.muted}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
              <path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor" />
              {silent ? (
                <path d="M11 6l3.5 4M14.5 6L11 10" strokeLinecap="round" />
              ) : (
                <path d="M10.8 5.6a3.4 3.4 0 010 4.8M12.6 3.9a5.8 5.8 0 010 8.2" strokeLinecap="round" />
              )}
            </svg>
          </button>
          {/* Volume: a thin track like the control bar's. While the cursor is on it, ← → adjust the volume itself rather than stepping frames (keys.ts leaves single keys in inputs to the input) */}
          <input
            type="range"
            name="volume"
            className="volume-slider"
            min={0}
            max={1}
            step={0.05}
            value={prefs.muted ? 0 : volume}
            style={{ "--fill": `${(prefs.muted ? 0 : volume) * 100}%` } as React.CSSProperties}
            onChange={(e) => {
              setVolume(Number(e.target.value));
              if (prefs.muted) setPrefs({ muted: false });
            }}
            title={keyTip(
              intl.formatMessage({ id: "video.volumeTitle" }, { percent: Math.round((prefs.muted ? 0 : volume) * 100) }),
              "play.volumeUp",
              "play.volumeDown",
            )}
            aria-label={intl.formatMessage({ id: "video.volumeLabel" })}
          />
        </div>
      </div>
      {stackMenu && (
        <ContextMenu
          x={stackMenu.x}
          y={stackMenu.y}
          onClose={() => setStackMenu(undefined)}
          items={stackMenu.ids.map((id) => {
            const m = markById.get(id);
            return { label: m ? `${m.line}  ${m.body.length > 40 ? `${m.body.slice(0, 40)}…` : m.body}` : id, onClick: () => pick(id) };
          })}
        />
      )}
    </div>
  );
}

/**
 * A pin on the sound is the same pushpin as on the picture, its tip on the moment (the line down the waveform starts there). Near the
 * right end of the bar it leans the other way, so it stays inside
 */
const pinClass = (pin: boolean, x: number, width: number) => (pin ? (x > width - 26 ? " is-pin is-flipped" : " is-pin") : "");

/** One note's number above the play bar (VideoPlayer): its color and shape as in the notes panel; the mouse on it lights up its span */
function Badge(props: {
  mark: {
    id: string;
    style?: React.CSSProperties;
    label?: { index: number; plain: boolean };
    line: string;
    body: string;
    sound?: boolean;
    start: number;
    end?: number;
  };
  /** Where the layout puts the number (centered over the note's start, kept inside the bar) */
  x: number;
  /** The bar's width and the file's duration: a pin on the sound has its tip exactly on its moment */
  width: number;
  duration: number;
  selected?: boolean;
  onPick: (id: string) => void;
  onHover: (ids: readonly string[]) => void;
}) {
  const { mark: m } = props;
  const pin = !!m.sound && m.end === undefined;
  const at = pin ? (m.start / props.duration) * props.width : props.x;
  return (
    <span
      data-id={m.id}
      className={`track-badge${m.label?.plain ? " is-plain" : ""}${props.selected ? " is-selected" : ""}${pinClass(pin, at, props.width)}`}
      style={{ left: `${at}px`, ...m.style }}
      data-tip={`${m.line}\n${m.body}`}
      onPointerEnter={() => props.onHover([m.id])}
      onPointerLeave={() => props.onHover([])}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        props.onPick(m.id);
      }}
    >
      {m.label?.index ?? ""}
    </span>
  );
}
