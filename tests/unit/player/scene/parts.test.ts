import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Tessellator } from "@swf2es/native/render";
import { settleGradients } from "../../../../packages/player/dist/display/collapsed-gradients.js";
import { ShapeObject } from "../../../../packages/player/dist/display/display.js";
import type { DisplayObject } from "../../../../packages/player/dist/display/displayobject.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { morphAt } from "../../../../packages/player/dist/display/morph.js";
import { axis, sliceLayers } from "../../../../packages/player/dist/display/scale9.js";
import { facing, type ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";
import {
  KeptParts,
  type KeptPartsOptions,
  LEAST_KEPT_BYTES,
  SLOW_PARTS_MS,
} from "../../../../packages/player/dist/scene/kept-parts.js";
import { LineCache } from "../../../../packages/player/dist/scene/lines.js";
import { maskLayers } from "../../../../packages/player/dist/scene/mask-fills.js";
import { Parts } from "../../../../packages/player/dist/scene/parts.js";
import { Geometries, IDLE_FRAMES, RELEASE_FRAMES } from "../../../../packages/render/dist/index.js";
import { copied, numbers, randomCommand } from "../display/random-drawing.ts";
import { crossingMorph } from "./crossing-morph.ts";

function drawing() {
  const d = new Drawing();
  d.beginFill({ type: "solid", color: 0xff0088ff });
  d.drawRect(0, 0, 20, 20);
  d.endFill();
  return d;
}

/**
 * A drawing's parts, the tessellator's layer calls counted: nothing kept,
 * however long a busy machine takes, or, `keeping`, every layer kept.
 */
function fixture(keeping = false) {
  const tessellator = new Tessellator();
  const geometries = new Geometries();
  const calls = { layers: 0 };
  const tessellate = {
    layer: (...args: Parameters<typeof tessellator.tessellate.layer>) => {
      calls.layers++;
      return tessellator.tessellate.layer(...args);
    },
    lines: tessellator.tessellate.lines,
  };
  const kept = new KeptParts(
    keeping ? { slowMs: 0, leastBytes: 0 } : { slowMs: Number.POSITIVE_INFINITY },
  );
  const parts = new Parts(geometries, tessellate, new LineCache(geometries, tessellate), kept);
  const d = drawing();
  return { tessellator, geometries, parts, d, calls, kept };
}

const KEEPING = [false, true];

/** What was added copied by the backend, as the atlas does: their arrays let go of (release). */
function uploaded(geometries: Geometries): void {
  for (const id of geometries.added) {
    geometries.release(id);
  }

  geometries.added.length = 0;
}

test("unchanged cached parts need no repeated handle validation, including after a frame", () => {
  const { tessellator, geometries, parts, d } = fixture();
  try {
    const first = parts.partsOf(d.layers[0]);
    assert.ok(first.length > 0);
    let checks = 0;
    const alive = geometries.alive.bind(geometries);
    geometries.alive = (handle) => {
      checks++;
      return alive(handle);
    };
    for (let i = 0; i < 10; i++) {
      assert.equal(parts.partsOf(d.layers[0]), first);
      geometries.endFrame();
    }
    assert.equal(checks, 0);

    // An unrelated removal revalidates once, without rebuilding these parts.
    const geometry = geometries.get(first[0].handle.id);
    assert.ok(geometry);
    const other = geometries.add(geometry);
    geometries.remove(other.id);
    assert.equal(parts.partsOf(d.layers[0]), first);
    assert.equal(checks, first.length);
    assert.equal(parts.partsOf(d.layers[0]), first);
    assert.equal(checks, first.length);
  } finally {
    tessellator.dispose();
  }
});

for (const keeping of KEEPING) {
  test(`a removal and id reuse in the same frame cannot revive cached parts, keeping ${keeping}`, () => {
    const { tessellator, geometries, parts, d, calls } = fixture(keeping);
    try {
      const first = parts.partsOf(d.layers[0]);
      const old = first[0].handle;
      const geometry = geometries.get(old.id);
      assert.ok(geometry);
      geometries.remove(old.id);
      const replacement = geometries.add(geometry);
      assert.equal(replacement.id, old.id);
      assert.notEqual(replacement.generation, old.generation);
      const next = parts.partsOf(d.layers[0]);
      assert.notEqual(next, first);
      assert.ok(geometries.alive(next[0].handle));
      assert.ok(geometries.alive(replacement), "rebuild must not remove the id's new owner");
      // Kept, added again rather than made again.
      assert.equal(calls.layers, keeping ? 1 : 2);
    } finally {
      tessellator.dispose();
    }
  });
}

for (const keeping of KEEPING) {
  test(`expiry, context loss, drawing versions and masks still invalidate independently, keeping ${keeping}`, () => {
    const { tessellator, geometries, parts, d, calls, kept } = fixture(keeping);
    try {
      const layer = d.layers[0];
      let regular = parts.partsOf(layer);
      const mask = parts.partsOf(layer, true);
      assert.notEqual(regular, mask);
      for (let i = 0; i <= IDLE_FRAMES + 1; i++) {
        geometries.endFrame();
        parts.endFrame();
      }
      const expired = kept.bytes;
      assert.equal(expired > 0, keeping);
      let next = parts.partsOf(layer);
      // The drawn parts added again count no more; the mask's, still expired, do.
      assert.ok(keeping ? kept.bytes > 0 && kept.bytes < expired : kept.bytes === 0);
      assert.notEqual(next, regular);
      assert.ok(next.every((p) => geometries.alive(p.handle)));
      regular = next;

      // The backend copied them and the registry let go of their arrays, which a loss then takes.
      uploaded(geometries);
      geometries.lost();
      next = parts.partsOf(layer);
      assert.notEqual(next, regular);
      assert.ok(next.every((p) => geometries.alive(p.handle)));
      assert.notEqual(parts.partsOf(layer, true), mask);
      regular = next;

      // Kept, the drawn and the mask's parts are added again after expiry and after a loss.
      assert.equal(calls.layers, keeping ? 2 : 5);

      layer.version = d.version + 1;
      next = parts.partsOf(layer);
      assert.notEqual(next, regular);
      assert.ok(regular.every((p) => !geometries.alive(p.handle)));
      assert.ok(next.every((p) => geometries.alive(p.handle)));
      assert.equal(calls.layers, keeping ? 3 : 6);
    } finally {
      tessellator.dispose();
    }
  });
}

test("idle shape layers release their geometry buffers between visits", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { tessellator, geometries, parts, d } = fixture();
  const layer = d.layers[0];
  try {
    const draw = (masking: boolean) => {
      const [{ handle }] = parts.partsOf(layer, masking);
      const geometry = geometries.get(handle.id);
      assert.ok(geometry && geometry.positions.byteLength > 0);
      return new WeakRef(geometry.positions.buffer);
    };
    const buffers: WeakRef<ArrayBufferLike>[] = [];
    const retained: number[] = [];

    for (let visit = 0; visit < 3; visit++) {
      buffers.push(draw(false), draw(true));

      for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
        geometries.endFrame();
      }

      assert.equal(geometries.count, 0);
      // WeakRef keeps its target through this turn. Collect before revisiting the same layer.
      await setImmediate();
      gc();
      retained.push(buffers.filter((buffer) => buffer.deref() !== undefined).length);
    }

    assert.deepEqual(retained, [0, 0, 0], "expired geometry buffers retained after each visit");
  } finally {
    tessellator.dispose();
  }
});

