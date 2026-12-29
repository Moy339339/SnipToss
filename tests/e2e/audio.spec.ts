// Sound: the waveform on a video's progress bar (off until it is asked for), and sound files as items (the waveform is the canvas; notes are about a time).
// The test files are in fixtures/formats: every one is a second of silence followed by a second of a 440 Hz tone
// (voice.m4a / .wav / .mp3 / .ogg, and talk.mp4 with a picture), so the drawn waveform can be told from an empty one; quiet.mp4 has a sound track with nothing in it

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type App } from "./harness";

const FORMATS = fileURLToPath(new URL("./fixtures/formats/", import.meta.url));

/** Puts these test files into the project's sound folder and selects the first one on open, with videos' waveforms turned on */
function put(app: App, ...names: string[]) {
  app.host.prefs = { ...app.host.prefs, waveform: true };
  const dir = join(app.project, "sound");
  mkdirSync(dir, { recursive: true });
  for (const n of names) copyFileSync(join(FORMATS, n), join(dir, n));
  app.host.expanded = [dir];
  app.host.selected = join(dir, names[0]);
}

interface Note {
  body: string;
  anchor: { time?: { start: number; end?: number }; shapes?: unknown[]; sound?: true };
  snapshot?: string;
}
type NotesFile = { material: { kind?: string; width?: number; height?: number; duration?: number }; annotations: Note[] };
/** An item's notes file; empty until the first save reaches disk (expect.poll does not retry a callback that throws) */
const notes = (app: App, file: string): NotesFile => {
  const path = join(app.project, ".sniptoss", "annotations", file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as NotesFile) : { material: {}, annotations: [] };
};

const row = (app: App, name: string) => app.page.locator(".lib-row", { hasText: name });
/** The title row of an item's section of marks in the notes panel (the panel lists the whole project) */
const markedSection = (app: App, name: string) =>
  app.page
    .locator("section")
    .filter({ has: app.page.locator(".group-name", { hasText: name }) })
    .locator(".note-section.is-marked");
const track = (app: App) => app.page.locator(".track");
/** The waveform has been read to the end and drawn */
const drawn = (app: App) => expect(app.page.locator('.track[data-wave="on"] .wave[data-read="all"]')).toBeVisible();
/** How much of the waveform's drawing is inked between two points along its width (0–1): bars reach high where there is sound */
const ink = (app: App, from: number, to: number) =>
  app.page.locator(".wave-all").evaluate(
    (c, [a, b]) => {
      const canvas = c as HTMLCanvasElement;
      const x = Math.floor(canvas.width * a);
      const w = Math.max(1, Math.floor(canvas.width * (b - a)));
      const data = canvas.getContext("2d")!.getImageData(x, 0, w, canvas.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
      return n / (w * canvas.height);
    },
    [from, to],
  );
const time = (app: App) => app.page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime);
/** A point on the waveform, fx along its width */
async function on(app: App, fx: number) {
  const box = (await app.page.locator(".wave").boundingBox())!;
  return [box.x + box.width * fx, box.y + box.height / 2] as const;
}

test("A video opens with the plain progress bar; the button beside the volume and W stand its waveform on the bar and take it away, and it is remembered", async ({ app }) => {
  put(app, "talk.mp4", "quiet.mp4");
  app.host.prefs = {};
  await app.open();
  await expect(app.page).toHaveTitle("talk.mp4");
  const button = app.page.getByRole("button", { name: "显示波形" });
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await expect(track(app)).not.toHaveClass(/is-wave/);
  // A drag on it scrubs, wherever it starts, and marks nothing
  const bar = (await track(app).boundingBox())!;
  await app.page.mouse.move(bar.x + bar.width * 0.2, bar.y + bar.height - 8);
  await app.page.mouse.down();
  await app.page.mouse.move(bar.x + bar.width * 0.7, bar.y + bar.height - 8, { steps: 5 });
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeCloseTo(1.4, 1);
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await button.click();
  await drawn(app);
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => app.host.prefs?.waveform).toBe(true);
  // The two are one: the bars stand on the bar, and the knob is the only playhead
  const [wave, rail] = [(await app.page.locator(".wave").boundingBox())!, (await app.page.locator(".track-rail").boundingBox())!];
  expect(rail.y - (wave.y + wave.height)).toBeGreaterThanOrEqual(0);
  expect(rail.y - (wave.y + wave.height)).toBeLessThan(4);
  await expect(app.page.locator(".track-head")).toHaveCSS("opacity", "0");
  // Paused halfway, the bar shows it at once, with the waveform and again without it
  const lit = async () => {
    const [f, r] = [(await app.page.locator(".track-fill").boundingBox())!, (await app.page.locator(".track-rail").boundingBox())!];
    return f.width / r.width;
  };
  expect(await knob(app)).toBeCloseTo(0.7, 1);
  expect(await lit()).toBeCloseTo(0.7, 1);
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".wave")).toHaveCount(0);
  expect(await lit()).toBeCloseTo(0.7, 1);
  await expect.poll(() => app.host.prefs?.waveform).toBeUndefined();
  // Asked for on a video without sound: it says there is none, and the bar stays as it is
  await row(app, "quiet.mp4").click();
  await expect(app.page).toHaveTitle("quiet.mp4");
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".hud")).toHaveText("没有可显示的波形");
  await expect(track(app)).not.toHaveClass(/is-wave/);
});

test("A mark on the sound is still there with the waveform away: its span is on the progress bar, its number above it", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const [, y] = await on(app, 0);
  await app.page.mouse.move((await on(app, 0.5))[0], y);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.75))[0], y, { steps: 5 });
  await app.page.mouse.up();
  await app.page.locator(".composer-text").fill("这一句重录");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await expect(app.page.locator(".track-badge")).toHaveText("1");
  await expect.poll(async () => (await app.page.locator(".track-mark").boundingBox())!.height).toBeLessThanOrEqual(6);
  const [mark, bar] = [(await app.page.locator(".track-mark").boundingBox())!, (await track(app).boundingBox())!];
  expect((mark.x - bar.x) / bar.width).toBeCloseTo(0.5, 1);
  expect(mark.width / bar.width).toBeCloseTo(0.25, 1);
});

test("A video with sound draws the waveform on the progress bar: quiet where it is silent, tall where it is loud, lit up to the playhead", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await expect(app.page.locator(".track-seek .track-rail")).toBeVisible();
  expect(await ink(app, 0.1, 0.4)).toBeLessThan(0.1);
  expect(await ink(app, 0.6, 0.9)).toBeGreaterThan(0.3);
  // A click on it still seeks, and the played part follows
  await app.page.mouse.click(...(await on(app, 0.75)));
  await expect.poll(() => time(app)).toBeGreaterThan(1.3);
  await expect.poll(() => track(app).evaluate((t) => Number(getComputedStyle(t).getPropertyValue("--played")))).toBeGreaterThan(0.6);
});

