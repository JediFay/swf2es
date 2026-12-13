// Sound.extract's samples: a sound's own, at its own rate, given out at
// 44.1 kHz in stereo, each sample held for as many as its rate falls short,
// as adl gives them (the sound-extract case). Where extract is in a sound,
// and where a script tells it to start, count the sound's own samples, not
// those it writes. Ruffle's extract writes zeros (sound.rs's extract is a
// stub).
import type { Sound } from "@swf2es/format";
import { decodeAdpcm, NellymoserDecoder } from "@swf2es/native/audio";
import { Mp3Decoder, mp3Available } from "@swf2es/native/mp3";
import { type Mp3Frames, mp3Frames } from "./mp3.js";

export const EXTRACT_RATE = 44100;

/** Frames kept in a streaming MP3 decoder's ring buffer (~0.42 s at 44.1 kHz, ~144 KB stereo). */
const RING_FRAMES = 16;
const RING_MASK = RING_FRAMES - 1;
/** Maximum MPEG Layer III bit-reservoir reach (511 bytes MPEG-1, 255 bytes MPEG-2/2.5). */
const MAX_BIT_RESERVOIR = 511;

/**
 * Main-data bytes carried by one MP3 frame (excluding header, optional CRC,
 * and Layer III side information), used to bound bit-reservoir priming.
 */
function frameMainDataBytes(bytes: Uint8Array, start: number, end: number): number {
  const length = end - start;
  if (length < 4) {
    return 0;
  }

  const b1 = bytes[start + 1];
  const b3 = bytes[start + 3];
  const mpeg1 = (b1 & 0x18) === 0x18;
  const layer = (b1 >> 1) & 3;
  const crc = (b1 & 0x01) === 0 ? 2 : 0;
  const mono = b3 >> 6 === 3;
  const sideInfo = layer === 1 ? (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17) : 0;
  return Math.max(0, length - 4 - crc - sideInfo);
}

/** On-demand frame decoder attached to a streaming ExtractSource. */
export interface FrameStream {
  readonly rate: number;
  readonly channels: number;
  readonly samplesPerFrame: number;
  readonly frameCount: number;
  readonly samples: number;
  frame(index: number): Float32Array;
}

/**
 * Decodes whole MP3 frames on demand, keeping only a small ring of recently
 * decoded frames in memory. Seeks outside the ring prime a fresh decoder from
 * just enough preceding frames to fill the bit reservoir plus MDCT/QMF overlap
 * so output stays byte-identical to a full decode without re-decoding from 0.
 */
class Mp3Stream implements FrameStream {
  readonly rate: number;
  readonly channels: number;
  readonly samplesPerFrame: number;
  readonly frameCount: number;
  readonly samples: number;
  private readonly bytes: Uint8Array;
  private readonly whole: number[];
  private decoder: Mp3Decoder | null = null;
  /** Index of the last frame fed through `decoder`, or -1 before any frame is decoded. */
  private decodedFrame = -1;
  /** Oldest frame index currently valid in `ring`. */
  private ringStart = 0;
  private readonly ring: (Float32Array | null)[] = new Array(RING_FRAMES).fill(null);

  constructor(bytes: Uint8Array, mp3: Mp3Frames) {
    this.bytes = bytes;
    this.whole = mp3.whole;
    this.rate = mp3.rate;
    this.channels = mp3.channels;
    this.samplesPerFrame = mp3.samplesPerFrame;
    this.frameCount = mp3.whole.length / 2;
    this.samples = this.frameCount * mp3.samplesPerFrame;
  }

