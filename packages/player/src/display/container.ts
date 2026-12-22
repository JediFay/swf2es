// A display object with children. It keeps them in render order, which
// is their index in AS3, and apart from it the children the timeline
// placed, by depth, which is how SWF tags address them; a child the
// timeline places goes before the first child of a greater depth.
import {
  advancing,
  CHILDREN,
  countBlends,
  DisplayObject,
  markAdvanceDue,
  markScriptsDue,
  OTHER,
  orphanGains,
  parentage,
  scriptWork,
} from "./displayobject.js";
import type { Library } from "./timeline.js";
import type { WalkList } from "./walk.js";

/** The depths of a container the timeline has placed nothing in, one for them all: placeAtDepth makes its own. */
const NO_DEPTHS: Map<number, DisplayObject> = new Map();

export class Container extends DisplayObject {
  /** The library whose timeline this is, for what it tells of children going; a script's container has none. */
  library: Library | null = null;
  /** Its children in render order: index 0 is drawn first, below the rest. */
  readonly children: DisplayObject[] = [];
  /** The children the timeline placed, by depth; written to only where it holds one (placeAtDepth). */
  depths = NO_DEPTHS;
  /**
   * Whether each child is known to have a depth, none less than that of the
   * one before it, as where nothing but placeAtDepth put them there: the
   * place of another is then found by halves. Whatever else puts, moves or
   * renumbers one takes it off, and a scan that finds them so again puts it
   * back (indexForDepth).
   */
  protected inDepthOrder = true;
  /** Whether a descendant changed since the renderer last synced. */
  descendantsDirty = true;
  /**
   * The clips and buttons the frame's walks visit at and under it, in
   * their order, kept while no clip or container comes or goes below it
   * (walkList), and its arrays after, to be made again in; null where it
   * has never been long enough to keep.
   */
  walk: WalkList | null = null;
  /** Counts the children put on the list, for removeAtDepth to see whether a listener put one back. */
  protected puts = 0;

  constructor(source: "timeline" | "script" = "timeline") {
    super(source);
    this.frameChildren = this.children;
  }

  /**
   * A child came, went or moved: the walks' lists that hold it are made
   * again, those of this container and every one above it. Not for a
   * leaf, a shape or a text, which no walk visits: a timeline's shapes
   * swapped every frame leave the lists be.
   */
  protected relist(child: DisplayObject): void {
    if (child.kind === OTHER && child.frameChildren.length === 0) {
      return;
    }

    for (let p: Container | null = this; p; p = p.parent) {
      const walk = p.walk;
      if (walk?.current) {
        walk.current = false;
        // Emptied, its room kept: one no walk makes again, off the list or now too short to
        // keep, would hold what left it alive.
        (walk.items as (DisplayObject | null)[]).fill(null);
      }
    }
  }

  /** Place `child` at timeline depth `depth`: before the first child of a greater depth. */
  placeAtDepth(child: DisplayObject, depth: number): void {
    this.removeAtDepth(depth);
    const index = this.indexForDepth(depth);
    child.depth = depth;
    advancing.watch?.parent(child, child.parent);
    child.parent = this;
    parentage.changes++;
    insertAt(this.children, index, child);
    child.listed = true;
    countBlends(this, child.blendsWithin);
    advancing.watch?.children(this, index, child, null);
    this.puts++;
    if (this.depths === NO_DEPTHS) {
      this.depths = new Map();
    }

    this.depths.set(depth, child);
    this.relist(child);
    if (this.kind === OTHER) {
      orphanGains(this);
    }

    this.invalidate(CHILDREN);
    scriptWork.changes++;
    if (child.scriptsDue) {
      markScriptsDue(this);
    }

    if (child.advanceDue) {
      markAdvanceDue(this);
    }
  }

  /** The index of the first child of a greater depth than `depth`, or the end: one without a depth is passed by. */
  private indexForDepth(depth: number): number {
    const children = this.children;
    const length = children.length;
    if (this.inDepthOrder) {
      // Mostly on top: scripts place each clip above the last.
      if (length === 0 || (children[length - 1].depth as number) <= depth) {
        return length;
      }

      let low = 0;
      let high = length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((children[middle].depth as number) > depth) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }

      return low;
    }

