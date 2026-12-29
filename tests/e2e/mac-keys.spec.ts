// Keys on the Mac (keys.ts, hotkey.ts, macKeys.ts; `platform` in host.ts): the Command key is the Ctrl of the shortcut names, the real Control
// key is nothing, Option goes by the key position, and shortcuts are written with the Mac's symbols. Without the Mac flag nothing changes.
// A test turns the Mac on by setting __e2ePlatform before the page loads (the fake chrome.webview in harness.ts reads it)

import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type App } from "./harness";

const asMac = (app: App) =>
  app.page.addInitScript(() => {
    (window as unknown as { __e2ePlatform: string }).__e2ePlatform = "mac";
  });

const POSTER = (app: App) => join(app.project, "assets", "poster.jpg");

test("on the Mac Command+O adds files, where Windows has Ctrl+O", async ({ app }) => {
  await asMac(app);
  await app.open();
  app.host.nextPickFiles = [POSTER(app)];
  await app.page.keyboard.press("Meta+o");
  await expect(app.page).toHaveTitle("poster.jpg");
});

test("on the Mac the real Control key does not trigger the shortcut", async ({ app }) => {
  await asMac(app);
  await app.open();
  app.host.nextPickFiles = [POSTER(app)];
  await app.page.keyboard.press("Control+o");
  await app.page.waitForTimeout(400);
  expect(app.host.nextPickFiles).toEqual([POSTER(app)]);
  await expect(app.page).not.toHaveTitle("poster.jpg");
});

test("on the Mac a shortcut with Option goes by the key position (Option+Command+B types ∫ but still toggles the notes panel)", async ({ app }) => {
  await asMac(app);
  await app.open();
  const panel = app.page.locator("aside.panel");
  await expect(panel).not.toHaveAttribute("inert", "");
  // Dispatched on body, so the event goes through capture and bubble like a real key (one dispatched on window skips both, and the
  // shortcuts that handle a key first and stop it would not see it)
  await app.page.evaluate(() =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "∫", code: "KeyB", metaKey: true, altKey: true, bubbles: true, cancelable: true }),
    ),
  );
  await expect(panel).toHaveAttribute("inert", "");
});

test("on the Mac shortcuts are written with symbols: on menu items and inside messages", async ({ app }) => {
  await asMac(app);
  await app.open();
  await expect(app.page.getByTitle(/⌘O/).first()).toBeVisible();
  await app.page.locator(".menubar-item").first().click();
  const add = app.page.locator(".menu-item", { hasText: "添加文件" }).first();
  await expect(add.locator(".menu-hint")).toHaveText("⌘O");
  const addFolder = app.page.locator(".menu-item", { hasText: "添加文件夹" }).first();
  await expect(addFolder.locator(".menu-hint")).toHaveText("⇧⌘O");
});

test("without the Mac flag the shortcuts are the Windows ones, written with words", async ({ app }) => {
  await app.open();
  await expect(app.page.getByTitle(/Ctrl O/).first()).toBeVisible();
  app.host.nextPickFiles = [POSTER(app)];
  await app.page.keyboard.press("Control+o");
  await expect(app.page).toHaveTitle("poster.jpg");
});

test("on the Mac the capture shortcut is recorded with Control, Command, Option and Shift (drawn in the Mac's order), and needs Command or Control", async ({ app }) => {
  await asMac(app);
  app.host.capture.hotkey = "Control+Ctrl+Alt+A";
  await app.open();
  await app.page.keyboard.press("Meta+,");
  await app.page.locator(".settings-tab", { hasText: /^截屏批注$/ }).click();
  const input = app.page.locator(".hotkey-input").first();
  // The default on the Mac, ⌃⌥⌘A, with one keycap for each part
  await expect(input.locator("kbd")).toHaveText(["⌃", "⌥", "⌘", "A"]);
  // The description is one sentence on clearing it, naming the key as a Mac keyboard does (the note that other apps lose the same
  // shortcut was dropped from the page)
  const keyRow = app.page.locator(".set-row", { hasText: "快捷键" }).first();
  await expect(keyRow).toContainText("按 Delete 键清除。");
  await expect(keyRow).not.toContainText("Backspace");
  await expect(keyRow).not.toContainText("其他程序中相同的快捷键会失效");
  await input.click();
  // Option alone and Shift alone are refused, with the reason in the box; the box keeps waiting
  await app.page.keyboard.press("Alt+KeyK");
  await expect(input.locator(".text-danger")).toContainText("⌘");
  await app.page.keyboard.press("Shift+KeyK");
  await expect(input.locator(".text-danger")).toBeVisible();
  // Control + Command + Shift + K: kept as written, drawn ⌃⇧⌘K
  await app.page.keyboard.press("Control+Meta+Shift+KeyK");
  await expect.poll(() => app.host.capture.hotkey).toBe("Control+Ctrl+Shift+K");
  await expect(input.locator("kbd")).toHaveText(["⌃", "⇧", "⌘", "K"]);
});

