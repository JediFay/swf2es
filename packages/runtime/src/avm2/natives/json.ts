// JSON's natives, as avmplus' JSONParser and JSONSerializer: the parser's
// tokens and SyntaxError 1132, and stringify's toJSON (public only: see
// toJSONOfUncached), replacers, gaps, numbers as the host writes them, and a
// class instance's public variables and readable accessors before its
// dynamic properties, leaving out [Transient] ones.
//
// Translated from avmplus' core/JSONClass.cpp, this file is subject to the
// Mozilla Public License, v. 2.0: http://mozilla.org/MPL/2.0/.

import type { AsObject, Value } from "../descriptors.js";
import { FloatValue } from "../float.js";
import { Namespace, NS_Public, publicQname } from "../names.js";
import type { Runtime } from "../runtime.js";
import { methodKey, slotKey, type Traits } from "../traits.js";
import type { Natives } from "./define.js";
import { FloatVector } from "./float-vector.js";

const PROP_SLOT = 0;
const PROP_GETTER = 1;
const PROP_GET = 2;

interface DescribedProp {
  readonly name: string;
  readonly key: string;
  readonly mode: number;
}

interface JsonTraitsInfo {
  readonly apiVersion: number;
  readonly isArrayLike: boolean;
  readonly isNumericVector: boolean;
  readonly hasToJSON: boolean;
  props: DescribedProp[] | null;
}

/** Cached JSON metadata per Traits (array/vector check, bound toJSON, lazy described properties). */
const traitsInfoCache = new WeakMap<Traits, JsonTraitsInfo>();

function isNumericVectorTraits(traits: Traits): boolean {
  const name = traits.name;
  return (
    name === "__AS3__.vec::Vector$int" ||
    name === "__AS3__.vec::Vector$uint" ||
    name === "__AS3__.vec::Vector$double"
  );
}

function jsonTraitsInfo(rt: Runtime, traits: Traits): JsonTraitsInfo {
  const cached = traitsInfoCache.get(traits);
  if (cached !== undefined && cached.apiVersion === rt.apiVersion) {
    return cached;
  }

  const isNumericVector = isNumericVectorTraits(traits);
  const isArrayLike = isNumericVector || isA(traits, "Array") || isVector(traits);
  const hasToJSON = traits.find(rt.toJSONName) !== 0;
  const info: JsonTraitsInfo = {
    apiVersion: rt.apiVersion,
    isArrayLike,
    isNumericVector,
    hasToJSON,
    props: null,
  };
  traitsInfoCache.set(traits, info);
  return info;
}

/**
 * As JSONParser, through the host's JSON.parse, then its values made AS3's
 * in place. The text the host rejects goes to parse(): avmplus reads some
 * of it (numbers with leading zeros, as 01), and fails the rest as
 * SyntaxError 1132.
 */
function parseText(rt: Runtime, text: string): Value {
  let tree: unknown;
  try {
    tree = JSON.parse(text);
  } catch {
    return parse(rt, text);
  }

  return fromHost(rt, tree);
}

/** How deep fromHost recurses before it continues with a stack of its own. */
const RECURSION_DEPTH = 500;
const LITERALS = ["null", "true", "false"];

/**
 * A value of the host's JSON.parse as AS3's: an array as an Array holding
 * it, its elements made AS3's in place, and an object as an Object with its
 * keys, each where a public name of a plain Object is set (JSON's
 * `__proto__` is a key of the object's own). Deeper than RECURSION_DEPTH,
 * as deepFromHost does, as avmplus reads any depth.
 */
function fromHost(rt: Runtime, v: unknown, depth = 0): Value {
  if (typeof v !== "object" || v === null) {
    return v;
  }

  if (depth > RECURSION_DEPTH) {
    return deepFromHost(rt, v);
  }

  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const item = v[i];
      if (typeof item === "object" && item !== null) {
        v[i] = fromHost(rt, item, depth + 1);
      }
    }

    return rt.array(v);
  }

  const o = rt.objectTraits.instance();
  const d: Map<string, Value> = o.$d;
  const from = v as Record<string, unknown>;
  for (const key in from) {
    const val = from[key];
    d.set(key, typeof val === "object" && val !== null ? fromHost(rt, val, depth + 1) : val);
  }

  return o;
}

