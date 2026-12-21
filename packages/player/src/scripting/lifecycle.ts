// What happens to a display object with an AS3 object as it comes and
// goes: ADDED and ADDED_TO_STAGE as it is put on the display list, REMOVED
// and REMOVED_FROM_STAGE as it is taken off, and, off it, its life as an
// orphan, which plays on as Flash's does, for a while (docs/architecture/player.md,
// "Orphans").
import { avm2 } from "@swf2es/runtime";
import { walkChecks } from "../display/advance.js";
import {
  advancing,
  Container,
  type DisplayObject,
  MovieClip,
  OTHER,
  parentage,
  scriptWork,
} from "../display/display.js";
import { stopCameras } from "../media/camera.js";
import { stopMicrophones } from "../media/microphone.js";
import { stopTimelineSoundsUnder } from "../media/sounds.js";
import type { Scripting } from "../scripting.js";
import { dispatchEvent, heard } from "./events.js";

type AsObject = avm2.AsObject;

/**
 * An orphan: `due` is its display object's scriptsDue and `advances` its
 * advanceDue, kept here so that a round or the advance walk passes one by
 * unread. Its display object's orphanEntry, and not `live` once it is put
 * back or stops, until it is orphaned again with a new entry.
 */
class Orphan {
  /** Its display object, once listed among the orphans; null while it has nothing to play (Lifecycle.idle). */
  ref: WeakRef<DisplayObject> | null = null;
  live = true;

  constructor(
    private readonly lifecycle: Lifecycle,
    readonly serial: number,
    /** Whether it plays for ORPHAN_FRAMES, not the frame it was orphaned in alone. */
    readonly keep: boolean,
    /** The frame it was orphaned in, or last heard a frame's events in; for one not kept and not listed, Lifecycle.ends then. */
    public since: number,
    public due: boolean,
    public advances: boolean,
  ) {}

  /** `display`, whose entry it is, or a child of it may have something to play from now on. */
  gained(display: DisplayObject): void {
    if (this.live && this.ref === null) {
      this.lifecycle.listIdle(this, display);
    }
  }
}

export class Lifecycle {
  /**
   * Clips taken off the display list, which play on as Flash's do: held
   * weakly, as Ruffle holds them, so one nothing refers to stops as Flash's
   * does once collected, and for ORPHAN_FRAMES at most. One the timeline
   * took is kept for its frame only.
   *
   * In the order they were orphaned, as a Map's insertion order would be,
   * with those no longer live among them until swept. Not a Map: one that
   * holds many orphans and has the same few deleted and set again, as a
   * script that adds and removes the same children does, keeps each
   * deleted entry in its key's bucket until it is full enough to rehash,
   * so every lookup of those keys walks a chain that grows with each round.
   *
   * One with nothing to play is not among them until it gains something
   * (idle), as a script's removed bullets are by the thousand: a WeakRef
   * each, which holds what it is of to the end of the job, costs more than
   * the removal.
   */
  private readonly orphans: Orphan[] = [];
  private droppedOrphans = 0;
  /** How many frames' ends there were (afterScripts), and the frame of the last. */
  private ends = 0;
  private endedFrame = 0;
  /** The orphans left out of `orphans`, for the checked build to prove idle still. */
  private readonly idlers: WeakRef<DisplayObject>[] = [];
  /** Whether afterScripts is walking the orphans by index, which a sweep would shift. */
  private walkingOrphans = false;
  private readonly madeThisFrame: DisplayObject[] = [];
  private detachedQualities?: WeakMap<DisplayObject, string>;

  /** AIR keeps a detached tree's raster quality until its root is reparented. */
  detachedQuality(root: DisplayObject): string {
    this.detachedQualities ??= new WeakMap();
    const saved = this.detachedQualities.get(root);
    if (saved !== undefined) {
      return saved;
    }

    this.detachedQualities.set(root, this.s.quality);
    return this.s.quality;
  }

