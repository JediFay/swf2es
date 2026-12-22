// What a drawing (Graphics) covers as a stencil mask. Flash fills a mask
// whole, by the non-zero rule, whatever its fills' windings: where two of
// its fills wound opposite ways overlap, neither covers. The lines drawPath
// and drawTriangles draw count too, as the outlines Flash strokes them
// into, wound counter-clockwise on the screen, so that over a fill wound
// clockwise they leave a hole; every other line is left out. Flash's sum
// goes on through a mask's children, whose drawings cover here each on its
// own.
//
// Filling much together is slow, where a script may add to a mask on every
// frame, as a brush that reveals a picture does. So only pieces (mask-pieces.ts)
// that may cancel are filled as one: those that overlap one not known to be
// wound as they are, and what those overlap in turn. All others cover what
// they do on their own, and stay in the drawing's layers, which keep their
// geometry until something is drawn into them. What is slow all the same,
// many that cross wound both ways, is not filled together either
// (MOST_CROSSED, MOST_PAIRS).
import type { Line, Matrix } from "@swf2es/format";
import { outlinePath, Writer } from "../display/graphicsdata.js";
import { MOVE, type Path, pointsOf, type ShapeLayer, type Stroke } from "../display/shapes.js";
import { CLOCKWISE, COUNTER, overlap, type Piece, pieceOf, UNSURE } from "./mask-pieces.js";
import { strokeWidth } from "./strokes.js";

/** Outlines are worked out in whole 320ths of a stage pixel, finer than the twips Writer divides by. */
const FINE = 16;
const TWIPS = 20;

/**
 * How finely the points filled together are kept, in bits of the farthest
 * from the origin: a 1,024th of a pixel in 600. Edges that fall on each
 * other but for the last bits of a float, as an outline's and its fill's do
 * taken back through a turn, have made libtess2 fill what they should leave
 * out.
 */
const POINT_BITS = 20;

/**
 * The most a drawing's pieces are compared, pair by pair, a few
 * milliseconds' work where it is drawn anew each frame. Past it each covers
 * on its own.
 */
const MOST_PAIRS = 1 << 20;

/**
 * The most that may cross in all that a drawing's groups fill together, by
 * the lengths of the contours whose boxes overlap, two at a time (crossings):
 * 1 to 4 ms of libtess2's, over some 300 pairs of circles or 1,000 of
 * rectangles. The pieces of a group past it cover each on its own.
 */
const MOST_CROSSED = 1 << 15;

/** Lines' outlines a layer, as fills share the drawing's own (display/drawing.ts, SHARED_FILLS). */
const SHARED_LINES = 256;

const WHITE = { type: "solid" as const, color: 0xffffffff };

/** One of a drawing's layers, its fills and lines that count as last looked at. */
interface Look {
  version: number;
  strokes: number;
  /** Its last stroke, and how many paths that had: one that counts is whole once drawn. */
  last: Stroke | undefined;
  paths: number;
  pieces: Piece[];
  lines: { line: Line; path: Path }[];
  /** What is left of it to draw without the pieces filled together. */
  rest: Made | null;
}

/** A layer made of pieces, the same as long as they are. */
interface Made {
  pieces: Piece[];
  layer: ShapeLayer;
}

/** Pieces that may cancel, how much their contours cross, and the fill of them together once made. */
interface Group {
  pieces: Piece[];
  crossed: number;
  layer: ShapeLayer | null;
}

const looks = new WeakMap<ShapeLayer, Look>();
const outlines = new WeakMap<Path, { through: readonly number[]; piece: Piece }>();
const covers = new WeakMap<ShapeLayer[], MaskCover>();

/**
 * The layers a mask draws of a drawing's `layers`, as of its `version`,
 * seen through the linear transform (a b c d), a line at least `least`
 * wide. What it gives is the same, and its layers too, until they change.
 */
export function maskLayers(
  layers: ShapeLayer[],
  version: number,
  a: number,
  b: number,
  c: number,
  d: number,
  least: number,
): MaskCover {
  let cover = covers.get(layers);
  if (!cover) {
    cover = new MaskCover(layers);
    covers.set(layers, cover);
  }

  cover.update(version, a, b, c, d, least);
  return cover;
}

/** The boxes of pieces that wind one way, packed to be looked through, and the pieces' numbers. */
class Boxes {
  count = 0;
  boxes = new Float64Array(64);
  numbers = new Int32Array(16);

