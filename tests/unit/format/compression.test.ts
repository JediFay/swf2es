import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CompressedDataError,
  CompressedDataTooLargeError,
  decompressSwf,
  decompressSwfPrefix,
  deflateCompress,
  fileAttributes,
  lzmaByteArrayCompress,
  lzmaByteArrayUncompress,
  readSwfHeader,
  readZip,
  ZipError,
  zlibCompress,
  zlibUncompress,
} from "@swf2es/format";
import { zip } from "../../zip-writer.ts";

/** An uncompressed SWF: its 8-byte header, then `body`. */
function fws(body: Uint8Array, version = 10): Uint8Array {
  const swf = new Uint8Array(8 + body.length);
  swf.set([0x46, 0x57, 0x53, version]);
  new DataView(swf.buffer).setUint32(4, swf.length, true);
  swf.set(body, 8);
  return swf;
}

/** `swf` as CWS: its body a zlib stream. */
function cws(swf: Uint8Array): Uint8Array {
  const body = zlibCompress(swf.subarray(8));
  const out = new Uint8Array(8 + body.length);
  out.set(swf.subarray(0, 8));
  out[0] = 0x43;
  out.set(body, 8);
  return out;
}

/** `swf` as ZWS: after the header, the LZMA stream's length, its 5 property bytes, and the stream. */
function zws(swf: Uint8Array): Uint8Array {
  const lzma = lzmaByteArrayCompress(swf.subarray(8));
  const stream = lzma.subarray(13);
  const out = new Uint8Array(17 + stream.length);
  out.set(swf.subarray(0, 8));
  out[0] = 0x5a;
  new DataView(out.buffer).setUint32(8, stream.length, true);
  out.set(lzma.subarray(0, 5), 12);
  out.set(stream, 17);
  return out;
}

const body = new TextEncoder().encode("a small SWF body, ".repeat(40));

test("an FWS, a CWS and a ZWS SWF all read as the same uncompressed SWF", () => {
  const plain = fws(body);
  assert.equal(decompressSwf(plain), plain);
  for (const compressed of [cws(plain), zws(plain)]) {
    assert.ok(compressed.length < plain.length);
    const out = decompressSwf(compressed);
    assert.deepEqual(out, plain);
    assert.equal(readSwfHeader(out).compression, "none");
  }
});

test("a CWS whose stream holds more than its header says reads as far as the header", () => {
  // A game's packer left 204 bytes after its End tag inside the stream; Flash Player plays it.
  const plain = fws(body);
  const junk = new Uint8Array(204).fill(0x5a);
  const longer = new Uint8Array(plain.length + junk.length);
  longer.set(plain);
  longer.set(junk, plain.length);
  const compressed = cws(longer);
  new DataView(compressed.buffer).setUint32(4, plain.length, true);
  assert.deepEqual(decompressSwf(compressed), plain);
});

test("a SWF's start decompresses alone, as far as asked", () => {
  const plain = fws(body);
  for (const swf of [plain, cws(plain), zws(plain)]) {
    assert.deepEqual(decompressSwfPrefix(swf, 40), plain.subarray(0, 40));
    assert.deepEqual(decompressSwfPrefix(swf, 1 << 20), plain);
  }
});

test("FileAttributes reads from a SWF's start, compressed or not", () => {
  // A 1-bit rect (all zero), the rate, the count, then FileAttributes: AS3 and UseNetwork.
  const attributed = fws(new Uint8Array([0, 0, 24, 1, 0, 0x44, 0x11, 0x09, 0, 0, 0, 0x40, 0]));
  for (const swf of [attributed, cws(attributed), zws(attributed)]) {
    assert.equal(fileAttributes(swf), 0x09);
  }

  assert.equal(fileAttributes(fws(body)), 0);
});

test("neither a SWF nor its start trusts a header that names 4 GB", () => {
  // 30 bytes of ZWS whose header gives the file 4 GB and the dictionary 4 GB, and
  // whose LZMA stream, all zeros, decodes to zeros for as long as it is asked:
  // decompressed whole, it took 4.27 GB and 10.6 s.
  const bomb = new Uint8Array(30);
  bomb.set([
    0x5a, 0x57, 0x53, 10, 0xff, 0xff, 0xff, 0xff, 13, 0, 0, 0, 0x5d, 0xff, 0xff, 0xff, 0xff,
  ]);
  const start = performance.now();
  assert.throws(() => decompressSwf(bomb), CompressedDataError);
  const prefix = decompressSwfPrefix(bomb, 64);
  assert.ok(prefix.length <= 64);
  fileAttributes(bomb);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
});

