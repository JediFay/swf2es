// A frame's phases after the timelines' advance, in Flash's order: its
// events, the construct phase, the frame scripts, the ends of loads and
// jobs, and the render; the same phases a goto's cycle runs inside a
// frame from version 10; and the errors nothing caught, thrown as the
// frame ends.

import { type DisplayObject, type MovieClip, scriptWork } from "../display/display.js";
import { finishSounds } from "../media/sounds.js";
import type { Scripting } from "../scripting.js";
import { constructPending } from "./construct.js";

/**
 * What a goto that has happened runs in a SWF of version 10 or later, as
 * Flash does, from a listener, a frame script once it returns, or anyone:
 * FRAME_CONSTRUCTED, the frame scripts due on the whole display list, the
 * goto's frame's among them, and EXIT_FRAME (`goto-cycle`). What the goto
 * placed it made alive already. Version 9 runs none (`goto-children`).
 */
export function gotoCycle(s: Scripting, clip: MovieClip): void {
  if ((clip.library.version ?? 10) < 10 || !s.stage) {
    return;
  }

  // Two scripts that send their clip to each other's frame nest cycles
  // without end, in Flash till it gives up some 1400 deep; here a script's
  // stack overflow, before the JavaScript stack's. Overflowed once, no
  // cycle runs for the rest of the frame, and the cycles under way stop
  // their script loops, so a script that catches the error cannot start
  // it over; the frame's own scripts still run.
  if (s.overflowed) {
    return;
  }

  if (s.cycles >= MAX_GOTO_CYCLES) {
    s.overflowed = true;
    throw s.rt.error("Error", 1023);
  }

  // The cycle's errors are not the goto's: its scripts', listeners' and
  // constructors' are reported apart, as Flash reports them, and the rest
  // of the cycle and the goto's caller go on (the unit test "a goto's
  // caller goes on when a script its cycle runs throws"). An overflow
  // still reaches the goto that went too deep, which threw it above. A
  // goto between frames, from a pointer, keyboard or ExternalInterface
  // handler, has its cycle's errors reported by onUncaught at once, or
  // else thrown when the next frame ends.
  s.cycles++;
  try {
    // What frames placed and has yet to be made alive is made first.
    constructPending(s);
    s.broadcast("frameConstructed");
    s.runFrameScripts(s.stage);
    s.broadcast("exitFrame");
  } finally {
    s.cycles--;
  }
}

export function throwUncaught(s: Scripting, errors: unknown[]): void {
  // Those of a goto between frames, as a pointer handler's, come with this frame's.
  errors.push(...s.uncaught.splice(0));
  if (errors.length === 1) {
    throw errors[0];
  }

  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} errors that nothing caught`);
  }
}

export function playFrame(
  s: Scripting,
  root: DisplayObject,
  entered: boolean,
  render: boolean,
): void {
  s.overflowed = false;
  s.loads.beginAvm1Frame();
  finishSounds(s);
  if (entered) {
    s.frames++;
    s.gameInputs?.frame();
    s.broadcast("enterFrame");
    s.timers.frameTimers();
    s.loads.tickAvm1();
  }

  constructPending(s);

  const ends = [...s.loads.frameEnds.splice(0), ...s.loads.completeLoads()];
  // A loaded SWF's root that cannot be one stops everything there, as Flash stops.
  if (s.halted) {
    return;
  }

  s.broadcast("frameConstructed");
  const outer = s.scriptPhase;
  s.scriptPhase = true;
  scriptWork.changes++;
  try {
    s.runFrameScripts(root);
  } finally {
    s.scriptPhase = outer;
    scriptWork.changes++;
  }
  s.lifecycle.afterScripts();
  s.broadcast("exitFrame");
  for (const end of [...ends, ...s.afterExitFrame.splice(0)]) {
    try {
      end();
    } catch (error) {
      s.reportUncaught(error);
    }
  }

  s.loads.deliverAvm1Loads();
  s.loads.releaseUnloadedAvm1();
  // What is under a mouse that stands still, as the frame left the list.
  s.pointer?.frameEnded();

  // A host edit belongs to this draw, including when a batch defers RENDER.
  if (entered) {
    s.afterFrame?.();
  }

  if (render && !s.destroyed) {
    s.render();
  }
}

/** How deep goto cycles may nest before a goto throws a stack overflow, Error #1023. */
const MAX_GOTO_CYCLES = 256;
