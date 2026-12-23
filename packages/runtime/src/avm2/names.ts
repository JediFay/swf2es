// Namespaces and multinames, as generated modules describe them.
//
// Namespaces are interned by kind and URI across modules, as the compiler
// interns them, so two modules' `public` are one object and names compare by
// identity. A private namespace is only ever equal to itself.

import type { AsObject } from "./descriptors.js";
import type { Domain, Script } from "./domain.js";
import { NO_CACHE, type PropertyCache } from "./property-cache.js";
import type { ClassRef, VectorRef } from "./traits.js";

/** Namespace kinds, numbered as the compiler's NS_* constants. */
export const NS_Public = 0;
export const NS_PackageInternal = 1;
export const NS_Private = 5;

export class Namespace {
  /** The list of it alone, once a name has it (aloneIn). */
  alone: readonly Namespace[] | null = null;

  constructor(
    readonly kind: number,
    /** null for a namespace without a URI (the any namespace). */
    readonly uri: string | null,
    /**
     * E4X's prefix, undefined for none, as a Namespace value can have one.
     * A namespace with a prefix is not interned: names look it up as the
     * interned one of its kind and URI (see interned).
     */
    readonly prefix: string | undefined = undefined,
  ) {}

  /** The namespace names look this one up as: this one, or without its prefix, interned. */
  get interned(): Namespace {
    return this.prefix === undefined ? this : namespace(this.kind, this.uri);
  }
}

/** The interned namespaces, by kind, then URI: null, the any namespace, is not "null". */
const interned: Map<string | null, Namespace>[] = [];

/** The namespace of `kind` and `uri`, the same object each time. */
export function namespace(kind: number, uri: string | null): Namespace {
  let byUri = interned[kind];
  if (!byUri) {
    byUri = new Map();
    interned[kind] = byUri;
  }

  let ns = byUri.get(uri);
  if (!ns) {
    ns = new Namespace(kind, uri);
    byUri.set(uri, ns);
  }

  return ns;
}

export const publicNs = namespace(NS_Public, "");
const PUBLIC_NAMESPACES: readonly Namespace[] = [publicNs];
const ALL_VERSIONS: readonly number[] = [255];

const ANY_NAMESPACE: readonly null[] = [null];

/** The namespace list of a name in `ns` alone, one for all its names. */
export function aloneIn(ns: Namespace | null): readonly (Namespace | null)[] {
  if (ns === null) {
    return ANY_NAMESPACE;
  }

  ns.alone ??= [ns];
  return ns.alone;
}

/** The version list of a name in one namespace, by the version. */
const versionsAlone: (readonly number[])[] = [];

export function aloneAt(version: number): readonly number[] {
  versionsAlone[version] ??= [version];
  return versionsAlone[version];
}

/**
 * A public Namespace value of `uri` with `prefix`, as E4X makes one: with
 * no prefix, or the empty one for the empty URI, the interned namespace.
 */
export function prefixedNamespace(prefix: string | undefined, uri: string): Namespace {
  if (prefix === undefined || (prefix === "" && uri === "")) {
    return namespace(NS_Public, uri);
  }

  return new Namespace(NS_Public, uri, prefix);
}

/** A Namespace value's prefix, as avmplus has it: the empty URI's is "", else undefined unless given. */
export function prefixOf(ns: Namespace): string | undefined {
  return ns.prefix ?? (ns.uri === "" ? "" : undefined);
}

// Multiname kinds, as the ABC numbers them.
export const CONSTANT_Qname = 0x07;
export const CONSTANT_QnameA = 0x0d;
export const CONSTANT_RTQname = 0x0f;
export const CONSTANT_RTQnameA = 0x10;
export const CONSTANT_RTQnameL = 0x11;
export const CONSTANT_RTQnameLA = 0x12;
export const CONSTANT_Multiname = 0x09;
export const CONSTANT_MultinameA = 0x0e;
export const CONSTANT_MultinameL = 0x1b;
export const CONSTANT_MultinameLA = 0x1c;

