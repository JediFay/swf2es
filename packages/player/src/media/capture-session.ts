import type { ActionList, Swf } from "@swf2es/format";
import type { CaptureHost } from "../hosts.js";
import { actionsNameCapture } from "./capture-names.js";

/** One device list per player, also shared by AVM1 movies an AS3 Loader holds. */
export class CaptureSession {
  readonly lifetime = new AbortController();
  host: CaptureHost | null;
  private ready: Promise<void> | null = null;
  private settled = false;

  constructor(private readonly given: CaptureHost | null) {
    this.host = given;
  }

  get unprepared(): boolean {
    return !this.settled && !!this.host?.prepare && !this.lifetime.signal.aborted;
  }

  prepareActions(swf: Swf, list?: ActionList | null): Promise<void> | null {
    return this.unprepared && list && actionsNameCapture(swf.bytes, list) ? this.prepare() : null;
  }

  /** A failed preparation leaves no devices, without failing the movie or retrying for each SWF. */
  prepare(): Promise<void> {
    if (!this.ready) {
      const host = this.host;
      const settle = (ready: boolean) => {
        if (!ready) {
          this.host = null;
        }

        this.settled = true;
      };
      if (!this.unprepared) {
        settle(true);
        this.ready = Promise.resolve();
      } else {
        this.ready = Promise.resolve()
          .then(() => host?.prepare?.() ?? true)
          .then(settle, () => settle(false));
      }
    }

    return this.ready;
  }

  destroy(): void {
    this.lifetime.abort();
    this.given?.release?.();
  }
}
