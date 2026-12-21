// Frame scripts, the per-frame hot path of a SWF's scripts: the rounds
// that run the scripts of the clips that entered a frame with one, in
// Flash's order, over the whole display list or only what is marked due
// (queueAll, queueDue), the scripts registered or reached by a goto as
// scripts run (lateScripts), and the checked build's proofs that a round
// left out or passed by had nothing to do.

import { walkChecks } from "../display/advance.js";
import {
  BUTTON,
  type ButtonObject,
  CLIP,
  Container,
  type DisplayObject,
  type MovieClip,
  OTHER,
  scriptChildren,
  scriptWork,
  walkList,
} from "../display/display.js";
import type { Scripting } from "../scripting.js";
import { constructScriptPlaced } from "./construct.js";

/**
 * Run the frame scripts of the clips that entered a frame with one since
 * they last ran: the orphans' first, newest first, then those under
 * `root`, each in tree order: a clip's own, again for the frame a goto of
 * its own lands it on, then its children's, as Flash runs a parent's
 * landing script before a child the jump made; after each round's walk,
 * those registered as scripts ran (lateScripts). A clip a script removes
 * still runs its own, as Flash queues them first. Rounds until none is
 * left, bounded, as a script that jumps on every run would never settle.
 * `also`, a button being made, is visited after them all, for one none
 * of them has; a clip visited twice still runs a frame's script once.
 */
export function runFrameScripts(
  s: Scripting,
  root: DisplayObject,
  also: DisplayObject | null = null,
): void {
  // A script's error is reported apart: its goto still happens, and the
  // scripts after it still run, as in Flash (the unit test "a frame
  // script's goto happens though the script throws after it").
  // Overflowed, cycles stop their script loops; the frame's own pass goes on.
  const stopped = () => s.overflowed && s.cycles > 0;
  takeLateScripts(s);
  const depth = s.scriptDepth++;
  const queue = s.scriptQueues[depth] ?? [];
  s.scriptQueues[depth] = queue;
  try {
    for (let round = 0; round < 64 && !stopped(); round++) {
      // Another round only finds a script if something it reads changed
      // since this one walked: every clip this one visited is left on a
      // frame whose script ran, or one held back as it will be again.
      const changes = scriptWork.changes;
      if (!frameScriptRound(s, queue, root, also, stopped)) {
        break;
      }

      if (scriptWork.changes === changes) {
        if (walkChecks.on) {
          checkRoundLeftOut(s, queue, root, also, stopped);
        }

        break;
      }
    }
  } finally {
    s.scriptDepth--;
    // A frame lost while its clip made a button is lost for the frame's scripts alone.
    if (s.scriptDepth === 0) {
      for (const o of s.lostScripts) {
        o.scriptLost = 0;
      }

      s.lostScripts.length = 0;
      s.lateRuns.clear();
      s.lateTotal = 0;
    }
  }
}

/**
 * The checked build's proof that a round left out had nothing to do: run
 * it anyway, and throw if it ran a script, marked a frame's script run or
 * changed anything else a round reads.
 */
function checkRoundLeftOut(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  also: DisplayObject | null,
  stopped: () => boolean,
): void {
  const changes = scriptWork.changes;
  const marked = s.framesMarked;
  if (
    frameScriptRound(s, queue, root, also, stopped) ||
    s.framesMarked !== marked ||
    scriptWork.changes !== changes
  ) {
    throw new Error("a round of frame scripts left out had work to do");
  }
}

/** A round of runFrameScripts, its clips listed in `queue`: whether any script ran. */
function frameScriptRound(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  also: DisplayObject | null,
  stopped: () => boolean,
): boolean {
  let ran = false;
  const own = (o: MovieClip) => {
    // A clip whose super() is making the children that run this has
    // registered no script for its frame yet, unless it did so before
    // super(), and keeps the frame's for later: always, placed by a
    // timeline, made with `new`, only outside the frame's own scripts;
    // one a frame script makes loses it, and one it registers for the
    // frame afterwards too (`button-frame-order`).
    if (o.makingChildren && !o.frameScripts.has(o.currentFrame)) {
      if (o.timelineChild || !s.scriptPhase) {
        return;
      }

      o.scriptLost = o.currentFrame;
      s.lostScripts.push(o);
    }

    // Registered as scripts ran, it runs after the walk (lateScripts).
    if (o.scriptHeld) {
      return;
    }

    for (let jumps = 0; jumps < 64 && o.scriptedFrame !== o.currentFrame && !stopped(); jumps++) {
      o.scriptedFrame = o.currentFrame;
      s.framesMarked++;
      if (!o.frameScripts.has(o.currentFrame)) {
        return;
      }

      ran = true;
      // Before version 10, the frame a goto of its own lands it on has
      // its script run after the walk, as one registered then would.
      if (runClipScript(s, o) && (o.library.version ?? 10) < 10) {
        return;
      }
    }
  };
  if (!pruning(s)) {
    const count = queueAll(s, queue, root, also, null);
    // Each let go of as it runs, so that the kept list holds none past the round.
    for (let i = 0; i < count; i++) {
      const o = queue[i] as MovieClip;
      queue[i] = null;
      own(o);
    }

    return runLateScripts(s, stopped) || ran;
  }

  if (walkChecks.on) {
    checkedRound(s, queue, root, also, own);
    return runLateScripts(s, stopped) || ran;
  }

  const count = queueDue(s, queue, root, also, null);
  for (let i = 0; i < count; i++) {
    const o = queue[i] as MovieClip;
    queue[i] = null;
    own(o);
  }

  return runLateScripts(s, stopped) || ran;
}