test("kept layers hold their buffers past expiry, till their drawing changes", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { tessellator, geometries, parts, d, kept } = fixture(true);
  const layer = d.layers[0];
  try {
    const draw = (version: number) => {
      layer.version = version;
      const [{ handle }] = parts.partsOf(layer);
      const geometry = geometries.get(handle.id);
      assert.ok(geometry);
      return new WeakRef(geometry.positions.buffer);
    };
    const first = draw(d.version);
    for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
      geometries.endFrame();
      parts.endFrame();
    }

    assert.equal(geometries.count, 0);
    assert.ok(kept.bytes > 0);
    await setImmediate();
    gc();
    assert.notEqual(first.deref(), undefined);

    // The expired triangles of the old version let go of, and the new version's held.
    draw(d.version + 1);
    assert.equal(kept.bytes, 0);
    assert.equal(kept.size, 1);
    await setImmediate();
    gc();
    assert.equal(first.deref(), undefined);
  } finally {
    tessellator.dispose();
  }
});

test("a kept layer whose parts expired in part adds them all again, none held twice", () => {
  const { tessellator, geometries, parts, calls } = fixture(true);
  try {
    // A solid fill and a gradient: two parts.
    const d = new Drawing();
    d.beginFill({ type: "solid", color: 0xff0088ff });
    d.drawRect(0, 0, 20, 20);
    d.beginFill({
      type: "gradient",
      radial: false,
      focal: 0,
      stops: [
        { ratio: 0, color: 0xff000000 },
        { ratio: 255, color: 0xffffffff },
      ],
      spread: 0,
      linearRgb: false,
      matrix: { a: 0.01, b: 0, c: 0, d: 0.01, tx: 50, ty: 10 },
    });
    d.drawRect(40, 0, 20, 20);
    d.endFill();
    const layer = d.layers[0];
    const first = parts.partsOf(layer);
    assert.equal(first.length, 2);
    const arrays = first.map((p) => geometries.get(p.handle.id)?.positions);
    geometries.remove(first[0].handle.id);

    const next = parts.partsOf(layer);
    assert.equal(calls.layers, 1);
    assert.ok(next.every((p) => geometries.alive(p.handle)));
    assert.ok(!geometries.alive(first[1].handle), "the part still held is let go of, not doubled");
    assert.equal(geometries.count, 2);
    assert.deepEqual(
      next.map((p) => geometries.get(p.handle.id)?.positions),
      arrays,
    );
  } finally {
    tessellator.dispose();
  }
});

