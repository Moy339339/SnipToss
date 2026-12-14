// Where the sound is in a file, without decoding it (pure parsing; audioPeaks.ts does the reading and decoding):
// - the sound track of an MP4 / MOV / M4A from its moov: what a decoder needs to be set up, and where each packet lies in the file,
//   so the sound of a video of any size can be read without reading the picture;
// - the header of a WAV, whose samples can be read as they are.

import { boxes, editOffset, text, u32 } from "./videoHeader";

export interface AudioTrack {
  /** The WebCodecs codec string: "mp4a.40.2" (AAC-LC), "mp4a.40.5" (HE-AAC) …, or "mp3" */
  codec: string;
  sampleRate: number;
  channels: number;
  /** AAC: the AudioSpecificConfig from the esds, which the decoder is configured with */
  description?: Uint8Array;
  /** Seconds */
  duration: number;
  /** The packets in the order they are stored: where each is in the file, how long it is, and its time in seconds on the item's timeline */
  packets: { offset: Float64Array; size: Uint32Array; time: Float64Array };
}

/** More packets than this are not read (AAC at 48 kHz has about 47 a second: this is over a hundred hours) */
const MAX_PACKETS = 20_000_000;

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/**
 * The contents of the moov → its first sound track that can be decoded.
 * "none" = the file has no sound track at all; undefined = it has one but not one this reads (another codec, a fragmented file whose
 * packets are not listed in the moov): the caller may still try to decode the file as a whole
 */
export function audioTrackOfMoov(moov: Uint8Array): AudioTrack | "none" | undefined {
  const mvhd = boxes(moov, "mvhd")[0];
  const movieScale = mvhd ? u32(mvhd, mvhd[0] === 1 ? 20 : 12) : 0;
  let any = false;
  for (const trak of boxes(moov, "trak")) {
    const mdia = boxes(trak, "mdia")[0];
    const hdlr = mdia && boxes(mdia, "hdlr")[0];
    if (!mdia || !hdlr || text(hdlr, 8, 4) !== "soun") continue;
    any = true;
    const mdhd = boxes(mdia, "mdhd")[0];
    const stbl = boxes(boxes(mdia, "minf")[0] ?? new Uint8Array(), "stbl")[0];
    if (!mdhd || !stbl) continue;
    const v1 = mdhd[0] === 1;
    const timescale = u32(mdhd, v1 ? 20 : 12);
    const units = v1 ? u32(mdhd, 24) * 2 ** 32 + u32(mdhd, 28) : u32(mdhd, 16);
    const format = formatOf(boxes(stbl, "stsd")[0]);
    if (!timescale || !format) continue;
    const edit = editOffset(boxes(boxes(trak, "edts")[0] ?? new Uint8Array(), "elst")[0], movieScale);
    const packets = packetsOf(stbl, timescale, edit);
    if (!packets) continue;
    return { ...format, duration: units / timescale, packets };
  }
  return any ? undefined : "none";
}