// What a name made at run time was made of (Multiname.made).
export const MADE_Unknown = 0;
export const MADE_Number = 1;
export const MADE_Value = 2;

/** Static type tests bind even primitive classes by reference. Only void has no class, and null means *. */
export type TestType = ClassRef | VectorRef | "void" | null;

/**
 * A name as a property lookup uses it: its namespaces, each with the API
 * version it sees bindings at, and its local name, null for any name.
 */
export class Multiname {
  /**
   * The object a runtime name was, which a Dictionary keys by itself; its
   * name is the object's string for any other. Declared, so that every
   * multiname has the same shape.
   */
  key: unknown = undefined;
  /** The local name, or undefined until a key's is first needed. */
  private local: string | null | undefined;
  /** How a key's name is made, as the object's string, when a lookup first needs it. */
  private nameOf: ((key: unknown) => string) | null = null;
  /**
   * The application domain whose definitions the name is looked up in: its
   * module's, or the one of the name it was made from; null for the root.
   */
  domain: Domain | null = null;
  /** What its lookups found (property-cache.ts); transient runtime names keep none. */
  cache: PropertyCache = NO_CACHE;
  /**
   * The script that defines it, once found: the first definition of a name
   * wins, so later modules cannot change it (Runtime.definingScript).
   */
  script: Script | null = null;
  /**
   * That script's global object, once the script has been asked to run: a
   * module's finddef reads it before calling the runtime (Runtime.findDef).
   */
  global: AsObject | null = null;
  /** The class it names, once resolved (Runtime.resolveName). */
  cls: AsObject | null = null;
  /** The type bound by astype and istype, independently of lookup by name. */
  testType: TestType | undefined;
  /** Fixed at construction so indexed access needs no getter in its hot path. */
  readonly elementName: boolean;
  /**
   * What made it, where the code's own value did at run time: a number
   * read or written as an element (MADE_Number), which avmplus hands a
   * Proxy as its string, or a string or any other value (MADE_Value), which
   * it hands it as a QName. MADE_Unknown for a name of the code's own and
   * one the runtime made.
   */
  made = MADE_Unknown;

  constructor(
    readonly kind: number,
    /** Its namespaces; one of null, as a Qname's, is any namespace. */
    readonly namespaces: readonly (Namespace | null)[],
    readonly versions: readonly number[],
    name: string | null,
    readonly attribute: boolean,
  ) {
    this.local = name;
    this.elementName =
      !attribute && namespaces.some((ns) => ns !== null && ns.kind === NS_Public && ns.uri === "");
  }

  /**
   * A runtime name that was an object: a Dictionary keys by the object
   * itself, and anything else by its string, which is made only then, as
   * avmplus converts it only for an object that is not a Dictionary.
   */
  static keyed(
    kind: number,
    namespaces: readonly (Namespace | null)[],
    versions: readonly number[],
    key: object,
    attribute: boolean,
    nameOf: (key: unknown) => string,
  ): Multiname {
    const mn = new Multiname(kind, namespaces, versions, null, attribute);
    mn.key = key;
    mn.local = undefined;
    mn.nameOf = nameOf;
    return mn;
  }

  /** The local name, null for any name. */
  get name(): string | null {
    const local = this.local;
    if (local !== undefined) {
      return local;
    }

    const name = (this.nameOf as (key: unknown) => string)(this.key);
    this.local = name;
    return name;
  }

  /** Whether the name still needs a namespace from the stack. */
  get runtimeNs(): boolean {
    const k = this.kind;
    return (
      k === CONSTANT_RTQname ||
      k === CONSTANT_RTQnameA ||
      k === CONSTANT_RTQnameL ||
      k === CONSTANT_RTQnameLA
    );
  }