/** Two squares 20 wide, the second at (`x`, `y`), in one layer of a drawing. */
function squares(x: number, y = 0): Drawing {
  const d = new Drawing();
  d.beginFill({ type: "solid", color: 0xff0088ff });
  d.drawRect(0, 0, 20, 20);
  d.beginFill({ type: "solid", color: 0xffff8800 });
  d.drawRect(x, y, 20, 20);
  d.endFill();
  return d;
}

/** `fixture`'s, with the tessellator's layer calls counted, keeping triangles in a store of its own. */
function counting(options: KeptPartsOptions = { slowMs: Number.POSITIVE_INFINITY }) {
  const tessellator = new Tessellator();
  const geometries = new Geometries();
  const calls = { layers: 0 };
  const tessellate = {
    layer: (...args: Parameters<typeof tessellator.tessellate.layer>) => {
      calls.layers++;
      return tessellator.tessellate.layer(...args);
    },
    lines: tessellator.tessellate.lines,
  };
  const kept = new KeptParts({ leastBytes: 0, ...options });
  const parts = new Parts(geometries, tessellate, new LineCache(geometries, tessellate), kept);
  return { tessellator, geometries, parts, calls, kept };
}

test("a part of fills that meet is marked flat once it has stood, one of fills over each other not", () => {
  const { tessellator, geometries, parts, calls } = counting();
  try {
    const flatness = (x: number, y = 0) => {
      const d = squares(x, y);
      const o = {} as DisplayObject;
      const [part] = parts.partsOf(d.layers[0]);
      const before = geometries.flat(part.handle.id);
      // Not on the frame it was made.
      for (let frame = 0; frame < 1; frame++) {
        parts.markFlat(o, d.layers[0], part);
        assert.equal(geometries.flat(part.handle.id), before);
        geometries.endFrame();
        parts.partsOf(d.layers[0]);
      }

      const made = calls.layers;
      parts.markFlat(o, d.layers[0], part);
      const flattened = geometries.flattened.length;
      // Looked into once: asked again, it is not tessellated again.
      parts.markFlat(o, d.layers[0], part);
      return [before, geometries.flat(part.handle.id), flattened, calls.layers - made];
    };

    assert.deepEqual(flatness(20), [false, true, 1, 1]);
    geometries.flattened.length = 0;
    // Over each other: their triangles cover more than the box around them, tessellating nothing.
    assert.deepEqual(flatness(10), [false, false, 0, 0]);
    // Over each other within their box: tessellated together once.
    assert.deepEqual(flatness(10, 10), [false, false, 0, 1]);
  } finally {
    tessellator.dispose();
  }
});

test("a part looked into after its arrays are let go of is weighed while they were held", () => {
  const { tessellator, geometries, parts, calls } = counting();
  try {
    const o = {} as DisplayObject;
    // Two looks first, so that the object's next part must stand four frames.
    for (let k = 0; k < 2; k++) {
      const d = squares(20 + k);
      const [part] = parts.partsOf(d.layers[0]);
      for (let frame = 0; frame <= 2 ** k; frame++) {
        parts.markFlat(o, d.layers[0], part);
        geometries.endFrame();
      }
    }

    const d = squares(30);
    const layer = d.layers[0];
    const [part] = parts.partsOf(layer);
    const looked = calls.layers;
    for (let frame = 0; frame < RELEASE_FRAMES; frame++) {
      parts.markFlat(o, layer, part);
      geometries.endFrame();
    }

    // Copied to the GPU and stood: the registry lets go of its arrays, before the look.
    uploaded(geometries);
    assert.equal(geometries.get(part.handle.id), null);
    assert.equal(calls.layers, looked);
    for (let frame = RELEASE_FRAMES; frame <= 4; frame++) {
      parts.markFlat(o, layer, part);
      geometries.endFrame();
    }

    assert.equal(calls.layers, looked + 1);
    assert.ok(geometries.flat(part.handle.id));
    // A drawing made anew each frame is never weighed: no arrays read, nothing looked into.
    const again = squares(40);
    const [fresh] = parts.partsOf(again.layers[0]);
    parts.markFlat(o, again.layers[0], fresh);
    assert.equal(fresh.area, null);
  } finally {
    tessellator.dispose();
  }
});

