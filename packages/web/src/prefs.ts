import { createContext, useContext } from "react";
import { isMarkColor, NOTE_SECTIONS, type AnnotationCategory, type MaterialKind, type NoteSection } from "@sniptoss/core";
import { TIME_FORMATS, type TimeFormat } from "./timeFormat";
import { clampTextSize, TEXT_SIZES, type TextSize } from "./typeScale";

// Settings. Stored in the shell's settings.json (Prefs in %APPDATA%\SnipToss\settings.json).
// The shell itself reads some of them: kinds, moreFormats, skipDirs, markColor, defaultCategory, promptExtra, language, updateCheck (app/Settings.cs); renaming one means changing both sides.

export interface Prefs {
  // General
  /** Interface language: "system" = follow the Windows display language, otherwise one of LOCALES in i18n.tsx */
  language: string;
  /** Note author name; empty = use the Windows user name */
  author: string;
  // Appearance
  /** Interface zoom */
  uiScale: number;
  /**
   * Text sizes in pixels (typeScale.ts): the interface (menus, library, toolbar, notes panel, buttons), the note text (notes panel and the
   * note box), the Settings dialog. Each moves every type level of its part by the same pixels; the ranges are in TEXT_SIZES
   */
  uiFontSize: number;
  noteFontSize: number;
  settingsFontSize: number;
  /** What is shown around the picture when it does not fill the canvas: the current picture blurred and spread to fill / a plain color */
  backdrop: "blur" | "plain";
  /** Reduce motion: follow Windows "Animation effects" / always / never */
  reduceMotion: "system" | "on" | "off";
  /** The hand cursor over buttons, links and menu items (Windows apps keep the arrow, so it is off by default) */
  pointerCursor: boolean;
  /** Check for updates automatically after startup (shell app/Updates.cs, at most once a day); the shell reads this item itself (Settings.UpdateCheck) */
  updateCheck: boolean;
  /** Beginner mode: the first-run dialog, the tutorial and the first-use hints show (onboarding.ts). Off: none of them appears by itself; Tutorial on the welcome page and in Help still starts it */
  beginner: boolean;

  // Annotations
  defaultCategory: AnnotationCategory;
  /** Pop up the input box automatically after a mark is drawn */
  autoCompose: boolean;
  /** Pause a video when an annotation tool is chosen on it */
  pauseOnAnnotate: boolean;
  /** Hold-to-use mode: holding C / R / B / A uses that tool temporarily and releasing returns to Select (hold.ts). Off by default and takes effect only when turned on in Settings */
  holdTools: boolean;
  /** Also show resolved notes on the canvas (faded) */
  showResolved: boolean;
  markColor: string;
  /** Mark line width (screen pixels) */
  markWidth: number;
  /** What the notes panel lists: the item on the canvas / the whole project it belongs to (with a multi-selection on the left, the selected ones are listed temporarily) */
  panelScope: "material" | "project";
  /** The notes panel also lists resolved notes (done / won't fix) */
  panelResolved: boolean;
  /** Sections filtered out of the notes panel (its funnel menu): canvas marks / timestamped comments / overall comments / older versions. Folder comments count as overall comments. Never everything is filtered out */
  panelHidden: NoteSection[];
  /** A video starts over after reaching the end (the control bar button, Ctrl+L and the menu's Playback all change it, so it is remembered) */
  loop: boolean;
  /**
   * The waveform of a video's sound stands on its progress bar (Waveform.tsx). Off by default: it is for working on the sound, which most
   * videos are not opened for. A sound file always shows its waveform
   */
  waveform: boolean;
  /** How tall the waveform is drawn, in pixels: under a video, and as a sound file's canvas (pulled by its upper edge; ranges in WAVE_HEIGHTS) */
  waveHeight: number;
  audioWaveHeight: number;
  /** How video times are shown: seconds / timecode / frame numbers (timeFormat.ts; the latter two only for a constant frame rate) */
  timeFormat: TimeFormat;
  /** A video's volume 0–1 and mute: kept across videos and restarts (remembering only mute, and forgetting it on the next video, would be wrong) */
  volume: number;
  muted: boolean;

