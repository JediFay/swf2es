// An AVM1 movie's sound, what Sound and the timeline's sounds play by: the
// transforms Sound gives clips and the movie, each sound decoded once for
// the device, and the Sounds whose sound ended, whose onSoundComplete runs
// after the frame's actions.
// Sound's state follows Ruffle's (https://github.com/ruffle-rs/ruffle): MIT
// OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip } from "../display/display.js";
import type { SoundCharacter } from "../display/timeline.js";
import type { AudioHost, DecodedSound } from "../media/audio.js";
import {
  type SharedMixer,
  type SoundHost,
  stopTimelineSounds,
  updateMixes,
} from "../media/sounds.js";
import type { Avm1 } from "./avm1.js";
import { targetOf } from "./globals/MovieClip.js";
import {
  type Avm1SoundTransform,
  FULL,
  mixOfTransform,
  type SoundClassHost,
  transformOfMix,
} from "./globals/Sound.js";
import { asciiLower } from "./paths.js";
import { NO_ARGS } from "./queue.js";

/** The movie's sounds, as Sound and the timeline's sounds see them. */
export class Avm1Sounds implements SoundClassHost {
  /** What the timeline's sounds, and Sound's, play by. */
  readonly sounds: SoundHost;
  /** The frames played, which the timeline's sounds count by. */
  frames = 0;
  /** Each sound decoded once for the device. */
  private readonly decodes = new WeakMap<SoundCharacter, Promise<DecodedSound>>();
  /** The transforms Sound gave clips, and the global one. */
  private readonly soundTransforms = new WeakMap<DisplayObject, Avm1SoundTransform>();
  private globalSoundTransform: Avm1SoundTransform = FULL;
  /** The Sounds whose sound ended, for their onSoundComplete after the frame's actions. */
  private completed: avm1.Avm1Object[] = [];

  constructor(
    private readonly movie: Avm1,
    readonly audio: AudioHost | null,
    /** The AS3 player's mixer, for a movie a Loader loaded: the global transform and stop are its. */
    private readonly shared: SharedMixer | null = null,
  ) {
    const media = this;
    this.sounds = {
      get audio() {
        return media.audio;
      },
      get now() {
        return movie.timers.now();
      },
      get frames() {
        return media.frames;
      },
      get frameRate() {
        return movie.frameRate;
      },
      soundClip: (character) => this.soundClip(character),
      ownMix: (d) => {
        const t = this.soundTransforms.get(d);
        return t === undefined ? undefined : mixOfTransform(t);
      },
      get mixer() {
        return media.shared === null
          ? mixOfTransform(media.globalSoundTransform)
          : media.shared.mix;
      },
      updateMicrophones: () => movie.capture.updateMixes(),
      scriptSounds: () => (this.shared === null ? 0 : this.shared.otherSounds(this.sounds)),
    };
  }

  get realm(): avm1.Realm {
    return this.movie.realm;
  }

  atPath(path: string, version: number): DisplayObject | null {
    if (path === "") {
      return null;
    }

    // In a movie an AS3 Loader holds, `_root` is the movie's root, which a clip's path there
    // begins with, whatever `_root` the code sees: a string's under a `_lockroot` clip too, by
    // dots or slashes (adl). A movie of its own honours `_lockroot` in a string's `_root` (Flash
    // Player 32's projector), so that goes as any path from the code's target.
    const movie = this.movie;
    if (movie.hosted && /^_root(?:$|[./])/.test(path)) {
      const root = movie.atPath("_root");
      const rest = path.slice("_root.".length);
      return root === null || rest === "" ? root : targetOf(movie, root, rest, version);
    }

    // `_levelN` from that level; the rest as any target path is, a variable too.
    const dot = path.indexOf(".");
    const level = movie.atPath(dot < 0 ? path : path.slice(0, dot));
    if (level === null) {
      return movie.resolve(path, version);
    }

    return dot < 0 ? level : targetOf(movie, level, path.slice(dot + 1), version);
  }

  namedByAs3Path(value: avm1.Value): boolean {
    const movie = this.movie;
    const d = value instanceof avm1.Avm1Object ? value.display?.target : undefined;
    return (
      movie.hosted &&
      d instanceof MovieClip &&
      d !== movie.root &&
      Boolean(movie.contents.get(d)?.library)
    );
  }

  mainCode(): boolean {
    // swfOf(null) is the main movie's.
    return this.movie.currentSwf() === this.movie.swfOf(null);
  }

  /**
   * The DefineSound ExportAssets named `name`, any case, as attachSound finds it: in the library
   * of the owner's movie, a clip emptied by unloadMovie its parent's (adl); for the global Sound,
   * the code's, or none in a movie an AS3 Loader holds (adl), which has no level for it.
   */
  exportedSound(name: string, owner: DisplayObject | null): SoundCharacter | null {
    const movie = this.movie;
    if (owner === null && movie.hosted) {
      return null;
    }

    let d = owner;
    while (d instanceof MovieClip && d.parent !== null && movie.contents.get(d)?.library === null) {
      d = d.parent;
    }

    const swf = d === null ? movie.currentSwf() : movie.swfOf(d);
    const id = swf.exports.get(asciiLower(name));
    const character = id === undefined ? undefined : swf.library?.characters.get(id);
    return character?.type === "sound" ? character : null;
  }

  soundTransform(d: DisplayObject | null): Avm1SoundTransform {
    if (d !== null) {
      return this.soundTransforms.get(d) ?? FULL;
    }

    return this.shared === null ? this.globalSoundTransform : transformOfMix(this.shared.mix);
  }

  setSoundTransform(d: DisplayObject | null, transform: Avm1SoundTransform): void {
    if (d !== null) {
      this.soundTransforms.set(d, transform);
    } else if (this.shared !== null) {
      // SoundMixer's, which updates every movie's sounds and AS3's.
      this.shared.mix = mixOfTransform(transform);
      return;
    } else {
      this.globalSoundTransform = transform;
    }

    updateMixes(this.sounds);
  }

  /** The global Sound's stop: the player's every sound for a loaded movie, as SoundMixer.stopAll. */
  stopAll(): void {
    if (this.shared === null) {
      stopTimelineSounds(this.sounds);
    } else {
      this.shared.stopAll();
    }
  }

  /** A Sound's sound has ended: its onSoundComplete runs once the frame's actions have. */
  complete(o: avm1.Avm1Object): void {
    this.completed.push(o);
  }

  /** Each ended Sound's onSoundComplete, in the root's activation: whether any ran. */
  soundsCompleted(): boolean {
    const completed = this.completed;
    this.completed = [];
    const movie = this.movie;
    const root = movie.root as MovieClip | null;
    if (completed.length === 0 || root === null) {
      return false;
    }

    const cx = movie.activationOf(root);
    for (const o of completed) {
      if (cx !== null && !movie.halted) {
        movie.rt.callMethod(cx, o, "onSoundComplete", NO_ARGS, movie.version);
      }
    }

    return true;
  }

  soundClip(character: SoundCharacter): Promise<DecodedSound> | null {
    const audio = this.audio;
    if (audio === null) {
      return null;
    }

    let clip = this.decodes.get(character);
    if (clip === undefined) {
      clip = Promise.resolve().then(() => audio.decode(character.definition));
      this.decodes.set(character, clip);
    }

    return clip;
  }
}