    let index = -1;
    // A script's child on top, which has no depth, already says no.
    let ordered = length === 0 || children[length - 1].depth !== null;
    let last = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < length && (ordered || index < 0); i++) {
      const d = children[i].depth;
      if (d === null || d < last) {
        ordered = false;
      } else {
        last = d;
      }

      if (index < 0 && d !== null && d > depth) {
        index = i;
      }
    }

    this.inDepthOrder = ordered;
    return index < 0 ? length : index;
  }

  removeAtDepth(depth: number): DisplayObject | null {
    const child = this.depths.get(depth);
    if (!child) {
      return null;
    }

    // An AVM1 clip with an unload handler stays, drawn, at a depth below
    // the timeline's until the next frame, as Flash keeps one (avm1/avm1.ts).
    if (this.library?.avm1?.keeps(child)) {
      const kept = -depth - 1;
      this.depths.delete(depth);
      this.depths.set(kept, child);
      child.depth = kept;
      this.inDepthOrder = false;
      return child;
    }

    // The timeline's removal: a script's goes through the natives, which tell of it themselves.
    // Flash has the child out of the list while it tells of it, still its parent's: the
    // siblings' indexes have closed up, and the parent no longer finds it there (#2025).
    const index = indexIn(this.children, child);
    if (index >= 0) {
      this.takeOut(child, index);
    }

    const puts = this.puts;
    this.library?.removing?.(child, true);
    this.library?.sounds?.removed(child);
    // A listener may have put it on this list again (which Flash does not survive). Where
    // nothing was put on it meanwhile, the search, a whole list's on every removal, is spared.
    if (child.parent === this && (this.puts === puts || !this.children.includes(child))) {
      advancing.watch?.parent(child, this);
      child.parent = null;
      parentage.changes++;
      child.focusDrop?.(child);
    }

    return child;
  }

  /**
   * Take `child` out, wherever it is in the list, and off the timeline's
   * depths; nothing for one not in it, which a listener of its removal may
   * have taken out already.
   */
  removeChild(child: DisplayObject): void {
    const index = indexIn(this.children, child);
    if (index < 0) {
      return;
    }

    this.takeOut(child, index);
    advancing.watch?.parent(child, this);
    child.parent = null;
    parentage.changes++;
    child.focusDrop?.(child);
  }

  /** `child`, at `index`, out of the list and off the depths; its parent is left to the caller. */
  private takeOut(child: DisplayObject, index: number): void {
    if (child.depth !== null) {
      this.depths.delete(child.depth);
      child.depth = null;
    }

    removeAt(this.children, index);
    advancing.watch?.children(this, index, null, child);
    child.listed = false;
    countBlends(this, -child.blendsWithin);
    this.relist(child);
    this.invalidate(CHILDREN);
    scriptWork.changes++;
  }

  /**
   * Put `child` at `index` in render order, as a script's addChildAt does:
   * out of its parent first, and off the timeline's depths, which no
   * longer place it.
   */
  addChildAt(child: DisplayObject, index: number): void {
    const same = child.parent === this;
    child.parent?.removeChild(child);
    advancing.watch?.parent(child, child.parent);
    child.parent = this;
    parentage.changes++;
    const at = same ? Math.min(index, this.children.length) : index;
    insertAt(this.children, at, child);
    this.inDepthOrder = false;
    advancing.watch?.children(this, at, child, null);
    child.listed = true;
    countBlends(this, child.blendsWithin);
    this.puts++;
    this.relist(child);
    if (this.kind === OTHER) {
      orphanGains(this);
    }

    this.invalidate(CHILDREN);
    scriptWork.changes++;
    if (child.scriptsDue) {
      markScriptsDue(this);
    }

    if (child.advanceDue) {
      markAdvanceDue(this);
    }
  }

  swapChildren(a: DisplayObject, b: DisplayObject): void {
    const i = this.children.indexOf(a);
    const j = this.children.indexOf(b);
    this.children[i] = b;
    this.children[j] = a;
    this.inDepthOrder = false;
    advancing.watch?.children(this, i, b, a);
    advancing.watch?.children(this, j, a, b);
    this.relist(a);
    this.relist(b);
    this.invalidate(CHILDREN);
    scriptWork.changes++;
  }
}

/** Where `child`, there once at most, is in `list`, -1 where it is not: the last looked at first, which scripts mostly take. */
function indexIn(list: readonly DisplayObject[], child: DisplayObject): number {
  const last = list.length - 1;
  return last >= 0 && list[last] === child ? last : list.indexOf(child);
}

/** `child` put into `list` at `index`: at its end without splice's array of what it took out. */
function insertAt(list: DisplayObject[], index: number, child: DisplayObject): void {
  if (index === list.length) {
    list.push(child);
  } else {
    list.splice(index, 0, child);
  }
}

/**
 * The child at `index` taken out of `list`: at an end, where scripts mostly
 * take them, without moving the rest, as splice does, telling the collector
 * of each it moves.
 */
function removeAt(list: DisplayObject[], index: number): void {
  if (index === list.length - 1) {
    list.pop();
  } else if (index === 0) {
    list.shift();
  } else {
    list.splice(index, 1);
  }
}
