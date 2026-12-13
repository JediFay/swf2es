import type { avm2 } from "@swf2es/runtime";
import type { CaptureHost } from "../hosts.js";
import { dispatchEvent, heard } from "../scripting/events.js";
import type { Scripting } from "../scripting.js";
import type { AudioHost, SoundMix } from "./audio.js";
import { mixerMix, outputMix } from "./sounds.js";

/** A device's script-facing side. Only AS3 receives videoFrame and raw sampleData. */
export interface CaptureClient {
  readonly as3?: As3Capture;
  readonly capture: CaptureHost | null;
  readonly signal: AbortSignal;
  readonly destroyed: boolean;
  readonly audio: AudioHost | null;
  readonly realTime: (() => number) | null;
  defer(fn: () => void): void;
  status(code: string): void;
  observesActivity(): boolean;
  activity(active: boolean): void;
  output(mix: SoundMix): SoundMix;
}

export class As3Capture implements CaptureClient {
  readonly as3 = this;

  constructor(
    readonly s: Scripting,
    readonly object: avm2.AsObject,
  ) {}

  get capture() {
    return this.s.capture;
  }

  get signal() {
    return this.s.captureLifetime.signal;
  }

  get destroyed() {
    return this.s.destroyed;
  }

  get audio() {
    return this.s.audio;
  }

  get realTime() {
    return this.s.timers.realTime;
  }

  defer(fn: () => void): void {
    this.s.loads.deferHostEvent(fn);
  }

  status(code: string): void {
    const { s, object } = this;
    dispatchEvent(
      s,
      object,
      s.rt.construct(
        s.rt.classNamed("flash.events::StatusEvent"),
        "status",
        false,
        false,
        code,
        "status",
      ),
    );
  }

  observesActivity(): boolean {
    return heard(this.object, "activity");
  }

  activity(active: boolean): void {
    const { s, object } = this;
    dispatchEvent(
      s,
      object,
      s.rt.construct(
        s.rt.classNamed("flash.events::ActivityEvent"),
        "activity",
        false,
        false,
        active,
      ),
    );
  }

  output(mix: SoundMix): SoundMix {
    return outputMix(mix, mixerMix(this.s));
  }
}
