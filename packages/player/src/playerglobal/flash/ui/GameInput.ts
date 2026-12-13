// flash.ui.GameInput, its devices and their controls. The player's frame
// polls for connections and delivers their events (input/gamepad.ts).
import { avm2 } from "@swf2es/runtime";
import { type Control, type Device, gameInputs, Samples } from "../../../input/gamepad.js";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;

export function gameInputNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  function requireEnabled(device: Device): void {
    if (!device.enabled) {
      throw s.rt.error("flash.errors::IOError", 2037);
    }
  }

  class GameInputNatives {
    static get isSupported(): boolean {
      return gameInputs(s).supported;
    }

    static get numDevices(): number {
      return gameInputs(s).devices.length;
    }

    static getDeviceAt(index: Value): Value {
      const device = gameInputs(s).devices[s.rt.toInt(index)];
      if (!device) {
        throw s.rt.error("RangeError", 1506);
      }

      return device.object;
    }
  }

  class GameInputControlNatives {
    declare $gameControl: Control;

    get id(): string {
      return this.$gameControl.id;
    }

    get device(): Value {
      return this.$gameControl.device.object;
    }

    get minValue(): number {
      return this.$gameControl.min;
    }

    get maxValue(): number {
      return 1;
    }

    get value(): number {
      requireEnabled(this.$gameControl.device);
      return this.$gameControl.value;
    }
  }

  class GameInputDeviceNatives {
    declare $gameDevice: Device;

    get id(): string {
      return this.$gameDevice.id;
    }

    get name(): string {
      return this.$gameDevice.name;
    }

    get enabled(): boolean {
      return this.$gameDevice.enabled;
    }

    set enabled(value: Value) {
      this.$gameDevice.enable(!!value);
    }

    get numControls(): number {
      return this.$gameDevice.controls.length;
    }

    getControlAt(index: Value): Value {
      const control = this.$gameDevice.controls[s.rt.toInt(index)];
      if (!control) {
        throw s.rt.error("RangeError", 1506);
      }

      return control.object;
    }

    get sampleInterval(): number {
      return this.$gameDevice.interval;
    }

    set sampleInterval(value: Value) {
      const device = this.$gameDevice;
      requireEnabled(device);
      const interval = s.rt.toInt(value);
      if (interval < 0) {
        throw s.rt.error("RangeError", 1125, "", "");
      }

      device.interval = interval;
      device.schedule();
    }

    startCachingSamples(numSamples: Value, controls: Value): void {
      const device = this.$gameDevice;
      requireEnabled(device);
      const count = s.rt.toInt(numSamples);
      if (count <= 0) {
        throw s.rt.error("RangeError", 1125, "", "");
      }

      const ids: string[] = controls?.$a;
      if (!ids?.length) {
        throw s.rt.error("ArgumentError", 1508, "controls");
      }

      // AIR applies MAX_BUFFER_SIZE to the bytes of all sampled doubles.
      if (count * ids.length * Float64Array.BYTES_PER_ELEMENT > 32000) {
        throw s.rt.error("flash.errors::MemoryError", 2006);
      }

      const selected = ids.map((id) => {
        const control = device.controls.find((c) => c.id === id);
        if (!control) {
          throw s.rt.error("ArgumentError", 1508, "controls");
        }

        return control;
      });

      device.samples = new Samples(selected, count);
    }

    stopCachingSamples(): void {
      const device = this.$gameDevice;
      requireEnabled(device);
      device.samples = undefined;
    }

    getCachedSamples(data: Value, append: Value = false): number {
      const device = this.$gameDevice;
      requireEnabled(device);
      if (data == null) {
        throw s.rt.error("ArgumentError", 1508, "data");
      }

      if (!device.samples) {
        return 0;
      }

      const bytes = avm2.bytesOf(s.rt, data);
      if (!append) {
        bytes.clear();
      }

      return device.samples.drain(bytes);
    }
  }

  avm2.registerNativeClass(natives, "flash.ui::GameInput", GameInputNatives);
  avm2.registerNativeClass(natives, "flash.ui::GameInputControl", GameInputControlNatives);
  avm2.registerNativeClass(natives, "flash.ui::GameInputDevice", GameInputDeviceNatives);
  return natives;
}