/** stsd → the codec of its first entry, when it is one the browser's decoder takes */
function formatOf(stsd: Uint8Array | undefined): Pick<AudioTrack, "codec" | "sampleRate" | "channels" | "description"> | undefined {
  if (!stsd || stsd.length < 16 + 28) return undefined;
  const size = Math.min(u32(stsd, 8), stsd.length - 8);
  const type = text(stsd, 12, 4);
  const entry = stsd.subarray(8, 8 + size);
  // The sample entry: 8 bytes of box header, 8 of sample entry, then the sound fields (20 bytes; QuickTime's version 1 and 2 add more)
  const version = (entry[16] << 8) | entry[17];
  const channels = (entry[24] << 8) | entry[25];
  const sampleRate = u32(entry, 32) >>> 16;
  const children = entry.subarray(36 + (version === 1 ? 16 : version === 2 ? 36 : 0));
  if (type === ".mp3") return sampleRate && channels ? { codec: "mp3", sampleRate, channels } : undefined;
  if (type !== "mp4a") return undefined;
  // QuickTime keeps the esds inside a wave box
  const esds = boxes(children, "esds")[0] ?? boxes(boxes(children, "wave")[0] ?? new Uint8Array(), "esds")[0];
  const config = esds && decoderConfig(esds);
  if (!config) return undefined;
  if (config.objectType === 0x6b || config.objectType === 0x69)
    return sampleRate && channels ? { codec: "mp3", sampleRate, channels } : undefined;
  // 0x40 = MPEG-4 audio, 0x66–0x68 = MPEG-2 AAC: both carry an AudioSpecificConfig
  if (config.objectType !== 0x40 && !(config.objectType >= 0x66 && config.objectType <= 0x68)) return undefined;
  const asc = config.specific && audioSpecificConfig(config.specific);
  if (!asc) return undefined;
  return { codec: `mp4a.40.${asc.objectType}`, sampleRate: asc.sampleRate, channels: asc.channels, description: config.specific };
}

