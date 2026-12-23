// A fill of many contours taken apart, so that a contour drawn into it does
// not have all of it tessellated anew. As a mask, contours wound one way
// cover what they do each on its own (together.ts), which spares the
// tessellator the crossings of a thousand circles brushed one over the
// other. And a fill a script goes on drawing into from frame to frame, as
// one beginFill and a drawCircle a frame does, is kept as layers of a few
// contours each (Grown), those that touch in one layer, as they may cancel.
import type { Path, ShapeFill, ShapeLayer } from "../display/shapes.js";
import { UNSURE, type Wound, woundOf } from "./mask-pieces.js";
import { pairsOf, Together } from "./together.js";

/** The fewest contours of a fill kept apart as it grows, and the most a layer of them takes on. */
const LAYER_CONTOURS = 32;

/** The most pairs of a fill's contours compared at a time, some 10 ms' work: past it they stay one fill. */
const MOST_PAIRS = 1 << 23;

/**
 * How near two contours filled by the even-odd rule may come, in pixels,
 * before they are filled together: those that share a side have no seam
 * then, whatever way they are turned.
 */
const NEAR = 1 / 1024;

/** `layer` as a mask fills it, each of its fills' contours that cancel with no other a fill of its own. */
export function maskedApart(layer: ShapeLayer): ShapeLayer {
  return layer.fills.some(several)
    ? { ...layer, fills: layer.fills.flatMap((fill) => (several(fill) ? apart(fill) : fill)) }
    : layer;
}

/** Whether `fill` is of more contours than one and the pen's place before it. */
function several({ contours }: ShapeFill): boolean {
  let drawn = 0;
  for (let i = 0; i < contours.length && drawn < 2; i++) {
    drawn += contours[i].length > 3 ? 1 : 0;
  }

  return drawn > 1;
}

/** The fills a mask covers the same with as with `fill`. */
function apart(fill: ShapeFill): ShapeFill[] {
  const { contours } = fill;
  const wounds = contours.map(woundOf);
  if (pairsOf(wounds.map((wound) => wound.sense)) > MOST_PAIRS) {
    return [fill];
  }

  const together = new Together();
  for (const wound of wounds) {
    together.add(wound, wound.sense);
  }

  const fills = new Map<number, Path[]>();
  for (const [i, contour] of contours.entries()) {
    // One that holds nothing, as a pen's place has, is left out.
    if (wounds[i].sense !== null) {
      const root = together.root(i);
      const own = fills.get(root);
      if (own) {
        own.push(contour);
      } else {
        fills.set(root, [contour]);
      }
    }
  }

  return [...fills.values()].map((own) => ({ ...fill, contours: own }));
}

/** Contours in a layer of their own, those of them that touch those of no other: none once it takes on more. */
interface Chunk {
  contours: Path[];
  layer: ShapeLayer | null;
}

/** The last fill of a layer, the one a script may draw into, as layers of its contours. */
export class Grown {
  private readonly fill: ShapeFill;
  /** The fills before it, which stay as they are. */
  private readonly before: ShapeLayer | null;
  /** The contours taken in, and how long the last of them was. */
  private taken: number;
  private last: number;
  private together: Together | null = null;
  private readonly chunks = new Set<Chunk>();
  /** The chunk of each contour, by its number in `together`, and the one still taking on. */
  private readonly within: Chunk[] = [];
  private open: Chunk | null = null;

  private constructor(
    layer: ShapeLayer,
    private readonly masking: boolean,
  ) {
    const { fills } = layer;
    this.fill = fills[fills.length - 1];
    this.before = fills.length > 1 ? { fills: fills.slice(0, -1), strokes: [] } : null;
    this.taken = drawn(this.fill.contours);
    this.last = this.fill.contours[this.taken - 1].length;
  }

  /** `layer`'s last fill as it is before it grows: null where it is of too few contours, or too many. */
  static of(layer: ShapeLayer, masking: boolean): Grown | null {
    const { fills, meshes } = layer;
    if (fills.length === 0 || meshes) {
      return null;
    }

    const count = fills[fills.length - 1].contours.length;
    const many = count >= LAYER_CONTOURS && (masking || (count * count) / 2 <= MOST_PAIRS);
    return many ? new Grown(layer, masking) : null;
  }

  /**
   * The layers `layer` is drawn as now that it changed, those the same
   * whose contours are: null, and this to be let go of, where more changed
   * than that contours were added to its last fill, or they are too many.
   */
  layers(layer: ShapeLayer): ShapeLayer[] | null {
    const { fills } = layer;
    const { fill, taken, before } = this;
    const { contours } = fill;
    if (
      fills[fills.length - 1] !== fill ||
      fills.length !== (before?.fills.length ?? 0) + 1 ||
      contours[taken - 1].length !== this.last
    ) {
      return null;
    }

    this.taken = drawn(contours);
    this.last = contours[this.taken - 1].length;
    const fresh = contours.slice(this.together ? taken : 0, this.taken).map(woundOf);
    if (!this.together) {
      this.together = new Together();
      if (pairsOf(fresh.map((wound) => (this.masking ? wound.sense : UNSURE))) > MOST_PAIRS) {
        return null;
      }
    }

    for (const [i, wound] of fresh.entries()) {
      if (wound.sense !== null) {
        this.add(contours[this.taken - fresh.length + i], wound, this.together);
      }
    }

    const layers = before ? [before] : [];
    for (const chunk of this.chunks) {
      chunk.layer ??= { fills: [{ ...fill, contours: chunk.contours }], strokes: [] };
      layers.push(chunk.layer);
    }

    return layers;
  }

  /** `contour` into the chunk of those it is filled with, made one, or else the open one. */
  private add(contour: Path, wound: Wound, together: Together): void {
    const met: number[] = [];
    if (this.masking) {
      together.add(wound, wound.sense, met);
    } else {
      together.add({ ...wound, x1: wound.x1 + NEAR, y1: wound.y1 + NEAR }, UNSURE, met);
    }

    let chunk = met.length > 0 ? this.within[met[0]] : this.open;
    if (!chunk || (met.length === 0 && chunk.contours.length >= LAYER_CONTOURS)) {
      chunk = { contours: [], layer: null };
      this.chunks.add(chunk);
      this.open = chunk;
    }

    for (const other of met) {
      const from = this.within[other];
      if (from !== chunk) {
        this.merge(from, chunk);
      }
    }

    if (chunk.layer) {
      // The layer made of them keeps its list as it is.
      chunk.contours = chunk.contours.slice();
      chunk.layer = null;
    }

    chunk.contours.push(contour);
    this.within.push(chunk);
  }

  private merge(from: Chunk, to: Chunk): void {
    to.contours = to.contours.concat(from.contours);
    to.layer = null;
    this.chunks.delete(from);
    for (let i = 0; i < this.within.length; i++) {
      if (this.within[i] === from) {
        this.within[i] = to;
      }
    }

    if (this.open === from) {
      this.open = to;
    }
  }
}

/** How many of `contours` there are up to the last that draws anything, one at least. */
function drawn(contours: Path[]): number {
  let count = contours.length;
  while (count > 1 && contours[count - 1].length <= 3) {
    count--;
  }

  return count;
}