/**
 * Run `o`'s script for its frame, which it has, and then the goto the
 * script asked for, now that it has returned, or thrown: from version 10
 * the goto's own cycle runs the frame it lands on. Whether it went.
 */
function runClipScript(s: Scripting, o: MovieClip): boolean {
  const script = o.frameScripts.get(o.currentFrame);
  // The clip whose script runs, the one before it again after: a goto's
  // cycle runs scripts inside another's (`goto-cycle-nested`).
  const outer = s.inFrameScript;
  const placed = s.scriptPlaced.length;
  s.inFrameScript = o;
  try {
    s.rt.call(script, o.object);
  } catch (error) {
    s.reportUncaught(error, script);
  } finally {
    s.inFrameScript = outer;
  }

  constructScriptPlaced(s, placed);
  if (o.queuedGoto === null) {
    return false;
  }

  const frame = o.queuedGoto;
  o.queuedGoto = null;
  o.playing = o.queuedPlay;
  o.gotoFrame(frame);
  // A goto of its own happens once its script returned: what it places
  // is made at once, though another clip's script is running around it.
  constructScriptPlaced(s, placed);
  try {
    s.gotoCycle(o);
  } catch (error) {
    s.reportUncaught(error);
  }

  return true;
}

/**
 * A script registered for the frame a clip is on: while frame scripts
 * run, it runs after the walk of their round, in the order such scripts
 * were registered, though the clip's frame ran one already (lateScripts);
 * else it runs in the next round, again (`late-scripts`).
 */
export function frameScriptRegistered(
  s: Scripting,
  clip: MovieClip,
  frame: number,
  had: boolean,
): void {
  if (frame !== clip.currentFrame || !clip.object) {
    return;
  }

  if (s.scriptDepth === 0) {
    clip.scriptAgain();
    return;
  }

  if (clip.scriptLost === frame && clip.scriptedFrame === frame) {
    return;
  }

  // A clip due with no script as the walk began runs none in it.
  if (!had && clip.scriptedFrame !== frame) {
    clip.scriptHeld = true;
  }

  s.lateScripts.push(clip);
  scriptWork.changes++;
}

/**
 * A goto before version 10, asked for as frame scripts run, to another
 * frame with a script: that script runs after the walk, with those
 * registered as scripts ran, before those of the children it places. The
 * walk runs it too where the clip's frame had a script due as it began,
 * not yet run; else, its script run or its frame without one, it passes
 * the clip by, as adl has it.
 */
export function lateGoto(s: Scripting, clip: MovieClip, frame: number): void {
  const target = Math.max(1, Math.min(frame, clip.totalFrames));
  if (s.scriptDepth === 0 || target === clip.currentFrame || !clip.frameScripts.has(target)) {
    return;
  }

  if (clip.scriptedFrame === clip.currentFrame || !clip.frameScripts.has(clip.currentFrame)) {
    clip.scriptHeld = true;
  }

  s.lateScripts.push(clip);
  scriptWork.changes++;
}

/**
 * The scripts registered for their clips' frames as frame scripts ran,
 * each its clip's current frame's, first registered first, those they
 * register after them: whether any ran.
 */
function runLateScripts(s: Scripting, stopped: () => boolean): boolean {
  let ran = false;
  for (let o = s.lateScripts.shift(); o; o = s.lateScripts.shift()) {
    o.scriptHeld = false;
    if (stopped() || !o.frameScripts.has(o.currentFrame)) {
      continue;
    }

    if (!lateRun(s, o)) {
      continue;
    }

    if (o.scriptedFrame !== o.currentFrame) {
      o.scriptedFrame = o.currentFrame;
      s.framesMarked++;
    }

    ran = true;
    runClipScript(s, o);
  }

  return ran;
}

/**
 * A pass of frame scripts begins: those registered in another, around
 * it, are its own, due in its walk, which runs them in its order, as adl
 * has a goto's cycle run them.
 */
