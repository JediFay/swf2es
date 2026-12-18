// Hooks a host puts on a class's own compiled methods (Runtime.hookMethod).
//
// Compiled code and the runtime reach a method through its class's
// prototype at each call: `$m<id>`, and `$b<id>` for calls the compiler
// bound (traits.ts), both read when called, bound super calls included.
// So a hook replaces those entries, and every copy the class keeps of them
// (its interface aliases, classes.ts), with a wrapper that runs the hooks
// and then the method, and puts them back once its last hook is removed.
// Nothing here runs until a host hooks a method, and no lookup asks whether
// one is: what keeps a method's function apart from the prototype is
// emptied (the inline caches) or updated (callstatic's) as the entries change.
//
// A subclass that does not override the method finds the wrapper through
// its prototype chain; one that overrides it has its own, which calls the
// wrapper only through super. A subclass that implements an interface its
// base does not keeps a copy of the base's entry as its alias (classes.ts),
// which newClass tells this file of (noteCopy), weakly, so that a hook
// replaces the copy too and an unloaded subclass is not kept. Closures are
// cached by the method a wrapper stands for ($original), so that `o.m ==
// o.m` holds across hooks; one taken before the hook calls it from when
// it is read again while hooked (Runtime.boundClosure).

import type { AsObject, ClassDesc, Factory, Method, TypeRef, Value } from "./descriptors.js";
import { type CountedMethod, isNativeFactory } from "./method-factories.js";
import { invalidate } from "./property-cache.js";
import type { Runtime } from "./runtime.js";
import {
  BIND_Get,
  BIND_GetSet,
  BIND_Method,
  BIND_Set,
  boundKey,
  methodKey,
  type Traits,
} from "./traits.js";

/** Which of a class's members a hook goes on. */
export interface HookedMember {
  /** A static method or accessor of the class, rather than its instances'. */
  static: boolean;
  kind: "method" | "get" | "set";
  name: string;
  /**
   * null for the public name, as user code sees it; else the namespace's
   * URI as written, which must name exactly one of the class's members.
   */
  uri: string | null;
}

/**
 * A hook: the receiver, the arguments as the method was given them, and
 * what calls the next hook, or the method after the last, with arguments
 * of the hook's choosing. What it returns is coerced to the method's
 * return type.
 */
export type MethodHook = (self: Value, args: Value[], proceed: (args: Value[]) => Value) => Value;

/** Where the runtime keeps a method apart from its class's prototype. */
export interface MethodPlaces {
  /** Each installed method's traits and dispatch id, by the method and by its bound entry. */
  homes: WeakMap<Method, { traits: Traits; id: number; compiled: boolean }>;
  /** What callstatic calls, by the factory that made it. */
  staticMethods: WeakMap<Factory, Method>;
}

type HookMethod = CountedMethod & { $id?: number };

/** Where a subclass keeps a copy of an entry it inherits, held weakly. */
interface Copy {
  home: WeakRef<AsObject>;
  key: string;
}

/** The copies of each entry subclasses keep, by the entry a wrapper stands for. */
const copies = new WeakMap<Method, Copy[]>();

/**
 * newClass's: `home[key]` was set to `value`, an entry of a class `traits`
 * extends, which a hook of it must replace there too. Kept weakly, so that
 * a subclass whose domain is unloaded goes.
 */
export function noteCopy(home: AsObject, key: string, value: Method): void {
  const original = (value as HookMethod).$original ?? value;
  let list = copies.get(original);
  if (!list) {
    list = [];
    copies.set(original, list);
  }

  // Unloaded subclasses' go when the list has doubled since it was last swept.
  if (list.length >= 8 && (list.length & (list.length - 1)) === 0) {
    const live = list.filter((c) => c.home.deref() !== undefined);
    list.length = 0;
    list.push(...live);
  }

  list.push({ home: new WeakRef(home), key });
}

