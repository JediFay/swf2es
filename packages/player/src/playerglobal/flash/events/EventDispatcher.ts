// flash.events.EventDispatcher: listeners by type on the object itself,
// which the player's dispatch (scripting/events.ts) calls along a display
// object's parent chain. The player broadcasts its frame and activation
// events through it.
import { avm2 } from "@swf2es/runtime";
import { orphanGains } from "../../../display/display.js";
import { gameInputs } from "../../../input/gamepad.js";
import { microphoneStates } from "../../../media/microphone.js";
import {
  ACTIVATION,
  BROADCAST,
  dispatchEvent,
  displayOf,
  handlerOf,
  holdsTarget,
  type Listener,
  listenersChanged,
  listens,
} from "../../../scripting/events.js";
import type { Scripting } from "../../../scripting.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

function listeners(o: AsObject): Map<string, Listener[]> {
  if (!o.$listeners) {
    o.$listeners = new Map<string, Listener[]>();
  }

  return o.$listeners;
}

/** An event type, declared String: refused as null, as Flash refuses it. */
function eventType(s: Scripting, type: Value): string {
  if (type === null || type === undefined) {
    throw s.rt.error("TypeError", 2007, "type");
  }

  return type as string;
}

/** `list` without its weak listeners whose function was collected, so that a long-lived dispatcher's stays bounded. */
function dropCollected(list: Listener[]): Listener[] {
  return list.some((l) => handlerOf(l) === undefined)
    ? list.filter((l) => handlerOf(l) !== undefined)
    : list;
}

/**
 * `fn` added to `o`'s listeners for `type`, as EventDispatcher.addEventListener adds it; whether it
 * was new. A weak listener (`useWeakReference`) does not keep `fn` alive, nor a display object a
 * frame's broadcast reaches.
 */
export function addListener(
  s: Scripting,
  o: AsObject,
  type: Value,
  fn: Value,
  useCapture: Value,
  priority: Value,
  useWeakReference: Value = false,
): boolean {
  const key = eventType(s, type);
  if (typeof fn !== "object" && typeof fn !== "function") {
    return false;
  }

  const list = dropCollected(listeners(o).get(key) ?? []);
  const capture = !!useCapture;
  // Added again, strong or weak, at any priority, a listener stays as it was first added, as
  // Flash keeps it.
  if (list.some((l) => handlerOf(l) === fn && l.capture === capture)) {
    return false;
  }

  const weak = !!useWeakReference && fn !== null;
  const listener: Listener = {
    fn: weak ? null : fn,
    capture,
    priority: Number(priority) | 0,
    weak: weak ? new WeakRef(fn as object) : undefined,
  };
  // Higher priority first; the same priority in the order added.
  let at = list.length;
  while (at > 0 && list[at - 1].priority < listener.priority) {
    at--;
  }

  list.splice(at, 0, listener);
  listeners(o).set(key, list);
  // A display object listening for a frame event is broadcast to, wherever it is; any
  // dispatcher listening for activation is, held weakly.
  if (BROADCAST.has(key) && o.$display) {
    s.broadcastTargets(key).add(o, holdsTarget(list));
    orphanGains(o.$display);
  } else if (ACTIVATION.has(key)) {
    s.activationTargets(key).add(o);
  }

  if (key === "sampleData") {
    microphoneStates.get(o)?.sync();
  } else if (
    (key === "deviceAdded" || key === "deviceRemoved") &&
    o.$traits?.name === "flash.ui::GameInput"
  ) {
    gameInputs(s).listen(o);
  }

  return true;
}

/** `fn` taken from `o`'s listeners for `type`, as EventDispatcher.removeEventListener takes it. */
export function removeListener(
  s: Scripting,
  o: AsObject,
  type: Value,
  fn: Value,
  useCapture: Value,
): void {
  const key = eventType(s, type);
  const list = o.$listeners?.get(key);
  const at =
    list?.findIndex((l: Listener) => handlerOf(l) === fn && l.capture === !!useCapture) ?? -1;
  if (list && at >= 0) {
    list.splice(at, 1);
    listenersChanged(s, o, key);
    if (key === "sampleData") {
      microphoneStates.get(o)?.sync();
    }
  }
}

export function eventDispatcherNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  const typeOf = (type: Value) => eventType(s, type);

  class EventDispatcherNatives {
    /** The IEventDispatcher a composed dispatcher stands in for, as events' target. */
    declare $target: Value;
    declare $listeners: Map<string, Listener[]> | null | undefined;
    declare $display: AsObject | undefined;

    "flash.events:EventDispatcher::ctor"(target: Value): void {
      this.$target = target ?? null;
    }

    addEventListener(
      type: Value,
      fn: Value,
      useCapture: Value,
      priority: Value,
      useWeakReference: Value,
    ): void {
      addListener(s, this, type, fn, useCapture, priority, useWeakReference);
    }

    removeEventListener(type: Value, fn: Value, useCapture: Value): void {
      removeListener(s, this, type, fn, useCapture);
    }

    hasEventListener(type: Value): boolean {
      return listens(this, typeOf(type));
    }

    willTrigger(type: Value): boolean {
      const key = typeOf(type);
      for (let o: AsObject | null = this; o; o = displayOf(o)?.parent?.object ?? null) {
        if (listens(o, key)) {
          return true;
        }
      }

      return false;
    }

    "flash.events:EventDispatcher::dispatchEventFunction"(event: Value): boolean {
      return dispatchEvent(s, this, event);
    }
  }

  avm2.registerNativeClass(natives, "flash.events::EventDispatcher", EventDispatcherNatives);
  return natives;
}
