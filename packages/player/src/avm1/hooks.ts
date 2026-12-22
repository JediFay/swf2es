// The page's hooks on an AVM1 movie's functions: what the page runs in the
// place of a method of one clip, one object or a class (docs/avm1.md,
// "The page's hooks"). A hook is on the function itself, whose calls all go
// through its `call`: the function stays the same object to the SWF, and
// one that is not hooked is called as ever. It follows its name too, onto
// the function a frame script makes anew. Made as the page first hooks.
import { avm1 } from "@swf2es/runtime";
import type { Avm1 } from "./avm1.js";
import { ClipNative } from "./globals/MovieClip.js";
import { stopper } from "./listeners.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What the page runs in a function's place: the call's `this` and arguments, and the call going on. */
export type PageHook = (self: Value, args: Value[], original: (args: Value[]) => Value) => Value;

/** Where a member's function is: the property's value, or its getter or setter. */
export type Slot = "value" | "get" | "set";

/** One hook, its call null once the page removed it. Its root holds it, and all else weakly. */
interface Hook {
  /** The object the page gave, or `_global` for a class it named. */
  readonly root: Obj;
  /** The names that lead from the root to the target: a named class's, and `prototype`; none for an object. */
  readonly path: readonly string[];
  /** The object whose function it is on now, null where the path leads to none. */
  target: Obj | null;
  /** The targets before, once there is another: a class made anew leaves the instances of the last. */
  former: WeakSet<Obj> | null;
  readonly name: string;
  readonly slot: Slot;
  /** When it was added among the movie's: the order hooks run in. */
  readonly order: number;
  call: PageHook | null;
  /** The function under the name now. */
  current: avm1.ScriptFunction | null;
  /** Whether that is the target's own, not one it inherits. */
  own: boolean;
  /** The objects the path and the name were looked up on. */
  through: readonly Obj[];
  /** The `this` of each of its calls running. */
  readonly running: Value[];
  /** Called once the page removed it. */
  stopped(): void;
}

/** The hooks that look a name up on an object, and what the object asks of each property set on it. */
interface Followed {
  hooks: readonly WeakRef<Hook>[];
  /** The names a change of which they look up again for, folded: one too many does no harm. */
  names: ReadonlySet<string>;
}

/** One call of a hooked function. */
interface Call {
  readonly fn: avm1.ScriptFunction;
  readonly hooks: readonly Hook[];
  readonly self: Value;
  readonly version: number;
  readonly depth: number;
}

/** The deepest a prototype chain is walked, as the runtime walks one. */
const DEPTH = 255;

const script = avm1.ScriptFunction.prototype;

/** Run the function itself. */
const run = ({ fn, self, version, depth }: Call, args: Value[]): Value =>
  script.call.call(fn, self, args, version, depth);

export class PageHooks {
  /** By root, weakly: a hook goes with a clip nothing else holds. */
  private readonly hooks = new WeakMap<Obj, Hook[]>();
  /** What is on each function, replaced as it changes: a call goes on through what it found. */
  private readonly attached = new WeakMap<avm1.ScriptFunction, readonly WeakRef<Hook>[]>();
  /** The hooks that look a name up on or through each object. */
  private readonly followed = new WeakMap<Obj, Followed>();
  private order = 0;

  constructor(private readonly movie: Avm1) {}

  /**
   * `call` run in the place of the function that the object `path` leads to
   * from `root` has or inherits under `name`, until what this gives is
   * called, which holds neither the object nor the movie. A path to no
   * object and a name with no function of the SWF's throw.
   */
  add(root: Obj, path: readonly string[], name: string, slot: Slot, call: PageHook): () => void {
    const { target, fn } = this.find(root, path, name, slot);
    const shown = JSON.stringify(slot === "value" ? name : `${slot} ${name}`);
    if (target === null) {
      const called = JSON.stringify(path.filter((step) => step !== "prototype").join("."));
      throw new TypeError(`swf2es: no ActionScript class called ${called}`);
    }

    if (!(fn instanceof avm1.Avm1Function)) {
      throw new TypeError(`swf2es: no ActionScript function called ${shown}`);
    }

    if (!(fn instanceof avm1.ScriptFunction)) {
      throw new TypeError(
        `swf2es: ${shown} is not one of the SWF's own functions, and cannot be hooked`,
      );
    }

    const order = this.order++;
    const hook: Hook = {
      root,
      path,
      target,
      former: null,
      name,
      slot,
      order,
      call,
      current: null,
      own: false,
      through: [],
      running: [],
      stopped: () => this.removed(hook),
    };
    const live = this.hooks.get(root)?.filter((h) => h.call !== null) ?? [];
    this.hooks.set(root, [...live, hook]);
    this.settle(hook);
    return stopper(hook);
  }