function takeLateScripts(s: Scripting): void {
  for (const o of s.lateScripts) {
    const held = o.scriptHeld;
    o.scriptHeld = false;
    // The walk's run of it counts as one of them: a script that registers
    // itself again around a pass of its own would recurse without end.
    if (lateRun(s, o) && !held) {
      o.scriptAgain();
    }
  }

  s.lateScripts.length = 0;
}

/**
 * Whether `o` may run one more script registered as scripts ran, counted
 * if so. Scripts that send their clip back and forth, register themselves
 * again, or make a clip that does, keep the queue going: Flash hangs
 * (adl), and here the outermost pass of frame scripts runs at most 64 of
 * a clip's, as its gotos jump at most 64 times in a round, and 64 times
 * 64 in all. Past either, the clip's frame is taken as run, so that no
 * walk runs it either.
 */
function lateRun(s: Scripting, o: MovieClip): boolean {
  const count = s.lateRuns.get(o) ?? 0;
  if (count >= MAX_LATE_RUNS || s.lateTotal >= MAX_LATE_RUNS * MAX_LATE_RUNS) {
    o.scriptedFrame = o.currentFrame;
    return false;
  }

  s.lateRuns.set(o, count + 1);
  s.lateTotal++;
  return true;
}

/**
 * Whether a round may walk only what is marked for a frame script due
 * (queueDue): its queue then leaves out every clip that is not due as it
 * walks, which would run nothing where it stays so till its turn. One
 * that a script sends elsewhere meanwhile is due then, but a goto runs
 * its cycle, whose round runs its script at once, on the stage, while
 * gotos have not overflowed; a clip of a SWF before version 10, whose
 * gotos run none, is listed anyway (MovieClip.listedAlways). Else the
 * round walks them all, as the queue they make is the order those run in.
 */
function pruning(s: Scripting): boolean {
  return !s.overflowed && s.stage !== null;
}

/**
 * The clips a round visits, in its order, into `queue`, from the orphans,
 * newest first, `root`, what scripts made, and `also`: every one with an
 * AS3 object. `peeked` makes it change nothing (scriptChildren). The count.
 */
function queueAll(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  also: DisplayObject | null,
  peeked: Set<DisplayObject> | null,
): number {
  let count = 0;
  const visit = (o: DisplayObject) => {
    // The clips under a container from the list it keeps (walkList); a button is visited as it
    // is, for its states' first order.
    if (o instanceof Container && o.kind !== BUTTON) {
      const items = walkList(o).items;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === BUTTON) {
          visit(item);
        } else if (item.object) {
          queue[count++] = item as MovieClip;
        }
      }

      return;
    }

    if (o.kind === CLIP && o.object) {
      queue[count++] = o as MovieClip;
    }

    // An index, not for-of, and no call for a leaf.
    const children = scriptChildren(o, peeked);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.kind !== OTHER || child.frameChildren.length !== 0) {
        visit(child);
      }
    }
  };
  s.lifecycle.eachOrphanRoot(visit);

  visit(root);
  for (const display of s.lifecycle.fresh) {
    visit(display);
  }

  s.alsoAt = count;
  if (also) {
    visit(also);
  }

  return count;
}

/**
 * The clips of queueAll's order that are due as it walks or listed
 * always (MovieClip.listedAlways), and every one under `also`, a button
 * being made, whose round may be the only one to reach it: what is marked
 * alone walked (DisplayObject.scriptsDue), a clip not marked passed by
 * with all it holds. What it walks keeps its mark only with such a clip
 * at or under it, as their scripts are yet to run, and a round inside
 * this one's must find them. `peeked` as queueAll's.
 */
