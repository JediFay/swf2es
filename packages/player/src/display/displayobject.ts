// The display object every kind extends: its place in its parent, its
// transform, 2D and 3D, its look, and the flags and counts by which the
// renderer, the pointer's pick and the frame's walks learn of its changes.
import { type ColorTransform, IDENTITY, type Matrix, readFilters } from "@swf2es/format";
import type { avm1, avm2 } from "@swf2es/runtime";
import type { ShaderUse } from "../bitmap/pixel-bender.js";
import type { ButtonObject } from "./buttonobject.js";
import type { Container } from "./container.js";
import type { Drawing } from "./drawing.js";
import { type Filter, filterOfSwf } from "./filters.js";
import { type Rect, sameLinear, shifted } from "./geometry.js";
import { compose3D, decompose3D, identity3D } from "./matrix3d.js";
import { placedInPerspective } from "./perspective.js";
import { type Places, SHARED_MATRIX } from "./places.js";
import type { Character } from "./timeline.js";

/** Nothing changed since the renderer last looked, or what did. */
export const CLEAN = 0;
export const TRANSFORM = 1;
export const CHILDREN = 2;
export const CONTENT = 4;
/** A Bitmap's pixels changed in place: the texture uploads again, nothing is rebuilt. */
export const PIXELS = 8;

// A visibility write dirties the transform as usual, including in overrides of invalidate.
const VISIBILITY = 16;
// A 2D matrix write can turn or scale without changing the artwork.
const MATRIX = 32;

const INITIAL_MATRIX = Object.freeze({ ...IDENTITY });

/** The stage reads the placement without exposing a mutable matrix to the host. */
export const LOCAL_MATRIX = Symbol();

/**
 * A count that moves whenever something changes that a round of frame
 * scripts (Scripting.runFrameScripts) reads to find a script to run: a
 * clip's frame, frame scripts, makingChildren or timelineChild, a children
 * list, a button's states, and, as Scripting and Lifecycle move it, an
 * object made alive, a button's first scripts, the scripts' phase, the
 * orphans and what scripts made. While it stands still, a round finds
 * nothing the one before it left. One for every player: another's moving
 * it costs a round, never a script.
 */
export const scriptWork = { changes: 0 };

/**
 * A count that moves whenever something changes that may change what is
 * under a pointer that stands still: any change a renderer would sync
 * (DisplayObject.invalidate), and the pick's own fields, mouseEnabled,
 * mouseChildren, a hitArea, a button's enabled. While it stands still,
 * the pointer has no need to pick again at a frame's end. One for every
 * player: another's moving it costs a pick, never an event. `picks`
 * counts the pointer's picks, which an object's pickChangedAt is told in.
 */
export const pickWork = { changes: 0, picks: 0 };

/**
 * A count that moves whenever a display object's parent is set, the hit
 * areas' passing ones too, and whenever an AVM1 level is made: whether an
 * object is on a level follows from its parents alone, so what a walk up
 * them found holds while this stands still (avm1/avm1.ts's removed). One
 * for every player.
 */
export const parentage = { changes: 0 };

/**
 * How many times a SWF's content was let go of, a Loader's unloaded or
 * replaced or a player destroyed: a renderer lets go then of what it kept
 * of objects off the list for others to take, which holds their SWF's
 * characters.
 */
export const unloads = { count: 0 };

/** DisplayObject.kind's. */
export const OTHER = 0;
export const CLIP = 1;
export const BUTTON = 2;

/**
 * Mark `o` as having a frame script due at or under it: it and everything a
 * round of frame scripts (scripting/frame-scripts.ts' frameScriptRound) walks to reach it, its
 * parents and the buttons it is a state of, up to a clip or button marked
 * already, whose own were marked with it. A container of no frames is
 * climbed through even when marked: a walk of a button being made passes
 * it by in its list, and leaves its mark be.
 */
export function markScriptsDue(o: DisplayObject): void {
  for (let p: DisplayObject | null = o; p !== null; p = p.parent) {
    if (p.scriptsDue && p.kind !== OTHER) {
      return;
    }

    p.scriptsDue = true;
    const entry = p.orphanEntry;
    if (entry !== null) {
      entry.due = true;
    }

    const buttons = p.stateOf;
    if (buttons !== null) {
      for (let i = 0; i < buttons.length; i++) {
        markScriptsDue(buttons[i]);
      }
    }
  }
}

/**
 * Mark `o` as having a clip at or under it whose advance may do something
 * (MovieClip.advances): it and everything the frame's advance walk
 * (display/advance.ts) passes to reach it, as markScriptsDue marks for the
 * rounds of frame scripts, and with the same stops: up to a clip or button
 * marked already, through a container of no frames, marked or not.
 */
export function markAdvanceDue(o: DisplayObject): void {
  for (let p: DisplayObject | null = o; p !== null; p = p.parent) {
    if (p.advanceDue && p.kind !== OTHER) {
      return;
    }

    p.advanceDue = true;
    const entry = p.orphanEntry;
    if (entry !== null) {
      entry.advances = true;
    }

    const buttons = p.stateOf;
    if (buttons !== null) {
      for (let i = 0; i < buttons.length; i++) {
        markAdvanceDue(buttons[i]);
      }
    }
  }
}