/** One method's hooks, and its entries while it has any. */
class HookedMethod {
  /** Replaced, never changed in place, so that a call runs the hooks there were when it began. */
  hooks: { call: MethodHook }[] = [];
  readonly wrapper: Method;
  readonly boundWrapper: Method;
  /** The objects and keys the method's entries were replaced at, while hooked. */
  private replaced: [AsObject, string, Method][] = [];

  constructor(
    private readonly rt: Runtime,
    private readonly traits: Traits,
    private readonly method: Method,
    private readonly bound: Method,
    private readonly factory: Factory,
    private readonly places: MethodPlaces,
    private readonly returnType: TypeRef,
  ) {
    const self = this;
    this.wrapper = function hooked(this: Value, ...args: Value[]): Value {
      return self.run(self.hooks, 0, this, args, false);
    };
    // A bound call's arguments are coerced and counted, which the method's
    // bound entry takes as they are; a hook may change them, after which
    // the method's own entry checks them.
    this.boundWrapper =
      bound === method
        ? this.wrapper
        : function hookedBound(this: Value, ...args: Value[]): Value {
            return self.run(self.hooks, 0, this, args, true);
          };

    // Closures of the wrapper have the method's length and id, and are
    // cached as the method's (boundClosure).
    for (const f of [this.wrapper, this.boundWrapper] as HookMethod[]) {
      f.$length = (method as HookMethod).$length ?? method.length;
      f.$id = (method as HookMethod).$id;
    }

    (this.wrapper as HookMethod).$original = method;
    if (this.boundWrapper !== this.wrapper) {
      (this.boundWrapper as HookMethod).$original = bound;
    }
  }

  private run(
    hooks: { call: MethodHook }[],
    i: number,
    self: Value,
    args: Value[],
    bound: boolean,
  ): Value {
    if (i === hooks.length) {
      return Reflect.apply(bound ? this.bound : this.method, self, args);
    }

    const result = hooks[i].call(self, args, (next) =>
      this.run(hooks, i + 1, self, next, bound && same(next, args)),
    );
    return this.rt.coerce(result, this.returnType);
  }

  add(call: MethodHook): () => void {
    const hook = { call };
    if (this.hooks.length === 0) {
      this.install();
    }

    this.hooks = [...this.hooks, hook];
    return () => {
      if (!this.hooks.includes(hook)) {
        return;
      }

      this.hooks = this.hooks.filter((h) => h !== hook);
      if (this.hooks.length === 0) {
        this.restore();
      }
    };
  }

  /**
   * Put the wrappers wherever the class's own prototypes have the method's
   * entries, and its subclasses' have copies of them.
   */
  private install(): void {
    for (const o of ownPrototypes(this.traits)) {
      for (const key of Object.getOwnPropertyNames(o)) {
        // The value as held: a spilled slot's accessor is not run.
        const value = Object.getOwnPropertyDescriptor(o, key)?.value;
        if (value === this.method || value === this.bound) {
          const wrapper = value === this.method ? this.wrapper : this.boundWrapper;
          this.replaced.push([o, key, value]);
          o[key] = wrapper;
        }
      }
    }

    this.swapCopies(this.method, this.wrapper);
    if (this.bound !== this.method) {
      this.swapCopies(this.bound, this.boundWrapper);
    }

    if (this.places.staticMethods.get(this.factory) === this.method) {
      this.places.staticMethods.set(this.factory, this.wrapper);
    }

    // Caches filled before keep the method itself.
    invalidate();
  }

  private restore(): void {
    for (const [o, key, value] of this.replaced) {
      o[key] = value;
    }

    this.replaced = [];
    // Copies made while hooked have the wrapper.
    this.swapCopies(this.wrapper, this.method);
    if (this.bound !== this.method) {
      this.swapCopies(this.boundWrapper, this.bound);
    }

    if (this.places.staticMethods.get(this.factory) === this.wrapper) {
      this.places.staticMethods.set(this.factory, this.method);
    }

    invalidate();
  }