  add(number: number, piece: Piece): void {
    if (this.count === this.numbers.length) {
      const { boxes, numbers } = this;
      this.boxes = new Float64Array(boxes.length * 2);
      this.boxes.set(boxes);
      this.numbers = new Int32Array(numbers.length * 2);
      this.numbers.set(numbers);
    }

    const at = this.count * 4;
    this.numbers[this.count++] = number;
    this.boxes[at] = piece.x0;
    this.boxes[at + 1] = piece.y0;
    this.boxes[at + 2] = piece.x1;
    this.boxes[at + 3] = piece.y1;
  }
}

/** A drawing's layers as a mask (maskLayers), and what is known of their pieces. */
export class MaskCover {
  layers: ShapeLayer[];
  /** The version each layer of `layers` last changed at, for its geometry; null for the drawing's. */
  versions: number[] | null = null;
  private version = -1;
  private lined = false;
  private through: readonly number[] = [];
  private pieces: Piece[] = [];
  /** How many of the pieces have been compared, and which are filled with which: a forest, and its roots' sizes. */
  private compared = 0;
  private parents: number[] = [];
  private sizes: number[] = [];
  private joined = false;
  private clockwise = new Boxes();
  private counter = new Boxes();
  private unsure = new Boxes();
  /** The groups by their first piece, and the lines' layers. */
  private groups = new Map<Piece, Group>();
  private lines: Made[] = [];

  constructor(private readonly source: ShapeLayer[]) {
    this.layers = source;
  }

  update(version: number, a: number, b: number, c: number, d: number, least: number): void {
    const now = [a, b, c, d, least];
    if (version === this.version && (!this.lined || alike(now, this.through))) {
      return;
    }

    this.version = version;
    this.through = now;
    const { source } = this;
    this.lined = false;
    if (!several(source)) {
      this.layers = source;
      this.versions = null;
      return;
    }

    const seen = source.map((layer) => lookAt(layer, version));
    const pieces: Piece[] = [];
    for (const look of seen) {
      for (const piece of look.pieces) {
        pieces.push(piece);
      }

      for (const { line, path } of look.lines) {
        pieces.push(outlineOf(line, path, now));
        this.lined = true;
      }
    }

    this.compare(pieces);
    this.assemble(seen);
  }

  /** `pieces` compared, on from those before where they were added to, unless that is too much. */
  private compare(pieces: Piece[]): void {
    const before = this.pieces;
    this.pieces = pieces;
    for (let i = 0; i < this.compared; i++) {
      if (before[i] !== pieces[i]) {
        this.compared = 0;
        this.parents = [];
        this.sizes = [];
        this.joined = false;
        this.clockwise = new Boxes();
        this.counter = new Boxes();
        this.unsure = new Boxes();
      }
    }

    const counts = [0, 0, 0];
    for (const { sense } of pieces) {
      if (sense !== null) {
        counts[sense + 1]++;
      }
    }

    const [counter, unsure, clockwise] = counts;
    const pairs = clockwise * counter + unsure * (clockwise + counter + unsure / 2);
    if (pairs > MOST_PAIRS) {
      return;
    }

    for (; this.compared < pieces.length; this.compared++) {
      this.add(this.compared, pieces[this.compared]);
    }
  }

  /** `piece`, number `at`, joined with those before it that it overlaps and may cancel. */
  private add(at: number, piece: Piece): void {
    this.parents.push(at);
    this.sizes.push(1);
    switch (piece.sense) {
      case CLOCKWISE:
        this.join(at, piece, this.counter);
        this.join(at, piece, this.unsure);
        this.clockwise.add(at, piece);
        break;
      case COUNTER:
        this.join(at, piece, this.clockwise);
        this.join(at, piece, this.unsure);
        this.counter.add(at, piece);
        break;
      case UNSURE:
        this.join(at, piece, this.clockwise);
        this.join(at, piece, this.counter);
        this.join(at, piece, this.unsure);
        this.unsure.add(at, piece);
        break;
    }
  }

  /** `piece`, number `at`, joined with each of `others` that it overlaps. */
  private join(at: number, piece: Piece, others: Boxes): void {
    const { x0, y0, x1, y1 } = piece;
    const { boxes, numbers, count } = others;
    for (let i = 0, k = 0; i < count; i++, k += 4) {
      if (x0 < boxes[k + 2] && boxes[k] < x1 && y0 < boxes[k + 3] && boxes[k + 1] < y1) {
        this.unite(this.root(at), this.root(numbers[i]));
      }
    }
  }

