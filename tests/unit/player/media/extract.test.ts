// Sound.extract's counting, as adl counts (the player's sound-extract case
// has the rest).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nativeMemory } from "@swf2es/native/memory";
import { prepareMp3 } from "../../../../packages/native/dist/mp3/index.js";
import {
  extractSamples,
  mp3Source,
  mp3StreamSource,
} from "../../../../packages/player/dist/media/extract.js";

const ramp = (n: number) => Float32Array.from({ length: n }, (_, i) => i);

test("a sound under 44.1 kHz holds each sample, whole ones only, and counts its own at its end", () => {
  const source = { rate: 11025, channels: [ramp(50)], skip: 0, whole: true };
  const first = extractSamples(source, 0, 10);
  assert.deepEqual([first.count, first.position], [8, 2]);
  assert.deepEqual([...first.samples.subarray(0, 10)], [0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  assert.equal(extractSamples(source, 2, 3).count, 0);

  // Past its end it gives what it has, and counts the samples it read.
  const last = extractSamples(source, 49, 100);
  assert.deepEqual([last.count, last.samples.length / 2, last.position], [1, 4, 50]);
  assert.equal(extractSamples(source, 50, 100).count, 0);
});

test("an MP3's samples come singly, after its skipped ones, in stereo from either channel count", () => {
  const source = {
    rate: 22050,
    channels: [ramp(10), ramp(10).map((v) => -v)],
    skip: 2,
    whole: false,
  };
  const some = extractSamples(source, 0, 3);
  assert.deepEqual([some.count, some.position], [3, 2]);
  assert.deepEqual([...some.samples], [2, -2, 2, -2, 3, -3]);
  assert.equal(extractSamples(source, 0, Number.NaN).count, 0);
  assert.equal(extractSamples(source, 0, 100).count, 8);
});

await prepareMp3();
const tone = new Uint8Array(
  readFileSync(new URL("../../../player/sounds/tone.mp3", import.meta.url)),
);

test("MP3 extraction is synchronous, untrimmed, and independent of prior decoders", () => {
  const first = mp3Source(tone);
  assert.ok(first);
  assert.equal(first.rate, 44100);
  assert.equal(first.channels.length, 2);
  assert.equal(first.channels[0].length, 12672);
  assert.ok(first.channels[0].some((value) => Math.abs(value) > 0.01));
  assert.deepEqual(mp3Source(tone), first);
  assert.equal(mp3Source(new TextEncoder().encode("not an MP3")), null);

  const mono = mp3Source(
    new Uint8Array(readFileSync(new URL("../../../player/sounds/tone22.mp3", import.meta.url))),
  );
  assert.ok(mono);
  assert.equal(mono.rate, 22050);
  assert.equal(mono.channels.length, 1);
  assert.equal(mono.channels[0].length, 6912);
});

test("tagged and incomplete MP3s keep whole frames, including a header frame", () => {
  const tagged = mp3Source(
    new Uint8Array(
      readFileSync(new URL("../../../player/sounds/tone-tagged.mp3", import.meta.url)),
    ),
  );
  assert.ok(tagged);
  assert.equal(tagged.channels[0].length, 13824);
  assert.ok(tagged.channels[0].subarray(0, 1152).every((value) => value === 0));
  assert.equal(mp3Source(tone.subarray(0, 1000))?.channels[0].length, 3456);
});

test("streaming MP3 extraction matches whole-file decoding across random seeks", () => {
  assert.equal(mp3StreamSource(new TextEncoder().encode("not an MP3")), null);

  const mono = new Uint8Array(
    readFileSync(new URL("../../../player/sounds/tone22.mp3", import.meta.url)),
  );
  const tagged = new Uint8Array(
    readFileSync(new URL("../../../player/sounds/tone-tagged.mp3", import.meta.url)),
  );
  // Repeat tone.mp3 8x (~88 frames > RING_FRAMES) so seeks cross inside and behind the ring.
  const longTone = new Uint8Array(tone.length * 8);
  for (let i = 0; i < 8; i++) {
    longTone.set(tone, i * tone.length);
  }

  let state = 0x517cc1b7;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };

  const inputs: [string, Uint8Array, number][] = [
    ["stereo44", tone, 0],
    ["stereo44-skip", tone, 529],
    ["mono22", mono, 0],
    ["mono22-skip", mono, 137],
    ["tagged", tagged, 0],
    ["long-stereo", longTone, 211],
  ];
  for (const vector of [
    "l3-he_32khz.bit",
    "l3-test45.bit",
    "M2L3_bitrate_16_all.bit",
    "M2L3_bitrate_22_all.bit",
  ]) {
    const url = new URL(`../../../../vendor/minimp3/vectors/${vector}`, import.meta.url);
    inputs.push([vector, new Uint8Array(readFileSync(url)), 0]);
  }

  for (const [label, bytes, skip] of inputs) {
    const whole = mp3Source(bytes);
    const streamed = mp3StreamSource(bytes);
    assert.ok(whole && streamed, label);
    whole.skip = skip;
    streamed.skip = skip;

    const total = whole.channels[0].length - skip;
    const checkExtract = (start: number, length: number, step: string) => {
      const a = extractSamples(streamed, start, length);
      const b = extractSamples(whole, start, length);
      assert.equal(a.position, b.position, `${label} ${step} position`);
      assert.equal(a.count, b.count, `${label} ${step} count`);
      assert.deepEqual(
        new Uint8Array(a.samples.buffer, a.samples.byteOffset, a.samples.byteLength),
        new Uint8Array(b.samples.buffer, b.samples.byteOffset, b.samples.byteLength),
        `${label} ${step} bytes`,
      );
    };

    // Sequential chunks, reverse chunks, random seeks, and edges.
    let pos = 0;
    while (pos < total) {
      const len = 1000 + (random() % 4096);
      checkExtract(pos, len, `seq@${pos}`);
      pos += Math.floor(len / 2);
    }

    for (let rev = Math.max(0, total - 2048); rev >= 0; rev -= 2048) {
      checkExtract(rev, 2048, `rev@${rev}`);
      if (rev === 0) {
        break;
      }
    }

    for (let i = 0; i < 120; i++) {
      const start = i % 10 === 0 ? total + (random() % 50) : random() % (total + 10);
      const length = i % 15 === 0 ? 0 : i % 17 === 0 ? Number.NaN : 1 + (random() % 20000);
      checkExtract(start, length, `rand#${i}(${start},${length})`);
    }
  }
});

test("streaming MP3 seeks reuse one decoder instance without growing nativeMemory", () => {
  const longTone = new Uint8Array(tone.length * 8);
  for (let i = 0; i < 8; i++) {
    longTone.set(tone, i * tone.length);
  }

  const streamed = mp3StreamSource(longTone);
  assert.ok(streamed);
  // First read instantiates the stream's single Mp3Decoder.
  extractSamples(streamed, 0, 64);
  const baseline = nativeMemory();

  let state = 0x12345678;
  for (let i = 0; i < 3000; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    // Jump across the whole track so most calls seek outside the 16-frame ring.
    const pos = state % (12672 * 8 - 128);
    extractSamples(streamed, pos, 64);
  }

  assert.equal(nativeMemory(), baseline);
});
