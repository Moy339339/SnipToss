import { describe, expect, it } from "vitest";
import { LIT_SECONDS, markFade } from "../src/markFade";

describe("markFade: a mark at a single moment fades out over the time it is lit during playback", () => {
  it("full just before and right after its moment, nothing once the lit time is over", () => {
    expect(markFade(-0.04)).toBe(1);
    expect(markFade(0)).toBe(1);
    expect(markFade(0.3)).toBe(1);
    expect(markFade(LIT_SECONDS)).toBe(0);
    expect(markFade(LIT_SECONDS + 0.25)).toBe(0);
  });

  it("only ever gets fainter, and is half gone midway through the fade", () => {
    const steps = Array.from({ length: 101 }, (_, i) => markFade(i / 100));
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeLessThanOrEqual(steps[i - 1]);
    expect(markFade(0.65)).toBeCloseTo(0.5, 5);
  });
});