  // Notes files (REVIEW.md; a snapshot is always generated for every note)
  reviewIncludeResolved: boolean;
  /** Longest side of a snapshot, 0 = original size */
  snapshotMax: number;
  snapshotFormat: "png" | "jpeg";

  // Items
  kinds: Record<MaterialKind, boolean>;
  /** Folders also list the less common formats (TIFF, HEIC, ICO, APNG, JFIF, MKV) and the context menu offers them; the shell reads this (Settings.MoreFormats) */
  moreFormats: boolean;
  skipDirs: string[];
  initialSelect: "first" | "firstOpen";
  /** The library lists only items with open notes (so the ones to change are easy to find once the list is long) */
  libraryPending: boolean;
  /**
   * "New" in the library: since = from when each folder entry (key keyOf(path)) counts as new (the moment it was first seen, or "mark all as seen", in milliseconds);
   * seen = items that appeared after that and have already been opened and viewed (keyOf(path)). Not a setting; "Restore Defaults" leaves it alone
   */
  fresh: { since: Record<string, number>; seen: string[] };
  /** The onboarding tour and hints already seen (onboarding.ts: tour, hint.copy, hint.video…). Not a setting; "Restore Defaults" leaves it alone */
  onboarding: string[];

  // Handing off to AI (the copied content is generated by core's renderHandoff, with the note text written into it directly)
  /** A sentence appended at the end of every copy for AI, such as "re-export a new version when done"; empty = nothing appended */
  promptExtra: string;
  /**
   * Copy as Images: merged = notes on the same frame share one image (the frame is drawn from the item with all their marks and numbers);
   * each = one image per note (its stored snapshot, the only way before 1.4)
   */
  copyImages: "merged" | "each";
  /** Copy as Images, merged: the most images one copy makes (several frames then share an image); 0 = no limit */
  copyImagesMax: number;

  // Keyboard shortcuts
  /** Shortcuts changed in Settings → Keyboard Shortcuts: command id (commands.ts) → its keys, [] = none. Commands not listed keep their defaults */
  keybindings: Record<string, string[]>;
}

/**
 * Settings that have been removed: when read they are dropped and not written back: the switches "write into project instructions", "export notes bundle" and "generate REVIEW.md automatically";
 * the prompt template (it used to copy just one sentence pointing at REVIEW.md, and now the note text is written in directly, replaced by "the sentence appended every time");
 * "AI can mark notes as done when it finishes" (cliShim, no longer called AI write-back of status); and "generate a snapshot for every note" (snapshots: always generated,
 * since agents cannot watch video or read coordinates well, and turning it off brings no benefit)
 */
const DROPPED_KEYS = ["agentFiles", "agentBlock", "exportIncludeMaterials", "writeReview", "promptTemplate", "cliShim", "snapshots"];

export const DEFAULT_PREFS: Prefs = {
  language: "system",
  author: "",
  uiScale: 1,
  uiFontSize: TEXT_SIZES.uiFontSize.base,
  noteFontSize: TEXT_SIZES.noteFontSize.base,
  settingsFontSize: TEXT_SIZES.settingsFontSize.base,
  backdrop: "blur",
  reduceMotion: "system",
  pointerCursor: false,
  updateCheck: true,
  beginner: true,
  defaultCategory: "change",
  autoCompose: true,
  pauseOnAnnotate: true,
  holdTools: false,
  showResolved: true,
  markColor: "#ff6a3d",
  markWidth: 2,
  panelScope: "project",
  panelResolved: false,
  panelHidden: [],
  loop: false,
  waveform: false,
  waveHeight: 32,
  audioWaveHeight: 160,
  timeFormat: "seconds",
  volume: 1,
  muted: false,
  reviewIncludeResolved: false,
  snapshotMax: 1600,
  snapshotFormat: "png",
  // PDF / PPT cannot be annotated yet: the shell does not scan them and they do not appear in Settings; the two entries stay for when annotation is possible
  kinds: { image: true, video: true, audio: true, pdf: false, slides: false },
  moreFormats: false,
  skipDirs: ["node_modules", "bin", "obj", "dist", "build", "__pycache__", "venv"],
  initialSelect: "first",
  libraryPending: false,
  fresh: { since: {}, seen: [] },
  onboarding: [],
  promptExtra: "",
  copyImages: "merged",
  // Web-based AI takes about this many images in one message
  copyImagesMax: 10,
  keybindings: {},
};