/** esds → the object type of the DecoderConfigDescriptor and the bytes of its DecoderSpecificInfo */
function decoderConfig(esds: Uint8Array): { objectType: number; specific?: Uint8Array } | undefined {
  /** A descriptor at `at`: its tag, where its contents start and end (the length is 1–4 bytes of 7 bits each) */
  const descriptor = (at: number) => {
    if (at >= esds.length) return undefined;
    const tag = esds[at++];
    let length = 0;
    for (let n = 0; n < 4 && at < esds.length; n++) {
      const b = esds[at++];
      length = (length << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return { tag, start: at, end: Math.min(esds.length, at + length) };
  };
  const es = descriptor(4); // after version and flags
  if (!es || es.tag !== 0x03) return undefined;
  // ES_ID, then flags that say which optional fields follow
  let at = es.start + 3;
  const flags = esds[es.start + 2];
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + esds[at];
  if (flags & 0x20) at += 2;
  const dec = descriptor(at);
  if (!dec || dec.tag !== 0x04 || dec.start + 13 > esds.length) return undefined;
  const info = descriptor(dec.start + 13);
  return {
    objectType: esds[dec.start],
    specific: info && info.tag === 0x05 && info.end > info.start ? esds.slice(info.start, info.end) : undefined,
  };
}

/** The start of an AudioSpecificConfig: audio object type, sample rate, channels */
export function audioSpecificConfig(b: Uint8Array): { objectType: number; sampleRate: number; channels: number } | undefined {
  let bit = 0;
  const bits = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, bit++) v = (v << 1) | (((b[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
    return v;
  };
  let objectType = bits(5);
  if (objectType === 31) objectType = 32 + bits(6);
  const rateIndex = bits(4);
  const sampleRate = rateIndex === 15 ? bits(24) : SAMPLE_RATES[rateIndex];
  const channelConfig = bits(4);
  const channels = channelConfig === 7 ? 8 : channelConfig;
  if (!objectType || !sampleRate || !channels || bit > b.length * 8) return undefined;
  return { objectType, sampleRate, channels };
}

/** The sample tables → every packet's place in the file and its time. None when the tables are empty (a fragmented file) or do not agree */
function packetsOf(stbl: Uint8Array, timescale: number, edit: { shift: number; delay: number }): AudioTrack["packets"] | undefined {
  const stsz = boxes(stbl, "stsz")[0];
  const stsc = boxes(stbl, "stsc")[0];
  const stts = boxes(stbl, "stts")[0];
  const stco = boxes(stbl, "stco")[0];
  const co64 = boxes(stbl, "co64")[0];
  const chunks = stco ?? co64;
  if (!stsz || !stsc || !stts || !chunks || stsz.length < 12) return undefined;
  const fixedSize = u32(stsz, 4);
  const count = u32(stsz, 8);
  if (!count || count > MAX_PACKETS || (!fixedSize && stsz.length < 12 + count * 4)) return undefined;
  const chunkCount = Math.min(u32(chunks, 4), (chunks.length - 8) / (stco ? 4 : 8));
  const chunkOffset = (i: number) => (stco ? u32(chunks, 8 + i * 4) : u32(chunks, 8 + i * 8) * 2 ** 32 + u32(chunks, 12 + i * 8));
  const runs = Math.min(u32(stsc, 4), (stsc.length - 8) / 12);
  const sttsCount = Math.min(u32(stts, 4), (stts.length - 8) / 8);
  if (!chunkCount || !runs || !sttsCount) return undefined;

  const offset = new Float64Array(count);
  const size = new Uint32Array(count);
  const time = new Float64Array(count);
  // Durations: "this many packets, each this long"
  let sttsAt = 0;
  let sttsLeft = u32(stts, 8);
  let dts = 0;
  let n = 0;
  for (let run = 0; run < runs && n < count; run++) {
    // A run says how many packets each chunk holds, from its first chunk (1-based) up to the next run's first chunk
    const first = u32(stsc, 8 + run * 12) - 1;
    const perChunk = u32(stsc, 12 + run * 12);
    const until = run + 1 < runs ? u32(stsc, 8 + (run + 1) * 12) - 1 : chunkCount;
    for (let chunk = first; chunk < Math.min(until, chunkCount) && n < count; chunk++) {
      let at = chunkOffset(chunk);
      for (let i = 0; i < perChunk && n < count; i++, n++) {
        const bytes = fixedSize || u32(stsz, 12 + n * 4);
        offset[n] = at;
        size[n] = bytes;
        time[n] = (dts - edit.shift) / timescale + edit.delay;
        at += bytes;
        while (sttsLeft === 0 && sttsAt + 1 < sttsCount) sttsLeft = u32(stts, 8 + ++sttsAt * 8);
        dts += u32(stts, 12 + sttsAt * 8);
        if (sttsLeft > 0) sttsLeft--;
      }
    }
  }
  if (n < count) return undefined;
  return { offset, size, time };
}

export interface WavInfo {
  /** Where the samples start in the file, and how many bytes of them there are (Infinity = to the end of the file) */
  dataStart: number;
  dataSize: number;
  sampleRate: number;
  channels: number;
  /** Bytes for one sample of one channel */
  bytes: number;
  float: boolean;
}

/** The beginning of a WAV file (its chunks up to the samples) → how the samples are stored. None when it is not PCM or the header is not all there */
export function wavInfo(head: Uint8Array): WavInfo | undefined {
  if (head.length < 12 || text(head, 0, 4) !== "RIFF" || text(head, 8, 4) !== "WAVE") return undefined;
  const le16 = (at: number) => head[at] | (head[at + 1] << 8);
  const le32 = (at: number) => (head[at] | (head[at + 1] << 8) | (head[at + 2] << 16) | (head[at + 3] << 24)) >>> 0;
  let format: Omit<WavInfo, "dataStart" | "dataSize"> | undefined;
  for (let at = 12; at + 8 <= head.length;) {
    const id = text(head, at, 4);
    const length = le32(at + 4);
    if (id === "fmt " && at + 24 <= head.length) {
      let tag = le16(at + 8);
      const bits = le16(at + 22);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format
      if (tag === 0xfffe && at + 34 <= head.length) tag = le16(at + 32);
      if ((tag !== 1 && tag !== 3) || bits % 8 || bits < 8 || bits > 64) return undefined;
      format = { sampleRate: le32(at + 12), channels: le16(at + 10), bytes: bits / 8, float: tag === 3 };
    } else if (id === "data") {
      if (!format || !format.sampleRate || !format.channels) return undefined;
      // 0 and 0xFFFFFFFF are written by programs that streamed the file out and never went back to fill in the length
      return { ...format, dataStart: at + 8, dataSize: length === 0 || length === 0xffffffff ? Infinity : length };
    }
    at += 8 + length + (length & 1);
  }
  return undefined;
}

/**
 * How loud an item is over time, for drawing: `amp[i]` is the largest absolute sample (0–1) in the i-th of equal slices of its duration.
 * Filled in as the sound is read, so a long file's waveform grows from the left
 */
export class PeakBins {
  readonly amp: Float32Array;

  constructor(
    readonly duration: number,
    // Fine enough to zoom in on: a hundred slices a second, and no fewer than fill a wide screen at full length
    count = Math.min(524288, Math.max(4096, Math.ceil(duration * 100) || 0)),
  ) {
    this.amp = new Float32Array(count);
  }

  /** Samples of one channel (−1 to 1) starting at `start` seconds, `rate` of them a second; `step` reads every step-th value (interleaved channels) */
  add(start: number, rate: number, samples: ArrayLike<number>, step = 1, from = 0) {
    const { amp, duration } = this;
    if (!(duration > 0) || !(rate > 0)) return;
    const perSample = amp.length / (duration * rate);
    let at = (start / duration) * amp.length;
    for (let i = from; i < samples.length; i += step, at += perSample) {
      if (at < 0) continue;
      const bin = at | 0;
      if (bin >= amp.length) break;
      const v = samples[i];
      const a = v < 0 ? -v : v;
      if (a > amp[bin]) amp[bin] = a;
    }
  }
}

/**
 * Nothing to hear anywhere in what has been read (under about −50 dB of full scale): a sound track that is there but empty, as many
 * generated videos have. It is treated as no sound: a row of empty bars says less than the plain bar
 */
export function isSilent(amp: Float32Array): boolean {
  for (const a of amp) if (a > 0.003) return false;
  return true;
}

/**
 * The level the drawing is scaled to: nearly the loudest slice (the 99.5th percentile, so one click doesn't flatten everything else),
 * and never below 0.05 (a file that is all but silent is drawn small, not blown up into noise)
 */
export function fullScale(amp: Float32Array): number {
  const sorted = Float32Array.from(amp).sort();
  return Math.max(0.05, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.995))] || 0);
}

/**
 * The bars for the part of the duration in view (`from`–`to`, 0–1), `count` of them across it. The bars sit on a grid fixed to the
 * sound, not to the view, so panning slides them along instead of making them flicker: `shift` is how far (in bars, 0–1) the first one
 * starts before the left edge, and there is one bar more than `count` to cover the right edge. Heights are 0–1 over `scale`, −1 for a
 * bar past the end of the sound
 */
export function barsInView(
  amp: Float32Array,
  from: number,
  to: number,
  count: number,
  scale: number,
): { heights: Float32Array; shift: number } {
  const perBar = Math.max(((to - from) * amp.length) / count, 1e-9);
  const first = Math.floor((from * amp.length) / perBar);
  const heights = new Float32Array(count + 1);
  for (let i = 0; i <= count; i++) {
    const a = Math.floor((first + i) * perBar);
    const b = Math.max(a + 1, Math.floor((first + i + 1) * perBar));
    if (a >= amp.length) {
      heights[i] = -1;
      continue;
    }
    let peak = 0;
    for (let k = a; k < b && k < amp.length; k++) if (amp[k] > peak) peak = amp[k];
    heights[i] = Math.min(1, peak / scale);
  }
  return { heights, shift: (from * amp.length) / perBar - first };
}

/** The heights (0–1) of `count` bars drawn side by side over the whole duration: each bar is the loudest slice it covers, over `scale` (fullScale) */
export function barHeights(amp: Float32Array, count: number, scale: number): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i * amp.length) / count);
    const b = Math.max(a + 1, Math.floor(((i + 1) * amp.length) / count));
    let peak = 0;
    for (let k = a; k < b && k < amp.length; k++) if (amp[k] > peak) peak = amp[k];
    out[i] = Math.min(1, peak / scale);
  }
  return out;
}
