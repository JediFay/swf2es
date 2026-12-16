// A page controls named display objects. Only positions and frame commands
// cross into AS3. In particular the page's functions stay on the host.
import { Container, type DisplayObject, type Scripting } from "@swf2es/player";

/** A display object in one load. A missing child is undefined by property
 * and null by getChildByName. Only MovieClips have a playhead. */
export type MovieObject = {
  readonly [child: string]: MovieObject | undefined;
} & {
  getChildByName(name: string): MovieObject | null;
  x: number;
  y: number;
  readonly currentFrame: number;
  readonly totalFrames: number;
  play(): void;
  stop(): void;
  gotoAndPlay(frame: number | string): void;
  gotoAndStop(frame: number | string): void;
};

export interface ScriptedMovie {
  readonly root: MovieObject;
  /** After each movie tick, before drawing. Returns a function that stops listening. */
  onFrame(listener: () => void): () => void;
}

type Listener = { call: (() => void) | null };

function bindings(s: Scripting) {
  const { rt } = s;
  return {
    s,
    targets: new WeakMap<Handle, DisplayObject>(),
    handles: new WeakMap<DisplayObject, MovieObject>(),
    clip: rt.classNamed("flash.display::MovieClip"),
    x: rt.publicName("x"),
    y: rt.publicName("y"),
    currentFrame: rt.publicName("currentFrame"),
    totalFrames: rt.publicName("totalFrames"),
    play: rt.publicName("play"),
    stop: rt.publicName("stop"),
    gotoAndPlay: rt.publicName("gotoAndPlay"),
    gotoAndStop: rt.publicName("gotoAndStop"),
  };
}

interface Handle {
  getChildByName(name: string): MovieObject | null;
}

const named: ProxyHandler<Handle> = {
  get(target, key, receiver) {
    if (key in target) {
      return Reflect.get(target, key, receiver);
    }

    // Promise resolution and JSON serialization probe even a leaf by name.
    if (typeof key !== "string" || key === "then" || key === "toJSON") {
      return undefined;
    }

    return receiver.getChildByName(key) ?? undefined;
  },
};

export function movieControls(s: Scripting, root: DisplayObject): ScriptedMovie {
  // A page may keep a handle or unsubscribe function indefinitely. Detach
  // both directions together so neither can keep an unloaded VM alive.
  let live: ReturnType<typeof bindings> | null = bindings(s);
  let listeners: Listener[] = [];

  function active() {
    if (!live || live.s.destroyed) {
      throw new Error("swf2es: this movie has been unloaded");
    }

    return live;
  }

  function handle(display: DisplayObject): MovieObject {
    const { targets, handles } = active();
    let result = handles.get(display);
    if (!result) {
      result = new Proxy(Object.freeze(new Controls()), named) as MovieObject;
      targets.set(result, display);
      handles.set(display, result);
    }

    return result;
  }

  function target(object: Handle): DisplayObject {
    const display = active().targets.get(object);
    if (!display) {
      throw new TypeError("swf2es: expected a display object of this movie");
    }

    return display;
  }

  function clip(object: Handle) {
    const d = target(object);
    const b = active();
    if (!b.s.rt.isInstance(d.object, b.clip)) {
      throw new TypeError("swf2es: only a MovieClip has a playhead");
    }

    return d.object;
  }

  function read(object: Handle, key: "x" | "y" | "currentFrame" | "totalFrames"): number {
    const b = active();
    const o = key === "x" || key === "y" ? target(object).object : clip(object);
    try {
      return b.s.rt.getProperty(o, b[key]);
    } finally {
      // An overridden getter can move an object. Polling a native getter
      // on a settled stage should not request a draw.
      if (b.s.stage?.dirty || b.s.stage?.descendantsDirty) {
        b.s.hostCalls++;
      }
    }
  }

  function move(object: Handle, axis: "x" | "y", value: number) {
    const d = target(object);
    if (!Number.isFinite(value)) {
      throw new TypeError("swf2es: expected a finite coordinate");
    }

    const b = active();
    b.s.hostCalls++;
    b.s.rt.setProperty(d.object, b[axis], value);
  }

  function jump(object: Handle, method: "gotoAndPlay" | "gotoAndStop", frame: number | string) {
    const o = clip(object);
    if (typeof frame !== "string" && !Number.isInteger(frame)) {
      throw new TypeError("swf2es: expected a frame number or label");
    }

    const b = active();
    b.s.hostCalls++;
    b.s.rt.callProperty(o, b[method], frame);
  }

  class Controls {
    getChildByName(name: string): MovieObject | null {
      const d = target(this);
      if (typeof name !== "string") {
        throw new TypeError("swf2es: expected a child name");
      }

      // Resolve the current child, even if a frame replaced one with the
      // same name. Don't run arbitrary AS3 getters for JavaScript keys.
      if (d instanceof Container) {
        for (let i = 0; i < d.children.length; i++) {
          const child = d.children[i];
          if (child.name === name) {
            return child.object ? handle(child) : null;
          }
        }
      }

      return null;
    }

    get x(): number {
      return read(this, "x");
    }

    set x(value: number) {
      move(this, "x", value);
    }

    get y(): number {
      return read(this, "y");
    }

    set y(value: number) {
      move(this, "y", value);
    }

    get currentFrame(): number {
      return read(this, "currentFrame");
    }

    get totalFrames(): number {
      return read(this, "totalFrames");
    }

    play(): void {
      const b = active();
      b.s.hostCalls++;
      b.s.rt.callProperty(clip(this), b.play);
    }

    stop(): void {
      const b = active();
      b.s.hostCalls++;
      b.s.rt.callProperty(clip(this), b.stop);
    }

    gotoAndPlay(frame: number | string): void {
      jump(this, "gotoAndPlay", frame);
    }

    gotoAndStop(frame: number | string): void {
      jump(this, "gotoAndStop", frame);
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
    root: handle(root),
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
