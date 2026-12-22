// Event dispatch, as Flash's: along a display object's parent chain,
// capture, target, bubble, to the listeners EventDispatcher keeps on each
// AS3 object; or to one object's own, as a broadcast reaches it. The
// player's input and frame events and playerglobal's dispatchEvent all
// go through it.
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../as3/types.js";
import { toStage } from "../display/bounds.js";
import { apply, invert } from "../display/geometry.js";
import type { Scripting } from "../scripting.js";
import { geomSlots } from "./geom-slots.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

const CAPTURING_PHASE = 1;
export const AT_TARGET = 2;
const BUBBLING_PHASE = 3;

export interface Listener {
  /** The function it calls, or null for a weak listener's, which `weak` refers to. */
  fn: Value;
  capture: boolean;
  priority: number;
  /**
   * A weak listener's function (useWeakReference), which it does not keep alive: once that is
   * collected, the listener is gone, as Flash's is once its collector has run.
   */
  weak?: WeakRef<object>;
}

/** The events Flash broadcasts to every display object that listens, on the display list or not, target only. */
export const BROADCAST = new Set(["enterFrame", "frameConstructed", "exitFrame", "render"]);
/**
 * The events Flash broadcasts to every EventDispatcher that listens, display
 * object or not, target only: the player's activation, which, unlike a
 * frame's events, holds no listener alive (Scripting.activationTargets).
 */
export const ACTIVATION = new Set(["activate", "deactivate"]);

/** The function `l` calls: undefined for a weak listener whose function was collected. */
export function handlerOf(l: Listener): Value | undefined {
  return l.weak === undefined ? l.fn : l.weak.deref();
}

/** Whether a listener in `list` would be called: a strong one, or a weak one whose function lives. */
export function hears(list: readonly Listener[] | undefined): boolean {
  if (list === undefined) {
    return false;
  }

  for (let i = 0; i < list.length; i++) {
    const weak = list[i].weak;
    if (weak === undefined || weak.deref() !== undefined) {
      return true;
    }
  }

  return false;
}

/**
 * An event mirror contributes its own listeners to the line, even after
 * the line becomes invalid and no longer forwards events. A line with a
 * mirror always hears mouseMove and rollOut, of which it makes its
 * mirrors' mouseOver and mouseOut, and whose regions follow the pointer
 * though none listens yet: Flash's hasEventListener is true of the two and
 * their events are the line's (adl and Flash Player 32).
 */
export function listens(o: AsObject, type: string): boolean {
  if (hears(o.$listeners?.get(type))) {
    return true;
  }

  const regions = o.$mirrorRegions?.$a;
  if (regions) {
    const follows = type === "mouseMove" || type === "rollOut";
    for (let i = 0; i < regions.length; i++) {
      const mirror = regions[i]?.$mirror;
      if (mirror && (follows || hears(mirror.$listeners?.get(type)))) {
        return true;
      }
    }
  }

  return false;
}

/** Whether `list` has a strong listener, which keeps a broadcast's target alive. */
export const holdsTarget = (list: readonly Listener[]) => list.some((l) => l.weak === undefined);

/**
 * `o`'s listeners for `type` changed: the broadcast of it holds `o` as
 * those left ask, or no longer reaches it if none is. One a broadcast no
 * longer reached (stopAll) stays so.
 */
export function listenersChanged(s: Scripting, o: AsObject, type: string): void {
  const list = o.$listeners?.get(type) as Listener[] | undefined;
  const none = list === undefined || list.length === 0;
  if (BROADCAST.has(type)) {
    if (none) {
      s.broadcastTargets(type).delete(o);
    } else {
      s.broadcastTargets(type).hold(o, holdsTarget(list));
    }
  } else if (none && ACTIVATION.has(type)) {
    s.activationTargets(type).delete(o);
  }
}

/** `o`'s weak listeners for `type` whose function was collected taken off, as a dispatch finds them. */
function dropCollected(s: Scripting, o: AsObject, type: string): void {
  const list = o.$listeners?.get(type) as Listener[] | undefined;
  if (list === undefined) {
    return;
  }

  let kept = 0;
  for (let i = 0; i < list.length; i++) {
    const l = list[i];
    if (l.weak === undefined || l.weak.deref() !== undefined) {
      list[kept++] = l;
    }
  }

  if (kept < list.length) {
    list.length = kept;
    listenersChanged(s, o, type);
  }
}

