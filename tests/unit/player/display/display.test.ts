// The display list and timeline without a renderer: SWFs built with the
// test writer, played in node. The built package, as the browser loads it;
// display.js and player.js leave the renderer out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import {
  bitmapEdges,
  bounds,
  hitsPoint,
  paintBounds,
  reportedBounds,
  toStage,
} from "../../../../packages/player/dist/display/bounds.js";
import {
  BitmapObject,
  ButtonObject,
  Clips,
  Container,
  type DisplayObject,
  type MovieClip,
  ShapeObject,
  scriptChildren,
  scriptWork,
  type TextObject,
  walkList,
} from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import * as w from "../../../swf-writer.ts";

const square = (id: number) =>
  w.shape({
    id,
    bounds: [0, 1000, 0, 1000],
    fills: [0xff0000],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [1000, 0] },
          { line: [1000, 1000] },
          { line: [0, 1000] },
          { line: [0, 0] },
        ],
      },
    ],
  });

/** A movie of the frames given, each a list of tags, with squares 1 and 2 defined. */
function movie(...frames: Uint8Array[][]): Player {
  const tags = [w.fileAttributes(true), square(1), square(2)];
  for (const frame of frames) {
    tags.push(...frame, w.showFrame());
  }

  tags.push(w.end());
  return new Player(
    w.swf({ width: 200, height: 100, frameRate: 24, frameCount: frames.length, tags }),
  );
}

/** A Shape a script made: one that draws nothing. */
class Shape extends ShapeObject {
  constructor() {
    super(null);
  }
}

const depths = (clip: MovieClip) => clip.children.map((c) => c.depth);

test("disposing BitmapData leaves its reported bounds until reassignment but paints nothing", () => {
  for (const transparent of [true, false]) {
    const data = new BitmapStore(5, 6, transparent, 0xff55ff00);
    const shown = new BitmapObject(data);
    data.dispose();
    const box = { xMin: 0, yMin: 0, xMax: 5, yMax: 6 };
    assert.deepEqual(reportedBounds(shown, true), box);
    assert.deepEqual(reportedBounds(shown, false), box);
    assert.equal(hitsPoint(shown, 1, 1, false, null), true);
    assert.equal(hitsPoint(shown, 1, 1, true, null), false);
    assert.equal(paintBounds(shown, true), null);
    assert.equal(bounds(shown, true), null);
    // One given it once it is disposed has none: a point, as the empty-child-bounds case has it.
    const point = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
    assert.deepEqual(reportedBounds(new BitmapObject(data), true), point);

    shown.store = data;
    assert.deepEqual(reportedBounds(shown, true), point);
    assert.equal(data.views.size, 0);
  }
});

test("a frame that starts off (0, 0) gives the stage its size and the player its origin", () => {
  const player = new Player(
    w.swf({
      x: 100,
      y: -50,
      width: 200,
      height: 100,
      frameCount: 1,
      tags: [w.showFrame(), w.end()],
    }),
  );

  assert.deepEqual(
    [player.width, player.height, player.originX, player.originY],
    [200, 100, 100, -50],
  );
});

test("a named DefineEditText is placed as a TextField with its initial value", () => {
  const player = new Player(
    w.swf({
      width: 200,
      height: 100,
      frameCount: 1,
      tags: [
        w.editText(3, "Loading", 2000, 400, 2),
        w.place({ depth: 1, character: 3, name: "caption" }),
        w.showFrame(),
        w.end(),
      ],
    }),
  );
  const field = player.root.depths.get(1) as TextObject;

  assert.equal(field.name, "caption");
  assert.equal(field.text, "Loading");
  assert.equal(field.width, 100);
  assert.equal(field.height, 20);
  assert.equal(field.align, "center");
});

test("children are in render order, which is depth order for the timeline's", () => {
  const { root } = movie([
    w.place({ depth: 5, character: 1 }),
    w.place({ depth: 2, character: 2 }),
    w.place({ depth: 3, character: 1 }),
  ]);
  assert.deepEqual(depths(root), [2, 3, 5]);
  assert.equal(root.depths.get(3), root.children[1]);
});

test("a loop keeps what the first frame placed, playing on", () => {
  // A three-frame sprite on frame 1 of a two-frame root, as Flash was seen
  // to run it: on the root's third frame the sprite shows its own third.
  const player = movie(
    [
      w.sprite(3, 3, [
        w.place({ depth: 1, character: 1, matrix: { tx: 0 } }),
        w.showFrame(),
        w.place({ depth: 1, move: true, matrix: { tx: 1000 } }),
        w.showFrame(),
        w.place({ depth: 1, move: true, matrix: { tx: 2000 } }),
        w.showFrame(),
        w.end(),
      ]),
      w.place({ depth: 1, character: 3 }),
    ],
    [],
  );
  const inner = player.root.depths.get(1) as MovieClip;
  const innerSquare = inner.depths.get(1) as ShapeObject;
  player.tick();
  player.tick();
  assert.equal(player.root.currentFrame, 1);
  assert.equal(player.root.depths.get(1), inner);
  assert.equal(inner.currentFrame, 3);
  assert.equal(innerSquare.matrix.tx, 100);

  // The sprite's own loop puts its square back where frame 1 has it, as the same object.
  player.tick();
  assert.equal(inner.currentFrame, 1);
  assert.equal(inner.depths.get(1), innerSquare);
  assert.equal(innerSquare.matrix.tx, 0);
});

test("a loop removes what later frames placed and puts back the first frame's state", () => {
  const player = movie(
    [w.place({ depth: 1, character: 1, matrix: { tx: 0 } })],
    [w.place({ depth: 2, character: 2 }), w.place({ depth: 1, move: true, matrix: { tx: 1000 } })],
    [],
  );
  const first = player.root.depths.get(1);
  player.tick();
  assert.deepEqual(depths(player.root), [1, 2]);
  assert.equal(first?.matrix.tx, 50);

  player.tick();
  player.tick();
  assert.equal(player.root.currentFrame, 1);
  assert.deepEqual(depths(player.root), [1]);
  assert.equal(player.root.depths.get(1), first);
  assert.equal(first?.matrix.tx, 0);
});