test("on Windows the capture shortcut still records Ctrl+Alt+K (Control is Ctrl, the Win key is Win) and nothing says Command", async ({ app }) => {
  await app.open();
  await app.page.keyboard.press("Control+,");
  await app.page.locator(".settings-tab", { hasText: /^截屏批注$/ }).click();
  const input = app.page.locator(".hotkey-input").first();
  await input.click();
  await app.page.keyboard.press("Control+Alt+KeyK");
  await expect.poll(() => app.host.capture.hotkey).toBe("Ctrl+Alt+K");
  await expect(input.locator("kbd")).toHaveText(["Ctrl", "Alt", "K"]);
});

test("the shortcut list follows the platform: the capture row shows the shell's shortcut (⌃⌥⌘A on the Mac), and the Mac leaves out the menu bar keys and Shift+F10, which only Windows has", async ({
  app,
}) => {
  const rows = app.page.locator(".sheet .shortcut-row");
  const row = (text: string) => rows.filter({ hasText: text });
  await app.open();
  await app.page.keyboard.press("F1");
  await expect(row("开始截屏批注").locator("kbd")).toHaveText(["Ctrl", "Alt", "A"]);
  await expect(row("打开菜单")).toHaveCount(1);
  await expect(row("打开当前行的菜单")).toHaveCount(1);

  app.host.capture.hotkey = "Control+Ctrl+Alt+A";
  await asMac(app);
  await app.page.reload();
  await app.page.keyboard.press("F1");
  await expect(row("开始截屏批注").locator("kbd")).toHaveText(["⌃", "⌥", "⌘", "A"]);
  await expect(row("打开菜单")).toHaveCount(0);
  await expect(row("打开当前行的菜单")).toHaveCount(0);
});
for (const mac of [true, false])
  test(`while the progress bar is dragged ${mac ? "the Mac shows its cursor over everything (WebKit would take it from what is under the pointer)" : "nothing on the page changes on Windows"}`, async ({
    app,
  }) => {
    if (mac) await asMac(app);
    const dir = join(app.project, "sound");
    mkdirSync(dir, { recursive: true });
    copyFileSync(fileURLToPath(new URL("./fixtures/formats/talk.mp4", import.meta.url)), join(dir, "talk.mp4"));
    app.host.prefs = { waveform: true };
    app.host.expanded = [dir];
    app.host.selected = join(dir, "talk.mp4");
    await app.open();
    await expect(app.page.locator('.wave[data-read="all"]')).toBeVisible();
    const cursors = () =>
      app.page.evaluate(() =>
        [".track-seek", ".track", ".transport .icon-btn", ".sidebar", ".stage"].map((q) => getComputedStyle(document.querySelector(q)!).cursor),
      );
    const before = await cursors();
    expect(before[1]).toBe("text");
    const bar = (await app.page.locator(".track-seek").boundingBox())!;
    const y = bar.y + bar.height - 6;
    await app.page.mouse.move(bar.x + bar.width * 0.2, y);
    await app.page.mouse.down();
    await app.page.mouse.move(bar.x + bar.width * 0.4, y - 24, { steps: 4 });
    expect(await cursors()).toEqual(mac ? before.map(() => "default") : before);
    await app.page.mouse.up();
    expect(await cursors()).toEqual(before);
    await expect(app.page.locator(":root")).not.toHaveAttribute("data-hold", "");
  });