/**
 * Where an event keeps what dispatch reads and writes, by field: the slots
 * of playerglobal's AS3 fields (as3/playerglobal/src/flash/events/Event.as),
 * which compiled code reads directly, or under Flash Player's playerglobal
 * the fields its natives keep (playerglobal/flash/events/Event.ts).
 */
export interface EventFields {
  type: string;
  bubbles: string;
  target: string;
  currentTarget: string;
  phase: string;
  /** 0 propagating, 1 stopped after the current object, 2 stopped at once. */
  stopped: string;
  prevented: string;
}

/** The fields of `s`'s events, found once playerglobal is loaded. */
export function eventFields(s: Scripting): EventFields {
  if (s.eventFields) {
    return s.eventFields;
  }

  const cls = s.rt.classNamed("flash.events::Event");
  const field = (as3: string, native: string) => avm2.instanceVarField(cls, as3) ?? native;
  s.eventFields = {
    type: field("_type", "$type"),
    bubbles: field("_bubbles", "$bubbles"),
    target: field("_target", "$target"),
    currentTarget: field("_currentTarget", "$currentTarget"),
    phase: field("_eventPhase", "$phase"),
    stopped: field("_stopped", "$stopped"),
    prevented: field("_prevented", "$prevented"),
  };
  return s.eventFields;
}

/** The display object `o` is the face of, if it is one. */
export const displayOf = (o: AsObject) => o.$display ?? null;

// A listener's error is reported as uncaught, and the listeners after it
// still run: it never reaches the dispatcher, a script's dispatchEvent
// included, which returns as if none had thrown (as in Flash and Ruffle).
// `current` is `o` but where `o` stands in for another dispatcher, which
// its listeners see as the current target, as in Flash.
function invokeListeners(
  s: Scripting,
  f: EventFields,
  o: AsObject,
  event: AsObject,
  phase: number,
  current: AsObject = o,
): void {
  const list = o.$listeners?.get(event[f.type]) as Listener[] | undefined;
  if (!list) {
    return;
  }

  event[f.currentTarget] = current;
  event[f.phase] = phase;
  // A copy: a listener may add or remove listeners. Not of one alone, read before it is called,
  // which nothing it does could add to or take from what this dispatch calls: each frame's
  // events reach thousands of objects so.
  const listeners = list.length === 1 ? list : [...list];
  const count = listeners.length;
  let collected = false;
  for (let i = 0; i < count; i++) {
    const l = listeners[i];
    if (l.capture !== (phase === CAPTURING_PHASE)) {
      continue;
    }

    let fn = l.fn;
    if (fn === null && l.weak !== undefined) {
      fn = l.weak.deref();
      if (fn === undefined) {
        collected = true;
        continue;
      }
    }

    try {
      s.rt.call(fn, null, event);
    } catch (error) {
      s.reportUncaught(error, fn);
    }

    if (event[f.stopped] === 2) {
      break;
    }
  }

  if (collected) {
    dropCollected(s, o, event[f.type]);
  }
}

function invoke(
  s: Scripting,
  f: EventFields,
  o: AsObject,
  event: AsObject,
  phase: number,
  current: AsObject = o,
): void {
  invokeListeners(s, f, o, event, phase, current);
  if (o.$mirrorRegions && o.$validity === "valid" && event[f.stopped] === 0) {
    mirrorEvent(s, f, o, event, phase);
  }
}

