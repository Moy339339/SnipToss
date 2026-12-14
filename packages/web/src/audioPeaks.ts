// The waveform of an item's sound: read once per file while the app is open, and handed to whoever draws it as it fills in.
// Three ways, by what the file is:
// - MP4 / MOV / M4A: the sound track's packets are found through the moov (audioTrack.ts), read by Range and decoded with WebCodecs.
//   Only the sound is read, so an hour-long screen recording of several GB costs a few seconds and no memory to speak of;
// - WAV: the samples are read as they are, in pieces;
// - anything else the browser plays (MP3, FLAC, Ogg, WebM, MKV …): the whole file is decoded at once, so only up to WHOLE_FILE_LIMIT.
// A file without sound, or one that cannot be read this way, has no waveform: the player then shows its plain bar.

import { audioTrackOfMoov, isSilent, PeakBins, wavInfo, type AudioTrack, type WavInfo } from "./audioTrack";
import { logError } from "./host";
import { rangeReader, readMoov, type ReadRange } from "./videoHeader";

export interface Peaks {
  /** The largest absolute sample (0–1) in each of equal slices of the duration (PeakBins) */
  amp: Float32Array;
  duration: number;
  /** How much of the sound has been read so far, 0–1: the slices beyond it are still empty */
  read: number;
}

/** null = this file has no sound to draw; undefined = not known yet */
type Listener = (peaks: Peaks | null) => void;

/** A file decoded as a whole is held in memory compressed and then as samples: beyond this it gets no waveform */
const WHOLE_FILE_LIMIT = 200 * 1024 * 1024;
/** Packets are read in pieces of about this many bytes; ones this far apart or less (picture data in between) are read through in one request */
const PIECE = 2 * 1024 * 1024;
const GAP = 128 * 1024;
/** Decoding the whole file resamples to this rate: enough for the outline, and an hour of stereo stays under 250 MB while it lasts */
const WHOLE_FILE_RATE = 8000;

interface Entry {
  peaks?: Peaks | null;
  listeners: Set<Listener>;
  abort: AbortController;
}

/** By URL (it carries the file's modification time, so a file that changed is read again). The last few stay, so going back to an item is instant */
const cache = new Map<string, Entry>();
const KEEP = 12;

/**
 * Follow the waveform of the item at `url` (`size` = the file's size in bytes): the listener is called with what is known now, if anything,
 * and again as more is read. Returns the function that stops following; reading stops when nobody follows any more and it had not finished
 */
export function watchPeaks(url: string, size: number, listener: Listener): () => void {
  let entry = cache.get(url);
  if (!entry) {
    entry = { listeners: new Set(), abort: new AbortController() };
    cache.set(url, entry);
    for (const [key, old] of cache) {
      if (cache.size <= KEEP) break;
      if (key !== url && old.listeners.size === 0) cache.delete(key);
    }
    const mine = entry;
    const tell = (read: Peaks | null) => {
      // Nothing audible so far: not shown while reading (the plain bar stays), and no waveform at all if that is the whole file
      const silent = !!read && isSilent(read.amp);
      if (silent && read!.read < 1) return;
      const peaks = silent ? null : read;
      mine.peaks = peaks;
      for (const l of mine.listeners) l(peaks);
    };
    void load(url, size, tell, mine.abort.signal).then(
      (peaks) => tell(peaks),
      (e: unknown) => {
        if (mine.abort.signal.aborted) return;
        logError("Reading the waveform", e, "warn");
        tell(null);
      },
    );
  } else {
    // Moved to the end: the most recently used are the ones kept
    cache.delete(url);
    cache.set(url, entry);
  }
  entry.listeners.add(listener);
  if (entry.peaks !== undefined) listener(entry.peaks);
  const followed = entry;
  return () => {
    followed.listeners.delete(listener);
    if (followed.listeners.size === 0 && (followed.peaks === undefined || (followed.peaks && followed.peaks.read < 1))) {
      followed.abort.abort();
      if (cache.get(url) === followed) cache.delete(url);
    }
  };
}

async function load(url: string, size: number, tell: (p: Peaks) => void, signal: AbortSignal): Promise<Peaks | null> {
  const read = rangeReader(url, signal);
  const head = await read(0, 64 * 1024);
  const wav = wavInfo(head);
  if (wav) return fromWav(read, wav, size, tell, signal);
  // An MP4 starts with a box: four bytes of length, then its type
  const first = String.fromCharCode(...head.subarray(4, 8));
  if (["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot"].includes(first)) {
    const moov = await readMoov(read);
    const track = moov && audioTrackOfMoov(moov);
    if (track === "none") return null;
    if (track && track.duration > 0) {
      const peaks = await fromPackets(read, track, tell, signal);
      if (peaks !== undefined) return peaks;
    }
  }
  return size <= WHOLE_FILE_LIMIT ? fromWholeFile(url, signal) : null;
}

/** Reports progress no more often than this (each report redraws the waveform) */
const REPORT_MS = 120;

function reporter(bins: PeakBins, tell: (p: Peaks) => void) {
  let last = 0;
  return (read: number, force = false) => {
    const now = performance.now();
    if (!force && now - last < REPORT_MS) return;
    last = now;
    tell({ amp: bins.amp, duration: bins.duration, read });
  };
}

