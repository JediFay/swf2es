import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip, VideoObject } from "../display/display.js";
import type { CaptureHost } from "../hosts.js";
import { attachSource, type CameraState, removePreview } from "../media/camera.js";
import type { CaptureClient } from "../media/capture-client.js";
import { CaptureSession } from "../media/capture-session.js";
import type { MicrophoneState } from "../media/microphone.js";
import { timelineMix } from "../media/sounds.js";
import type { Avm1 } from "./avm1.js";
import type { Avm1Swf } from "./swf.js";

/** An import shares its loading movie's lifetime without retaining the movie. */
interface Owner {
  unloaded: boolean;
}

/** Each AVM1 has its own devices. A Loader's child shares enumeration and Stop with its parent. */
export class Avm1Capture {
  readonly session: CaptureSession;
  private readonly lifetime: AbortController;
  readonly cameras = new Map<avm1.Avm1Object, CameraState>();
  readonly microphones = new Map<avm1.Avm1Object, MicrophoneState>();
  private readonly clips = new Map<MovieClip, MicrophoneState>();
  private readonly owners = new Map<MicrophoneState, MovieClip>();
  private readonly attachedBy = new WeakMap<CameraState | MicrophoneState, Owner>();
  private readonly lifetimes = new WeakMap<Avm1Swf, Owner>();
  destroyed = false;

  constructor(
    readonly movie: Avm1,
    host: CaptureHost | null,
    private readonly parent?: CaptureSession,
  ) {
    this.session = parent ?? new CaptureSession(host);
    this.lifetime = parent ? new AbortController() : this.session.lifetime;
    if (parent) {
      const signal = parent.lifetime.signal;
      if (signal.aborted) {
        this.stop();
      } else {
        signal.addEventListener("abort", () => this.stop(), { signal: this.lifetime.signal });
      }
    }
  }

  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  stop(): void {
    this.lifetime.abort();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    if (this.parent) {
      this.stop();
    } else {
      this.session.destroy();
    }

    this.clips.clear();
    this.owners.clear();
  }

  private owner(swf: Avm1Swf): Owner {
    let owner = this.lifetimes.get(swf);
    if (!owner) {
      owner = { unloaded: false };
      this.lifetimes.set(swf, owner);
    }

    return owner;
  }

  imported(swf: Avm1Swf, importer: Avm1Swf): void {
    if (this.session.host) {
      this.lifetimes.set(swf, this.owner(importer));
    }
  }

  // A live getter can return a handler from an unloaded movie. Check its result
  // inside the normal method call so the getter runs only once.
  readonly accepts = (fn: avm1.Value) => !this.destroyed && !this.expired(fn);

  private expired(fn: avm1.Value): boolean {
    const swf = fn instanceof avm1.ScriptFunction && this.movie.external.owner(fn.code);
    return !!swf && !!this.lifetimes.get(swf)?.unloaded;
  }

  /** loadMovie shares devices. A child can attach one to a clip outside its own subtree. */
  unload(swf: Avm1Swf): void {
    if (!this.session.host) {
      return;
    }

    const owner = this.owner(swf);
    owner.unloaded = true;
    const forget = (self: avm1.Avm1Object) => {
      for (const name of ["onStatus", "onActivity"]) {
        const field = self.own(name, swf.version);
        if (field && this.expired(field.get ?? field.value)) {
          self.remove(field);
        }
      }
    };
    for (const [self, camera] of this.cameras) {
      forget(self);
      if (this.attachedBy.get(camera) === owner) {
        this.attachedBy.delete(camera);
        camera.detach(false);
      }
    }

    for (const [self, mic] of this.microphones) {
      forget(self);
      const clip = this.owners.get(mic);
      if (clip && this.attachedBy.get(mic) === owner) {
        this.attachAudio(clip, false);
      }
    }
  }

  private claim(device: CameraState | MicrophoneState): boolean {
    const swf =
      this.movie.external.owner(this.movie.realm.current?.code) ?? this.movie.currentSwf();
    const owner = this.owner(swf);
    if (this.signal.aborted || owner.unloaded) {
      return false;
    }

    this.attachedBy.set(device, owner);
    return true;
  }

  attachVideo(display: VideoObject, value: avm1.Value): void {
    const camera = value instanceof avm1.Avm1Object ? this.cameras.get(value) : undefined;
    if (!this.movie.removed(display) && (!camera || this.claim(camera))) {
      attachSource(display, camera);
    }
  }

  attachAudio(clip: MovieClip, value: avm1.Value): void {
    const mic = value instanceof avm1.Avm1Object ? this.microphones.get(value) : undefined;
    const previous = this.clips.get(clip);
    if (previous && previous !== mic) {
      this.clips.delete(clip);
      this.owners.delete(previous);
      this.attachedBy.delete(previous);
      previous.setLoopback(false);
    }

    if (mic && !this.movie.removed(clip) && this.claim(mic)) {
      const old = this.owners.get(mic);
      if (old && old !== clip) {
        this.clips.delete(old);
      }

      this.owners.set(mic, clip);
      this.clips.set(clip, mic);
      mic.setLoopback(true);
      mic.updateMix();
    }
  }

  removed(display: DisplayObject): void {
    if (display instanceof VideoObject) {
      removePreview(display);
    } else if (this.clips.size && display instanceof MovieClip) {
      this.attachAudio(display, false);
    }
  }

  updateMixes(): void {
    for (const mic of this.clips.values()) {
      mic.updateMix();
    }
  }

  mix(self: avm1.Avm1Object) {
    const mic = this.microphones.get(self);
    return timelineMix(this.movie.sounds, (mic && this.owners.get(mic)) ?? null);
  }
}

/** Host callbacks queue script work for the same turn as a network callback. */
export class Avm1Device implements CaptureClient {
  constructor(
    private readonly devices: Avm1Capture,
    private readonly self: avm1.Avm1Object,
  ) {}

  get capture() {
    return this.devices.session.host;
  }

  get signal() {
    return this.devices.signal;
  }

  get destroyed() {
    return this.devices.destroyed;
  }

  get audio() {
    return this.devices.movie.audio;
  }

  get realTime() {
    return this.devices.movie.timers.realTime;
  }

  defer(fn: () => void): void {
    this.devices.movie.net.defer(fn);
  }

  // An unload handler can reinstall itself, and the callback can come from the prototype.
  // Never run a getter on the host's frame or audio callback.
  private listens(name: string): boolean {
    const handler = avm1.find(this.self, name, this.devices.movie.version);
    const fn = handler?.get ?? handler?.value;
    return (
      (fn instanceof avm1.Avm1Function && this.devices.accepts(fn)) ||
      this.devices.movie.external.hears(this.self, [name])
    );
  }

  status(code: string): void {
    if (!this.listens("onStatus")) {
      return;
    }

    const movie = this.devices.movie;
    const info = movie.realm.newObject(movie.version);
    avm1.set(info, "code", code, movie.version);
    avm1.set(info, "level", "Status", movie.version);
    movie.callback(this.self, "onStatus", [info], this.devices.accepts);
  }

  observesActivity(): boolean {
    return this.listens("onActivity");
  }

  activity(active: boolean): void {
    if (this.observesActivity()) {
      this.devices.movie.callback(this.self, "onActivity", [active], this.devices.accepts);
    }
  }

  output() {
    return this.devices.mix(this.self);
  }
}