// A mirror hears the very same event at the line in each phase, after
// the line's own listeners. Call its listeners directly: a line can even
// be its own mirror, without starting another dispatch.
function mirrorEvent(
  s: Scripting,
  f: EventFields,
  line: AsObject,
  event: AsObject,
  phase: number,
): void {
  const regions: AsObject[] = line.$mirrorRegions.$a;
  const type = event[f.type];
  const cls = s.rt.classNamed("flash.events::MouseEvent");
  let x = 0;
  let y = 0;
  const fields = s.rt.isInstance(event, cls) ? geomSlots(s) : null;
  if (fields) {
    switch (type) {
      case "mouseOver":
      case "mouseOut":
      case "rollOver":
        return;
    }

    const e = event as As3<"flash.events::MouseEvent">;
    if (event[f.target] === line) {
      x = s.rt.prop(e, "localX");
      y = s.rt.prop(e, "localY");
    } else {
      const matrix = invert(toStage(line.$display, s.stage));
      if (!matrix) {
        return;
      }

      [x, y] = apply(matrix, s.rt.prop(e, "stageX"), s.rt.prop(e, "stageY"));
    }
  }

  // A move within the line may leave some regions and enter others.
  // Emit the transitions after all moves, exits before entries.
  let leaving: AsObject[] | undefined;
  let entering: AsObject[] | undefined;
  const count = regions.length;
  for (let i = 0; i < count && event[f.stopped] !== 2; i++) {
    const region = regions[i];
    if (!region?.$mirror) {
      continue;
    }

    if (fields) {
      // The script can edit the rectangle. Read its slots in place,
      // without allocating a name for every field of every region.
      const r = region.$bounds;
      const left = r[fields.x];
      const top = r[fields.y];
      const hit =
        type !== "rollOut" &&
        x >= left &&
        y >= top &&
        x < left + r[fields.width] &&
        y < top + r[fields.height];
      if ((type === "mouseMove" || type === "rollOut") && hit !== !!region.$over) {
        region.$over = hit;
        if (hit) {
          entering ??= [];
          entering.push(region.$mirror);
        } else {
          leaving ??= [];
          leaving.push(region.$mirror);
        }
      }

      if (!hit) {
        continue;
      }
    }

    invokeListeners(s, f, region.$mirror, event, phase, line);
  }

  if (leaving || entering) {
    for (let i = 0; i < 2; i++) {
      const targets = i === 0 ? leaving : entering;
      if (!targets) {
        continue;
      }

      const change = s.rt.construct(
        cls,
        i === 0 ? "mouseOut" : "mouseOver",
        false,
        false,
        x,
        y,
        line,
      );
      change[f.target] = line;
      for (const target of targets) {
        invokeListeners(s, f, target, change, AT_TARGET, line);
        if (change[f.stopped] === 2) {
          break;
        }
      }
    }
  }
}

/**
 * Whether `target` or an object above it listens for `type`, in any phase.
 * Where none does, dispatching an event of the type runs no script, so
 * none could tell whether it was made: the player's own events, one for
 * each object put on the list or taken off, are made only where heard.
 */
export function heard(target: AsObject, type: string, owner: AsObject = target): boolean {
  // Most display objects have no listeners. Only look for mirrors if
  // the line has a listener map or makeRegions marked it with null.
  if (target.$listeners !== undefined && listens(target, type)) {
    return true;
  }

  for (let d = displayOf(owner)?.parent; d; d = d.parent) {
    if (d.object?.$listeners !== undefined && listens(d.object, type)) {
      return true;
    }
  }

  return false;
}

/** Dispatch `event` to `target`'s own listeners only, as a broadcast reaches each object: no capture, no bubble. */
export function dispatchTo(s: Scripting, target: AsObject, event: AsObject): void {
  if (s.halted) {
    return;
  }

  const f = eventFields(s);
  event[f.target] = target.$target ?? target;
  invoke(s, f, target, event, AT_TARGET);
}

/**
 * Give `event` to one of `target`'s listeners, `fn`, at the target: as AIR
 * gives each InvokeEvent listener the application's launch once it listens.
 */
export function dispatchToListener(
  s: Scripting,
  target: AsObject,
  event: AsObject,
  fn: Value,
): void {
  if (s.halted) {
    return;
  }

  const f = eventFields(s);
  event[f.target] = target.$target ?? target;
  event[f.currentTarget] = target;
  event[f.phase] = AT_TARGET;
  try {
    s.rt.call(fn, null, event);
  } catch (error) {
    s.reportUncaught(error, fn);
  }
}

/**
 * Dispatch `event` along `path`, a chain that is not the display list's:
 * its target first, then what is above it, nearest first, each with the
 * dispatcher that keeps its listeners. An UncaughtErrorEvent's has a
 * LoaderInfo for its target and each LoaderInfo or Loader above it, whose
 * uncaughtErrorEvents keeps the listeners, if it has made one; a menu
 * item's select goes up through its menus. Whether no listener prevented
 * its default.
 */
export function dispatchAlong(
  s: Scripting,
  event: AsObject,
  path: readonly (readonly [current: AsObject, listeners: AsObject | undefined])[],
): boolean {
  const f = eventFields(s);
  if (s.halted) {
    return !event[f.prevented];
  }

  const phase = (i: number, phase: number) => {
    const [current, listeners] = path[i];
    if (listeners && event[f.stopped] === 0) {
      invoke(s, f, listeners, event, phase, current);
    }
  };
  event[f.target] = path[0][0];
  for (let i = path.length - 1; i > 0; i--) {
    phase(i, CAPTURING_PHASE);
  }

  phase(0, AT_TARGET);
  for (let i = 1; i < path.length; i++) {
    phase(i, BUBBLING_PHASE);
  }

  return !event[f.prevented];
}