test("a goto replays the frames between, forward and back", () => {
  const { root } = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 2, character: 2, matrix: { tx: 0 } })],
    [w.remove(1)],
    [w.place({ depth: 2, move: true, matrix: { tx: 500 } })],
  );
  root.gotoFrame(4);
  assert.equal(root.currentFrame, 4);
  assert.deepEqual(depths(root), [2]);
  const second = root.depths.get(2);
  assert.equal(second?.matrix.tx, 25);

  // Back to 2: the second square was placed by then and stays, at frame 2's
  // position; the first is made again, as the removal on frame 3 is undone.
  root.gotoFrame(2);
  assert.deepEqual(depths(root), [1, 2]);
  assert.equal(root.depths.get(2), second);
  assert.equal(second?.matrix.tx, 0);

  // Forward past the removal.
  root.gotoFrame(3);
  assert.deepEqual(depths(root), [2]);
  assert.equal(root.depths.get(2), second);
});

test("a place without the move flag at a taken depth is let be; with it, changes the one there", () => {
  // As Flash has it (the player's same-depth case): the child there stays.
  const replaced = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, character: 1 })],
  );
  const before = replaced.root.depths.get(1);
  replaced.tick();
  assert.equal(replaced.root.depths.get(1), before);
  assert.equal(replaced.root.children.length, 1);

  const moved = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, move: true, matrix: { tx: 200 } })],
  );
  const kept = moved.root.depths.get(1);
  moved.tick();
  assert.equal(moved.root.depths.get(1), kept);
  assert.equal(kept?.matrix.tx, 10);
});

test("a child a script transformed takes no transform, colour or visibility from the timeline, moves or a rewind", () => {
  // As Flash has it (the player's scripted-moves case): one touch stops them all.
  const player = movie(
    [w.place({ depth: 1, character: 1 }), w.place({ depth: 2, character: 1 })],
    [1, 2].map((depth) =>
      w.place({
        depth,
        move: true,
        matrix: { tx: 200 },
        colorTransform: { mult: [0.5, 1, 1, 1] },
        visible: false,
      }),
    ),
  );
  const [plain, touched] = [1, 2].map((d) => player.root.depths.get(d) as DisplayObject);
  touched.touch();
  touched.matrix = { ...touched.matrix, tx: 5 };
  player.tick();
  assert.deepEqual([plain.matrix.tx, plain.colorTransform?.rMul, plain.visible], [10, 0.5, false]);
  assert.deepEqual([touched.matrix.tx, touched.colorTransform, touched.visible], [5, null, true]);

  player.tick();
  assert.equal(player.root.currentFrame, 1);
  assert.equal(plain.matrix.tx, 0);
  assert.equal(touched.matrix.tx, 5);
});

test("another character placed with the move flag keeps the child, and swaps only an untouched shape's graphic, as Flash does", () => {
  const swapped = movie(
    [w.place({ depth: 1, character: 1 }), w.place({ depth: 2, character: 1 })],
    [
      w.place({ depth: 1, move: true, character: 2 }),
      w.place({ depth: 2, move: true, character: 2 }),
    ],
  );
  const [plain, touched] = [1, 2].map((d) => swapped.root.depths.get(d) as ShapeObject);
  touched.scripted = true;
  swapped.tick();
  assert.equal(swapped.root.depths.get(1), plain);
  assert.equal(swapped.root.depths.get(2), touched);
  assert.equal(plain.shape?.id, 2);
  assert.equal(touched.shape?.id, 1);

  // A goto forward does the same; a rewind that ends on another character
  // makes a new child instead, as Flash's does (the corpus's
  // place_object_replace_2).
  const jumped = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, move: true, character: 2 })],
    [w.place({ depth: 1, move: true, character: 1 })],
  );
  const kept = jumped.root.depths.get(1) as ShapeObject;
  jumped.root.gotoFrame(3);
  assert.equal(jumped.root.depths.get(1), kept);
  assert.equal(kept.shape?.id, 1);
  jumped.root.gotoFrame(2);
  assert.notEqual(jumped.root.depths.get(1), kept);
  assert.equal((jumped.root.depths.get(1) as ShapeObject).shape?.id, 2);
  assert.equal(jumped.root.children.length, 1);
});

test("a rewind puts back what the first frame's place left unsaid", () => {
  // Frame 1 places the square with no matrix, frame 2 moves it; the loop
  // must bring it back to where a character first placed is, not leave it.
  const player = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, move: true, matrix: { tx: 1000 } })],
  );
  const square = player.root.depths.get(1);
  player.tick();
  assert.equal(square?.matrix.tx, 50);

  player.tick();
  assert.equal(player.root.currentFrame, 1);
  assert.equal(player.root.depths.get(1), square);
  assert.equal(square?.matrix.tx, 0);
});

test("a goto forward lets a taken depth be where the frame places a character without the move flag", () => {
  // As frame by frame would (see the place without the move flag above).
  const jumped = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, character: 1 })],
  );
  const before = jumped.root.depths.get(1);
  jumped.root.gotoFrame(2);
  assert.equal(jumped.root.depths.get(1), before);
  assert.equal(jumped.root.children.length, 1);

  const replaced = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, character: 1, move: true, matrix: { tx: 200 } })],
  );
  const kept = replaced.root.depths.get(1);
  replaced.root.gotoFrame(2);
  assert.equal(replaced.root.depths.get(1), kept);
  assert.equal(kept?.matrix.tx, 10);
});

test("a goto forward leaves the display list as playing the frames would", () => {
  // Frame 1 places the square, frame 2 moves it, frame 3 places it without
  // the move flag at its taken depth: played or jumped, the moved one stays.
  const anew = () =>
    movie(
      [w.place({ depth: 1, character: 1 })],
      [w.place({ depth: 1, move: true, matrix: { tx: 1000 } })],
      [w.place({ depth: 1, character: 1 })],
    );
  const played = anew();
  played.tick();
  played.tick();
  const jumped = anew();
  const before = jumped.root.depths.get(1);
  jumped.root.gotoFrame(3);
  assert.equal(played.root.depths.get(1)?.matrix.tx, 50);
  assert.equal(jumped.root.depths.get(1)?.matrix.tx, 50);
  assert.equal(jumped.root.depths.get(1), before);

  // In the square's stead, the other character keeps its place both ways.
  const instead = () =>
    movie(
      [w.place({ depth: 1, character: 1 })],
      [w.place({ depth: 1, move: true, matrix: { tx: 1000 } })],
      [w.place({ depth: 1, character: 2, move: true })],
    );
  const playedInstead = instead();
  playedInstead.tick();
  playedInstead.tick();
  const jumpedInstead = instead();
  jumpedInstead.root.gotoFrame(3);
  for (const player of [playedInstead, jumpedInstead]) {
    const child = player.root.depths.get(1);
    assert.equal(child?.character?.id, 2);
    assert.equal(child?.matrix.tx, 50);
  }
});

