// flash.display.DisplayObjectContainer: children by index, as AS3 sees
// them, over the player's render-ordered list.
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../../../as3/types.js";
import { hitsOwnPoint } from "../../../display/bounds.js";
import { Container, type DisplayObject, MovieClip, pickWork } from "../../../display/display.js";
import type { Scripting } from "../../../scripting.js";
import { textSnapshotOf } from "../text/TextSnapshot.js";

type Value = avm2.Value;

export function containerNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  // s.rt at call time: the natives are made before the runtime that holds them is.
  const childOf = (v: Value): DisplayObject => {
    const d = v?.$display as DisplayObject | undefined;
    if (!d) {
      throw s.rt.error("TypeError", 2007, "child");
    }

    return d;
  };
  const ownChild = (c: Container, v: Value): DisplayObject => {
    const d = childOf(v);
    if (d.parent !== c) {
      throw s.rt.error("ArgumentError", 2025);
    }

    return d;
  };
  /**
   * Where `d` is in `c`'s list, or -1. One the timeline is taking out is
   * out of the list while its removal is told of, its parent still `c`.
   */
  const indexOf = (c: Container, d: DisplayObject): number =>
    d.parent === c ? c.children.indexOf(d) : -1;
  const ownIndex = (c: Container, d: DisplayObject): number => {
    const i = indexOf(c, d);
    if (i < 0) {
      throw s.rt.error("ArgumentError", 2025);
    }

    return i;
  };
  const indexIn = (c: Container, v: Value, max = c.children.length - 1): number => {
    const i = s.rt.toInt(v);
    if (i < 0 || i > max) {
      throw s.rt.error("RangeError", 2006);
    }

    return i;
  };
  /**
   * `v` as a child to add: an AVM1Movie stays in its Loader under a root of
   * SWF 10 or later, refused before the index is looked at, as Flash Player
   * 32 refuses it (the corpus's mixed_avm/avm2_loads_avm1_v10; one of SWF 9
   * takes it, avm2_loads_avm1_v9).
   */
  const addable = (v: Value): DisplayObject => {
    const d = childOf(v);
    if (d instanceof MovieClip && d.avm1Root && (s.root?.library.version ?? 10) > 9) {
      throw s.rt.error("ArgumentError", 2180);
    }

    return d;
  };
  /** `d` put at `index` of `c`; `moved` if it is in `c`'s list already. */
  const add = (c: Container, v: Value, d: DisplayObject, index: number, moved: boolean): Value => {
    // Adding an ancestor, or itself, would make a cycle.
    for (let o: DisplayObject | null = c; o; o = o.parent) {
      if (o === d) {
        throw s.rt.error("ArgumentError", 2150);
      }
    }

    // Out of another parent first, with its events; within the same one, a move only. One the
    // timeline is taking out of `c` is told of already.
    if (d.parent && d.parent !== c) {
      s.lifecycle.removing(d);
    }

    c.addChildAt(d, index);
    if (!moved) {
      s.lifecycle.added(d);
    }

    return v;
  };
  class DisplayObjectContainerNatives {
    declare $display: Container;
    declare $mouseChildren: boolean | undefined;

    get textSnapshot(): Value {
      return textSnapshotOf(s, this.$display);
    }

    get numChildren(): number {
      return this.$display.children.length;
    }

    /** Itself, if a clip, and every clip in it stopped, those not yet made alive too. */
    stopAllMovieClips(): void {
      const stop = (d: DisplayObject) => {
        if (d instanceof MovieClip) {
          d.playing = false;
        }

        if (d instanceof Container) {
          for (const child of d.children) {
            stop(child);
          }
        }
      };
      stop(this.$display);
    }

    addChild(child: Value): Value {
      const c = this.$display;
      const d = addable(child);
      // Already a child: moved to the top.
      const moved = indexOf(c, d) >= 0;
      return add(c, child, d, c.children.length - (moved ? 1 : 0), moved);
    }

    addChildAt(child: Value, index: Value): Value {
      const c = this.$display;
      const d = addable(child);
      const moved = indexOf(c, d) >= 0;
      return add(c, child, d, indexIn(c, index, c.children.length - (moved ? 1 : 0)), moved);
    }

    removeChild(child: Value): Value {
      const c = this.$display;
      s.lifecycle.remove(ownChild(c, child));
      return child;
    }

    // A child without an AS3 object, as a refused class's placed character is, stays, and
    // null is given, as Flash does (bound-abstract-display).
    removeChildAt(index: Value): Value {
      const c = this.$display;
      const d = c.children[indexIn(c, index)];
      if (!d.object) {
        return null;
      }

      s.lifecycle.remove(d);
      return d.object;
    }

    removeChildren(begin: Value, end: Value): void {
      const c = this.$display;
      const n = c.children.length;
      const from = begin === undefined ? 0 : s.rt.toInt(begin);
      const to = end === undefined ? 0x7fffffff : s.rt.toInt(end);
      // `end` is the last one removed. Its default, 0x7fffffff, stands for the last child, and
      // with it a `begin` past the end removes nothing where Flash would otherwise throw.
      const all = to === 0x7fffffff;
      if (from < 0 || (!all && (to >= n || from > to))) {
        throw s.rt.error("RangeError", 2006);
      }

      // Those there when it began, each from wherever a listener put it meanwhile, as Flash's
      // are; one a listener took off already is left be.
      for (const d of c.children.slice(from, all ? n : to + 1)) {
        if (d.parent) {
          s.lifecycle.remove(d);
        }
      }
    }

    /**
     * What draws under a point of the stage, of this container's
     * descendants: each visible one whose own drawing is there, within
     * its masks, parents before their children, as the corpus's
     * `displayobjectcontainer_getobjectsunderpoint` has Flash's; masks and
     * objects without a face to a script are left out.
     */
    getObjectsUnderPoint(point: Value): Value {
      if (point === null || point === undefined) {
        throw s.rt.error("TypeError", 2007, "point");
      }

      const p = point as As3<"flash.geom::Point">;
      const x = s.rt.toNumber(s.rt.prop(p, "x"));
      const y = s.rt.toNumber(s.rt.prop(p, "y"));
      const found: Value[] = [];
      const stage = s.stage;
      if (!stage) {
        return s.rt.array(found);
      }

      const visit = (c: Container): void => {
        for (const d of c.children) {
          if (!d.visible || d.clipDepth > 0 || d.maskOf) {
            continue;
          }

          if (d.object && hitsOwnPoint(d, x, y, stage)) {
            found.push(d.object);
          }

          if (d instanceof Container) {
            visit(d);
          }
        }
      };
      visit(this.$display);
      return s.rt.array(found);
    }

    /** Whether a security sandbox hides any of them: the player has none. */
    areInaccessibleObjectsUnderPoint(point: Value): boolean {
      if (point === null || point === undefined) {
        throw s.rt.error("TypeError", 2007, "point");
      }

      return false;
    }

    getChildAt(index: Value): Value {
      const c = this.$display;
      return c.children[indexIn(c, index)].object;
    }

    getChildIndex(child: Value): number {
      const c = this.$display;
      return ownIndex(c, childOf(child));
    }

    setChildIndex(child: Value, index: Value): void {
      const c = this.$display;
      const d = childOf(child);
      ownIndex(c, d);
      c.addChildAt(d, indexIn(c, index));
    }

    getChildByName(name: Value): Value {
      if (name === null || name === undefined) {
        throw s.rt.error("TypeError", 2007, "name");
      }

      return this.$display.children.find((d) => d.name === name)?.object ?? null;
    }

    contains(child: Value): boolean {
      const c = this.$display;
      for (let o: DisplayObject | null = child?.$display ?? null; o; o = o.parent) {
        if (o === c) {
          return true;
        }
      }

      return false;
    }

    swapChildren(a: Value, b: Value): void {
      const c = this.$display;
      const x = childOf(a);
      ownIndex(c, x);
      const y = childOf(b);
      ownIndex(c, y);
      c.swapChildren(x, y);
    }

    // Nothing moves where either is a child without an AS3 object (bound-abstract-display).
    swapChildrenAt(a: Value, b: Value): void {
      const c = this.$display;
      const x = c.children[indexIn(c, a)];
      const y = c.children[indexIn(c, b)];
      if (x.object && y.object) {
        c.swapChildren(x, y);
      }
    }

    get mouseChildren(): boolean {
      return this.$mouseChildren ?? true;
    }

    set mouseChildren(v: Value) {
      this.$mouseChildren = !!v;
      pickWork.changes++;
    }

    declare $tabChildren: boolean | undefined;

    // The stage's is always true: setting it sets the root's, removed or not, as Ruffle has it.
    get tabChildren(): boolean {
      return this === s.stage?.object ? true : (this.$tabChildren ?? true);
    }

    set tabChildren(v: Value) {
      const target = this === s.stage?.object ? s.root?.object : this;
      if (target) {
        (target as unknown as { $tabChildren: boolean }).$tabChildren = !!v;
      }
    }
  }

  avm2.registerNativeClass(
    natives,
    "flash.display::DisplayObjectContainer",
    DisplayObjectContainerNatives,
  );
  return natives;
}
