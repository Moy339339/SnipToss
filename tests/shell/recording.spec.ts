// Screen recording: Screen Capture's other mode (the bar at the top of the screen before selecting, the toolbar's first two buttons after, V)
// records the selection as a video, which then opens in the main window.
// Runs on the fake monitors of capture.spec.ts (off screen): the frame and the bar can't be seen, the recorder gets a moving test
// picture instead of the screen (CaptureFakes.MovingBox), and the bar's buttons are clicked through the test hooks.
// What a real screen adds (Desktop Duplication, the pointer drawn in, the frame and bar staying out of the picture) is checked by hand

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, waitFor, type Shell } from "./harness";

type Box = { x: number; y: number; width: number; height: number };
type Placed = Box & { excluded: boolean };
type Recording = {
  recording: boolean;
  paused: boolean;
  sound: { system: boolean; microphone: boolean } | null;
  elapsedMs: number;
  region: Box | null;
  bar: Placed | null;
  time: string | null;
  pauseName: string | null;
  frame: Placed[] | null;
  result: { path: string | null; frames: number; error: string | null } | null;
};
type Button = { id: string; name: string; on: boolean | null; enabled: boolean | null };
type Layer = { sel: Box | null; buttons: Button[]; locked: boolean; mode: "shot" | "record"; modeBar: Box | null; tool: string };
type State = { open: boolean; overlays: Layer[] };

const OFF = -20000;
const ONE = [{ x: OFF, y: OFF, width: 1280, height: 720, scale: 1 }];
const TWO = [...ONE, { x: OFF + 1280, y: OFF, width: 1280, height: 720, scale: 1 }];
/** Recording chosen with a region selected: the toolbar is cancel and Start Recording (the modes are chosen on the mode bar, not here) */
const RECORD_BAR = ["cancel", "start"];
/** Switch to recording with V and start it with Enter, as the keyboard does it */
const RECORD = [
  { op: "key", key: "V" },
  { op: "key", key: "Enter" },
];

const recording = (shell: Shell, click?: "pause" | "discard" | "done" | "system" | "microphone") =>
  shell.ask<Recording>("debugRecording", click ? { click } : {});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
/**
 * How loud the video's sound is in each 0.1 s (0–1, the root mean square of the samples); needs ffmpeg. In tests the sound is a tone
 * (CaptureFakes.Tone): a quarter of full scale for each source that is on, so about 0.18 for one source and 0 for none
 */
function loudness(file: string) {
  const raw = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-f", "s16le", "-ac", "1", "-ar", "48000", "-"], { maxBuffer: 1 << 28 }).stdout;
  const out: number[] = [];
  for (let at = 0; at + 9600 <= raw.length; at += 9600) {
    let sum = 0;
    for (let i = 0; i < 9600; i += 2) sum += (raw.readInt16LE(at + i) / 32768) ** 2;
    out.push(Math.sqrt(sum / 4800));
  }
  return out;
}
const settingsOf = (shell: Shell) => JSON.parse(readFileSync(join(shell.temp, "settings.json"), "utf8"));
const state = (shell: Shell) => shell.ask<State>("debugCaptureState");
const run = (shell: Shell, ops: Record<string, unknown>[]) => shell.ask<{ state: State }>("debugCaptureDo", { monitor: 0, ops });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the capture overlay on a fake monitor and drags out a selection (default 200,200 → 601,501: odd sizes, to see them made even).
 * record: Recording is clicked on the mode bar first
 */
async function select(shell: Shell, o: { via?: "hotkey" | "button"; from?: number[]; to?: number[]; record?: boolean } = {}) {
  await shell.ask("debugCaptureFake", { monitors: ONE, windows: [], cursor: null });
  if (o.via === "button") await shell.callHost("captureStart");
  else await shell.ask("debugHotkey");
  await waitFor("the capture overlay to appear", async () => (await state(shell)).open);
  await run(shell, [
    ...(o.record ? [{ op: "click", id: "bar-record" }] : []),
    { op: "drag", from: o.from ?? [200, 200], to: o.to ?? [601, 501] },
  ]);
}