  /** Each live copy of the entry that has `from`, given `to`. */
  private swapCopies(from: Method, to: Method): void {
    const original = (from as HookMethod).$original ?? from;
    for (const { home, key } of copies.get(original) ?? []) {
      const o = home.deref();
      if (o !== undefined && Object.getOwnPropertyDescriptor(o, key)?.value === from) {
        o[key] = to;
      }
    }
  }
}

/** The hooked methods of each traits, by dispatch id. */
const hooked = new WeakMap<Traits, Map<number, HookedMethod>>();

/**
 * Hook `member` of `cls`, a class whose method it is, its own and
 * compiled: every call of it from then on, however it is made, runs
 * `hook` and the hooks added after, in that order, the method last.
 * Returns what removes this hook alone.
 */
export function hookMethod(
  rt: Runtime,
  places: MethodPlaces,
  cls: AsObject,
  member: HookedMember,
  hook: MethodHook,
): () => void {
  const itraits = cls?.$it as Traits | undefined;
  const desc = cls?.$desc as ClassDesc | undefined;
  if (!itraits || !desc || !rt.isInstance(cls, rt.builtinClass("Class"))) {
    throw new TypeError("swf2es: expected an ActionScript class");
  }

  if (itraits.isInterface) {
    throw new TypeError(`swf2es: ${itraits.errorName} is an interface, whose methods have no code`);
  }

  // Compiled code keeps a primitive's methods per module from their first
  // call (the codegen's `virtual`), so a hook there would be missed.
  if (isPrimitiveClass(rt, cls)) {
    throw new TypeError(
      `swf2es: ${itraits.errorName}'s methods are called directly on its values, and cannot be hooked`,
    );
  }

  const traits = member.static ? rt.traitsOf(cls) : itraits;
  const label = labelOf(member);
  const binding = bindingOf(rt, traits, member, label);
  if (!kindMatches(binding, member.kind)) {
    const kind = member.kind === "method" ? "a method" : `an accessor with a ${member.kind}ter`;
    throw new TypeError(`swf2es: ${label} of ${itraits.errorName} is not ${kind}`);
  }

  const d = member.kind === "set" ? (binding >> 3) + 1 : binding >> 3;
  let entry = hooked.get(traits)?.get(d);
  if (!entry) {
    entry = hookable(rt, places, traits, d, label);
    let methods = hooked.get(traits);
    if (!methods) {
      methods = new Map();
      hooked.set(traits, methods);
    }

    methods.set(d, entry);
  }

  return entry.add(hook);
}

/** A new HookedMethod for method `d` of `traits`, if it is the class's own compiled method. */
function hookable(
  rt: Runtime,
  places: MethodPlaces,
  traits: Traits,
  d: number,
  label: string,
): HookedMethod {
  const key = methodKey(d);
  const owner = ownerOf(traits, key);
  const method = owner ? (ownValue(owner, key) as Method) : undefined;
  const home = method === undefined ? undefined : places.homes.get(method);
  const cls = owner?.cls;
  const desc = cls?.$desc as ClassDesc | undefined;
  const made = desc
    ? (cls?.$it === owner ? desc.instance : desc.static).methods.find((m) => m[0] === d)
    : undefined;
  // A builtin's or a player's native, or a method a class hook put in place
  // of the one its module made: not code of the class's own to wrap.
  if (
    !owner ||
    typeof method !== "function" ||
    home?.traits !== owner ||
    home.id !== d ||
    !made ||
    isNativeFactory(made[1])
  ) {
    throw new TypeError(
      `swf2es: ${label} of ${className(traits)} is native code, which cannot be hooked`,
    );
  }

  if (owner !== traits) {
    throw new TypeError(
      `swf2es: ${className(traits)} inherits ${label} from ${className(owner)}: hook it there`,
    );
  }

  const bound = (ownValue(traits, boundKey(d)) as Method | undefined) ?? method;
  return new HookedMethod(
    rt,
    traits,
    method,
    bound,
    made[1],
    places,
    traits.signatures.get(d)?.[0] ?? null,
  );
}