/**
 * `o` was given a child, or listens for a frame's events from now on: an
 * orphan, it or its parent, that had nothing to play may have something
 * (Lifecycle.idle). Its parent and no higher, as one with grandchildren
 * was never taken to have nothing.
 */
export function orphanGains(o: DisplayObject): void {
  o.orphanEntry?.gained(o);
  const parent = o.parent;
  if (parent !== null) {
    parent.orphanEntry?.gained(parent);
  }
}

/**
 * What a tick's advances watch while they run (display/advance.ts): every
 * change to what the frame's walk read, to know the display list as the
 * walk found it again, and each clip made before the walk and left out of
 * its list that comes to advance, for which the list must be found again.
 */
export interface AdvanceWatch {
  /** `clip` may have come to advance (MovieClip.advances). */
  changed(clip: DisplayObject): void;
  /** `parent`'s children: `added` put in at `index`, `removed` taken from it, or, both, one in the other's place. */
  children(
    parent: DisplayObject,
    index: number,
    added: DisplayObject | null,
    removed: DisplayObject | null,
  ): void;
  /** A button's frameChildren, its states, replaced; `old` were they. */
  states(button: DisplayObject, old: readonly DisplayObject[]): void;
  /** `o`'s parent set outside a change of children; `old` was it. */
  parent(o: DisplayObject, old: DisplayObject | null): void;
  /** A clip's skipsAfter set; `old` was it. */
  skips(clip: DisplayObject, old: number): void;
  /** `display` became an orphan, or stopped being one. */
  orphaned(display: DisplayObject): void;
  unorphaned(display: DisplayObject): void;
}

/** The AdvanceWatch of the advances that run, or null. */
export const advancing: { watch: AdvanceWatch | null } = { watch: null };

/** How many display objects have been made: one made from now on has this serial or a later one. */
export function serials(): number {
  return made;
}

/**
 * Whether `d`'s pick bounds were marked stale since pick `picks` and are
 * stale still: all above it, and the buttons it or one above it is the hit
 * test state of, were marked then too (DisplayObject.pickChanged). One a
 * pick worked out again since its mark, as a field's fit settled within
 * that pick marks it, has to be marked again.
 */
const markedSince = (d: DisplayObject, picks: number): boolean =>
  d.pickStale && d.pickChangedAt === picks;

/**
 * A change in the hit test state `d` changes where its buttons are hit:
 * each not marked since pick `picks` is.
 */
function hitTestChanged(d: DisplayObject, picks: number): void {
  const buttons = d.hitTestOf as ButtonObject[];
  for (let i = 0; i < buttons.length; i++) {
    if (!markedSince(buttons[i], picks)) {
      buttons[i].pickChanged(true);
    }
  }
}

const NO_FILTERS: readonly Filter[] = Object.freeze([]);

/** What a leaf has to walk: one for all, as the frame's walks visit every object once or more a frame. */
export const NO_CHILDREN: readonly DisplayObject[] = Object.freeze([]);

/** The blend modes by the number PlaceObject3 gives them: 0 and 1 are normal. */
export const BLEND_MODES = [
  "normal",
  "normal",
  "layer",
  "multiply",
  "screen",
  "lighten",
  "darken",
  "difference",
  "add",
  "subtract",
  "invert",
  "alpha",
  "erase",
  "overlay",
  "hardlight",
];

/** Display objects are numbered as they are made: Flash runs orphans' scripts newest first. */
let made = 0;

const DEGREES = 180 / Math.PI;

/** A matrix column of scale `from` stretched to scale `to`; zeroed for a NaN, and null where there is no proportion to keep. */
function scaled(to: number, from: number, x: number, y: number): [number, number] | null {
  if (Number.isNaN(to)) {
    return [0, 0];
  }

  const f = to / from;
  return Number.isFinite(f) ? [x * f, y * f] : null;
}

/** The sine and cosine of `degrees`, exact at the quarter turns, where Flash's matrix has 0s and 1s and not the doubles' rounding (`replaces`). */
function sinCos(degrees: number): [number, number] {
  const quarters = degrees / 90;
  if (Number.isInteger(quarters)) {
    const k = ((quarters % 4) + 4) % 4;
    return [[0, 1, 0, -1][k], [1, 0, -1, 0][k]];
  }

  const r = degrees / DEGREES;
  return [Math.sin(r), Math.cos(r)];
}

/** Degrees into Flash's range, -180 to 180 with both ends kept as given; a NaN stays NaN. */
export function normalizeDegrees(degrees: number): number {
  let d = degrees % 360;
  if (d > 180) {
    d -= 360;
  } else if (d < -180) {
    d += 360;
  }

  return d;
}

/**
 * A display object's 3D transform: the properties a script sets, the
 * rotations in degrees as set, and the matrix3D they make, or that a
 * script set whole, column-major float32.
 */
