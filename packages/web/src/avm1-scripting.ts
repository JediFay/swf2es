// Page access to an ActionScript 1 or 2 movie. Lookups use the movie's
// original names, including custom variables and the _x and _y properties.
// ActionScript that calls the page (fn, on, hook) gives it handles too.
import type { Avm1, Avm1Type, Container } from "@swf2es/player";
import {
  argument,
  frameListeners,
  type Handles,
  handle,
  returned,
  unwrap,
  type Value,
} from "./script-handles.js";

/** An object of the movie by reference: an instance, a class, a package. Its members are the SWF's. */
export interface Avm1Object {
  [name: string]: unknown;
}

export interface Avm1Clip extends Avm1Object {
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
  /** Put a new clip of the symbol exported as `linkage` on stage, as `name`. */
  attachMovie(linkage: string, name: string, depth: number, init?: object): Avm1Clip | undefined;
  getNextHighestDepth(): number;
  removeMovieClip(): void;
}

/** `_global`: Flash's own objects and classes, and those the SWF defines there. */
export interface Avm1Global extends Avm1Object {
  readonly Key: Avm1Object & {
    isDown(code: number): boolean;
    getCode(): number;
    getAscii(): number;
  };
  readonly Mouse: Avm1Object;
  readonly Selection: Avm1Object;
  readonly Stage: Avm1Object & { width: number; height: number };
}

export type { Avm1Type };

/** One call of a hooked function, as a hook gets it. */
export interface Avm1Call<This = Avm1Clip> {
  /** ActionScript's `this`, or null for a call without one. */
  readonly self: This | null;
  /** The arguments, primitives or references: a copy, which original is not given unless passed. */
  // biome-ignore lint/suspicious/noExplicitAny: the arguments are the SWF's to choose.
  readonly args: any[];
  /**
   * Run the next hook, or the function itself after the last, with the
   * call's `this` and these arguments, primitives or references, and
   * return its result. An ActionScript exception it throws reaches the
   * hook as an Error, which thrown on is the same exception.
   */
  // biome-ignore lint/suspicious/noExplicitAny: as args'.
  original(...args: unknown[]): any;
}

export interface Avm1Movie {
  readonly root: Avm1Clip;
  /** `_global`, where ActionScript 2 keeps its classes and packages: `movie.global.game.Hero`. */
  readonly global: Avm1Global;
  /**
   * ActionScript's `this` in the page function it is calling, one made by
   * `fn` or a listener of `on`, the innermost where one is inside another:
   * for an arrow function, which has no `this` of its own. Null outside
   * one, and so after an `await`.
   */
  readonly self: Avm1Object | null;
  /**
   * `new` of a class by its name from `_global`, `"game.Hero"`, in the
   * SWF's case rule, or of a function by its reference, with these
   * arguments, primitives or references.
   */
  create<T extends object = Avm1Object>(constr: string | object, ...args: unknown[]): T;
  /**
   * A function of the movie that calls `fn` with its arguments, as
   * primitives or references, and its `this`, and returns its result: a
   * reference to pass or set wherever ActionScript takes a function. An
   * exception it throws is one ActionScript can catch, an Error with its
   * message; one nothing catches is reported to the page. A Promise it
   * returns, as an async function does, is undefined to ActionScript.
   * `This` is what its `this` is taken for.
   */
  // biome-ignore lint/suspicious/noExplicitAny: the arguments are the SWF's to choose, typed where they are declared.
  fn<This = Avm1Clip>(fn: (this: This, ...args: any[]) => unknown): (...args: unknown[]) => unknown;
  /**
   * Hear an event of `target` beside its own handler: `listener` is called
   * after `target[handler]`, if it has one, with the same `this` and
   * arguments, each time the player calls it. The SWF never sees it. A
   * clip listened to for a button event takes the pointer as one with the
   * handler. An error the listener throws is reported and the SWF goes on.
   * Returns a function that stops listening. `This` is what the
   * listener's `this` is taken for.
   */
  on<This = Avm1Clip>(
    target: object,
    handler: string,
    // biome-ignore lint/suspicious/noExplicitAny: as fn's.
    listener: (this: This, ...args: any[]) => void,
  ): () => void;
  /** After the movie's actions and timers, before drawing. */
  onFrame(listener: () => void): () => void;
  /**
   * Run `hook` in place of a function of the SWF's, every call from then
   * on, however it is made; it calls `call.original` to run the function,
   * and what it returns is the call's result. `target` is a clip or
   * another object, for the function it has or inherits as `member`; or a
   * class's prototype, or the class's name from `_global`, for all its
   * instances. An inherited function's hook runs for calls on the target
   * alone, its own one's also where the SWF calls that function alone or
   * through another object. `member` is a name, or "get hp" or
   * "set hp" for a property's getter or setter, with "static " before it
   * for a named class's own. The SWF sees the same function as before, and
   * a function it sets under the name later is hooked in its turn, as is a
   * named class made anew; a reference's hook stays on its object. Hooks
   * run in the order added, each one's original the next. The player's own
   * functions, such as gotoAndPlay, cannot be hooked. Returns a function
   * that removes this hook alone.
   */
  hook<This = Avm1Clip>(
    target: string,
    member: string,
    hook: (call: Avm1Call<This>) => unknown,
  ): () => void;
  hook<Target extends object>(
    target: Target,
    member: string,
    hook: (call: Avm1Call<Target>) => unknown,
  ): () => void;
  /**
   * What an object or a class has now, its own and what it inherits: which
   * are functions, their classes' names, and no getter called.
   */
  describe(value: object): Avm1Type;
  /**
   * The names of the functions the SWF put on `_global`, its classes among
   * them, and of the packages they are in: "game", "game.Hero".
   */
  getDefinitionNames(): string[];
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

type PageFunction = (...args: unknown[]) => unknown;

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
  // `movie.self`: the innermost page function's.
  let self: Avm1Object | null = null;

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

