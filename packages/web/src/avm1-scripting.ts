// Page access to an ActionScript 1 or 2 movie. Lookups use the movie's
// original names, including custom variables and the _x and _y properties.
import type { Avm1, Container } from "@swf2es/player";
import {
  argument,
  frameListeners,
  type Handles,
  handle,
  unwrap,
  type Value,
} from "./script-handles.js";

export interface Avm1Clip {
  [name: string]: unknown;
  _x: number;
  _y: number;
  _name: string;
  _visible: boolean;
  _alpha: number;
  _rotation: number;
  readonly _currentframe: number;
  readonly _totalframes: number;
  play(): void;
  stop(): void;
  gotoAndPlay(frame: number | string): void;
  gotoAndStop(frame: number | string): void;
  createEmptyMovieClip(name: string, depth: number): Avm1Clip | undefined;
  removeMovieClip(): void;
}

export interface Avm1Movie {
  readonly root: Avm1Clip;
  /** After the movie's actions and timers, before drawing. */
  onFrame(listener: () => void): () => void;
  /** Throws: hooks are for ActionScript 3's classes (ScriptedMovie.hook). */
  hook(className: string, member: string, hook: (...args: never[]) => unknown): never;
}

function bindings(vm: Avm1, stage: Container) {
  return {
    vm,
    stage,
    targets: new WeakMap<object, object>(),
    handles: new WeakMap<object, object>(),
    inherited: null as Map<number, Handles & { members: ProxyHandler<object> }> | null,
  };
}

type Bindings = ReturnType<typeof bindings>;

function target(b: Bindings, receiver: object) {
  const raw = b.targets.get(receiver);
  if (!raw) {
    throw new TypeError("swf2es: expected a handle from this movie");
  }

  return raw;
}

export function avm1Controls(vm: Avm1, stage: Container): Avm1Movie {
  let live: Bindings | null = bindings(vm, stage);
  const frames = frameListeners(() => live?.vm.external);

  function active() {
    if (!live || live.vm.halted) {
      throw new Error("swf2es: this movie has been unloaded");
    }

    return live;
  }

  function caller(depth: number) {
    return (fn: object, receiver: object, args: unknown[]) => {
      const b = active();
      unwrap(b, args);
      return wrap(b.vm.external.invoke(target(b, fn), b.targets.get(receiver), args, depth));
    };
  }

  function wrap(value: Value, depth = 1): Value {
    if (value === null || typeof value !== "object") {
      return value;
    }

    const b = active();
    // A function can also be found on a nearer prototype under another
    // name, even while evaluating arguments to the first call.
    if (depth > 1) {
      b.inherited ??= new Map();
      let methods = b.inherited.get(depth);
      if (!methods) {
        methods = {
          targets: b.targets,
          handles: new WeakMap(),
          members: { ...members, apply: caller(depth) },
        };
        b.inherited.set(depth, methods);
      }

      return methods.handles.get(value) ?? handle(methods, value, true, methods.members);
    }

    return b.handles.get(value) ?? handle(b, value, b.vm.external.callable(value), members);
  }

  const members: ProxyHandler<object> = {
    defineProperty() {
      return false;
    },

    get(_target, key, receiver) {
      if (typeof key !== "string" || key === "then" || key === "toJSON") {
        return undefined;
      }

      const b = active();
      try {
        return b.vm.external.getMember(target(b, receiver), key, wrap);
      } finally {
        // addProperty and __resolve can change the stage on a read.
        if (b.stage.dirty || b.stage.descendantsDirty) {
          b.vm.external.hostCalls++;
        }
      }
    },

    set(_target, key, value, receiver) {
      if (typeof key !== "string" || key === "then" || key === "toJSON") {
        return false;
      }

      const b = active();
      b.vm.external.setMember(target(b, receiver), key, argument(b, value));
      return true;
    },

    apply: caller(1),
  };

  vm.fileLifetime.signal.addEventListener(
    "abort",
    () => {
      frames.clear();
      live = null;
    },
    { once: true },
  );

  return Object.freeze({
    root: wrap(vm.root.avm1) as Avm1Clip,
    onFrame: frames.onFrame,
    hook(): never {
      throw new TypeError("swf2es: AVM1 movies cannot be hooked");
    },
  });
}
