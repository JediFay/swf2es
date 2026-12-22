// Drawings of random commands, the same for a seed, for tests of what is kept of a drawing as it
// changes.
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import type { GradientFill, ShapeLayer } from "../../../../packages/player/dist/display/shapes.js";

/** Numbers from 0 up to 1, the same every time for a `seed`. */
export function numbers(seed: number): () => number {
  let state = (seed * 7919) % 2147483647;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

const image = new BitmapStore(4, 4, true, 0xff336699);
const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
/** A gradient across a box `height` high: of none, its matrix collapses the plane. */
const gradient = (height: number): GradientFill => ({
  type: "gradient",
  radial: false,
  spread: 0,
  linearRgb: false,
  focal: 0,
  stops: [
    { ratio: 0, color: 0xffff0000 },
    { ratio: 255, color: 0xff0000ff },
  ],
  matrix: { a: 0.05, b: 0, c: 0, d: height / 1638.4, tx: 30, ty: 30 },
});

/** One of the commands a script draws with, chosen and given its numbers by `random`. */
export function randomCommand(d: Drawing, random: () => number): void {
  const p = () => Math.round(random() * 60);
  const paints = [
    { type: "solid" as const, color: 0xff112233 },
    gradient(random() < 0.5 ? 0 : 20),
    { type: "image" as const, image, matrix, repeat: true, smooth: false },
  ];
  const paint = paints[Math.floor(random() * 3)];
  switch (Math.floor(random() * 18)) {
    case 0:
    case 1:
      d.beginFill(random() < 0.7 ? paints[0] : paint);
      break;
    case 2:
      d.endFill();
      break;
    case 3:
      d.moveTo(p(), p());
      break;
    case 4:
      d.curveTo(p(), p(), p(), p());
      break;
    case 5:
      d.cubicCurveTo(p(), p(), p(), p(), p(), p());
      break;
    case 6:
    case 7:
      d.lineStyle(
        random() < 0.3
          ? null
          : {
              width: Math.floor(random() * 4) * 40,
              color: random() < 0.5 ? 0xff445566 : 0x80445566,
              startCap: 0,
              endCap: 0,
              join: 0,
              miterLimit: 3,
              noHScale: random() < 0.2,
              noVScale: false,
              pixelHinting: false,
              noClose: false,
              fill: null,
            },
      );
      break;
    case 8:
      if (paint.type !== "solid") {
        d.lineGradient(paint);
      }
      break;
    case 9:
      if (paint.type !== "solid") {
        d.lineBitmap(paint);
      }
      break;
    case 10: {
      const commands = random() < 0.1 ? [] : [1];
      const data = [p(), p()];
      for (let k = 0; commands.length > 0 && k < 2 + random() * 3; k++) {
        commands.push(2);
        data.push(p(), p());
      }

      d.drawPath(commands, data, random() < 0.5 ? "evenOdd" : "nonZero");
      break;
    }
    case 11:
      d.drawRect(p(), p(), (random() < 0.5 ? 1 : -1) * (5 + p()), 5 + p());
      break;
    case 12:
      d.drawRoundRect(p(), p(), 5 + p(), 5 + p(), 10, 10);
      break;
    case 13:
      d.drawTriangles(
        [p(), p(), p(), p(), p(), p(), p(), p()],
        random() < 0.5 ? [0, 1, 2, 1, 2, 3] : null,
        random() < 0.5 ? [0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1] : null,
        Math.floor(random() * 3) - 1,
      );
      break;
    case 14:
      if (random() < 0.15) {
        d.clear();
      }
      break;
    case 15:
      if (random() < 0.15) {
        const other = new Drawing();
        for (let k = 0; k < 8; k++) {
          randomCommand(other, random);
        }

        d.copyFrom(other);
      }
      break;
    default:
      d.lineTo(p(), p());
  }
}

/** `layers` as they are now, which nothing was made of yet. */
export function copied(layers: ShapeLayer[]): ShapeLayer[] {
  return layers.map(({ version: _, ...layer }) => ({
    ...layer,
    fills: layer.fills.map((f) => ({ ...f, contours: f.contours.map((c) => c.slice()) })),
    strokes: layer.strokes.map((s) => ({
      ...s,
      paths: s.paths.map((path) => path.slice()),
      closes: s.closes?.map((close) => ({ ...close })),
    })),
    meshes: layer.meshes?.slice(),
  }));
}