test("A video's marks section is named after where its marks are: on the picture, on the waveform, or some on each", async ({ app }) => {
  put(app, "talk.mp4");
  const dir = join(app.project, ".sniptoss", "annotations");
  mkdirSync(dir, { recursive: true });
  const at = "2026-12-15T00:00:00Z";
  const note = (id: string, anchor: Note["anchor"]) => ({ id, status: "open", category: "change", body: id, anchor, author: "user", created_at: at, updated_at: at, replies: [] });
  const write = (...annotations: ReturnType<typeof note>[]) =>
    writeFileSync(join(dir, "sound__talk.mp4.json"), JSON.stringify({ schema: "sniptoss/5", material: { path: "sound/talk.mp4", kind: "video" }, annotations }, null, 2) + "\n");
  const onPicture = note("p1", { time: { start: 0.5 }, shapes: [{ type: "rect", x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] });
  const onSound = note("s1", { time: { start: 1.2, end: 1.6 }, sound: true });
  write(onPicture, onSound);
  await app.open();
  const title = markedSection(app, "talk.mp4").locator(".note-section-title");
  await expect(title).toHaveText("标记");
  await expect(markedSection(app, "talk.mp4").locator(".note-section-count")).toHaveText("2");
  // The file changes outside (as an agent would write it): the name follows
  write(onPicture);
  await expect(title).toHaveText("画面标记");
  write(onSound);
  await expect(title).toHaveText("波形标记");
});

test("On a video's waveform a drag marks a span and opens the composer on it (the picture follows the pointer meanwhile)", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await expect(track(app)).toHaveAttribute("data-span", "select");
  const y = (await on(app, 0))[1];
  await app.page.mouse.move(...(await on(app, 0.25)));
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.5))[0], y, { steps: 5 });
  await expect(app.page.locator(".track-span")).toBeVisible();
  // The picture is at the moment under the pointer
  await expect.poll(() => time(app)).toBeGreaterThan(0.9);
  await app.page.mouse.move((await on(app, 0.75))[0], y, { steps: 5 });
  await app.page.mouse.up();
  await expect(app.page.locator(".composer")).toBeVisible();
  await expect(app.page.locator(".composer")).toContainText("视频位置");
  // Back at the start of the span, where the note is written
  await expect.poll(() => time(app)).toBeLessThan(0.6);
  await app.page.locator(".composer-text").fill("这一句重录");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  const file = "sound__talk.mp4.json";
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const [note] = notes(app, file).annotations;
  expect(note.anchor.time!.start).toBeCloseTo(0.5, 1);
  expect(note.anchor.time!.end).toBeCloseTo(1.5, 1);
  expect(note.anchor.shapes).toBeUndefined();
  // A mark on the sound, numbered with the marks on the picture; with only marks on the sound the section says so
  expect(note.anchor.sound).toBe(true);
  await expect(markedSection(app, "talk.mp4").locator(".note-section-title")).toHaveText("波形标记");
});

test("In a sound file the playhead is a line across the waveform: over it the cursor changes, and a drag from it scrubs", async ({ app }) => {
  put(app, "voice.wav");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await on(app, 0.9)));
  await expect.poll(() => time(app)).toBeGreaterThan(1.7);
  const [x, y] = await on(app, 0.9);
  await app.page.mouse.move(x + 1, y);
  await expect(track(app)).toHaveClass(/is-near-head/);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.6))[0], y, { steps: 6 });
  await expect(app.page.locator(".track-span")).toBeHidden();
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeCloseTo(1.2, 1);
  await expect(app.page.locator(".composer")).toHaveCount(0);
});

/** A point on the progress bar, fx along it */
async function onBar(app: App, fx: number) {
  const box = (await app.page.locator(".track-seek").boundingBox())!;
  return [box.x + box.width * fx, box.y + box.height / 2] as const;
}
/** The middle of the knob, 0–1 along the progress bar */
const knob = async (app: App) => {
  const [bar, k] = [(await app.page.locator(".track-seek").boundingBox())!, (await app.page.locator(".track-knob").boundingBox())!];
  return (k.x + k.width / 2 - bar.x) / bar.width;
};

test("The progress bar under the waveform scrubs with any tool in hand and never marks: a click jumps, a drag from anywhere follows the pointer, and playback goes on after it", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await onBar(app, 0.5)));
  await expect.poll(() => time(app)).toBeCloseTo(1, 1);
  await expect.poll(() => knob(app)).toBeCloseTo(0.5, 1);
  for (const tool of ["选择", "图钉", "矩形"]) {
    await pick(app, tool);
    // Not from the playhead: the drag starts somewhere else on the bar
    await app.page.mouse.move(...(await onBar(app, 0.1)));
    // The plain cursor, not the one of selecting text or of the tool
    expect(await app.page.locator(".track-seek").evaluate((e) => getComputedStyle(e).cursor)).toBe("default");
    await app.page.mouse.down();
    await app.page.mouse.move(...(await onBar(app, 0.8)), { steps: 6 });
    await expect(app.page.locator(".track-tip")).toHaveText("00:01.600");
    await expect(app.page.locator(".track-span")).toBeHidden();
    await expect.poll(() => time(app)).toBeCloseTo(1.6, 1);
    // Past the bar's end it stays at the end of the video, and up over the waveform it is still the same drag
    await app.page.mouse.move((await onBar(app, 0.3))[0], (await on(app, 0.3))[1], { steps: 4 });
    await app.page.mouse.up();
    await expect.poll(() => time(app)).toBeCloseTo(0.6, 1);
    await expect.poll(() => knob(app)).toBeCloseTo(0.3, 1);
    await expect(app.page.locator(".composer")).toHaveCount(0);
  }
  // Playing before the drag: playing again after it
  await pick(app, "选择");
  const paused = () => app.page.locator("video").evaluate((v: HTMLVideoElement) => v.paused);
  await app.page.locator("video").evaluate((v: HTMLVideoElement) => {
    v.loop = true;
    return v.play();
  });
  await app.page.mouse.move(...(await onBar(app, 0.2)));
  await app.page.mouse.down();
  await app.page.mouse.move(...(await onBar(app, 0.4)), { steps: 3 });
  await expect.poll(paused).toBe(true);
  await app.page.mouse.up();
  await expect.poll(paused).toBe(false);
  expect(existsSync(join(app.project, ".sniptoss", "annotations", "sound__talk.mp4.json"))).toBe(false);
});

test("The progress bar is in the same place with a waveform, without sound, with the waveform turned off and in a sound file", async ({ app }) => {
  put(app, "talk.mp4", "quiet.mp4", "voice.wav");
  await app.open();
  await drawn(app);
  const rail = async () => (await app.page.locator(".track-rail").boundingBox())!;
  const y = async () => Math.round((await rail()).y + (await rail()).height / 2);
  const withWave = await y();
  await row(app, "quiet.mp4").click();
  await expect(app.page.locator('.track[data-wave="none"] .track-rail')).toBeVisible();
  expect(await y()).toBe(withWave);
  await row(app, "voice.wav").click();
  await expect(app.page).toHaveTitle("voice.wav");
  await drawn(app);
  expect(await y()).toBe(withWave);
  await row(app, "talk.mp4").click();
  await expect(app.page).toHaveTitle("talk.mp4");
  await drawn(app);
  await app.page.getByRole("menuitem", { name: "播放" }).click();
  await app.page.getByRole("menuitemcheckbox", { name: "显示波形" }).click();
  await expect(app.page.locator(".wave")).toHaveCount(0);
  expect(await y()).toBe(withWave);
});

