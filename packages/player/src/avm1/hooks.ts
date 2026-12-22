// The page's hooks on an AVM1 movie's functions: what the page runs in the
// place of a method of one clip, one object or a class (docs/avm1.md,
// "The page's hooks"). A hook is on the function itself, whose calls all go
// through its `call`: the function stays the same object to the SWF, and
// one that is not hooked is called as ever. It follows its name too, onto
// the function a frame script makes anew. Made as the page first hooks.
import { avm1 } from "@swf2es/runtime";
import type { Avm1 } from "./avm1.js";
import { stopper } from "./listeners.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What the page runs in a function's place: the call's `this` and arguments, and the call going on. */
export type PageHook = (self: Value, args: Value[], original: (args: Value[]) => Value) => Value;

/** Where a member's function is: the property's value, or its getter or setter. */
export type Slot = "value" | "get" | "set";

/** One hook, its call null once the page removed it. Its target holds it, and all else weakly. */
interface Hook {
  readonly target: Obj;
  readonly name: string;
  readonly slot: Slot;
  /** When it was added among the movie's: the order hooks run in. */
  readonly order: number;
  call: PageHook | null;
  /** The function under the name now. */
  current: avm1.ScriptFunction | null;
  /** The objects that name was looked up on, the target first. */
  through: readonly Obj[];
  /** How many of its calls are running. */
  running: number;
  /** Called once the page removed it. */
  stopped(): void;
}

/** The hooks that look a name up on an object, and what the object asks of each property set on it. */
interface Followed {
  hooks: readonly WeakRef<Hook>[];
  /** The names a change of which they look up again for, folded: one too many does no harm. */
  names: ReadonlySet<string>;
}

/** A hook on a function, and whether the function was the target's own or one it inherits. */
interface Attached {
  readonly hook: WeakRef<Hook>;
  own: boolean;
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
  /** By target, weakly: a hook goes with a clip nothing else holds. */
  private readonly hooks = new WeakMap<Obj, Hook[]>();
  /** What is on each function, replaced as it changes: a call goes on through what it found. */
  private readonly attached = new WeakMap<avm1.ScriptFunction, readonly Attached[]>();
  /** The hooks that look a name up on or through each object. */
  private readonly followed = new WeakMap<Obj, Followed>();
  private order = 0;

  constructor(private readonly movie: Avm1) {}

  /**
   * `call` run in the place of the function `target` has or inherits
   * under `name`, until what this gives is called, which holds neither the
   * target nor the movie. A name with no function of the SWF's throws.
   */
  add(target: Obj, name: string, slot: Slot, call: PageHook): () => void {
    const found = this.look(target, name, slot);
    const shown = JSON.stringify(slot === "value" ? name : `${slot} ${name}`);
    if (!(found.fn instanceof avm1.Avm1Function)) {
      throw new TypeError(`swf2es: no ActionScript function called ${shown}`);
    }

    if (!(found.fn instanceof avm1.ScriptFunction)) {
      throw new TypeError(
        `swf2es: ${shown} is not one of the SWF's own functions, and cannot be hooked`,
      );
    }

    const order = this.order++;
    const hook: Hook = {
      target,
      name,
      slot,
      order,
      call,
      current: null,
      through: [],
      running: 0,
      stopped: () => this.removed(hook),
    };
    const live = this.hooks.get(target)?.filter((h) => h.call !== null) ?? [];
    this.hooks.set(target, [...live, hook]);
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

  /** The function `target` has under a name, and the objects looked at to find it, the one that has it last. */
  private look(target: Obj, name: string, slot: Slot): { fn: Value; through: Obj[] } {
    const version = this.movie.version;
    const through: Obj[] = [];
    let o: Value = target;
    while (o instanceof avm1.Avm1Object && through.length < DEPTH) {
      through.push(o);
      const p = o.own(name, version);
      if (p !== undefined && avm1.allowed(p.flags, version)) {
        const fn = slot !== "value" ? p[slot] : p.get === null ? p.value : undefined;
        return { fn, through };
      }

      o = o.protoFor(version);
    }

    return { fn: undefined, through };
  }

  /** Put `hook` on the function its name gives now, and follow what could change it. */
  private settle(hook: Hook): void {
    const { fn, through } = this.look(hook.target, hook.name, hook.slot);
    this.unfollow(hook);
    hook.through = through;
    for (const o of through) {
      const hooks = [...(this.followed.get(o)?.hooks ?? []), new WeakRef(hook)];
      this.watch(o, hooks);
    }

    hook.current = fn instanceof avm1.ScriptFunction ? fn : null;
    if (hook.current !== null) {
      this.attach(hook.current, hook, through.length === 1);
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
      names.add(avm1.fold(ref.deref()?.name ?? ""));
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

  private attach(fn: avm1.ScriptFunction, hook: Hook, own: boolean): void {
    const on = this.attached.get(fn) ?? [];
    const already = on.find((a) => a.hook.deref() === hook);
    if (already !== undefined) {
      already.own = own;
      return;
    }

    if (on.length === 0) {
      this.intercept(fn);
    }

    this.attached.set(fn, [...on, { hook: new WeakRef(hook), own }]);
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
    for (const { hook: ref, own } of on) {
      const hook = ref.deref();
      if (!hook?.call) {
        gone = true;
      } else if (this.applies(hook, fn, own, self)) {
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
   * from its prototype. The target's own function is its own whatever its
   * `this`, a plain call's or a button's it was given to as a handler, but
   * for another object that has the function under the same name.
   */
  private applies(hook: Hook, fn: avm1.ScriptFunction, own: boolean, self: Value): boolean {
    // One that was under the name before runs the hook but inside it, where
    // the SWF put a function that calls it in its place.
    if (hook.running > 0 && fn !== hook.current) {
      return false;
    }

    let o: Value = self;
    for (let depth = 0; o instanceof avm1.Avm1Object && depth < DEPTH; depth++) {
      if (o === hook.target) {
        return true;
      }

      o = o.proto;
    }

    // A function's activation object, `this` of a call of its variable, has no prototype.
    return (
      own &&
      !(
        self instanceof avm1.Avm1Object &&
        self.proto !== undefined &&
        this.look(self, hook.name, hook.slot).fn === fn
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

    hook.running++;
    try {
      return hook.call(call.self, args, (given) => this.next(call, i + 1, given));
    } finally {
      hook.running--;
    }
  }

  /** `fn` without the hooks removed since, called straight again once it has none. */
  private prune(fn: avm1.ScriptFunction, on: readonly Attached[]): void {
    const live = on.filter((a) => a.hook.deref()?.call);
    this.attached.set(fn, live);
    if (live.length === 0) {
      // Set rather than deleted: V8 makes an object a property was deleted from slow to use.
      fn.call = script.call;
    }
  }
}
