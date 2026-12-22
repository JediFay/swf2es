// Page access to one AS3 movie. Objects cross the boundary by handle.

import { Container, type DisplayObject, MovieClip, type Scripting } from "@swf2es/player";
import {
  argument,
  frameListeners,
  handle,
  returned,
  unwrap,
  type Value,
} from "./script-handles.js";

/** A display object in one load. A missing child is undefined by property
 * and null by getChildByName. Only MovieClips have a playhead. */
export type MovieObject = {
  readonly [child: string]: MovieObject | undefined;
} & {
  getChildByName(name: string): MovieObject | null;
  addChild<T extends object>(child: T): T;
  removeChild<T extends object>(child: T): T;
  name: string;
  visible: boolean;
  alpha: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  x: number;
  y: number;
  readonly currentFrame: number;
  readonly totalFrames: number;
  play(): void;
  stop(): void;
  gotoAndPlay(frame: number | string): void;
  gotoAndStop(frame: number | string): void;
};

/** A detached snapshot of a movie object's public declarations. */
export type MovieType = ReturnType<Scripting["rt"]["describeType"]>;

/** A live flash.events.Event in this load. */
export interface MovieEvent {
  readonly type: string;
  readonly target: object | null;
  readonly currentTarget: object | null;
  readonly eventPhase: number;
  readonly bubbles: boolean;
  readonly cancelable: boolean;
  preventDefault(): void;
  isDefaultPrevented(): boolean;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

/** One call of a hooked method, as a hook gets it. */
export interface MethodCall {
  /** The receiver, or null for a static method. */
  readonly self: MovieObject | null;
  /** The arguments, primitives or handles: a copy, which original is not given unless passed. */
  readonly args: unknown[];
  /**
   * Run the next hook, or the method itself after the last, with these
   * arguments, primitives or handles, and return its result. An
   * ActionScript exception it throws reaches the hook as an Error, which
   * thrown again from the hook is the same exception in ActionScript.
   */
  original(...args: unknown[]): unknown;
}

/**
 * A member in a namespace other than public: the namespace's URI, and its
 * local name with "static ", "get " or "set " before it as in a string.
 */
export interface QualifiedMember {
  namespace: string;
  name: string;
}

export interface ScriptedMovie {
  readonly root: MovieObject;
  /** The main application domain's own definition names, without initializing them. */
  getDefinitionNames(): string[];
  /** Inspect a handle from this movie without running its getters. */
  describe(value: object): MovieType;
  /** Construct a class from the main movie's application domain. */
  create<T = MovieObject>(name: string, ...args: unknown[]): T;
  /** Read and call the public static members of a class. */
  getClass<T extends object = object>(name: string): T;
  /** Listen on an AS3 event dispatcher. Call the returned function to unsubscribe. */
  on<E extends MovieEvent = MovieEvent>(
    dispatcher: object,
    type: string,
    listener: (event: E) => void,
  ): () => void;
  /** After each movie tick, before drawing. Returns a function that stops listening. */
  onFrame(listener: () => void): () => void;
  /**
   * Run `hook` in place of a class's own method, getter or setter, every
   * call from then on, however it is made; it calls `call.original` to run
   * the method, and what it returns is the method's result, converted to
   * its return type. `member` is a public name, `"move"`, `"get score"`,
   * `"set score"`, with `"static "` before it for the class's own, or a
   * QualifiedMember for another namespace. Hooks on one method run in the
   * order added, each one's original the next. A subclass's override runs
   * in place of the hook, which runs only if it calls super; a method
   * closure taken before keeps the method. Natives cannot be hooked.
   * Returns a function that removes this hook alone.
   */
  hook(
    className: string,
    member: string | QualifiedMember,
    hook: (call: MethodCall) => unknown,
  ): () => void;
  /**
   * A Function of the movie that calls `fn` with its arguments, as
   * primitives or handles, and returns its result: a handle to pass
   * wherever ActionScript takes a function, such as addEventListener.
   * An exception it throws is an ActionScript Error with its message, and
   * a Promise it returns, as an async function does, undefined.
   */
  fn(fn: (...args: never[]) => unknown): (...args: unknown[]) => unknown;
}

interface Subscription {
  dispatcher: Target;
  type: string;
  handler: object;
  call: ((event: MovieEvent) => void) | null;
}
type PublicName = ReturnType<Scripting["rt"]["userName"]>;

/** A stack overflow's message, as the runtime's caught (errors.ts) tells it. */
const STACK_OVERFLOW = /call stack/;

/** A member's name as hook takes it: "static " for the class's own, then "get " or "set " for an accessor. */
const MEMBER = /^(static )?(?:(get|set) )?([^\s]+)$/;

// The VM links display objects to their ActionScript counterparts. All
// handles are keyed by AS3 identity, even when reached by instance name.
interface Target {
  readonly $display?: DisplayObject;
}

function eventBindings({ rt }: Scripting) {
  const dispatcher = rt.classNamed("flash.events::IEventDispatcher");
  return {
    dispatcher,
    event: rt.classNamed("flash.events::Event"),
    add: rt.interfaceMethod(dispatcher, "addEventListener"),
    remove: rt.interfaceMethod(dispatcher, "removeEventListener"),
    subscriptions: new WeakMap<object, Subscription>(),
  };
}

function bindings(s: Scripting) {
  const { rt } = s;
  return {
    s,
    targets: new WeakMap<object, Target>(),
    handles: new WeakMap<object, object>(),
    names: new Map<string, PublicName>(),
    jumps: new WeakSet<object>(),
    /** Each hook's removal, by the key its page function holds. */
    hooks: new Map<object, () => void>(),
    /** The ActionScript exception each Error the page was given stands for. */
    thrown: new WeakMap<object, unknown>(),
    events: null as ReturnType<typeof eventBindings> | null,
    domain: s.code.applicationDomainOf(s.mainDomain),
    getDefinition: rt.publicName("getDefinition"),
    classType: rt.classNamed("Class"),
    x: rt.userName("x"),
    y: rt.userName("y"),
  };
}

type Bindings = ReturnType<typeof bindings>;

function publicName(b: Bindings, key: string): PublicName {
  let name = b.names.get(key);
  if (!name) {
    // A page walking a large Array can ask once for each index.
    if (b.names.size >= 128) {
      b.names.clear();
    }

    name = b.s.rt.userName(key);
    b.names.set(key, name);
  }

  return name;
}

function changed(b: Bindings): void {
  // A getter or class initializer can change the stage between movie
  // ticks. Polling a native getter on a settled stage needs no draw.
  if (b.s.stage?.dirty || b.s.stage?.descendantsDirty) {
    b.s.hostCalls++;
  }
}

function scriptError(b: Bindings, error: unknown): Error {
  const carried = carry(b, error);
  // A hook or page function that throws it again throws what the movie
  // threw: its AS3 value, or the runtime's own error as it is, which a
  // catch in the movie turns into what it stands for (a stack overflow's
  // 1023, an unsupported feature's IllegalOperationError) or lets through.
  b.thrown.set(carried, error);

  return carried;
}

function carry(b: Bindings, error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  // An AS3 exception can itself be a reference into the VM.
  try {
    return new Error(b.s.rt.toString(error));
  } catch {
    return new Error("swf2es: ActionScript threw an exception");
  }
}

export function movieControls(s: Scripting, root: DisplayObject): ScriptedMovie {
  // A page may keep a handle or unsubscribe function indefinitely. Detach
  // both directions together so neither can keep an unloaded VM alive.
  let live: Bindings | null = bindings(s);
  const frames = frameListeners(() => live?.s);

  function active(): Bindings {
    if (!live || live.s.destroyed) {
      throw new Error("swf2es: this movie has been unloaded");
    }

    return live;
  }

  function target(object: object): Target {
    const value = active().targets.get(object);
    if (!value) {
      throw new TypeError("swf2es: expected a handle from this movie");
    }

    return value;
  }

  function wrap(value: unknown, jump = false): unknown {
    if (value === null || typeof value !== "object") {
      return value;
    }

    const b = active();
    // A public field may have returned this same bound method first.
    if (jump) {
      b.jumps.add(value);
    }

    const known = b.handles.get(value);
    if (known) {
      return known;
    }

    const rt = b.s.rt;
    if (rt.isPrimitive(value)) {
      return rt.toNumber(value);
    }

    const raw = value as Target;
    return handle(b, raw, rt.typeOf(raw) === "function", members);
  }

  function child(d: DisplayObject | undefined, name: string): MovieObject | null {
    if (d instanceof Container) {
      for (let i = 0; i < d.children.length; i++) {
        const c = d.children[i];
        if (c.name === name) {
          return c.object ? (wrap(c.object) as MovieObject) : null;
        }
      }
    }

    return null;
  }

  function getChildByName(this: object, name: string) {
    if (typeof name !== "string") {
      throw new TypeError("swf2es: expected a child name");
    }

    return child(target(this).$display, name);
  }

  const members: ProxyHandler<object> = {
    defineProperty() {
      return false;
    },

    apply(fn, receiver, args) {
      const b = active();
      const f = target(fn);
      if (b.jumps.has(f) && typeof args[0] !== "string" && !Number.isInteger(args[0])) {
        throw new TypeError("swf2es: expected a frame number or label");
      }

      const self = b.targets.get(receiver) ?? null;
      unwrap(b, args);
      b.s.hostCalls++;
      try {
        return wrap(b.s.rt.callValue(f, self, args, null));
      } catch (error) {
        throw scriptError(b, error);
      }
    },

    get(_target, key, receiver) {
      // Promise resolution and JSON serialization probe these names.
      if (typeof key !== "string" || key === "then" || key === "toJSON") {
        return undefined;
      }

      const b = active();
      const o = target(receiver);
      const rt = b.s.rt;
      try {
        if (o.$display) {
          if (key === "getChildByName") {
            return getChildByName;
          }

          // Every display object has numeric coordinates. Skip the
          // existence check and name lookup for a page's per-frame moves.
          if (key === "x" || key === "y") {
            return rt.getProperty(o, b[key]);
          }
        }

        const name = publicName(b, key);
        // A Proxy's hasProperty can run different code from getProperty,
        // even unloading the movie. Ask hooked objects for the value once.
        if (rt.traitsOf(o).properties === null && !rt.hasProperty(o, name)) {
          return child(o.$display, key) ?? undefined;
        }

        const jump =
          (key === "gotoAndPlay" || key === "gotoAndStop") && o.$display instanceof MovieClip;
        return wrap(rt.getProperty(o, name), jump);
      } catch (error) {
        throw scriptError(b, error);
      } finally {
        changed(b);
      }
    },

    set(_target, key, value, receiver) {
      if (typeof key !== "string" || key === "then" || key === "toJSON") {
        return false;
      }

      const b = active();
      const o = target(receiver);
      const coordinate = o.$display && (key === "x" || key === "y");
      if (coordinate && !Number.isFinite(value)) {
        throw new TypeError("swf2es: expected a finite coordinate");
      }

      const v = argument(b, value);
      b.s.hostCalls++;
      try {
        b.s.rt.setProperty(o, coordinate ? b[key] : publicName(b, key), v);
        return true;
      } catch (error) {
        throw scriptError(b, error);
      }
    },
  };

  function lookup(name: string) {
    const b = active();
    if (typeof name !== "string") {
      throw new TypeError("swf2es: expected a class name");
    }

    try {
      // Use the movie's own ApplicationDomain for package names, Vectors
      // and the API version visible to this SWF.
      const cls = b.s.rt.callProperty(b.domain, b.getDefinition, name);
      if (!b.s.rt.isInstance(cls, b.classType)) {
        throw new TypeError("swf2es: expected an ActionScript class");
      }

      return cls;
    } catch (error) {
      throw scriptError(b, error);
    } finally {
      changed(b);
    }
  }

  // Both the AS3 listener and the page's unsubscribe function hold just
  // the key. An orphaned dispatcher can be collected, and dropping live
  // releases every callback even if the page keeps the unsubscribe function.
  function deliver(key: object, event: unknown) {
    const b = live;
    const events = b?.events;
    const fn = events?.subscriptions.get(key)?.call;
    if (!b || !events || !fn) {
      return;
    }

    try {
      // An AS3 override can call its listener with arbitrary arguments.
      if (b.s.rt.isInstance(event, events.event)) {
        fn(wrap(event) as MovieEvent);
      }
    } catch (error) {
      reportError(error);
    }
  }

  function unsubscribe(key: object) {
    const b = live;
    const events = b?.events;
    const sub = events?.subscriptions.get(key);
    if (!b || !events || !sub) {
      return;
    }

    // A dispatch may already have copied the listeners. Silence this one
    // before calling a possibly overridden removeEventListener.
    sub.call = null;
    events.subscriptions.delete(key);
    b.s.hostCalls++;
    try {
      b.s.rt.callProperty(sub.dispatcher, events.remove, sub.type, sub.handler);
    } catch (error) {
      // The override might have thrown before removing the AS3 listener.
      // Keep just enough to retry, without reviving the page callback.
      events.subscriptions.set(key, sub);
      throw scriptError(b, error);
    }
  }

  // What a page's hook or function throws, as ActionScript throws it: an
  // exception from the movie again as it was, a handle's object or a
  // primitive as it is, and anything else as an Error with its message.
  function rethrown(b: Bindings, error: unknown): unknown {
    if (typeof error !== "object" && typeof error !== "function") {
      return typeof error === "symbol" || typeof error === "bigint"
        ? fault(b, String(error))
        : error;
    }

    if (error === null) {
      return error;
    }

    if (b.thrown.has(error)) {
      return b.thrown.get(error);
    }

    // The stack ran out in the page's own frames, under the movie's.
    if (error instanceof RangeError && STACK_OVERFLOW.test(error.message)) {
      return error;
    }

    const target = b.targets.get(error);
    if (target) {
      return target;
    }

    return fault(b, error instanceof Error ? error.message : String(error));
  }

  function fault(b: Bindings, message: string): unknown {
    const rt = b.s.rt;
    return rt.constructWith(rt.builtinClass("Error"), [message]);
  }

  // A page function called from ActionScript, its arguments as handles and
  // its result back as a value of the movie.
  function enter(fn: (...args: never[]) => unknown, args: unknown[]): Value {
    const b = live;
    if (!b || b.s.destroyed) {
      return undefined;
    }

    try {
      for (let i = 0; i < args.length; i++) {
        args[i] = wrap(args[i]);
      }

      return returned(b, (fn as (...args: unknown[]) => unknown)(...args), fn);
    } catch (error) {
      throw rethrown(b, error);
    }
  }

  function runHook(
    hook: (call: MethodCall) => unknown,
    isStatic: boolean,
    self: Value,
    args: Value[],
    proceed: (args: Value[]) => Value,
  ): Value {
    const b = live;
    if (!b || b.s.destroyed) {
      return proceed(args);
    }

    try {
      return argument(
        b,
        hook({
          self: isStatic ? null : (wrap(self) as MovieObject),
          args: args.map((a) => wrap(a)),
          original(...next: unknown[]) {
            const now = active();
            unwrap(now, next);
            try {
              return wrap(proceed(next));
            } catch (error) {
              throw scriptError(now, error);
            }
          },
        }),
      );
    } catch (error) {
      throw rethrown(b, error);
    }
  }

  // The page's removal holds just the key, as an unsubscribe function does.
  function unhook(key: object) {
    const remove = live?.hooks.get(key);
    if (remove) {
      live?.hooks.delete(key);
      remove();
    }
  }

  // The host can also destroy the underlying Player directly.
  s.lifetime.addEventListener(
    "abort",
    () => {
      frames.clear();
      // The prototypes keep no page function past the movie.
      for (const remove of live?.hooks.values() ?? []) {
        remove();
      }

      live = null;
    },
    { once: true },
  );

  return Object.freeze({
    root: wrap(root.object) as MovieObject,
    getDefinitionNames() {
      const { s } = active();
      return s.rt.definitionNames(s.mainDomain);
    },
    describe(value: object) {
      return active().s.rt.describeType(target(value));
    },
    getClass<T extends object>(name: string): T {
      return wrap(lookup(name)) as T;
    },
    create<T>(name: string, ...args: unknown[]): T {
      const b = active();
      unwrap(b, args);
      const cls = lookup(name);
      // A lazy class initializer can call out to a page that unloads it.
      active();
      b.s.hostCalls++;
      try {
        return wrap(b.s.rt.constructWith(cls, args)) as T;
      } catch (error) {
        throw scriptError(b, error);
      }
    },
    on<E extends MovieEvent>(dispatcher: object, type: string, fn: (event: E) => void) {
      const b = active();
      const o = target(dispatcher);
      const rt = b.s.rt;
      if (typeof type !== "string" || typeof fn !== "function") {
        throw new TypeError("swf2es: expected an event type and a listener");
      }

      b.events ??= eventBindings(b.s);
      const events = b.events;
      if (!rt.isInstance(o, events.dispatcher)) {
        throw new TypeError("swf2es: expected an ActionScript event dispatcher");
      }

      const key = {};
      const handler = rt.newFunctionObject((event: unknown) => deliver(key, event), null);
      events.subscriptions.set(key, {
        dispatcher: o,
        type,
        handler,
        call: fn as Subscription["call"],
      });
      b.s.hostCalls++;
      try {
        rt.callProperty(o, events.add, type, handler);
        active();
      } catch (error) {
        try {
          unsubscribe(key);
        } catch {
          // Report the original error even if the override refuses cleanup.
          events.subscriptions.delete(key);
        }

        throw scriptError(b, error);
      }

      return () => unsubscribe(key);
    },
    onFrame: frames.onFrame,
    hook(className: string, member: string | QualifiedMember, fn: (call: MethodCall) => unknown) {
      const b = active();
      if (typeof fn !== "function") {
        throw new TypeError("swf2es: expected a hook function");
      }

      const name = typeof member === "string" ? member : member?.name;
      const uri = typeof member === "string" ? null : member?.namespace;
      const parts = typeof name === "string" ? MEMBER.exec(name) : null;
      if (!parts || (uri !== null && typeof uri !== "string")) {
        throw new TypeError('swf2es: expected a member such as "move", "get x" or "static set y"');
      }

      const cls = lookup(className);
      const isStatic = parts[1] !== undefined;
      const kind = (parts[2] ?? "method") as "method" | "get" | "set";
      let remove: () => void;
      try {
        remove = b.s.rt.hookMethod(
          cls as object,
          { static: isStatic, kind, name: parts[3], uri },
          (self, args, proceed) => runHook(fn, isStatic, self, args, proceed),
        );
      } catch (error) {
        throw scriptError(b, error);
      }

      const key = {};
      b.hooks.set(key, remove);
      return () => unhook(key);
    },
    fn(fn: (...args: never[]) => unknown) {
      const b = active();
      if (typeof fn !== "function") {
        throw new TypeError("swf2es: expected a function");
      }

      const f = b.s.rt.newFunctionObject((...args: unknown[]) => enter(fn, args), null);
      // Function.length is the page function's.
      f.$length = fn.length;
      return wrap(f) as (...args: unknown[]) => unknown;
    },
  });
}