export interface Space {
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  raw: Float32Array;
  /**
   * The matrix it is drawn, bounded and hit by: `raw` as the object last
   * made or took it. A Matrix3D a script holds of it (transform.matrix3D)
   * shares `raw`, and its copyColumnFrom, copyRowFrom and copyToMatrix3D
   * change that alone, as Flash's do: the object stays where it was until
   * a property set writes all of `shown` back into `raw` (`three-d-matrix`).
   */
  shown: Float32Array;
  /**
   * Whether its matrix could not be taken apart, a column of it of no
   * length: Flash then reads the properties as the identity's, at the
   * position, until a scale or rotation set makes it the identity.
   */
  singular: boolean;
  /**
   * Whether a scale or rotation set has made the matrix since it was set
   * whole: Flash keeps the first scale set after that as a float32.
   */
  composed: boolean;
  /** The 2D scales, rotation and skew from before it went 3D, which matrix3D set to null gives back. */
  flat: readonly number[];
  /** Its planes in perspective (`planes`), and the changes (pickWork) they were made at. */
  planes?: { placed: Matrix; own: Matrix; back: Matrix | null } | null;
  planeAt?: number;
}

export type SpaceProperty = Exclude<
  keyof Space,
  "raw" | "shown" | "singular" | "composed" | "flat" | "planes" | "planeAt"
>;

/**
 * The least a 3D scale goes to, as Flash's: a smaller one, 0 or NaN is
 * this, so the matrix stays invertible and the scale can come back.
 */
export const LEAST_SCALE_3D = 1.175494351e-36;

/**
 * The records of a place's filters, read once for each list of them: an
 * animated character's timeline places the same glowing children again on
 * each frame, and each read the list anew. Shared by every object placed
 * with the list, as nothing changes a record in place: a script reads
 * copies and sets new ones.
 */
const placedLists = new WeakMap<Uint8Array, readonly Filter[]>();
function placedFilters(bytes: Uint8Array): readonly Filter[] {
  let filters = placedLists.get(bytes);
  if (!filters) {
    filters = readFilters(bytes).map(filterOfSwf);
    placedLists.set(bytes, filters);
  }

  return filters;
}

/** A perspective projection a script gave a display object: the field of view in radians, as Flash keeps it, and the centre. */
export interface Projection {
  fieldOfView: number;
  centerX: number;
  centerY: number;
}

export class DisplayObject {
  readonly serial = made++;
  parent: Container | null = null;
  /** The timeline depth it was placed at, or null for one a script added. */
  depth: number | null = null;
  /** The frame of its parent's timeline that placed it, 1 the first; 0 for one a script added. */
  placeFrame = 0;
  /**
   * The ratio its placements gave, 0 for none: a rewind keeps the child
   * only where the frames replayed give it the same (gotoFrame).
   */
  ratio = 0;
  name = "";
  /** Whether its name is one the timeline gave it, which its parent has a property of; not a default instanceN. */
  timelineNamed = false;

  /**
   * Its transform in its parent, translation in pixels: made from the
   * scales, rotation and skew below, which are the object's own, as Flash
   * keeps them apart from the matrix; set whole, it is taken apart into them.
   */
  declare matrix: Matrix;
  #matrixValue: Matrix = INITIAL_MATRIX;
  #sharedMatrix = true;

  // Script-created objects normally never borrow a placement. A plain field
  // avoids installing an accessor and takes the host-override copy path if
  // a timeline later places the object. Choose once, before the first placement.
  constructor(source: "timeline" | "script" = "timeline") {
    // An inherited setter or read-only property must not intercept construction.
    if (source === "script" && !Reflect.has(this, "matrix")) {
      this.#sharedMatrix = false;
      this.matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    } else {
      // Share even the initial identity until the host reads it. A subclass
      // can replace this enumerable own property with its field initializer.
      Object.defineProperty(this, "matrix", DisplayObject.matrixField);
    }
  }