  /** Leave what a hook the page removed was on as it was, where it was the last on it. */
  private removed(hook: Hook): void {
    this.unfollow(hook);
    if (hook.current !== null) {
      this.prune(hook.current, this.attached.get(hook.current) ?? []);
    }
  }

  /** The object a path leads to, its function under a name and whether that is its own, and the objects looked at. */
  private find(root: Obj, path: readonly string[], name: string, slot: Slot) {
    const through = new Set<Obj>();
    let target: Value = root;
    for (const step of path) {
      const { value, looked } = this.look(target as Obj, step, "value");
      for (const o of looked) {
        through.add(o);
      }

      target = value;
      if (!(target instanceof avm1.Avm1Object)) {
        return { target: null, fn: undefined, own: false, through: [...through] };
      }
    }

    const { value: fn, looked } = this.look(target as Obj, name, slot);
    for (const o of looked) {
      through.add(o);
    }

    return { target: target as Obj, fn, own: looked.length === 1, through: [...through] };
  }

  /**
   * What `target` has under a name, no getter called, and the objects
   * looked at to find it, the one that has it last. A clip's names are
   * told apart as its own SWF tells them, anything else's as the main one.
   */
  private look(target: Obj, name: string, slot: Slot): { value: Value; looked: Obj[] } {
    const clip = target.display instanceof ClipNative ? target.display.target : null;
    const version = this.movie.swfOf(clip).version;
    const looked: Obj[] = [];
    let o: Value = target;
    while (o instanceof avm1.Avm1Object && looked.length < DEPTH) {
      looked.push(o);
      const p = o.own(name, version);
      if (p !== undefined && avm1.allowed(p.flags, version)) {
        const value = slot !== "value" ? p[slot] : p.get === null ? p.value : undefined;
        return { value, looked };
      }

      o = o.protoFor(version);
    }

    return { value: undefined, looked };
  }

  /** Put `hook` on the function its name gives now, and follow what could change it. */
  private settle(hook: Hook): void {
    const { target, fn, own, through } = this.find(hook.root, hook.path, hook.name, hook.slot);
    if (target !== hook.target) {
      if (hook.target !== null) {
        hook.former ??= new WeakSet();
        hook.former.add(hook.target);
      }

      hook.target = target;
    }

    this.unfollow(hook);
    hook.through = through;
    for (const o of through) {
      const hooks = [...(this.followed.get(o)?.hooks ?? []), new WeakRef(hook)];
      this.watch(o, hooks);
    }

    hook.current = fn instanceof avm1.ScriptFunction ? fn : null;
    hook.own = own;
    if (hook.current !== null) {
      this.attach(hook.current, hook);
    }
  }

  private unfollow(hook: Hook): void {
    for (const o of hook.through) {
      const hooks = this.followed.get(o)?.hooks ?? [];
      this.watch(
        o,
        hooks.filter((ref) => ref.deref() !== hook),
      );
    }

    hook.through = [];
  }

  /** `hooks`, those left of them, told of what is set on `o`: with none, sets go as they did. */
  private watch(o: Obj, hooks: readonly WeakRef<Hook>[]): void {
    const live = hooks.filter((ref) => ref.deref()?.call);
    if (live.length === 0) {
      this.followed.delete(o);
      if (o.watchers?.length) {
        o.watchers.changed = undefined;
      } else {
        o.watchers = null;
      }

      return;
    }

    const names = new Set(["__proto__"]);
    for (const ref of live) {
      const hook = ref.deref() as Hook;
      for (const name of [...hook.path, hook.name]) {
        names.add(avm1.fold(name));
      }
    }

    const followed = this.followed.get(o);
    if (followed !== undefined) {
      followed.hooks = live;
      followed.names = names;
    } else {
      this.tell(o, { hooks: live, names });
    }
  }