for (const name of ["talk.mp4", "voice.wav"])
  test(`Zoomed in, the progress bar is still the whole duration, and the waveform turns to where it is dragged: ${name}`, async ({ app }) => {
    put(app, name);
    await app.open();
    await drawn(app);
    await app.page.mouse.click(...(await onBar(app, 0.05)));
    await app.page.keyboard.press("=");
    await app.page.keyboard.press("=");
    await expect(app.page.locator(".track-strip")).toBeVisible();
    await app.page.mouse.move(...(await onBar(app, 0.1)));
    await app.page.mouse.down();
    await app.page.mouse.move(...(await onBar(app, 0.75)), { steps: 6 });
    // A sound file's bar is far below its waveform and has a bubble of its own
    const bubble = app.page.locator(name === "voice.wav" ? ".seek-tip" : ".track-tip");
    await expect(bubble).toHaveText("00:01.500");
    await expect(bubble).toHaveCSS("opacity", "1");
    // The bubble is over the pointer, not where that moment would be on the enlarged waveform
    const tip = (await bubble.boundingBox())!;
    expect(Math.abs(tip.x + tip.width / 2 - (await onBar(app, 0.75))[0])).toBeLessThan(3);
    await app.page.mouse.up();
    await expect.poll(() => time(app)).toBeCloseTo(1.5, 1);
    expect(await knob(app)).toBeCloseTo(0.75, 1);
    // The playhead is in the part of the waveform in view
    const [wave, head] = [(await app.page.locator(".wave").boundingBox())!, (await app.page.locator(".track-head").boundingBox())!];
    expect(head.x).toBeGreaterThanOrEqual(wave.x - 2);
    expect(head.x).toBeLessThanOrEqual(wave.x + wave.width + 2);
    await expect(app.page.locator(".composer")).toHaveCount(0);
  });

test("Zoomed in, a click on the progress bar outside the part in view turns the waveform there, and the time bubble stays over the pointer", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await onBar(app, 0.05)));
  await app.page.keyboard.press("=");
  await app.page.keyboard.press("=");
  await expect(app.page.locator(".track-strip")).toBeVisible();
  const [x, y] = await onBar(app, 0.75);
  await app.page.mouse.click(x, y);
  await expect.poll(() => time(app)).toBeCloseTo(1.5, 1);
  const bubble = app.page.locator(".track-tip");
  await expect(bubble).toHaveText("00:01.500");
  const tip = (await bubble.boundingBox())!;
  expect(Math.abs(tip.x + tip.width / 2 - x)).toBeLessThan(3);
  // The knob at the very start of the bar is whole: only the waveform is cut at the bar's ends
  await app.page.keyboard.press("Home");
  await expect.poll(() => knob(app)).toBeCloseTo(0, 2);
  const k = (await app.page.locator(".track-knob").boundingBox())!;
  const inside = await app.page.evaluate(
    ([px, py]) => {
      let e = document.elementFromPoint(px, py);
      for (; e; e = e.parentElement) if (getComputedStyle(e).overflowX !== "visible" && e.getBoundingClientRect().left > px) return false;
      return true;
    },
    [k.x + 1, k.y + k.height / 2] as const,
  );
  expect(inside).toBe(true);
});

test("Put away while zoomed in, the bar is the whole duration again: clicks land where they are, the numbers are all there, and it comes back unzoomed", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await onBar(app, 0.05)));
  await app.page.keyboard.press("=");
  await app.page.keyboard.press("=");
  await expect(app.page.locator(".track-strip")).toBeVisible();
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await expect(track(app)).not.toHaveClass(/is-zoomed/);
  const bar = (await track(app).boundingBox())!;
  expect((await app.page.locator(".track-lane").boundingBox())!.width).toBeCloseTo(bar.width, 0);
  await app.page.mouse.click(bar.x + bar.width * 0.75, bar.y + bar.height - 8);
  await expect.poll(() => time(app)).toBeCloseTo(1.5, 1);
  const head = (await app.page.locator(".track-head").boundingBox())!;
  expect((head.x + head.width / 2 - bar.x) / bar.width).toBeCloseTo(0.75, 1);
  await app.page.keyboard.press("w");
  await drawn(app);
  await expect(app.page.locator(".track-strip")).toHaveCount(0);
});

test("W counts once however long it is held, and not while the progress bar is being dragged", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  // Held: the system repeats the press
  await app.page.keyboard.down("w");
  await app.page.keyboard.down("w");
  await app.page.keyboard.down("w");
  await app.page.keyboard.up("w");
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await app.page.keyboard.press("w");
  await drawn(app);
  await app.page.mouse.move(...(await onBar(app, 0.2)));
  await app.page.mouse.down();
  await app.page.mouse.move(...(await onBar(app, 0.5)), { steps: 3 });
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".wave")).toHaveCount(1);
  await app.page.mouse.move(...(await onBar(app, 0.6)), { steps: 3 });
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeCloseTo(1.2, 1);
  await expect(app.page.locator(".track-seek")).not.toHaveClass(/is-held/);
});

test("Pulled back to the whole duration on the strip, the drag is over with the strip: W still puts the waveform away", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await app.page.keyboard.press("Home");
  await app.page.keyboard.press("=");
  const strip = (await app.page.locator(".track-strip").boundingBox())!;
  const win = (await app.page.locator(".track-window").boundingBox())!;
  expect(win.x).toBeCloseTo(strip.x, 0);
  const y = strip.y + strip.height / 2;
  await app.page.mouse.move(win.x + win.width - 1, y);
  await app.page.mouse.down();
  await app.page.mouse.move(strip.x + strip.width + 30, y, { steps: 6 });
  await expect(app.page.locator(".track-strip")).toHaveCount(0);
  await app.page.mouse.up();
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".wave")).toHaveCount(0);
});

test("Zoomed in, panning with the wheel under a resting pointer: the time bubble says the moment that is under it now", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await onBar(app, 0.05)));
  await app.page.keyboard.press("=");
  await app.page.keyboard.press("=");
  await expect(app.page.locator(".track-strip")).toBeVisible();
  const [x, y] = await on(app, 0.5);
  // Clicked there, and not moved since
  await app.page.mouse.click(x, y);
  const bubble = app.page.locator(".track-tip");
  const said = async () => Number((await bubble.textContent())!.split(":")[1]);
  const before = await said();
  await app.page.mouse.wheel(0, 300);
  await expect.poll(said).toBeGreaterThan(before + 0.1);
  const lane = (await app.page.locator(".track-lane").boundingBox())!;
  expect(await said()).toBeCloseTo(((x - lane.x) / lane.width) * 2, 1);
  const tip = (await bubble.boundingBox())!;
  expect(Math.abs(tip.x + tip.width / 2 - x)).toBeLessThan(3);
});