  private static readonly matrixField = {
    configurable: true,
    enumerable: true,
    get(this: DisplayObject): Matrix {
      if (this.#sharedMatrix) {
        this.matrix = { ...this.#matrixValue };
      }

      return this.#matrixValue;
    },
    set(this: DisplayObject, m: Matrix) {
      this.#matrixValue = m;
      this.#sharedMatrix = false;
    },
  };

  get [LOCAL_MATRIX](): Readonly<Matrix> {
    // Read through the actual field even if a subclass initialized it
    // after its parent placed the object. Only public reads need a copy.
    if (!this.#sharedMatrix) {
      return this.matrix;
    }

    this.#sharedMatrix = false;
    try {
      return this.matrix;
    } finally {
      this.#sharedMatrix = true;
    }
  }

  private _scaleX = 1;
  private _scaleY = 1;
  private _rotation = 0;
  private _skew = 0;
  /** Whether `_scaleX`, `_scaleY`, `_rotation` and `_skew` match `matrix`; cleared by `adoptMatrix`. */
  private decomposed = true;
  /**
   * Whether the matrix is not the one the scales, rotation and skew make:
   * the identity matrix3D set to null leaves, which a scale set then makes
   * again from all of them, as Flash's does, not in proportion.
   */
  private unmade = false;
  colorTransform: ColorTransform | null = null;
  visible = true;
  /**
   * Where it has the keyboard's focus, how to drop it: Flash takes focus
   * from an object taken off its parent or hidden (input/keyboard.ts).
   */
  focusDrop: ((d: DisplayObject) => void) | null = null;
  /** The character it was made from, or null. */
  character: Character | null = null;
  /** Whether a script set a property of it; from then on the timeline swaps no shape under it, as Flash's does not. */
  scripted = false;
  /** Whether a script or a place set its cacheAsBitmap: Flash then draws it from a bitmap it keeps (`swap`). */
  cachedAsBitmap = false;
  /**
   * Whether a script set its transform or another property a place gives:
   * from then on the timeline's places, moves and a rewind's alike, leave
   * its matrix, colour, ratio, visibility, blend mode and filters as they
   * are, all of them whichever was set, as Flash's do (`scripted-moves`).
   * Setting visible, mask or cacheAsBitmap is no such touch.
   */
  transformed = false;
  /** Its other face, the AS3 object a script sees; null in an AVM1 movie. */
  object: avm2.AsObject | null = null;
  /** A placed AMF3 value, consumed when the timeline constructs the object. */
  metaData: Uint8Array | null = null;
  /** In an AVM1 movie, its AS2 face, a clip's, a button's or a text field's (avm1/avm1.ts); null otherwise. */
  avm1: avm1.Avm1Object | null = null;
  /** The root of an AVM1 movie an AS3 Loader loaded: its other face, an AVM1Movie, is no InteractiveObject. */
  avm1Root = false;
  /** Set on the main root, each loaded SWF's root and each loaded Bitmap; null below. */
  loaderInfo: avm2.AsObject | null = null;
  /** What its Graphics drew, for a Shape or Sprite a script draws in; null until one does. */
  drawing: Drawing | null = null;
  /** What changed since the renderer last synced it: TRANSFORM, CHILDREN, CONTENT. */
  dirty = TRANSFORM | CONTENT;
  /**
   * Where anything under it may take the pointer, in its own space, as the
   * pointer's pick last worked it out (input/hit-test.ts), and whether a
   * change under it since has made that stale: the renderer's flags are
   * cleared as it syncs, these as the pick reads them. A move alone marks
   * its ancestors, not it: its bounds in its own space stand.
   */
  pickBounds: Rect | null = null;
  pickStale = true;
  /** The scroll its pick bounds were worked out for: a scroll's change marks it only moved. */
  pickScroll: Rect | null = null;
  /** Whether its pick bounds are being worked out, under which a hitArea or hit test state may meet it again. */
  pickMeasuring = false;
  /**
   * The pick (pickWork.picks) before which it or something under it last
   * changed, or it was made: one that changes between every two picks is
   * not worth its bounds, and the pick goes through it instead.
   */
  pickChangedAt = pickWork.picks;
  /**
   * The display objects whose frames its frames run: a container's own
   * children array, a button's states (ButtonObject), none for the rest.
   * A field every object has, so that the walks each frame, which visit
   * every object, read it without asking its class.
   */
  frameChildren: readonly DisplayObject[] = NO_CHILDREN;
  /** Whether it is a MovieClip (CLIP) or a ButtonObject (BUTTON), for those walks likewise: OTHER for the rest. */
  kind = OTHER;
  /**
   * Whether a frame script may be due at or under it, on the walk of a
   * round of frame scripts: a clip's frame not yet scripted, or one under
   * it, as markScriptsDue marks them. A round walks only what is marked,
   * and takes the marks of what it walks off but for the clips still due.
   */
  scriptsDue = false;
  /**
   * Whether a clip whose advance does something may be at or under it, on
   * the frame's advance walk (display/advance.ts): marked by markAdvanceDue
   * as such a clip comes to be, and taken off by the walk where none is.
   */
  advanceDue = false;
  /** The buttons whose state it is, which the rounds walk it from too, its parent or not; null for none. */
  stateOf: ButtonObject[] | null = null;
  /**
   * The buttons whose hit test state it is, AS3's or AVM1's, whose pick
   * bounds take it in from no container: a change in it or under it marks
   * theirs stale too (pickChanged); null for none. Held as stateOf holds
   * them, which keeps a button alive as long as its state already.
   */
  hitTestOf: ButtonObject[] | null = null;
  /**
   * Its entry among the orphans (Lifecycle), whose `due` is its scriptsDue
   * and `advances` its advanceDue, as an orphan, told by `gained`
   * (orphanGains); null for none.
   */
  orphanEntry: {
    due: boolean;
    advances: boolean;
    gained(display: DisplayObject): void;
  } | null = null;

  private weakRef: WeakRef<this> | null = null;

  /**
   * This object, weakly, as a store it shows or fills with holds it: the
   * same each time, made as it is first asked for, which most never are,
   * though timelines make thousands of objects a second.
   */
  get ref(): WeakRef<this> {
    this.weakRef ??= new WeakRef(this);
    return this.weakRef;
  }
  /**
   * The last depth this clips, as a timeline's mask, or 0: a mask is not
   * drawn, and clips the children after it until one placed deeper.
   */
  clipDepth = 0;
  /** The object `mask` set clips this one to; and the one it clips, for such a mask. */
  mask: DisplayObject | null = null;
  maskOf: DisplayObject | null = null;
  /**
   * scrollRect as set, its edges whole pixels, and as the last render took
   * it, which the drawing, bounds and points go by: Flash's takes effect
   * when it next draws.
   */
  scrollRect: Rect | null = null;
  private scrollTaken: Rect | null = null;

  /** The scroll a 3D object has none of: Flash draws, bounds and hits all of it whatever its scrollRect. */
  get scroll(): Rect | null {
    return this.space ? null : this.scrollTaken;
  }

  set scroll(r: Rect | null) {
    this.scrollTaken = r;
  }
  /**
   * Its 9-slice grid, in its own space, in pixels (display/scale9.ts): its
   * symbol's DefineScalingGrid's, or what a script set; null for none.
   */
  scale9Grid: Rect | null = null;
  /** Its blend mode, as BlendMode names it. */
  blendMode = "normal";
  /**
   * How many objects at and under it blend with what is below them in a
   * mode other than normal and layer (blendsBelow), kept as modes change
   * and children come and go: a clip cached as a bitmap that holds one is
   * drawn as a layer, which they blend with as Flash blends them with its
   * bitmap (scene/walk.ts).
   */
  blendsWithin = 0;
  /**
   * Whether it is in its parent's list of children, as a button's states
   * and the parts it makes of them, which have it as their parent, are not
   * (countBlends).
   */
  listed = false;
  /**
   * Its blend shader's kernel as it was when set, with its parameters and
   * images then, which "shader" blends it with; kept through other modes.
   */
  blendShader: ShaderUse | null = null;
  /** Its filters' values, which its `filters` reads copies of. */
  filters: readonly Filter[] = NO_FILTERS;
  /**
   * Its 3D transform, from when a script first sets a 3D property, its
   * matrix3D, or its 2D matrix to null, until it sets matrix3D to null: in
   * place of the 2D matrix to a script, and drawn, bounded and hit in
   * perspective (`placed`).
   */
  space: Space | null = null;
  /** The perspective projection a script set on its transform, or null. */
  projection: Projection | null = null;
  /**
   * The renderer's span of it (scene/spans.ts): where its subtree lay in the
   * scene list a view last wrote, which only that view reads; null for none.
   */
  span: object | null = null;
  /** Last change other than visibility, which BitmapData.draw ignores on its source. */
  changedForDrawAt = 0;
  /** Last change other than a pure translation, for a filtered object's mask (FilterLayers). */
  changedInPlaceAt = 0;
  /** Last change other than a 2D matrix write, for stage interpolation. */
  changedBeyondMatrixAt = 0;
  /** Every change advances at least one of the two stamps. */
  get changedAt(): number {
    return Math.max(this.changedForDrawAt, this.changedInPlaceAt);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.invalidate(TRANSFORM | VISIBILITY);
  }

  /** A store it shows or fills with changed its pixels, or was disposed. */
  pixelsChanged(disposed: boolean): void {
    this.invalidate(disposed ? CONTENT : PIXELS);
  }

  /**
   * Mark a change, and that its ancestors have a changed descendant. A
   * `move` translated its 2D matrix and changed nothing else, which leaves
   * changedInPlaceAt be; told so of more than TRANSFORM, it is a change.
   */
  invalidate(what: number, move = false): void {
    const stamp = ++pickWork.changes;
    if (what !== (TRANSFORM | VISIBILITY)) {
      this.changedForDrawAt = stamp;
    }

    const matrixOnly = what === (TRANSFORM | MATRIX);
    what &= ~(VISIBILITY | MATRIX);
    this.dirty |= what;
    if (!move || what !== TRANSFORM) {
      this.changedInPlaceAt = stamp;
      if (!matrixOnly) {
        this.changedBeyondMatrixAt = stamp;
      }
    }

    for (let p = this.parent; p && !p.descendantsDirty; p = p.parent) {
      p.descendantsDirty = true;
    }

    // Its own pick bounds stand when it only moves; its ancestors' do not.
    this.pickChanged(what !== TRANSFORM);
  }

  /**
   * Mark the pick bounds above it stale, and its own unless `own` is false
   * (input/hit-test.ts), and those of the buttons it or one above it is the
   * hit test state of, and above them: one marked since the last pick, and
   * stale still, has had all that marked already (markedSince).
   */
  pickChanged(own: boolean): void {
    const picks = pickWork.picks;
    if (own) {
      this.pickStale = true;
      this.pickChangedAt = picks;
    }

    if (this.hitTestOf !== null) {
      hitTestChanged(this, picks);
    }

    for (let p = this.parent; p && !markedSince(p, picks); p = p.parent) {
      p.pickStale = true;
      p.pickChangedAt = picks;
      if (p.hitTestOf !== null) {
        hitTestChanged(p, picks);
      }
    }
  }

  /**
   * Its matrix after its scroll's shift: from what it draws to its parent's
   * space. A 3D object's is its plane in perspective (display/perspective.ts),
   * kept until anything is invalidated, as an ancestor's move changes it.
   */
  get placed(): Matrix {
    if (this.space) {
      return this.perspective();
    }

    return this.scroll ? shifted(this.matrix, this.scroll) : this.matrix;
  }

  private perspective(): Matrix {
    return this.planes().placed;
  }

  /**
   * A 3D object's planes (display/perspective.ts): in its parent's space,
   * in its projector's, and the way back from the projector's to its
   * parent's, kept as `placed` is.
   */
  planes(): { placed: Matrix; own: Matrix; back: Matrix | null } {
    const space = this.space as Space;
    if (space.planeAt !== pickWork.changes || !space.planes) {
      space.planes = placedInPerspective(this);
      space.planeAt = pickWork.changes;
    }

    return space.planes;
  }

  /** Its 2D matrix after its scroll's shift, a 3D object's its matrix3D's x and y rows: what a mask draws by. */
  get flatPlaced(): Matrix {
    return this.scroll ? shifted(this.matrix, this.scroll) : this.matrix;
  }

  /** Whether `o` is this or under it. */
  encloses(o: DisplayObject): boolean {
    for (let p: DisplayObject | null = o; p; p = p.parent) {
      if (p === this) {
        return true;
      }
    }

    return false;
  }

  /**
   * Clip this to `mask`'s fills, or to nothing for null. A mask clips one
   * object: set on another it leaves the one before, as Flash's does.
   */
  setMask(mask: DisplayObject | null): void {
    if (this.mask === mask) {
      return;
    }

    if (this.mask) {
      this.mask.maskOf = null;
      this.mask.invalidate(TRANSFORM);
    }

    if (mask?.maskOf) {
      mask.maskOf.mask = null;
      mask.maskOf.invalidate(TRANSFORM);
    }

    this.mask = mask;
    if (mask) {
      mask.maskOf = this;
      mask.invalidate(TRANSFORM);
    }

    this.invalidate(TRANSFORM);
  }

  setCachedAsBitmap(cached: boolean): void {
    this.cachedAsBitmap = cached;
    this.invalidate(TRANSFORM);
  }

  /** A script set a property a place gives (`transformed`), which is also a touch (`scripted`). */
  touch(): void {
    this.scripted = true;
    this.transformed = true;
  }

  get scaleX(): number {
    if (!this.decomposed) {
      this.decompose();
    }

    return this._scaleX;
  }

  get scaleY(): number {
    if (!this.decomposed) {
      this.decompose();
    }

    return this._scaleY;
  }

  /** In degrees, -180 to 180, as Flash reports it. */
  get rotation(): number {
    if (!this.decomposed) {
      this.decompose();
    }

    return this._rotation;
  }

  /** The second column's turn beyond the first's, in degrees: 0 but for a matrix that skews. */
  get skew(): number {
    if (!this.decomposed) {
      this.decompose();
    }

    return this._skew;
  }

  /** Take the adopted 2D matrix apart into scales, rotation and skew on first need. */
  private decompose(): void {
    const m = this[LOCAL_MATRIX];
    this._scaleX = Math.hypot(m.a, m.b);
    this._scaleY = Math.hypot(m.c, m.d);
    this._rotation = Math.atan2(m.b, m.a) * DEGREES;
    this._skew = normalizeDegrees(Math.atan2(-m.c, m.d) * DEGREES - this._rotation);
    this.decomposed = true;
  }

  /**
   * The matrix set whole, and taken apart on demand: the scales are its
   * columns' lengths, the rotation the first column's angle, the skew the
   * second's beyond that. A negative scale set as such is not recovered: a
   * half turn is what the matrix says. It leaves 3D.
   */
  setMatrix(m: Matrix): void {
    this.adoptMatrix({ ...m }, false);
  }

  /** Keep a matrix by reference. Timeline placements can share it until a setter replaces it. */
  private adoptMatrix(m: Readonly<Matrix>, shared: boolean): void {
    // Out of 3D, or scaled, turned or skewed, it may draw otherwise than moved.
    const flat = this.space === null;
    const move = flat && sameLinear(this[LOCAL_MATRIX], m);
    this.space = null;
    this.unmade = false;
    this.#sharedMatrix = false;
    if (shared) {
      // Only our accessor can detach a borrowed matrix on host access.
      // An overriding field has its own value and needs its own copy.
      this.#matrixValue = m;
      this.#sharedMatrix = this.matrix === m;
      if (!this.#sharedMatrix) {
        this.matrix = { ...m };
      }
    } else {
      this.matrix = m;
    }

    this.decomposed = false;
    this.invalidate(flat ? TRANSFORM | MATRIX : TRANSFORM, move);
  }

  /**
   * A scale set stretches its column of the matrix in proportion, so the
   * other column stays exactly as it was, as Flash's does (the corpus's
   * `displayobject_invalid_floats`); from a scale of 0 or NaN, where there
   * is no proportion, the column is made anew from the angles. A NaN is
   * reported back as set, as Flash reports it: a NaN scale zeroes its
   * column, a NaN rotation leaves the matrix as it was and counts as none
   * from then on.
   */
  setScaleX(v: number): void {
    if (this.space) {
      this.set3D("scaleX", v);
      return;
    }

    if (!this.decomposed) {
      this.decompose();
    }

    if (this.unmade) {
      this._scaleX = v;
      this.remake();
      return;
    }

    const column = scaled(v, this._scaleX, this[LOCAL_MATRIX].a, this[LOCAL_MATRIX].b);
    this._scaleX = v;
    if (column) {
      this.matrix = { ...this[LOCAL_MATRIX], a: column[0], b: column[1] };
      this.invalidate(TRANSFORM | MATRIX);
    } else {
      this.remake();
    }
  }

  setScaleY(v: number): void {
    if (this.space) {
      this.set3D("scaleY", v);
      return;
    }

    if (!this.decomposed) {
      this.decompose();
    }

    if (this.unmade) {
      this._scaleY = v;
      this.remake();
      return;
    }

    const column = scaled(v, this._scaleY, this[LOCAL_MATRIX].c, this[LOCAL_MATRIX].d);
    this._scaleY = v;
    if (column) {
      this.matrix = { ...this[LOCAL_MATRIX], c: column[0], d: column[1] };
      this.invalidate(TRANSFORM | MATRIX);
    } else {
      this.remake();
    }
  }

  setRotation(degrees: number): void {
    if (this.space) {
      this.set3D("rotationZ", degrees);
      return;
    }

    if (!this.decomposed) {
      this.decompose();
    }

    this._rotation = normalizeDegrees(degrees);
    if (!Number.isNaN(degrees)) {
      this.remake();
    }
  }

  private remake(): void {
    this.unmade = false;
    const [sinR, cosR] = sinCos(this._rotation || 0);
    const [sinQ, cosQ] = sinCos((this._rotation || 0) + this._skew);
    this.matrix = {
      a: (this._scaleX || 0) * cosR,
      b: (this._scaleX || 0) * sinR,
      c: -(this._scaleY || 0) * sinQ,
      d: (this._scaleY || 0) * cosQ,
      tx: this[LOCAL_MATRIX].tx,
      ty: this[LOCAL_MATRIX].ty,
    };
    this.invalidate(TRANSFORM | MATRIX);
  }

  /** Its 3D transform, made from the 2D matrix the first time, a -0 in it taken as 0. */
  enter3D(): Space {
    if (!this.space) {
      const m = this[LOCAL_MATRIX];
      this.setMatrix3D(
        Float32Array.of(m.a, m.b, 0, 0, m.c, m.d, 0, 0, 0, 0, 1, 0, m.tx, m.ty, 0, 1).map(
          (v) => v + 0,
        ),
        true,
      );
    }

    return this.space as Space;
  }

  /**
   * One 3D property set, as Flash's: a position moves the matrix3D, as set
   * whole or not; a scale or rotation makes it again from all of them, a
   * rotation as set, not brought within ±180, a scale no nearer 0 than
   * LEAST_SCALE_3D, and a float32 if the matrix was set whole since the
   * last such set. A NaN position or rotation is 0. A scale or rotation
   * set where the 2D matrix could not be taken apart makes it the
   * identity, at the origin, and is lost, as in Flash.
   */
  set3D(key: SpaceProperty, v: number): void {
    const space = this.enter3D();
    const at = ["x", "y", "z"].indexOf(key);
    if (at >= 0) {
      space[key] = Number.isNaN(v) ? 0 : v;
      space.shown[12 + at] = space[key];
      space.raw.set(space.shown);
      this.flatten();
      return;
    }

    if (space.singular) {
      this.setMatrix3D(identity3D());
      return;
    }

    if (!key.startsWith("scale")) {
      space[key] = Number.isNaN(v) ? 0 : v;
    } else {
      const kept = Math.abs(v) >= LEAST_SCALE_3D ? v : LEAST_SCALE_3D;
      space[key] = space.composed ? kept : Math.fround(kept);
    }

    // In float32 radians, as adl's sines and cosines of them are, to the last bit.
    const radians = [space.rotationX, space.rotationY, space.rotationZ].map((r) =>
      Math.fround((r * Math.PI) / 180),
    );
    space.shown.set(
      compose3D(
        [space.x, space.y, space.z],
        radians,
        [space.scaleX, space.scaleY, space.scaleZ],
        "eulerAngles",
      ),
    );
    // In place: a Matrix3D a script holds of it shows the change (transform.matrix3D).
    space.raw.set(space.shown);
    space.composed = true;
    this.flatten();
  }

  /**
   * The matrix3D set whole, and taken apart into the properties as
   * Matrix3D.decompose would; null back to 2D, at the identity, with the
   * scales and rotation it had before it went 3D. Null in 2D changes
   * nothing. One made from the 2D matrix (`flat`) with a column of no
   * length reads as the identity at its position, as in Flash, where a
   * matrix3D set so reads as NaN. The values go into the matrix it has,
   * which a script's Matrix3D may share (transform.matrix3D), unless it
   * `adopt`s `raw` itself, a Matrix3D's that a script set.
   */
  setMatrix3D(raw: Float32Array | null, flat = false, adopt = false): void {
    if (!raw) {
      if (this.space) {
        const before = this.space.flat;
        this.setMatrix(IDENTITY);
        [this._scaleX, this._scaleY, this._rotation, this._skew] = before;
        this.decomposed = true;
        this.unmade = true;
      }

      return;
    }

    // Only a 2D matrix waits to be taken apart: flatten() leaves a 3D one decomposed.
    if (!this.decomposed) {
      this.decompose();
    }

    const before = this.space?.flat ?? [this._scaleX, this._scaleY, this._rotation, this._skew];

    const kept = this.space?.raw;
    const [[x, y, z], rotation, [scaleX, scaleY, scaleZ]] = decompose3D(raw, "eulerAngles");
    const singular = flat && (scaleX === 0 || scaleY === 0);
    const [rotationX, rotationY, rotationZ] = singular
      ? [0, 0, 0]
      : rotation.map((r) => r * DEGREES);
    let held = raw;
    if (!adopt && kept) {
      kept.set(raw);
      held = kept;
    } else if (!adopt) {
      held = new Float32Array(raw);
    }

    this.space = {
      x,
      y,
      z,
      scaleX: singular ? 1 : scaleX,
      scaleY: singular ? 1 : scaleY,
      scaleZ: singular ? 1 : scaleZ,
      rotationX,
      rotationY,
      rotationZ,
      raw: held,
      shown: new Float32Array(held),
      singular,
      composed: false,
      flat: before,
    };
    this.flatten();
  }

  /**
   * Its matrix, `raw`, changed in place through a Matrix3D a script holds of
   * it, which Flash's getter hands out live: taken apart again, as adl reads
   * the properties after; nothing if it is no longer its matrix.
   */
  matrix3DChanged(raw: Float32Array): void {
    if (this.space?.raw === raw) {
      this.touch();
      this.setMatrix3D(raw);
    }
  }

  /** The 2D fields from the 3D transform: the matrix its x and y rows, which a mask draws by (`flatPlaced`). */
  private flatten(): void {
    const space = this.space as Space;
    const m = space.shown;
    this.matrix = { a: m[0], b: m[1], c: m[4], d: m[5], tx: m[12], ty: m[13] };
    this._scaleX = space.scaleX;
    this._scaleY = space.scaleY;
    this._rotation = space.rotationZ;
    this._skew = 0;
    this.decomposed = true;
    this.invalidate(TRANSFORM);
  }

  /** Apply record `i` of `places`: its transform, colour, name and visibility; to one a script transformed, its name and clip depth only. */
  applyPlace(places: Places, i: number): void {
    const name = places.name(i);
    if (name !== null) {
      this.name = name;
      this.timelineNamed = true;
    }

    if (this.transformed) {
      if (places.clipDepth(i) >= 0) {
        this.applyRare(places, i, true);
      }

      return;
    }

    const matrix = places.matrix(i);
    if (matrix >= 0) {
      this.adoptMatrix(places[SHARED_MATRIX](matrix), true);
    }

    const color = places.colorTransform(i);
    if (color >= 0) {
      this.colorTransform = places.colorObject(color);
      this.invalidate(TRANSFORM);
    }

    const ratio = places.ratio(i);
    if (ratio >= 0) {
      this.ratio = ratio;
    }

    const visible = places.visible(i);
    if (visible !== null) {
      this.setVisible(visible);
      if (!visible) {
        this.focusDrop?.(this);
      }
    }

    // Apart, and once tested: applyPlace runs for each move of each frame, and grown it is no longer inlined.
    if (places.setsRare(i)) {
      this.applyRare(places, i, false);
    }
  }

  /**
   * What a place sets that few do: a clip depth, a blend mode, filters,
   * cacheAsBitmap; to one a script `transformed`, its clip depth and
   * cacheAsBitmap alone.
   */
  private applyRare(places: Places, i: number, transformed: boolean): void {
    const cacheAsBitmap = places.cacheAsBitmap(i);
    if (cacheAsBitmap !== null) {
      this.setCachedAsBitmap(cacheAsBitmap);
    }

    const filters = transformed ? null : places.filters(i);
    if (filters !== null) {
      this.filters = placedFilters(filters);
      this.invalidate(TRANSFORM);
    }

    const clipDepth = places.clipDepth(i);
    if (clipDepth >= 0 && clipDepth !== this.clipDepth) {
      this.clipDepth = clipDepth;
      this.invalidate(TRANSFORM);
      this.parent?.invalidate(CHILDREN);
    }

    const blendMode = transformed ? -1 : places.blendMode(i);
    if (blendMode >= 0) {
      this.setBlendMode(BLEND_MODES[blendMode] ?? "normal");
    }
  }

  /** Its blend shader set: blended by it from now on, in the "shader" mode. */
  setBlendShader(use: ShaderUse): void {
    this.blendShader = use;
    this.changeBlendMode("shader");
    this.invalidate(TRANSFORM);
  }

  /** How it is composited with what is below it (BLEND_MODES). */
  setBlendMode(mode: string): void {
    if (mode !== this.blendMode) {
      this.changeBlendMode(mode);
      this.invalidate(TRANSFORM);
    }
  }

  /** Its blend mode set, and its and its ancestors' blendsWithin with it. */
  private changeBlendMode(mode: string): void {
    const was = blendsBelow(this.blendMode);
    this.blendMode = mode;
    const now = blendsBelow(mode);
    if (was !== now) {
      countBlends(this, now ? 1 : -1);
    }
  }
}

/**
 * `by` blends (blendsWithin) come into `o`, or go, and into each above it
 * as far as each is in its parent's list (listed): a button's states and
 * the parts it makes of them have it as their parent though they are not.
 */
export function countBlends(o: DisplayObject, by: number): void {
  if (by === 0) {
    return;
  }

  for (let d: DisplayObject | null = o; d; d = d.listed ? d.parent : null) {
    d.blendsWithin += by;
  }
}

/**
 * Whether blend mode `mode` (BLEND_MODES) blends with what is below, as
 * normal and layer do not.
 */
export function blendsBelow(mode: string): boolean {
  return mode !== "normal" && mode !== "layer";
}

/** The root `d` is under, or is: the nearest display object up from it that carries a LoaderInfo; null under none, as for one a script made and did not add. */
export function rootOf(d: DisplayObject): DisplayObject | null {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    if (o.loaderInfo) {
      return o;
    }
  }

  return null;
}