  /**
   * The children whose removal is being told of, each inside a listener of
   * the one before, and the error Flash throws at a script that removes one
   * again from a listener meanwhile: #2094 while a script's removal tells of
   * it, #2025 while the timeline's does. Arrays, mostly of one, not a Map,
   * which makes its table anew every few removals to be rid of those deleted.
   */
  private readonly leaving: DisplayObject[] = [];
  private readonly leavingErrors: number[] = [];

  constructor(private readonly s: Scripting) {}

  /** Display objects scripts made with `new` this frame: their first frame's script runs after everything else's, and they are orphans after. */
  get fresh(): readonly DisplayObject[] {
    return this.madeThisFrame;
  }

  /** Whether `d` is on the display list: under the stage. */
  onStage(d: DisplayObject): boolean {
    for (let o: DisplayObject | null = d; o; o = o.parent) {
      if (o === this.s.stage) {
        return true;
      }
    }

    return false;
  }

  /**
   * `display` has a parent now: ADDED to it, bubbling, and, if it is on
   * the display list, ADDED_TO_STAGE to it and each descendant, in tree
   * order, as Flash dispatches them.
   */
  added(display: DisplayObject): void {
    const entry = display.orphanEntry as Orphan | null;
    if (entry !== null) {
      this.dropOrphan(entry, display);
    }

    let checkedAt = -1;
    let attached = false;
    if (this.s.air) {
      let root = display;
      while (root.parent) {
        root = root.parent;
      }

      checkedAt = parentage.changes;
      attached = root === this.s.stage;
      if (!attached) {
        this.detachedQuality(root);
      }
    }

    this.dispatch(display.object, "added", true);
    if (checkedAt === parentage.changes ? attached : this.onStage(display)) {
      this.dispatchUnder(display, "addedToStage");
    }
  }

  /**
   * The main SWF's root, on the stage before its constructor ran, once
   * that has returned: ADDED and ADDED_TO_STAGE to it alone, as Flash and
   * AIR tell it (measured in adl); what its constructor added to it was
   * told as it was added. ADDED comes even to a root that its constructor
   * took off the stage, ADDED_TO_STAGE only to one still on it after that.
   */
  rootConstructed(root: DisplayObject): void {
    this.dispatch(root.object, "added", true);
    if (this.onStage(root)) {
      this.dispatch(root.object, "addedToStage", false);
    }
  }

  /**
   * `display` is about to lose its parent: REMOVED, bubbling, and
   * REMOVED_FROM_STAGE through the subtree if it was on the display list.
   * It then plays on as an orphan; the timeline's removal has it play its
   * removal frame only, and takes the parent's property of its name away;
   * a script that removes it meanwhile throws #2025, as Flash's does.
   */
  removing(display: DisplayObject, byTimeline = false): void {
    // Before the listeners, which may move it: the property to clear is the one of the parent
    // that loses it, and one they put back on a list is no orphan (`added`).
    const parent = display.parent?.object;
    this.orphan(display, !byTimeline);
    if (byTimeline) {
      this.telling(display, 2025);
    } else {
      this.tell(display);
    }

    if (byTimeline && parent && display.timelineNamed) {
      const name = avm2.qname(avm2.publicNs, display.name);
      if (this.s.rt.getProperty(parent, name) === display.object) {
        this.s.rt.setProperty(parent, name, null);
      }
    }
  }

  /**
   * A script removes `display` from its parent: told of as `removing` does,
   * and then taken from wherever a listener put it meanwhile, as Flash
   * does. One whose removal is being told of already is not removed again:
   * Flash throws, and the first removal goes on.
   */
  remove(display: DisplayObject): void {
    const at = this.leaving.indexOf(display);
    if (at >= 0) {
      const error = this.leavingErrors[at];
      throw this.s.rt.error(error === 2025 ? "ArgumentError" : "Error", error);
    }

    this.telling(display, 2094);
    this.orphan(display);
    display.parent?.removeChild(display);
  }