/** As fromHost, with a stack of its own, not the host's: slower, and at any depth. */
function deepFromHost(rt: Runtime, root: object): Value {
  const pending: [unknown, AsObject][] = [];
  const wrap = (v: unknown): Value => {
    if (typeof v !== "object" || v === null) {
      return v;
    }

    const o = Array.isArray(v) ? rt.array(v) : rt.newObject([]);
    pending.push([v, o]);
    return o;
  };

  const result = wrap(root);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [host, o] = next;
    if (Array.isArray(host)) {
      for (let i = 0; i < host.length; i++) {
        host[i] = wrap(host[i]);
      }
    } else {
      const d: Map<string, Value> = o.$d;
      const from = host as Record<string, unknown>;
      for (const key in from) {
        d.set(key, wrap(from[key]));
      }
    }
  }

  return result;
}

/** As JSONParser: the JSON text to a value, or SyntaxError 1132. */
function parse(rt: Runtime, text: string): Value {
  let i = 0;
  let token = "";
  // The current token, read through a function: advance() changes it.
  const current = (): string => token;
  let value: Value;
  const fail = (): never => {
    throw rt.error("SyntaxError", 1132);
  };

  const digits = () => {
    const start = i;
    while (i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) {
      i++;
    }

    if (i <= start) {
      fail();
    }
  };

  const advance = () => {
    token = "";
    while (i < text.length) {
      const c = text[i];
      switch (c) {
        case "\t":
        case "\n":
        case "\r":
        case " ":
          i++;
          continue;
        case ",":
        case ":":
        case "{":
        case "}":
        case "[":
        case "]":
          i++;
          token = c;
          return;
        case '"': {
          i++;
          let s = "";
          let start = i;
          while (i < text.length) {
            const code = text.charCodeAt(i);
            if (code < 32) {
              fail();
            }

            if (code === 34) {
              break;
            }

            if (code === 92) {
              s += text.slice(start, i);
              i++;
              if (i === text.length) {
                fail();
              }

              const e = text[i];
              const simple: Record<string, string> = {
                '"': '"',
                "/": "/",
                "\\": "\\",
                b: "\b",
                f: "\f",
                n: "\n",
                r: "\r",
                t: "\t",
              };
              if (e in simple) {
                s += simple[e];
              } else if (e === "u") {
                const hex = text.slice(i + 1, i + 5);
                if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
                  fail();
                }

                s += String.fromCharCode(Number.parseInt(hex, 16));
                i += 4;
              } else {
                fail();
              }

              i++;
              start = i;
            } else {
              i++;
            }
          }

          if (i === text.length) {
            fail();
          }

          value = s + text.slice(start, i);
          i++;
          token = '"';
          return;
        }
        case "-":
        case ".":
        case "0":
        case "1":
        case "2":
        case "3":
        case "4":
        case "5":
        case "6":
        case "7":
        case "8":
        case "9": {
          const start = i;
          if (text[i] === "-") {
            i++;
          }

          digits();
          if (text[i] === ".") {
            i++;
            digits();
          }

          if (text[i] === "e" || text[i] === "E") {
            i++;
            if (text[i] === "-" || text[i] === "+") {
              i++;
            }

            digits();
          }

          value = text.slice(start, i);
          token = "0";
          return;
        }
        default:
          for (const word of LITERALS) {
            if (text.startsWith(word, i)) {
              i += word.length;
              token = word[0];
              return;
            }
          }

          fail();
      }
    }
  };

  const parseValue = (): Value => {
    switch (current()) {
      case "n":
        advance();
        return null;
      case "t":
        advance();
        return true;
      case "f":
        advance();
        return false;
      case '"': {
        const s = value;
        advance();
        return s;
      }
      case "0": {
        const n = Number(value);
        advance();
        return n;
      }
      case "[": {
        advance();
        const a: Value[] = [];
        if (current() !== "]") {
          for (;;) {
            a.push(parseValue());
            if (current() !== ",") {
              break;
            }

            advance();
          }
        }

        if (current() !== "]") {
          fail();
        }

        advance();
        return rt.array(a);
      }
      case "{": {
        advance();
        const o = rt.newObject([]);
        if (current() !== "}") {
          for (;;) {
            if (current() !== '"') {
              fail();
            }

            const name = parseValue();
            if (current() !== ":") {
              fail();
            }

            advance();
            rt.setProperty(o, publicQname(name, rt.userVersions), parseValue());
            if (current() !== ",") {
              break;
            }

            advance();
          }
        }

        if (current() !== "}") {
          fail();
        }

        advance();
        return o;
      }
      default:
        return fail();
    }
  };

  advance();
  const result = parseValue();
  if (current() !== "") {
    fail();
  }

  return result;
}