/**
 * Dispatch `event` from `target`, as EventDispatcher.dispatchEvent does; whether no listener
 * prevented its default. A dispatcher that stands in for another, an
 * EventDispatcher made with a target, dispatches as that one, along its
 * parent chain, with its own listeners at the target.
 */
export function dispatchEvent(s: Scripting, target: AsObject, event: AsObject): boolean {
  const f = eventFields(s);
  // No listener runs once the movie halted, a pointer's or a key's neither.
  if (s.halted) {
    return !event[f.prevented];
  }

  const owner: AsObject = target.$target ?? target;
  // An event no listener of its type on the target or its ancestors hears,
  // in either phase, is no one's: Flash leaves its target null, so that
  // dispatching it again sends it as it is, not a clone (adl and Flash
  // Player 32). An ErrorEvent so is an error nothing caught. (A unit test's
  // stand-in for a Scripting has no uncaughtErrors.)
  if (!heard(target, event[f.type], owner)) {
    if (s.uncaughtErrors?.mustBeHeard(event)) {
      s.uncaughtErrors.unheard(event);
      return true;
    }

    return !event[f.prevented];
  }

  event[f.target] = owner;
  // The ancestors of a display object, nearest first.
  const ancestors: AsObject[] = [];
  for (let d = displayOf(owner)?.parent; d; d = d.parent) {
    if (d.object) {
      ancestors.push(d.object);
    }
  }

  for (let i = ancestors.length - 1; i >= 0 && event[f.stopped] === 0; i--) {
    invoke(s, f, ancestors[i], event, CAPTURING_PHASE);
  }

  if (event[f.stopped] === 0) {
    invoke(s, f, target, event, AT_TARGET, owner);
  }

  if (event[f.bubbles]) {
    for (const a of ancestors) {
      if (event[f.stopped] !== 0) {
        break;
      }

      invoke(s, f, a, event, BUBBLING_PHASE);
    }
  }

  return !event[f.prevented];
}

/**
 * Each of `o`'s listeners that `drop` picks taken through AS3's removeEventListener, so that its
 * bookkeeping (activation targets, a microphone's resync) runs as for a script's own removal.
 */
export function removeListenersWhere(
  s: Scripting,
  o: AsObject,
  drop: (fn: Value) => boolean,
): void {
  const picked: [string, Value, boolean][] = [];
  for (const [type, list] of (o.$listeners as Map<string, Listener[]> | null | undefined) ?? []) {
    for (const listener of list) {
      const fn = handlerOf(listener);
      if (fn !== undefined && drop(fn)) {
        picked.push([type, fn, listener.capture]);
      }
    }
  }

  const remove = s.rt.publicName("removeEventListener");
  for (const [type, fn, capture] of picked) {
    s.rt.callProperty(o, remove, type, fn, capture);
  }
}

/**
 * Broadcast targets held weakly, in the order first added: a listener for
 * ACTIVATE or DEACTIVATE keeps no object alive, nor its timeline playing.
 * One collected drops out as it goes.
 */
export class WeakTargets {
  private readonly refs = new Set<WeakRef<AsObject>>();
  private readonly byObject = new WeakMap<AsObject, WeakRef<AsObject>>();
  private readonly collected = new FinalizationRegistry<WeakRef<AsObject>>((ref) =>
    this.refs.delete(ref),
  );

  add(o: AsObject): void {
    if (this.byObject.has(o)) {
      return;
    }

    const ref = new WeakRef(o);
    this.byObject.set(o, ref);
    this.refs.add(ref);
    this.collected.register(o, ref, ref);
  }

  delete(o: AsObject): void {
    const ref = this.byObject.get(o);
    if (ref) {
      this.byObject.delete(o);
      this.refs.delete(ref);
      this.collected.unregister(ref);
    }
  }

  /** Those still alive, in order, found first: a listener may add or remove others. */
  live(): AsObject[] {
    const live: AsObject[] = [];
    for (const ref of this.refs) {
      const o = ref.deref();
      if (o) {
        live.push(o);
      }
    }

    return live;
  }
}

/** A display object a broadcast reaches whose listeners are all weak, by when it first listened. */
interface WeakTarget {
  /** Null once it stopped listening or was collected. */
  ref: WeakRef<AsObject> | null;
  readonly seq: number;
}

/**
 * The display objects a frame's broadcast reaches, in the order they first
 * listened. As Flash's list, it keeps one with a strong listener for the
 * event alive, on the display list or not, and one whose listeners are all
 * weak only while something else does; that one hears the event until it
 * is collected.
 */
