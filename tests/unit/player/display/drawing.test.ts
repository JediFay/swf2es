// The Graphics recorder on its own: what a drawing's layers hold, and the
// edges Flash has around them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import { graphicsData } from "../../../../packages/player/dist/display/graphicsdata.js";
import { axis, sliceLayers } from "../../../../packages/player/dist/display/scale9.js";
import {
  facing,
  LINE,
  MOVE,
  type ShapeLayer,
} from "../../../../packages/player/dist/display/shapes.js";
import { numbers, randomCommand } from "./random-drawing.ts";

const red = { type: "solid" as const, color: 0xffff0000 };

test("a fill's contours close, a drawPath's winding is the fill's, and copying from itself empties the drawing, as in Flash", () => {
  const d = new Drawing();
  d.beginFill(red);
  d.drawRect(0, 0, 10, 10);
  d.endFill();
  assert.equal(d.layers.length, 1);
  assert.equal(d.layers[0].fills[0].winding, "evenOdd");
  assert.deepEqual(d.bounds(true), { xMin: 0, yMin: 0, xMax: 10, yMax: 10 });

  d.beginFill(red);
  d.drawPath([1, 2, 2, 2], [0, 0, 20, 0, 20, 20, 0, 20], "nonZero");
  // Another rule in the same fill: an entry of its own, the first's rule kept.
  d.drawPath([1, 2, 2, 2], [30, 0, 40, 0, 40, 10, 30, 10], "evenOdd");
  d.endFill();
  // On in the first layer, which holds fills alone, after the first fill's entry.
  assert.equal(d.layers.length, 1);
  assert.equal(d.layers[0].fills.length, 3);
  assert.equal(d.layers[0].fills[1].winding, "nonZero");
  assert.equal(d.layers[0].fills[2].winding, "evenOdd");

  // Copied from another: the layers come over, winding included.
  const copy = new Drawing();
  copy.copyFrom(d);
  assert.equal(copy.layers.length, 1);
  assert.equal(copy.layers[0].fills[1].winding, "nonZero");
  assert.deepEqual(copy.bounds(false), { xMin: 0, yMin: 0, xMax: 40, yMax: 20 });

  // Copied from itself: cleared first, so nothing is left to copy, as Flash has it.
  d.copyFrom(d);
  assert.equal(d.layers.length, 0);

  // A move alone has no extent; a line from it does, its width counted when asked.
  const e = new Drawing();
  e.lineStyle({
    width: 40,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  });
  e.moveTo(50, 50);
  assert.equal(e.bounds(true), null);
  e.lineTo(60, 50);
  assert.deepEqual(e.bounds(false), { xMin: 50, yMin: 50, xMax: 60, yMax: 50 });
  assert.deepEqual(e.bounds(true), { xMin: 49, yMin: 49, xMax: 61, yMax: 51 });
});

test("a fill after lines begins a layer, and the lines drawn till the next fill go over it, as Flash draws them", () => {
  const line = (color: number) => ({
    width: 80,
    color,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  });
  const blue = { type: "solid" as const, color: 0xff0000ff };
  const colors = (d: Drawing) =>
    d.layers.map((l) => [
      l.fills.map((f) => (f.fill.type === "solid" ? f.fill.color : 0)),
      l.strokes.map((s) => s.line.color),
    ]);

  // A line open as a fill begins goes on over it; one that drew nothing is
  // taken away when the next begins.
  const d = new Drawing();
  d.lineStyle(line(0xff000000));
  d.beginFill(red);
  d.drawRect(10, 10, 40, 40);
  d.beginFill(blue);
  d.lineStyle(line(0xff00ff00));
  d.drawRect(30, 30, 40, 40);
  d.endFill();
  assert.deepEqual(colors(d), [
    [[0xffff0000], [0xff000000]],
    [[0xff0000ff], [0xff00ff00]],
  ]);

  // A line drawn before any fill stays under it, its own layer; one after
  // endFill over the fill before, the next fill's line not yet begun.
  const e = new Drawing();
  e.lineStyle(line(0xff000000));
  e.moveTo(0, 40);
  e.lineTo(90, 40);
  e.beginFill(blue);
  e.drawRect(30, 30, 40, 40);
  e.endFill();
  e.lineStyle(line(0xff00ff00));
  e.moveTo(40, 0);
  e.lineTo(40, 90);
  e.lineStyle(null);
  e.beginFill(red);
  e.drawRect(35, 60, 20, 20);
  assert.deepEqual(colors(e), [
    [[], [0xff000000]],
    [[0xff0000ff], [0xff000000, 0xff00ff00]],
    [[0xffff0000], []],
  ]);
});