const recordingsDir = (shell: Shell) => join(shell.temp, "recordings");

test("Record: the overlay closes, the selection is recorded behind a frame and a bar that stay out of the picture, and Done opens the video in the main window", async ({
  shell,
}) => {
  await shell.launch();
  await select(shell, { record: true });
  const chosen = (await state(shell)).overlays[0];
  expect(chosen.mode).toBe("record");
  expect(chosen.buttons.map((b) => b.id)).toEqual(RECORD_BAR);
  expect((await state(shell)).open).toBe(true);
  await run(shell, [{ op: "click", id: "start" }]);
  expect((await state(shell)).open).toBe(false);

  let r = await recording(shell);
  expect(r.recording).toBe(true);
  // 401 × 301 selected: an even number of pixels each way
  expect(r.region).toEqual({ x: OFF + 200, y: OFF + 200, width: 400, height: 300 });
  // The frame's four sides sit just outside the region, and neither they nor the bar are in a screen grab
  expect(r.frame).toHaveLength(4);
  expect(r.frame!.every((f) => f.excluded)).toBe(true);
  expect(Math.min(...r.frame!.map((f) => f.x))).toBe(OFF + 198);
  expect(Math.max(...r.frame!.map((f) => f.x + f.width))).toBe(OFF + 602);
  expect(Math.min(...r.frame!.map((f) => f.y))).toBe(OFF + 198);
  expect(Math.max(...r.frame!.map((f) => f.y + f.height))).toBe(OFF + 502);
  expect(r.bar!.excluded).toBe(true);
  // Below the region (the window is larger than the bar by the room left for its shadow)
  expect(r.bar!.y + 24).toBe(OFF + 500 + 8);
  expect(r.pauseName).toBe("暂停");

  expect(r.time).toBe("0:00");
  // The bar's time follows the recording (it is refreshed a few times a second)
  await waitFor("the bar to show a second", async () => (await recording(shell)).time === "0:01");
  expect((await recording(shell)).elapsedMs).toBeGreaterThanOrEqual(1000);
  r = await recording(shell, "done");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  r = await recording(shell);
  expect(r.result!.error).toBeNull();
  expect(r.result!.frames).toBeGreaterThanOrEqual(30);
  const file = r.result!.path!;
  expect(basename(file)).toMatch(/^rec-\d{8}-\d{6}\.mp4$/);
  expect(statSync(file).size).toBeGreaterThan(1000);
  expect(readdirSync(recordingsDir(shell))).toEqual([basename(file)]);
  // A picture track and a sound track; by default the sound is what the computer plays, without the microphone
  const bytes = readFileSync(file).toString("latin1");
  expect(bytes).toContain("avc1");
  expect(bytes).toContain("mp4a");
  expect(r.sound).toBeNull();
  if (hasFfmpeg) {
    const loud = loudness(file);
    expect(loud.length).toBeGreaterThanOrEqual(10);
    // One tone throughout (the first and last tenths may be cut short)
    for (const v of loud.slice(1, -2)) {
      expect(v).toBeGreaterThan(0.15);
      expect(v).toBeLessThan(0.21);
    }
  }

  // The main window: the Screen Recordings folder is in the library under that name, and the new video is the one that is open and plays
  const page = shell.page;
  await expect(page.locator(".lib-row", { hasText: "录屏" }).first()).toBeVisible();
  await expect(page.locator(".lib-row[aria-selected=true]").first()).toHaveAttribute("title", file);
  const video = page.locator(".stage video").first();
  await expect(video).toBeVisible();
  await waitFor("the video to load", async () => (await video.evaluate((v: HTMLVideoElement) => v.readyState)) >= 1);
  const meta = await video.evaluate((v: HTMLVideoElement) => ({ w: v.videoWidth, h: v.videoHeight, d: v.duration }));
  expect(meta.w).toBe(400);
  expect(meta.h).toBe(300);
  expect(meta.d).toBeGreaterThanOrEqual(1);
  expect(meta.d).toBeLessThan(5);
});