test("a part first asked about after its arrays are let go of is weighed again, and found flat at once", () => {
  for (const slow of [false, true]) {
    const { tessellator, geometries, parts, calls } = counting(
      slow ? { slowMs: 0 } : { slowMs: Number.POSITIVE_INFINITY },
    );
    try {
      const o = {} as DisplayObject;
      const d = squares(20);
      const layer = d.layers[0];
      let [part] = parts.partsOf(layer);
      // Drawn as it is for frames, copied to the GPU and its arrays let go of, then alone in a
      // blend mode: asked about late.
      for (let frame = 0; frame <= RELEASE_FRAMES; frame++) {
        geometries.endFrame();
        [part] = parts.partsOf(layer);
      }

      uploaded(geometries);
      assert.equal(geometries.get(part.handle.id), null);
      const made = calls.layers;
      parts.markFlat(o, layer, part);
      // Flat on the frame it was asked, its geometry as it was: weighed from the kept triangles,
      // or its layer tessellated again for that alone, then its fills together.
      assert.ok(geometries.flat(part.handle.id));
      assert.equal(part.fillsTo, part.fillsFrom);
      assert.equal(parts.partsOf(layer)[0], part);
      assert.equal(calls.layers, made + (slow ? 1 : 2));
    } finally {
      tessellator.dispose();
    }
  }
});

test("a drawing made again on every frame is never looked into", () => {
  const { tessellator, geometries, parts, calls } = counting();
  try {
    const d = squares(20);
    const o = {} as DisplayObject;
    for (let frame = 0; frame < 10; frame++) {
      d.clear();
      d.beginFill({ type: "solid", color: 0xff0088ff });
      d.drawRect(frame, 0, 20, 20);
      d.beginFill({ type: "solid", color: 0xffff8800 });
      d.drawRect(frame + 20, 0, 20, 20);
      d.endFill();
      const [part] = parts.partsOf(d.layers[0]);
      const made = calls.layers;
      parts.markFlat(o, d.layers[0], part);
      assert.equal(calls.layers, made, `frame ${frame}`);
      geometries.endFrame();
    }
  } finally {
    tessellator.dispose();
  }
});

test("a drawing made again every second or third frame is looked into a few times, not each time", () => {
  for (const every of [2, 3]) {
    const { tessellator, geometries, parts, calls } = counting();
    try {
      const o = {} as DisplayObject;
      let d = squares(10, 10);
      let joint = 0;
      for (let frame = 0; frame < 30; frame++) {
        // Over each other within their box, which only tessellating them together finds.
        if (frame % every === 0) {
          d = squares(10 + frame / 10, 10);
        }

        const [part] = parts.partsOf(d.layers[0]);
        const made = calls.layers;
        parts.markFlat(o, d.layers[0], part);
        joint += calls.layers - made;
        geometries.endFrame();
      }

      // Each look doubles what the next part must stand: 1, 2, 4, soon more than it stands.
      assert.equal(joint, every - 1, `every ${every}`);
    } finally {
      tessellator.dispose();
    }
  }
});

/** Frames enough for what was drawn before them to expire, each ended as the view ends one. */
function idle({ geometries, parts }: ReturnType<typeof counting>): void {
  for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
    geometries.endFrame();
    parts.endFrame();
  }
}

/**
 * A tween of `ratios` played `loops` times, each ratio drawn for `hold`
 * frames and nothing for `gap` frames after each loop: the layers' parts
 * asked for on each, as the view asks, and the tessellations each loop made.
 */
function tween(
  fixture: ReturnType<typeof counting>,
  morph: ReturnType<typeof crossingMorph>,
  ratios: number[],
  hold: number,
  loops: number,
  gap = 0,
): number[] {
  const { geometries, parts, calls, kept } = fixture;
  const made: number[] = [];
  for (let loop = 0; loop < loops; loop++) {
    const before = calls.layers;
    for (const ratio of ratios) {
      const { layers } = morphAt(morph, ratio);
      for (let frame = 0; frame < hold; frame++) {
        for (const layer of layers) {
          for (const part of parts.partsOf(layer)) {
            assert.ok(geometries.alive(part.handle));
          }
        }

        geometries.endFrame();
        parts.endFrame();
        assert.ok(kept.bytes <= kept.most);
      }
    }

    for (let frame = 0; frame < gap; frame++) {
      geometries.endFrame();
      parts.endFrame();
    }

    made.push(calls.layers - before);
  }

  return made;
}

/** Each ratio undrawn for longer than IDLE_FRAMES between its visits. */
function holdFor(ratios: number[]): number {
  return Math.ceil(IDLE_FRAMES / (ratios.length - 1)) + 1;
}

const SIX = [0, 13107, 26214, 39321, 52428, 65535];

test("a tween longer than the idle frames tessellates its slow blends once, its fast ones each loop", () => {
  for (const [slowMs, expected] of [
    [0, [6, 0, 0]],
    [Number.POSITIVE_INFINITY, [6, 6, 6]],
  ] as const) {
    const fixture = counting({ slowMs });
    try {
      assert.deepEqual(tween(fixture, crossingMorph(4), SIX, holdFor(SIX), 3), expected);
      assert.equal(fixture.kept.size, slowMs === 0 ? 6 : 0);
    } finally {
      fixture.tessellator.dispose();
    }
  }
});

