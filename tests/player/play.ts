// How the player's cases are played, shared by the test page (page.ts,
// in Chrome) and node.ts (in node), so that a case traces the same in
// both: what its scripts are given, the order of a frame's steps and the
// end of a run. Neither the DOM nor node is used here, so that both can
// import it.
import { definesInput, fileAttributes, isAs3, readActions, type Swf, tags } from "@swf2es/format";
import type { Avm1Options, Player, Scripting } from "@swf2es/player";

type ScriptingOptions = NonNullable<ConstructorParameters<typeof Scripting>[1]>;

/** Whether `error` is the player's report of an ErrorEvent no listener heard, Error #2044. */
export function unheardEvent(rt: Scripting["rt"], error: unknown): boolean {
  try {
    return rt.getProperty(error as never, rt.publicName("errorID")) === 2044;
  } catch {
    return false;
  }
}

/** A run's System.gc: whether a SWF asked for a collection since the last frame. */
export interface Collections {
  asked: boolean;
}

/** A task of its own, after the job that asked for it. */
const task = () => new Promise((done) => setTimeout(done, 0));

/**
 * V8's full collection, before the next frame, three times, each in a task
 * of its own: V8 keeps what a job reached through a WeakRef alive until the
 * job ends, so a collection within the frame would take nothing it
 * touched; and after a SWF that allocated much in the same document, one
 * collection, or now and then two, left the weak-listeners case's panels
 * (15 of 30 runs failed with one, 3 of 40 with two, none of 140 with
 * three). In adl, too, a weak listener collected at System.gc is heard no
 * more from the next frame on. Nothing is collected where the engine
 * gives no `gc` (Chrome without --js-flags=--expose-gc, node without
 * --expose-gc).
 */
async function collect(): Promise<void> {
  const gc = (globalThis as { gc?: () => void }).gc;
  for (let i = 0; i < 3; i++) {
    await task();
    gc?.();
  }
}

/**
 * Whether `swf` is played with a Scripting, as the web element decides: an
 * AS3 SWF with code, or with no code but buttons or fields that need its
 * VM for their input.
 */
export function playsAvm2(swf: Swf): boolean {
  const code = swf.tags.some((t) => t.code === tags.DoABC || t.code === tags.DoABC2);
  return isAs3(swf) && (code || definesInput(swf));
}

/** Whether `swf` is played with an Avm1: an AVM1 SWF with actions, or with buttons or fields. */
export function playsAvm1(swf: Swf): boolean {
  return !isAs3(swf) && (readActions(swf).blocks.length > 0 || definesInput(swf));
}

/**
 * The sandbox of a SWF Flash played from disk, as the desktop app chooses
 * it: localWithNetwork if its FileAttributes ask for the network, else
 * localWithFile.
 */
function localSandbox(bytes: Uint8Array): string {
  return fileAttributes(bytes) & 0x01 ? "localWithNetwork" : "localWithFile";
}

/**
 * What a case's Scripting is given whoever plays it: its traces into
 * `trace`, the errors nothing caught into `uncaught`, and, played from
 * `fileUrl` (`file:///name.swf`, as Flash played it from disk), that URL
 * and its sandbox. `scripting` is the Scripting made with them, and its
 * System.gc calls go into `collections`, for playFrames.
 */
export function scriptingOptions(
  bytes: Uint8Array,
  trace: string[],
  uncaught: unknown[],
  scripting: () => Scripting,
  fileUrl: string | undefined,
  air: boolean,
  collections: Collections,
): ScriptingOptions {
  return {
    // A trace of several lines is several lines of Flash's log, which breaks at "\r" as at "\n".
    print: (line) => trace.push(...line.split(/\r|\n/)),
    // The debugger player, as adl is and as Ruffle's traces were recorded: errors carry their text.
    debugger: true,
    url: fileUrl,
    sandboxType: fileUrl && !air ? localSandbox(bytes) : undefined,
    // A navigateToURL to "_self" would take the page itself away.
    navigate: null,
    collectGarbage: () => {
      collections.asked = true;
    },
    // An ErrorEvent no listener heard (#2044) ends no run: Flash tells its debugger of it and
    // plays on, tracing nothing, and a test without a socket or a Context3D has many.
    onUncaught: (error) => {
      if (!unheardEvent(scripting().rt, error)) {
        uncaught.push(error);
      }
    },
  };
}

/**
 * What a case's Avm1 is given whoever plays it: as scriptingOptions, its
 * file's name `fileName` if it has one; timers and getTimer go by the
 * frames, as the tests step them.
 */
export function avm1Options(
  bytes: Uint8Array,
  trace: string[],
  uncaught: unknown[],
  fileName: string | undefined,
): Avm1Options {
  return {
    print: (line) => trace.push(...line.split(/\r|\n/)),
    onUncaught: (error) => uncaught.push(error),
    realTime: null,
    url: fileName === undefined ? undefined : `file:///${fileName}`,
    sandboxType: fileName === undefined ? undefined : localSandbox(bytes),
  };
}

/**
 * Frames 1 to `frames` played, as the player's test page plays them, after
 * `player.start()`, which played the first: `frameDone` is called with
 * each frame where a host would draw it, at once after the frame's last
 * step, before anything the frame queued runs. `stop` throws the first
 * error nothing caught: a run ends after the frame it came in. A frame
 * whose System.gc asked for a collection (`collections`) has it before
 * the next.
 */
export async function playFrames(
  player: Player,
  scripting: Scripting | null,
  frames: number,
  stop: () => void,
  collections: Collections,
  frameDone: (frame: number) => void,
): Promise<void> {
  for (let frame = 1; frame <= frames; frame++) {
    if (frame > 1) {
      // What a frame asked to load is linked between frames, as in a browser's.
      await scripting?.settled();
      if (collections.asked) {
        collections.asked = false;
        await collect();
      }

      player.tick();
      stop();
    }

    // What an AVM1 frame asked of the network answers after it, as Ruffle's test runner has it.
    if (player.avm1) {
      await player.avm1.settled();
      player.avm1.network();
      stop();
    }

    frameDone(frame);
  }

  // What the last frame asked to load comes after it, as Ruffle's test runner runs a tick's
  // loads before the tick ends; the frames before had theirs as the next began.
  if (scripting) {
    await scripting.settled();
    for (const end of scripting.loads.completeLoads()) {
      end();
    }

    stop();
  }
}

/** An error's text: a JavaScript one's name and message, an AS3 one's as its runtime prints it. */
export function describe(e: unknown, scripting: Scripting | null): string {
  if (e instanceof Error) {
    return `${e.name}: ${e.message}`;
  }

  try {
    return scripting ? scripting.rt.toString(e as never) : String(e);
  } catch {
    return "an error that could not be described";
  }
}
