import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIntl } from "react-intl";
import { CATEGORIES, DATA_DIR, type MaterialKind } from "@sniptoss/core";
import { APP_VERSION, AUTHOR, HOMEPAGE, LICENSE_NAME, LICENSE_URL, RELEASED, releaseDate, versionLabel, versionText } from "./brand";
import { KeepPunctuation } from "./KeepPunctuation";
import { call, homeJoin, platform, recordsScreen, type AppInfo, type CaptureSettings, type HostError } from "./host";
import { ConfirmDialog } from "./Confirm";
import { copyDiagnostics, reportIssue, runtimeParts } from "./diagnostics";
import { AVAILABLE_LOCALES, LOCALE_NAMES, NEEDS_REVIEW, resolveLocale } from "./i18n";
import { ChevronIcon, CloseIcon, MinusIcon, PlusIcon } from "./icons";
import { useKeys } from "./keys";
import { Menu, trapTab, useRestoreFocus } from "./Menu";
import { hotkeyFrom, hotkeyParts, keycaps, prettyKeys } from "./hotkey";
import { openColorPicker, useColorPickerOpen } from "./ColorPicker";
import { colorName, darkSwatch, recentRow, sameColor } from "./markColors";
import { useRecentColors } from "./recentColors";
import { noticesFor, parseNotices, type Notice } from "./notices";
import { DEFAULT_PREFS, MARK_COLORS, NOT_SETTINGS, usePrefs, type Prefs } from "./prefs";
import { Sheet } from "./Sheet";
import { ShortcutSettings, type HeadSlots } from "./ShortcutSettings";
import { keyHint } from "./commands";
import { HOLD_TOOL_COMMANDS, holdableKeys } from "./holdKeys";
import { TEXT_SIZES, typeVars, type TextSize } from "./typeScale";
import { Wordmark } from "./Wordmark";

// The Settings window: what ordinary users need goes on the first pages, and anything that can be decided automatically is not listed (a snapshot is generated for every note),
// while expert options are tucked into "Advanced"; tray and launch at startup live under "General". Copy follows docs/design-rules.md, section 6 (copy), and always goes through messages

export type Section = "general" | "appearance" | "annotate" | "capture" | "ai" | "system" | "keys" | "advanced" | "about";

export const SECTIONS: readonly Section[] = ["general", "appearance", "annotate", "capture", "ai", "system", "keys", "advanced", "about"];

/** The messages of this page: settings.<page>.<item> */
function useT() {
  const intl = useIntl();
  return (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values);
}

/** The Settings window. Changes take effect and are saved immediately; there is no OK button */
export function SettingsDialog(props: {
  /** The notes folder of the current item */
  home?: string;
  onClose: () => void;
  onNotify: (text: string) => void;
  /** Which page to show first when opened (menu "Help → About", etc.) */
  initial?: Section;
  /** Differs on every open request: when Settings is already open and asked to open again (the toast's "Open Settings"), switch to the initial page */
  request?: number;
  /** A setting on the initial page to scroll to and point out for a moment (the name given to its Row) */
  row?: string;
}) {
  const [section, setSection] = useState<Section>(props.initial && SECTIONS.includes(props.initial) ? props.initial : "general");
  // Asked to open again (initial / request changed): switch to that page by comparing with the previous render during rendering (the React docs' "adjusting state based on the previous render" pattern, same as panelScope.ts; an effect would render one extra time)
  const [seenAsk, setSeenAsk] = useState({ initial: props.initial, request: props.request });
  if (props.initial !== seenAsk.initial || props.request !== seenAsk.request) {
    setSeenAsk({ initial: props.initial, request: props.request });
    if (props.initial && SECTIONS.includes(props.initial)) setSection(props.initial);
  }
  // Asked for one setting: bring its row into view and flash it (a class on the DOM, gone when the page is left)
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // request: asking again for the same row points it out again
    if (!props.row || props.request === undefined) return;
    const row = body.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(props.row)}"]`);
    if (!row) return;
    row.classList.add("is-pointed");
    // Rows that wait for the shell (tray, launch at startup) come in a moment later and push it down: bring it into view again then
    const scroll = () => row.scrollIntoView({ block: "center" });
    scroll();
    const again = [100, 300, 600].map((ms) => window.setTimeout(scroll, ms));
    const timer = window.setTimeout(() => row.classList.remove("is-pointed"), 3200);
    return () => {
      again.forEach(clearTimeout);
      clearTimeout(timer);
      row.classList.remove("is-pointed");
    };
  }, [props.row, props.request]);
  // While recording a shortcut, Esc means "cancel recording", not close Settings
  const [recording, setRecording] = useState(false);
  /** Places in the fixed title area a page can render into (portals): beside the title, and below it */
  const [headActions, setHeadActions] = useState<HTMLDivElement | null>(null);
  const [headBelow, setHeadBelow] = useState<HTMLDivElement | null>(null);
  /** The content has scrolled under the title: the line under the title shows (a new page starts at its top) */
  const [scrolled, setScrolled] = useState(false);
  const [seenSection, setSeenSection] = useState(section);
  if (section !== seenSection) {
    setSeenSection(section);
    setScrolled(false);
  }
  /** The "Restore Defaults" confirm dialog is open: Esc and Enter belong to it */
  const [confirmReset, setConfirmReset] = useState(false);
  /** About → Third-party notices is open: Esc closes only that */
  const [notices, setNotices] = useState(false);
  const { prefs, setPrefs } = usePrefs();
  const t = useT();
  // Keyboard focus: on open it goes into the dialog (the current tab), Tab cycles only inside, and closing returns to where it was (same as the confirm dialog and context menu)
  const overlay = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useRestoreFocus(overlay);
  useEffect(() => dialog.current?.querySelector<HTMLElement>(".settings-tab.is-on")?.focus(), []);
  const tab = (e: KeyboardEvent) => trapTab(dialog.current, e);
  // The color picker (mark color) takes the keys while it is open: Esc closes it, not Settings
  const picking = useColorPickerOpen();
  useKeys(
    { Escape: props.onClose, Tab: tab, "Shift+Tab": tab },
    { modal: true, enabled: !recording && !confirmReset && !notices && !picking },
  );

  return (
    <div className="overlay fade-in" ref={overlay} onPointerDown={props.onClose}>
      <div
        className="settings"
        ref={dialog}
        // Its own text size (Settings → Appearance → Settings text size), set in full so the interface's does not reach in (typeScale.ts)
        style={typeVars("settingsFontSize", prefs.settingsFontSize, true)}
        onPointerDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
      >
        <nav className="settings-nav">
          <div className="settings-title">{t("settings.title")}</div>
          {SECTIONS.map((s) => (
            <button key={s} className={`settings-tab${s === section ? " is-on" : ""}`} onClick={() => setSection(s)}>
              {t(`settings.${s}.title`)}
            </button>
          ))}
        </nav>
        {/* × sits on the dialog, not inside the scrolling content area, so it does not move when the content scrolls. No tooltip (everyone knows ×); the name is for screen readers */}
        <button className="dialog-close settings-close" onClick={props.onClose} aria-label={t("settings.close")}>
          <CloseIcon />
        </button>
        {/* The page title stays put above the scrolling content (the content used to scroll right up to the dialog's top edge, cut off with nothing above it).
            Each page starts at its top: the content area is rebuilt per page */}
        <div className="settings-main">
          {/* The title and the content share one centered column; the line under the title shows only once the content has scrolled under it */}
          <div className={`settings-head${scrolled ? " is-scrolled" : ""}`}>
            <div className="settings-column">
              <div className="settings-title-row">
                <h2>{t(`settings.${section}.title`)}</h2>
                {/* A page can put its own actions here (Keyboard Shortcuts: "Reset All") */}
                <div className="settings-head-actions" ref={setHeadActions} />
              </div>
              {/* …and what should stay in view while its content scrolls (Keyboard Shortcuts: the search box) */}
              <div ref={setHeadBelow} />
            </div>
          </div>
          <div className="settings-body" key={section} ref={body} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
            <div className="settings-column">
              {section === "general" && <General home={props.home} onNotify={props.onNotify} />}
              {section === "appearance" && <Appearance />}
              {section === "annotate" && <Annotate />}
              {section === "capture" && <Capture onNotify={props.onNotify} onRecording={setRecording} />}
              {section === "ai" && <Ai />}
              {section === "system" && <System onNotify={props.onNotify} />}
              {section === "keys" && (
                <Keys onNotify={props.onNotify} onRecording={setRecording} head={{ actions: headActions, below: headBelow }} />
              )}
              {section === "advanced" && <Advanced onNotify={props.onNotify} onReset={() => setConfirmReset(true)} />}
              {section === "about" && <About onNotify={props.onNotify} onNotices={() => setNotices(true)} />}
            </div>
          </div>
        </div>
        {/* Rendered into body (the settings box has an animated transform, and a fixed overlay inside it would move with it); React events still pass through the settings box, so clicking outside it does not close Settings */}
        {confirmReset &&
          createPortal(
            <ConfirmDialog
              title={t("settings.reset.title")}
              body={t("settings.reset.body")}
              confirm={t("settings.reset.confirm")}
              danger
              onConfirm={() => {
                setConfirmReset(false);
                // Remembered state (which new files have been seen) is not a setting and is left alone
                setPrefs(Object.fromEntries(Object.entries(DEFAULT_PREFS).filter(([k]) => !NOT_SETTINGS.includes(k as keyof Prefs))));
                props.onNotify(t("settings.reset.done"));
              }}
              onCancel={() => setConfirmReset(false)}
            />,
            document.body,
          )}
        {notices && createPortal(<NoticesSheet onClose={() => setNotices(false)} onNotify={props.onNotify} />, document.body)}
      </div>
    </div>
  );
}