test("a blend slower to tessellate than SLOW_PARTS_MS keeps its triangles", () => {
  // Some hundreds of milliseconds each, well past the threshold on any machine.
  const morph = crossingMorph(40);
  const fixture = counting({});
  try {
    const started = performance.now();
    assert.deepEqual(tween(fixture, morph, [0, 65535], IDLE_FRAMES + 2, 2), [2, 0]);
    assert.ok((performance.now() - started) / 2 > SLOW_PARTS_MS);
    assert.equal(fixture.kept.size, 2);
  } finally {
    fixture.tessellator.dispose();
  }
});

test("re-added triangles are the ones made, flat and looked into as they were", () => {
  const fixture = counting({ slowMs: 0 });
  const { geometries, parts, calls, tessellator } = fixture;
  try {
    // Two fills that meet: flat once looked into.
    const d = squares(20);
    const layer = d.layers[0];
    const o = {} as DisplayObject;
    const [part] = parts.partsOf(layer);
    const made = geometries.get(part.handle.id);
    assert.ok(made);
    const positions = made.positions.slice();
    const indices = made.indices.slice();
    geometries.endFrame();
    parts.markFlat(o, layer, part);
    assert.ok(geometries.flat(part.handle.id));
    // Copied to the GPU: the registry lets go of its arrays, the store holds them.
    uploaded(geometries);
    assert.equal(part.fillsTo, part.fillsFrom);

    idle(fixture);
    assert.ok(!geometries.alive(part.handle));
    assert.ok(fixture.kept.bytes > 0);
    const looked = calls.layers;
    const [again] = parts.partsOf(layer);
    assert.notEqual(again.handle, part.handle);
    assert.equal(again.madeAt, geometries.frame);
    assert.equal(fixture.kept.bytes, 0, "added again, they count no more");
    const data = geometries.get(again.handle.id);
    assert.ok(data);
    assert.deepEqual(data.positions, positions);
    assert.deepEqual(data.indices, indices);
    assert.equal(data.flat, true);
    assert.equal(again.fillsTo, again.fillsFrom);

    // Not looked into again, standing or not.
    geometries.endFrame();
    parts.markFlat(o, layer, again);
    assert.equal(calls.layers, looked);
  } finally {
    tessellator.dispose();
  }
});

test("a layer kept as drawn and as a mask is added again as both", () => {
  const fixture = counting({ slowMs: 0 });
  const { parts, calls, tessellator } = fixture;
  try {
    const layer = squares(40).layers[0];
    parts.partsOf(layer);
    parts.partsOf(layer, true);
    assert.equal(calls.layers, 2);
    assert.equal(fixture.kept.size, 2);

    idle(fixture);
    const both = fixture.kept.bytes;
    assert.ok(both > 0);
    parts.partsOf(layer);
    assert.ok(fixture.kept.bytes > 0 && fixture.kept.bytes < both);
    parts.partsOf(layer, true);
    assert.equal(fixture.kept.bytes, 0);
    assert.equal(calls.layers, 2);
  } finally {
    tessellator.dispose();
  }
});

test("a layer with a fill refused keeps nothing, to be tried again", () => {
  const tessellator = new Tessellator();
  const geometries = new Geometries();
  const kept = new KeptParts({ slowMs: 0 });
  let calls = 0;
  const tessellate = {
    layer: (...args: Parameters<typeof tessellator.tessellate.layer>) => {
      calls++;
      const out = tessellator.tessellate.layer(...args);
      return out && [null, ...out.slice(1)];
    },
    lines: tessellator.tessellate.lines,
  };
  const parts = new Parts(geometries, tessellate, new LineCache(geometries, tessellate), kept);
  try {
    const layer = squares(40).layers[0];
    parts.partsOf(layer);
    assert.equal(kept.size, 0);
    for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
      geometries.endFrame();
      parts.endFrame();
    }

    parts.partsOf(layer);
    assert.equal(calls, 2);
  } finally {
    tessellator.dispose();
  }
});

/** The bytes a blend of `crossingMorph(count)` keeps. */
function blendBytes(count: number): number {
  const fixture = counting({ slowMs: 0 });
  try {
    fixture.parts.partsOf(morphAt(crossingMorph(count), 32768).layers[0]);
    idle(fixture);
    return fixture.kept.bytes;
  } finally {
    fixture.tessellator.dispose();
  }
}

test("a tween of more slow blends than fit keeps finding the same share of them each loop", () => {
  const ratios = [0, 8192, 16384, 24576, 32768, 40960, 49152, 57344, 65535];
  // Every blend made in a millisecond, and room for about three of the nine.
  let clock = 0;
  const bytes = Math.floor(blendBytes(4) * 3.5);
  const fixture = counting({ slowMs: 0, bytes, now: () => clock++ });
  try {
    // Shown for a moment, then hidden for longer than the idle frames: every blend expired at once.
    const made = tween(fixture, crossingMorph(4), ratios, 2, 6, 2 * IDLE_FRAMES);
    assert.equal(made[0], ratios.length);
    const hits = made.slice(1).map((m) => ratios.length - m);
    assert.deepEqual(hits, [3, 3, 3, 3, 3]);
  } finally {
    fixture.tessellator.dispose();
  }
});