test("fills one after another share a layer, in order, while it holds no lines, triangles or meshes", () => {
  const blue = { type: "solid" as const, color: 0xff0000ff };
  const d = new Drawing();
  for (const fill of [red, blue, red]) {
    d.beginFill(fill);
    d.drawRect(0, 0, 10, 10);
  }

  d.endFill();
  assert.equal(d.layers.length, 1);
  assert.deepEqual(
    d.layers[0].fills.map((f) => (f.fill.type === "solid" ? f.fill.color : 0)),
    [0xffff0000, 0xff0000ff, 0xffff0000],
  );

  // At most SHARED_FILLS, 256, go on in one layer; the next begins another.
  const many = new Drawing();
  for (let i = 0; i < 300; i++) {
    many.beginFill(i % 2 ? red : blue);
    many.drawRect(i, 0, 1, 1);
  }

  many.endFill();
  assert.deepEqual(
    many.layers.map((l) => l.fills.length),
    [256, 44],
  );

  // An empty fill ended by drawTriangles goes from the shared layer alone: the fills before stay.
  const e = new Drawing();
  e.beginFill(red);
  e.drawRect(0, 0, 10, 10);
  e.beginFill(blue);
  e.drawTriangles([0, 0, 10, 0, 0, 10], null, null, 0);
  assert.equal(e.layers[0].fills.length, 1);
  assert.equal(e.layers[0].fills[0].fill, red);
  // The triangles a layer of their own, which a fill after does not go on in.
  assert.ok(e.layers[1].extent);
  e.beginFill(red);
  e.drawRect(0, 0, 10, 10);
  assert.notEqual(e.layers.at(-1), e.layers[1]);
});

test("an open contour is closed with a line in the line style of the time, kept apart from the paths, as in Flash", () => {
  const line = (color: number) => ({
    width: 80,
    color,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  });
  const triangle = (d: Drawing) => {
    d.lineStyle(line(0xff000000));
    d.beginFill(red);
    d.moveTo(10, 10);
    d.lineTo(80, 10);
    d.lineTo(80, 80);
  };

  // Closed on the path's end while open, out of the bounds; endFill keeps
  // it, and a move after keeps it for good.
  const d = new Drawing();
  triangle(d);
  const stroke = d.layers[0].strokes[0];
  assert.deepEqual(stroke.paths.at(-1), [MOVE, 10, 10, LINE, 80, 10, LINE, 80, 80]);
  assert.deepEqual(stroke.closes, [{ at: 1, x: 10, y: 10 }]);
  assert.deepEqual(d.bounds(true), { xMin: 8, yMin: 8, xMax: 82, yMax: 82 });
  d.endFill();
  d.moveTo(0, 0);
  d.lineTo(5, 5);
  assert.deepEqual(stroke.closes, [{ at: 1, x: 10, y: 10 }]);

  // A line on from the pen after endFill takes it away.
  const e = new Drawing();
  triangle(e);
  e.endFill();
  e.lineTo(10, 80);
  assert.deepEqual(e.layers[0].strokes[0].closes, []);

  // A new line style while the fill is open takes it up; none, and there is none.
  const f = new Drawing();
  triangle(f);
  f.lineStyle(line(0xff00ff00));
  f.endFill();
  assert.deepEqual(f.layers[0].strokes[0].closes, []);
  assert.deepEqual(f.layers[0].strokes[1].closes, [{ at: 0, x: 10, y: 10 }]);
  const g = new Drawing();
  triangle(g);
  g.lineStyle(null);
  g.endFill();
  assert.deepEqual(g.layers[0].strokes[0].closes, []);

  // A contour along one line has none, nor does one drawPath drew.
  const h = new Drawing();
  h.lineStyle(line(0xff000000));
  h.beginFill(red);
  h.moveTo(10, 45);
  h.lineTo(80, 45);
  h.lineTo(45, 45);
  h.drawPath([1, 2, 2], [10, 10, 80, 10, 80, 80], "evenOdd");
  h.lineTo(10, 80);
  h.endFill();
  assert.equal(h.layers[0].strokes[0].closes, undefined);
});