for (const waveform of [false, true])
  test(`With the interface at 125% a drag on the progress bar follows the pointer, bubble and knob too (waveform ${waveform ? "shown" : "away"})`, async ({ app }) => {
    put(app, "talk.mp4");
    app.host.prefs = { waveform, uiScale: 1.25 };
    await app.open();
    await expect(app.page).toHaveTitle("talk.mp4");
    if (waveform) await drawn(app);
    const bar = (await app.page.locator(".track-rail").boundingBox())!;
    const at = (f: number) => [bar.x + bar.width * f, bar.y + bar.height / 2] as const;
    await app.page.mouse.move(...at(0.2));
    await app.page.mouse.down();
    await app.page.mouse.move(...at(0.6), { steps: 5 });
    await expect.poll(() => time(app)).toBeCloseTo(1.2, 1);
    for (const sel of [".track-tip", waveform ? ".track-knob" : ".track-head"]) {
      const b = (await app.page.locator(sel).boundingBox())!;
      expect(Math.abs(b.x + b.width / 2 - at(0.6)[0]), sel).toBeLessThan(3);
    }
    await app.page.mouse.up();
  });

test("A video without sound keeps the rail, a note's span stays a thin line on it, and a drag anywhere on the bar scrubs as before", async ({ app }) => {
  app.host.expanded = [join(app.project, "video")];
  app.host.selected = join(app.project, "video", "clip.mp4");
  app.host.prefs = { waveform: true };
  await app.open();
  await expect(app.page).toHaveTitle("clip.mp4");
  await expect(app.page.locator('.track[data-wave="none"] .track-rail')).toBeVisible();
  await expect(app.page.locator(".wave")).toHaveCount(0);
  const mark = (await app.page.locator(".track-mark").boundingBox())!;
  expect(mark.height).toBeLessThanOrEqual(6);
  const bar = (await track(app).boundingBox())!;
  const y = bar.y + bar.height - 16;
  await app.page.mouse.move(bar.x + bar.width * 0.2, y);
  await app.page.mouse.down();
  await app.page.mouse.move(bar.x + bar.width * 0.8, y, { steps: 6 });
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeGreaterThan(2);
  await expect(app.page.locator(".composer")).toHaveCount(0);
});

test("A video whose sound track is there but silent throughout keeps the rail too (quiet.mp4)", async ({ app }) => {
  put(app, "quiet.mp4");
  await app.open();
  await expect(app.page).toHaveTitle("quiet.mp4");
  await expect(app.page.locator('.track[data-wave="none"] .track-rail')).toBeVisible();
  await expect(app.page.locator(".wave")).toHaveCount(0);
});

for (const waveform of [true, false])
  test(`A sound file has its progress bar from the start, with no waveform to draw too: the same place, and a drag on it scrubs (videos' waveform ${waveform ? "on" : "off"}: no difference)`, async ({ app }) => {
  put(app, "voice.wav");
  app.host.prefs = { waveform };
  // The same file with the samples all zero: read, and nothing to draw
  const wav = readFileSync(join(app.project, "sound", "voice.wav"));
  writeFileSync(join(app.project, "sound", "hush.wav"), Buffer.concat([wav.subarray(0, 44), Buffer.alloc(wav.length - 44)]));
  await app.open();
  await expect(app.page).toHaveTitle("voice.wav");
  await drawn(app);
  const seek = app.page.locator(".transport > .track-seek");
  const before = (await seek.boundingBox())!;
  await row(app, "hush.wav").click();
  await expect(app.page).toHaveTitle("hush.wav");
  await expect(app.page.locator('.track[data-wave="none"]')).toBeVisible();
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await expect(app.page.locator(".track")).not.toHaveClass(/is-wave/);
  const bar = (await seek.boundingBox())!;
  expect(bar).toEqual(before);
  await app.page.mouse.move(bar.x + bar.width * 0.2, bar.y + bar.height / 2);
  await app.page.mouse.down();
  await app.page.mouse.move(bar.x + bar.width * 0.7, bar.y + bar.height / 2, { steps: 5 });
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeCloseTo(1.4, 1);
  await expect(app.page.locator(".composer")).toHaveCount(0);
});

test("With the waveform on, a video that turns out silent only after its picture is up does not move for it; opened again, or asked with W, the bar is the plain one", async ({
  app,
}) => {
  put(app, "voice.wav", "quiet.mp4");
  await app.page.route(/quiet\.mp4/, async (r) => {
    // The sound is read slowly, as a long recording's is; the video itself comes at once
    if (r.request().resourceType() === "fetch") await new Promise((done) => setTimeout(done, 300));
    await r.fallback();
  });
  await app.open();
  await expect(app.page).toHaveTitle("voice.wav");
  await row(app, "quiet.mp4").click();
  await expect(app.page).toHaveTitle("quiet.mp4");
  await expect.poll(() => app.page.locator("video").evaluate((v: HTMLVideoElement) => v.readyState)).toBe(4);
  await expect(app.page.locator('.track[data-wave="reading"]')).toBeVisible();
  const height = async () => (await app.page.locator(".transport").boundingBox())!.height;
  const before = await height();
  await expect(app.page.locator('.track[data-wave="none"]')).toBeVisible();
  expect(await height()).toBe(before);
  await row(app, "voice.wav").click();
  await expect(app.page).toHaveTitle("voice.wav");
  await row(app, "quiet.mp4").click();
  await expect(app.page).toHaveTitle("quiet.mp4");
  await expect(app.page.locator('.track[data-wave="none"]')).toBeVisible();
  const plain = await height();
  expect(plain).toBeLessThan(before);
  await app.page.keyboard.press("w");
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".hud")).toHaveText("没有可显示的波形");
  expect(await height()).toBe(plain);
});

test("A silent video replaced in place by another silent one: the bar keeps its height while the new sound is read", async ({ app }) => {
  put(app, "quiet.mp4");
  await app.open();
  await expect(app.page).toHaveTitle("quiet.mp4");
  await expect(app.page.locator('.track[data-wave="none"]')).toBeVisible();
  await app.page.keyboard.press("w");
  await app.page.keyboard.press("w");
  await expect(app.page.locator(".hud")).toHaveText("没有可显示的波形");
  await app.page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { __seen: Set<string> }).__seen = seen;
    const look = () => {
      const t = document.querySelector<HTMLElement>(".track");
      if (t) seen.add(`${t.dataset.wave} ${Math.round(document.querySelector(".transport")!.getBoundingClientRect().height)}`);
      requestAnimationFrame(look);
    };
    look();
  });
  // The file grows by a few bytes at its end (an empty box): the same video, a new file to the app
  const file = join(app.project, "sound", "quiet.mp4");
  const free = Buffer.from([0, 0, 0, 16, 0x66, 0x72, 0x65, 0x65, 0, 0, 0, 0, 0, 0, 0, 0]);
  writeFileSync(file, Buffer.concat([readFileSync(file), free]));
  const seen = () => app.page.evaluate(() => [...(window as unknown as { __seen: Set<string> }).__seen]);
  await expect.poll(async () => (await seen()).some((x) => x.startsWith("reading"))).toBe(true);
  await expect(app.page.locator('.track[data-wave="none"]')).toBeVisible();
  expect(new Set((await seen()).map((x) => x.split(" ")[1])).size).toBe(1);
});

