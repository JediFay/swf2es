// Browser gamepads occupy sparse slots. Flash exposes a dense list and
// keeps the same device and control objects for the life of a connection.
import type { avm2 } from "@swf2es/runtime";
import { dispatchTo, hears, WeakTargets } from "../scripting/events.js";
import type { Scripting } from "../scripting.js";

type AsObject = avm2.AsObject;
type Pads = readonly (Gamepad | null)[];
const NO_PADS: Pads = [];

function gamepads(): Pads | null {
  try {
    return globalThis.navigator?.getGamepads?.() ?? null;
  } catch {
    // A page's permissions policy can forbid gamepad access.
    return null;
  }
}

export interface Control {
  object: AsObject;
  device: Device;
  id: string;
  min: number;
  value: number;
  changed: boolean;
}

function update(control: Control, value: number): void {
  if (value !== control.value) {
    control.changed = true;
    control.value = value;
  }
}

/** A ring of whole samples, in the order of the requested control IDs. */
export class Samples {
  static readonly MAX_BUFFER_SIZE = 32000;
  private readonly values: Float64Array;
  private next = 0;
  private count = 0;

  constructor(
    private readonly controls: Control[],
    private readonly capacity: number,
  ) {
    this.values = new Float64Array(capacity * controls.length);
  }

  record(rows = 1): void {
    // All intervals due on the frame clock see the same browser snapshot.
    // Even a long frame needs at most one turn of the ring.
    const width = this.controls.length;
    for (let row = 0; row < Math.min(rows, this.capacity); row++) {
      for (let i = 0; i < width; i++) {
        // AIR on Windows repeats the value even when it did not change.
        this.values[this.next * width + i] = this.controls[i].value;
      }

      this.next = (this.next + 1) % this.capacity;
    }

    this.count = Math.min(this.capacity, this.count + rows);
  }

  drain(bytes: avm2.Bytes, append: boolean): number {
    const count = this.count;
    const width = this.controls.length;
    const size = count * width * Float64Array.BYTES_PER_ELEMENT;
    if (!append) {
      // Reuse a normal destination between reads. Regrowing a ByteArray can
      // expose its old tail, so zero what this write won't overwrite.
      if (bytes.shared || bytes.buffer.length > Samples.MAX_BUFFER_SIZE) {
        bytes.clear();
      } else {
        bytes.setLength(0);
        bytes.buffer.fill(0, size);
      }
    }

    // Even a zero-length shortWrite would grow a ByteArray positioned past its end.
    if (!count) {
      return 0;
    }

    const start = this.count === this.capacity ? this.next : 0;

    // AIR writes from position and leaves the cursor on the first sample.
    let at = bytes.shortWrite(size);
    bytes.position = at;

    for (let i = 0; i < count; i++) {
      const row = ((start + i) % this.capacity) * width;
      for (let j = 0; j < width; j++) {
        bytes.view.setFloat64(at, this.values[row + j], bytes.littleEndian);
        at += 8;
      }
    }

    this.count = this.next = 0;
    return count;
  }
}

export class Device {
  readonly object: AsObject;
  readonly controls: Control[] = [];
  readonly id: string;
  readonly name: string;
  readonly index: number;
  private readonly axes: number;
  private timer?: ReturnType<typeof setInterval>;
  private due = 0;
  interval = 0;
  enabled = false;
  connected = true;
  samples?: Samples;

  constructor(
    private readonly s: Scripting,
    pad: Gamepad,
  ) {
    const rt = s.rt;
    this.object = rt.constructNative(rt.classNamed("flash.ui::GameInputDevice"));
    this.object.$gameDevice = this;
    this.name = pad.id;
    this.index = pad.index;
    this.id = `${pad.id}:${pad.index}`;
    this.axes = pad.axes.length;

    const cls = rt.classNamed("flash.ui::GameInputControl");
    for (let i = 0; i < this.axes + pad.buttons.length; i++) {
      const axis = i < this.axes;
      const object = rt.constructNative(cls);
      const control: Control = {
        object,
        device: this,
        id: axis ? `AXIS_${i}` : `BUTTON_${i}`,
        min: axis ? -1 : 0,
        value: 0,
        changed: false,
      };
      object.$gameControl = control;
      this.controls.push(control);
    }
  }

  matches(pad: Gamepad): boolean {
    return (
      pad.connected &&
      this.name === pad.id &&
      this.axes === pad.axes.length &&
      this.controls.length === this.axes + pad.buttons.length
    );
  }

