// The mouse cursor while something is being dragged, on the Mac. WebKit takes the cursor from whatever is under the pointer, also while
// another element has captured it: dragging the progress bar with the hand a little too high showed the waveform's text cursor, panning the
// picture past its edge the cursor of the panel there. Chromium shows the cursor of the element that has the pointer; this does the same
// (host.ts `platform`; installed by main.tsx).

/** Follows pointer captures from now on. Returns the function that stops it */
export function holdCursor(): () => void {
  const root = document.documentElement;
  let held: Element | undefined;
  let shown = "";
  const got = (e: PointerEvent) => {
    held = e.target instanceof Element ? e.target : undefined;
  };
  // From the first move on: a plain click changes nothing on the page. Read again on every move, as the cursor can change during a drag
  // (the canvas shows the closed hand once it is being panned)
  const move = (e: PointerEvent) => {
    if (!held) return;
    // The release was not received (the window was switched away)
    if (!e.buttons) return end();
    const own = getComputedStyle(held).cursor;
    const cursor = own === "auto" ? "default" : own;
    if (cursor === shown) return;
    shown = cursor;
    held.setAttribute("data-holds", "");
    root.style.setProperty("--hold-cursor", cursor);
    root.setAttribute("data-hold", "");
  };
  const end = () => {
    if (!held) return;
    held.removeAttribute("data-holds");
    held = undefined;
    shown = "";
    root.removeAttribute("data-hold");
    root.style.removeProperty("--hold-cursor");
  };
  // The capture phase: some of the handlers that drag stop the event. An element that is taken away while it has the pointer loses it
  // without an event of its own: the document gets one
  const on: [keyof DocumentEventMap, (e: never) => void][] = [
    ["gotpointercapture", got],
    ["pointermove", move],
    ["lostpointercapture", end],
    ["pointerup", end],
    ["pointercancel", end],
  ];
  for (const [type, fn] of on) document.addEventListener(type, fn as EventListener, true);
  return () => {
    end();
    for (const [type, fn] of on) document.removeEventListener(type, fn as EventListener, true);
  };
}
