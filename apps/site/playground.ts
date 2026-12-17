// Two small SWFs for the scripting playground. The AS3 movie exports a
// class, the AVM1 movie places a named clip on the root timeline.
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { flashAssembler, script } from "../../tests/avm1-script.ts";
import { compiler } from "../../tests/player/scripts.ts";
import * as w from "../../tests/swf-writer.ts";

const hero = [
  "      xx        ",
  "      x         ",
  "    wwwwwwww    ",
  "   wwhhhhhhhh   ",
  "  bwkkkkkkkkhb  ",
  "  bwkcckkcckhb  ",
  "  bwkcckkcckhb  ",
  "   bbbbbbbbbb   ",
  "rrr rrrrrrrr    ",
  " rrr bwxxwb hh  ",
  "rr  hbwxxwb bb  ",
  "    bbwwwwb     ",
  "      kk kk     ",
  "     www www    ",
  "     bbb bbb    ",
];
const saucer = [
  "      ccccc      ",
  "    ccwhhhbcc    ",
  "   cwhkkkkkhbc   ",
  "   chkrkkkrkhc   ",
  "  bbbbbbbbbbbbb  ",
  " wwwwwwwwwwwwwww ",
  "hxxhhhxxhhhxxhhhh",
  " bbbbbbbbbbbbbbb ",
  "    kkkkkkkkk    ",
  "      ccccc      ",
];

const colors: Record<string, number> = {
  k: 0x131833,
  w: 0xffffff,
  h: 0xe0edff,
  b: 0x8097ea,
  c: 0x30fff3,
  r: 0xff5476,
  x: 0xffcd65,
};

// DefineBitsLossless2 with a nearest-neighbour fill. Pixel coordinates
// stay integral, including the registration point at the character's centre.
function pixels(id: number, grid: number[][], scale: number, centered = false): Uint8Array[] {
  const width = grid[0].length;
  const height = grid.length;
  const argb = grid.flatMap((row) =>
    row.flatMap((rgb) => [rgb ? 255 : 0, rgb >> 16, rgb >> 8, rgb]),
  );
  const header = [id, 0, 5, width, 0, height, 0];
  const size = scale * 20;
  const x = centered ? (-width * size) / 2 : 0;
  const y = centered ? (-height * size) / 2 : 0;
  const right = x + width * size;
  const bottom = y + height * size;

  return [
    w.tag(36, new Uint8Array([...header, ...deflateSync(new Uint8Array(argb))]), true),
    w.shape({
      id: id + 1,
      bounds: [x, right, y, bottom],
      fills: [{ bitmap: id, type: 0x43, matrix: { a: size, d: size, tx: x, ty: y } }],
      paths: [
        {
          fill1: 1,
          commands: [
            { move: [x, y] },
            { line: [right, y] },
            { line: [right, bottom] },
            { line: [x, bottom] },
            { line: [x, y] },
          ],
        },
      ],
    }),
  ];
}

/** A moonlit valley, drawn once at build time. */
function valley(): number[][] {
  const sky = Array.from({ length: 90 }, (_, y) =>
    Array.from({ length: 160 }, (_, x) => {
      const t = Math.min(1, y / 72);
      let color =
        (25 + Math.floor(166 * t * t)) * 65536 +
        (30 + Math.floor(69 * t)) * 256 +
        84 +
        Math.floor(105 * t);
      if ((x - 126) ** 2 + (y - 22) ** 2 <= 100 && (x - 130) ** 2 + (y - 19) ** 2 > 78) {
        color = 0xffecba;
      } else if ((x * 37 + y * 157 + x * y * 17) % 211 === 3 && y < 50) {
        color = 0xabbffe;
      }
      if (y > 56 + 8 * Math.sin(x / 11) - 5 * Math.sin(x / 4)) {
        color = 0x664ca7;
      }
      if (y > 64 - 9 * Math.sin(x / 17) + 4 * Math.sin(x / 6)) {
        color = 0x413b87;
      }
      if (y > 72 + 9 * Math.cos((x - 80) / 29) + 2 * Math.sin(x / 5)) {
        color = 0x252658;
      }

      return color;
    }),
  );

  for (const [x, y] of [
    [22, 15],
    [115, 39],
    [65, 11],
    [43, 36],
    [149, 25],
  ]) {
    sky[y][x] = 0xffffff;
    sky[y - 1][x] = sky[y + 1][x] = sky[y][x - 1] = sky[y][x + 1] = 0xffdaac;
  }

  for (let x = 0; x < 160; x += 7) {
    const top = 72 - Math.floor((x - 80) ** 2 / 340) + ((x * 5) % 9);

    for (let y = top; y < 90; y++) {
      const radius = Math.floor((y - top) / 4) + ((y - top) % 4) / 2;
      sky[y].fill(0x131837, Math.max(0, Math.ceil(x - radius)), Math.floor(x + radius) + 1);
    }
  }

  return sky;
}

export function playgroundMovies(out: string): Map<string, Uint8Array> {
  const abc = compiler(out)(
    "Hero",
    readFileSync(new URL("./demos/Hero.as", import.meta.url), "utf8"),
  );
  const scene = [
    w.backgroundColor(0x080a10),
    ...pixels(1, valley(), 3),
    w.place({ character: 2, depth: 1, matrix: { tx: 0 } }),
  ];
  const character = (rows: string[]) => [
    ...pixels(
      3,
      rows.map((row) => Array.from(row, (pixel) => colors[pixel] ?? 0)),
      5,
      true,
    ),
    w.sprite(5, 1, [
      w.place({ character: 4, depth: 1, matrix: { tx: 0 } }),
      w.showFrame(),
      w.end(),
    ]),
  ];
  const stage = { width: 480, height: 270, frameRate: 30, frameCount: 1 };
  const actions = script(
    `stop();
    ship.blur = new flash.filters.BlurFilter();
    ship.toggleBlur = function() {
      this.filters = this.filters.length ? [] : [this.blur];
      trace(this.filters.length ? "Blur on" : "Blur off");
    };`,
    8,
  )(flashAssembler())
    .end()
    .bytes();

  return new Map([
    [
      "hero.swf",
      w.swf({
        ...stage,
        tags: [
          w.fileAttributes(true),
          w.doAbc(abc, "Hero", true),
          ...scene,
          ...character(hero),
          w.symbolClass([[5, "demo.Hero"]]),
          w.showFrame(),
          w.end(),
        ],
      }),
    ],
    [
      "saucer.swf",
      w.swf({
        ...stage,
        version: 8,
        tags: [
          w.fileAttributes(false),
          ...scene,
          ...character(saucer),
          w.place({ character: 5, depth: 2, name: "ship", matrix: { tx: 4800, ty: 2600 } }),
          w.doAction([...actions]),
          w.showFrame(),
          w.end(),
        ],
      }),
    ],
  ]);
}