function hasPendingInterfaces(traits: Traits, ifaces: ReadonlySet<Traits>): boolean {
  for (let c: Traits | null = traits; c; c = c.base) {
    if (c.pendingInterfaces !== null) {
      return true;
    }
  }

  for (const iface of ifaces) {
    if (iface.pendingInterfaces !== null) {
      return true;
    }
  }

  return false;
}

/**
 * A class instance's public variables and readable accessors (excluding [Transient]
 * and interface bindings), flattened base-first as avmplus' TypeDescriber::addBindings does.
 */
function describeProps(
  rt: Runtime,
  traits: Traits,
): { props: DescribedProp[]; cacheable: boolean } {
  const apiVersion = rt.apiVersion;
  const chain: Traits[] = [];
  for (let c: Traits | null = traits; c; c = c.base) {
    if (!c.base && !c.isInterface) {
      break;
    }

    chain.push(c);
  }

  const found = new Map<string, { name: string; uri: string; value: number }>();
  for (let ci = chain.length - 1; ci >= 0; ci--) {
    const owner = chain[ci];
    for (const [name, list] of owner.bindings) {
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        // A member of a later version, AIR-only or VM-internal, is not the code's to see.
        if (b.ns.kind !== NS_Public || b.version > apiVersion) {
          continue;
        }

        const uri = b.ns.uri ?? "";
        const mapKey = uri === "" ? name : `${uri}\u0000${name}`;
        found.set(mapKey, { name, uri, value: b.value });
      }
    }
  }

  let cacheable = true;
  if (!traits.isInterface) {
    const ifaces = traits.everyInterface();
    cacheable = !hasPendingInterfaces(traits, ifaces);
    if (ifaces.size > 0) {
      // Wipe out bindings declared by implemented interfaces under their own namespace URIs,
      // matching avmplus' TypeDescriber.
      for (const iface of ifaces) {
        for (const [name, list] of iface.bindings) {
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (b.ns.kind !== NS_Public) {
              continue;
            }

            const uri = b.ns.uri ?? "";
            found.delete(uri === "" ? name : `${uri}\u0000${name}`);
          }
        }
      }
    }
  }

  if (found.size === 0) {
    return { props: [], cacheable };
  }

  const variables: DescribedProp[] = [];
  const accessors: DescribedProp[] = [];
  const hooked = traits.properties !== null;
  for (const entry of found.values()) {
    const kind = entry.value & 7;
    const isVar = kind === 2 || kind === 3;
    const isAcc = kind === 5 || kind === 7;
    if (!isVar && !isAcc) {
      continue;
    }

    if (traits.isTransient(entry.value)) {
      continue;
    }

    const name = entry.name;
    let prop: DescribedProp;
    if (hooked || entry.uri !== "") {
      // Custom public-namespace entries still resolve through the unqualified public name,
      // matching avmplus' JOPropMultiname (throws #1069 on sealed classes without one).
      prop = { name, key: "", mode: PROP_GET };
    } else if (isVar) {
      prop = { name, key: slotKey(entry.value >> 3), mode: PROP_SLOT };
    } else {
      prop = { name, key: methodKey(entry.value >> 3), mode: PROP_GETTER };
    }

    if (isVar) {
      variables.push(prop);
    } else {
      accessors.push(prop);
    }
  }

  if (variables.length === 0) {
    return { props: accessors, cacheable };
  }

  if (accessors.length === 0) {
    return { props: variables, cacheable };
  }

  const props = new Array<DescribedProp>(variables.length + accessors.length);
  let n = 0;
  for (let i = 0; i < variables.length; i++) {
    props[n++] = variables[i];
  }

  for (let i = 0; i < accessors.length; i++) {
    props[n++] = accessors[i];
  }

  return { props, cacheable };
}

