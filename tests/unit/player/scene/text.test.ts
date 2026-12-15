// How the renderer draws text: where a field clips what it lays out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TextObject } from "../../../../packages/player/dist/display/display.js";
import { DeviceGlyphs } from "../../../../packages/player/dist/scene/device-glyphs.js";
import {
  deviceRasterScale,
  deviceTextResolution,
  fieldItems,
  overruns,
} from "../../../../packages/player/dist/scene/text.js";
import { Textures } from "../../../../packages/render/dist/index.js";

test("blank, declined and incomplete glyphs alone keep neither a page nor font tables", () => {
  const glyphs = new DeviceGlyphs(new Textures());
  const state = glyphs as unknown as { page: Uint8Array; cells: Map<string, unknown> };
  let calls = 0;
  const provider = {
    measureText: (_font: string, char: string) => {
      calls++;
      return {
        width: 248,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: char === " " ? 0 : 248,
        actualBoundingBoxAscent: 248,
        actualBoundingBoxDescent: 0,
      };
    },
    rasterize: (_font: string, char: string) =>
      char === "A" ? null : char === "B" ? new Uint8Array(4) : new Uint8Array(250 * 250 * 4),
  };
  const font = "248px serif";
  for (let i = 0; i < 80; i++) {
    const key = `${i}:${font}`;
    assert.equal(glyphs.cell(provider, key, font, 0, " "), null);
    assert.equal(glyphs.cell(provider, key, font, 0, " "), null);
    assert.equal(glyphs.cell(provider, key, font, 1, i % 2 ? "A" : "B"), undefined);
  }

  // Reuse a blank in the same font. A new provider measures it itself.
  assert.equal(calls, 160);
  assert.equal(state.cells.size, 0);
  assert.equal(glyphs.rasterized, 0);
  assert.equal(glyphs.full, false);
  assert.equal(state.page.byteLength, 0);
  const first = glyphs.cell(provider, font, font, 0, "C");
  assert.ok(first);
  assert.deepEqual([first.x, first.y], [0, 0]);
  assert.equal(state.page.byteLength, 1024 * 256 * 4);
  assert.equal(state.cells.size, 1);
  assert.equal(glyphs.cell(provider, "other", font, 0, " "), null);
  assert.equal(glyphs.cell(provider, font, font, 0, "C"), first);
  assert.equal(state.cells.size, 1);

  glyphs.clear();
  assert.equal(state.cells.size, 0);
  assert.notEqual(glyphs.cell(provider, font, font, 0, "C"), first);
});

test("a full glyph page remains readable by both backends until the draw ends", () => {
  const textures = new Textures();
  textures.share(() => {});
  const glyphs = new DeviceGlyphs(textures);
  const pixels = new Uint8Array(256 * 256 * 4);
  const provider = {
    measureText: () => ({
      width: 254,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 254,
      actualBoundingBoxAscent: 254,
      actualBoundingBoxDescent: 0,
    }),
    rasterize: () => pixels,
  };
  const cell = (i: number) => glyphs.cell(provider, "font", "254px serif", 0, String(i));

  pixels[3] = 123;
  for (let i = 0; i < 64; i++) {
    assert.ok(cell(i));
  }
  const first = glyphs.texture();
  textures.use(first.id);
  textures.endFrame();
  glyphs.endDraw();

  // The GPU took the upload. A CPU pass still names the first
  // texture when a new character no longer fits beside the others.
  const data = textures.get(first.id);
  assert.ok(data);
  data.pixels = null;
  textures.use(first.id);
  pixels[3] = 45;
  assert.equal(cell(64), undefined);
  assert.equal(glyphs.full, true);
  assert.equal(glyphs.rollover(), true);
  assert.ok(cell(64));
  const next = glyphs.texture();
  textures.use(next.id);
  assert.notEqual(first.id, next.id);
  assert.equal(textures.read(first.id)?.pixels?.[3], 123);
  assert.equal(textures.read(next.id)?.pixels?.[3], 45);
  assert.equal(data.pixels, null);
  textures.endReads();

  // At most one extra page may be live, even when this one fills too.
  for (let i = 65; i < 128; i++) {
    assert.ok(cell(i));
  }
  assert.equal(cell(128), undefined);
  assert.equal(glyphs.rollover(), false);
  textures.executed();
  glyphs.endDraw();
  assert.equal(textures.alive(first), false);
  assert.equal(textures.alive(next), true);
  assert.equal(glyphs.full, false);
  assert.ok(cell(128));
});