  /**
   * REMOVED and REMOVED_FROM_STAGE told of `display`; a script that
   * removes it meanwhile is thrown `error`.
   */
  private telling(display: DisplayObject, error: number): void {
    // Told of again inside its own telling: the outer one's error holds until it ends.
    if (this.leaving.includes(display)) {
      this.tell(display);
      return;
    }

    this.leaving.push(display);
    this.leavingErrors.push(error);
    try {
      this.tell(display);
    } finally {
      this.leaving.pop();
      this.leavingErrors.pop();
    }
  }

  private tell(display: DisplayObject): void {
    this.dispatch(display.object, "removed", true);
    if (this.onStage(display)) {
      this.dispatchUnder(display, "removedFromStage");
    }

    if (this.s.air) {
      if (display instanceof Container && display.children.length) {
        this.detachedQualities ??= new WeakMap();
        this.detachedQualities.set(display, this.s.quality);
      } else {
        this.detachedQualities?.delete(display);
      }
    }
  }

  /**
   * `display` is off the display list with an AS3 object that may play
   * it, taken off by a script, or by the timeline, which keeps it for its
   * frame only, not `keep`.
   */
  orphan(display: DisplayObject, keep = true): void {
    const old = display.orphanEntry as Orphan | null;
    if (display.object && (old === null || !this.lives(old))) {
      const idle = this.idle(display);
      const entry = new Orphan(
        this,
        display.serial,
        keep,
        keep || !idle ? this.s.frames : this.ends,
        display.scriptsDue,
        display.advanceDue,
      );
      display.orphanEntry = entry;
      if (!idle) {
        this.list(entry, display);
      } else if (walkChecks.on) {
        this.idlers.push(new WeakRef(display));
      }

      scriptWork.changes++;
      advancing.watch?.orphaned(display);
    }
  }

  /** `entry`, `display`'s, among the orphans the frame's walks visit. */
  private list(entry: Orphan, display: DisplayObject): void {
    // Swept once as many are dropped as live, so that the list stays within twice them; not
    // while afterScripts walks it, which sweeps at its end: one orphaned from inside that walk,
    // as a script run there could, would shift the entries under its index.
    if (
      !this.walkingOrphans &&
      this.droppedOrphans > 64 &&
      this.droppedOrphans * 2 > this.orphans.length
    ) {
      this.sweepOrphans();
    }

    entry.ref = display.ref;
    this.orphans.push(entry);
    this.sortedOrphans = null;
  }

  /** `entry`, `display`'s, left out of the orphans as idle, which may not be from now on: listed, if its time is not up. */
  listIdle(entry: Orphan, display: DisplayObject): void {
    if (this.lives(entry)) {
      this.list(entry, display);
    }
  }