test("Play → Show Waveform turns the waveform off and on; on is remembered in the settings", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const toggle = async () => {
    await app.page.getByRole("menuitem", { name: "播放" }).click();
    await app.page.getByRole("menuitemcheckbox", { name: "显示波形" }).click();
  };
  await toggle();
  await expect(app.page.locator(".wave")).toHaveCount(0);
  await expect(app.page.locator(".track-rail")).toBeVisible();
  await expect(track(app)).not.toHaveClass(/is-wave/);
  // Back to the default: not written into the settings file
  await expect.poll(() => app.host.prefs?.waveform).toBeUndefined();
  await toggle();
  await drawn(app);
  await expect.poll(() => app.host.prefs?.waveform).toBe(true);
});

for (const name of ["voice.m4a", "voice.wav", "voice.mp3", "voice.ogg"])
  test(`A sound file opens as its waveform: ${name}`, async ({ app }) => {
    put(app, name);
    await app.open();
    await expect(app.page).toHaveTitle(name);
    await drawn(app);
    await expect(app.page.locator(".track.is-large")).toBeVisible();
    expect(await ink(app, 0.1, 0.4)).toBeLessThan(0.1);
    expect(await ink(app, 0.6, 0.9)).toBeGreaterThan(0.3);
    await expect(app.page.locator(".stage-header")).toContainText("音频");
    // No picture to pan or draw on: the tools are the ones that work on the waveform, and the overall comment. A timestamped comment
    // would be a pin at the playhead, which T puts there
    await expect(app.page.locator(".hdr-tools .tool-timed")).toHaveCount(0);
    await expect(app.page.locator(".hdr-tools").getByRole("button", { name: "整体意见" })).toBeVisible();
    for (const tool of ["选择", "图钉", "矩形"]) await expect(app.page.locator(".hdr-tools").getByRole("button", { name: tool, exact: true })).toBeEnabled();
    for (const tool of ["抓手", "画笔", "箭头"]) await expect(app.page.locator(".hdr-tools").getByRole("button", { name: tool, exact: true })).toHaveCount(0);
  });

const pick = (app: App, tool: string) => app.page.locator(".hdr-tools").getByRole("button", { name: tool, exact: true }).click();

test("With the pin a click on a video's waveform writes a note at that moment; with the rectangle a drag writes one on that span, from the playhead too; with the hand a drag scrubs", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const file = "sound__talk.mp4.json";
  const y = (await on(app, 0))[1];

  await pick(app, "图钉");
  await expect(track(app)).toHaveAttribute("data-span", "point");
  await app.page.mouse.click(...(await on(app, 0.6)));
  await expect(app.page.locator(".composer")).toBeVisible();
  // The moment being written about is on the waveform, and the picture is there
  await expect(app.page.locator(".track-mark.is-draft")).toHaveCount(1);
  // The composer says the time; the time bubble at the pointer stays away until the pointer moves on
  await expect(app.page.locator(".track-tip")).toHaveCSS("opacity", "0");
  await app.page.mouse.move((await on(app, 0.3))[0], y);
  await expect(app.page.locator(".track-tip")).toHaveCSS("opacity", "1");
  await expect.poll(() => time(app)).toBeGreaterThan(1.1);
  await app.page.locator(".composer-text").fill("这里有杂音");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const [pin] = notes(app, file).annotations;
  expect(pin.anchor.time!.start).toBeCloseTo(1.2, 1);
  expect(pin.anchor.time!.end).toBeUndefined();
  expect(pin.anchor.shapes).toBeUndefined();
  expect(pin.anchor.sound).toBe(true);

  // The rectangle: the press is on the playhead (where the pin just went), and it still marks a span rather than scrub
  await pick(app, "矩形");
  await app.page.mouse.move((await on(app, 0.6))[0], y);
  await expect(track(app)).not.toHaveClass(/is-near-head/);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.75))[0], y, { steps: 5 });
  await expect(app.page.locator(".track-span")).toBeVisible();
  await app.page.mouse.move((await on(app, 0.9))[0], y, { steps: 5 });
  await app.page.mouse.up();
  await expect(app.page.locator(".composer")).toBeVisible();
  await app.page.locator(".composer-text").fill("这一段重录");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(2);
  const span = notes(app, file).annotations.find((n) => n.body === "这一段重录")!;
  expect(span.anchor.time!.start).toBeCloseTo(1.2, 1);
  expect(span.anchor.time!.end).toBeCloseTo(1.8, 1);
  expect(span.anchor.shapes).toBeUndefined();
  expect(span.anchor.sound).toBe(true);

  // The hand: a drag anywhere on the waveform moves through the video and writes nothing
  await pick(app, "抓手");
  await expect(track(app)).toHaveAttribute("data-span", "hand");
  await app.page.mouse.move((await on(app, 0.2))[0], y);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.5))[0], y, { steps: 5 });
  await expect(app.page.locator(".track-span")).toBeHidden();
  await app.page.mouse.up();
  await expect.poll(() => time(app)).toBeCloseTo(1, 1);
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await expect.poll(() => notes(app, file).annotations.length).toBe(2);
});

test("On a sound file the pin writes a note at the moment clicked and the rectangle one on the span dragged; a tool a sound file does not have goes back to Select", async ({
  app,
}) => {
  put(app, "voice.m4a");
  app.host.expanded = [join(app.project, "sound"), join(app.project, "assets")];
  await app.open();
  await drawn(app);
  const file = "sound__voice.m4a.json";

  await pick(app, "图钉");
  await app.page.mouse.click(...(await on(app, 0.75)));
  await expect(app.page.locator(".composer")).toBeVisible();
  await expect(app.page.locator(".composer")).toContainText("音频位置");
  await app.page.locator(".composer-text").fill("这里爆音");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const [pin] = notes(app, file).annotations;
  expect(pin.anchor.time!.start).toBeCloseTo(1.5, 1);
  expect(pin.anchor.time!.end).toBeUndefined();
  expect(pin.anchor.sound).toBe(true);
  expect(pin.snapshot).toBeUndefined();

  await pick(app, "矩形");
  await app.page.mouse.move(...(await on(app, 0.1)));
  await app.page.mouse.down();
  await app.page.mouse.move(...(await on(app, 0.2)), { steps: 5 });
  await app.page.mouse.move(...(await on(app, 0.3)), { steps: 5 });
  await app.page.mouse.up();
  await expect(app.page.locator(".composer")).toBeVisible();
  await app.page.locator(".composer-text").fill("开头太长");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(2);
  const span = notes(app, file).annotations.find((n) => n.body === "开头太长")!;
  expect(span.anchor.time!.start).toBeCloseTo(0.2, 1);
  expect(span.anchor.time!.end).toBeCloseTo(0.6, 1);

  // Coming from a picture with the rectangle in hand it stays; the pen has nothing to draw on here
  const tool = (name: string) => app.page.locator(".hdr-tools").getByRole("button", { name, exact: true });
  await row(app, "hero.png").click();
  await expect(app.page).toHaveTitle("hero.png");
  await row(app, "voice.m4a").click();
  await expect(app.page).toHaveTitle("voice.m4a");
  await expect(tool("矩形")).toHaveClass(/is-on/);
  await row(app, "hero.png").click();
  await pick(app, "画笔");
  await row(app, "voice.m4a").click();
  await expect(app.page).toHaveTitle("voice.m4a");
  await expect(tool("选择")).toHaveClass(/is-on/);
});