/** WebCodecs: none where the browser has no AudioDecoder or does not decode this codec (the caller falls back to decoding the whole file) */
async function fromPackets(read: ReadRange, track: AudioTrack, tell: (p: Peaks) => void, signal: AbortSignal): Promise<Peaks | undefined> {
  if (typeof AudioDecoder === "undefined") return undefined;
  const config: AudioDecoderConfig = {
    codec: track.codec,
    sampleRate: track.sampleRate,
    numberOfChannels: track.channels,
    description: track.description,
  };
  try {
    if (!(await AudioDecoder.isConfigSupported(config)).supported) return undefined;
  } catch {
    return undefined;
  }
  const bins = new PeakBins(track.duration);
  const report = reporter(bins, tell);
  const state: { failed?: unknown } = {};
  let plane = new Float32Array(0);
  let decoded = 0;
  const decoder = new AudioDecoder({
    output: (frame) => {
      try {
        // Every channel goes into the same slices: the drawing is of the loudest of them
        for (let c = 0; c < frame.numberOfChannels; c++) {
          if (plane.length < frame.numberOfFrames) plane = new Float32Array(frame.numberOfFrames);
          frame.copyTo(plane, { planeIndex: c, format: "f32-planar" });
          bins.add(frame.timestamp / 1e6, frame.sampleRate, plane.subarray(0, frame.numberOfFrames));
        }
        decoded = Math.max(decoded, frame.timestamp / 1e6);
      } catch (e) {
        state.failed ??= e;
      } finally {
        frame.close();
      }
    },
    error: (e) => {
      state.failed ??= e;
    },
  });
  try {
    decoder.configure(config);
    const { offset, size, time } = track.packets;
    const count = offset.length;
    for (let i = 0; i < count && !state.failed;) {
      // One request for a run of packets: up to PIECE bytes, reading through small gaps
      let j = i + 1;
      while (
        j < count &&
        offset[j] >= offset[j - 1] &&
        offset[j] - (offset[j - 1] + size[j - 1]) <= GAP &&
        offset[j] + size[j] - offset[i] <= PIECE
      )
        j++;
      const base = offset[i];
      const bytes = await read(base, offset[j - 1] + size[j - 1]);
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      for (let k = i; k < j; k++) {
        const data = bytes.subarray(offset[k] - base, offset[k] - base + size[k]);
        if (data.length < size[k]) break; // the file ends before its tables say
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: Math.round(time[k] * 1e6), data }));
      }
      // The decoder works through its queue between requests; wait when it falls far behind, so the queue does not hold the whole file
      while (decoder.decodeQueueSize > 512 && !state.failed) await new Promise((r) => setTimeout(r, 4));
      i = j;
      report(Math.min(0.999, decoded / track.duration));
    }
    if (!state.failed) await decoder.flush();
  } catch (e) {
    if (signal.aborted) throw e;
    state.failed ??= e;
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
  if (state.failed) {
    // Nothing came out at all: another way may still read it. Partly decoded (a damaged file): what there is is the waveform
    if (decoded === 0) return undefined;
    logError("Decoding the sound track", state.failed, "warn");
  }
  return { amp: bins.amp, duration: bins.duration, read: 1 };
}

async function fromWav(
  read: ReadRange,
  wav: WavInfo,
  fileSize: number,
  tell: (p: Peaks) => void,
  signal: AbortSignal,
): Promise<Peaks | null> {
  const frame = wav.bytes * wav.channels;
  const total = Math.floor(Math.min(wav.dataSize, Math.max(0, fileSize - wav.dataStart)) / frame);
  if (!total) return null;
  const bins = new PeakBins(total / wav.sampleRate);
  const report = reporter(bins, tell);
  const pieceFrames = Math.max(1, Math.floor(PIECE / frame));
  let values = new Float32Array(0);
  for (let at = 0; at < total; at += pieceFrames) {
    const frames = Math.min(pieceFrames, total - at);
    const bytes = await read(wav.dataStart + at * frame, wav.dataStart + (at + frames) * frame);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const got = Math.floor(bytes.length / wav.bytes);
    if (values.length < got) values = new Float32Array(got);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < got; i++) values[i] = sampleAt(view, i * wav.bytes, wav);
    for (let c = 0; c < wav.channels; c++) bins.add(at / wav.sampleRate, wav.sampleRate, values.subarray(0, got), wav.channels, c);
    report(Math.min(0.999, (at + frames) / total));
    if (got < frames * wav.channels) break;
  }
  return { amp: bins.amp, duration: bins.duration, read: 1 };
}

/** One PCM sample as −1 to 1: 8-bit is unsigned, wider integers are signed little-endian, floats are stored as they are */
function sampleAt(view: DataView, at: number, wav: WavInfo): number {
  if (wav.float) return wav.bytes === 8 ? view.getFloat64(at, true) : view.getFloat32(at, true);
  switch (wav.bytes) {
    case 1:
      return (view.getUint8(at) - 128) / 128;
    case 2:
      return view.getInt16(at, true) / 32768;
    case 3:
      return ((view.getInt8(at + 2) << 16) | view.getUint16(at, true)) / 8388608;
    default:
      return view.getInt32(at + wav.bytes - 4, true) / 2147483648;
  }
}

/** The browser decodes the whole file (Web Audio). A file it cannot decode, or one without sound, has no waveform */
async function fromWholeFile(url: string, signal: AbortSignal): Promise<Peaks | null> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const file = await res.arrayBuffer();
  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(1, 1, WHOLE_FILE_RATE).decodeAudioData(file);
  } catch {
    return null;
  }
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  if (!(audio.duration > 0)) return null;
  const bins = new PeakBins(audio.duration);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    // In pieces, so a long file does not hold the UI for the whole pass
    for (let at = 0; at < data.length; at += 1 << 20) {
      bins.add(at / audio.sampleRate, audio.sampleRate, data.subarray(at, at + (1 << 20)));
      await new Promise((r) => setTimeout(r));
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    }
  }
  return { amp: bins.amp, duration: bins.duration, read: 1 };
}
