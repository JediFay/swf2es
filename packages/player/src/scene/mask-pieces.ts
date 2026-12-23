// The pieces a drawing's mask is made of (mask-fills.ts), each looked at
// once: a fill's contours, or the outline of a line that counts, with the
// box around them and which way they wind. A contour that turns one way
// all around, once, as a circle's, a rectangle's or a rounded one's does,
// winds that way about every point it holds. One that turns round more often
// need not: a triangle with a loop at each corner turns with its loops and
// winds the other way about its middle.
import { CUBIC, type Path, pointsOf } from "../display/shapes.js";

/** Which way a contour winds, clockwise on a y-down screen or the other way, or that it is not known. */
export const CLOCKWISE = 1;
export const COUNTER = -1;
export const UNSURE = 0;

/**
 * How far a contour that turns one way may turn the other in all, in
 * radians: the joints of its curves do by their last bits, and an
 * outline's by the rounding of its points.
 */
const TURN_BACK = 0.02;

/** The least a contour goes on by before it is said to turn, in pixels: less is a sum's last bits. */
const STEP = 1e-6;

/** Which way a contour winds, null where it holds nothing, how long it is and the box around it. */
export interface Wound {
  readonly sense: number | null;
  readonly length: number;
  /** By its curves' control points: more than it covers, never less. */
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/**
 * A fill's contours or a line's outline as looked at, wound the way all of
 * them are, in the box around them all. Never changed: one that has grown
 * is looked at anew.
 */
export interface Piece extends Wound {
  readonly contours: Path[];
  /** How many contours it had, and how long the last was. */
  readonly count: number;
  readonly last: number;
  /** Each of its contours that holds something, where there are several. */
  readonly parts: Wound[] | null;
}

/** `contours` as a piece: `known` where it is of them as they are, else with what it lacks looked at. */
export function pieceOf(contours: Path[], known?: Piece): Piece {
  const count = contours.length;
  const last = count > 0 ? contours[count - 1].length : 0;
  if (known?.contours === contours && known.count === count && known.last === last) {
    return known;
  }

  // A fill is mostly one contour, after the pen's place, where it began, as one of its own.
  let first: Wound = NOTHING;
  let parts: Wound[] | null = null;
  let from = 0;
  // On from a piece of several contours of which the last one looked at was done with.
  if (known?.contours === contours && known.parts && known.count < count) {
    if (contours[known.count - 1].length === known.last) {
      parts = known.parts.slice();
      from = known.count;
    }
  }

  for (let i = from; i < count; i++) {
    const wound = woundOf(contours[i]);
    if (wound === NOTHING) {
      continue;
    }

    if (parts) {
      parts.push(wound);
    } else if (first === NOTHING) {
      first = wound;
    } else {
      parts = [first, wound];
    }
  }

  let { sense, length, x0, y0, x1, y1 } = first;
  for (const part of parts ?? []) {
    sense = sense === null || sense === part.sense ? part.sense : UNSURE;
    length += part.length;
    x0 = Math.min(x0, part.x0);
    y0 = Math.min(y0, part.y0);
    x1 = Math.max(x1, part.x1);
    y1 = Math.max(y1, part.y1);
  }

  return { sense, length, x0, y0, x1, y1, contours, count, last, parts };
}

const NOTHING: Wound = {
  sense: null,
  length: 0,
  x0: Number.POSITIVE_INFINITY,
  y0: Number.POSITIVE_INFINITY,
  x1: Number.NEGATIVE_INFINITY,
  y1: Number.NEGATIVE_INFINITY,
};

/** `contour` looked at, closed: which way it winds, and its box. */
export function woundOf(contour: Path): Wound {
  return contour.length > 3 ? look(contour) : NOTHING;
}

/** Whether the boxes of two overlap, more than along a side. */
export function overlap(a: Wound, b: Wound): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

// The contour looked at (look), as every contour drawn is once: the pen, the way it came, the box
// so far, how far it has turned either way, whether it went straight back, and which way across it
// last went and how often it changed that, twice each time round.
let x = 0;
let y = 0;
let dx = 0;
let dy = 0;
let x0 = 0;
let y0 = 0;
let x1 = 0;
let y1 = 0;
let clockwise = 0;
let counter = 0;
let back = false;
let across = 0;
let swings = 0;

/** Which way `path` winds, closed, and its box. */
function look(path: Path): Wound {
  const startX = path[1];
  const startY = path[2];
  x = x0 = x1 = startX;
  y = y0 = y1 = startY;
  dx = dy = 0;
  clockwise = counter = 0;
  back = false;
  across = swings = 0;
  // The way it sets out, which it turns to last of all.
  let outX = 0;
  let outY = 0;
  let twisted = false;
  for (let i = 3; i < path.length; ) {
    const points = pointsOf(path[i]);
    twisted ||= path[i] === CUBIC && twists(path, i);
    for (let k = i + 1; k < i + 1 + points * 2; k += 2) {
      step(path[k], path[k + 1]);
      if (outX === 0 && outY === 0) {
        outX = dx;
        outY = dy;
      }
    }

    i += 1 + points * 2;
  }

  step(startX, startY);
  turn(outX, outY);
  // Only a line and back turns neither way. One with a point that is no number, as drawTriangles'
  // may have, holds nothing either, so that it never spoils others.
  if (!(clockwise + counter >= STEP) || !Number.isFinite(x1 - x0 + y1 - y0)) {
    return NOTHING;
  }

  const known = !back && !twisted && swings <= 2 && Math.min(clockwise, counter) <= TURN_BACK;
  const sense = known ? (clockwise > counter ? CLOCKWISE : COUNTER) : UNSURE;
  return { sense, length: path.length, x0, y0, x1, y1 };
}

/** On from the pen to (`px`, `py`), a point of the contour or of its curves' control points. */
function step(px: number, py: number): void {
  const ex = px - x;
  const ey = py - y;
  if (Math.abs(ex) + Math.abs(ey) < STEP) {
    return;
  }

  turn(ex, ey);
  dx = ex;
  dy = ey;
  x = px;
  y = py;
  // Comparisons, as every point of a mask drawn anew each frame comes here.
  x0 = px < x0 ? px : x0;
  y0 = py < y0 ? py : y0;
  x1 = px > x1 ? px : x1;
  y1 = py > y1 ? py : y1;
}

/** The turn from the way the pen came to (`ex`, `ey`). */
function turn(ex: number, ey: number): void {
  // Straight up or down but for a sum's last bits is neither way across.
  const way = Math.abs(ex) > TURN_BACK * Math.abs(ey) ? Math.sign(ex) : 0;
  if (way !== 0 && way !== across) {
    swings += across === 0 ? 0 : 1;
    across = way;
  }

  if ((dx === 0 && dy === 0) || (ex === 0 && ey === 0)) {
    return;
  }

  const cross = dx * ey - dy * ex;
  const ahead = dx * ex + dy * ey;
  // Its sine, which past a right angle would tell less than the angle is.
  const sine = Math.abs(cross) / Math.sqrt((dx * dx + dy * dy) * (ex * ex + ey * ey));
  const angle = ahead < 0 && sine > TURN_BACK ? 1 : sine;
  back ||= ahead < 0 && angle < 1;
  if (cross > 0) {
    clockwise += angle;
  } else {
    counter += angle;
  }
}

/** Whether the cubic at `i` bends both ways or loops: its control points then do not turn as it does. */
function twists(path: Path, i: number): boolean {
  const ax = path[i + 1] - path[i - 2];
  const ay = path[i + 2] - path[i - 1];
  const bx = path[i + 3] - path[i + 1];
  const by = path[i + 4] - path[i + 2];
  const cx = path[i + 5] - path[i + 3];
  const cy = path[i + 6] - path[i + 4];
  const turns = [ax * by - ay * bx, bx * cy - by * cx, ax * cy - ay * cx];
  return Math.min(...turns) < 0 && Math.max(...turns) > 0;
}
