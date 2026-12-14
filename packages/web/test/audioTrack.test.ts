import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { audioSpecificConfig, audioTrackOfMoov, barHeights, fullScale, isSilent, PeakBins, wavInfo } from "../src/audioTrack";
import { readMoov, type ReadRange } from "../src/videoHeader";

const FORMATS = fileURLToPath(new URL("../../../tests/e2e/fixtures/formats", import.meta.url));
const PROJECT = fileURLToPath(new URL("../../../tests/e2e/fixtures/project", import.meta.url));

const moovOf = async (file: string) => {
  const bytes = new Uint8Array(readFileSync(file));
  const read: ReadRange = (start, end) => Promise.resolve(bytes.subarray(start, end));
  return { bytes, moov: (await readMoov(read, bytes.length))! };
};

describe("the sound track of an MP4", () => {
  it("an M4A: AAC-LC with its decoder configuration, and every packet inside the file in time order", async () => {
    const { bytes, moov } = await moovOf(join(FORMATS, "voice.m4a"));
    const track = audioTrackOfMoov(moov);
    if (!track || track === "none") throw new Error("no track");
    expect(track.codec).toBe("mp4a.40.2");
    expect(track.sampleRate).toBe(44100);
    expect(track.channels).toBe(1);
    expect(audioSpecificConfig(track.description!)).toEqual({ objectType: 2, sampleRate: 44100, channels: 1 });
    expect(track.duration).toBeGreaterThan(1.9);
    expect(track.duration).toBeLessThan(2.2);
    const { offset, size, time } = track.packets;
    // 1024 samples a packet at 44.1 kHz
    expect(offset.length).toBeGreaterThanOrEqual(86);
    expect(offset.length).toBeLessThanOrEqual(90);
    for (let i = 0; i < offset.length; i++) {
      expect(size[i]).toBeGreaterThan(0);
      expect(offset[i] + size[i]).toBeLessThanOrEqual(bytes.length);
      if (i) {
        expect(offset[i]).toBeGreaterThanOrEqual(offset[i - 1] + size[i - 1]);
        expect(time[i] - time[i - 1]).toBeCloseTo(1024 / 44100, 5);
      }
    }
    // The encoder's priming packets lie before 0 on the item's timeline (the edit list shifts them out)
    expect(time[0]).toBeLessThanOrEqual(0);
    expect(time[0]).toBeGreaterThan(-0.1);
  });

  it("a video with sound: the sound track is found next to the picture's, its packets among the picture data", async () => {
    const { bytes, moov } = await moovOf(join(FORMATS, "talk.mp4"));
    const track = audioTrackOfMoov(moov);
    if (!track || track === "none") throw new Error("no track");
    expect(track.codec).toBe("mp4a.40.2");
    expect(track.duration).toBeCloseTo(2, 0);
    const last = track.packets.offset.length - 1;
    expect(track.packets.offset[last] + track.packets.size[last]).toBeLessThanOrEqual(bytes.length);
  });

  it("a video without sound says so", async () => {
    const { moov } = await moovOf(join(PROJECT, "video", "clip.mp4"));
    expect(audioTrackOfMoov(moov)).toBe("none");
  });
});

describe("a WAV header", () => {
  it("16-bit PCM: where the samples are and how they are stored", () => {
    const bytes = new Uint8Array(readFileSync(join(FORMATS, "voice.wav")));
    const info = wavInfo(bytes.subarray(0, 4096))!;
    expect(info).toMatchObject({ sampleRate: 8000, channels: 1, bytes: 2, float: false });
    expect(info.dataStart + info.dataSize).toBe(bytes.length);
    expect(info.dataSize).toBe(2 * 8000 * 2);
  });

  it("not a WAV, a compressed WAV and a cut-off header give nothing", () => {
    expect(wavInfo(new Uint8Array(64))).toBeUndefined();
    const bytes = new Uint8Array(readFileSync(join(FORMATS, "voice.wav")));
    expect(wavInfo(bytes.subarray(0, 30))).toBeUndefined();
    const adpcm = bytes.slice(0, 4096);
    adpcm[20] = 2; // format tag 2 = ADPCM
    expect(wavInfo(adpcm)).toBeUndefined();
  });

  it("a length that was never filled in means the samples run to the end of the file", () => {
    const bytes = new Uint8Array(readFileSync(join(FORMATS, "voice.wav"))).slice(0, 4096);
    const data = String.fromCharCode(...bytes).indexOf("data");
    bytes.fill(0xff, data + 4, data + 8);
    expect(wavInfo(bytes)!.dataSize).toBe(Infinity);
  });
});

describe("the slices a waveform is drawn from", () => {
  it("each slice keeps its loudest sample, whichever sign", () => {
    const bins = new PeakBins(2, 4);
    // 8 samples a second for 2 seconds: slices of half a second, 4 samples each
    bins.add(0, 8, [0.1, -0.3, 0.2, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, -0.9, 0, 0, 0]);
    expect([...bins.amp].map((v) => Math.round(v * 10) / 10)).toEqual([0.3, 0, 0.5, 0.9]);
    // A later piece lands where its time says; what lies outside the duration is dropped
    bins.add(0.5, 8, [0.7, 0, 0, 0]);
    bins.add(1.9, 8, [0.2, 1, 1, 1]);
    bins.add(-0.25, 8, [1, 1, 0.4]);
    expect([...bins.amp].map((v) => Math.round(v * 10) / 10)).toEqual([0.4, 0.7, 0.5, 0.9]);
  });

  it("interleaved channels are read one at a time into the same slices", () => {
    const bins = new PeakBins(1, 2);
    const stereo = [0.1, 0.8, 0.2, 0, 0.3, 0, 0.1, 0.6];
    bins.add(0, 4, stereo, 2, 0);
    expect([...bins.amp].map((v) => Math.round(v * 10) / 10)).toEqual([0.2, 0.3]);
    bins.add(0, 4, stereo, 2, 1);
    expect([...bins.amp].map((v) => Math.round(v * 10) / 10)).toEqual([0.8, 0.6]);
  });

  it("the drawing is scaled to nearly the loudest slice: one click does not flatten the rest, and near-silence is not blown up", () => {
    const amp = new Float32Array(1000).fill(0.2);
    amp[500] = 1;
    expect(fullScale(amp)).toBeCloseTo(0.2, 5);
    expect(fullScale(new Float32Array(1000).fill(0.001))).toBe(0.05);
    const bars = barHeights(amp, 10, fullScale(amp));
    expect([...bars].every((h) => Math.abs(h - 1) < 1e-6)).toBe(true);
    const quiet = barHeights(new Float32Array([0, 0.1, 0.2, 0.4]), 2, 0.4);
    expect([...quiet].map((v) => Math.round(v * 100) / 100)).toEqual([0.25, 1]);
  });

  it("a sound track with nothing to hear counts as silent; one audible slice does not", () => {
    expect(isSilent(new Float32Array(100))).toBe(true);
    expect(isSilent(new Float32Array(100).fill(0.002))).toBe(true);
    const amp = new Float32Array(100);
    amp[60] = 0.02;
    expect(isSilent(amp)).toBe(false);
  });
});