// ---------- Widgets ----------

/** name: what the row is called when Settings is asked to point it out (SettingsDialog's row) */
function Row(props: { label: string; desc?: ReactNode; children: ReactNode; wide?: boolean; name?: string }) {
  return (
    <div className={`set-row${props.wide ? " is-wide" : ""}`} data-row={props.name}>
      <div className="set-text">
        <div className="set-label">{props.label}</div>
        {props.desc && (
          <div className="set-desc">
            <KeepPunctuation>{props.desc}</KeepPunctuation>
          </div>
        )}
      </div>
      <div className="set-control">{props.children}</div>
    </div>
  );
}

function Switch(props: { on: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      className={`switch${props.on ? " is-on" : ""}`}
      role="switch"
      aria-checked={props.on}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.on)}
    >
      <span className="switch-knob" />
    </button>
  );
}

function Choice<T extends string | number>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {props.options.map((o) => (
        <button key={String(o.value)} className={`seg${o.value === props.value ? " is-on" : ""}`} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A size in pixels: − and + step by one and grey out at the ends of the range (so the range shows itself), and the number can be typed:
 * a number within the range takes effect as it is typed; Enter, leaving the box or closing Settings (Esc, ×: the box goes away) takes
 * any other, pulled back into the range; ↑ ↓ step too
 */
function SizeField(props: { name: string; value: number; min: number; max: number; label: string; onChange: (v: number) => void }) {
  const t = useT();
  const [text, setText] = useState(String(props.value));
  const [seen, setSeen] = useState(props.value);
  if (props.value !== seen) {
    setSeen(props.value);
    setText(String(props.value));
  }
  const clamp = (v: number) => Math.min(props.max, Math.max(props.min, Math.round(v)));
  const set = (v: number) => {
    const next = clamp(v);
    setText(String(next));
    if (next !== props.value) props.onChange(next);
  };
  const take = () => {
    const typed = Number.parseInt(text, 10);
    if (Number.isFinite(typed)) set(typed);
    else setText(String(props.value));
  };
  // Settings closing takes the box away without a blur, and its Esc never reaches the box (useKeys handles it first)
  const takeOnClose = useEffectEvent(() => {
    const typed = Number.parseInt(text, 10);
    if (Number.isFinite(typed) && clamp(typed) !== props.value) props.onChange(clamp(typed));
  });
  useEffect(() => () => takeOnClose(), []);
  return (
    <div className="size-field">
      <button
        className="size-step"
        onClick={() => set(props.value - 1)}
        disabled={props.value <= props.min}
        aria-label={t("settings.appearance.smaller")}
        title={t("settings.appearance.smaller")}
      >
        <MinusIcon />
      </button>
      <label className="size-value">
        <input
          name={props.name}
          value={text}
          inputMode="numeric"
          maxLength={2}
          aria-label={props.label}
          spellCheck={false}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "");
            setText(digits);
            const typed = Number.parseInt(digits, 10);
            if (typed >= props.min && typed <= props.max && typed !== props.value) props.onChange(typed);
          }}
          onBlur={take}
          onKeyDown={(e) => {
            if (e.key === "Enter") take();
            else if (e.key === "ArrowUp") set(props.value + 1);
            else if (e.key === "ArrowDown") set(props.value - 1);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        px
      </label>
      <button
        className="size-step"
        onClick={() => set(props.value + 1)}
        disabled={props.value >= props.max}
        aria-label={t("settings.appearance.larger")}
        title={t("settings.appearance.larger")}
      >
        <PlusIcon />
      </button>
    </div>
  );
}

/** A group of rows on a page: a heading (left out when the page has only this group) above a box holding the rows, one line between rows */
function Section(props: { title?: string; children: ReactNode }) {
  return (
    <section className={`set-section${props.title ? "" : " is-plain"}`}>
      {props.title && <h3 className="set-section-title">{props.title}</h3>}
      <div className="set-card">{props.children}</div>
    </section>
  );
}

function Button(props: { onClick: () => void; children: ReactNode; disabled?: boolean; danger?: boolean }) {
  return (
    <button className={`btn btn-secondary btn-small${props.danger ? " btn-danger" : ""}`} onClick={props.onClick} disabled={props.disabled}>
      {props.children}
    </button>
  );
}

/** Reading the shell-side settings failed: say why and offer a retry (otherwise the whole page would be blank and say nothing) */
function LoadError(props: { reason: string; onRetry: () => void }) {
  const t = useT();
  return (
    <>
      <div className="error">{t("settings.loadFailed", { reason: props.reason })}</div>
      <button className="btn btn-secondary btn-small set-retry" onClick={props.onRetry}>
        {t("settings.retry")}
      </button>
    </>
  );
}

/** The settings for Screen Capture, the tray and launch at startup live in the shell (the shortcut and tray are needed right at startup), not in the UI's prefs */
function useCaptureSettings(onNotify: (t: string) => void) {
  const [c, setC] = useState<CaptureSettings>();
  const [loadError, setLoadError] = useState<string>();
  const fetchSettings = useCallback(() => {
    call("captureSettings")
      .then(setC)
      .catch((e: Error) => setLoadError(e.message));
  }, []);
  // Read directly on open (there is no error to clear yet); "Retry" clears the previous error first and then reads. Do not call setState synchronously in an effect (react(set-state-in-effect))
  const load = useCallback(() => {
    setLoadError(undefined);
    fetchSettings();
  }, [fetchSettings]);
  useEffect(fetchSettings, [fetchSettings]);
  const save = async (patch: Partial<Omit<CaptureSettings, "hotkeyError" | "hotkeyTypes" | "hotkeyMoved" | "defaultFolder">>) => {
    try {
      setC(await call("setCaptureSettings", patch));
      window.dispatchEvent(new Event("sniptoss:capture-settings")); // The shortcut shown on the title bar and menus follows
    } catch (e) {
      onNotify((e as Error).message);
    }
  };
  return { c, loadError, load, save };
}

/** The app's version and paths (Advanced and About pages); a failed read says why and offers a retry (otherwise it would show "…" forever) */
function useAppInfo() {
  const [info, setInfo] = useState<AppInfo>();
  const [error, setError] = useState<string>();
  const fetchInfo = useCallback(() => {
    call("appInfo")
      .then(setInfo)
      .catch((e: Error) => setError(e.message));
  }, []);
  // Same as useCaptureSettings: read directly on open; only "Retry" clears the previous error first
  const load = useCallback(() => {
    setError(undefined);
    fetchInfo();
  }, [fetchInfo]);
  useEffect(fetchInfo, [fetchInfo]);
  return { info, error, load };
}

/** Show in File Explorer: say missing when the folder has not been created yet, and report other causes (File Explorer cannot start, access denied) as they are, instead of always saying it does not exist */
function reveal(path: string, missing: string, onNotify: (t: string) => void) {
  return call("reveal", { path }).catch((e: HostError) => onNotify(e.code === "notFound" ? missing : e.message));
}

/**
 * Interface language (Settings → General, ADR-0001 item 6): "Follow system" says which language it currently resolves to, followed by the languages that have messages, each named in its own language.
 * A change takes effect immediately (UI, tray, capture overlay); the REVIEW.md of existing projects does not change with it (it remembers its own language)
 */
function LanguagePicker() {
  const t = useT();
  const { prefs, setPrefs } = usePrefs();
  const { info } = useAppInfo();
  const system = resolveLocale("system", info?.systemLanguage ?? navigator.language);
  const current = (AVAILABLE_LOCALES as readonly string[]).includes(prefs.language) ? prefs.language : "system";
  const options = [
    { value: "system", label: t("settings.general.languageSystem", { name: LOCALE_NAMES[system] }), lang: undefined },
    ...AVAILABLE_LOCALES.map((l) => ({ value: l as string, label: LOCALE_NAMES[l], lang: l })),
  ];
  const label = options.find((o) => o.value === current)?.label ?? options[0].label;
  return (
    <Menu
      align="left"
      buttonClass="btn btn-secondary btn-small set-select"
      trigger={() => (
        <>
          <span lang={options.find((o) => o.value === current)?.lang}>{label}</span>
          <ChevronIcon />
        </>
      )}
      items={options.map((o) => ({
        label: o.label,
        checked: o.value === current,
        radio: true,
        onClick: () => setPrefs({ language: o.value }),
      }))}
    />
  );
}

/** The description for the items that write to the registry (launch at startup, context menu): in the portable build a separate line says why they are unavailable (the switch is grayed out).
 * A component of its own, so Row's KeepPunctuation does not reach into it: the text is put in KeepPunctuation here (S9) */
function RegistryDesc(props: { desc: string; portable: boolean }) {
  const t = useT();
  return (
    <KeepPunctuation>
      {props.desc}
      {props.portable && <div className="set-desc-line">{t("settings.portable.unavailable")}</div>}
    </KeepPunctuation>
  );
}

// ---------- Sections ----------

function General(props: { home?: string; onNotify: (t: string) => void }) {
  const t = useT();
  const locale = useIntl().locale;
  const { prefs, setPrefs } = usePrefs();
  const capture = useCaptureSettings(props.onNotify);
  const portable = useAppInfo().info?.portable === true;
  const dataDir = props.home ? homeJoin(props.home, DATA_DIR) : undefined;
  return (
    <>
      <Section title={t("settings.general.interface")}>
        <Row
          label={t("settings.general.language")}
          desc={
            <>
              {t("settings.general.languageDesc")}
              {/* Second-tier languages have not been reviewed by native speakers yet: say so and welcome corrections (ADR-0001 item 4) */}
              {(NEEDS_REVIEW as readonly string[]).includes(locale) && (
                <div className="set-desc-line">{t("settings.general.languageReview")}</div>
              )}
            </>
          }
        >
          <LanguagePicker />
        </Row>
        {/* Beginner mode (onboarding.ts): one switch for everything that teaches, so whoever knows the app can turn it all off */}
        <Row name="beginner" label={t("settings.general.beginner")}>
          <Switch on={prefs.beginner} onChange={(v) => setPrefs({ beginner: v })} />
        </Row>
      </Section>
      <Section title={t("settings.general.app")}>
        {capture.loadError ? (
          <div className="set-row">
            <LoadError reason={capture.loadError} onRetry={capture.load} />
          </div>
        ) : (
          capture.c && (
            <>
              <Row label={t("settings.general.tray")} desc={t("settings.general.trayDesc")}>
                <Switch on={capture.c.keepInTray} onChange={(v) => void capture.save({ keepInTray: v })} />
              </Row>
              <Row
                label={t("settings.general.autostart")}
                desc={<RegistryDesc desc={t("settings.general.autostartDesc")} portable={portable} />}
              >
                <Switch on={capture.c.autostart} disabled={portable} onChange={(v) => void capture.save({ autostart: v })} />
              </Row>
            </>
          )
        )}
        {/* Check for updates (app/Updates.cs): the app goes online only here, so it is its own item and says what it checks (About → Privacy says so too) */}
        <Row label={t("settings.general.updateCheck")} desc={t("settings.general.updateCheckDesc")}>
          <Switch on={prefs.updateCheck} onChange={(v) => setPrefs({ updateCheck: v })} />
        </Row>
      </Section>
      <Section title={t("settings.general.projects")}>
        <Row label={t("settings.general.initialSelect")}>
          <Choice
            value={prefs.initialSelect}
            options={[
              { value: "first", label: t("settings.general.initialFirst") },
              { value: "firstOpen", label: t("settings.general.initialOpen") },
            ]}
            onChange={(v) => setPrefs({ initialSelect: v })}
          />
        </Row>
        <Row
          label={t("settings.general.storage")}
          desc={
            <>
              {t("settings.general.storageDesc")}
              <br />
              {dataDir ? <code>{dataDir}</code> : t("settings.general.storageNone")}
            </>
          }
        >
          <Button disabled={!dataDir} onClick={() => void reveal(dataDir!, t("settings.general.storageMissing"), props.onNotify)}>
            {t("settings.reveal")}
          </Button>
        </Row>
      </Section>
    </>
  );
}

function Appearance() {
  const t = useT();
  const { prefs, setPrefs } = usePrefs();
  const size = (which: TextSize) => (
    <SizeField
      name={which}
      value={prefs[which]}
      min={TEXT_SIZES[which].min}
      max={TEXT_SIZES[which].max}
      label={t(`settings.appearance.${which}`)}
      onChange={(v) => setPrefs({ [which]: v })}
    />
  );
  return (
    <>
      <Section title={t("settings.appearance.size")}>
        {/* Interface size scales everything, controls included; the text sizes below change only the text, within what the controls hold */}
        <Row label={t("settings.appearance.uiScale")}>
          <Choice
            value={prefs.uiScale}
            options={[0.9, 1, 1.1, 1.25].map((v) => ({ value: v, label: `${Math.round(v * 100)}%` }))}
            onChange={(v) => setPrefs({ uiScale: v })}
          />
        </Row>
        <Row name="uiFontSize" label={t("settings.appearance.uiFontSize")} desc={t("settings.appearance.uiFontSizeDesc")}>
          {size("uiFontSize")}
        </Row>
        <Row name="noteFontSize" label={t("settings.appearance.noteFontSize")} desc={t("settings.appearance.noteFontSizeDesc")}>
          {size("noteFontSize")}
        </Row>
        <Row name="settingsFontSize" label={t("settings.appearance.settingsFontSize")}>
          {size("settingsFontSize")}
        </Row>
      </Section>
      <Section title={t("settings.appearance.display")}>
        <Row label={t("settings.appearance.backdrop")}>
          <Choice
            value={prefs.backdrop}
            options={[
              { value: "blur", label: t("settings.appearance.backdropBlur") },
              { value: "plain", label: t("settings.appearance.backdropPlain") },
            ]}
            onChange={(v) => setPrefs({ backdrop: v })}
          />
        </Row>
        <Row label={t("settings.appearance.reduceMotion")}>
          <Choice
            value={prefs.reduceMotion}
            options={[
              { value: "system", label: t("settings.appearance.reduceMotionSystem") },
              { value: "on", label: t("settings.appearance.reduceMotionOn") },
              { value: "off", label: t("settings.appearance.reduceMotionOff") },
            ]}
            onChange={(v) => setPrefs({ reduceMotion: v })}
          />
        </Row>
        <Row label={t("settings.appearance.pointerCursor")} desc={t("settings.appearance.pointerCursorDesc")}>
          <Switch on={prefs.pointerCursor} onChange={(v) => setPrefs({ pointerCursor: v })} />
        </Row>
      </Section>
    </>
  );
}

function Annotate() {
  const t = useT();
  const { prefs, setPrefs } = usePrefs();
  return (
    <>
      <Section title={t("settings.annotate.newNotes")}>
        <Row label={t("settings.annotate.category")} desc={t("settings.annotate.categoryDesc")}>
          <Choice
            value={prefs.defaultCategory}
            options={CATEGORIES.map((c) => ({ value: c, label: t(`category.${c}`) }))}
            onChange={(v) => setPrefs({ defaultCategory: v })}
          />
        </Row>
        <Row label={t("settings.annotate.autoCompose")} desc={t("settings.annotate.autoComposeDesc")}>
          <Switch on={prefs.autoCompose} onChange={(v) => setPrefs({ autoCompose: v })} />
        </Row>
      </Section>
      <Section title={t("settings.annotate.marks")}>
        <MarkStyle />
        <Row label={t("settings.annotate.showResolved")}>
          <Switch on={prefs.showResolved} onChange={(v) => setPrefs({ showResolved: v })} />
        </Row>
      </Section>
      <Section title={t("settings.annotate.video")}>
        <Row label={t("settings.annotate.pause")}>
          <Switch on={prefs.pauseOnAnnotate} onChange={(v) => setPrefs({ pauseOnAnnotate: v })} />
        </Row>
        <Row label={t("settings.annotate.loop")}>
          <Switch on={prefs.loop} onChange={(v) => setPrefs({ loop: v })} />
        </Row>
        <Row label={t("settings.annotate.waveform")}>
          <Switch on={prefs.waveform} onChange={(v) => setPrefs({ waveform: v })} />
        </Row>
        <Row label={t("settings.annotate.timeFormat")} desc={t("settings.annotate.timeFormatDesc")}>
          <Choice
            value={prefs.timeFormat}
            options={[
              { value: "seconds", label: t("settings.annotate.timeSeconds") },
              { value: "timecode", label: t("settings.annotate.timeTimecode") },
              { value: "frames", label: t("settings.annotate.timeFrames") },
            ]}
            onChange={(v) => setPrefs({ timeFormat: v })}
          />
        </Row>
      </Section>
    </>
  );
}

/** The mark color and line width (Settings → Annotations → Marks) */
function MarkStyle() {
  const t = useT();
  const intl = useIntl();
  const { prefs, setPrefs } = usePrefs();
  const recent = recentRow(useRecentColors(), prefs.markColor);
  const swatch = (c: string, name: string) => (
    <button
      key={c}
      className={`swatch${sameColor(prefs.markColor, c) ? " is-on" : ""}`}
      style={{ background: c }}
      data-dark={darkSwatch(c) || undefined}
      onClick={() => setPrefs({ markColor: c })}
      aria-label={name}
      data-tip={name}
    />
  );
  return (
    <>
      <Row label={t("settings.annotate.color")}>
        <div className="swatches">
          {MARK_COLORS.map((c) => swatch(c, colorName(intl, c)))}
          {/* After a divider: the recent custom colors and the hue disc that opens the color picker (same as the color rows on the canvas) */}
          <span className="swatch-sep" />
          {recent.map((c) => swatch(c, intl.formatMessage({ id: "markColor.recent" }, { name: colorName(intl, c) })))}
          <button
            className="swatch is-custom"
            onClick={(e) =>
              openColorPicker({
                at: e.currentTarget.getBoundingClientRect(),
                initial: prefs.markColor,
                onPick: (c) => setPrefs({ markColor: c }),
                owner: e.currentTarget,
              })
            }
            aria-label={t("markColor.custom")}
            data-tip={t("markColor.custom")}
          />
        </div>
      </Row>
      <Row label={t("settings.annotate.width")}>
        <Choice
          value={prefs.markWidth}
          options={[
            { value: 1.5, label: t("settings.annotate.widthThin") },
            { value: 2, label: t("settings.annotate.widthMedium") },
            { value: 3, label: t("settings.annotate.widthThick") },
          ]}
          onChange={(v) => setPrefs({ markWidth: v })}
        />
      </Row>
    </>
  );
}

function Capture(props: { onNotify: (t: string) => void; onRecording: (on: boolean) => void }) {
  const t = useT();
  const { c, loadError, load, save } = useCaptureSettings(props.onNotify);
  const pickFolder = async () => {
    try {
      const path = await call("pickFolder", { title: t("settings.capture.pickFolder") });
      if (path) await save({ folder: path });
    } catch (e) {
      props.onNotify((e as Error).message);
    }
  };
  if (loadError)
    return (
      <>
        <LoadError reason={loadError} onRetry={load} />
      </>
    );
  if (!c) return null;
  const folder = c.folder || c.defaultFolder;
  const recordings = c.recordingFolder || c.defaultRecordingFolder || "";
  const pickRecordingFolder = async () => {
    try {
      const path = await call("pickFolder", { title: t("settings.capture.pickRecordingFolder") });
      if (path) await save({ recordingFolder: path });
    } catch (e) {
      props.onNotify((e as Error).message);
    }
  };
  const openAccess = async () => {
    try {
      await call("openScreenAccessSettings");
    } catch (e) {
      props.onNotify((e as Error).message);
    }
  };
  return (
    <>
      {/* Mac only: macOS must allow the app to record the screen before any capture starts */}
      {c.screenAccess !== undefined && (
        <Section title={t("settings.capture.access")}>
          <Row
            label={t("settings.capture.access")}
            desc={
              c.screenAccess ? (
                t("settings.capture.accessOn")
              ) : (
                <span className="text-warn">{t("settings.capture.accessOff", { app: t("brand.name") })}</span>
              )
            }
          >
            {!c.screenAccess && <Button onClick={() => void openAccess()}>{t("settings.capture.openAccess")}</Button>}
          </Row>
        </Section>
      )}
      <Section title={t("settings.capture.start")}>
        <Row label={t("settings.capture.hotkey")} desc={<HotkeyDesc c={c} />}>
          <HotkeyInput value={c.hotkey} onChange={(v) => void save({ hotkey: v })} onRecording={props.onRecording} />
        </Row>
        <Row label={t("settings.capture.hide")} desc={t("settings.capture.hideDesc")}>
          <Switch on={c.hideWindow} onChange={(v) => void save({ hideWindow: v })} />
        </Row>
      </Section>
      <Section title={t("settings.capture.output")}>
        <Row label={t("settings.capture.notes")} desc={t("settings.capture.notesDesc")}>
          <Switch on={c.notesInImage} onChange={(v) => void save({ notesInImage: v })} />
        </Row>
        <Row
          label={t("settings.capture.folder")}
          desc={
            <>
              <code>{folder}</code>
              {c.folder ? "" : t("settings.capture.folderDefault")}
            </>
          }
        >
          <div className="set-actions">
            <Button onClick={() => void pickFolder()}>{t("settings.capture.change")}</Button>
            {c.folder && <Button onClick={() => void save({ folder: "" })}>{t("settings.capture.reset")}</Button>}
            <Button onClick={() => void reveal(folder, t("settings.capture.folderMissing"), props.onNotify)}>{t("settings.open")}</Button>
          </div>
        </Row>
      </Section>
      {/* Screen recording: only where the shell records (Windows; the Mac shell sends none of these) */}
      {platform !== "mac" && c.recordSystemSound !== undefined && (
        <Section title={t("settings.capture.recording")}>
          <Row label={t("settings.capture.recordOn")} desc={t("settings.capture.recordOnDesc")}>
            <Switch on={c.recordOn !== false} onChange={(v) => void save({ recordOn: v })} />
          </Row>
          {c.recordOn !== false && (
            <>
              <Row
                label={t("settings.capture.recordHotkey")}
                desc={
                  c.recordHotkeyError ? (
                    <span className="text-danger">
                      <KeepPunctuation>{c.recordHotkeyError}</KeepPunctuation>
                    </span>
                  ) : (
                    t("settings.capture.recordHotkeyDesc")
                  )
                }
              >
                <HotkeyInput
                  value={c.recordHotkey ?? ""}
                  onChange={(v) => void save({ recordHotkey: v })}
                  onRecording={props.onRecording}
                />
              </Row>
              <Row label={t("settings.capture.recordSystem")} desc={t("settings.capture.recordSystemDesc")}>
                <Switch on={c.recordSystemSound} onChange={(v) => void save({ recordSystemSound: v })} />
              </Row>
              <Row label={t("settings.capture.recordMic")}>
                <Switch on={!!c.recordMicrophone} onChange={(v) => void save({ recordMicrophone: v })} />
              </Row>
              <Row
                label={t("settings.capture.recordingFolder")}
                desc={
                  <>
                    <code>{recordings}</code>
                    {c.recordingFolder ? "" : t("settings.capture.recordingFolderDefault")}
                  </>
                }
              >
                <div className="set-actions">
                  <Button onClick={() => void pickRecordingFolder()}>{t("settings.capture.change")}</Button>
                  {c.recordingFolder && <Button onClick={() => void save({ recordingFolder: "" })}>{t("settings.capture.reset")}</Button>}
                  <Button onClick={() => void reveal(recordings, t("settings.capture.recordingFolderMissing"), props.onNotify)}>
                    {t("settings.open")}
                  </Button>
                </div>
              </Row>
            </>
          )}
        </Section>
      )}
    </>
  );
}

/**
 * What is said under the Screen Capture shortcut: why it could not be registered, which character it blocks typing, or how to clear it.
 * Each text goes through KeepPunctuation itself: the row's own one only sees an element here, not its text
 */
function HotkeyDesc({ c }: { c: CaptureSettings }) {
  const t = useT();
  if (c.hotkeyError)
    return (
      <span className="text-danger">
        <KeepPunctuation>{c.hotkeyError}</KeepPunctuation>
      </span>
    );
  // A recorded combination types a character on an installed keyboard layout (AltGr = Ctrl+Alt): it is used anyway, but the text says which character it blocks
  if (c.hotkeyTypes)
    return (
      <span className="text-warn">
        <KeepPunctuation>
          {t("settings.capture.hotkeyTypes", { keys: keycaps(prettyKeys(c.hotkey), t), typed: c.hotkeyTypes })}
        </KeepPunctuation>
      </span>
    );
  return <KeepPunctuation>{t("settings.capture.hotkeyDesc")}</KeepPunctuation>;
}

/** Shortcut recording box: click to start recording, and pressing a combination saves it */
/** chip: drawn like the keys in Settings → Keyboard Shortcuts (that page lists the Screen Capture shortcut too) */
function HotkeyInput(props: { value: string; onChange: (v: string) => void; onRecording: (on: boolean) => void; chip?: boolean }) {
  const t = useT();
  const [recording, setRecording] = useState(false);
  /** An unusable combination was pressed while recording: say so in the box and keep waiting */
  const [hint, setHint] = useState<string>();
  // Clear the previous hint when recording starts / ends: by comparing with the previous render during rendering (the React docs' "adjusting state based on the previous render" pattern, same as panelScope.ts; an effect is not used)
  const [seenRecording, setSeenRecording] = useState(recording);
  if (recording !== seenRecording) {
    setSeenRecording(recording);
    setHint(undefined);
  }
  const button = useRef<HTMLButtonElement>(null);
  // The callback is new on every render, so go through an Effect Event to get the latest one: while recording, a parent re-render must not repeatedly stop / restart the shortcut (writing it into a ref during render violates react(refs))
  const emitChange = useEffectEvent((v: string) => props.onChange(v));
  const emitRecording = useEffectEvent((on: boolean) => props.onRecording(on));
  // On the Mac the rule is "needs Command or Control", and the text says that
  const shiftOnlyText = useEffectEvent(() => t(platform === "mac" ? "settings.hotkey.needsCommand" : "settings.hotkey.shiftOnly"));
  // layout effect: attach the listeners right at the click. A regular effect waits until this frame is painted, and the first key pressed right after the click would be missed (inevitable when the machine is busy)
  useLayoutEffect(() => {
    emitRecording(recording);
    if (!recording) return;
    void call("captureHotkeyPause", { pause: true });
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") return setRecording(false);
      if (e.key === "Backspace" || e.key === "Delete") {
        emitChange("");
        return setRecording(false);
      }
      // The system takes PrintScreen on key down first and the page only receives the release: handle it in up
      if (e.code === "PrintScreen") return;
      record(e);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "PrintScreen") return;
      e.preventDefault();
      record(e);
    };
    const record = (e: KeyboardEvent) => {
      const hotkey = hotkeyFrom(e);
      // Only modifier keys were pressed, or no modifier was included: keep waiting
      if (hotkey === undefined) return;
      if (hotkey === "shiftOnly") return setHint(shiftOnlyText());
      emitChange(hotkey);
      setRecording(false);
    };
    // Clicking elsewhere or switching to another app = no change (if you opened it and changed your mind, clicking anywhere cancels)
    const outside = (e: PointerEvent) => {
      if (!button.current?.contains(e.target as Node)) setRecording(false);
    };
    const blur = () => setRecording(false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", blur);
      void call("captureHotkeyPause", { pause: false });
    };
  }, [recording]);
  return (
    <button
      ref={button}
      className={`${props.chip ? "key-pill" : "hotkey-input"}${recording ? " is-recording" : ""}`}
      onClick={() => setRecording((r) => !r)}
      title={recording ? t("settings.hotkey.recordingTitle") : t("settings.hotkey.title")}
    >
      {recording ? (
        <span className={hint ? "text-danger" : "muted"}>{hint ?? t("settings.hotkey.recording")}</span>
      ) : props.value ? (
        hotkeyParts(props.value).map((k) => (props.chip ? <span key={k}>{keycaps(k, t)}</span> : <kbd key={k}>{keycaps(k, t)}</kbd>))
      ) : (
        <span className="muted">{t("settings.hotkey.none")}</span>
      )}
    </button>
  );
}