  /** Interleaved PCM for frame `index`, decoding on demand with reservoir priming on seeks. */
  frame(index: number): Float32Array {
    if (index >= this.ringStart && index <= this.decodedFrame) {
      return this.ring[index & RING_MASK] as Float32Array;
    }

    let keepFrom: number;
    if (this.decoder && index > this.decodedFrame) {
      const start = this.primeStart(index);
      if (start <= this.decodedFrame + 1) {
        // Sequential or short forward step: continue from the current decoder state.
        keepFrom = Math.max(this.ringStart, index - RING_MASK);
      } else {
        // Large forward jump: reset the decoder and prime close to `index` rather than the gap.
        this.freshDecoder();
        this.decodedFrame = start - 1;
        this.ringStart = index;
        keepFrom = index;
      }
    } else {
      // Backward seek or first read. When stepping backwards just behind the ring, fill the
      // lower half of the ring so reverse reads amortise priming across multiple chunks.
      const fillFrom =
        this.decoder && index < this.ringStart && this.ringStart - index <= RING_FRAMES
          ? Math.max(0, index - (RING_FRAMES >> 1))
          : index;
      const start = this.primeStart(fillFrom);
      this.freshDecoder();
      this.decodedFrame = start - 1;
      this.ringStart = fillFrom;
      keepFrom = fillFrom;
    }

    const decoder = this.decoder as Mp3Decoder;
    for (let f = this.decodedFrame + 1; f <= index; f++) {
      const k = f * 2;
      const count = decoder.read(this.bytes.subarray(this.whole[k], this.whole[k + 1]));
      if (f >= keepFrom) {
        const slot = this.slotOf(f);
        if (decoder.channels === this.channels && decoder.rate === this.rate) {
          const take = Math.min(count, this.samplesPerFrame);
          const values = take * this.channels;
          if (values > 0) {
            slot.set(decoder.pcm.subarray(0, values));
          }

          if (values < slot.length) {
            slot.fill(0, values);
          }
        } else {
          slot.fill(0);
        }
      }
    }

    this.decodedFrame = index;
    this.ringStart = Math.max(this.ringStart, keepFrom);
    return this.ring[index & RING_MASK] as Float32Array;
  }

  /**
   * Earliest frame to feed a fresh decoder so frame `target` has exact bit
   * reservoir, MDCT overlap, and QMF synthesis state. Two preceding frames
   * flush MDCT overlap and QMF state even for single-granule MPEG-2/2.5 and
   * Layer I/II frames; earlier frames accumulate at least MAX_BIT_RESERVOIR
   * main-data bytes before those overlap frames.
   */
  private primeStart(target: number): number {
    let p = target - 2;
    if (p <= 0) {
      return 0;
    }

    let reservoir = 0;
    while (p > 0 && reservoir < MAX_BIT_RESERVOIR) {
      p--;
      const k = p * 2;
      reservoir += frameMainDataBytes(this.bytes, this.whole[k], this.whole[k + 1]);
    }

    return p;
  }

  private freshDecoder(): Mp3Decoder {
    if (this.decoder) {
      this.decoder.reset();
    } else {
      this.decoder = new Mp3Decoder();
    }

    return this.decoder;
  }

  private slotOf(index: number): Float32Array {
    const at = index & RING_MASK;
    let slot = this.ring[at];
    if (!slot) {
      slot = new Float32Array(this.samplesPerFrame * this.channels);
      this.ring[at] = slot;
    }

    return slot;
  }
}

/** A sound's samples to extract from. */
export interface ExtractSource {
  rate: number;
  /** One channel, which extract writes to both, or two; empty when `stream` decodes on demand. */
  channels: Float32Array[];
  /** On-demand MP3 frame decoder; when present, `extractSamples` reads frames from it. */
  stream?: FrameStream;
  /** Samples at the start that extract never reaches: an MP3 DefineSound's seekSamples. */
  skip: number;
  /**
   * Whether it writes whole samples of its own only, as adl does for a
   * sound uncompressed or ADPCM in the SWF: a length short of one writes
   * none.
   */
  whole: boolean;
  /** Where a script may start it, short of its end: an ADPCM sound's samples, not the silence after them. */
  starts?: number;
  /** Where a start lands, for a sound whose seeking adl gets wrong. */
  seek?: (start: number) => number;
}