test("a jump lets a taken depth be through what follows, as playing does", () => {
  // Frame 2's place without the move flag finds the depth taken and is let
  // be; frame 3 moves frame 1's square, whether played or jumped to.
  const anew = () =>
    movie(
      [w.place({ depth: 1, character: 1 })],
      [w.place({ depth: 1, character: 1 })],
      [w.place({ depth: 1, character: 1, move: true, matrix: { tx: 1000 } })],
    );
  const played = anew();
  const playedFirst = played.root.depths.get(1);
  played.tick();
  played.tick();
  const jumped = anew();
  const jumpedFirst = jumped.root.depths.get(1);
  jumped.root.gotoFrame(3);
  for (const [player, first] of [
    [played, playedFirst],
    [jumped, jumpedFirst],
  ] as const) {
    const child = player.root.depths.get(1);
    assert.equal(child, first);
    assert.equal(child?.matrix.tx, 50);
    assert.equal(child?.placeFrame, 1);
  }
});

test("a rewind keeps a later child where the frames replayed end on a place, and gives it the place", () => {
  // Frame 2 removes what frame 1 placed and frame 3 places again: back to
  // frame 3, the square frame 4 placed stays, frame 3's place its own, as
  // Flash keeps one (the player's rewind-first case), and shows frame 3's
  // shape, as Flash draws it (morph-shapes).
  const removed = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.remove(1)],
    [w.place({ depth: 1, character: 2 })],
    [w.remove(1), w.place({ depth: 1, character: 1 })],
    [],
  );
  for (let f = 1; f < 5; f++) {
    removed.tick();
  }

  const later = removed.root.depths.get(1);
  removed.root.gotoFrame(3);
  assert.equal(removed.root.depths.get(1), later);
  assert.equal(later?.character?.id, 2);
  assert.equal(later?.placeFrame, 4);

  // Frame 2 moves the depth: back to it, the kept child has the move too, and frame 1's shape.
  const moved = movie(
    [w.place({ depth: 1, character: 1 })],
    [w.place({ depth: 1, move: true, matrix: { tx: 1000 } })],
    [w.remove(1), w.place({ depth: 1, character: 2 })],
    [],
  );
  for (let f = 1; f < 4; f++) {
    moved.tick();
  }

  const kept = moved.root.depths.get(1);
  moved.root.gotoFrame(2);
  assert.equal(moved.root.depths.get(1), kept);
  assert.equal(kept?.character?.id, 1);
  assert.equal(kept?.matrix.tx, 50);
});

test("a rewind keeps a later clip only where the place replayed gives its ratio", () => {
  // Frame 2 puts another clip at depth 1, as authoring tools place one,
  // with a ratio of its own: back to frame 1, frame 1's clip is made anew,
  // as Flash does (the player's rewind-ratio case). Placed with frame 1's
  // ratio, the later clip stays.
  const clips = (ratio: number) => {
    const clip = (id: number, square: number) =>
      w.sprite(id, 1, [w.place({ depth: 1, character: square }), w.showFrame(), w.end()]);
    return movie(
      [clip(3, 1), clip(4, 2), w.place({ depth: 1, character: 3 })],
      [w.remove(1), w.place({ depth: 1, character: 4, ratio })],
      [],
    );
  };

  for (const [ratio, character] of [
    [1, 3],
    [0, 4],
  ]) {
    const player = clips(ratio);
    for (let f = 1; f < 3; f++) {
      player.tick();
    }

    const later = player.root.depths.get(1);
    player.root.gotoFrame(1);
    const child = player.root.depths.get(1);
    assert.equal(child?.character?.id, character);
    assert.equal(child === later, character === 4);
    assert.deepEqual(depths(player.root), [1]);
  }

  // A move to another ratio after the target: the clip frame 1 placed is made anew too.
  const moved = movie(
    [w.sprite(3, 1, [w.showFrame(), w.end()]), w.place({ depth: 1, character: 3 })],
    [w.place({ depth: 1, move: true, ratio: 9 })],
    [],
  );
  for (let f = 1; f < 3; f++) {
    moved.tick();
  }

  const first = moved.root.depths.get(1);
  moved.root.gotoFrame(1);
  const again = moved.root.depths.get(1);
  assert.notEqual(again, first);
  assert.equal(again?.character?.id, 3);
  assert.equal(again?.ratio, 0);
});

/** What a container's timeline children are, comparably between two players. */
function snapshot(root: MovieClip, original: Map<number, DisplayObject | undefined>) {
  return [...root.depths.keys()].sort().map((depth) => {
    const child = root.depths.get(depth);
    return {
      depth,
      character: child?.character?.id,
      tx: child?.matrix.tx,
      placeFrame: child?.placeFrame,
      sameAsFirst: child === original.get(depth),
    };
  });
}