test("Pause stops the clock and Resume carries on; the capture hotkey ends the recording", async ({ shell }) => {
  await shell.launch();
  await select(shell);
  await run(shell, RECORD);
  await waitFor("recording to start", async () => (await recording(shell)).elapsedMs > 200);
  let r = await recording(shell, "pause");
  expect(r.paused).toBe(true);
  expect(r.pauseName).toBe("继续");
  await sleep(300); // a frame that was being written when Pause was clicked still lands
  const at = (await recording(shell)).elapsedMs;
  await sleep(700);
  expect((await recording(shell)).elapsedMs).toBe(at);
  r = await recording(shell, "pause");
  expect(r.paused).toBe(false);
  expect(r.pauseName).toBe("暂停");
  await waitFor("recording to carry on", async () => (await recording(shell)).elapsedMs > at + 200);
  // Nothing on the bar can take the keyboard: the capture hotkey is the recording's key, and it means Done
  await shell.ask("debugHotkey");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  r = await recording(shell);
  expect(r.result!.path).not.toBeNull();
  expect((await state(shell)).open).toBe(false); // it did not open another capture
  // The paused 0.7 s is not in the video
  expect(r.result!.frames).toBeLessThan(((at + 1500) * 30) / 1000);
});

test("Discard throws the file away and brings back the main window hidden for the capture", async ({ shell }) => {
  await shell.launch();
  await select(shell, { via: "button", record: true });
  expect(shell.windowInfo()).toBeUndefined();
  await run(shell, [{ op: "click", id: "start" }]);
  await waitFor("recording to start", async () => (await recording(shell)).elapsedMs > 200);
  // Still hidden while recording: it comes back when the recording ends, not when the overlay closes
  expect(shell.windowInfo()).toBeUndefined();
  await recording(shell, "discard");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  await waitFor("the main window to come back", () => shell.windowInfo() !== undefined);
  const r = await recording(shell);
  expect(r.result).toMatchObject({ path: null, error: null });
  expect(existsSync(recordingsDir(shell)) ? readdirSync(recordingsDir(shell)) : []).toEqual([]);
});

test("Once something is drawn the selection belongs to the still picture: the key that switches to recording does nothing", async ({ shell }) => {
  await shell.launch();
  await select(shell);
  await run(shell, [
    { op: "key", key: "R" },
    { op: "drag", from: [250, 250], to: [350, 320] },
    { op: "key", key: "Enter" }, // leaves the note box without a word: the box stays as a drawing
  ]);
  const s = (await state(shell)).overlays[0];
  expect(s.locked).toBe(true);
  await run(shell, [{ op: "key", key: "V" }]);
  const after = (await state(shell)).overlays[0];
  expect(after.mode).toBe("shot");
  expect(after.buttons.some((b) => b.id === "done")).toBe(true);
  expect((await state(shell)).open).toBe(true);
  expect((await recording(shell)).recording).toBe(false);
});