  /**
   * Whether an orphan has nothing to play: no clip or button at or under
   * it, whose frames the walks of the orphans run, whose sounds stop as it
   * does, and nothing that listens for a frame's events, which it plays on
   * by. It has some only once it, or a child of it, is given a child
   * (Container) or a listener (EventDispatcher), which tell its entry
   * (`orphanGains`). A few children are looked at; one of many is not
   * worth the look, nor one with a child that has children.
   */
  private idle(display: DisplayObject): boolean {
    const children = display.frameChildren;
    if (
      display.kind !== OTHER ||
      children.length > IDLE_CHILDREN ||
      display.scriptsDue ||
      display.advanceDue
    ) {
      return false;
    }

    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.kind !== OTHER || child.frameChildren.length !== 0) {
        return false;
      }
    }

    return !this.hearsFrames(display);
  }

  /**
   * Whether `entry`'s orphan is one still. One among the orphans stops at
   * a frame's end (afterScripts); one left out of them had as many of those
   * as would have stopped it, had it been there, with nothing listening.
   */
  private lives(entry: Orphan): boolean {
    if (
      entry.live &&
      entry.ref === null &&
      (entry.keep ? this.endedFrame - entry.since >= ORPHAN_FRAMES : this.ends > entry.since)
    ) {
      entry.live = false;
    }

    return entry.live;
  }

  /**
   * A script made `display` with `new`. Flash runs its first frame's
   * script at the end of this frame's, in the order made, has it sit out
   * the next frame's advance, and plays it on from there, on the display
   * list or as an orphan.
   */
  made(display: DisplayObject): void {
    this.madeThisFrame.push(display);
    scriptWork.changes++;
    if (display instanceof MovieClip) {
      display.fresh = true;
    }
  }

  /**
   * The orphans, newest first, as Flash runs their frames: kept sorted
   * until one comes or goes, as the player walks them twice a frame.
   */
  private sortedOrphans: Orphan[] | null = null;

  /** `orphan`, `display`'s where the caller has it, is one no longer. */
  private dropOrphan(orphan: Orphan, display?: DisplayObject): void {
    if (!this.lives(orphan)) {
      return;
    }

    orphan.live = false;
    if (orphan.ref !== null) {
      this.droppedOrphans++;
      this.sortedOrphans = null;
    }

    if (advancing.watch !== null) {
      const dropped = display ?? orphan.ref?.deref();
      if (dropped !== undefined) {
        advancing.watch.unorphaned(dropped);
      }
    }
  }

  /** The orphans no longer live out of the list, the rest in their order. */
  private sweepOrphans(): void {
    const orphans = this.orphans;
    let kept = 0;
    for (let i = 0; i < orphans.length; i++) {
      if (orphans[i].live) {
        orphans[kept++] = orphans[i];
      }
    }

    orphans.length = kept;
    this.droppedOrphans = 0;
  }

  /**
   * Each orphan still there, newest first, to `f`, which must leave the
   * orphans as they are; only those with scriptsDue, `due`, or with
   * advanceDue, `advances`. Not one with nothing to play (`idle`), in
   * which `f` would find nothing.
   */
  eachOrphanRoot(f: (display: DisplayObject) => void, due = false, advances = false): void {
    if (walkChecks.on) {
      this.checkIdlers();
    }

    let sorted = this.sortedOrphans;
    if (!sorted) {
      sorted = this.orphans.filter((orphan) => orphan.live);
      sorted.sort((a, b) => b.serial - a.serial);
      this.sortedOrphans = sorted;
    }

    for (let i = 0; i < sorted.length; i++) {
      if ((due && !sorted[i].due) || (advances && !sorted[i].advances)) {
        continue;
      }

      const display = sorted[i].ref?.deref();
      if (!display) {
        this.dropOrphan(sorted[i]);
        continue;
      }

      f(display);
    }
  }

  /** The checked build's proof that the orphans left out have nothing to play still. */
  private checkIdlers(): void {
    let kept = 0;
    for (const ref of this.idlers) {
      const display = ref.deref();
      const entry = (display?.orphanEntry ?? null) as Orphan | null;
      if (display === undefined || entry === null || entry.ref !== null || !this.lives(entry)) {
        continue;
      }

      if (!this.idle(display)) {
        throw new Error("an orphan left out of the frame's walks has something to play");
      }

      this.idlers[kept++] = ref;
    }

    this.idlers.length = kept;
  }

  /**
   * Whether `display` or anything under it listens for a frame's broadcast events. A weak
   * listener holds nothing, but one held elsewhere plays on in Flash all the same; one held by
   * nothing plays only until it is collected, as the orphan's entry refers to it weakly.
   */
  private hearsFrames(display: DisplayObject): boolean {
    if (display.object) {
      const sets = this.s.broadcastSets;
      for (let i = 0; i < sets.length; i++) {
        if (sets[i].has(display.object)) {
          return true;
        }
      }
    }

    const children = display.frameChildren;
    for (let i = 0; i < children.length; i++) {
      if (this.hearsFrames(children[i])) {
        return true;
      }
    }

    return false;
  }

  /**
   * Stop `display` and everything under it for good, as unloadAndStop
   * does: timelines stopped, frame broadcasts no longer heard, no orphan.
   */
  stopAll(display: DisplayObject): void {
    const entry = display.orphanEntry as Orphan | null;
    if (entry !== null) {
      this.dropOrphan(entry, display);
    }

    stopTimelineSoundsUnder(this.s, display);
    const stop = (o: DisplayObject) => {
      if (o instanceof MovieClip) {
        o.playing = false;
        if (o.avm1Root) {
          this.s.loads.stopAvm1Capture(o);
        }
      }

      if (o.object) {
        for (const targets of this.s.broadcasts.values()) {
          targets.delete(o.object);
        }
      }

      if (o instanceof Container) {
        if (o.library && (o === display || o.loaderInfo)) {
          stopCameras(this.s, o.library);
          stopMicrophones(this.s, o.library);
        }

        for (const child of o.children) {
          stop(child);
        }
      }
    };
    stop(display);
  }

  /** An event of `type` from `target`, if it has one and anything hears it there. */
  private dispatch(target: AsObject | null, type: string, bubbles: boolean): void {
    if (target && heard(target, type)) {
      dispatchEvent(this.s, target, this.s.event(type, bubbles));
    }
  }

  /** An event of `type` from `display`, then from each under it, parents first. */
  private dispatchUnder(display: DisplayObject, type: string): void {
    this.dispatch(display.object, type, false);
    if (display instanceof Container && display.children.length > 0) {
      for (const child of [...display.children]) {
        this.dispatchUnder(child, type);
      }
    }
  }

  /**
   * The frame's scripts have run: the orphans whose time is up stop, and
   * what scripts made and left off the display list is an orphan now.
   */
  afterScripts(): void {
    // What the timeline took off this frame has had its frame; it stops here. So
    // does one that has played ORPHAN_FRAMES off the list, but for one that
    // listens for a frame's events, which a strong listener holds it by in Flash too.
    // One orphaned meanwhile is pushed onto the end and visited too, as Map.forEach would.
    this.ends++;
    this.endedFrame = this.s.frames;
    const orphans = this.orphans;
    this.walkingOrphans = true;
    try {
      for (let i = 0; i < orphans.length; i++) {
        const orphan = orphans[i];
        if (!orphan.live) {
          continue;
        }

        if (!orphan.keep) {
          this.dropOrphan(orphan);
          continue;
        }

        if (this.s.frames - orphan.since < ORPHAN_FRAMES) {
          continue;
        }

        const display = orphan.ref?.deref();
        if (display && this.hearsFrames(display)) {
          orphan.since = this.s.frames;
          continue;
        }

        this.dropOrphan(orphan);
        if (display) {
          stopTimelineSoundsUnder(this.s, display);
        }
      }
    } finally {
      this.walkingOrphans = false;
    }

    if (this.droppedOrphans > 0) {
      this.sweepOrphans();
    }

    // What scripts made this frame and left off the display list plays on as an orphan.
    const made = this.madeThisFrame.splice(0);
    if (made.length > 0) {
      scriptWork.changes++;
    }

    for (const display of made) {
      if (!display.parent) {
        this.orphan(display);
      }
    }
  }
}

/**
 * How many frames an orphan plays before it stops. Flash frees one nothing
 * refers to almost at once, by reference counting; the browser's collector
 * may take minutes, through which a game's removed characters would play
 * on by the thousand, their scripts throwing for a stage they lack. The
 * player cannot see what a script holds, so one held stops too, unlike
 * Flash's, and plays on from there if put back; one that listens for a
 * frame's events plays on: a strong listener holds it in Flash as well,
 * and one with weak listeners only plays until it is collected.
 */
const ORPHAN_FRAMES = 120;

/** The most children an orphan has looked at for whether it is idle (Lifecycle.idle). */
const IDLE_CHILDREN = 8;
