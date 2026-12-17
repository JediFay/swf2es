// Page access to one AS3 movie. Objects cross the boundary by handle.
import { Container, type DisplayObject, MovieClip, type Scripting } from "@swf2es/player";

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
}

type Listener = { call: (() => void) | null };
interface Subscription {
  dispatcher: Target;
  type: string;
  handler: object;
  call: ((event: MovieEvent) => void) | null;
}
type PublicName = ReturnType<Scripting["rt"]["userName"]>;

// The VM links display objects to their ActionScript counterparts. All
// handles are keyed by AS3 identity, even when reached by instance name.
interface Target {
  readonly $display?: DisplayObject;
}

// All state lives in the weak maps. A frozen empty target keeps the
// page from defining properties that shadow the AS3 object's members.
const shell: object = Object.freeze(Object.create(null));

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

function argument(b: Bindings, value: unknown): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  const target = b.targets.get(value as object);
  if (!target) {
    throw new TypeError("swf2es: expected a primitive or a handle from this movie");
  }

  return target;
}

// Reuse the rest parameter array. In particular, never put a page's own
// functions or objects into ActionScript slots or constructor arguments.
function unwrap(b: Bindings, args: unknown[]): void {
  for (let i = 0; i < args.length; i++) {
    args[i] = argument(b, args[i]);
  }
}

export function movieControls(s: Scripting, root: DisplayObject): ScriptedMovie {
  // A page may keep a handle or unsubscribe function indefinitely. Detach
  // both directions together so neither can keep an unloaded VM alive.
  let live: Bindings | null = bindings(s);
  let listeners: Listener[] = [];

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
    let handle: object;
    if (rt.typeOf(raw) === "function") {
      // Each callable needs a target of its own for the apply trap.
      // Keep the receiver inside AS3, where bound methods remember it.
      const fn = () => {};
      b.targets.set(fn, raw);
      handle = new Proxy(fn, members);
    } else {
      handle = new Proxy(shell, members);
    }

    b.targets.set(handle, raw);
    b.handles.set(raw, handle);
    return handle;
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

  function notify() {
    // Replace the list on subscription changes only. A listener added
    // mid-frame waits for the next one, a removed one stops immediately.
    const batch = listeners;
    for (let i = 0; i < batch.length; i++) {
      const fn = batch[i].call;
      try {
        fn?.();
      } catch (error) {
        reportError(error);
      }
    }
  }

  // The host can also destroy the underlying Player directly.
  s.lifetime.addEventListener(
    "abort",
    () => {
      if (live) {
        live.s.afterFrame = null;
        live = null;
      }

      for (const listener of listeners) {
        listener.call = null;
      }
      listeners = [];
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
    onFrame(fn: () => void) {
      const b = active();
      if (typeof fn !== "function") {
        throw new TypeError("swf2es: expected a frame listener");
      }

      const listener: Listener = { call: fn };
      listeners = [...listeners, listener];
      b.s.afterFrame = notify;

      return () => {
        if (listener.call) {
          listener.call = null;
          listeners = listeners.filter((entry) => entry !== listener);
          if (!listeners.length && live) {
            live.s.afterFrame = null;
          }
        }
      };
    },
  });
}
