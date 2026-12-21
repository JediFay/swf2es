// flash.display.MovieClip and FrameLabel: the timeline from a script, its
// scenes and labels. Frame scripts registered with addFrameScript run when
// their frame is entered, in the frame's script phase; a goto takes the
// next phase there.
import { avm2 } from "@swf2es/runtime";
import type { MovieClip } from "../../../display/display.js";
import type { FrameName, Timeline } from "../../../display/timeline.js";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;

/** Each timeline's goto labels by name, in their order: a goto by label looks in these alone. */
const labelsByName = new WeakMap<Timeline, Map<string, FrameName[]>>();

function gotoLabelsNamed(timeline: Timeline, name: string): FrameName[] | undefined {
  let named = labelsByName.get(timeline);
  if (named === undefined) {
    named = new Map();
    for (const l of timeline.gotoLabels) {
      const same = named.get(l.name);
      if (same === undefined) {
        named.set(l.name, [l]);
      } else {
        same.push(l);
      }
    }

    labelsByName.set(timeline, named);
  }

  return named.get(name);
}

export function movieClipNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  // s.rt at call time: the natives are made before the runtime that holds them is.
  /** The scene the clip's frame is in, by its index in the timeline's scenes. */
  const sceneIndex = (clip: MovieClip): number => {
    const scenes = clip.timeline.scenes;
    const frame = Math.max(1, clip.currentFrame);
    let i = 0;
    while (i + 1 < scenes.length && scenes[i + 1].frame <= frame) {
      i++;
    }

    return i;
  };
  /** A scene's first frame, and the first after it. */
  const sceneFrames = (clip: MovieClip, i: number): [number, number] => {
    const scenes = clip.timeline.scenes;
    return [scenes[i].frame, i + 1 < scenes.length ? scenes[i + 1].frame : clip.totalFrames + 1];
  };
  /** Labels in a scene; the last scene's run on past the last frame, as a label after it may. */
  const inScene = (clip: MovieClip, i: number, labels: FrameName[]): FrameName[] => {
    const [first, after] = sceneFrames(clip, i);
    const last = i + 1 === clip.timeline.scenes.length;
    return labels.filter((l) => l.frame >= first && (last || l.frame < after));
  };
  /** The first goto label named `name` in a scene, the one inScene's labels would give. */
  const gotoLabelInScene = (clip: MovieClip, i: number, name: string): FrameName | undefined => {
    const named = gotoLabelsNamed(clip.timeline, name);
    if (named === undefined) {
      return undefined;
    }

    const [first, after] = sceneFrames(clip, i);
    const last = i + 1 === clip.timeline.scenes.length;
    return named.find((l) => l.frame >= first && (last || l.frame < after));
  };
  /** A flash.display.Scene, made anew on each read as Flash does: its labels' frames count from its first. */
  const sceneObject = (clip: MovieClip, i: number): Value => {
    const [first, after] = sceneFrames(clip, i);
    const labelClass = s.rt.classNamed("flash.display::FrameLabel");
    const labels = inScene(clip, i, clip.timeline.labels).map((l) =>
      s.rt.construct(labelClass, l.name, l.frame - first + 1),
    );
    return s.rt.construct(
      s.rt.classNamed("flash.display::Scene"),
      clip.timeline.scenes[i].name,
      s.rt.array(labels),
      after - first,
    );
  };
  /**
   * The frame a goto names, on the whole timeline: a whole number, or a
   * string of one's digits, a sign and spaces around them allowed, counts
   * from the scene's first frame, the named scene's or the clip's own, and
   * anything else is a label looked for in that scene alone, 2.1 the label
   * "2.1", null and NaN "null" and "NaN". A scene of that name must exist
   * (2108), and a label in it (2109). Only in a timeline's one unnamed
   * scene, which a nested clip's is, does code of a SWF before 11 go to
   * the first frame for a label that is not there: the version of the SWF
   * whose code calls, not the clip's nor the root's. From 11 it throws
   * there too, the label told as the scene's name. All measured in adl and
   * Flash Player 32's debug projector.
   */
  const frameOf = (clip: MovieClip, given: Value, scene: Value): number => {
    const scenes = clip.timeline.scenes;
    let i = sceneIndex(clip);
    if (scene !== null && scene !== undefined) {
      const name = s.rt.toString(scene);
      i = scenes.findIndex((x) => x.name === name);
      if (i < 0) {
        throw s.rt.error("ArgumentError", 2108, name);
      }
    }

    const first = sceneFrames(clip, i)[0];
    if (typeof given === "number" && Number.isInteger(given) && Math.abs(given) < 1e21) {
      return first + given - 1;
    }

    const frame = s.rt.toString(given ?? null);
    if (/^\s*[+-]?\d+\s*$/.test(frame)) {
      return first + Number(frame) - 1;
    }

    const label = gotoLabelInScene(clip, i, frame);
    if (label) {
      return label.frame;
    }

    const unnamed = scenes.length === 1 && scenes[i].name === "";
    if (unnamed && ((s.code.runningLibrary() ?? s.library)?.version ?? 0) < 11) {
      return first;
    }

    throw s.rt.error("ArgumentError", 2109, frame, unnamed ? frame : scenes[i].name);
  };
  /**
   * Jump to `frame`, playing or stopped: at once, or when the frame script
   * asking returns, as Flash defers a goto from one. The clip plays or stops
   * as the goto happens, before the landing frame's script runs, so a
   * stop() or play() there has the last word, and one the asking script
   * calls after a deferred goto has none (`goto-stops`).
   */
  const goto = (clip: MovieClip, frame: number, play: boolean) => {
    if ((clip.library.version ?? 10) <= 9) {
      clip.skipsAfter = s.frames;
      s.lateGoto(clip, frame);
    }

    if (s.inFrameScript === clip) {
      clip.queuedGoto = frame;
      clip.queuedPlay = play;
    } else {
      clip.playing = play;
      clip.gotoFrame(frame);
      s.gotoCycle(clip);
    }
  };

  class MovieClipNatives {
    declare $display: MovieClip;
    declare $enabled: boolean | undefined;

    addFrameScript(...args: Value[]): void {
      const clip = this.$display;
      const had = clip.frameScripts.has(clip.currentFrame);
      let current = false;
      for (let i = 0; i + 1 < args.length; i += 2) {
        // What is no function, as a string, clears the frame's script, as null does in Flash.
        const script = args[i + 1];
        const callable = s.rt.isInstanceOf(script, s.rt.functionTraits);
        const frame = s.rt.toInt(args[i]) + 1;
        clip.setFrameScript(frame, callable ? script : null);
        current ||= callable && frame === clip.currentFrame;
      }

      // One call registers once, however many of its pairs name the frame (adl).
      if (current) {
        s.frameScriptRegistered(clip, clip.currentFrame, had);
      }
    }

    /** The frame in its scene, 1 the scene's first. */
    get currentFrame(): number {
      const clip = this.$display;
      return Math.max(1, clip.currentFrame) - sceneFrames(clip, sceneIndex(clip))[0] + 1;
    }

    get totalFrames(): number {
      return this.$display.totalFrames;
    }

    get framesLoaded(): number {
      return this.$display.totalFrames;
    }

    /** The nearest label at or before the frame, whatever scene it is in. */
    get currentLabel(): Value {
      const clip = this.$display;
      let label: string | null = null;
      for (const l of clip.timeline.labels) {
        if (l.frame > clip.currentFrame) {
          break;
        }

        label = l.name;
      }

      return label;
    }

    /** A FrameLabel tag on this very frame, which Flash reads even where the scene data has none. */
    get currentFrameLabel(): Value {
      return this.$display.timeline.frameLabels.get(this.$display.currentFrame) ?? null;
    }

    get scenes(): Value {
      const clip = this.$display;
      return s.rt.array(clip.timeline.scenes.map((_, i) => sceneObject(clip, i)));
    }

    get currentScene(): Value {
      const clip = this.$display;
      return sceneObject(clip, sceneIndex(clip));
    }

    /** The scene before's first frame, playing; in the first scene, its own. */
    prevScene(): void {
      const clip = this.$display;
      goto(clip, sceneFrames(clip, Math.max(0, sceneIndex(clip) - 1))[0], true);
    }

    /** The next scene's first frame, playing; in the last scene, its own. */
    nextScene(): void {
      const clip = this.$display;
      const i = sceneIndex(clip);
      goto(clip, sceneFrames(clip, Math.min(clip.timeline.scenes.length - 1, i + 1))[0], true);
    }

    get isPlaying(): boolean {
      return this.$display.playing;
    }

    play(): void {
      this.$display.playing = true;
    }

    stop(): void {
      this.$display.playing = false;
    }

    nextFrame(): void {
      const clip = this.$display;
      goto(clip, clip.currentFrame + 1, false);
    }

    prevFrame(): void {
      const clip = this.$display;
      goto(clip, clip.currentFrame - 1, false);
    }

    gotoAndPlay(frame: Value, scene: Value = null): void {
      const clip = this.$display;
      goto(clip, frameOf(clip, frame, scene), true);
    }

    gotoAndStop(frame: Value, scene: Value = null): void {
      const clip = this.$display;
      goto(clip, frameOf(clip, frame, scene), false);
    }

    get enabled(): boolean {
      return this.$enabled ?? true;
    }

    set enabled(v: Value) {
      this.$enabled = !!v;
    }

    get trackAsMenu(): boolean {
      return false;
    }

    set trackAsMenu(_v: Value) {
      // No menus.
    }
  }

  avm2.registerNativeClass(natives, "flash.display::MovieClip", MovieClipNatives);

  class FrameLabelNatives {
    declare $name: string;
    declare $frame: number;

    "flash.display:FrameLabel::ctor"(name: Value, frame: Value): void {
      this.$name = s.rt.toString(name);
      this.$frame = s.rt.toInt(frame);
    }

    get name(): string {
      return this.$name;
    }

    get frame(): number {
      return this.$frame;
    }
  }

  avm2.registerNativeClass(natives, "flash.display::FrameLabel", FrameLabelNatives);
  return natives;
}