/** Some 73 bytes of text, as xz wrote them with lc 2, lp 2 and pb 4: properties byte 200. */
const PROPERTIES_200 = Uint8Array.from(
  (
    "c800008000ffffffffffffffff00399dc8c32333afd03022ad2a9d4ab23cb281e7173980d279aa96f6d604393" +
    "87df25a361e6cad2824572838209183ffffe4050000"
  ).match(/../g) ?? [],
  (h) => Number.parseInt(h, 16),
);

test("LZMA of a properties byte past 127 decodes, and one past 224 is refused", () => {
  const text = "swf2es reads LZMA of every property: swf2es reads LZMA of every property.";
  const data = PROPERTIES_200.slice();
  data.set([text.length, 0, 0, 0, 0, 0, 0, 0], 5);
  assert.equal(new TextDecoder().decode(lzmaByteArrayUncompress(data)), text);

  for (const byte of [225, 255]) {
    const bad = data.slice();
    bad[0] = byte;
    assert.throws(() => lzmaByteArrayUncompress(bad), CompressedDataError);

    // As a SWF's body: a 40-byte ZWS whose properties lzma1 read as -1 ended the process.
    const swf = new Uint8Array(40);
    swf.set([0x5a, 0x57, 0x53, 10, 200, 0, 0, 0, 23, 0, 0, 0, byte, 0, 0, 1, 0]);
    assert.throws(() => decompressSwf(swf), CompressedDataError);
    assert.equal(decompressSwfPrefix(swf, 64).length, 8);
    assert.equal(fileAttributes(swf), 0);
  }
});

test("LZMA that would read past its stream's end fails there", () => {
  // Zeros decode to zeros for as long as they last, some 7000 bytes a byte:
  // a length within the ratio's bound is refused as the stream runs out.
  const swf = new Uint8Array(17 + 13);
  swf.set([0x5a, 0x57, 0x53, 10, 0, 0, 0, 0, 13, 0, 0, 0, 0x5d, 0, 0, 1, 0]);
  new DataView(swf.buffer).setUint32(4, 8 + 100_000, true);
  assert.throws(() => decompressSwf(swf), /truncated/);

  // ByteArray's, naming 4 GB of 13 bytes, is refused before it decodes.
  const data = new Uint8Array(13 + 13);
  data.set([0x5d, 0, 0, 1, 0, 0xff, 0xff, 0xff, 0xff]);
  assert.throws(() => lzmaByteArrayUncompress(data), CompressedDataError);
});

test("an LZMA dictionary is 4 KB at least, as the SDK reads one", () => {
  // 1100 bytes twice: the second time a match 1100 bytes back, past a 1 KB dictionary.
  const data = new Uint8Array(2200);
  let x = 1;
  for (let i = 0; i < 1100; i++) {
    x = (x * 75 + 74) % 65537;
    data[i] = data[i + 1100] = x & 255;
  }

  const compressed = lzmaByteArrayCompress(data);
  new DataView(compressed.buffer, compressed.byteOffset).setUint32(1, 1024, true);
  assert.deepEqual(lzmaByteArrayUncompress(compressed), data);
});

test("a compressed SWF whose header gives it fewer bytes than the header is refused", () => {
  for (const swf of [cws(fws(body)), zws(fws(body))]) {
    for (const length of [0, 7]) {
      const short = swf.slice();
      new DataView(short.buffer).setUint32(4, length, true);
      assert.throws(() => decompressSwf(short), CompressedDataError);
      fileAttributes(short);
    }
  }
});

test("a truncated CWS or ZWS still gives its start", () => {
  const plain = fws(body);
  for (const whole of [cws(plain), zws(plain)]) {
    const truncated = whole.subarray(0, whole.length - 6);
    const prefix = decompressSwfPrefix(truncated, 64);
    assert.ok(prefix.length > 8);
    assert.deepEqual(prefix, plain.subarray(0, prefix.length));
  }
});

test("a SWF's start needs no more of a large SWF than its first kilobytes", () => {
  // Noise, so the stream is about as long as what it holds: 2 MB of it.
  const noise = new Uint8Array(2 << 20);
  let x = 1;
  for (let i = 0; i < noise.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    noise[i] = x >>> 24;
  }

  const plain = fws(noise);
  for (const swf of [cws(plain), zws(plain)]) {
    assert.deepEqual(decompressSwfPrefix(swf, 64), plain.subarray(0, 64));
    assert.deepEqual(decompressSwfPrefix(swf, 100_000), plain.subarray(0, 100_000));
  }
});