export class BroadcastTargets {
  /**
   * Those with a strong listener, held, by when each first listened, in
   * that order as a Map keeps its keys: with no weak ones, which is most
   * often, a broadcast walks this alone, as cheap as a Set.
   */
  private strong = new Map<AsObject, number>();
  /** The highest number in `strong`, or below. */
  private lastStrong = -1;
  /** Whether one came back to `strong` from weak, at the Map's end but not in its place. */
  private unsorted = false;
  /** Those with weak listeners only, in the same order. */
  private weak: WeakTarget[] = [];
  private readonly weakTargets = new WeakMap<AsObject, WeakTarget>();
  /** The entries in `weak` left empty. */
  private weakGone = 0;
  private next = 0;

  /** `o` listening, held strongly if `strong`; one already listening keeps its place. */
  add(o: AsObject, strong: boolean): void {
    const seq = this.strong.get(o);
    if (seq !== undefined) {
      if (!strong) {
        this.strong.delete(o);
        this.addWeak(o, seq);
      }

      return;
    }

    const target = this.weak.length > 0 ? this.weakTargets.get(o) : undefined;
    if (target !== undefined) {
      if (strong) {
        this.dropWeak(o, target);
        this.addStrong(o, target.seq);
      }

      return;
    }

    const next = this.next++;
    if (strong) {
      this.addStrong(o, next);
    } else {
      this.addWeak(o, next);
    }
  }

  /** `o`, if it listens, held strongly if `strong`. */
  hold(o: AsObject, strong: boolean): void {
    if (this.strong.has(o) || (this.weak.length > 0 && this.weakTargets.has(o))) {
      this.add(o, strong);
    }
  }

  delete(o: AsObject): void {
    if (this.strong.delete(o) || this.weak.length === 0) {
      return;
    }

    const target = this.weakTargets.get(o);
    if (target !== undefined) {
      this.dropWeak(o, target);
    }
  }

  /** Whether `o` listens, strongly or weakly. */
  has(o: AsObject): boolean {
    return this.strong.has(o) || (this.weak.length > 0 && this.weakTargets.has(o));
  }

  /** Whether any has weak listeners only, which each broadcast reads a WeakRef to, but for those found collected. */
  get anyWeak(): boolean {
    return this.weak.length > this.weakGone;
  }

  /** Those listening and alive, in order, found first: a listener may add or remove others. */
  live(): AsObject[] {
    if (this.unsorted) {
      // Once for all that came back since the last broadcast, not once each.
      this.strong = new Map([...this.strong].sort((a, b) => a[1] - b[1]));
      this.unsorted = false;
    }

    const weak = this.weak;
    if (weak.length === 0) {
      return [...this.strong.keys()];
    }

    const live: AsObject[] = [];
    let w = 0;
    // forEach, as for-of makes an entry for each.
    this.strong.forEach((seq, o) => {
      while (w < weak.length && weak[w].seq < seq) {
        this.reach(weak[w++], live);
      }

      live.push(o);
    });
    while (w < weak.length) {
      this.reach(weak[w++], live);
    }

    this.compactWeak();
    return live;
  }

  private reach(target: WeakTarget, live: AsObject[]): void {
    const o = target.ref?.deref();
    if (o !== undefined) {
      live.push(o);
    } else if (target.ref !== null) {
      target.ref = null;
      this.weakGone++;
    }
  }

  private addStrong(o: AsObject, seq: number): void {
    this.strong.set(o, seq);
    if (seq > this.lastStrong) {
      this.lastStrong = seq;
    } else {
      // Back from weak, it takes its place again at the next broadcast.
      this.unsorted = true;
    }
  }

  private addWeak(o: AsObject, seq: number): void {
    const target: WeakTarget = { ref: new WeakRef(o), seq };
    let at = this.weak.length;
    while (at > 0 && this.weak[at - 1].seq > seq) {
      at--;
    }

    this.weak.splice(at, 0, target);
    this.weakTargets.set(o, target);
  }

  private dropWeak(o: AsObject, target: WeakTarget): void {
    this.weakTargets.delete(o);
    target.ref = null;
    this.weakGone++;
    this.compactWeak();
  }

  /** The empty entries given back once they are most of `weak`. */
  private compactWeak(): void {
    if (this.weakGone > 16 && this.weakGone * 2 > this.weak.length) {
      this.weak = this.weak.filter((target) => target.ref !== null);
      this.weakGone = 0;
    }
  }
}