/** The binding `member` names on `traits`; a name the class has twice, or not at all, refused. */
function bindingOf(rt: Runtime, traits: Traits, member: HookedMember, label: string): number {
  const missing = () => new TypeError(`swf2es: ${className(traits)} has no ${label}`);
  if (member.uri === null) {
    const binding = traits.find(rt.userName(member.name));
    if (binding === 0) {
      throw missing();
    }

    return binding;
  }

  // As Traits.find, the class's own first, but by the namespace's URI.
  for (let t: Traits | null = traits; t; t = t.base) {
    let found = 0;
    for (const b of t.bindings.get(member.name) ?? []) {
      if (b.ns.uri !== member.uri) {
        continue;
      }

      if (found !== 0 && found !== b.value) {
        throw new TypeError(
          `swf2es: ${className(t)} has more than one ${label}: name the namespace of one only`,
        );
      }

      found = b.value;
    }

    if (found !== 0) {
      return found;
    }
  }

  throw missing();
}

function kindMatches(binding: number, kind: HookedMember["kind"]): boolean {
  switch (binding & 7) {
    case BIND_Method:
      return kind === "method";
    case BIND_Get:
      return kind === "get";
    case BIND_Set:
      return kind === "set";
    case BIND_GetSet:
      return kind !== "method";
    default:
      return false;
  }
}

/** The class's name, whether `traits` are its instances' or its own. */
function className(traits: Traits): string {
  return (traits.cls?.$it as Traits | undefined)?.errorName ?? traits.errorName;
}

function labelOf(member: HookedMember): string {
  const name = member.uri === null ? member.name : `${member.uri}::${member.name}`;
  const kind = member.kind === "method" ? "" : `${member.kind} `;
  return `${member.static ? "static " : ""}${kind}${name}`;
}

/** The classes whose values are primitives, or a Namespace: the codegen's `virtual`'s. */
const PRIMITIVE_CLASSES = ["int", "uint", "Number", "float", "Boolean", "String", "Namespace"];

function isPrimitiveClass(rt: Runtime, cls: AsObject): boolean {
  for (const name of PRIMITIVE_CLASSES) {
    let primitive: AsObject;
    try {
      primitive = rt.builtinClass(name);
    } catch {
      // float only where the library has it.
      continue;
    }

    if (primitive === cls) {
      return true;
    }
  }

  return false;
}

/** The objects a class's own methods are on: its prototype, and those chained below it (Traits.methodHome). */
function ownPrototypes(traits: Traits): AsObject[] {
  const end = traits.base ? traits.base.proto : null;
  const list: AsObject[] = [];
  for (
    let o: AsObject | null = traits.proto;
    o !== null && o !== end;
    o = Object.getPrototypeOf(o)
  ) {
    list.push(o);
  }

  return list;
}

/** The value of `key` on the class's own prototypes, if they have it. */
function ownValue(traits: Traits, key: string): unknown {
  for (const o of ownPrototypes(traits)) {
    const own = Object.getOwnPropertyDescriptor(o, key);
    if (own) {
      return own.value;
    }
  }

  return undefined;
}

/** The traits, `traits`' own or a base's, whose prototypes have `key`. */
function ownerOf(traits: Traits, key: string): Traits | null {
  for (let t: Traits | null = traits; t; t = t.base) {
    if (ownPrototypes(t).some((o) => Object.hasOwn(o, key))) {
      return t;
    }
  }

  return null;
}

function same(a: Value[], b: Value[]): boolean {
  if (a === b) {
    return true;
  }

  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) {
      return false;
    }
  }

  return true;
}