test("jumping forward to any frame of a random timeline ends as playing to it", () => {
  // Place anew (with a matrix or not), place in another's stead, move,
  // remove: a few per frame over three depths, two characters. Flash's
  // forward goto is the frames played through, so the two must agree.
  // A 32-bit LCG; Math.imul keeps it in 32 bits, where a double would lose the low bits.
  let seed = 2026;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  // Each command's tag, and what it says, for the model below.
  type Said =
    | { kind: "place" | "instead"; depth: number; character: number; tx?: number }
    | { kind: "move"; depth: number; tx: number }
    | { kind: "remove"; depth: number };
  const command = (): [Uint8Array, Said] => {
    const depth = 1 + random(3);
    const character = 1 + random(2);
    const matrix = random(2) ? { tx: 200 * (1 + random(9)) } : undefined;
    const tx = matrix && matrix.tx / 20;
    switch (random(4)) {
      case 0:
        return [w.place({ depth, character, matrix }), { kind: "place", depth, character, tx }];
      case 1:
        return [
          w.place({ depth, character, move: true, matrix }),
          { kind: "instead", depth, character, tx },
        ];
      case 2:
        return [
          w.place({ depth, move: true, matrix: matrix ?? { tx: 0 } }),
          { kind: "move", depth, tx: tx ?? 0 },
        ];
      default:
        return [w.remove(depth), { kind: "remove", depth }];
    }
  };

  // The frames played one by one, as the player plays them: a place fills an
  // empty depth only, a change is done to what is there, another character
  // in its stead too and nothing where nothing is, and a removal empties
  // the depth (the player's rewind-first case).
  type Cell = { depth: number; character: number; tx: number; placeFrame: number };
  const played = (said: Said[][], to: number): Cell[] => {
    const at = new Map<number, Cell>();
    for (let f = 1; f <= to; f++) {
      for (const c of said[f - 1]) {
        const cell = at.get(c.depth);
        if (c.kind === "remove") {
          at.delete(c.depth);
        } else if (c.kind === "move") {
          if (cell) {
            cell.tx = c.tx;
          }
        } else if (c.kind === "instead") {
          if (cell) {
            cell.character = c.character;
            cell.tx = c.tx ?? cell.tx;
          }
        } else if (!cell) {
          at.set(c.depth, {
            depth: c.depth,
            character: c.character,
            tx: c.tx ?? 0,
            placeFrame: f,
          });
        }
      }
    }

    return [...at.values()].sort((a, b) => a.depth - b.depth);
  };
  const state = (root: MovieClip) =>
    snapshot(root, new Map()).map(({ sameAsFirst: _, ...rest }) => rest as Cell);

  for (let t = 0; t < 1000; t++) {
    const timeline = Array.from({ length: 2 + random(4) }, () =>
      Array.from({ length: random(4) }, command),
    );
    const frames = timeline.map((frame) => frame.map(([tag]) => tag));
    const said = timeline.map((frame) => frame.map(([, c]) => c));
    for (let target = 2; target <= frames.length; target++) {
      const played = movie(...frames);
      const playedFirst = new Map([...played.root.depths].map(([d, c]) => [d, c]));
      for (let f = 1; f < target; f++) {
        played.tick();
      }

      const jumped = movie(...frames);
      const jumpedFirst = new Map([...jumped.root.depths].map(([d, c]) => [d, c]));
      jumped.root.gotoFrame(target);
      assert.deepEqual(
        snapshot(jumped.root, jumpedFirst),
        snapshot(played.root, playedFirst),
        `timeline ${t}, frame ${target}`,
      );
    }

    // A rewind from the last frame to each earlier one shows what playing
    // to it shows, but for a child placed after the target at a depth the
    // frames to it end on a place without the move flag at: it stays, its
    // frame its own, and takes the place, a shape's character with it (the
    // player's rewind-first and morph-shapes cases). Which object is which
    // is not compared: the rewind keeps those it can.
    for (let target = 1; target < frames.length; target++) {
      const rewound = movie(...frames);
      for (let f = 1; f < frames.length; f++) {
        rewound.tick();
      }

      const later = new Map(
        state(rewound.root)
          .filter((cell) => cell.placeFrame > target)
          .map((cell) => [cell.depth, cell]),
      );
      // Only a place without the move flag fills a depth, so every cell is one.
      const expected = played(said, target).map((cell) => {
        const kept = later.get(cell.depth);
        return kept ? { ...cell, placeFrame: kept.placeFrame } : cell;
      });
      rewound.root.gotoFrame(target);
      assert.deepEqual(state(rewound.root), expected, `timeline ${t}, back to ${target}`);
    }
  }
});

test("a timeline mask clips the children after it until one placed deeper, and those a script puts among them", () => {
  const player = movie([
    w.place({ depth: 1, character: 1, clipDepth: 3 }),
    w.place({ depth: 2, character: 2 }),
    w.place({ depth: 3, character: 2 }),
    w.place({ depth: 4, character: 2 }),
  ]);
  const root = player.root;
  const [mask, a, b, c] = root.children;
  assert.equal(mask.clipDepth, 3);

  // One a script put among them has no depth, and ends no range.
  const added = new Shape();
  root.addChildAt(added, 2);
  const index = (o: DisplayObject) => [mask, a, added, b, c].indexOf(o);
  const walk = new Clips();
  const clips: [number, number[]][] = [];
  for (const child of root.children) {
    const n = walk.enter(child);
    clips.push([index(child), walk.masks.slice(0, n).map(index)]);
  }

  assert.deepEqual(clips, [
    [0, []],
    [1, [0]],
    [2, [0]],
    [3, [0]],
    [4, []],
  ]);
});

test("a mask clips one object: set on a second, it leaves the first", () => {
  const [first, second, mask] = [new Shape(), new Shape(), new Shape()];
  first.setMask(mask);
  second.setMask(mask);
  assert.equal(first.mask, null);
  assert.equal(second.mask, mask);
  assert.equal(mask.maskOf, second);

  second.setMask(null);
  assert.equal(mask.maskOf, null);
});

test("a scrolled object's bounds are its scroll's size at its origin, and its points shift by the scroll", () => {
  const parent = new Container();
  const child = new Shape();
  parent.addChildAt(child, 0);
  child.setMatrix({ a: 2, b: 0, c: 0, d: 2, tx: 100, ty: 50 });
  child.scrollRect = { xMin: 10, yMin: 20, xMax: 60, yMax: 60 };
  // Set but not yet drawn: nothing changes.
  assert.deepEqual(toStage(child, null), { a: 2, b: 0, c: 0, d: 2, tx: 100, ty: 50 });

  child.scroll = child.scrollRect;
  assert.deepEqual(bounds(child, true), { xMin: 0, yMin: 0, xMax: 50, yMax: 40 });
  assert.deepEqual(toStage(child, null), { a: 2, b: 0, c: 0, d: 2, tx: 80, ty: 10 });
  // Its parent's bounds hold the rectangle where the object lies, not where its points shift to:
  // it is drawn there, and Flash's getBounds of the parent answers so (the player case
  // scroll-bounds).
  assert.deepEqual(bounds(parent, true), { xMin: 100, yMin: 50, xMax: 200, yMax: 130 });
});