/**
 * Streaming MP3 extract source: scans frame headers only and decodes frames
 * sequentially as `extractSamples` requests them.
 */
export function mp3StreamSource(
  bytes: Uint8Array,
  parsed?: Mp3Frames | null,
): ExtractSource | null {
  const mp3 = parsed ?? mp3Frames(bytes);
  if (!mp3?.whole.length || !mp3Available()) {
    return null;
  }

  return {
    rate: mp3.rate,
    channels: [],
    stream: new Mp3Stream(bytes, mp3),
    skip: 0,
    whole: false,
  };
}

/**
 * Whole MP3 frames, including a header frame's silence, without gapless
 * trimming. None where the engine could not compile the decoder: extract
 * then writes nothing, as Flash does for a sound it cannot decode.
 */
export function mp3Source(bytes: Uint8Array): ExtractSource | null {
  const mp3 = mp3Frames(bytes);
  if (!mp3?.whole.length || !mp3Available()) {
    return null;
  }

  const frames = (mp3.whole.length / 2) * mp3.samplesPerFrame;
  const channels = Array.from({ length: mp3.channels }, () => new Float32Array(frames));
  const decoder = new Mp3Decoder();
  let at = 0;
  for (let k = 0; k < mp3.whole.length; k += 2) {
    const count = decoder.read(bytes.subarray(mp3.whole[k], mp3.whole[k + 1]));
    if (decoder.channels === mp3.channels && decoder.rate === mp3.rate) {
      const take = Math.min(count, mp3.samplesPerFrame);
      for (let i = 0; i < take; i++) {
        for (let c = 0; c < mp3.channels; c++) {
          channels[c][at + i] = decoder.pcm[i * mp3.channels + c];
        }
      }
    }

    at += mp3.samplesPerFrame;
  }

  return { rate: mp3.rate, channels, skip: 0, whole: false };
}

/** An uncompressed, ADPCM or Nellymoser DefineSound's samples to extract, or null for another format. */
export function embeddedSource(sound: Sound): ExtractSource | null {
  const n = sound.channels;
  const source = { rate: sound.sampleRate, skip: 0, whole: true };
  if (sound.format === 1) {
    return { ...source, ...adpcmSource(sound.data, n) };
  }

  // Mono, at the rate its flags give, as adl extracts it, formats 4 and 5
  // too, which play at 16 and 8 kHz (audio.ts). adl's own extract of it is
  // erratic past 4096 samples a call and near the sound's end
  // (scripts/SoundExtractNellymoser.as): those are not copied.
  if (sound.format === 4 || sound.format === 5 || sound.format === 6) {
    const samples = new NellymoserDecoder().decode(sound.data);
    return {
      ...source,
      channels: [samples.subarray(0, Math.min(samples.length, sound.sampleCount))],
    };
  }

  if (sound.format !== 0 && sound.format !== 3) {
    return null;
  }

  const view = new DataView(sound.data.buffer, sound.data.byteOffset, sound.data.byteLength);
  const size = sound.sampleSize / 8;
  const frames = Math.min(sound.sampleCount, Math.floor(sound.data.byteLength / (size * n)));
  return {
    ...source,
    channels: deinterleave(frames, n, (i) =>
      size === 1 ? (view.getUint8(i) - 128) / 128 : view.getInt16(i * 2, true) / 32768,
    ),
  };
}

/** Samples adl decodes in blocks of 2048, the last run on past the data as if its bits went on as zeros. */
const ADPCM_BLOCK = 2048;

/** Samples a packet: its header's and 4095 codes'. */
const ADPCM_PACKET = 4096;

/**
 * An ADPCM sound's samples as adl extracts them: blocks of samples, the
 * last running on as if the data's bits went on as zeros (where adl reads
 * on into whatever follows the data), though a script may start only
 * within the data. A start's packet's offset in bits is reckoned in 32
 * bits: where that wraps negative, adl starts from the first packet, as
 * far into it as the start is into its own.
 */