test("Screenshot or recording: before selecting, a bar at the top of the display the mouse is on says which and switches it (V too); selecting puts it away and the toolbar has no modes on it; V still switches, and back to a screenshot brings the tools back", async ({
  shell,
}) => {
  await shell.launch();
  await shell.ask("debugCaptureFake", { monitors: TWO, windows: [], cursor: null });
  await shell.ask("debugHotkey");
  await waitFor("the capture overlay to appear", async () => (await state(shell)).open);
  let [a, b] = (await state(shell)).overlays;
  // One display only (the mouse is on none here: the first), centered at the top; a screenshot to begin with
  expect(a.modeBar).not.toBeNull();
  expect(b.modeBar).toBeNull();
  expect(Math.abs(a.modeBar!.x + a.modeBar!.width / 2 - 640)).toBeLessThanOrEqual(1);
  expect(a.modeBar!.y).toBe(16);
  expect(a.mode).toBe("shot");
  expect(a.buttons.map((x) => [x.id, x.name, x.on])).toEqual([
    ["bar-shot", "截图", true],
    ["bar-record", "录屏", false],
  ]);
  await run(shell, [{ op: "click", id: "bar-record" }]);
  [a, b] = (await state(shell)).overlays;
  expect([a.mode, b.mode]).toEqual(["record", "record"]);
  expect(a.buttons.find((x) => x.id === "bar-record")!.on).toBe(true);
  await run(shell, [{ op: "key", key: "V" }]);
  expect((await state(shell)).overlays[0].mode).toBe("shot");
  await run(shell, [{ op: "key", key: "V" }]);

  // Selecting puts the bar away, and the toolbar is a recording's
  await run(shell, [{ op: "drag", from: [200, 200], to: [600, 500] }]);
  a = (await state(shell)).overlays[0];
  expect(a.modeBar).toBeNull();
  expect(a.buttons.map((x) => x.id)).toEqual(RECORD_BAR);
  // Back to a screenshot: the tools are there again and work; the selection stays
  await run(shell, [{ op: "key", key: "V" }, { op: "key", key: "R" }]);
  a = (await state(shell)).overlays[0];
  expect(a.mode).toBe("shot");
  expect(a.buttons.some((x) => /record|shot/.test(x.id))).toBe(false);
  expect(a.tool).toBe("rect");
  expect(a.sel).toMatchObject({ x: 200, y: 200, width: 400, height: 300 });
  // To recording again: the tool in hand is put down
  await run(shell, [{ op: "key", key: "V" }]);
  a = (await state(shell)).overlays[0];
  expect(a.tool).toBe("none");
  // A right-click drops the selection: the bar is back, still on Recording
  await run(shell, [{ op: "right", x: 400, y: 350 }]);
  a = (await state(shell)).overlays[0];
  expect(a.modeBar).not.toBeNull();
  expect(a.buttons.find((x) => x.id === "bar-record")!.on).toBe(true);
  await run(shell, [{ op: "key", key: "Escape" }]);
  expect((await state(shell)).open).toBe(false);
  expect((await recording(shell)).recording).toBe(false);
});

test("A selection smaller than the encoder takes is recorded at the smallest size that works", async ({ shell }) => {
  await shell.launch();
  await select(shell, { from: [300, 300], to: [320, 310] });
  await run(shell, RECORD);
  const r = await recording(shell);
  expect(r.region).toEqual({ x: OFF + 300, y: OFF + 300, width: 64, height: 64 });
  await waitFor("recording to start", async () => (await recording(shell)).elapsedMs > 200);
  await recording(shell, "done");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  expect((await recording(shell)).result).toMatchObject({ error: null });
});

test("A second recording, made with the recordings folder already in the library, is listed and opened as well", async ({ shell }) => {
  await shell.launch();
  const record = async () => {
    await select(shell);
    await run(shell, RECORD);
    await waitFor("something to be recorded", async () => (await recording(shell)).elapsedMs >= 500);
    await recording(shell, "done");
    await waitFor("the recording to end", async () => !(await recording(shell)).recording);
    return (await recording(shell)).result!.path!;
  };
  const selected = shell.page.locator(".lib-row[aria-selected=true]").first();
  const first = await record();
  await expect(selected).toHaveAttribute("title", first);
  // File names carry the second: the next one in a new second, as two recordings a person makes are
  await sleep(1100);
  const second = await record();
  expect(second).not.toBe(first);
  await expect(selected).toHaveAttribute("title", second);
  await expect(shell.page.locator(".lib-row", { hasText: /^rec-/ })).toHaveCount(2);
});