/**
 * As JSONSerializer, in two steps, as Ruffle's does: the walk over the AS3
 * values, calling toJSON and the replacer in avmplus' order and failing a
 * cycle as it does, builds a tree of the host's values, which the host's
 * JSON.stringify writes, gap and all. The text need not be avmplus' own:
 * key order, escapes and numbers' digits differ, and it reads back as the
 * same keys and values.
 */
class Serializer {
  private readonly active = new Set<AsObject>();
  private protoCacheValid = false;
  private numberToJSON: Value = null;
  private stringToJSON: Value = null;
  private booleanToJSON: Value = null;
  private readonly protoToJSON = new Map<AsObject | null, Value>();
  private lastTraits: Traits | null = null;
  private lastInfo: JsonTraitsInfo | null = null;

  constructor(
    private readonly rt: Runtime,
    private readonly propertyList: string[] | null,
    private readonly replacer: AsObject | null,
    private readonly gap: string,
  ) {
    if (replacer === null) {
      this.refreshProtoCache();
    }
  }

  private refreshProtoCache(): void {
    this.numberToJSON = this.toJSONOfUncached(0);
    this.stringToJSON = this.toJSONOfUncached("");
    this.booleanToJSON = this.toJSONOfUncached(false);
    this.protoToJSON.clear();
    this.protoCacheValid = true;
  }

  private invalidateProtoCache(): void {
    if (this.protoCacheValid) {
      this.protoCacheValid = false;
      this.protoToJSON.clear();
    }
  }

  private infoOf(traits: Traits): JsonTraitsInfo {
    if (traits === this.lastTraits && this.lastInfo !== null) {
      return this.lastInfo;
    }

    const info = jsonTraitsInfo(this.rt, traits);
    this.lastTraits = traits;
    this.lastInfo = info;
    return info;
  }

  stringify(v: Value): Value {
    if (this.replacer === null) {
      const tree = this.str("", v, null);
      return tree === undefined ? null : JSON.stringify(tree, null, this.gap);
    }

    const wrapper = this.rt.objectTraits.instance();
    wrapper.$d.set("", v);
    const tree = this.str("", v, wrapper);
    return tree === undefined ? null : JSON.stringify(tree, null, this.gap);
  }

  /**
   * As StrFoundValue: the value to write for `valueIn`, the host's, or
   * undefined for none. A number the host writes as null if it is not
   * finite, as avmplus does.
   */
  private str(key: string, valueIn: Value, holder: AsObject | null): unknown {
    const rt = this.rt;
    let value = valueIn;

    if (this.protoCacheValid) {
      switch (typeof value) {
        case "number":
          if (this.numberToJSON === null) {
            return value;
          }
          break;
        case "string":
          if (this.stringToJSON === null) {
            return value;
          }
          break;
        case "boolean":
          if (this.booleanToJSON === null) {
            return value;
          }
          break;
        case "undefined":
          return undefined;
        case "object": {
          if (value === null) {
            return null;
          }

          if (!(value instanceof FloatValue)) {
            const traits: Traits | undefined = value.$traits;
            if (traits !== undefined) {
              const info = this.infoOf(traits);
              const probe = this.objectToJSON(value, info);
              if (!probe?.$f) {
                if (value.$f) {
                  return undefined;
                }

                return info.isArrayLike
                  ? this.array(value, info)
                  : this.object(value, traits, info);
              }

              this.invalidateProtoCache();
              value = rt.callValue(probe, value, [key], null);
              return this.strAfterProbe(value);
            }
          }
          break;
        }
        default:
          break;
      }
    }

    if (value !== null && value !== undefined) {
      const probe = this.toJSONOfUncached(value);
      if (probe?.$f) {
        this.invalidateProtoCache();
        value = rt.callValue(probe, value, [key], null);
      }
    }

    if (this.replacer) {
      value = rt.callValue(this.replacer, holder, [key, value], null);
    }

    return this.strAfterProbe(value);
  }

  private strAfterProbe(value: Value): unknown {
    if (value instanceof FloatValue) {
      return value.value;
    }

    switch (typeof value) {
      case "boolean":
      case "string":
      case "number":
        return value;
      case "object":
        break;
      default:
        return undefined;
    }

    if (value === null) {
      return null;
    }

    if (value.$f || value instanceof Namespace) {
      return undefined;
    }

    const traits: Traits = this.rt.traitsOf(value);
    const info = this.infoOf(traits);
    if (info.isArrayLike) {
      return this.array(value, info);
    }

    return this.object(value, traits, info);
  }