  /** Whether the local name comes from the stack. */
  get runtimeName(): boolean {
    const k = this.kind;
    return (
      k === CONSTANT_RTQnameL ||
      k === CONSTANT_RTQnameLA ||
      k === CONSTANT_MultinameL ||
      k === CONSTANT_MultinameLA
    );
  }

  /**
   * The dynamic property the name names, or null, as
   * Multiname::isValidDynamicName: not an attribute and with a public
   * namespace, one of the public kind and an empty URI, as
   * Namespace::isPublic.
   */
  dynamicName(): string | null {
    if (this.attribute || this.name === null) {
      return null;
    }

    for (const ns of this.namespaces) {
      // null is any namespace, as in *::x.
      if (ns !== null && ns.kind === NS_Public && ns.uri === "") {
        return this.name;
      }
    }

    return null;
  }

  toString(): string {
    const ns = this.namespaces.length === 1 ? this.namespaces[0] : null;
    const name = this.name ?? "*";
    return ns?.uri ? `${ns.uri}::${name}` : name;
  }
}

/** A TypeName, `Base.<Param>`, whose parts are other multinames of its module. */
export class TypeName {
  testType: TestType | undefined;
  names: (Multiname | TypeName | null)[] = [];

  constructor(
    readonly base: number,
    readonly params: number[],
  ) {}

  get baseName(): Multiname {
    return this.names[this.base] as Multiname;
  }

  param(i: number): Multiname | TypeName | null {
    return this.names[this.params[i]];
  }
}

/** A Qname in one namespace, seen at every version. */
export function qname(ns: Namespace, name: string): Multiname {
  return new Multiname(
    CONSTANT_Qname,
    ns === publicNs ? PUBLIC_NAMESPACES : [ns],
    ALL_VERSIONS,
    name,
    false,
  );
}

/**
 * A public name the runtime makes from a string, as `in`, hasOwnProperty,
 * JSON and AMF do: seen at user code's version, as avmplus' findPublicNamespace
 * sees it from the user code on the call stack, so an AIR-only or a
 * VM-internal binding is not there, as it is not to the code itself.
 */
export function publicQname(name: string, versions: readonly number[]): Multiname {
  return new Multiname(CONSTANT_Qname, PUBLIC_NAMESPACES, versions, name, false);
}

/** The builtin Vector classes, which avmplus names as the types they are vectors of. */
const VECTOR_NAMES: Record<string, string> = {
  "__AS3__.vec::Vector$int": "__AS3__.vec::Vector.<int>",
  "__AS3__.vec::Vector$uint": "__AS3__.vec::Vector.<uint>",
  "__AS3__.vec::Vector$double": "__AS3__.vec::Vector.<Number>",
  "__AS3__.vec::Vector$object": "__AS3__.vec::Vector.<*>",
};

/** A traits' name as avmplus writes it: a class's statics' without their trailing $, a builtin Vector's as Vector.<T>. */
export function formatClassName(name: string): string {
  const own = name.endsWith("$") ? name.slice(0, -1) : name;
  return VECTOR_NAMES[own] ?? own;
}

/** A class's name without its package, as its toString has it: a Vector's parameter keeps its own, "Vector.<pkg::T>". */
export function shortClassName(qualified: string): string {
  const name = formatClassName(qualified);
  const i = name.indexOf("::");
  return i < 0 ? name : name.slice(i + 2);
}

/** A name's index as an array element, or -1: a canonical uint below 2^32 - 1. */
export function arrayIndex(name: string): number {
  const c = name.charCodeAt(0);
  if (!(c >= 0x30 && c <= 0x39)) {
    return -1;
  }

  const i = Number(name);
  return i >>> 0 === i && i !== 0xffffffff && String(i) === name ? i : -1;
}

/** The qualified name of a class's name, "uri::name", or the name in the unnamed package. */
export function qualifiedName(mn: Multiname): string {
  const ns = mn.namespaces[0];
  return ns?.uri ? `${ns.uri}::${mn.name}` : (mn.name ?? "*");
}