function queueDue(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  also: DisplayObject | null,
  peeked: Set<DisplayObject> | null,
): number {
  // The clips open around the item a list's walk is at, where each ends, and whether one due
  // is at or under each.
  const openClip = s.openClip;
  const openEnd = s.openEnd;
  const openDue = s.openDue;
  let open = 0;
  let count = 0;
  // A clip's own, before what it holds, as queueAll has them: whether it is due, or listed
  // always, which keeps its mark too.
  const clip = (o: MovieClip, all: boolean) => {
    if (o.scriptedFrame !== o.currentFrame) {
      if (o.object) {
        queue[count++] = o;
      }

      return true;
    }

    if ((all || o.listedAlways) && o.object) {
      queue[count++] = o;
    }

    return o.listedAlways;
  };
  // Whether a clip at or under `o` is due, walked if marked, or anyway with `all`.
  const visit = (o: DisplayObject, all: boolean): boolean => {
    if (!o.scriptsDue && !all) {
      return false;
    }

    let due = false;
    if (o.kind === BUTTON) {
      const children = scriptChildren(o, peeked);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if ((child.kind !== OTHER || child.frameChildren.length !== 0) && visit(child, all)) {
          due = true;
        }
      }

      // Or one under a state it passed by, one that holds it.
      due ||= (o as ButtonObject).statesDue;
    } else if (o instanceof Container) {
      due = under(o, all);
    }

    settle(o, due);
    return due;
  };
  // A container's list where the whole is walked (`also`); else its marked children, in the
  // list's order: no frame's walk makes the lists any more, and one made again would walk the rest.
  const under = (c: Container, all: boolean): boolean => {
    if (all) {
      const { items, ends } = walkList(c);
      const base = open;
      let any = false;
      for (let i = 0; i < items.length; i++) {
        while (open > base && openEnd[open - 1] <= i) {
          close(base);
        }

        const item = items[i];
        if (item.kind === BUTTON) {
          if (visit(item, all)) {
            any = true;
            if (open > base) {
              openDue[open - 1] = true;
            }
          }

          continue;
        }

        const due = clip(item as MovieClip, all);
        any ||= due;
        openClip[open] = item;
        openEnd[open] = ends[i];
        openDue[open++] = due;
      }

      while (open > base) {
        close(base);
      }

      return any;
    }

    if (c.avm1Root) {
      return false;
    }

    let any = c.kind === CLIP && clip(c as MovieClip, false);
    const children = c.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child.scriptsDue) {
        continue;
      }

      if (child.kind === BUTTON) {
        any = visit(child, false) || any;
      } else if (child.kind !== OTHER || child.frameChildren.length !== 0) {
        const due = under(child as Container, false);
        settle(child, due);
        any ||= due;
      }
    }

    return any;
  };
  // The innermost clip open in a list ends: its mark settled, and the one around it told.
  const close = (base: number) => {
    const due = openDue[--open];
    settle(openClip[open] as DisplayObject, due);
    openClip[open] = null;
    if (due && open > base) {
      openDue[open - 1] = true;
    }
  };
  s.lifecycle.eachOrphanRoot((o) => {
    if (!visit(o, false) && o.orphanEntry !== null) {
      o.orphanEntry.due = false;
    }
  }, true);

  visit(root, false);
  for (const display of s.lifecycle.fresh) {
    visit(display, false);
  }

  s.alsoAt = count;
  if (also) {
    visit(also, true);
  }

  return count;
}

/**
 * The checked build's round: queueDue's queue, which must be queueAll's
 * but for the clips not due as they walk and not listed always
 * (MovieClip.listedAlways), and queueAll's run, each of
 * those left out shown to run nothing, so that the round is the one a
 * walk of all would be. queueDue walks first, settling the marks as
 * the unchecked round does, before queueAll's walk, which reads none.
 */
function checkedRound(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  also: DisplayObject | null,
  own: (o: MovieClip) => void,
): void {
  const firstDue = new Set<DisplayObject>();
  const count = queueDue(s, queue, root, also, firstDue);
  const firstAll = new Set<DisplayObject>();
  const all: (MovieClip | null)[] = [];
  const total = queueAll(s, all, root, also, firstAll);
  const allAlso = s.alsoAt;
  for (const button of firstAll) {
    if (!firstDue.has(button)) {
      throw new Error("a round of frame scripts left out a button's first scripts");
    }

    (button as ButtonObject).firstScripts = false;
  }

  const kept: boolean[] = [];
  let j = 0;
  for (let i = 0; i < total; i++) {
    const o = all[i] as MovieClip;
    kept[i] = i >= allAlso || o.listedAlways || o.scriptedFrame !== o.currentFrame;
    if (kept[i] && queue[j++] !== o) {
      throw new Error(`a round of frame scripts walked out of order at ${j - 1}`);
    }
  }

  if (j !== count) {
    throw new Error(`a round of frame scripts walked ${count} clips due, not ${j}`);
  }

  queue.fill(null, 0, count);
  for (let i = 0; i < total; i++) {
    const o = all[i] as MovieClip;
    const marked = s.framesMarked;
    own(o);
    if (!kept[i] && s.framesMarked !== marked) {
      throw new Error("a clip a round of frame scripts left out had a script due");
    }
  }
}

/** How many scripts registered as scripts ran a clip runs in an outermost pass of frame scripts, and the square of it all clips (lateRun). */
const MAX_LATE_RUNS = 64;

/** `o`'s mark (scriptsDue) as a round's walk found it, `due`: its orphan entry's too. */
function settle(o: DisplayObject, due: boolean): void {
  if (o.scriptsDue !== due) {
    o.scriptsDue = due;
    if (o.orphanEntry !== null) {
      o.orphanEntry.due = due;
    }
  }
}