test("drawPath's lines are a stroke of their own, its calls in a row one, as Flash keeps them", () => {
  const line = {
    width: 40,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const d = new Drawing();
  d.lineStyle(line);
  d.lineTo(5, 5);
  d.drawPath([1, 2], [0, 0, 20, 0], "evenOdd");
  d.moveTo(1, 1);
  d.drawPath([2], [40, 20], "evenOdd");
  d.lineTo(9, 9);
  const lines = d.layers[0].strokes.map((s) => [
    Boolean(s.path),
    s.paths.filter((p) => p.length > 3),
  ]);
  assert.deepEqual(lines, [
    [false, [[MOVE, 0, 0, LINE, 5, 5]]],
    [
      true,
      [
        [MOVE, 0, 0, LINE, 20, 0],
        [MOVE, 1, 1, LINE, 40, 20],
      ],
    ],
    [false, [[MOVE, 40, 20, LINE, 9, 9]]],
  ]);

  // Copied, they stay apart; and a call that draws nothing leaves the line on as it was.
  const copy = new Drawing();
  copy.copyFrom(d);
  assert.deepEqual(
    copy.layers[0].strokes.map((s) => Boolean(s.path)),
    [false, true, false],
  );
  const e = new Drawing();
  e.lineStyle(line);
  e.drawPath([], [], "evenOdd");
  e.lineTo(5, 5);
  assert.deepEqual(
    e.layers[0].strokes.map((s) => Boolean(s.path)),
    [false],
  );
});

test("drawTriangles' triangles are a layer of fills of their own, the line around each, the fill going on after, as adl draws them", () => {
  const line = {
    width: 40,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const d = new Drawing();
  d.lineStyle(line);
  d.beginFill(red);
  d.moveTo(0, 0);
  d.lineTo(50, 0);
  d.lineTo(50, 20);
  // The second clockwise, culled; the third's index past the vertices ends them.
  d.drawTriangles([0, 0, 40, 0, 0, 40, 40, 40], [3, 1, 2, 0, 1, 2, 0, 1, 9], null, 1);
  d.lineTo(50, 50);
  d.endFill();

  const [before, triangles, after] = d.layers;
  assert.equal(d.layers.length, 3);
  // The open contour ends at them, its closing line kept.
  assert.deepEqual(before.fills[0].contours.at(-1), [MOVE, 0, 0, LINE, 50, 0, LINE, 50, 20]);
  assert.deepEqual(before.strokes[0].closes, [{ at: 1, x: 0, y: 0 }]);
  assert.deepEqual(triangles.fills, [
    {
      fill: red,
      contours: [[MOVE, 40, 40, LINE, 40, 0, LINE, 0, 40, LINE, 40, 40]],
      winding: "evenOdd",
    },
  ]);
  assert.deepEqual(triangles.strokes[0].paths, [
    [MOVE, 40, 40, LINE, 40, 0, LINE, 0, 40, LINE, 40, 40],
  ]);
  assert.equal(triangles.strokes[0].triangles, true);
  // The bounds count the culled one, the line's width too.
  assert.deepEqual(triangles.extent, [0, 0, 40, 40, 1]);
  // On from the pen, closing to where the contour began.
  assert.deepEqual(after.fills[0].contours, [[MOVE, 0, 0, LINE, 50, 20, LINE, 50, 50]]);
  assert.deepEqual(after.strokes[0].paths, [[MOVE, 50, 20, LINE, 50, 50]]);
  assert.deepEqual(after.strokes[0].closes, [{ at: 0, x: 0, y: 0 }]);
  // Mirrored on the screen, adl culls the other: the layers as drawn there, the rest as they were.
  const outline = [MOVE, 0, 0, LINE, 40, 0, LINE, 0, 40, LINE, 0, 0];
  const turned = facing(d.layers, true, d.version);
  assert.equal(facing(d.layers, false, d.version), d.layers);
  assert.equal(facing(d.layers, true, d.version), turned);
  assert.equal(turned[0], before);
  assert.equal(turned[2], after);
  assert.deepEqual(turned[1].fills, [{ fill: red, contours: [outline], winding: "evenOdd" }]);
  assert.deepEqual(turned[1].strokes, [{ line, paths: [outline], triangles: true }]);
  assert.equal(turned[1].extent, triangles.extent);

  // A bitmap fill with u, v and t: a mesh, three vertices a triangle; a solid one draws nothing.
  const store = new BitmapStore(2, 2, true, 0xffffffff);
  const t = new Drawing();
  t.beginFill({
    type: "image",
    image: store,
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    repeat: true,
    smooth: false,
  });
  t.drawTriangles([0, 0, 10, 0, 0, 10], null, [0, 0, 1, 1, 0, 0.5, 0, 1, 1], 0);
  t.endFill();
  assert.equal(t.layers.length, 1);
  assert.deepEqual(t.layers[0].meshes, [
    {
      image: store,
      repeat: true,
      smooth: false,
      positions: new Float32Array([0, 0, 10, 0, 0, 10]),
      uvt: new Float32Array([0, 0, 1, 1, 0, 0.5, 0, 1, 1]),
    },
  ]);
  const s = new Drawing();
  s.lineStyle(line);
  s.beginFill(red);
  s.drawTriangles([0, 0, 10, 0, 0, 10], null, [0, 0, 1, 1, 0, 1, 0, 1, 1], 0);
  assert.deepEqual(s.layers[0].fills, []);
  assert.deepEqual(s.layers[0].strokes, []);
  assert.deepEqual(s.bounds(false), { xMin: 0, yMin: 0, xMax: 10, yMax: 10 });
});

test("a gradient set on a line strokes on from the pen with it; a bitmap only while the line has drawn nothing, as in adl", () => {
  const line = {
    width: 80,
    color: 0xff00a000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const gradient = {
    type: "gradient" as const,
    radial: false,
    focal: 0,
    stops: [
      { ratio: 0, color: 0xffff0000 },
      { ratio: 255, color: 0xff0000ff },
    ],
    spread: 0,
    linearRgb: false,
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
  };
  const bitmap = {
    type: "image" as const,
    image: new BitmapStore(2, 2, true, 0xff000000),
    matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
    repeat: true,
    smooth: false,
  };

  // No line: nothing.
  const none = new Drawing();
  none.lineGradient(gradient);
  none.lineBitmap(bitmap);
  assert.equal(none.layers.length, 0);

  const d = new Drawing();
  d.lineStyle(line);
  d.moveTo(0, 0);
  d.lineTo(10, 0);
  d.lineGradient(gradient);
  d.lineTo(20, 10);
  // Set mid-path, a bitmap leaves the line as it is.
  d.lineBitmap(bitmap);
  d.lineTo(30, 0);
  const strokes = d.layers[0].strokes;
  assert.equal(strokes.length, 2);
  assert.equal(strokes[0].paint, undefined);
  assert.equal(strokes[1].paint, gradient);
  assert.deepEqual(strokes[1].paths, [[MOVE, 10, 0, LINE, 20, 10, LINE, 30, 0]]);

  // Before anything is drawn, it fills the line, and goes on with it into a fill's layer.
  const b = new Drawing();
  b.lineStyle(line);
  b.lineBitmap(bitmap);
  b.moveTo(0, 0);
  b.lineTo(10, 0);
  b.beginFill(red);
  b.lineTo(10, 10);
  assert.equal(b.layers[0].strokes[0].paint, bitmap);
  assert.equal(b.layers[1].strokes[0].paint, bitmap);

  // Copied with its paint.
  const copy = new Drawing();
  copy.copyFrom(b);
  assert.equal(copy.layers[1].strokes[0].paint, bitmap);
});

test("a layer's version moves on with every change of it, and only the last layers' ever do", () => {
  const written = (layer: ShapeLayer) =>
    JSON.stringify({ ...layer, version: 0 }, (_, value) =>
      value instanceof BitmapStore ? "image" : value,
    );
  for (let seed = 1; seed <= 200; seed++) {
    const random = numbers(seed);
    const d = new Drawing();
    const known = new Map<ShapeLayer, { version: number | undefined; content: string }>();
    for (let i = 0; i < 80; i++) {
      const before = d.layers.map((layer) => layer.version);
      randomCommand(d, random);
      if (random() < 0.4) {
        continue;
      }

      for (const [k, layer] of d.layers.entries()) {
        const { version } = layer;
        const content = written(layer);
        const last = known.get(layer);
        assert.ok(version !== undefined && version <= d.version);
        assert.ok(last?.version !== version || last.content === content, `seed ${seed}, ${i}`);
        assert.ok(!last || k >= before.length - 2 || before[k] === version, `seed ${seed}, ${i}`);
        known.set(layer, { version, content });
      }
    }
  }
});

test("a layer drawn already takes no more past a few dozen fills, lines or a line's paths", () => {
  const red = { type: "solid" as const, color: 0xffff0000 };
  const line = {
    width: 20,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const pieces: [string, (d: Drawing, i: number) => void][] = [
    [
      "fills",
      (d, i) => {
        d.beginFill(red);
        d.drawRect(i, 0, 1, 1);
        d.endFill();
      },
    ],
    [
      "lines",
      (d, i) => {
        d.lineStyle(line);
        d.moveTo(i, 0);
        d.lineTo(i, 9);
      },
    ],
    [
      "paths",
      (d, i) => {
        if (i === 0) {
          d.lineStyle(line);
        }

        d.moveTo(i, 0);
        d.lineTo(i, 9);
      },
    ],
  ];
  for (const [name, draw] of pieces) {
    const many = (d: Drawing) =>
      d.layers.map(
        ({ fills, strokes }) => fills.length + strokes.reduce((n, s) => n + s.paths.length, 0),
      );
    const drawn = new Drawing();
    const atOnce = new Drawing();
    for (let i = 0; i < 320; i++) {
      draw(drawn, i);
      drawn.shown();
      draw(atOnce, i);
    }

    // A line's paths count one begun with its style, which draws nothing.
    assert.ok(Math.max(...many(drawn)) <= 64, `${name}: ${many(drawn)}`);
    assert.ok(atOnce.layers.length <= 2, name);
  }
});

test("a painted line drawn on between frames stays one stroke, as its paint is sliced by them all", () => {
  const gradient = {
    type: "gradient" as const,
    radial: false,
    stops: [
      { ratio: 0, color: 0xffff0000 },
      { ratio: 255, color: 0xff0000ff },
    ],
    focal: 0,
    spread: 0,
    linearRgb: false,
    matrix: { a: 0.06, b: 0, c: 0, d: 0.06, tx: 50, ty: 50 },
  };
  const line = {
    width: 20,
    color: 0xff000000,
    startCap: 0,
    endCap: 0,
    join: 0,
    miterLimit: 3,
    noHScale: false,
    noVScale: false,
    pixelHinting: false,
    noClose: false,
    fill: null,
  };
  const slice = { x: axis(0, 20, 80, 100, 2), y: axis(0, 20, 80, 100, 2), key: "2x2" };
  const sliced = (shown: boolean) => {
    const d = new Drawing();
    d.lineStyle(line);
    d.lineGradient(gradient);
    for (let i = 0; i < 100; i++) {
      d.moveTo(i, (i * 37) % 100);
      d.lineTo(i + 4, ((i * 37) % 100) + 3);
      if (shown) {
        d.shown();
      }
    }

    return sliceLayers(d.layers, slice, null, d.version).flatMap(({ strokes }) =>
      strokes.map(({ paint, paths }) => ({ paint, paths })),
    );
  };
  assert.deepEqual(sliced(true), sliced(false));
});

test("a drawing reads back and measures the same however often it was drawn meanwhile", () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const read = (d: Drawing) => {
    const out: Parameters<typeof graphicsData>[4] = [];
    graphicsData(d.layers, identity, new WeakSet(), true, out);
    return [out, d.bounds(true), d.bounds(false, true)];
  };
  let ended = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const drawn = new Drawing();
    const undrawn = new Drawing();
    // The same few commands over and over, then others: enough alike for layers to end.
    for (let i = 0; i < 240; i++) {
      const few = seed * 10 + Math.floor(i / 80);
      const [one, other] = [numbers(few), numbers(few)];
      for (let k = 0; k < 4; k++) {
        randomCommand(drawn, one);
        randomCommand(undrawn, other);
      }

      drawn.shown();
    }

    ended += drawn.layers.length > undrawn.layers.length ? 1 : 0;
    assert.deepEqual(read(drawn), read(undrawn), `seed ${seed}`);
  }

  assert.ok(ended > 20, `${ended} drawings of more layers`);
});