/**
 * Not items on the Settings pages but state adjusted on the fly and things remembered: "Restore Defaults" leaves them alone (the confirm dialog names the four pages General, Annotations, Copying and Advanced).
 * The notes panel's scope, filter and "show resolved", the library's "only items with open notes", volume and mute, "New" in the library, and the onboarding tour and hints already seen
 */
export const NOT_SETTINGS: (keyof Prefs)[] = [
  "panelScope",
  "panelResolved",
  "panelHidden",
  "libraryPending",
  "volume",
  "muted",
  "fresh",
  "onboarding",
  // Keyboard Shortcuts has its own "Reset All" (the confirm dialog says shortcuts stay)
  "keybindings",
];

/**
 * The version written to the settings file: keep only the items that differ from the defaults (unrecognized items are kept as they are). Items that were never changed are not written,
 * so when a later version changes a default, people who never changed it follow the new one (writing all the defaults at first launch would freeze them forever).
 * The few items the shell reads itself (kinds, moreFormats, skipDirs, markColor, defaultCategory, promptExtra) use the same defaults when absent (Settings.cs)
 */
export function storedPrefs(prefs: Prefs): Record<string, unknown> {
  const defaults = DEFAULT_PREFS as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(prefs).filter(([k, v]) => !(k in defaults) || JSON.stringify(v) !== JSON.stringify(defaults[k])),
  );
}

/** Settings that can only take these values: any other value (broken by hand editing, or added by a later version) falls back to the default */
const CHOICES: Partial<Record<keyof Prefs, readonly unknown[]>> = {
  backdrop: ["blur", "plain"],
  reduceMotion: ["system", "on", "off"],
  defaultCategory: ["change", "remove", "add", "question"],
  panelScope: ["material", "project"],
  snapshotFormat: ["png", "jpeg"],
  initialSelect: ["first", "firstOpen"],
  timeFormat: TIME_FORMATS,
  copyImages: ["merged", "each"],
  copyImagesMax: [10, 20, 0],
};
/** How short and how tall the waveform can be pulled (also in RANGES below, which clamps what is read from the settings) */
export const WAVE_HEIGHTS = { waveHeight: [24, 200], audioWaveHeight: [80, 480] } as const;

/** Ranges of numbers: out-of-range values are clamped (the interface size is written into the CSS zoom, and 0 or a negative value would make the whole interface vanish) */
const RANGES: Partial<Record<keyof Prefs, [number, number]>> = {
  uiScale: [0.5, 2],
  markWidth: [0.5, 8],
  waveHeight: [24, 200],
  audioWaveHeight: [80, 480],
  snapshotMax: [0, 16384],
  volume: [0, 1],
};

/**
 * Merge the stored settings with the defaults: when new settings are added later, old settings files keep working.
 * Every item is validated against the type of its default, and a wrong type or unrecognized value falls back to the default (validating only the mark color would let a `skipDirs` that is not an array
 * break the Settings page and a `uiScale` of 0 shrink the whole interface away; this only happens when the settings file is edited by hand)
 */