  enable(on: boolean): void {
    if (this.enabled === on || !this.connected) {
      return;
    }

    this.enabled = on;
    if (on) {
      const pad = gamepads()?.[this.index];
      if (pad && this.matches(pad)) {
        this.readControls(pad);
      }
    } else {
      for (const control of this.controls) {
        control.changed = false;
      }
    }

    this.schedule();
  }

  // A positive interval can be shorter than a frame. Only sample here:
  // callbacks into the VM wait for the next frame, even for many changes.
  schedule(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.enabled || !this.interval || this.s.destroyed) {
      return;
    }

    if (this.s.timers.realTime) {
      this.timer = setInterval(() => {
        const pad = gamepads()?.[this.index];
        if (pad && this.matches(pad)) {
          this.sample(pad);
        }
      }, this.interval);
    } else {
      this.due = this.s.timers.clock + this.interval;
    }
  }

  private readControls(pad: Gamepad): void {
    // A single loop mixing numbers and button objects boxes each axis in V8.
    const { axes, buttons } = pad;
    for (let i = 0; i < axes.length; i++) {
      update(this.controls[i], axes[i]);
    }

    for (let i = 0; i < buttons.length; i++) {
      update(this.controls[this.axes + i], buttons[i].value);
    }
  }

  private sample(pad: Gamepad): void {
    this.readControls(pad);
    this.samples?.record();
  }

  frame(pad: Gamepad): void {
    if (!this.enabled) {
      return;
    }

    if (this.interval === 0) {
      this.sample(pad);
    } else if (!this.s.timers.realTime && this.due <= this.s.timers.clock) {
      const rows = 1 + Math.floor((this.s.timers.clock - this.due) / this.interval);
      this.due += rows * this.interval;
      this.readControls(pad);
      this.samples?.record(rows);
    }

    for (const control of this.controls) {
      if (control.changed) {
        control.changed = false;
        if (hears(control.object.$listeners?.get("change"))) {
          dispatchTo(this.s, control.object, this.s.event("change"));
        }
      }
    }
  }
}

export class GameInputs {
  private readonly targets = new WeakTargets();
  private initial = true;
  devices: Device[] = [];
  supported = false;

  constructor(private readonly s: Scripting) {
    this.devices = this.enumerate(this.poll());
  }

  listen(target: AsObject): void {
    this.targets.add(target);
  }

  private poll(): Pads {
    const pads = gamepads();
    this.supported = pads !== null;
    return pads ?? NO_PADS;
  }

  /** Most frames change only control values. Keep the dense list until a slot changes. */
  private unchanged(pads: Pads): boolean {
    let count = 0;
    for (let i = 0; i < pads.length; i++) {
      const pad = pads[i];
      if (pad?.connected) {
        const d = this.devices[count++];
        if (!d || d.index !== pad.index || !d.matches(pad)) {
          return false;
        }
      }
    }

    return count === this.devices.length;
  }

  private enumerate(pads: Pads): Device[] {
    const next: Device[] = [];
    for (const pad of pads) {
      if (pad?.connected) {
        const old = this.devices.find((d) => d.index === pad.index);
        next.push(old?.matches(pad) ? old : new Device(this.s, pad));
      }
    }

    return next;
  }

  private notify(target: AsObject, type: string, device: Device): void {
    if (hears(target.$listeners?.get(type))) {
      const rt = this.s.rt;
      const event = rt.construct(
        rt.classNamed("flash.events::GameInputEvent"),
        type,
        false,
        false,
        device.object,
      );
      dispatchTo(this.s, target, event);
    }
  }

  private connections(pads: Pads): void {
    const previous = this.devices;
    this.devices = this.enumerate(pads);
    const removed = previous.filter((d) => !this.devices.includes(d));
    for (const d of removed) {
      d.enable(false);
      d.connected = false;
      d.samples = undefined;
    }

    // Deliver the initial connections once. AIR does not replay them for
    // a new GameInput that starts listening after the devices arrived.
    const added = this.initial ? this.devices : this.devices.filter((d) => !previous.includes(d));
    this.initial = false;
    if (removed.length || added.length) {
      for (const target of this.targets.live()) {
        for (const d of removed) {
          this.notify(target, "deviceRemoved", d);
        }

        for (const d of added) {
          this.notify(target, "deviceAdded", d);
        }
      }
    }
  }

  frame(): void {
    const pads = this.poll();
    if (this.initial || !this.unchanged(pads)) {
      this.connections(pads);
    }

    for (const d of this.devices) {
      d.frame(pads[d.index] as Gamepad);
    }
  }

  destroy(): void {
    for (const d of this.devices) {
      d.enable(false);
    }
  }
}

export function gameInputs(s: Scripting): GameInputs {
  s.gameInputs ??= new GameInputs(s);
  return s.gameInputs;
}
