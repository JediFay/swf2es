// What the page can ask of an AVM1 movie's objects without running its
// code: names, and what is stored under them (docs/avm1.md, "The page's
// reflection"). ActionScript 1 and 2 declare nothing at run time, so a
// member is what is there now, and a class one that `_global` leads to.
import { avm1 } from "@swf2es/runtime";

type Obj = avm1.Avm1Object;

interface Member {
  name: string;
  /** Whether it is on the object itself, not inherited. */
  own: boolean;
  /** The class whose prototype has it, null for the object's own or a class `_global` does not lead to. */
  declaredBy: string | null;
}

/** An object as it is now: a snapshot, which no getter was called for. */
export interface Avm1Type {
  /** What ActionScript's `typeof` says: "movieclip", "object", "function". */
  type: string;
  /** Its class's name from `_global`, or a class's own: null where `_global` does not lead to it. */
  name: string | null;
  /** The names of the classes it inherits from, the nearest first: those `_global` leads to. */
  bases: string[];
  /** Its functions; `native` for the player's own, which cannot be hooked. */
  methods: (Member & { native: boolean })[];
  /** Its other members, a clip's children among them: `type` is null for a getter's, which is not called. */
  properties: (Member & { type: string | null; access: "readonly" | "readwrite" })[];
  /** For a function, what its prototype gives the objects it constructs. */
  instance: Avm1Type | null;
}

/** The deepest a prototype chain is walked, as the runtime walks one. */
const DEPTH = 255;

/** How an object's class is kept on it, which `name` and `bases` tell. */
const HIDDEN = new Set(["__proto__", "__constructor__", "constructor", "prototype"]);

/** A function's prototype, no getter called. */
const prototypeOf = (fn: Obj, version: number) => fn.own("prototype", version)?.value;

export class Reflection {
  constructor(
    private readonly realm: avm1.Realm,
    private readonly version: number,
  ) {}

  /**
   * Each function `_global` leads to through plain objects, the packages,
   * with its dotted name, and each such object, after what holds it. The
   * first name of one with several is its name.
   */
  private walk(visit: (name: string, value: Obj) => void): void {
    const seen = new Set<Obj>();
    // Data on `_global`, such as a linked list, nests deeper than JavaScript's calls may.
    const stack = [{ prefix: "", rest: this.realm.global.ownProperties().values() }];
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      const { value: p } = top.rest.next();
      if (p === undefined) {
        stack.pop();
        continue;
      }

      const value = p.value;
      if (
        p.get !== null ||
        !(value instanceof avm1.Avm1Object) ||
        !avm1.allowed(p.flags, this.version) ||
        seen.has(value)
      ) {
        continue;
      }

      seen.add(value);
      const name = top.prefix + p.name;
      visit(name, value);
      // An instance of a class, a clip and an array hold data, not classes.
      if (value.typeOf() === "object" && value.proto === this.realm.objectProto) {
        stack.push({ prefix: `${name}.`, rest: value.ownProperties().values() });
      }
    }
  }

  /** The names of the SWF's own functions `_global` leads to, its classes, each after the packages it is in. */
  definitions(): string[] {
    const names = new Set<string>();
    this.walk((name, value) => {
      if (value instanceof avm1.ScriptFunction) {
        for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
          names.add(name.slice(0, dot));
        }

        names.add(name);
      }
    });
    return [...names];
  }

  describe(object: Obj): Avm1Type {
    const names = new Map<Obj, string>();
    const classes = new Map<Obj, string>();
    this.walk((name, value) => {
      if (value instanceof avm1.Avm1Function) {
        names.set(value, name);
        const prototype = prototypeOf(value, this.version);
        if (prototype instanceof avm1.Avm1Object && !classes.has(prototype)) {
          classes.set(prototype, name);
        }
      }
    });
    const type = this.members(object, classes);
    if (!(object instanceof avm1.Avm1Function)) {
      return type;
    }

    const prototype = prototypeOf(object, this.version);
    return {
      ...type,
      name: names.get(object) ?? null,
      instance:
        prototype instanceof avm1.Avm1Object
          ? { ...this.members(prototype, classes), name: names.get(object) ?? null }
          : null,
    };
  }

  private members(object: Obj, classes: ReadonlyMap<Obj, string>): Avm1Type {
    const version = this.version;
    const methods: Avm1Type["methods"] = [];
    const properties: Avm1Type["properties"] = [];
    const bases: string[] = [];
    const seen = new Set<string>();
    const fresh = (name: string) => {
      const key = avm1.caseSensitive(version) ? name : avm1.fold(name);
      return !HIDDEN.has(key) && !seen.has(key) && seen.add(key);
    };

    let o: avm1.Value = object;
    for (let depth = 0; o instanceof avm1.Avm1Object && depth < DEPTH; depth++) {
      const own = depth === 0;
      const declaredBy = classes.get(o) ?? null;
      if (!own && declaredBy !== null) {
        bases.push(declaredBy);
      }

      for (const p of o.props.values()) {
        // An array's elements are data, wherever it keeps them: with holes, among its properties.
        const element = o.array && avm1.elementIndex(p.name) >= 0;
        if (element || !avm1.allowed(p.flags, version) || !fresh(p.name)) {
          continue;
        }

        const member = { name: p.name, own, declaredBy };
        const { value } = p;
        if (p.get !== null) {
          properties.push({ ...member, type: null, access: p.set ? "readwrite" : "readonly" });
        } else if (value instanceof avm1.Avm1Function) {
          methods.push({ ...member, native: !(value instanceof avm1.ScriptFunction) });
        } else {
          const access = p.flags & avm1.READ_ONLY ? "readonly" : "readwrite";
          properties.push({ ...member, type: typeName(value), access });
        }
      }

      if (own && o.display !== null) {
        const children: string[] = [];
        o.display.keys(children);
        for (const name of children) {
          if (fresh(name)) {
            const child = o.display.get(name, version);
            const kind = child instanceof avm1.Avm1Object ? child.typeOf() : null;
            properties.push({ name, own, declaredBy, type: kind, access: "readonly" });
          }
        }
      }

      o = o.protoFor(version);
    }

    return {
      type: object.typeOf(),
      name: bases[0] ?? null,
      bases,
      methods,
      properties,
      instance: null,
    };
  }
}

function typeName(value: avm1.Value): string {
  if (value === null) {
    return "null";
  }

  return value instanceof avm1.Avm1Object ? value.typeOf() : typeof value;
}