test("On a sound file a click on the waveform seeks, and a drag marks a span and opens the composer on it; the note has the time and neither shapes nor a snapshot", async ({
  app,
}) => {
  put(app, "voice.m4a");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await on(app, 0.5)));
  await expect.poll(() => time(app)).toBeGreaterThan(0.9);
  expect(await time(app)).toBeLessThan(1.15);
  await expect(app.page.locator(".composer")).toHaveCount(0);

  await app.page.mouse.move(...(await on(app, 0.25)));
  await app.page.mouse.down();
  await app.page.mouse.move(...(await on(app, 0.5)), { steps: 5 });
  await expect(app.page.locator(".track-span")).toBeVisible();
  await app.page.mouse.move(...(await on(app, 0.75)), { steps: 5 });
  await app.page.mouse.up();
  await expect(app.page.locator(".composer")).toBeVisible();
  await expect(app.page.locator(".composer")).toContainText("音频位置");
  await expect(app.page.locator(".track-span")).toBeHidden();
  // The span being written about is on the waveform while the composer is open
  await expect(app.page.locator(".track-mark.is-draft")).toHaveCount(1);
  // The playhead waits at the start of the span
  expect(await time(app)).toBeLessThan(0.6);
  await app.page.locator(".composer-text").fill("这一句太快");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  const file = "sound__voice.m4a.json";
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const { material, annotations } = notes(app, file);
  expect(material.kind).toBe("audio");
  expect(material.duration).toBeGreaterThan(1.9);
  expect(material.width).toBeUndefined();
  expect(material.height).toBeUndefined();
  const [note] = annotations;
  expect(note.anchor.time!.start).toBeGreaterThan(0.4);
  expect(note.anchor.time!.start).toBeLessThan(0.6);
  expect(note.anchor.time!.end).toBeGreaterThan(1.4);
  expect(note.anchor.time!.end).toBeLessThan(1.6);
  expect(note.anchor.shapes).toBeUndefined();
  expect(note.anchor.sound).toBe(true);
  expect(note.snapshot).toBeUndefined();
  // A sound file has no picture: in the notes panel its marks are the waveform's
  await expect(markedSection(app, "voice.m4a")).toContainText("波形标记");
  // On the waveform: the span and, above where it starts, the number it has in the notes panel
  await expect(app.page.locator(".track-mark:not(.is-draft)")).toHaveCount(1);
  await expect(app.page.locator(".track-badge")).toHaveText("1");
  const span = (await app.page.locator(".track-mark").boundingBox())!;
  const wave = (await app.page.locator(".wave").boundingBox())!;
  expect(span.width / wave.width).toBeGreaterThan(0.4);
  expect(span.height).toBeGreaterThan(wave.height - 2);
});

test("Interface size 125%: a drag on a sound file's waveform marks the span under the pointer, and the band is drawn where the pointer went", async ({ app }) => {
  put(app, "voice.wav");
  app.host.prefs = { uiScale: 1.25 };
  await app.open();
  await drawn(app);
  const from = await on(app, 0.25);
  const to = await on(app, 0.75);
  await app.page.mouse.move(...from);
  await app.page.mouse.down();
  await app.page.mouse.move((from[0] + to[0]) / 2, from[1], { steps: 5 });
  await app.page.mouse.move(...to, { steps: 5 });
  const band = (await app.page.locator(".track-span").boundingBox())!;
  expect(Math.abs(band.x - from[0])).toBeLessThan(2);
  expect(Math.abs(band.x + band.width - to[0])).toBeLessThan(2);
  await app.page.mouse.up();
  await app.page.locator(".composer-text").fill("第二句");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await expect.poll(() => notes(app, "sound__voice.wav.json").annotations.length).toBe(1);
  const { start, end } = notes(app, "sound__voice.wav.json").annotations[0].anchor.time!;
  expect(start).toBeCloseTo(0.5, 1);
  expect(end).toBeCloseTo(1.5, 1);
  // The saved span sits on the same stretch of the waveform
  const wave = (await app.page.locator(".wave").boundingBox())!;
  const span = (await app.page.locator(".track-mark").boundingBox())!;
  expect(Math.abs(span.x - (wave.x + wave.width * 0.25))).toBeLessThan(3);
  expect(Math.abs(span.width - wave.width * 0.5)).toBeLessThan(4);
});

test("On a sound file T puts a pin at the playhead, an overall comment is about the whole file, and Copy as Text gives the times", async ({ app }) => {
  put(app, "voice.mp3");
  await app.open();
  await drawn(app);
  await app.page.mouse.click(...(await on(app, 0.6)));
  await expect.poll(() => time(app)).toBeGreaterThan(1.1);
  await app.page.keyboard.press("t");
  await expect(app.page.locator(".composer")).toBeVisible();
  await expect(app.page.locator(".track-mark.is-draft.is-moment")).toHaveCount(1);
  await app.page.locator(".composer-text").fill("这里加一个停顿");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await app.page.locator(".hdr-tools").getByRole("button", { name: "整体意见" }).click();
  await expect(app.page.locator(".composer")).toContainText("整段音频");
  await app.page.locator(".composer-text").fill("整体音量再大一些");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  const file = "sound__voice.mp3.json";
  await expect.poll(() => notes(app, file).annotations.length).toBe(2);
  const [pin, overall] = notes(app, file).annotations;
  expect(pin.anchor.time!.start).toBeGreaterThan(1.1);
  expect(pin.anchor.time!.end).toBeUndefined();
  expect(pin.anchor.sound).toBe(true);
  expect(overall.anchor).toEqual({});
  expect(pin.snapshot ?? overall.snapshot).toBeUndefined();

  await app.page.getByRole("radio", { name: /当前音频/ }).click();
  await app.page.locator(".dock-all").click();
  await app.page.getByRole("button", { name: "复制成文字", exact: true }).click();
  await expect.poll(() => app.clipboard()).toContain("这段音频有 2 条批注");
  const text = (await app.clipboard())!;
  expect(text).toContain("voice.mp3  ·  音频 · 00:02.");
  // In a sound file the time alone says where: no "timestamped comment", no "on the audio track"
  expect(text).not.toContain("时间点意见");
  expect(text).not.toContain("标在音轨上");
  expect(text).toMatch(/1\. 修改 · 00:01\.\d{3}\n这里加一个停顿/);
  expect(text).toContain("整体音量再大一些");
  expect(text).not.toContain("snapshots/");
});

test("Sound files are listed and counted as audio; Settings → Advanced can leave them out of folders", async ({ app }) => {
  put(app, "voice.wav", "voice.ogg");
  await app.open();
  await expect(row(app, "voice.wav")).toHaveCount(1);
  await expect.poll(() => app.footerStats()).toContain("2 个音频");
  await app.page.keyboard.press("Control+,");
  await app.page.locator(".settings-tab", { hasText: "高级" }).click();
  const kind = app.page.locator(".set-row", { hasText: "mp3 wav m4a flac ogg" });
  await kind.getByRole("switch").click();
  await expect(row(app, "voice.wav")).toHaveCount(0);
  await expect(row(app, "voice.ogg")).toHaveCount(0);
  await expect.poll(() => (app.host.prefs?.kinds as Record<string, boolean> | undefined)?.audio).toBe(false);
});