function adpcmSource(
  data: Uint8Array,
  n: 1 | 2,
): Pick<ExtractSource, "channels" | "starts" | "seek"> {
  const frames = decodeAdpcm(data, n).length / n;
  const padded = (Math.floor(frames / ADPCM_BLOCK) + 1) * ADPCM_BLOCK;
  const bits = data.length ? (data[0] >> 6) + 2 : 4;
  const more = new Uint8Array(data.length + Math.ceil(((padded - frames) * bits * n) / 8) + 8 * n);
  more.set(data);
  const samples = decodeAdpcm(more, n);
  const packetBits = 22 * n + (ADPCM_PACKET - 1) * bits * n;
  return {
    channels: deinterleave(padded, n, (i) => samples[i] / 32768),
    starts: frames,
    seek: (start) =>
      Math.imul(Math.floor(start / ADPCM_PACKET), packetBits) < 0 ? start % ADPCM_PACKET : start,
  };
}

function deinterleave(frames: number, n: number, at: (i: number) => number): Float32Array[] {
  const channels = Array.from({ length: n }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < n; c++) {
      channels[c][i] = at(i * n + c);
    }
  }

  return channels;
}

/** Samples at `rate` brought to 44.1 kHz as loadPCMFromByteArray does: each output sample the one it falls in. */
export function toExtractRate(channels: Float32Array[], rate: number): Float32Array[] {
  if (rate === EXTRACT_RATE) {
    return channels;
  }

  const frames = Math.floor((channels[0].length * EXTRACT_RATE) / rate);
  return channels.map((channel) => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      out[i] = channel[Math.floor((i * rate) / EXTRACT_RATE)];
    }

    return out;
  });
}

/**
 * Up to `length` samples from `position`, interleaved, and the position
 * after them. What extract returns is how many it wrote, but once the
 * sound runs out, how many of its own samples it read, as adl counts them.
 */
export function extractSamples(
  source: ExtractSource,
  position: number,
  length: number,
): { samples: Float32Array; position: number; count: number } {
  const stream = source.stream;
  const total = (stream ? stream.samples : source.channels[0].length) - source.skip;
  const ratio = EXTRACT_RATE / source.rate;
  const room = Math.max(0, total - position);
  const wanted = Math.floor(length);
  let written = wanted > 0 ? Math.min(wanted, Math.floor(room * ratio)) : 0;
  if (source.whole) {
    written = Math.floor(Math.floor(written / ratio) * ratio);
  }

  const read = Math.min(room, Math.ceil(written / ratio));
  const samples = new Float32Array(written * 2);
  if (stream) {
    const spf = stream.samplesPerFrame;
    const stereo = stream.channels === 2;
    let loadedFrame = -1;
    let frameData!: Float32Array;
    for (let i = 0; i < written; i++) {
      const at = source.skip + position + Math.floor(i / ratio);
      if (at < 0 || at >= stream.samples) {
        samples[i * 2] = Number.NaN;
        samples[i * 2 + 1] = Number.NaN;
        continue;
      }

      const f = Math.floor(at / spf);
      if (f !== loadedFrame) {
        frameData = stream.frame(f);
        loadedFrame = f;
      }

      const offset = at - f * spf;
      if (stereo) {
        samples[i * 2] = frameData[offset * 2];
        samples[i * 2 + 1] = frameData[offset * 2 + 1];
      } else {
        const v = frameData[offset];
        samples[i * 2] = v;
        samples[i * 2 + 1] = v;
      }
    }
  } else {
    const [left, right = left] = source.channels;
    for (let i = 0; i < written; i++) {
      const at = source.skip + position + Math.floor(i / ratio);
      samples[i * 2] = left[at];
      samples[i * 2 + 1] = right[at];
    }
  }

  const end = position + read >= total;
  return { samples, position: position + read, count: end ? read : written };
}