test("expired triangles stay within their bytes: those worth more a byte push out those worth less", () => {
  const size = blendBytes(4);
  // Room for two, and the clock's readings around each making.
  let readings: number[] = [];
  const fixture = counting({
    slowMs: 0,
    bytes: Math.floor(size * 2.5),
    now: () => readings.shift() ?? 0,
  });
  const { parts, calls, kept, tessellator } = fixture;
  try {
    const morph = crossingMorph(4);
    const layers = [0, 20000, 40000, 60000].map((ratio) => morphAt(morph, ratio).layers[0]);
    // Made in 1, 3, 2 and 1 milliseconds.
    for (const [i, layer] of layers.entries()) {
      readings = [0, [1, 3, 2, 1][i]];
      parts.partsOf(layer);
    }

    assert.equal(kept.size, 4);
    idle(fixture);
    // The first and the last, worth least, are let go of; a tie with what it would push out too.
    assert.equal(kept.size, 2);
    assert.ok(kept.bytes <= Math.floor(size * 2.5));
    const made = calls.layers;
    parts.partsOf(layers[1]);
    parts.partsOf(layers[2]);
    assert.equal(calls.layers, made);
    parts.partsOf(layers[0]);
    parts.partsOf(layers[3]);
    assert.equal(calls.layers, made + 2);

    // One larger than the budget is never kept.
    const small = counting({ slowMs: 0, bytes: Math.floor(size / 2) });
    try {
      small.parts.partsOf(layers[0]);
      assert.equal(small.kept.size, 0);
    } finally {
      small.tessellator.dispose();
    }
  } finally {
    tessellator.dispose();
  }
});

test("a loop far longer than the idle frames, of more slow blends than fit, keeps finding them", () => {
  const ratios = [0, 8192, 16384, 24576, 32768, 40960, 49152, 57344, 65535];
  let clock = 0;
  const bytes = Math.floor(blendBytes(4) * 3.5);
  const fixture = counting({ slowMs: 0, bytes, now: () => clock++ });
  try {
    // Hidden for thirty times the idle frames between showings: nothing kept goes for its age.
    const made = tween(fixture, crossingMorph(4), ratios, 2, 4, 30 * IDLE_FRAMES);
    const hits = made.slice(1).map((m) => ratios.length - m);
    assert.deepEqual(hits, [3, 3, 3]);
  } finally {
    fixture.tessellator.dispose();
  }
});

test("a layer of fewer than LEAST_KEPT_BYTES is never kept, however slow", () => {
  const fixture = counting({ slowMs: 0, leastBytes: LEAST_KEPT_BYTES });
  try {
    fixture.parts.partsOf(squares(40).layers[0]);
    assert.equal(fixture.kept.size, 0);
    fixture.parts.partsOf(morphAt(crossingMorph(40), 0).layers[0]);
    assert.equal(fixture.kept.size, 1);
  } finally {
    fixture.tessellator.dispose();
  }
});

/** Two views' parts, each of its own registry, keeping in one store; each layer made in `costs`' next ms. */
function twoViews(bytes: number, costs: number[]) {
  const tessellator = new Tessellator();
  const readings: number[] = [];
  const kept = new KeptParts({
    slowMs: 0,
    leastBytes: 0,
    bytes,
    now: () => {
      if (readings.length === 0) {
        readings.push(0, costs.shift() ?? 1);
      }

      return readings.shift() as number;
    },
  });
  const calls = { layers: 0 };
  const tessellate = {
    layer: (...args: Parameters<typeof tessellator.tessellate.layer>) => {
      calls.layers++;
      return tessellator.tessellate.layer(...args);
    },
    lines: tessellator.tessellate.lines,
  };
  const view = () => {
    const geometries = new Geometries();
    const parts = new Parts(geometries, tessellate, new LineCache(geometries, tessellate), kept);
    const idle = () => {
      for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
        geometries.endFrame();
        parts.endFrame();
      }
    };
    return { geometries, parts, idle };
  };
  return { tessellator, kept, calls, a: view(), b: view() };
}

test("two views share one budget: one's triangles worth more push out the other's", () => {
  const size = blendBytes(4);
  const morph = crossingMorph(4);
  const [cheap, dear] = [0, 65535].map((ratio) => morphAt(morph, ratio).layers[0]);
  // Made in 1 ms in the first view, 5 ms in the second, with room for one.
  const { tessellator, kept, calls, a, b } = twoViews(Math.floor(size * 1.5), [1, 5]);
  try {
    a.parts.partsOf(cheap);
    a.idle();
    assert.ok(kept.bytes > 0);
    b.parts.partsOf(dear);
    b.idle();
    assert.equal(kept.size, 1);
    const made = calls.layers;
    b.parts.partsOf(dear);
    assert.equal(calls.layers, made);
    a.parts.partsOf(cheap);
    assert.equal(calls.layers, made + 1);
  } finally {
    tessellator.dispose();
  }
});

