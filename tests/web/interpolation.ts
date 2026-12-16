import assert from "node:assert/strict";
import { square } from "../player/cases/common.ts";
import { withPage } from "../player/chrome.ts";
import * as w from "../swf-writer.ts";
import { abc, tables } from "../unit/codegen/abc-builder.ts";

// A 4-pixel dot moves 8 pixels at a time. At each presentation the row of pixels
// shows the rendered placement, and the SWF's own matrix shows the logical one.
const movie = (glowing: boolean, frameRate = 24) =>
  w.swf({
    width: 256,
    height: 16,
    frameRate,
    frameCount: 30,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x000000),
      // Load the AS3 Stage so the test can change its frameRate during playback.
      w.doAbc(abc({}, tables({})), "stage", true),
      square(1, 0xff0000, 80),
      // The site's Bounce demo adds each glowing ball over the background.
      w.place({
        depth: 1,
        character: 1,
        matrix: { tx: 0 },
        glows: glowing ? [{ color: 0x00ff00, blur: 4, strength: 1 }] : undefined,
        blendMode: glowing ? 8 : undefined,
      }),
      w.showFrame(),
      ...Array.from({ length: 29 }, (_, i) => [
        w.place({ depth: 1, move: true, matrix: { tx: 160 * (i + 1) } }),
        w.showFrame(),
      ]).flat(),
      w.end(),
    ],
  });

interface Capture {
  tick: number;
  rate: number;
  frames: number;
  extra: boolean;
  x: number;
  pixel: number;
}

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<Capture[][]>(`(async () => {
    const {configure} = await import("@swf2es/web");
    configure({cache:false});
    const bytes = Uint8Array.from(${JSON.stringify([...movie(false)])});
    const glowing = Uint8Array.from(${JSON.stringify([...movie(true)])});
    const thirty = Uint8Array.from(${JSON.stringify([...movie(false, 30)])});
    const wait = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { wait.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => wait.delete(id);
    const run = async (rate, interpolate, changes = null, source = bytes, precision = 0) => {
      configure({interpolate});
      const p = document.createElement('swf2es-player');
      p.style.cssText = "position:fixed;left:0;top:0;width:256px;height:16px";
      document.body.append(p);
      const captured = [];
      const row = new Uint8Array(256*4);
      let tick = 0;
      p.frameListener = s => {
        if (!s.drew) {
          return;
        }
        const gl = p.gl;
        gl.readPixels(0, gl.drawingBufferHeight-2, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
        const pixel = row.findIndex((v,i)=>i%4 === 0 && v===255) >> 2;
        const x = p.player.root.children[0].matrix.tx;
        captured.push({tick,rate:s.frameRate,frames:s.frames,extra:!!s.extraFrame,x,pixel});
      };
      await p.load(source);
      for (; tick < (changes ? 80 : 25 * rate / 24); tick++) {
        const change = changes?.[tick];
        if (typeof change === "number") {
          const rt = p.player.scripting.rt;
          rt.setProperty(p.player.stage.object, rt.publicName("frameRate"), change);
        } else if (typeof change === "boolean") {
          configure({interpolate: change});
        }
        const callbacks = Array.from(wait.values());
        wait.clear();
        // Quantize real display times, or step just beyond the grid for exact tick assertions.
        for (const fn of callbacks) {
          const time = tick*1000/rate;
          fn(precision ? Math.round(time*precision)/precision : tick ? time+0.01 : 0);
        }
      }
      p.destroy();
      p.remove();
      return captured;
    };
    return [
      await run(60, false), await run(60, true), await run(240, true), await run(30, true),
      await run(60, true, null, glowing),
      await run(240, true, {18:60, 25:48, 34:30, 52:24, 65:false, 68:true}),
      await run(60, false, null, thirty, 10), await run(60, true, null, thirty, 10),
      await run(60, false, null, thirty, 1000), await run(60, true, null, thirty, 1000),
    ];
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.ok(value);
// Quantized display timestamps can land on either side of the movie clock.
// A late tick snaps. Every midpoint shown must have time to reach its end.
for (const precision of [1000, 10]) {
  const smooth = value.pop();
  const exact = value.pop();
  assert.ok(smooth && exact);
  const ticks = (list: Capture[]) =>
    list.filter((c) => !c.extra).map((c) => [c.tick, c.frames, c.x]);
  assert.deepEqual(ticks(smooth), ticks(exact));
  const extra = smooth.filter((c) => c.extra).length;
  console.log(`30 fps at 60 Hz with 1/${precision} ms timestamps — ${extra} extra draws`);
  assert.ok(extra >= 8, `only ${extra} extra draws with 1/${precision} ms timestamps`);
  for (const [i, c] of smooth.entries()) {
    if (c.pixel !== c.x) {
      assert.equal(c.pixel, c.x - 4);
      assert.equal(smooth[i + 1]?.pixel, c.x);
      assert.equal(smooth[i + 1]?.tick, c.tick + 1);
      assert.equal(smooth[i + 1]?.extra, true);
    }
  }
}
const changed = value.pop();
assert.ok(changed);
assert.deepEqual(value.pop(), value[1], "the glowing dot should move just like the plain one");
// A rate above 30 suspends smoothing. Coming back samples the exact placement
// first. Switching off between a midpoint and its end shows the end at once.
assert.deepEqual(
  changed.map(({ tick, rate, x, pixel, extra }) => [tick, rate, x, pixel, extra]),
  [
    [0, 24, 0, 0, false],
    [10, 24, 8, 4, false],
    [15, 24, 8, 8, true],
    [20, 60, 16, 16, false],
    [24, 60, 24, 24, false],
    [28, 48, 32, 32, false],
    [33, 48, 40, 40, false],
    [38, 30, 48, 48, false],
    [46, 30, 56, 52, false],
    [50, 30, 56, 56, true],
    [54, 24, 64, 60, false],
    [59, 24, 64, 64, true],
    [64, 24, 72, 68, false],
    [65, 24, 72, 72, false],
    [68, 24, 72, 72, false],
    [74, 24, 80, 76, false],
    [79, 24, 80, 80, true],
  ],
);

for (const [i, captures] of value.entries()) {
  const hz = [60, 60, 240, 30][i];
  const smooth = i === 1 || i === 2;
  const frames = captures.reduce((n, c) => n + c.frames, 0);
  const extra = captures.filter((c) => c.extra).length;
  console.log(
    `Interpolation at ${hz} Hz, ${smooth ? "smooth" : "exact"} — ${frames} ticks and ${extra} extra draws`,
  );
  assert.equal(frames, 24);
  assert.equal(extra, smooth ? 24 : 0);
  assert.equal(captures.length, smooth ? 49 : 25);

  for (const [n, c] of captures.entries()) {
    const time = smooth && n > 0 ? (n + 1) / 2 : n;
    assert.equal(c.tick, Math.ceil((time * hz) / 24));
    assert.equal(c.x, 8 * Math.ceil(n / (smooth ? 2 : 1)));
    assert.equal(c.pixel, (smooth ? 4 : 8) * n);
    assert.equal(c.extra, smooth && n > 0 && n % 2 === 0);
  }
}
