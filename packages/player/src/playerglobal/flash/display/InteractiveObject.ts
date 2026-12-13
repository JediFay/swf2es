// flash.display.InteractiveObject: what it keeps about input, kept as
// fields with Flash's defaults until input reaches the player.
import { avm2 } from "@swf2es/runtime";
import { pickWork } from "../../../display/display.js";
import { tabEnabledDefault } from "../../../input/keyboard.js";
import type { Scripting } from "../../../scripting.js";
import { displayOf } from "./DisplayObject.js";

type Value = avm2.Value;

/**
 * `v` as an instance of the class `qualified` names, as Flash coerces a
 * native's argument to its declared type: null for null and undefined,
 * TypeError #1034 for anything else that is not one.
 */
export function coerceArgument(s: Scripting, v: Value, qualified: string): Value {
  if (v === null || v === undefined) {
    return null;
  }

  return coerceInstance(s, v, s.rt.classNamed(qualified));
}

/** The same check for a non-null argument and an already resolved class. */
export function coerceInstance(s: Scripting, v: Value, cls: avm2.AsObject): Value {
  if (s.rt.isInstance(v, cls)) {
    return v;
  }

  const error = s.rt.error("TypeError", 1034, s.rt.describe(v), cls.$it.errorName);
  if (s.rt.debugger) {
    Object.defineProperty(error, "$omitNativeEntry", { value: true });
  }

  throw error;
}

export function interactiveObjectNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class InteractiveObjectNatives {
    declare $tabEnabled: boolean | undefined;
    declare $tabIndex: number | undefined;
    declare $focusRect: Value;
    declare $mouseEnabled: boolean | undefined;
    declare $doubleClickEnabled: boolean | undefined;
    declare $accessibility: Value;
    declare $softKeyboardArea: Value;
    declare $needsSoftKeyboard: boolean | undefined;
    declare $contextMenu: Value;

    get tabEnabled(): boolean {
      return this.$tabEnabled ?? tabEnabledDefault(displayOf(this as unknown as avm2.AsObject));
    }

    set tabEnabled(v: Value) {
      this.$tabEnabled = !!v;
    }

    get tabIndex(): number {
      return this.$tabIndex ?? -1;
    }

    set tabIndex(v: Value) {
      this.$tabIndex = Number(v) | 0;
    }

    get focusRect(): Value {
      return this.$focusRect ?? null;
    }

    set focusRect(v: Value) {
      this.$focusRect = v;
    }

    get mouseEnabled(): boolean {
      return this.$mouseEnabled ?? true;
    }

    set mouseEnabled(v: Value) {
      this.$mouseEnabled = !!v;
      pickWork.changes++;
    }

    get doubleClickEnabled(): boolean {
      return this.$doubleClickEnabled ?? false;
    }

    set doubleClickEnabled(v: Value) {
      this.$doubleClickEnabled = !!v;
    }

    get accessibilityImplementation(): Value {
      return this.$accessibility ?? null;
    }

    set accessibilityImplementation(v: Value) {
      this.$accessibility = v;
    }

    get softKeyboardInputAreaOfInterest(): Value {
      return this.$softKeyboardArea ?? null;
    }

    set softKeyboardInputAreaOfInterest(v: Value) {
      this.$softKeyboardArea = v;
    }

    get needsSoftKeyboard(): boolean {
      return this.$needsSoftKeyboard ?? false;
    }

    set needsSoftKeyboard(v: Value) {
      this.$needsSoftKeyboard = !!v;
    }

    /** Read when the host opens the SWF's context menu. */
    get contextMenu(): Value {
      return this.$contextMenu ?? null;
    }

    set contextMenu(v: Value) {
      this.$contextMenu = coerceArgument(s, v, "flash.display::NativeMenu");
    }

    requestSoftKeyboard(): boolean {
      return false;
    }
  }

  avm2.registerNativeClass(natives, "flash.display::InteractiveObject", InteractiveObjectNatives);
  return natives;
}