test("a view's frames settle its own kept triangles, not another's", () => {
  const { tessellator, kept, a, b } = twoViews(1 << 30, []);
  try {
    const [part] = a.parts.partsOf(squares(40).layers[0]);
    for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
      a.geometries.endFrame();
      b.geometries.endFrame();
      b.parts.endFrame();
    }

    assert.ok(!a.geometries.alive(part.handle));
    assert.equal(kept.bytes, 0);
    a.parts.endFrame();
    assert.ok(kept.bytes > 0);
  } finally {
    tessellator.dispose();
  }
});

test("a collected view's kept triangles go with it, though their layers live on", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const tessellator = new Tessellator();
  const kept = new KeptParts({ slowMs: 0, leastBytes: 0 });
  const layer = squares(40).layers[0];
  try {
    const keep = () => {
      const geometries = new Geometries();
      const parts = new Parts(
        geometries,
        tessellator.tessellate,
        new LineCache(geometries, tessellator.tessellate),
        kept,
      );
      parts.partsOf(layer);
      // Expired before the view goes, so that it counts.
      for (let frame = 0; frame <= IDLE_FRAMES + 1; frame++) {
        geometries.endFrame();
        parts.endFrame();
      }

      return new WeakRef(geometries);
    };
    const view = keep();
    assert.equal(kept.size, 1);
    assert.ok(kept.bytes > 0);

    for (let i = 0; i < 20 && kept.size > 0; i++) {
      await setImmediate();
      gc();
    }

    assert.equal(view.deref(), undefined);
    assert.equal(kept.size, 0);
    assert.equal(kept.bytes, 0);
    assert.equal(layer.fills.length, 2);
  } finally {
    tessellator.dispose();
  }
});

test("a destroyed view's kept triangles go at once, though it is still held", () => {
  const { tessellator, kept, a, b } = twoViews(1 << 30, []);
  try {
    a.parts.partsOf(squares(40).layers[0]);
    a.idle();
    const [part] = b.parts.partsOf(squares(60).layers[0]);
    assert.equal(kept.size, 2);
    assert.ok(kept.bytes > 0);

    a.parts.destroy();
    assert.equal(kept.size, 1);
    assert.equal(kept.bytes, 0);
    // The other view's go on as they were.
    b.idle();
    assert.ok(kept.bytes > 0);
    assert.ok(!b.geometries.alive(part.handle));
  } finally {
    tessellator.dispose();
  }
});

test("of two kept triangles worth the same, the one counted stays and the newcomer goes", () => {
  // Alike, made in 1 ms each, with room for one.
  const size = (() => {
    const fixture = counting({ slowMs: 0 });
    try {
      fixture.parts.partsOf(squares(40).layers[0]);
      idle(fixture);
      return fixture.kept.bytes;
    } finally {
      fixture.tessellator.dispose();
    }
  })();
  const { tessellator, kept, calls, a } = twoViews(Math.floor(size * 1.5), [1, 1]);
  try {
    const [first, second] = [squares(40), squares(40)].map((d) => d.layers[0]);
    a.parts.partsOf(first);
    a.idle();
    a.parts.partsOf(second);
    a.idle();
    assert.equal(kept.size, 1);
    assert.equal(kept.bytes, size);

    const made = calls.layers;
    a.parts.partsOf(first);
    assert.equal(calls.layers, made);
    a.parts.partsOf(second);
    assert.equal(calls.layers, made + 1);
  } finally {
    tessellator.dispose();
  }
});

test("a replacement drawing can start at the same version as its predecessor", () => {
  const { tessellator, geometries, parts, d } = fixture();
  try {
    const o = new ShapeObject(null);
    o.drawing = d;
    parts.dropUndrawn(o, d.layers, d.version);
    const [regular] = parts.partsOf(d.layers[0]);
    const [mask] = parts.partsOf(d.layers[0], true);

    // An AVM1 load replaces a clip's contents but keeps the clip.
    const replacement = drawing();
    assert.equal(replacement.version, d.version);
    o.drawing = replacement;
    parts.dropUndrawn(o, replacement.layers, replacement.version);
    assert.equal(geometries.alive(regular.handle), false);
    assert.equal(geometries.alive(mask.handle), false);
  } finally {
    tessellator.dispose();
  }
});

test("resizing a nine-slice drawing lets old layers go while the drawing stays live", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { tessellator, geometries, parts, d } = fixture();
  try {
    const o = new ShapeObject(null);
    o.drawing = d;
    const show = (size: number) => {
      const a = axis(0, 5, 15, 20, size);
      const layers = sliceLayers(d.layers, { x: a, y: a, key: String(size) }, null, d.version);
      parts.dropUndrawn(o, layers, d.version);
      const [part] = parts.partsOf(layers[0]);
      return { layer: new WeakRef(layers[0]), handle: part.handle };
    };

    const first = show(2);
    for (let size = 3; size < 30; size++) {
      show(size);
    }

    const last = show(30);
    for (let i = 0; i < 10 && first.layer.deref(); i++) {
      await setImmediate();
      gc();
    }

    assert.equal(first.layer.deref(), undefined);
    // The scene can still name geometry emitted earlier in this walk.
    assert.ok(geometries.alive(first.handle));
    assert.deepEqual(show(30).handle, last.handle);
    // A redraw still releases the recent variants immediately.
    d.clear();
    parts.dropUndrawn(o, d.layers, d.version);
    assert.equal(geometries.alive(last.handle), false);
  } finally {
    tessellator.dispose();
  }
});