test("adl's bitmap of a filtered object reaches a pixel past it where a Shape in it reaches its right or bottom edge", () => {
  // What `d` draws of its own: a rectangle from (x, y).
  const draws = (d: DisplayObject, w: number, h: number, x = 0, y = 0) => {
    d.drawing = { bounds: () => ({ xMin: x, yMin: y, xMax: x + w, yMax: y + h }) } as never;
    return d;
  };
  const shape = (w: number, h: number, x = 0, y = 0) => {
    const s = draws(new Shape(), w, h);
    s.setMatrix({ a: 1, b: 0, c: 0, d: 1, tx: x, ty: y });
    return s;
  };
  const holding = (...children: DisplayObject[]) => {
    const c = new Container();
    for (let i = 0; i < children.length; i++) {
      c.addChildAt(children[i], i);
    }

    return c;
  };
  // Past the solid layer's rectangle, the other one's and the ShaderFilter's, right and bottom.
  const past = (d: DisplayObject) => {
    const edges = bitmapEdges(d);
    return [...edges.solid, ...edges.edge, ...edges.whole];
  };

  const shapePixel = [1, 1, 1, 1, 0, 0];
  const none = [0, 0, 0, 0, 0, 0];
  assert.deepEqual(past(shape(20, 20)), shapePixel);
  assert.deepEqual(past(draws(new Container(), 20, 20)), none);
  assert.deepEqual(past(holding(shape(20, 20))), shapePixel);
  assert.deepEqual(past(holding(holding(shape(20, 20)))), shapePixel);
  // Over a container's own drawing, only where the Shape reaches its edge.
  assert.deepEqual(past(draws(holding(shape(10, 10, 10, 10)), 20, 20)), shapePixel);
  assert.deepEqual(past(draws(holding(shape(10, 10)), 20, 20)), none);
  assert.deepEqual(past(draws(holding(shape(10, 20, 10)), 20, 20)), [1, 1, 1, 1, 0, 0]);
  assert.deepEqual(past(draws(holding(shape(20, 10, 0, 10)), 21, 20)), [0, 1, 0, 1, 0, 0]);
  // Measured in the filtered object's space, a scaled container's Shape's pixel one of its own.
  const scaled = holding(shape(10, 10));
  scaled.setMatrix({ a: 2, b: 0, c: 0, d: 2, tx: 0, ty: 0 });
  assert.deepEqual(past(holding(scaled)), shapePixel);
  // Fractional edges: adl's bitmap from the pixel the left edge lies on to the one the right one
  // does, past the solid layer's width rounded up; a Shape's pixel only from 5/8 of one on.
  assert.deepEqual(past(holding(shape(20, 20, 0.5, 0.5))), [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(past(draws(new Container(), 20, 20, 0.5, 0.5)), [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(past(holding(shape(20, 20, 0.7, 0.7))), [2, 2, 1, 1, 1, 1]);
  assert.deepEqual(past(holding(shape(19.5, 19.5))), none);
  assert.deepEqual(past(draws(holding(shape(20, 20)), 20.6, 20.6)), none);
  assert.deepEqual(past(new Container()), none);
  // Where the edges land in the target: turned 30°, a square of 20 reaches 17.3 right of its
  // origin and 27.3 below it, short of 5/8 of a pixel past both; scaled 1.04, 20.8, past it.
  const turn = Math.PI / 6;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const turned = (d: DisplayObject) => bitmapEdges(d, cos, sin, -sin, cos).solid;
  assert.deepEqual(turned(shape(20, 20)), [0, 0]);
  assert.deepEqual(turned(holding(shape(20, 20))), [0, 0]);
  const square = shape(20, 20);
  assert.equal(bitmapEdges(square, 1.04, 0, 0, 1.04).solid[0], 1);
  assert.equal(bitmapEdges(square, 1.02, 0, 0, 1.02).solid[0], 0);
  // Measured again for another transform, not taken from the last.
  assert.equal(bitmapEdges(square).solid[0], 1);
  // At 4 target pixels a stage pixel, the other rectangle ends at 20.5 for an edge at 20.4, half a
  // pixel short of adl's bitmap of 21.
  assert.deepEqual(bitmapEdges(square, 1.02, 0, 0, 1.02, 4).edge, [0.5, 0.5]);
  assert.deepEqual(bitmapEdges(square, 1, 0, 0, 1, 4).edge, [1, 1]);
});

test("a container's frame children are its own children, a leaf's one empty list for all", () => {
  const sprite = new Container();
  const shape = new ShapeObject(null);
  sprite.addChildAt(shape, 0);
  assert.equal(sprite.frameChildren, sprite.children);
  assert.deepEqual(sprite.frameChildren, [shape]);
  assert.equal(shape.frameChildren.length, 0);
  assert.equal(shape.frameChildren, new ShapeObject(null).frameChildren);
});

test("removing what is not a container's child changes nothing, its last child stays", () => {
  const sprite = new Container();
  const other = new Container();
  const [a, b, c] = [new ShapeObject(null), new ShapeObject(null), new ShapeObject(null)];
  sprite.addChildAt(a, 0);
  sprite.addChildAt(b, 1);
  other.addChildAt(c, 0);
  sprite.removeChild(a);
  sprite.removeChild(a);
  sprite.removeChild(c);
  assert.deepEqual(sprite.children, [b]);
  assert.equal(b.parent, sprite);
  assert.deepEqual(other.children, [c]);
  assert.equal(c.parent, other);
});

test("a button's frame children follow its states, the hit test state first, each once", () => {
  const button = new ButtonObject();
  assert.equal(button.frameChildren.length, 0);

  const [up, over, down, hit] = [0, 1, 2, 3].map(() => new Container());
  button.upState = up;
  button.overState = over;
  button.downState = down;
  button.hitTestState = hit;
  assert.deepEqual(button.frameChildren, [hit, up, down, over]);

  // A state in two places is walked once, where it is first.
  button.overState = up;
  assert.deepEqual(button.frameChildren, [hit, up, down]);

  // A list made again, not changed: one a walk holds keeps what it had, and
  // a state replaced is held by none of the button's.
  const before = button.frameChildren;
  const other = new Container();
  button.downState = other;
  assert.deepEqual(before, [hit, up, down]);
  assert.deepEqual(button.frameChildren, [hit, up, other]);
  assert.equal(button.frameChildren.indexOf(down), -1);

  button.upState = null;
  button.overState = null;
  button.downState = null;
  button.hitTestState = null;
  assert.deepEqual(button.frameChildren, []);
});

test("a button's first scripts run up, over, down, hit once, then in its frames' order", () => {
  const button = new ButtonObject();
  const [up, over, down, hit] = [0, 1, 2, 3].map(() => new Container());
  button.upState = up;
  button.overState = over;
  button.downState = down;
  button.hitTestState = hit;
  button.firstScripts = true;
  assert.deepEqual(scriptChildren(button), [up, over, down, hit]);
  assert.equal(button.firstScripts, false);
  assert.equal(scriptChildren(button), button.frameChildren);
  assert.deepEqual(scriptChildren(button), [hit, up, down, over]);
});

test("every change a round of frame scripts reads moves scriptWork, and a script's run does not", () => {
  const player = movie([w.place({ depth: 1, character: 1 })], []);
  const clip = player.root;
  const sprite = new Container();
  const [a, b] = [new Shape(), new Shape()];
  const button = new ButtonObject();
  const moves = (change: () => void) => {
    const before = scriptWork.changes;
    change();
    return scriptWork.changes !== before;
  };

  assert.ok(
    moves(() => player.tick()),
    "a frame entered",
  );
  assert.ok(
    moves(() => clip.gotoFrame(1)),
    "a goto",
  );
  assert.ok(
    moves(() => clip.setFrameScript(1, "script")),
    "a script registered",
  );
  assert.ok(
    moves(() => clip.setFrameScript(1, null)),
    "a script taken away",
  );
  assert.ok(
    moves(() => (clip.makingChildren = true)),
    "making children",
  );
  assert.ok(
    moves(() => (clip.makingChildren = false)),
    "made",
  );
  assert.ok(
    moves(() => (clip.timelineChild = true)),
    "a timeline child",
  );
  assert.ok(
    moves(() => sprite.addChildAt(a, 0)),
    "a child added",
  );
  assert.ok(
    moves(() => sprite.placeAtDepth(b, 1)),
    "a child placed",
  );
  assert.ok(
    moves(() => sprite.swapChildren(a, b)),
    "children swapped",
  );
  assert.ok(
    moves(() => sprite.removeChild(a)),
    "a child removed",
  );
  assert.ok(
    moves(() => (button.upState = sprite)),
    "a button's state set",
  );
  assert.ok(
    moves(() => button.show()),
    "a button's state shown",
  );
  assert.ok(
    moves(() => (button.firstScripts = true)),
    "a button's first scripts due",
  );
  assert.ok(
    moves(() => scriptChildren(button)),
    "a button's first scripts walked",
  );

  // What a round does to each clip it runs: the frame it is on marked run.
  assert.ok(!moves(() => (clip.scriptedFrame = clip.currentFrame)), "a frame's script run");
  const frame = clip.currentFrame;
  assert.ok(!moves(() => (clip.currentFrame = frame)), "the same frame");
  assert.ok(!moves(() => (clip.playing = false)), "a stop");
  assert.ok(!moves(() => (clip.makingChildren = false)), "still made");
  assert.ok(!moves(() => (clip.timelineChild = true)), "still a timeline child");
  assert.ok(!moves(() => (button.firstScripts = false)), "first scripts still walked");
});

test("the walks' kept lists follow every clip, container and button that comes, goes or moves", () => {
  // Kept on each container (walkList), a list must be what walking the
  // tree gives, whatever changed below it since: checked after each of a
  // run of moves, among subtrees long enough to keep lists of their own,
  // and buttons whose states, clips in holders among them, change, are
  // swapped and shown, or hold the button itself.
  const tags: Uint8Array[] = [
    w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
  ];
  for (let i = 0; i < 300; i++) {
    tags.push(w.place({ depth: i + 1, character: 3 }));
  }

  const { root, stage } = movie(tags);
  const clips = root.children.slice() as MovieClip[];
  // What a walk visits: clips and buttons, a button as a leaf (walkList's items).
  const walked = (o: DisplayObject, out: DisplayObject[]) => {
    if (o.kind !== 0) {
      out.push(o);
    }

    if (o.kind === 2) {
      return out;
    }

    for (const child of o.frameChildren) {
      if (child.kind !== 0 || child.frameChildren.length !== 0) {
        walked(child, out);
      }
    }

    return out;
  };
  // The clips a tick advances, through buttons' states too, walked; and as the kept lists give them.
  const advanced = (o: DisplayObject, out: DisplayObject[]) => {
    if (o.kind === 1) {
      out.push(o);
    }

    const children = o.kind === 2 ? (o as ButtonObject).playingStates() : o.frameChildren;
    for (const child of children) {
      advanced(child, out);
    }

    return out;
  };
  const listed = (o: DisplayObject, out: DisplayObject[]) => {
    if (o instanceof Container && o.kind !== 2) {
      for (const item of walkList(o).items) {
        if (item.kind === 2) {
          listed(item, out);
        } else {
          out.push(item);
        }
      }

      return out;
    }

    if (o.kind === 1) {
      out.push(o);
    }

    const children = o.kind === 2 ? (o as ButtonObject).playingStates() : o.frameChildren;
    for (const child of children) {
      listed(child, out);
    }

    return out;
  };
  const same = (a: DisplayObject[], b: DisplayObject[], what: string) => {
    assert.equal(a.length, b.length, what);
    assert.ok(
      a.every((o, i) => o === b[i]),
      what,
    );
  };
  // Ends leave a clip out with all it holds.
  const checkEnds = (top: Container, what: string) => {
    const { items, ends } = walkList(top);
    for (let i = 0; i < items.length; i++) {
      for (let k = i + 1; k < ends[i]; k++) {
        assert.ok(items[i].encloses(items[k]), what);
      }

      if (ends[i] < items.length) {
        assert.ok(!items[i].encloses(items[ends[i]]), what);
      }
    }
  };
  // A 32-bit LCG, so that the run is the same every time.
  let seed = 11;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const containers: Container[] = [root];
  const buttons: ButtonObject[] = [];
  const states = ["up", "over", "down", "hitTest"] as const;
  let cycles = 0;
  for (let step = 0; step < 600; step++) {
    const into = [...containers, ...clips][random(containers.length + clips.length)];
    const what = random(8);
    const clip = clips[random(clips.length)];
    if (what === 0) {
      const sprite = new Container();
      containers.push(sprite);
      into.addChildAt(sprite, random(into.children.length + 1));
    } else if (what === 1 && !clip.encloses(into)) {
      into.addChildAt(clip, random(into.children.length + 1));
    } else if (what === 2 && clip.parent) {
      clip.parent.removeChild(clip);
    } else if (what === 3 && into.children.length >= 2) {
      into.swapChildren(into.children[0], into.children[into.children.length - 1]);
    } else if (what === 4) {
      // A timeline's place, which takes what is at the depth off first: a clip off the list, or
      // a new container.
      const placed = clip.parent || clip.encloses(into) ? new Container() : clip;
      if (placed !== clip) {
        containers.push(placed as Container);
      }

      into.placeAtDepth(placed, 1000 + random(5));
    } else if (what === 5) {
      const button = new ButtonObject();
      buttons.push(button);
      into.addChildAt(button, random(into.children.length + 1));
    } else if (what === 6 && buttons.length > 0) {
      // A state set as SimpleButton's setter sets it: a holder of a free clip, or any container,
      // one that holds the button too, which stays where it is.
      const button = buttons[random(buttons.length)];
      let state: Container;
      if (random(2) === 0) {
        state = new Container();
        containers.push(state);
        if (!clip.parent && !clip.encloses(state)) {
          state.addChildAt(clip, 0);
        }
      } else {
        state = containers[random(containers.length)];
      }

      if (state.encloses(button)) {
        cycles++;
      } else if (state.parent && state.parent !== button) {
        state.parent.removeChild(state);
      }

      const which = states[random(4)];
      switch (which) {
        case "up":
          button.upState = state;
          break;
        case "over":
          button.overState = state;
          break;
        case "down":
          button.downState = state;
          break;
        default:
          button.hitTestState = state;
      }

      button.show();
    } else if (what === 7 && buttons.length > 0) {
      buttons[random(buttons.length)].setState((["up", "over", "down"] as const)[random(3)]);
    }

    // Every few steps the stage's list, and a container's own, as a frame's walk asks for them.
    if (step % 3 === 0) {
      const some = containers[random(containers.length)];
      for (const top of [stage as Container, some]) {
        same(walkList(top).items, walked(top, []), `step ${step}`);
        same(listed(top, []), advanced(top, []), `step ${step}, through buttons`);
        checkEnds(top, `step ${step}, ends`);
      }
    }
  }

  // The run made buttons whose states held them.
  assert.ok(cycles > 0);

  // A state off the list that the button is then put in, which no setter refused: the walks
  // leave it out of the button's states rather than going round it.
  const button = new ButtonObject();
  const holder = new Container();
  holder.addChildAt(new Container(), 0);
  (holder.children[0] as Container).addChildAt(clips[0].parent ? new Container() : clips[0], 0);
  button.overState = holder;
  root.addChildAt(button, 0);
  root.removeChild(button);
  holder.addChildAt(button, 1);
  root.addChildAt(holder, 0);
  same(
    listed(stage as Container, []),
    advanced(stage as Container, []),
    "a state round the button",
  );
});

test("the walks' lists are made again in the arrays they had, holding none that left", () => {
  // A busy movie's list is made again every frame: new arrays each time were most of what its
  // walks allocated.
  const tags: Uint8Array[] = [
    w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
  ];
  for (let i = 0; i < 100; i++) {
    tags.push(w.place({ depth: i + 1, character: 3 }));
  }

  const { root, stage } = movie(tags);
  const first = walkList(stage as Container);
  const { items, ends } = first;
  const length = items.length;
  const gone = root.children[root.children.length - 1];
  root.removeChild(gone);
  const again = walkList(stage as Container);
  assert.equal(again, first);
  assert.equal(again.items, items);
  assert.equal(again.ends, ends);
  assert.equal(items.length, length - 1);
  assert.ok(!items.includes(gone));

  root.addChildAt(gone, 0);
  assert.equal(walkList(stage as Container).items[1], gone);
});

test("a kept list holds none of what leaves its container after the walks no longer visit it", () => {
  // A panel a script keeps off the list, whose clips come and go: its list, out of date, is made
  // again by no walk, so it must not keep those that left alive.
  const tags: Uint8Array[] = [
    w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
  ];
  for (let i = 0; i < 40; i++) {
    tags.push(w.place({ depth: i + 1, character: 3 }));
  }

  const { root, stage } = movie(tags);
  const panel = new Container();
  const clips = [...root.children];
  for (const clip of clips) {
    panel.addChildAt(clip, panel.children.length);
  }

  root.addChildAt(panel, 0);
  walkList(stage as Container);
  assert.ok(panel.walk?.items.includes(clips[0]));

  root.removeChild(panel);
  for (const clip of clips) {
    panel.removeChild(clip);
  }

  assert.ok(!panel.walk?.items.some((o) => clips.includes(o as DisplayObject)));

  // And one a walk still visits whose list grows too short to keep.
  const shrinking = new Container();
  for (const clip of clips) {
    shrinking.addChildAt(clip, shrinking.children.length);
  }

  const holder = new Container();
  holder.addChildAt(shrinking, 0);
  root.addChildAt(holder, 0);
  walkList(stage as Container);
  assert.ok(shrinking.walk?.current);
  for (const clip of clips.slice(1)) {
    shrinking.removeChild(clip);
  }

  walkList(stage as Container);
  assert.ok(!shrinking.walk?.items.some((o) => clips.slice(1).includes(o as DisplayObject)));
});

test("each object counts the blends at and under it that read below, as they come and go", () => {
  const outer = new Container();
  const middle = new Container();
  const shape = new Shape();
  outer.addChildAt(middle, 0);
  shape.setBlendMode("invert");
  assert.equal(shape.blendsWithin, 1);
  middle.addChildAt(shape, 0);
  assert.deepEqual([outer.blendsWithin, middle.blendsWithin], [1, 1]);
  // Normal and layer read nothing below.
  shape.setBlendMode("layer");
  assert.deepEqual([outer.blendsWithin, middle.blendsWithin, shape.blendsWithin], [0, 0, 0]);
  shape.setBlendMode("subtract");
  middle.setBlendMode("multiply");
  assert.deepEqual([outer.blendsWithin, middle.blendsWithin], [2, 2]);
  // Taken out, swapped to another parent, placed at a depth.
  middle.removeChild(shape);
  assert.deepEqual([outer.blendsWithin, middle.blendsWithin], [1, 1]);
  outer.placeAtDepth(shape, 3);
  assert.equal(outer.blendsWithin, 2);
  middle.addChildAt(shape, 0);
  assert.deepEqual([outer.blendsWithin, middle.blendsWithin], [2, 2]);
  outer.removeAtDepth(3);
  outer.removeChild(middle);
  assert.equal(outer.blendsWithin, 0);
  // A parent whose list it is not in, as a button's states have, counts none of it.
  const state = new Shape();
  state.parent = middle;
  state.setBlendMode("difference");
  assert.deepEqual([middle.blendsWithin, state.blendsWithin], [2, 1]);
});

test("a blend shader reads below, and a button counts the blends of the state it shows", () => {
  const holder = new Container();
  const shaded = new Shape();
  holder.addChildAt(shaded, 0);
  shaded.setBlendShader({} as Parameters<Shape["setBlendShader"]>[0]);
  assert.equal(holder.blendsWithin, 1);
  shaded.setBlendMode("normal");
  assert.equal(holder.blendsWithin, 0);

  // Only the state shown is in the button's list; the others name it as their parent and count
  // none of theirs into it, whatever their modes do meanwhile.
  const button = new ButtonObject();
  holder.addChildAt(button, 0);
  const [up, over] = [new Shape(), new Shape()];
  over.setBlendMode("invert");
  button.upState = up;
  button.overState = over;
  button.show();
  assert.deepEqual([holder.blendsWithin, button.blendsWithin], [0, 0]);
  button.setState("over", false);
  assert.deepEqual([holder.blendsWithin, button.blendsWithin], [1, 1]);
  up.setBlendMode("erase");
  assert.deepEqual([holder.blendsWithin, button.blendsWithin], [1, 1]);
  button.setState("up", false);
  over.setBlendMode("normal");
  assert.deepEqual([holder.blendsWithin, button.blendsWithin], [1, 1]);
  up.setBlendMode("normal");
  assert.deepEqual([holder.blendsWithin, button.blendsWithin], [0, 0]);
});

test("a child put back on its parent's list as it is removed from its depth counts once", () => {
  const parent = new Container();
  const child = new Shape();
  child.setBlendMode("invert");
  parent.placeAtDepth(child, 1);
  // A listener of its removal puts it back.
  parent.library = {
    removing: (removed: DisplayObject) => parent.addChildAt(removed, 0),
  } as unknown as typeof parent.library;
  parent.removeAtDepth(1);
  assert.equal(child.parent, parent);
  assert.equal(parent.blendsWithin, 1);
  parent.library = null;
  parent.removeChild(child);
  assert.equal(parent.blendsWithin, 0);
});

test("a child is placed before the first of a greater depth, whatever put the others there", () => {
  // Against a scan from the first child, as the list is found by halves where it is in order:
  // children a script added have no depth, scripts reorder them, and an AVM1 clip kept for its
  // unload handler is given another depth where it is.
  let state = 7;
  const random = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
  const halves = { scans: 0, ordered: 0 };
  for (let round = 0; round < 200; round++) {
    const parent = new Container();
    const keeping = round % 4 === 3;
    parent.library = {
      avm1: {
        keeps: (child: DisplayObject) => keeping && (child.depth ?? 0) > 0 && random(3) === 0,
      },
    } as unknown as typeof parent.library;
    // Some rounds are the timeline's alone, and stay in order but for those kept.
    const kinds = round % 8 < 4 ? 3 : 7;
    for (let step = 0; step < 120; step++) {
      const { children } = parent;
      switch (random(kinds)) {
        case 0:
        case 1: {
          const depth = random(60) + 1;
          const child = new Shape();
          // As removeAtDepth leaves the list before the child goes on it.
          const was = parent.depths.get(depth);
          parent.removeAtDepth(depth);
          assert.ok(was === undefined || was.depth !== depth);
          const expected = [...children];
          const at = expected.findIndex((c) => c.depth !== null && c.depth > depth);
          expected.splice(at < 0 ? expected.length : at, 0, child);
          const ordered = (parent as unknown as { inDepthOrder: boolean }).inDepthOrder;
          halves[ordered ? "ordered" : "scans"]++;
          parent.placeAtDepth(child, depth);
          // Not deepEqual, whose message would print the trees.
          assert.ok(
            children.length === expected.length && children.every((c, i) => c === expected[i]),
            `round ${round}, step ${step}: ${children.map((c) => c.depth)}`,
          );
          assert.ok(parent.depths.get(depth) === child);
          break;
        }
        case 2:
          parent.removeAtDepth(random(60) + 1);
          break;
        case 3:
          parent.addChildAt(new Shape(), random(children.length + 1));
          break;
        case 4:
          if (children.length > 0) {
            parent.removeChild(children[random(children.length)]);
          }

          break;
        case 5:
          if (children.length > 1) {
            parent.swapChildren(
              children[random(children.length)],
              children[random(children.length)],
            );
          }

          break;
        case 6:
          if (children.length > 0) {
            parent.addChildAt(children[random(children.length)], random(children.length));
          }
      }

      assert.equal(new Set(children).size, children.length);
    }
  }

  assert.ok(halves.scans > 100 && halves.ordered > 1000, JSON.stringify(halves));
});

test("children swapped are out of depth order until a scan finds them in it again", () => {
  const parent = new Container();
  const ordered = () => (parent as unknown as { inDepthOrder: boolean }).inDepthOrder;
  const [a, b] = [new Shape(), new Shape()];
  parent.placeAtDepth(a, 1);
  parent.placeAtDepth(b, 5);
  parent.swapChildren(a, b);
  assert.equal(ordered(), false);
  const c = new Shape();
  parent.placeAtDepth(c, 3);
  assert.deepEqual(parent.children, [c, b, a]);
  parent.removeChild(b);
  parent.removeChild(a);
  parent.placeAtDepth(a, 2);
  assert.deepEqual(parent.children, [a, c]);
  assert.equal(ordered(), true);
});

test("a button's shown state, which has no depth, is passed by as a child is placed", () => {
  const button = new ButtonObject();
  const up = new Container();
  button.upState = up;
  button.show();
  const child = new Shape();
  button.placeAtDepth(child, -5);
  assert.deepEqual(button.children, [up, child]);
});

test("a container the timeline placed nothing in, and a clip without frame scripts, share no map they write", () => {
  const [one, two] = [new Container(), new Container()];
  const child = new Shape();
  one.placeAtDepth(child, 1);
  assert.equal(two.depths.size, 0);
  assert.equal(one.depths.get(1), child);
  one.removeAtDepth(1);
  assert.equal(new Container().depths.size, 0);

  const [first, second] = [movie([]).root, movie([]).root];
  second.setFrameScript(1, null);
  first.setFrameScript(1, () => {});
  assert.equal(first.frameScripts.size, 1);
  assert.equal(second.frameScripts.size, 0);
  assert.equal(movie([]).root.frameScripts.size, 0);
});