  private objectToJSON(value: AsObject, info: JsonTraitsInfo): Value {
    if (info.hasToJSON) {
      this.invalidateProtoCache();
      return this.rt.getProperty(value, this.rt.toJSONName);
    }

    const own: Map<string, Value> | null | undefined = value.$d;
    if (own !== null && own !== undefined && own.size > 0 && own.has("toJSON")) {
      return own.get("toJSON");
    }

    const proto: AsObject | null = value.$p ?? null;
    const cached = this.protoToJSON.get(proto);
    if (cached !== undefined) {
      return cached;
    }

    let found: Value = null;
    for (let p = proto; p; p = p.$p) {
      if (p.$d?.has("toJSON")) {
        found = p.$d.get("toJSON");
        break;
      }
    }

    this.protoToJSON.set(proto, found);
    return found;
  }

  /**
   * As the probe of StrFoundValue: `value`'s toJSON, or null. A public
   * binding first; else, as hasProperty finds a public name that is not an
   * index, the object's own dynamic one and then its prototype chain's.
   *
   * avmplus probes the AS3 namespace before the public one, with the
   * builtin's own AS3 namespace, which sees AS3 bindings only at the
   * builtin's API version: no class of avmshell's binds an AS3 toJSON
   * (theirs are its prototypes'), and a script's AS3 toJSON is never
   * found, even when it has no public one. So only the public one is.
   */
  private toJSONOfUncached(value: Value): Value {
    const rt = this.rt;
    const traits = rt.traitsOf(value);
    if (this.infoOf(traits).hasToJSON) {
      return rt.getProperty(value, rt.toJSONName);
    }

    const own: Map<string, Value> | null | undefined =
      typeof value === "object" ? value.$d : undefined;
    if (own?.has("toJSON")) {
      return own.get("toJSON");
    }

    for (let p = rt.protoOf(value); p; p = p.$p) {
      if (p.$d?.has("toJSON")) {
        return p.$d.get("toJSON");
      }
    }

    return null;
  }

  private enter(value: AsObject): void {
    if (this.active.has(value)) {
      throw this.rt.error("TypeError", 1129);
    }

    this.active.add(value);
  }

  private writeProp(out: Record<string, unknown>, holder: AsObject, name: string, v: Value): void {
    const written = this.str(name, v, holder);
    if (written === undefined) {
      return;
    }

    if (name === "__proto__") {
      // Assigned, it would set the prototype, not the key.
      Object.defineProperty(out, name, { value: written, enumerable: true, writable: true });
    } else {
      out[name] = written;
    }
  }

  /** As JO: the property list, or the described properties and then the dynamic ones. */
  private object(value: AsObject, traits: Traits, info: JsonTraitsInfo): Record<string, unknown> {
    if (this.replacer === null && !this.protoCacheValid) {
      this.refreshProtoCache();
    }

    const rt = this.rt;
    this.enter(value);
    const out: Record<string, unknown> = {};
    const own: Map<string, Value> | null = value.$d ?? null;

    if (this.propertyList) {
      const list = this.propertyList;
      for (let i = 0; i < list.length; i++) {
        const name = list[i];
        let v: Value;
        if (own !== null && own.size > 0 && own.has(name)) {
          v = own.get(name);
        } else {
          this.invalidateProtoCache();
          v = rt.getProperty(value, publicQname(name, rt.userVersions));
        }

        this.writeProp(out, value, name, v);
      }
    } else {
      let props = info.props;
      if (props === null) {
        const described = describeProps(rt, traits);
        props = described.props;
        if (described.cacheable) {
          info.props = props;
        }
      }

      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        let v: Value;
        if (own !== null && own.size > 0 && own.has(p.name)) {
          v = own.get(p.name);
        } else {
          switch (p.mode) {
            case PROP_SLOT:
              v = value[p.key];
              break;
            case PROP_GETTER:
              this.invalidateProtoCache();
              v = traits.proto[p.key].call(value);
              break;
            default:
              this.invalidateProtoCache();
              v = rt.getProperty(value, publicQname(p.name, rt.userVersions));
              break;
          }
        }

        this.writeProp(out, value, p.name, v);
      }