test("A sound file that cannot be played (not sound at all): the canvas says so", async ({ app }) => {
  mkdirSync(join(app.project, "sound"), { recursive: true });
  writeFileSync(join(app.project, "sound", "broken.mp3"), "not sound");
  app.host.expanded = [join(app.project, "sound")];
  await app.open();
  await row(app, "broken.mp3").click();
  await expect(app.page.getByRole("alert")).toContainText("无法播放此音频");
});

/** The moment under a point on the bar, read off the lane everything is laid out on (it is wider than the bar while zoomed in) */
async function timeAt(app: App, x: number) {
  const lane = (await app.page.locator(".track-lane").boundingBox())!;
  const duration = await app.page.locator("video").evaluate((v: HTMLVideoElement) => v.duration);
  return ((x - lane.x) / lane.width) * duration;
}

test("Ctrl + wheel on a video's waveform zooms in around the pointer (not the window); the strip under it is what is in view, and a double-click on it shows all of it again", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await expect(app.page.locator(".track-strip")).toHaveCount(0);
  const [x, y] = await on(app, 0.75);
  await app.page.mouse.move(x, y);
  const before = await timeAt(app, x);
  await app.page.keyboard.down("Control");
  await app.page.mouse.wheel(0, -300);
  await app.page.keyboard.up("Control");
  await expect(app.page.locator(".track-window")).toBeVisible();
  const strip = (await app.page.locator(".track-strip").boundingBox())!;
  const win = (await app.page.locator(".track-window").boundingBox())!;
  expect(win.width).toBeLessThan(strip.width * 0.8);
  expect(await timeAt(app, x)).toBeCloseTo(before, 1);
  // The page itself was not zoomed
  expect(await app.page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  // The wheel alone pans
  await app.page.mouse.wheel(0, -200);
  await expect.poll(async () => (await app.page.locator(".track-window").boundingBox())!.x).toBeLessThan(win.x - 1);
  await app.page.locator(".track-strip").dblclick();
  await expect(app.page.locator(".track-strip")).toHaveCount(0);
  const lane = (await app.page.locator(".track-lane").boundingBox())!;
  const bar = (await track(app).boundingBox())!;
  expect(Math.abs(lane.width - bar.width)).toBeLessThan(1);
});

test("Zooming in away from the playhead stays there after a jump: the moment under the pointer keeps its place, and the view does not turn back to the playhead", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  // Several places: where the click lands is a fraction of a second the browser rounds, a different one each time
  for (const fx of [0.013, 0.037, 0.071]) {
    // Held as long as a hand holds it: the jump is over before the button comes up
    await app.page.mouse.move(...(await onBar(app, fx)));
    await app.page.mouse.down();
    await app.page.waitForTimeout(150);
    await app.page.mouse.up();
    await expect.poll(() => time(app)).toBeCloseTo(fx * 2, 1);
    await app.page.waitForTimeout(400);
    const [x, y] = await on(app, 0.6);
    await app.page.mouse.move(x, y);
    const before = await timeAt(app, x);
    await app.page.keyboard.down("Control");
    for (let i = 0; i < 4; i++) {
      await app.page.mouse.wheel(0, -100);
      await app.page.waitForTimeout(30);
    }
    await app.page.keyboard.up("Control");
    await expect(app.page.locator(".track-strip")).toBeVisible();
    expect(await timeAt(app, x)).toBeCloseTo(before, 1);
    await app.page.locator(".track-strip").dblclick();
    await expect(app.page.locator(".track-strip")).toHaveCount(0);
  }
});

test("The divider above a video's waveform pulls it taller, with any tool in hand; the height is remembered, and a double-click gives the default back", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const h0 = (await app.page.locator(".wave").boundingBox())!.height;
  const pull = async (by: number) => {
    const s = (await app.page.locator(".wave-splitter").boundingBox())!;
    await app.page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
    await app.page.mouse.down();
    await app.page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 - by, { steps: 5 });
    await app.page.mouse.up();
  };
  await pull(60);
  await expect.poll(async () => (await app.page.locator(".wave").boundingBox())!.height).toBeCloseTo(h0 + 60, 0);
  await expect.poll(() => app.host.prefs?.waveHeight).toBe(Math.round(h0 + 60));
  await pick(app, "图钉");
  await pull(-30);
  await expect.poll(async () => (await app.page.locator(".wave").boundingBox())!.height).toBeCloseTo(h0 + 30, 0);
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await app.page.locator(".wave-splitter").dblclick();
  await expect.poll(async () => (await app.page.locator(".wave").boundingBox())!.height).toBeCloseTo(h0, 0);
  await expect.poll(() => app.host.prefs?.waveHeight).toBeUndefined();
});

test("On a video's waveform the pen draws the line the hand takes and marks the stretch it covers; an arrow from the picture whose head is on the waveform marks the moment it points at", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const file = "sound__talk.mp4.json";
  const [, y] = await on(app, 0);

  await pick(app, "画笔");
  await app.page.mouse.move((await on(app, 0.2))[0], y);
  await app.page.mouse.down();
  for (const [fx, dy] of [
    [0.3, -6],
    [0.4, 6],
    [0.5, 0],
  ] as const)
    await app.page.mouse.move((await on(app, fx))[0], y + dy, { steps: 4 });
  // A freehand line on the screen while drawing, not a box
  await expect(app.page.locator(".sound-stroke-live polyline")).toHaveCount(2);
  await app.page.mouse.up();
  await expect(app.page.locator(".sound-stroke-live")).toHaveCount(0);
  await expect(app.page.locator(".composer")).toBeVisible();
  await app.page.locator(".composer-text").fill("这一段太吵");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const [line] = notes(app, file).annotations;
  expect(line.anchor).toMatchObject({ sound: true });
  expect(line.anchor.time!.start).toBeCloseTo(0.4, 1);
  expect(line.anchor.time!.end).toBeCloseTo(1, 1);

  await pick(app, "箭头");
  const picture = (await app.page.locator("video").boundingBox())!;
  const tip = await on(app, 0.75);
  await app.page.mouse.move(picture.x + picture.width / 2, picture.y + picture.height / 2);
  await app.page.mouse.down();
  await app.page.mouse.move(...tip, { steps: 8 });
  await app.page.mouse.up();
  await expect(app.page.locator(".composer")).toBeVisible();
  await expect(app.page.locator(".track-mark.is-draft.is-moment")).toHaveCount(1);
  await app.page.locator(".composer-text").fill("这里有回声");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(2);
  const arrow = notes(app, file).annotations.find((n) => n.body === "这里有回声")!;
  expect(arrow.anchor).toMatchObject({ sound: true });
  expect(arrow.anchor.time!.start).toBeCloseTo(1.5, 1);
  expect(arrow.anchor.time!.end).toBeUndefined();
});