  private unite(one: number, other: number): void {
    if (one !== other) {
      const [from, to] = this.sizes[one] > this.sizes[other] ? [other, one] : [one, other];
      this.parents[from] = to;
      this.sizes[to] += this.sizes[from];
      this.joined = true;
    }
  }

  private root(i: number): number {
    const { parents } = this;
    let at = i;
    while (parents[at] !== at) {
      parents[at] = parents[parents[at]];
      at = parents[at];
    }

    return at;
  }

  /** The layers: the drawing's own without what is filled together, that, and the lines alone. */
  private assemble(seen: Look[]): void {
    const together: ShapeLayer[] = [];
    const taken = this.gather(together);
    if (together.length === 0 && !this.lined) {
      this.layers = this.source;
      this.versions = seen.map((look) => look.version);
      return;
    }

    const layers: ShapeLayer[] = [];
    const versions: number[] = [];
    // Those made here never change.
    const add = (layer: ShapeLayer, version = 0) => {
      layers.push(layer);
      versions.push(version);
    };
    const alone: Piece[][] = [];
    let line = 0;
    let at = 0;
    for (const [i, look] of seen.entries()) {
      const layer = this.source[i];
      const from = at;
      const left = (_: unknown, k: number) => !taken[from + k];
      const rest = look.pieces.filter(left);
      at += look.pieces.length;
      if (rest.length === look.pieces.length) {
        add(layer, look.version);
      } else if (rest.length > 0 || layer.meshes) {
        look.rest = kept(look.rest, rest, () => ({
          fills: layer.fills.filter(left),
          strokes: [],
          meshes: layer.meshes,
        }));
        add(look.rest.layer);
      }

      // By their place among the lines, so that a group taking one in moves none to another layer.
      for (const end = at + look.lines.length; at < end; at++, line++) {
        const chunk = Math.floor(line / SHARED_LINES);
        alone[chunk] ??= [];
        if (!taken[at] && this.pieces[at].sense !== null) {
          alone[chunk].push(this.pieces[at]);
        }
      }
    }

    this.lines = alone.map((pieces, i) =>
      kept(this.lines[i], pieces, () => filled(pieces.map((piece) => [piece]))),
    );
    for (const { layer } of this.lines) {
      add(layer);
    }

    for (const layer of together) {
      add(layer);
    }

    this.layers = layers;
    this.versions = versions;
  }

  /** The groups filled together put in `together`, and which pieces they take. */
  private gather(together: ShapeLayer[]): Uint8Array {
    const taken = new Uint8Array(this.pieces.length);
    const groups = new Map<Piece, Group>();
    const members = new Map<number, number[]>();
    const all = this.joined && this.compared === this.pieces.length;
    for (let i = 0; all && i < this.pieces.length; i++) {
      const root = this.root(i);
      if (this.sizes[root] > 1) {
        const group = members.get(root);
        if (group) {
          group.push(i);
        } else {
          members.set(root, [i]);
        }
      }
    }

    // In the order they were drawn in, so that what is left out never depends on what was before.
    let crossed = 0;
    for (const numbers of members.values()) {
      const pieces = numbers.map((i) => this.pieces[i]);
      let group = this.groups.get(pieces[0]);
      if (!group || !alike(group.pieces, pieces)) {
        group = { pieces, crossed: crossings(pieces), layer: null };
      }

      groups.set(pieces[0], group);
      if (crossed + group.crossed > MOST_CROSSED) {
        continue;
      }

      crossed += group.crossed;
      group.layer ??= filled([pieces]);
      together.push(group.layer);
      for (const i of numbers) {
        taken[i] = 1;
      }
    }

    this.groups = groups;
    return taken;
  }
}

/** Whether `layers` hold more than a fill, or a line that counts, for a mask to look into. */
function several(layers: ShapeLayer[]): boolean {
  let fills = 0;
  for (const { fills: more, strokes } of layers) {
    fills += more.length;
    if (fills > 1 || strokes.some((stroke) => stroke.path || stroke.triangles)) {
      return true;
    }
  }

  return false;
}

/**
 * `layer` as looked at, as of its drawing's `version`: as it was before
 * unless something was drawn into it since, which comes after what was.
 */