export function mergePrefs(saved: Partial<Prefs> | null | undefined): Prefs {
  if (!saved || typeof saved !== "object") return DEFAULT_PREFS;
  const merged = { ...DEFAULT_PREFS } as Record<string, unknown>;
  const raw = saved as Record<string, unknown>;
  for (const [k, def] of Object.entries(DEFAULT_PREFS)) {
    const v = raw[k];
    if (v === undefined) continue;
    const choices = CHOICES[k as keyof Prefs];
    if (k === "fresh") merged[k] = mergeFresh(v);
    else if (k === "keybindings") merged[k] = mergeBindings(v);
    else if (choices) merged[k] = choices.includes(v) ? v : def;
    else if (typeof def === "number") {
      const range = RANGES[k as keyof Prefs];
      merged[k] = typeof v === "number" && Number.isFinite(v) ? (range ? Math.min(range[1], Math.max(range[0], v)) : v) : def;
    } else if (Array.isArray(def)) merged[k] = Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim() !== "") : def;
    else if (typeof def === "object") {
      // kinds: each type is checked on its own, and one that is not a boolean uses the default
      const obj = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
      merged[k] = Object.fromEntries(Object.entries(def).map(([kk, dv]) => [kk, typeof obj[kk] === "boolean" ? obj[kk] : dv]));
    } else merged[k] = typeof v === typeof def ? v : def;
  }
  // Unrecognized items are kept as they are (added by a later version, and not lost when written back); removed old items are dropped
  for (const [k, v] of Object.entries(raw)) if (!(k in DEFAULT_PREFS)) merged[k] = v;
  for (const k of DROPPED_KEYS) delete merged[k];
  return finish(merged as unknown as Prefs);
}

/** Each command's keys must be a list of key names (strings); anything else is dropped and the command keeps its defaults */
function mergeBindings(v: unknown): Prefs["keybindings"] {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.entries(o)
      .filter(([, keys]) => Array.isArray(keys) && keys.every((k) => typeof k === "string" && k !== ""))
      .map(([id, keys]) => [id, [...new Set(keys as string[])]]),
  );
}

/** Each entry in fresh is checked on its own: start times must be numbers and seen items strings, and anything else is dropped (so a hand-edited mistake does not mark the whole library "New" or break it) */
function mergeFresh(v: unknown): Prefs["fresh"] {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const since = o.since && typeof o.since === "object" && !Array.isArray(o.since) ? (o.since as Record<string, unknown>) : {};
  return {
    since: Object.fromEntries(Object.entries(since).filter(([, t]) => typeof t === "number" && Number.isFinite(t))) as Record<
      string,
      number
    >,
    seen: Array.isArray(o.seen) ? o.seen.filter((x): x is string => typeof x === "string") : [],
  };
}

function finish(merged: Prefs): Prefs {
  // The mark color is interpolated into SVG (AnnotationLayer), so even a settings file broken by hand editing must not smuggle anything else in
  if (!isMarkColor(merged.markColor)) merged.markColor = DEFAULT_PREFS.markColor;
  // Text sizes: whole pixels within their ranges (a size outside them would push text out of fixed-height controls)
  for (const k of Object.keys(TEXT_SIZES) as TextSize[]) merged[k] = clampTextSize(k, merged[k]);
  // The notes panel filter: only the known sections count; if everything is filtered out (by hand editing), nothing is filtered, so the notes panel never ends up empty
  const hidden = NOTE_SECTIONS.filter((s) => merged.panelHidden.includes(s));
  merged.panelHidden = hidden.length < NOTE_SECTIONS.length ? hidden : [];
  return merged;
}

/** The mark color presets: the swatches in Settings and the swatches for recoloring a single mark (number keys 1–6 follow this order; defined in core together with the names, since the text for AI also names the colors) */
export { MARK_COLORS } from "@sniptoss/core";

export interface PrefsApi {
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
}

export const PrefsContext = createContext<PrefsApi>({ prefs: DEFAULT_PREFS, setPrefs: () => {} });
export const usePrefs = () => useContext(PrefsContext);