      if (own !== null && own.size > 0 && value.$a === undefined && this.replacer === null) {
        const hidden: Set<string> | undefined = value.$dontEnum;
        const size = own.size;
        const keys = new Array<string>(size);
        const iter = own.keys();
        let count = 0;
        for (let i = 0; i < size; i++) {
          const name = iter.next().value as string;
          if (hidden?.has(name)) {
            continue;
          }

          keys[count++] = name;
        }

        for (let i = 0; i < count; i++) {
          const name = keys[i];

          let v: Value;
          if (own.has(name)) {
            v = own.get(name);
          } else {
            this.invalidateProtoCache();
            v = rt.getProperty(value, publicQname(name, rt.userVersions));
          }

          this.writeProp(out, value, name, v);
        }
      } else if (own !== null && own.size > 0) {
        const names = rt.enumerableNames(value);
        for (let i = 0; i < names.length; i++) {
          const name = names[i];
          let v: Value;
          if (own.has(name)) {
            v = own.get(name);
          } else {
            this.invalidateProtoCache();
            v = rt.getProperty(value, publicQname(name, rt.userVersions));
          }

          this.writeProp(out, value, name, v);
        }
      } else if (value.$a !== undefined) {
        const names = rt.enumerableNames(value);
        for (let i = 0; i < names.length; i++) {
          const name = names[i];
          this.invalidateProtoCache();
          const v = rt.getProperty(value, publicQname(name, rt.userVersions));
          this.writeProp(out, value, name, v);
        }
      }
    }

    this.active.delete(value);
    return out;
  }

  /** As JAfinish: each element, null for one that writes nothing. */
  private array(value: AsObject, info: JsonTraitsInfo): unknown[] {
    if (this.replacer === null && !this.protoCacheValid) {
      this.refreshProtoCache();
    }

    if (info.isNumericVector && this.protoCacheValid && this.numberToJSON === null) {
      if (this.active.has(value)) {
        throw this.rt.error("TypeError", 1129);
      }

      return value.$a.slice();
    }

    this.enter(value);
    const length: number = value.$a.length;
    const out = new Array<unknown>(length);
    for (let i = 0; i < length; i++) {
      // The elements as they are now: toJSON or the replacer may have
      // changed them, or the Vector its storage. A hole, or an element
      // since removed, is got as getUintProperty gets it: from the
      // prototype chain, or a Vector's RangeError.
      const elements: Value[] = value.$a;
      let element: Value;
      if (!(elements instanceof FloatVector) && i in elements) {
        element = elements[i];
      } else {
        this.invalidateProtoCache();
        element = this.rt.getProperty(value, this.rt.publicName(i));
      }

      if (this.protoCacheValid) {
        switch (typeof element) {
          case "number":
            if (this.numberToJSON === null) {
              out[i] = element;
              continue;
            }
            break;
          case "string":
            if (this.stringToJSON === null) {
              out[i] = element;
              continue;
            }
            break;
          case "boolean":
            if (this.booleanToJSON === null) {
              out[i] = element;
              continue;
            }
            break;
          case "undefined":
            out[i] = null;
            continue;
          case "object":
            if (element === null) {
              out[i] = null;
              continue;
            }
            break;
          default:
            break;
        }
      }

      const written = this.str(String(i), element, value);
      out[i] = written === undefined ? null : written;
    }

    this.active.delete(value);
    return out;
  }
}

function isVector(traits: Traits): boolean {
  for (let t: Traits | null = traits; t; t = t.base) {
    if (t.name.startsWith("__AS3__.vec::Vector$")) {
      return true;
    }
  }

  return false;
}

function isA(traits: Traits, name: string): boolean {
  for (let t: Traits | null = traits; t; t = t.base) {
    if (t.name === name) {
      return true;
    }
  }

  return false;
}

export function jsonNatives(): Natives {
  return {
    "JSON.JSON::parseCore": (rt) => (text: Value) => parseText(rt, rt.toString(text)),
    "JSON.JSON::stringifySpecializedToString":
      (rt) => (value: Value, propertyList: Value, replacer: Value, gap: Value) =>
        new Serializer(
          rt,
          propertyList?.$a ? propertyList.$a.map((n: Value) => rt.toString(n)) : null,
          replacer?.$f ? replacer : null,
          gap === null || gap === undefined ? "" : rt.toString(gap),
        ).stringify(value),
  };
}