test("a drawing's next version, or a layer it no longer draws, lets its kept triangles go", () => {
  const { tessellator, parts, kept } = counting({ slowMs: 0 });
  try {
    const d = squares(40);
    const o = {} as DisplayObject;
    parts.dropUndrawn(o, d.layers, d.version);
    parts.partsOf(d.layers[0]);
    assert.equal(kept.size, 1);
    // Changed in place: the old version's let go of, the new one's kept in their stead.
    d.layers[0].version = d.version + 1;
    parts.partsOf(d.layers[0]);
    assert.equal(kept.size, 1);

    const e = squares(60);
    parts.dropUndrawn(o, e.layers, d.version + 1);
    assert.equal(kept.size, 0);
  } finally {
    tessellator.dispose();
  }
});

test("a collected layer's kept triangles go with it", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const { tessellator, parts, kept } = counting({ slowMs: 0 });
  try {
    const keep = (): WeakRef<ShapeLayer> => {
      const layer = squares(40).layers[0];
      parts.partsOf(layer);
      return new WeakRef(layer);
    };
    const layer = keep();
    assert.equal(kept.size, 1);

    for (let i = 0; i < 20 && kept.size > 0; i++) {
      await setImmediate();
      gc();
    }

    assert.equal(layer.deref(), undefined);
    assert.equal(kept.size, 0);
  } finally {
    tessellator.dispose();
  }
});

/** Every way a drawing's layers are drawn: as they are, or each made into others, as of a version. */
const slice = { x: axis(0, 10, 40, 60, 2), y: axis(0, 10, 40, 60, 2), key: "2x2" };
const WAYS: [string, (layers: ShapeLayer[], version: number) => ShapeLayer[]][] = [
  ["plain", (layers) => layers],
  ["mirrored", (layers, version) => facing(layers, true, version)],
  ["settled", (layers, version) => settleGradients(layers, 2, 1, 0, 1, version)],
  ["sliced", (layers, version) => sliceLayers(layers, slice, null, version)],
  ["masking", (layers, version) => maskLayers(layers, version, 1, 0, 0, 1, 1)],
];

test("what is kept of a drawing as it changes is what is made of it anew, whichever way it is drawn", () => {
  const tessellator = new Tessellator();
  const { tessellate } = tessellator;
  const key = Float64Array.of(1, 0, 0, 1, 1);
  /** All that a view of its own keeps, and the numbers it would draw of `layers`. */
  const view = () => {
    const geometries = new Geometries();
    const lines = new LineCache(geometries, tessellate);
    const parts = new Parts(
      geometries,
      tessellate,
      lines,
      new KeptParts({ slowMs: 0, leastBytes: 0 }),
    );
    const read = (id: number) => {
      geometries.use(id);
      const data = geometries.get(id);
      assert.ok(data);
      const { positions, indices, colors, texels, depths } = data;
      return [positions, indices, colors, texels ?? [], depths ?? []].map((a) => a.join());
    };
    const drawn = (layers: ShapeLayer[], masking: boolean) =>
      layers.map((layer) => {
        const ids = parts.partsOf(layer, masking).map((part) => part.handle.id);
        if (!masking && layer.strokes.length > 0) {
          const taken = lines.of(layer).painted
            ? lines.pieces(layer, key, null, true)?.map((piece) => piece.handle)
            : [lines.take(layer, key, null, true)];
          ids.push(...(taken ?? []).flatMap((handle) => (handle ? [handle.id] : [])));
        }

        return ids.map(read);
      });
    return { geometries, parts, drawn };
  };
  try {
    for (const [way, layersOf] of WAYS) {
      const masking = way === "masking";
      for (let seed = 1; seed <= 25; seed++) {
        const random = numbers(seed);
        const d = new Drawing();
        const o = new ShapeObject(null, "script");
        o.drawing = d;
        const { geometries, parts, drawn } = view();
        for (let i = 0; i < 50; i++) {
          randomCommand(d, random);
          if (random() < 0.4) {
            continue;
          }

          const layers = layersOf(d.layers, d.version);
          parts.dropUndrawn(o, layers, d.version);
          const kept = drawn(layers, masking);
          const fresh = view().drawn(layersOf(copied(d.layers), 1), masking);
          assert.deepEqual(kept, fresh, `${way}, seed ${seed}, command ${i}`);
          geometries.endFrame();
          parts.endFrame();
        }
      }
    }
  } finally {
    tessellator.dispose();
  }
});