test("The bar's sound buttons switch system sound and the microphone while recording, and the choice is kept for the next recording", async ({ shell }) => {
  await shell.launch();
  await select(shell);
  await run(shell, RECORD);
  let r = await recording(shell);
  expect(r.sound).toEqual({ system: true, microphone: false });
  await waitFor("some sound to be recorded", async () => (await recording(shell)).elapsedMs >= 800);
  r = await recording(shell, "system");
  expect(r.sound).toEqual({ system: false, microphone: false });
  const off = r.elapsedMs;
  await waitFor("some silence to be recorded", async () => (await recording(shell)).elapsedMs >= off + 800);
  r = await recording(shell, "microphone");
  expect(r.sound).toEqual({ system: false, microphone: true });
  const mic = r.elapsedMs;
  await waitFor("the microphone to be recorded", async () => (await recording(shell)).elapsedMs >= mic + 800);
  await recording(shell, "done");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  const file = (await recording(shell)).result!.path!;
  if (hasFfmpeg) {
    const loud = loudness(file);
    const at = (ms: number) => loud[Math.floor(ms / 100)];
    expect(at(300)).toBeGreaterThan(0.15); // system sound
    expect(at(off + 400)).toBeLessThan(0.01); // nothing
    expect(at(mic + 500)).toBeGreaterThan(0.15); // the microphone
  }
  // Remembered: Settings → Screen Capture shows the same, and the next recording starts with it
  await waitFor("the choice to be saved", () => settingsOf(shell).Capture.RecordMicrophone === true);
  expect(settingsOf(shell).Capture.RecordSystemSound).toBe(false);
  const c = await shell.ask<{ recordSystemSound: boolean; recordMicrophone: boolean }>("captureSettings");
  expect(c).toMatchObject({ recordSystemSound: false, recordMicrophone: true });
  await select(shell);
  await run(shell, RECORD);
  expect((await recording(shell)).sound).toEqual({ system: false, microphone: true });
  await recording(shell, "discard");
});

test("Recording turned off in Settings: no mode bar, V and Record Screen… only ever give a screenshot, the tray has no entry and the recording hotkey is given back; on again, all of it is there, the hotkey included", async ({
  shell,
}) => {
  await shell.launch();
  const tray = () => shell.ask<{ items: { text: string; shortcut: string }[] }>("debugTray");
  const set = (a: Record<string, unknown>) =>
    shell.ask<{ recordOn: boolean; recordHotkey: string; recordHotkeyError: string | null }>("setCaptureSettings", a);
  const key = "Ctrl+Alt+Shift+F7";
  expect(await set({ recordHotkey: key })).toMatchObject({ recordOn: true, recordHotkey: key, recordHotkeyError: null });
  expect((await tray()).items[1]).toMatchObject({ text: "录屏" });
  expect((await tray()).items[1].shortcut).not.toBe("");

  expect(await set({ recordOn: false })).toMatchObject({ recordOn: false, recordHotkey: key, recordHotkeyError: null });
  await waitFor("the setting to be saved", () => settingsOf(shell).Capture.RecordOn === false);
  expect((await tray()).items.map((i) => i.text)).not.toContain("录屏");
  // The keys are free: another use of them works (the capture hotkey takes them, and gives them back)
  const was = (await shell.ask<{ hotkey: string }>("captureSettings")).hotkey;
  expect(await set({ hotkey: key })).toMatchObject({ hotkey: key, hotkeyError: null });
  await set({ hotkey: was });

  await shell.ask("debugCaptureFake", { monitors: ONE, windows: [], cursor: null });
  await shell.callHost("recordStart"); // no entry calls it; it would be a plain capture
  await waitFor("the capture overlay to appear", async () => (await state(shell)).open);
  let s = (await state(shell)).overlays[0];
  expect([s.mode, s.modeBar, s.buttons]).toEqual(["shot", null, []]);
  await run(shell, [{ op: "key", key: "V" }, { op: "drag", from: [200, 200], to: [600, 500] }, { op: "key", key: "V" }]);
  s = (await state(shell)).overlays[0];
  expect(s.mode).toBe("shot");
  expect(s.buttons.some((b) => b.id === "done")).toBe(true);
  await run(shell, [{ op: "key", key: "Escape" }]);
  await waitFor("the overlay to close", async () => !(await state(shell)).open);

  expect(await set({ recordOn: true })).toMatchObject({ recordOn: true, recordHotkey: key, recordHotkeyError: null });
  expect((await tray()).items[1]).toMatchObject({ text: "录屏" });
  expect((await tray()).items[1].shortcut).not.toBe("");
  await shell.ask("debugHotkey", { which: "record" });
  await waitFor("the capture overlay to appear again", async () => (await state(shell)).open);
  expect((await state(shell)).overlays[0].mode).toBe("record");
  await run(shell, [{ op: "key", key: "Escape" }]);
});