  // `run` called from ActionScript, given its `this` and arguments as handles.
  function within(
    receiver: Value,
    args: Value[],
    run: (inner: Value, given: unknown[]) => unknown,
  ): unknown {
    const outer = self;
    const given = args.map((arg) => wrap(arg));
    const inner = wrap(receiver);
    self = (inner ?? null) as Avm1Object | null;
    try {
      return run(inner, given);
    } finally {
      self = outer;
    }
  }

  const enter = (fn: PageFunction, receiver: Value, args: Value[]) =>
    within(receiver, args, (inner, given) => Reflect.apply(fn, inner, given));

  // What the VM keeps of a page function, and what the page keeps of its
  // subscription, reach the movie through `live` alone, never through `b`.
  function called(fn: PageFunction) {
    return (receiver: Value, args: Value[]): Value => {
      const b = live;
      if (!b || b.vm.halted) {
        return undefined;
      }

      try {
        return returned(b, enter(fn, receiver, args), fn);
      } catch (error) {
        throw b.vm.external.exception(error, b.targets.get(error as object));
      }
    };
  }

  function heard(fn: PageFunction) {
    return (receiver: Value, args: Value[]): void => {
      const b = live;
      if (!b || b.vm.halted) {
        return;
      }

      try {
        enter(fn, receiver, args);
      } catch (error) {
        if (b.vm.external.stops(error)) {
          throw error;
        }

        reportError(error);
      }
    };
  }

  function hooked(hook: (call: Avm1Call<object>) => unknown) {
    return (receiver: Value, args: Value[], original: (args: Value[]) => Value): Value => {
      const b = live;
      if (!b) {
        return original(args);
      }

      try {
        const result = within(receiver, args, (inner, given) =>
          hook({
            self: (inner ?? null) as object | null,
            args: given,
            original(...next: unknown[]) {
              unwrap(active(), next);
              return wrap(original(next));
            },
          }),
        );
        return argument(b, result);
      } catch (error) {
        throw b.vm.external.exception(error, b.targets.get(error as object));
      }
    };
  }

  vm.external.report = (error) => reportError(error);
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
    global: wrap(vm.realm.global) as Avm1Global,
    get self() {
      return self;
    },
    create<T extends object>(constr: string | object, ...args: unknown[]): T {
      const b = active();
      unwrap(b, args);
      const named = typeof constr === "string";
      return wrap(b.vm.external.construct(named ? constr : target(b, constr), args)) as T;
    },
    fn(fn: PageFunction) {
      if (typeof fn !== "function") {
        throw new TypeError("swf2es: expected a function");
      }

      return wrap(active().vm.external.newFunction(called(fn))) as PageFunction;
    },
    on(object: object, handler: string, listener: PageFunction) {
      const b = active();
      const raw = target(b, object);
      if (typeof handler !== "string" || typeof listener !== "function") {
        throw new TypeError("swf2es: expected a handler's name and a listener");
      }

      return b.vm.external.listen(raw, handler, heard(listener));
    },
    onFrame: frames.onFrame,
    hook(on: string | object, member: string, hook: (call: Avm1Call<never>) => unknown) {
      const b = active();
      const raw = typeof on === "string" ? on : target(b, on);
      if (typeof member !== "string" || typeof hook !== "function") {
        throw new TypeError("swf2es: expected a function's name and a hook");
      }

      return b.vm.external.hook(raw, member, hooked(hook as (call: Avm1Call<object>) => unknown));
    },
    describe(value: object) {
      const b = active();
      return b.vm.external.describe(target(b, value));
    },
    getDefinitionNames() {
      return active().vm.external.definitions();
    },
  });
}
