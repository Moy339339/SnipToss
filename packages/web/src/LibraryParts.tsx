import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useIntl, type IntlShape } from "react-intl";
import { pathSep } from "@sniptoss/core";
import { APP_VERSION, IS_BETA, RELEASED, releaseDate, versionLabel } from "./brand";
import type { AppInfo } from "./host";
import type { FolderNote } from "./library";

// Small display parts of the library (split out of LibraryPanel): how paths and names are shortened when they don't fit, the gray line at
// the end of a folder, the version at the bottom left

/** How many extensions / folder names to list: at most 4, with "…" if there are more */
export const shortList = (intl: IntlShape, xs: string[]) =>
  xs.slice(0, 4).join(intl.formatMessage({ id: "list.sep" })) + (xs.length > 4 ? "…" : "");

let measurer: CanvasRenderingContext2D | null | undefined;

/**
 * When a path doesn't fit, whole segments are dropped from the start: "…\projects\examples". Projects often share a drive and a user
 * folder, so the beginnings look alike and the tail is what tells them apart; it also never cuts a folder name in half (a CSS
 * ellipsis cuts in the middle of a word). It is recomputed when the sidebar is resized; only when even the last segment doesn't fit is
 * it left to CSS to truncate at the end.
 */
export function TailPath(props: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(props.path);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      measurer ??= document.createElement("canvas").getContext("2d");
      if (!measurer) return;
      const cs = getComputedStyle(el);
      measurer.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth;
      const sep = pathSep(props.path);
      const parts = props.path.split(sep);
      let text = props.path;
      for (let i = 1; i < parts.length && measurer.measureText(text).width > room; i++) text = `…${sep}${parts.slice(i).join(sep)}`;
      setShown(text);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.path]);
  return (
    <span ref={ref} className="lib-sub">
      {shown}
    </span>
  );
}

/**
 * When a name doesn't fit, the middle is dropped and the end and extension are kept: "banner_home…mer_v1.png" (in a deep folder a column
 * of "banner_home…" can't be told apart). Cut by measured text width (like TailPath): a CSS ellipsis can only cut at whole characters, and
 * joining a front and a back part leaves a gap in the middle. The full name is in the row's hover tooltip.
 * `inParent`: the room is the width of the parent's content, for a name that is only as wide as its text (the file name above the canvas;
 * measured on itself, a shortened name would never have room to grow back). A library row's name takes the row's room and measures itself
 */
export function MidName({ name, className = "lib-name", inParent }: { name: string; className?: string; inParent?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(name);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      measurer ??= document.createElement("canvas").getContext("2d");
      if (!measurer) return;
      const cs = getComputedStyle(el);
      measurer.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = inParent && el.parentElement ? contentWidth(el.parentElement) : el.clientWidth;
      if (measurer.measureText(name).width <= room) return setShown(name);
      // Keep the extension + 6 characters before it at the end; by character (never cut an emoji in half)
      const chars = Array.from(name);
      const dot = name.lastIndexOf(".");
      const keep = Math.min(chars.length - 1, (dot > 0 ? Array.from(name.slice(dot)).length : 0) + 6);
      const tail = chars.slice(-keep).join("");
      const head = chars.slice(0, chars.length - keep);
      // How much of the front to keep: binary search for the longest piece that fits; if even "…" + the end doesn't fit, CSS truncates at the end
      let lo = 0;
      let hi = head.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (measurer.measureText(`${head.slice(0, mid).join("")}…${tail}`).width <= room) lo = mid;
        else hi = mid - 1;
      }
      setShown(`${head.slice(0, lo).join("")}…${tail}`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(inParent && el.parentElement ? el.parentElement : el);
    return () => ro.disconnect();
  }, [name, inParent]);
  return (
    <span ref={ref} className={className}>
      {shown}
    </span>
  );
}

/** The width of an element's content box (clientWidth includes the padding) */
function contentWidth(el: HTMLElement) {
  const cs = getComputedStyle(el);
  return el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

/**
 * The first of these texts (longest first) that fits the room it has; when none fits, the last one, cut by CSS. While a shorter one is
 * shown, the first is in the hover tooltip. The counts at the bottom left use it: next to a long version label the full breakdown
 * ("1 project · 4 images · 2 videos · 1 audio file") used to be cut off before the videos and sounds. The element must take the whole
 * room it may use (flex: 1), or the room shrinks to the shorter text and the longer one never comes back
 */
export function FitText({ texts, className }: { texts: string[]; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(0);
  // A new array every render: measure again only when the words change
  const key = texts.join("\n");
  useLayoutEffect(() => {
    const el = ref.current;
    const list = key ? key.split("\n") : [];
    if (!el || list.length < 2) return setShown(0);
    const fit = () => {
      measurer ??= document.createElement("canvas").getContext("2d");
      if (!measurer) return;
      const cs = getComputedStyle(el);
      measurer.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth;
      const i = list.findIndex((t) => measurer!.measureText(t).width <= room);
      setShown(i < 0 ? list.length - 1 : i);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [key]);
  const at = Math.min(shown, Math.max(0, texts.length - 1));
  return (
    <span ref={ref} className={className} title={at > 0 ? texts[0] : undefined}>
      {texts[at] ?? ""}
    </span>
  );
}

/**
 * The gray line at the end of a folder entry: unsupported files and skipped folders (they used to be silently left out, with no hint
 * where they went)
 */
export function NoteLine({ note, depth }: { note: FolderNote; depth: number }) {
  const intl = useIntl();
  const list = (xs: string[]) => shortList(intl, xs);
  return (
    <div className="lib-note" style={{ "--depth": depth } as CSSProperties}>
      {note.others && (
        <span title={intl.formatMessage({ id: "library.note.othersTitle" })}>
          {intl.formatMessage({ id: "library.note.others" }, { count: note.others.count, exts: list(note.others.exts) })}
        </span>
      )}
      {note.moreOff && (
        <span title={intl.formatMessage({ id: "library.note.moreOffTitle" })}>
          {intl.formatMessage({ id: "library.note.moreOff" }, { count: note.moreOff.count, exts: list(note.moreOff.exts) })}
        </span>
      )}
      {note.skipped && (
        <span title={intl.formatMessage({ id: "library.note.skippedTitle" })}>
          {intl.formatMessage({ id: "library.note.skipped" }, { names: list(note.skipped) })}
        </span>
      )}
    </div>
  );
}

/**
 * The version at the bottom left: users check it to confirm they are on the latest build.
 * If the UI and the app itself are not from the same build (only the UI was swapped, or only the shell was compiled) it turns red,
 * and the tooltip asks to reinstall
 */
export function VersionTag({ info }: { info?: AppInfo }) {
  const intl = useIntl();
  const mismatch = !!info && info.version !== APP_VERSION;
  const name = `${intl.formatMessage({ id: "brand.name" })} ${versionLabel(APP_VERSION)}${IS_BETA ? intl.formatMessage({ id: "settings.about.beta" }) : ""}`;
  const released = releaseDate(RELEASED);
  const title = [
    name,
    released ? intl.formatMessage({ id: "settings.about.released" }, { date: released }) : "",
    mismatch ? intl.formatMessage({ id: "app.version.mismatchHint" }) : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={`app-version${mismatch ? " is-mismatch" : ""}`} title={title}>
      {versionLabel(APP_VERSION)}
      {mismatch && intl.formatMessage({ id: "library.version.mismatch" }, { version: versionLabel(info.version) })}
    </span>
  );
}