function Ai() {
  const t = useT();
  const { prefs, setPrefs } = usePrefs();
  return (
    <>
      <Section title={t("sc.notes.copy")}>
        <Row label={t("settings.ai.extra")} wide>
          <textarea
            name="prompt-extra"
            className="text-area"
            rows={3}
            value={prefs.promptExtra}
            onChange={(e) => setPrefs({ promptExtra: e.target.value })}
            spellCheck={false}
            placeholder={t("settings.ai.extraPlaceholder")}
          />
        </Row>
      </Section>
      <Section title={t("sc.notes.copyImages")}>
        <Row label={t("settings.ai.imagesLayout")}>
          <Choice
            value={prefs.copyImages}
            options={[
              { value: "merged", label: t("settings.ai.images.merged") },
              { value: "each", label: t("settings.ai.images.each") },
            ]}
            onChange={(v) => setPrefs({ copyImages: v })}
          />
        </Row>
        {/* The limit only matters when frames can share an image */}
        {prefs.copyImages === "merged" && (
          <Row label={t("settings.ai.imagesMax")} desc={t("settings.ai.imagesMaxDesc")}>
            <Choice
              value={prefs.copyImagesMax}
              options={[
                { value: 10, label: "10" },
                { value: 20, label: "20" },
                { value: 0, label: t("settings.ai.imagesMax.none") },
              ]}
              onChange={(v) => setPrefs({ copyImagesMax: v })}
            />
          </Row>
        )}
      </Section>
    </>
  );
}