function lookAt(layer: ShapeLayer, version: number): Look {
  const known = looks.get(layer);
  const strokes = layer.strokes.length;
  const last = layer.strokes[strokes - 1];
  const paths = last?.paths.length ?? 0;
  const fills = layer.fills;
  // Those before the last are done with: a fill is drawn on till the next begins.
  const end = fills.length - 1;
  if (
    known &&
    known.strokes === strokes &&
    known.last === last &&
    known.paths === paths &&
    known.pieces.length === fills.length &&
    (end < 0 || pieceOf(fills[end].contours, known.pieces[end]) === known.pieces[end])
  ) {
    return known;
  }

  const look: Look = {
    version,
    strokes,
    last,
    paths,
    pieces: fills.map((fill, i) => pieceOf(fill.contours, known?.pieces[i])),
    lines: [],
    rest: known?.rest ?? null,
  };
  for (const stroke of layer.strokes) {
    if (stroke.path || stroke.triangles) {
      for (const path of stroke.paths) {
        if (path.length > 3) {
          look.lines.push({ line: stroke.line, path });
        }
      }
    }
  }

  looks.set(layer, look);
  return look;
}

/** `path`'s outline as `line` strokes it through (a b c d), back in the drawing's space. */
function outlineOf(line: Line, path: Path, through: readonly number[]): Piece {
  const known = outlines.get(path);
  if (known && alike(known.through, through)) {
    return known.piece;
  }

  const [a, b, c, d, least] = through;
  const contours: Path[] = [];
  const det = (a * d - b * c) * FINE;
  // Through a transform that flattens the plane, a mask covers nothing.
  if (det !== 0) {
    const w = new Writer();
    const m: Matrix = { a: a * FINE, b: b * FINE, c: c * FINE, d: d * FINE, tx: 0, ty: 0 };
    outlinePath(w, path, line, m, (strokeWidth(line, a, b, c, d, least) / 2) * FINE * TWIPS);
    let at = 0;
    for (const command of w.commands) {
      if (command === MOVE) {
        contours.push([]);
      }

      const contour = contours[contours.length - 1];
      contour.push(command);
      for (let points = pointsOf(command); points > 0; points--) {
        const x = w.data[at++];
        const y = w.data[at++];
        contour.push((d * x - c * y) / det, (a * y - b * x) / det);
      }
    }
  }

  const piece = pieceOf(contours);
  outlines.set(path, { through, piece });
  return piece;
}

/** `made` where it is of `pieces`, else what `make` makes of them. */
function kept(made: Made | null | undefined, pieces: Piece[], make: () => ShapeLayer): Made {
  return made && alike(made.pieces, pieces) ? made : { pieces, layer: make() };
}

/** Whether two lists hold the same, item by item. */
function alike(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
}

/**
 * How much the contours of a group's pieces may cross those of others: the
 * lengths of each two whose boxes overlap, and a little for each two looked
 * at. Infinite past MOST_CROSSED, where it goes no further.
 */
function crossings(pieces: Piece[]): number {
  let sum = 0;
  for (let i = 1; i < pieces.length; i++) {
    const one = pieces[i];
    sum += i / 64;
    for (let j = 0; j < i; j++) {
      if (!overlap(one, pieces[j])) {
        continue;
      }

      const others = pieces[j].parts ?? [pieces[j]];
      for (const part of one.parts ?? [one]) {
        sum += others.length / 64;
        for (const other of others) {
          sum += overlap(part, other) ? part.length + other.length : 0;
        }

        if (sum > MOST_CROSSED) {
          return Number.POSITIVE_INFINITY;
        }
      }
    }
  }

  return sum;
}

/** A layer of a fill for each of `groups`, all of its pieces' contours together. */
function filled(groups: Piece[][]): ShapeLayer {
  return {
    fills: groups.map((pieces) => ({
      fill: WHITE,
      contours: rounded(pieces),
      winding: "nonZero",
    })),
    strokes: [],
  };
}

/** The contours of `pieces`, their points rounded alike (POINT_BITS). */
function rounded(pieces: Piece[]): Path[] {
  let far = 0;
  for (const { x0, y0, x1, y1, sense } of pieces) {
    far = sense === null ? far : Math.max(far, -x0, -y0, x1, y1);
  }

  const grid = far > 0 ? 2 ** (POINT_BITS - Math.ceil(Math.log2(far))) : 1;
  return pieces.flatMap((piece) =>
    piece.contours.map((contour) => {
      const out = contour.slice();
      for (let i = 0; i < contour.length; ) {
        const end = i + 1 + 2 * pointsOf(contour[i]);
        for (i++; i < end; i++) {
          out[i] = Math.round(contour[i] * grid) / grid;
        }
      }

      return out;
    }),
  );
}
