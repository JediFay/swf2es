// What a compiled module is built against: the values it handles, and the
// descriptors of its traits, classes and scripts it gives the runtime
// (docs/architecture/compiler.md, "Modules and the bootstrap").

import type { Domain, Script } from "./domain.js";
import type { DynamicProperties } from "./dynamic-properties.js";
import type { Multiname, Namespace, TypeName } from "./names.js";
import type { ScopeFinds } from "./property-cache.js";
import type { ClassRef, VectorRef } from "./traits.js";

// biome-ignore lint/suspicious/noExplicitAny: AS3 values are untyped
export type Value = any;
// biome-ignore lint/suspicious/noExplicitAny: AS3 objects are untyped
export type AsObject = any;
// biome-ignore lint/complexity/noBannedTypes: methods take their receiver as this
export type Method = Function;

/** Not a property: distinct from undefined, which a property can hold. */
export const NOT_FOUND = Symbol("not found");

/**
 * A scope chain: its objects, outermost first, and a bit per with scope in
 * w; what findProperty found on it, once asked (Runtime.outerScopeOf).
 */
export type Scope = Value[] & { w: number; found?: ScopeFinds | null };

/**
 * A method factory: the method's function, once its scope chain is known.
 * `$dx`, for a method that can see the default XML namespace, is the one of
 * the scope it is made in: the current one where it is left out.
 */
export type Factory = (scope: Scope, sup: AsObject | null, $dx?: Namespace) => Method;

/** A reference to a type: null for *, a builtin's name, or a class by name. */
export type TypeRef = null | string | ClassRef | VectorRef;

/** A metadata entry as the ABC has it: its name, and its keys and values alternating, a key "" where it has none. */
export type Metadata = [string, string[]];

/** A method's signature: its return type, its parameter types, and how many of them are required. */
export type Signature = [TypeRef, TypeRef[], number];

export interface TraitsDesc {
  /** The VerifyError resolving the traits gave, if they did not resolve. */
  error?: number;
  slots: number;
  defaults: [number, Value, TypeRef][];
  bindings: [Namespace, number, string, number][];
  /** Each by dispatch id: its factory, its method id in its ABC, and its signature. */
  methods: [number, Factory, number, TypeRef, TypeRef[], number][];
  /**
   * Its own traits' metadata: the trait's kind as the ABC has it, its slot
   * id for a slot, its dispatch id for a method or an accessor pair (the
   * setter's one past the getter's), and the entries.
   */
  meta?: [number, number, Metadata[]][];
  /**
   * What sets a new object's slots, the base's included, by name, highest
   * first, when it has any: constants it writes itself, any other initial
   * value from `values`, by slot.
   */
  fill?: SlotFill;
  /**
   * A class's instance traits': what makes the constructor of its objects,
   * when it keeps every slot in a property of their own. The constructor
   * sets `$d`, a dynamic class's to its argument or a new `D`, and every
   * slot as `fill` does.
   */
  make?: SlotMake;
}

/** Sets the slots of a new object `o`; `values` holds their initial values by slot. */
export type SlotFill = (o: AsObject, values: readonly Value[]) => void;

/** A constructor of a class's objects: `new K()`, or a dynamic class's `new K(properties)`. */
export type InstanceConstructor = new (properties?: DynamicProperties) => AsObject;

/** Makes a class's InstanceConstructor; `values` as SlotFill's, `D` the dynamic properties' class. */
export type SlotMake = (
  values: readonly Value[],
  D: typeof DynamicProperties,
) => InstanceConstructor;

export interface ClassDesc {
  name: number;
  base: number;
  interfaces: number[];
  final: boolean;
  interface: boolean;
  sealed: boolean;
  protectedNs: number;
  instance: TraitsDesc;
  static: TraitsDesc;
  init: Factory;
  cinit: Factory;
  /** The constructor's parameter types and how many are required, when it has any. */
  ctor?: [TypeRef[], number];
  /** The class's own metadata, from the trait that defines it. */
  meta?: Metadata[];
  /**
   * For each method of its interfaces that it does not inherit an alias
   * of, the name calls through the interface use and the dispatch id of
   * the class's method, flat: the prototype's alias of its entry for
   * bound calls (newClass).
   */
  aliases?: (string | number)[];
  /** The module, set when it loads. */
  abc?: Abc;
}

export interface ScriptDesc {
  traits: TraitsDesc;
  init: Factory;
}

export interface AbcDesc {
  /**
   * The hash of the module's ABC, and of the ABCs loaded before it, in
   * order, that it was compiled against, emptied once it has loaded.
   */
  hash: string;
  linked: string[];
  names: (Multiname | TypeName | null)[];
  classes: ClassDesc[];
  scripts: ScriptDesc[];
  activations: (TraitsDesc | null)[];
}

/** A loaded module: what `rt.abc` returns, and methods reach as A. */
export interface Abc extends AbcDesc {
  scriptStates: Script[];
  /** The domain it was loaded into, and its position among the ABCs loaded there. */
  domain: Domain;
  index: number;
  /** Its contested functions, by method, each with the scope chain its first creator claimed it in (Runtime.claim). */
  claims?: Map<number, number>;
}

/**
 * What an ABC loaded into a domain compiles in: what the compiler needs to
 * bind its names as the runtime will find them (see RuntimeOptions.compileAbc).
 */
export interface CompileUnit {
  /** The hashes of the ABCs it is compiled after, its domain's chain, as its module names them. */
  linked: string[];
  /** Its domain and the domain's ancestors, by number, from the domain up to the root, 0. */
  domains: number[];
  /**
   * What the domain finds, by name or as a type, that is not the first
   * definition from the root down, as its caches hold it.
   */
  found: FoundDefinition[];
}

/** A definition a domain finds (see CompileUnit.found). */
export interface FoundDefinition {
  /** The name's namespace, by kind (NS_Public...) and URI, and the name. */
  nsKind: number;
  uri: string;
  name: string;
  /** The ABC that defines it: its domain's number, its position among the ABCs loaded there, and its hash. */
  domain: number;
  index: number;
  hash: string;
  /** Found as a type, as avmplus finds traits, else by name, as it finds scripts. */
  asType: boolean;
}