test("a zlib bomb that fails is corrupt data, and nothing of it is copied out", () => {
  const zeros = new Uint8Array(64 << 20);
  const cut = zlibCompress(zeros, 1).slice(0, -4);
  assert.throws(() => zlibUncompress(cut), CompressedDataError);

  const swf = new Uint8Array(8 + cut.length);
  swf.set([0x43, 0x57, 0x53, 10, 0xff, 0xff, 0xff, 0xff]);
  swf.set(cut, 8);
  assert.throws(() => decompressSwf(swf), CompressedDataError);
});

test("a SWF whose body is not the length its header says is refused", () => {
  const swf = cws(fws(body));
  new DataView(swf.buffer).setUint32(4, 8 + body.length + 1, true);
  assert.throws(() => decompressSwf(swf), CompressedDataError);
});

test("CWS accepts a missing checksum only after a complete deflate stream", () => {
  const plain = fws(body);
  const whole = cws(plain);
  for (let missing = 1; missing <= 4; missing++) {
    const short = whole.slice(0, whole.length - missing);
    assert.deepEqual(decompressSwf(short), plain);
    assert.throws(() => zlibUncompress(short.subarray(8)), /truncated/);

    new DataView(short.buffer).setUint32(4, plain.length + 1, true);
    assert.throws(() => decompressSwf(short), /body of/);
  }

  assert.throws(() => decompressSwf(whole.subarray(0, whole.length - 5)), /truncated/);
  const corrupt = whole.slice();
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() => decompressSwf(corrupt), /incorrect data check/);
});

test("zlib stops at its stream's end, as zlib does, and refuses what is corrupt", () => {
  const z = zlibCompress(body);
  assert.deepEqual([z[0], z[1]], [0x78, 0xda]);
  assert.deepEqual(zlibUncompress(new Uint8Array([...z, 9, 9, 9])), body);
  assert.throws(() => zlibUncompress(z.subarray(0, z.length - 2)), CompressedDataError);
  const bad = z.slice();
  bad[bad.length - 1] ^= 1;
  assert.throws(() => zlibUncompress(bad), /incorrect data check/);
  assert.throws(() => zlibUncompress(new Uint8Array([1, 2, 3])), /incorrect header check/);
  assert.deepEqual(zlibUncompress(deflateCompress(body), true), body);
});

test("compressing twice gives the same bytes: nothing of one call is left for the next", () => {
  // A raw stream between two zlib ones: the second must keep its header.
  const first = zlibCompress(body);
  deflateCompress(body);
  assert.deepEqual(zlibCompress(body), first);
});

test("ByteArray's LZMA holds its length, which must be what the stream holds", () => {
  const l = lzmaByteArrayCompress(body);
  assert.equal(new DataView(l.buffer, l.byteOffset).getUint32(5, true), body.length);
  assert.deepEqual(lzmaByteArrayUncompress(l), body);
  const wrong = l.slice();
  wrong[5] ^= 1;
  assert.throws(() => lzmaByteArrayUncompress(wrong), CompressedDataError);
});

test("ByteArray codecs give each result its own, exactly sized buffer", () => {
  const input = body.subarray(1);
  for (const [compress, uncompress] of [
    [zlibCompress, zlibUncompress],
    [deflateCompress, (data: Uint8Array) => zlibUncompress(data, true)],
    [lzmaByteArrayCompress, lzmaByteArrayUncompress],
  ] as const) {
    const first = compress(input);
    const second = compress(input);
    const plain = uncompress(first);
    const again = uncompress(first);
    const buffers = [first, second, plain, again].map((view) => {
      assert.ok(view.buffer instanceof ArrayBuffer);
      assert.equal(view.byteLength, view.buffer.byteLength);
      return view.buffer;
    });

    assert.equal(new Set([input.buffer, ...buffers]).size, 5);
    assert.deepEqual(first, second);
    assert.deepEqual(plain, input);
    assert.deepEqual(again, input);
  }
});

test("CWS lengths past 1 GiB and ZIP entries past declared size are refused", () => {
  const oversized = cws(fws(body));
  new DataView(oversized.buffer).setUint32(4, (1 << 30) + 16, true);
  assert.throws(() => decompressSwf(oversized), CompressedDataTooLargeError);

  const archive = zip([{ name: "bomb.txt", data: new Uint8Array(64 * 1024), deflated: true }]);
  // Tamper the central directory's declared uncompressed size down to 4 bytes.
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let cd = -1;
  for (let i = 0; i <= archive.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      cd = i;
      break;
    }
  }
  assert.ok(cd >= 0);
  view.setUint32(cd + 24, 4, true);
  const [entry] = readZip(archive);
  assert.throws(
    () => entry.bytes(),
    (err: unknown) => {
      assert.ok(err instanceof ZipError);
      assert.match(err.message, /expands past declared size 4/);
      return true;
    },
  );
});