  /** `followed`'s hooks look again as a name of theirs changes. In a scope of its own, as `intercept`. */
  private tell(o: Obj, followed: Followed): void {
    this.followed.set(o, followed);
    o.watchers ??= [];
    o.watchers.changed = (name) => {
      if (name === null || followed.names.has(avm1.fold(name))) {
        for (const ref of followed.hooks) {
          const hook = ref.deref();
          if (hook?.call) {
            this.settle(hook);
          }
        }
      }
    };
  }

  private attach(fn: avm1.ScriptFunction, hook: Hook): void {
    const on = this.attached.get(fn) ?? [];
    if (on.some((ref) => ref.deref() === hook)) {
      return;
    }

    if (on.length === 0) {
      this.intercept(fn);
    }

    // Without those of clips gone since: a function no call prunes would keep them all.
    this.attached.set(fn, [...on.filter((ref) => ref.deref()?.call), new WeakRef(hook)]);
  }

  /**
   * Every call of `fn` through `enter`, `new` and `super()` among them,
   * which ScriptFunction runs by its `call`. In a scope of its own, as a
   * closure made in `attach` would share its variables, the hook among
   * them, and a class's method would hold a removed clip.
   */
  private intercept(fn: avm1.ScriptFunction): void {
    fn.call = (self, args, version, depth = 0) => this.enter(fn, self, args, version, depth);
  }

  /** A call of a function that has hooks, or had. */
  private enter(
    fn: avm1.ScriptFunction,
    self: Value,
    args: Value[],
    version: number,
    depth: number,
  ): Value {
    const on = this.attached.get(fn) ?? [];
    const hooks: Hook[] = [];
    let gone = false;
    for (const ref of on) {
      const hook = ref.deref();
      if (!hook?.call) {
        gone = true;
      } else if (this.applies(hook, fn, self)) {
        hooks.push(hook);
      }
    }

    if (gone) {
      this.prune(fn, on);
    }

    // Following a name can put an older hook on a function after a newer one.
    hooks.sort((a, b) => a.order - b.order);
    return this.next({ fn, hooks, self, version, depth }, 0, args);
  }

  /**
   * Whether a call of `fn` with `self` as `this` is the hook's target's:
   * `self` is the target or inherits from it, as a class's instances do
   * from its prototype. While the name gives the target's own function, it
   * is the target's whatever its `this`, a plain call's or a button's it
   * was given to as a handler, but for another object that has the
   * function under the same name.
   */
  private applies(hook: Hook, fn: avm1.ScriptFunction, self: Value): boolean {
    // One that was under the name before runs the hook but inside it, where
    // the SWF put a function that calls it in its place.
    if (fn !== hook.current && hook.running.includes(self)) {
      return false;
    }

    let o: Value = self;
    for (let depth = 0; o instanceof avm1.Avm1Object && depth < DEPTH; depth++) {
      if (o === hook.target || hook.former?.has(o)) {
        return true;
      }

      o = o.proto;
    }

    // A function's activation object, `this` of a call of its variable, has no prototype.
    return (
      hook.own &&
      fn === hook.current &&
      !(
        self instanceof avm1.Avm1Object &&
        self.proto !== undefined &&
        this.look(self, hook.name, hook.slot).value === fn
      )
    );
  }

  /** The hooks from `i` on, then the function. */
  private next(call: Call, i: number, args: Value[]): Value {
    const hook = call.hooks[i];
    if (hook === undefined) {
      return run(call, args);
    }

    // Removed by one before it in this call.
    if (hook.call === null) {
      return this.next(call, i + 1, args);
    }

    hook.running.push(call.self);
    try {
      return hook.call(call.self, args, (given) => this.next(call, i + 1, given));
    } finally {
      hook.running.pop();
    }
  }

  /** `fn` without the hooks removed since, called straight again once it has none. */
  private prune(fn: avm1.ScriptFunction, on: readonly WeakRef<Hook>[]): void {
    const live = on.filter((ref) => ref.deref()?.call);
    this.attached.set(fn, live);
    if (live.length === 0) {
      // Set rather than deleted: V8 makes an object a property was deleted from slow to use.
      fn.call = script.call;
    }
  }
}