function System(props: { onNotify: (t: string) => void }) {
  return platform === "mac" ? <MacSystem /> : <WindowsSystem onNotify={props.onNotify} />;
}

/** The Mac has nothing to switch here: Open With in Finder and dropping onto the Dock icon come from the app's declared file types */
function MacSystem() {
  const t = useT();
  return (
    <Section>
      <Row label={t("settings.system.openWith")} desc={t("settings.system.openWithDesc", { app: t("brand.name") })}>
        <span className="muted">{t("settings.system.dropOn")}</span>
      </Row>
      <Row label={t("settings.system.drop")} desc={t("settings.system.dropDesc")}>
        <span className="muted">{t("settings.system.dropOn")}</span>
      </Row>
    </Section>
  );
}

function WindowsSystem(props: { onNotify: (t: string) => void }) {
  const t = useT();
  const [shell, setShell] = useState<boolean>();
  const [loadError, setLoadError] = useState<string>();
  const portable = useAppInfo().info?.portable === true;
  // A failed read: say why and offer a retry, with no switches shown (otherwise the switches would sit at "off" and stay clickable)
  const fetchShell = useCallback(() => {
    call("shellIntegration")
      .then(setShell)
      .catch((e: Error) => setLoadError(e.message));
  }, []);
  // Same as useCaptureSettings: read directly on open; only "Retry" clears the previous error first
  const load = useCallback(() => {
    setLoadError(undefined);
    fetchShell();
  }, [fetchShell]);
  useEffect(fetchShell, [fetchShell]);
  // Report by the result read back, not by the click (when the registry write did not take, the switch springs back, instead of still saying "added")
  const toggleShell = async (on: boolean) => {
    try {
      await call("setShellIntegration", { enable: on });
      const now = await call("shellIntegration");
      setShell(now);
      props.onNotify(t(now !== on ? "settings.shell.notApplied" : now ? "settings.system.shellAdded" : "settings.system.shellRemoved"));
    } catch (e) {
      props.onNotify((e as Error).message);
    }
  };
  if (loadError) return <LoadError reason={loadError} onRetry={load} />;
  if (shell === undefined) return null;
  return (
    <Section>
      <Row
        label={t("settings.system.shell")}
        desc={<RegistryDesc desc={t("settings.system.shellDesc", { app: t("brand.name") })} portable={portable} />}
      >
        <Switch on={shell} disabled={portable} onChange={toggleShell} />
      </Row>
    </Section>
  );
}

