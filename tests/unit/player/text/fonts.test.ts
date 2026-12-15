// The CSS font a device font is drawn in: by its name, then by the kind
// the browser falls back to where the machine has no font of that name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasFonts } from "../../../../packages/player/dist/index.js";
import { cssFont } from "../../../../packages/player/dist/text/fonts.js";

test("Flash's own device fonts are the browser's of their kind", () => {
  assert.equal(cssFont("_sans", 12, false, false), '12px "Arial", "Helvetica", sans-serif');
  assert.equal(cssFont("_serif", 12, true, false), 'bold 12px "Times New Roman", "Times", serif');
  assert.equal(
    cssFont("_typewriter", 12, false, true),
    'italic 12px "Courier New", "Courier", monospace',
  );
});

test("a well-known system font falls back to a font of its kind", () => {
  assert.equal(cssFont("Tahoma", 11, false, false), '11px "Tahoma", sans-serif');
  assert.equal(cssFont("VERDANA", 11, false, false), '11px "VERDANA", sans-serif');
  assert.equal(cssFont("Courier New", 11, false, false), '11px "Courier New", monospace');
});

test("any other font falls back to serif, as Flash's default is", () => {
  assert.equal(cssFont("Georgia", 11, false, false), '11px "Georgia", serif');
  assert.equal(cssFont("No Such Font", 11, false, false), '11px "No Such Font", serif');
});

test("the canvas adapter uses one lazy surface, shrinking before growing in the other direction", () => {
  const sizes: string[] = [];
  const calls: string[] = [];
  const context = {
    font: "",
    fillStyle: "",
    textBaseline: "",
    textAlign: "",
    direction: "",
    letterSpacing: "",
    measureText(text: string) {
      calls.push(`${text} ${this.font} ${this.letterSpacing} ${this.direction}`);
      return {
        width: 10,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: 10,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
      };
    },
    clearRect() {
      calls.push("clear");
    },
    fillText(text: string, x: number, y: number) {
      assert.equal(this.fillStyle, "#ffffff");
      assert.equal(this.textBaseline, "alphabetic");
      this.measureText(text);
      calls.push(`${this.textAlign} ${x} ${y}`);
    },
    getImageData(_x: number, _y: number, w: number, h: number) {
      return { data: new Uint8ClampedArray(w * h * 4) };
    },
  };
  const fonts = canvasFonts((w, h) => {
    function resized() {
      sizes.push(`${w}×${h}`);
      context.font = context.letterSpacing = context.direction = context.textAlign = "";
    }

    resized();
    return {
      get width() {
        return w;
      },
      set width(v) {
        w = v;
        resized();
      },
      get height() {
        return h;
      },
      set height(v) {
        h = v;
        resized();
      },
      getContext: () => context,
    };
  });
  assert.deepEqual(sizes, []);
  const font = "12px serif";
  assert.equal(fonts.measureText(font, "A", 0)?.width, 10);
  const box = { width: 8, height: 500, x: 1.25, y: 8, letterSpacing: 0.5, rtl: true };
  for (const [width, height] of [
    [8, 500],
    [600, 8],
    [600, 9],
    [10, 300],
  ]) {
    const data = fonts.rasterize(font, "B", { ...box, width, height });
    assert.equal(data?.length, width * height * 4);
  }

  assert.deepEqual(sizes, ["1×1", "256×1", "256×500", "256×256", "600×256", "256×256", "256×300"]);
  const draw = ["B 12px serif 0.5px rtl", "left 1.25 8"];
  assert.deepEqual(calls, [
    "A 12px serif 0px inherit",
    ...draw,
    ...draw,
    "clear",
    ...draw,
    ...draw,
  ]);
});