test("A box on a video's waveform: a click picks it and its colors come up; dragging it moves it with its length kept", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const file = "sound__talk.mp4.json";
  const [, y] = await on(app, 0);
  await pick(app, "矩形");
  await app.page.mouse.move((await on(app, 0.25))[0], y);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.5))[0], y, { steps: 5 });
  await app.page.mouse.up();
  await app.page.locator(".composer-text").fill("这一句重录");
  await app.page.locator(".composer-text").press("Enter");
  await expect.poll(() => notes(app, file).annotations.length).toBe(1);
  const [before] = notes(app, file).annotations;

  await pick(app, "选择");
  await app.page.keyboard.press("Escape");
  const mark = (await app.page.locator(".track-mark:not(.is-draft)").boundingBox())!;
  await app.page.mouse.click(mark.x + mark.width / 2, y);
  await expect(app.page.locator(".mark-colors")).toBeVisible();
  await expect(app.page.locator(".composer")).toHaveCount(0);

  const by = (await on(app, 0.25))[0] - (await on(app, 0))[0];
  await app.page.mouse.move(mark.x + mark.width / 2, y);
  await app.page.mouse.down();
  await app.page.mouse.move(mark.x + mark.width / 2 + by, y, { steps: 6 });
  await app.page.mouse.up();
  await expect.poll(() => notes(app, file).annotations[0].anchor.time!.start).toBeCloseTo(before.anchor.time!.start + 0.5, 1);
  const [after] = notes(app, file).annotations;
  expect(after.anchor.time!.end! - after.anchor.time!.start).toBeCloseTo(before.anchor.time!.end! - before.anchor.time!.start, 2);
  expect(after.anchor.sound).toBe(true);
});

test("Over a waveform a hairline marks the moment under the pointer, the zoom control steps aside for the time bubble, and neither shows over a mark (a click there picks it)", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const hair = app.page.locator(".track-hair");
  const opacity = (selector: string) => app.page.locator(selector).evaluate((e) => getComputedStyle(e).opacity);
  const [, y] = await on(app, 0);
  const x = (await on(app, 0.3))[0];
  await app.page.mouse.move(x, y);
  await expect.poll(() => opacity(".track-hair")).toBe("1");
  const line = (await hair.boundingBox())!;
  expect(Math.abs(line.x - x)).toBeLessThan(1.5);
  await expect.poll(() => opacity(".zoom-control")).toBe("1");
  // At the bar's right end the bubble comes up where the zoom control floats
  await app.page.mouse.move((await on(app, 0.97))[0], y);
  await expect.poll(() => opacity(".zoom-control")).toBe("0");
  await app.page.mouse.move(x, y);
  await expect.poll(() => opacity(".zoom-control")).toBe("1");

  await pick(app, "矩形");
  await app.page.mouse.move((await on(app, 0.5))[0], y);
  await app.page.mouse.down();
  await app.page.mouse.move((await on(app, 0.7))[0], y, { steps: 5 });
  await app.page.mouse.up();
  await app.page.locator(".composer-text").fill("这一句重录");
  await app.page.locator(".composer-text").press("Enter");
  await pick(app, "选择");
  await app.page.keyboard.press("Escape");
  await app.page.mouse.move((await on(app, 0.6))[0], y);
  await expect(track(app)).toHaveAttribute("data-over", "mark");
  await expect.poll(() => opacity(".track-hair")).toBe("0");
  await expect.poll(() => opacity(".track-tip")).toBe("0");
});

test("Zoomed in, the strip under the waveform is the whole duration in small: each note is marked on it", async ({ app }) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  await pick(app, "图钉");
  await app.page.mouse.click(...(await on(app, 0.25)));
  await app.page.locator(".composer-text").fill("这里有杂音");
  await app.page.locator(".composer-text").press("Enter");
  await expect(app.page.locator(".composer")).toHaveCount(0);
  await app.page.mouse.move(...(await on(app, 0.75)));
  await app.page.keyboard.down("Control");
  await app.page.mouse.wheel(0, -300);
  await app.page.keyboard.up("Control");
  const strip = (await app.page.locator(".track-strip").boundingBox())!;
  await expect(app.page.locator(".track-strip .track-pip")).toHaveCount(1);
  // The note at a quarter of the duration
  const pip = (await app.page.locator(".track-strip .track-pip").boundingBox())!;
  expect(Math.abs(pip.x - (strip.x + strip.width * 0.25))).toBeLessThan(3);
});

test("Beside a video's tools the file name keeps its place and the details give way when both do not fit", async ({ app }) => {
  put(app, "talk.mp4");
  await app.page.setViewportSize({ width: 1440, height: 900 });
  await app.open();
  await drawn(app);
  const name = app.page.locator(".hdr-name");
  await expect(name).toHaveText("talk.mp4");
  // Whole, not cut with an ellipsis
  expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const file = (await app.page.locator(".hdr-file").boundingBox())!;
  const fits = await app.page.locator(".hdr-file").evaluate((f) => {
    const [n, m] = [f.querySelector(".hdr-name")!, f.querySelector(".hdr-meta")!].map((e) => e.getBoundingClientRect());
    return { beside: m.top < n.bottom, inside: m.right <= f.getBoundingClientRect().right + 0.5 };
  });
  // The details are either whole beside the name or out of sight below it, never cut and never in the name's place
  expect(fits.beside ? fits.inside : true).toBe(true);
  expect(file.height).toBeLessThan(28);
});

test("The waveform zooms from the keyboard and the Play menu: = in around the playhead, - out, \\ shows all of it; what cannot be done is greyed out", async ({
  app,
}) => {
  put(app, "talk.mp4");
  await app.open();
  await drawn(app);
  const strip = app.page.locator(".track-strip");
  const head = async () => (await app.page.locator(".track-head").boundingBox())!.x;
  const menu = async (name: string) => {
    await app.page.getByRole("menuitem", { name: "播放" }).click();
    return app.page.getByRole("menuitem", { name });
  };
  // All of it in view: only zooming in can be done
  await expect(await menu("缩小波形")).toBeDisabled();
  await expect(app.page.getByRole("menuitem", { name: "显示整段波形" })).toBeDisabled();
  await expect(app.page.getByRole("menuitem", { name: "放大波形" })).toBeEnabled();
  await app.page.keyboard.press("Escape");

  // The playhead at three quarters stays where it is on screen
  await app.page.mouse.click(...(await on(app, 0.75)));
  await expect.poll(() => time(app)).toBeGreaterThan(1.4);
  const before = await head();
  await app.page.keyboard.press("=");
  await expect(strip).toBeVisible();
  expect(Math.abs((await head()) - before)).toBeLessThan(3);
  const lane = (await app.page.locator(".track-lane").boundingBox())!.width;
  const bar = (await track(app).boundingBox())!.width;
  expect(lane / bar).toBeCloseTo(2, 1);
  await app.page.keyboard.press("-");
  await expect(strip).toHaveCount(0);

  // From the menu, then \ for all of it
  await (await menu("放大波形")).click();
  await expect(strip).toBeVisible();
  await expect(await menu("显示整段波形")).toBeEnabled();
  await app.page.keyboard.press("Escape");
  await app.page.keyboard.press("\\");
  await expect(strip).toHaveCount(0);
  // Keyboard Shortcuts lists them under Playback
  await app.page.keyboard.press("F1");
  const sheet = app.page.getByRole("dialog");
  await expect(sheet.locator(".shortcut-row", { hasText: "放大波形" })).toContainText("=");
  await expect(sheet.locator(".shortcut-row", { hasText: "显示整段波形" })).toContainText("\\");
});