test("Record Screen… opens Screen Capture with Recording chosen: the overlay only selects, Enter starts, and the recording shortcut ends it", async ({ shell }) => {
  await shell.launch();
  await shell.ask("debugCaptureFake", { monitors: ONE, windows: [], cursor: null });
  await shell.callHost("recordStart");
  await waitFor("the capture overlay to appear", async () => (await state(shell)).open);
  expect(shell.windowInfo()).toBeUndefined(); // hidden first, as for a capture started from the window
  let s = (await state(shell)).overlays[0];
  expect(s.mode).toBe("record");
  expect(s.buttons.find((b) => b.id === "bar-record")!.on).toBe(true);
  await run(shell, [{ op: "drag", from: [200, 200], to: [600, 500] }]);
  s = (await state(shell)).overlays[0];
  // No drawing tools: cancel and the one button that starts
  expect(s.buttons.map((b) => [b.id, b.name])).toEqual([
    ["cancel", "取消截屏（Esc）"],
    ["start", "开始录制"],
  ]);
  // The tool keys do nothing here, and the selection can still be adjusted
  await run(shell, [{ op: "key", key: "R" }, { op: "key", key: "N" }, { op: "key", key: "Right" }]);
  s = (await state(shell)).overlays[0];
  expect((s as unknown as { tool: string }).tool).toBe("none");
  expect(s.sel).toMatchObject({ x: 201, y: 200, width: 400, height: 300 });
  await run(shell, [{ op: "key", key: "Enter" }]);
  expect((await state(shell)).open).toBe(false);
  expect((await recording(shell)).region).toEqual({ x: OFF + 201, y: OFF + 200, width: 400, height: 300 });
  await waitFor("recording to start", async () => (await recording(shell)).elapsedMs > 300);
  expect(shell.windowInfo()).toBeUndefined();
  // The recording shortcut pressed while recording ends it (as the capture shortcut does)
  await shell.ask("debugHotkey", { which: "record" });
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  expect((await recording(shell)).result!.path).not.toBeNull();
  await waitFor("the main window to come back", () => shell.windowInfo() !== undefined);
  // With nothing recording, the shortcut opens the overlay for recording, without hiding the window
  await shell.ask("debugHotkey", { which: "record" });
  await waitFor("the capture overlay to appear", async () => (await state(shell)).open);
  await run(shell, [{ op: "drag", from: [100, 100], to: [300, 300] }]);
  expect((await state(shell)).overlays[0].buttons.map((b) => b.id)).toEqual(RECORD_BAR);
  await run(shell, [{ op: "key", key: "Escape" }]);
  expect((await state(shell)).open).toBe(false);
  expect((await recording(shell)).recording).toBe(false);
});

test("With another folder chosen for recordings the video is saved there, and only the video joins the library", async ({ shell }) => {
  await shell.launch();
  const folder = join(shell.temp, "my videos");
  mkdirSync(folder);
  const c = await shell.ask<{ recordingFolder: string; defaultRecordingFolder: string }>("setCaptureSettings", { recordingFolder: folder });
  expect(c).toMatchObject({ recordingFolder: folder, defaultRecordingFolder: recordingsDir(shell) });
  await select(shell);
  await run(shell, RECORD);
  await waitFor("recording to start", async () => (await recording(shell)).elapsedMs > 300);
  await recording(shell, "done");
  await waitFor("the recording to end", async () => !(await recording(shell)).recording);
  const file = (await recording(shell)).result!.path!;
  expect(readdirSync(folder)).toEqual([basename(file)]);
  expect(existsSync(recordingsDir(shell))).toBe(false);
  const page = shell.page;
  await expect(page.locator(".lib-row[aria-selected=true]").first()).toHaveAttribute("title", file);
  // Not the app's own folder, so no project called Screen Recordings
  await expect(page.locator(".lib-row.is-project", { hasText: "录屏" })).toHaveCount(0);
  // Emptied again = back to the default
  expect(await shell.ask<{ recordingFolder: string }>("setCaptureSettings", { recordingFolder: "" })).toMatchObject({ recordingFolder: "" });
});