/**
 * Keyboard Shortcuts (ShortcutSettings.tsx). The Screen Capture and recording shortcuts are global ones the shell registers, kept with the
 * capture settings: their rows record them through the same box as Settings → Screen Capture
 */
function Keys(props: { onNotify: (t: string) => void; onRecording: (on: boolean) => void; head: HeadSlots }) {
  const { c, save } = useCaptureSettings(props.onNotify);
  const row = (value: string, error: string | null | undefined, set: (v: string) => void) => ({
    pill: <HotkeyInput value={value} onChange={set} onRecording={props.onRecording} chip />,
    hasKey: value !== "",
    clear: () => set(""),
    error,
  });
  return (
    <ShortcutSettings
      head={props.head}
      onRecording={props.onRecording}
      recording={!c || recordsScreen(c)}
      globals={
        c
          ? {
              "capture.start": row(c.hotkey, c.hotkeyError, (hotkey) => void save({ hotkey })),
              "capture.startRecord": row(c.recordHotkey ?? "", c.recordHotkeyError, (recordHotkey) => void save({ recordHotkey })),
            }
          : {}
      }
    />
  );
}

function Advanced(props: { onNotify: (t: string) => void; onReset: () => void }) {
  const t = useT();
  const intl = useIntl();
  const { prefs, setPrefs } = usePrefs();
  /** The keys that can be held ("C, R, O, B or A"), as they are in Settings → Keyboard Shortcuts */
  const holdKeys = intl.formatList(
    holdableKeys(HOLD_TOOL_COMMANDS, prefs.keybindings).map((k) => keycaps(keyHint(k), (id) => intl.formatMessage({ id }))),
    { type: "disjunction" },
  );
  const { info, error: infoError, load: loadInfo } = useAppInfo();
  const [draft, setDraft] = useState("");
  const act = (p: Promise<unknown>) => p.catch((e: Error) => props.onNotify(e.message));
  // PDF and PPT do not appear until they can be annotated (otherwise turning them on would only list rows that are useless once opened); the shell does not scan them either
  const kinds: { kind: MaterialKind; ext: string }[] = [
    { kind: "image", ext: "png jpg webp gif svg bmp avif" },
    { kind: "video", ext: "mp4 webm mov m4v" },
    { kind: "audio", ext: "mp3 wav m4a flac ogg" },
  ];
  // Compare by name (case-insensitive, like the shell's scan): ones with a path can never match, so they are rejected; names differing only in case count as duplicates
  const addDir = () => {
    const name = draft.trim();
    if (/[\\/]/.test(name)) return props.onNotify(t("settings.skipDirs.noPath"));
    if (name && !prefs.skipDirs.some((d) => d.toLowerCase() === name.toLowerCase())) setPrefs({ skipDirs: [...prefs.skipDirs, name] });
    setDraft("");
  };
  return (
    <>
      {infoError && <LoadError reason={infoError} onRetry={loadInfo} />}
      <Section title={t("settings.advanced.notes")}>
        <Row
          label={t("settings.advanced.author")}
          desc={t("settings.advanced.authorDesc", { name: info ? t("settings.advanced.authorName", { name: info.userName }) : "" })}
        >
          <input
            name="author"
            className="text-input"
            value={prefs.author}
            placeholder={info?.userName ?? "user"}
            onChange={(e) => setPrefs({ author: e.target.value })}
            spellCheck={false}
          />
        </Row>
        <Row label={t("settings.advanced.hold")} desc={t("settings.advanced.holdDesc", { keys: holdKeys })}>
          <Switch on={prefs.holdTools} onChange={(v) => setPrefs({ holdTools: v })} />
        </Row>
      </Section>
      <Section title={t("settings.advanced.list")}>
        {kinds.map((k) => (
          <Row key={k.kind} label={t(`settings.advanced.kind.${k.kind}`)} desc={k.ext}>
            <Switch on={prefs.kinds[k.kind]} onChange={(v) => setPrefs({ kinds: { ...prefs.kinds, [k.kind]: v } })} />
          </Row>
        ))}
        <Row
          label={t("settings.advanced.kind.more")}
          desc={t("settings.advanced.kind.moreDesc", { exts: "tiff heic ico apng jfif mkv aac opus" })}
        >
          <Switch on={prefs.moreFormats} onChange={(v) => setPrefs({ moreFormats: v })} />
        </Row>
        <Row label={t("settings.advanced.skip")} desc={t("settings.skipDirs.desc")} wide>
          <div className="chips">
            {prefs.skipDirs.map((d) => (
              <span key={d} className="chip-tag">
                {d}
                <button
                  onClick={() => setPrefs({ skipDirs: prefs.skipDirs.filter((x) => x !== d) })}
                  aria-label={t("settings.advanced.skipRemove", { name: d })}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              name="skip-folder"
              className="text-input chip-input"
              value={draft}
              placeholder={t("settings.advanced.skipPlaceholder")}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addDir()}
              spellCheck={false}
            />
          </div>
        </Row>
      </Section>
      <Section title={t("settings.advanced.files")}>
        <Row label={t("settings.advanced.review")} desc={t("settings.advanced.reviewDesc")}>
          <Switch on={prefs.reviewIncludeResolved} onChange={(v) => setPrefs({ reviewIncludeResolved: v })} />
        </Row>
        <Row label={t("settings.advanced.shotSize")} desc={t("settings.advanced.shotSizeDesc", { dir: `${DATA_DIR}/snapshots/` })}>
          <Choice
            value={prefs.snapshotMax}
            options={[
              { value: 1280, label: "1280" },
              { value: 1600, label: "1600" },
              { value: 2048, label: "2048" },
              { value: 0, label: t("settings.advanced.shotOriginal") },
            ]}
            onChange={(v) => setPrefs({ snapshotMax: v })}
          />
        </Row>
        <Row label={t("settings.advanced.shotFormat")} desc={t("settings.advanced.shotFormatDesc")}>
          <Choice
            value={prefs.snapshotFormat}
            options={[
              { value: "png", label: "PNG" },
              { value: "jpeg", label: "JPEG" },
            ]}
            onChange={(v) => setPrefs({ snapshotFormat: v })}
          />
        </Row>
      </Section>
      <Section title={t("settings.advanced.debug")}>
        <Row label={t("settings.advanced.settingsFile")} desc={info?.settingsPath}>
          <Button onClick={() => act(call("reveal", { path: "@settings" }))}>{t("settings.reveal")}</Button>
        </Row>
        <Row label={t("settings.advanced.appPath")} desc={info?.exe}>
          <Button onClick={() => act(call("reveal", { path: "@app" }))}>{t("settings.reveal")}</Button>
        </Row>
        <Row label={t("settings.advanced.logs")} desc={info?.logDir}>
          <Button onClick={() => act(call("reveal", { path: "@logs" }))}>{t("settings.open")}</Button>
        </Row>
        {platform !== "mac" && (
          <Row label={t("settings.advanced.devTools")} desc={t("settings.advanced.devToolsDesc")}>
            <Button onClick={() => act(call("openDevTools"))}>{t("settings.open")}</Button>
          </Row>
        )}
      </Section>
      {/* Confirm first and say exactly what gets restored (a description saying "all" would be wrong: Screen Capture and system integration are left alone) */}
      <Section>
        <Row label={t("settings.reset.label")} desc={t("settings.reset.desc")}>
          <Button danger onClick={props.onReset}>
            {t("settings.reset.button")}
          </Button>
        </Row>
      </Section>
    </>
  );
}

/**
 * Third-party notices (shipped with the app and visible under About): the root THIRD-PARTY-NOTICES.txt (generated by scripts/build-notices.mjs),
 * about 100 KB, loaded only when opened (a separate bundle, so startup is not slowed). Listed component by component (split by notices.ts; the Mac app leaves out the components
 * only the Windows app ships); the intro and table header follow the interface language;
 * the license texts stay in English and are not translated (the original governs, a translation has no force), and a row expands only when clicked (a whole page of English would be unreadable for people who do not read English)
 */
function NoticesSheet(props: { onClose: () => void; onNotify: (t: string) => void }) {
  const t = useT();
  const [list, setList] = useState<Notice[]>();
  const [failed, setFailed] = useState<string>();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    import("../../../THIRD-PARTY-NOTICES.txt?raw").then(
      (m) => setList(noticesFor(parseNotices(m.default), platform)),
      (e: Error) => setFailed(e.message),
    );
  }, []);
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const visit = (url: string) => call("openExternal", { url }).catch((e: Error) => props.onNotify(e.message));
  return (
    <Sheet title={t("settings.notices.title")} className="sheet-notices" onClose={props.onClose}>
      {failed ? (
        <p className="text-danger">{failed}</p>
      ) : (
        <>
          <p className="notices-intro">{t("settings.notices.intro", { app: t("brand.name") })}</p>
          {/* The header is for sighted users only; screen readers read each row's button (name, version and license read together) */}
          <div className="notices-head" aria-hidden="true">
            <span />
            <span>{t("settings.notices.component")}</span>
            <span>{t("settings.notices.version")}</span>
            <span>{t("settings.about.license")}</span>
          </div>
          {list?.map((n) => {
            const key = `${n.name}@${n.version}`;
            const on = open.has(key);
            return (
              <section key={key} className={`notice${on ? " is-open" : ""}`}>
                {/* The expanded row sticks to the top while scrolling down: the item being read stays visible and can be collapsed at any time */}
                <button type="button" className="notice-row" aria-expanded={on} onClick={() => toggle(key)}>
                  <span className={`lib-twisty${on ? " is-open" : ""}`}>
                    <ChevronIcon />
                  </span>
                  <span className="notice-name">{n.name}</span>
                  <span className="notice-meta">{n.version}</span>
                  <span className="notice-meta">{n.license}</span>
                </button>
                {on && (
                  <div className="notice-body">
                    <div className="notice-source">
                      <span className="notice-label">{t("settings.notices.source")}</span>
                      {n.sources.map((url) => (
                        <button key={url} type="button" className="link-btn" onClick={() => void visit(url)}>
                          {url.replace(/^https:\/\//, "")}
                        </button>
                      ))}
                    </div>
                    <pre className="notices-text" lang="en">
                      {n.text}
                    </pre>
                  </div>
                )}
              </section>
            );
          }) ?? "…"}
        </>
      )}
    </Sheet>
  );
}

function About(props: { onNotify: (t: string) => void; onNotices: () => void }) {
  const t = useT();
  const intl = useIntl();
  const { info, error: infoError, load: loadInfo } = useAppInfo();
  // The same thing as "Copy Diagnostic Info" and "Report an Issue…" in the Help menu
  const copy = () =>
    copyDiagnostics(info, intl.locale).then(
      () => props.onNotify(t("help.diagnostics.done")),
      () => props.onNotify(t("app.error.clipboard")),
    );
  const report = () => reportIssue(intl, info).catch((e: Error) => props.onNotify(e.message));
  const open = (url: string) => call("openExternal", { url }).catch((e: Error) => props.onNotify(e.message));
  const released = releaseDate(RELEASED);
  return (
    <>
      {/* The product: the combined logo, then the version and the release date under it (the version is what people are asked for when reporting) */}
      <div className="about-head">
        <Wordmark size="about" />
        <div className="about-version">
          <span>{t("settings.about.version", { version: versionText(APP_VERSION) })}</span>
          {released && <span className="muted">{t("settings.about.released", { date: released })}</span>}
          {info && info.version !== APP_VERSION && (
            <span className="text-danger">{t("settings.about.shellMismatch", { version: versionLabel(info.version) })}</span>
          )}
        </div>
      </div>
      {infoError && <LoadError reason={infoError} onRetry={loadInfo} />}
      <Section>
        <Row label={t("settings.about.author")} desc={AUTHOR}>
          <span />
        </Row>
        <Row label={t("settings.about.license")} desc={t("settings.about.licenseName", { name: LICENSE_NAME })}>
          <Button onClick={() => void open(LICENSE_URL)}>{t("settings.about.view")}</Button>
        </Row>
        <Row label={t("settings.about.notices")}>
          <Button onClick={props.onNotices}>{t("settings.about.view")}</Button>
        </Row>
        <Row label={t("settings.about.homepage")} desc={HOMEPAGE.replace(/^https:\/\//, "")}>
          <Button onClick={() => void open(HOMEPAGE)}>{t("settings.open")}</Button>
        </Row>
        {/* Privacy: nothing is collected, uploaded or sent over the network, stated plainly so users can confidently drag in confidential work files */}
        <Row label={t("settings.about.privacy")} desc={t("settings.about.privacyDesc")}>
          <span />
        </Row>
      </Section>
      <Section>
        <Row
          label={t("settings.about.runtime")}
          desc={
            info
              ? runtimeParts(info)
                  .map(([name, version]) => `${name} ${version}`)
                  .join(" · ")
              : "…"
          }
        >
          <span />
        </Row>
        <Row label={t("settings.about.feedback")} desc={t("settings.about.feedbackDesc")}>
          <div className="set-actions">
            <Button onClick={() => void copy()}>{t("menu.help.diagnostics")}</Button>
            <Button onClick={() => void report()}>{t("menu.help.report")}</Button>
          </div>
        </Row>
      </Section>
    </>
  );
}