test("device text resolves its largest stretch, including skew, reflection and screen pixels", () => {
  assert.equal(deviceTextResolution([1, 0, 0, 1], 1), 1);
  assert.equal(deviceTextResolution([3, 0, 0, 3], 1), 3);
  assert.equal(deviceTextResolution([1, 0, 0, -3], 2), 6);
  assert.equal(deviceTextResolution([1, 0, 2, 1], 1), Math.round((1 + Math.SQRT2) * 4096) / 4096);
  const angle = 0.2;
  assert.equal(
    deviceTextResolution([Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle)], 1),
    1,
  );
  assert.equal(deviceTextResolution([0.25, 0, 0, 0.25], 4), 1);
});

test("device text is placed at the scale it is shown, below a canvas pixel too, to a 4096th", () => {
  assert.equal(deviceTextResolution([1, 0, 0, 1], 0.9), 3686 / 4096);
  assert.equal(deviceTextResolution([1, 0, 0, 1], 1.95), 7987 / 4096);
  assert.equal(deviceTextResolution([0.5, 0, 0, 0.5], 1.5), 0.75);
  assert.equal(deviceTextResolution([0, 0, 0, 0], 1), 1 / 64);
});

test("device text caps magnification and rejects non-finite stretch without requesting huge textures", () => {
  assert.equal(deviceTextResolution([1000, 0, 0, 1000], 1), 8);
  assert.equal(deviceTextResolution([1000, 0, 0, 1000], 2), 16);
  assert.equal(deviceTextResolution([Number.POSITIVE_INFINITY, 0, 0, 1], 2), 2);
  assert.equal(deviceTextResolution([1, 0, 0, 1], Number.NaN), 1);
});

test("a device font is rasterized at its shown size to half a canvas pixel", () => {
  // 10 pixels shown at 0.9 are 9; at 0.92 and 0.88 still 9, as 9.2 and 8.8 round to it.
  assert.equal(deviceRasterScale(10, 0.9), 0.9);
  assert.equal(deviceRasterScale(10, 0.92), 0.9);
  assert.equal(deviceRasterScale(10, 0.88), 0.9);
  assert.equal(deviceRasterScale(10, 1.95), 1.95);
  assert.equal(deviceRasterScale(12, 1.95), 23.5 / 12);
  // A size of nothing, or a scale that rounds it to nothing, is rasterized as placed.
  assert.equal(deviceRasterScale(0, 1.5), 1.5);
  assert.equal(deviceRasterScale(10, 0.02), 0.02);
});

test("text a margin moves past its field's edge is clipped, though it is narrower than the field", () => {
  const field = { left: 0, top: 0, width: 100, height: 20 };
  // 30 pixels of text from an 80 pixel margin, past the 2 pixel gutter: out to 112.
  assert.equal(overruns(field, 82, 2, 30, 14), true);
  assert.equal(overruns(field, 2, 2, 30, 14), false);
  assert.equal(overruns(field, 2, -1, 30, 14), true);
});

test("text that only meets its field's edge, the field's size rounded off from twips, is not clipped", () => {
  // An autosized field of 1202 twips of text and its gutters: advanced text, thickened, had its
  // last glyph clipped by a rounding error of the field's width in pixels.
  const width = (1202 + 80) / 20;
  const inner = { left: 2, top: 2, width: width - 4, height: 20 };
  assert.equal(overruns(inner, 2, 2, 1202 / 20, 14), false);
  assert.equal(overruns(inner, 2, 2, 1203 / 20, 14), true);
});

test("device text resumes in a new run at a tab stop", () => {
  const field = new TextObject(null);
  field.model.defaultFormat = { ...field.model.defaultFormat, tabStops: [30] };
  field.model.setText("a\tb");
  const items = fieldItems(field, { advanced: false, clip: null, clipFrom: 0, clipTo: 0 });
  assert.deepEqual(
    items.filter((item) => item.kind === "device").map((item) => [item.text, item.x]),
    [
      ["a", 2],
      ["b", 32],
    ],
  );
});
