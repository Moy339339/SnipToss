/**
 * A mark at a single moment on a playing video (Workspace's shownAt): lit for LIT_SECONDS from its moment, so it can be seen as playback
 * passes (one frame alone would be gone in 1/30 s). It stays full for the first part and then fades out, reaching nothing as it is taken
 * away: a mark that just went out at full strength looked as if it had been left behind on a later frame.
 * Paused, a mark is drawn only on its own frame, at full strength.
 */
export const LIT_SECONDS = 1;
const HOLD_SECONDS = 0.3;

/** How visible (0–1) a mark is, `elapsed` seconds of media time after its moment (slightly negative just before it) */
export function markFade(elapsed: number): number {
  if (elapsed <= HOLD_SECONDS) return 1;
  if (elapsed >= LIT_SECONDS) return 0;
  const k = (elapsed - HOLD_SECONDS) / (LIT_SECONDS - HOLD_SECONDS);
  return 1 - k * k * (3 - 2 * k);
}
