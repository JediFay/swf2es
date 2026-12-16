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
  /** After each movie tick, before drawing. Returns a function that stops listening. */
  onFrame(listener: () => void): () => void;
}

type Listener = { call: (() => void) | null };
type PublicName = ReturnType<Scripting["rt"]["userName"]>;

// The VM links display objects to their ActionScript counterparts. All
// handles are keyed by AS3 identity, even when reached by instance name.
interface Target {
  readonly $display?: DisplayObject;
}

// All state lives in the weak maps. A frozen empty target keeps the
// page from defining properties that shadow the AS3 object's members.
const shell: object = Object.freeze(Object.create(null));

function bindings(s: Scripting) {
  const { rt } = s;
  return {
    s,
    targets: new WeakMap<object, Target>(),
    handles: new WeakMap<object, object>(),
    names: new Map<string, PublicName>(),
    jumps: new WeakSet<object>(),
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
