// The Vectors: one implementation, over their element conversions.

import type { AsObject, Value } from "../descriptors.js";
import type { ClassHook } from "../hooks.js";
import { arrayIndex, NS_Public, namespace, qname } from "../names.js";
import type { Runtime } from "../runtime.js";
import { boundKey, methodKey } from "../traits.js";
import {
  AS3,
  eachElement,
  elements,
  getElement,
  isObject,
  lengthOf,
  type Natives,
  plain,
} from "./define.js";
import { FloatVector, setFloatElement } from "./float-vector.js";
import { sort } from "./sort.js";
import {
  doubleElements,
  type ElementStore,
  intElements,
  objectElements,
  storeDouble,
  storeInt,
  storeObject,
} from "./vector-elements.js";

const VEC = "__AS3__.vec";

export const vectorNatives: Natives = {};
export const vectorHooks: Record<string, ClassHook> = {
  [`${VEC}::Vector`]: {
    apply: (rt, _factory, params) => vectorOf(rt, params[0] ?? null),
    // As VectorClass::construct: only a Vector of some type is constructed.
    construct: (rt) => {
      throw rt.error("TypeError", 1007);
    },
  },
};

type Convert = (rt: Runtime, cls: AsObject, v: Value) => Value;

// The Vectors: one implementation, over their element conversions, and
// their elements as each kind keeps them (see vector-elements.ts).
const VECTORS: [string, Convert, Value, (length: number) => Value[], ElementStore][] = [
  ["Vector$int", (rt, _cls, v) => rt.toInt(v), 0, intElements, storeInt],
  ["Vector$uint", (rt, _cls, v) => rt.toUint(v), 0, doubleElements, storeDouble],
  ["Vector$double", (rt, _cls, v) => rt.toNumber(v), 0, doubleElements, storeDouble],
  // Vector.<*> holds Objects, as ObjectVectorObject does: undefined is null there.
  [
    "Vector$object",
    (rt, cls, v) => rt.coerce(v, cls.$param ?? "Object"),
    null,
    objectElements,
    storeObject,
  ],
];

for (const [kind, , , elementsOf, store] of VECTORS) {
  const c = `${VEC}::${kind}`;
  const own = `${VEC}:${kind}`;
  const objects = store === storeObject;
  vectorNatives[`${c}#get:length`] = plain(function (this: AsObject) {
    return this.$a.length;
  });
  vectorNatives[`${c}#set:length`] = (rt) =>
    function (this: AsObject, n: Value) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      const length = rt.toUint(n);
      const a: Value[] = this.$a;
      if (a instanceof FloatVector) {
        a.length = length;
      } else if (length === 0) {
        // A new array: V8 empties one by a call into its runtime.
        rt.setElements(this, elementsOf(0));
      } else if (length < a.length) {
        a.length = length;
      } else if (length > a.length) {
        // Pushed, not a length set then filled, so that V8 keeps it packed.
        const fill = this.$traits.cls.$fill;
        while (a.length < length) {
          a.push(fill);
        }
      }
    };
  vectorNatives[`${c}#get:fixed`] = plain(function (this: AsObject) {
    return this.$fixed;
  });
  vectorNatives[`${c}#set:fixed`] = plain(function (this: AsObject, fixed: Value) {
    this.$fixed = !!fixed;
  });
  // The compiler writes a push of one value and a pop in place on a Vector
  // that is not a float's or a Vector.<*>, where it is not fixed and, for
  // the pop, not empty, from `$fixed` and `$a`, and calls these for the
  // rest (codegen's src/avm2/emit/objects/vectors.zig): the two must do
  // the same.
  vectorNatives[`${c}#${AS3}::push`] = (rt) =>
    function (this: AsObject, ...args: Value[]) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      // As TypedVectorObject::AS3_push, a splice at the end: room made for
      // them all, then each converted and written in its place, so that a
      // conversion that throws leaves the default in its place and the
      // rest's, and one that runs AS3 sees the room. A conversion that runs
      // none cannot see it: such a value is converted first and stored
      // once, the room for the rest made if it throws. The room is stored
      // through the kind's own site, as the elements are.
      const cls = this.$traits.cls;
      const a = this.$a;
      const n = args.length;
      if (a instanceof FloatVector) {
        const at: number = a.length;
        a.resizeSplice(at, 0, n);
        for (let k = 0; k < n; k++) {
          writeElement(this, at + k, cls.$convert(rt, cls, args[k]), store);
        }

        return this.$a.length;
      }

      // Only a String's conversion of an object, among the others', runs AS3.
      const plain = objects && cls.$param !== "String";
      for (let k = 0; k < n; k++) {
        const v = args[k];
        if (!plain && ((typeof v === "object" && v !== null) || typeof v === "function")) {
          return pushRoomFirst(rt, this, args, k, store);
        }

        let x: Value;
        try {
          x = cls.$convert(rt, cls, v);
        } catch (e) {
          for (let j = k; j < n; j++) {
            store(a, a.length, cls.$fill);
          }

          throw e;
        }

        store(a, a.length, x);
      }

      return a.length;
    };
  vectorNatives[`${c}#${AS3}::pop`] = (rt) =>
    function (this: AsObject) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      const a = this.$a;
      return a.length ? (a instanceof FloatVector ? rt.float(a.pop()) : a.pop()) : empty(this);
    };
  // As TypedVectorObject::AS3_insertAt and AS3_removeAt: a negative index
  // counts from the end, no further back than 0; an insert past the end
  // appends; a removal past the end is a RangeError, as an element get is.
  vectorNatives[`${c}#${AS3}::insertAt`] = (rt) =>
    function (this: AsObject, index: Value, element: Value) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      const cls = this.$traits.cls;
      const x = cls.$convert(rt, cls, element);
      const a: Value[] = this.$a;
      const i = rt.toInt(index);
      a.splice(i < 0 ? Math.max(0, a.length + i) : Math.min(i, a.length), 0, x);
    };
  vectorNatives[`${c}#${AS3}::removeAt`] = (rt) =>
    function (this: AsObject, index: Value) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      const a: Value[] = this.$a;
      const i = rt.toInt(index);
      const at = i < 0 ? Math.max(0, a.length + i) : i;
      if (at >= a.length) {
        throw rt.error("RangeError", 1125, at, a.length);
      }

      const value = a.splice(at, 1)[0];
      return a instanceof FloatVector ? rt.float(value) : value;
    };
  vectorNatives[`${c}#${AS3}::shift`] = (rt) =>
    function (this: AsObject) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      const a = this.$a;
      return a.length ? (a instanceof FloatVector ? rt.float(a.shift()) : a.shift()) : empty(this);
    };
  vectorNatives[`${c}#${AS3}::unshift`] = (rt) =>
    function (this: AsObject, ...args: Value[]) {
      if (this.$fixed) {
        throw rt.error("RangeError", 1126);
      }

      // As avmshell's, a splice at 0: room made as splice makes it (see
      // makeRoom), then each converted and written in its place.
      const cls = this.$traits.cls;
      const a = this.$a;
      if (a instanceof FloatVector) {
        a.resizeSplice(0, 0, args.length);
      } else {
        makeRoom(a, 0, 0, args.length, cls.$fill, objects);
      }

      for (let k = 0; k < args.length; k++) {
        writeElement(this, k, cls.$convert(rt, cls, args[k]), store);
      }
      return this.$a.length;
    };
  vectorNatives[`${c}#${own}::newThisType`] = (rt) =>
    function (this: AsObject) {
      return rt.constructClass(this.$traits.cls, []);
    };
  vectorNatives[`${c}#${own}::_reverse`] = plain(function (this: AsObject) {
    this.$a.reverse();
    return this;
  });
  vectorNatives[`${c}#${own}::_spliceHelper`] = (rt) =>
    function (
      this: AsObject,
      insert: Value,
      insertCount: Value,
      deleteCount: Value,
      args: Value,
      offset: Value,
    ) {
      // Room made (see makeRoom), then each item converted, as the
      // Vector's type does, and written in its place. _splice clamps the
      // insertion point already; clamped here too, the items go where the
      // room is.
      const cls = this.$traits.cls;
      const a = this.$a;
      const at = Math.min(rt.toUint(insert), a.length);
      const count = rt.toUint(insertCount);
      const del = rt.toUint(deleteCount);
      const from = rt.toUint(offset);
      const items: Value[] = args?.$a ?? [];
      if (a instanceof FloatVector) {
        a.resizeSplice(at, del, count);
      } else {
        makeRoom(a, at, del, count, cls.$fill, objects);
      }

      for (let k = 0; k < count; k++) {
        const value =
          items instanceof FloatVector
            ? rt.getProperty(args, rt.publicName(from + k))
            : items[from + k];
        writeElement(this, at + k, cls.$convert(rt, cls, value), store);
      }
    };
  vectorNatives[`${c}.${own}::_sort`] = (rt) => (o: AsObject, args: Value) =>
    sort(rt, o, elements(args));
  vectorNatives[`${c}.${own}::_every`] = (rt) => (o: AsObject, f: Value, receiver: Value) =>
    eachElement(rt, o, f, receiver, (result) => (result === true ? undefined : false)) ?? true;
  vectorNatives[`${c}.${own}::_some`] = (rt) => (o: AsObject, f: Value, receiver: Value) =>
    eachElement(rt, o, f, receiver, (result) => (result === true ? true : undefined)) ?? false;
  vectorNatives[`${c}.${own}::_forEach`] = (rt) => (o: AsObject, f: Value, receiver: Value) => {
    eachElement(rt, o, f, receiver, () => undefined);
  };
  // As TypedVectorObject's _map and _filter: a new Vector of the same type,
  // a method closure called whatever the receiver.
  vectorNatives[`${c}#${own}::_map`] = (rt) =>
    function (this: AsObject, f: Value, receiver: Value) {
      const cls = this.$traits.cls;
      const r = rt.constructClass(cls, [this.$a.length]);
      let i = 0;
      eachElement(
        rt,
        this,
        f,
        receiver,
        (result) => {
          const value = cls.$convert(rt, cls, result);
          if (r.$a instanceof FloatVector) {
            r.$a.data[i++] = value;
          } else {
            store(r.$a, i++, value);
          }
        },
        true,
      );
      return r;
    };
  vectorNatives[`${c}#${own}::_filter`] = (rt) =>
    function (this: AsObject, f: Value, receiver: Value) {
      const r = rt.constructClass(this.$traits.cls, []);
      eachElement(
        rt,
        this,
        f,
        receiver,
        (result, element) => {
          if (result === true) {
            r.$a.push(element);
          }
        },
        true,
      );
      return r;
    };
}

for (const [kind, convert, fill, elementsOf, store] of VECTORS) {
  vectorHooks[`${VEC}::${kind}`] = {
    create: (traits) => {
      const o = Object.create(traits.proto);
      o.$a = elementsOf(0);
      o.$fixed = false;
      return o;
    },
    // As VectorBaseObject: any name but an index is refused, 1069 or 1056.
    refusesNames: true,
    getIndex: (o, i, rt) => {
      if (i >= o.$a.length) {
        throw rt.error("RangeError", 1125, i, o.$a.length);
      }

      return o.$a[i];
    },
    hasIndex: (o, i) => i < o.$a.length,
    // As VectorBaseObject::getVectorIndex: a name starting with a digit or
    // "-" that is a number is an index, and must be a whole one from 0 up.
    index: (o, name, rt) => {
      const i = arrayIndex(name);
      if (i >= 0) {
        return i;
      }

      const c = name.charCodeAt(0);
      if (name.length === 0 || !((c >= 0x30 && c <= 0x39) || c === 0x2d)) {
        return -1;
      }

      const d = rt.toNumber(name);
      if (Number.isNaN(d)) {
        return -1;
      }

      if ((d | 0) === d && d >= 0) {
        return d;
      }

      throw rt.error("RangeError", 1125, rt.toString(d), o.$a.length);
    },
    setIndex: (o, i, v, rt) => rt.setElement(o, i, convert(rt, o.$traits.cls, v), store),
    construct: (rt, cls, args) => {
      prepareVector(rt, cls, convert, fill);
      const o = cls.$it.instance();
      const length = args.length ? rt.toUint(args[0]) : 0;
      o.$a = cls.$param === "float" ? new FloatVector(length) : elementsOf(length);
      o.$fixed = rt.toBoolean(args[1]);
      return o;
    },
    // As VectorClass::call: a Vector of this class is itself; any other
    // object is read as an array-like, its length and then each index, a
    // ByteArray's bytes included; a primitive or null cannot convert.
    call: (rt, cls, args) => {
      prepareVector(rt, cls, convert, fill);
      if (args.length !== 1) {
        throw rt.error("ArgumentError", 1112, args.length);
      }

      const source = args[0];
      if (!isObject(source)) {
        throw rt.error("TypeError", 1034, rt.describe(source), cls.$it.errorName);
      }

      if (source.$traits === cls.$it) {
        return source;
      }

      // Each element as a get of the source's, as its conversion may change
      // the source: past a Vector's end, a RangeError.
      const o = cls.$it.instance();
      const length = lengthOf(rt, source);
      // For short Arrays the fill costs more than growing the result.
      if (length >= 256 && kind === "Vector$double" && source.$traits === rt.arrayTraits) {
        o.$a = numberElements(rt, source, length);
        return o;
      }

      const a: Value[] | FloatVector = cls.$param === "float" ? new FloatVector() : elementsOf(0);
      for (let i = 0; i < length; i++) {
        // The storage read here too, where only this loop's sources are
        // seen, as getElement reads it for every walk's.
        const elements: Value[] | undefined = source.$a;
        const value =
          elements !== undefined && i in elements ? elements[i] : getElement(rt, source, i);
        a.push(cls.$convert(rt, cls, value));
      }

      o.$a = a;
      return o;
    },
  };
}

/**
 * Fill once for packed doubles in V8, even from integers or a source
 * with holes. Limit the reservation to 2 MiB as a sparse Array can have
 * any length and a conversion can throw before we reach its end.
 */
function numberElements(rt: Runtime, source: AsObject, length: number): number[] {
  const first = rt.toNumber(getElement(rt, source, 0));
  const a = new Array<number>(Math.min(length, 1 << 18)).fill(0.5);
  a[0] = first;
  for (let i = 1; i < length; i++) {
    const elements: Value[] = source.$a;
    const value = i in elements ? elements[i] : getElement(rt, source, i);
    a[i] = typeof value === "number" ? value : rt.toNumber(value);
  }

  return a;
}

/**
 * Room for `count` elements in place of the `remove` at `start`, made as
 * avmshell's splice and unshift make it before they convert what goes
 * there: the elements after the room moved to follow it, and the room left
 * holding what the move leaves, which a conversion that throws shows.
 * Growing, the elements from `start` on move up, and the room keeps the
 * ones that were in it, as a move of numbers leaves them, or the fill value
 * where the move left them behind, as a move of objects clears them;
 * shrinking or level, it keeps the removed elements it covers. Past the old
 * length avmshell leaves whatever its buffer held, stale or uninitialized;
 * there the room holds the fill value, 0 or null.
 */
function makeRoom(
  a: Value[],
  at: number,
  remove: number,
  count: number,
  fill: Value,
  objects: boolean,
): void {
  const start = Math.min(at, a.length);
  const removed = Math.min(remove, a.length - start);
  const delta = count - removed;
  if (delta < 0) {
    a.splice(start + count, -delta);
    return;
  }

  if (delta === 0) {
    return;
  }

  const length = a.length;
  // At 0, as unshift makes room, Array.prototype.unshift: V8's is quicker there than splice.
  if (delta === 1) {
    const x = objects || start === length ? fill : a[start];
    if (start === 0) {
      a.unshift(x);
    } else {
      a.splice(start, 0, x);
    }
  } else if (delta <= 1024) {
    const room = objects ? [] : a.slice(start, start + delta);
    while (room.length < delta) {
      room.push(fill);
    }

    if (start === 0) {
      a.unshift(...room);
    } else {
      a.splice(start, 0, ...room);
    }
  } else {
    // Moved by hand, not spread into a call's arguments.
    for (let k = 0; k < delta; k++) {
      a.push(fill);
    }

    for (let k = length - 1; k >= start; k--) {
      a[k + delta] = a[k];
    }

    if (objects) {
      const end = Math.min(start + delta, length);
      for (let k = start; k < end; k++) {
        a[k] = fill;
      }
    }
  }
}

/**
 * The rest of push's values from the `from`th: room made for them all,
 * then each converted, which may run AS3, and written in its place.
 */
function pushRoomFirst(
  rt: Runtime,
  o: AsObject,
  args: Value[],
  from: number,
  store: ElementStore,
): number {
  const cls = o.$traits.cls;
  const a: Value[] = o.$a;
  const at = a.length;
  for (let k = from; k < args.length; k++) {
    store(a, a.length, cls.$fill);
  }

  for (let k = from; k < args.length; k++) {
    writeElement(o, at + k - from, cls.$convert(rt, cls, args[k]), store);
  }

  return o.$a.length;
}

/**
 * Element i of Vector o written as unshift and splice write what they
 * insert, into the elements it has after the conversion, grown to it with
 * the fill value if the conversion shrank them.
 */
function writeElement(o: AsObject, i: number, x: Value, store: ElementStore): void {
  const a: Value[] = o.$a;
  if (a instanceof FloatVector) {
    if (i >= a.length) {
      a.length = i + 1;
    }

    a.data[i] = x;
    return;
  }

  while (a.length <= i) {
    a.push(o.$traits.cls.$fill);
  }

  store(a, i, x);
}

/**
 * What pop and shift give of an empty Vector, as TypedVectorConstants'
 * undefinedValue: undefined for objects, else the fill value, 0.
 */
const empty = (v: AsObject): Value =>
  v.$traits.cls.$fill === null ? undefined : v.$traits.cls.$fill;

/** A Vector class's element conversion and fill value, kept on the class for its natives. */
function prepareVector(
  rt: Runtime,
  cls: AsObject,
  convert: (rt: Runtime, cls: AsObject, v: Value) => Value,
  fill: Value,
): void {
  if (!cls.$convert) {
    cls.$convert = convert;
    cls.$fill = cls.$param === "float" ? rt.float(0) : fill;
    cls.$rt = rt;
    if (cls.$param === "float") {
      cls.$convert = (rt: Runtime, _cls: AsObject, value: Value) => rt.toNumber(value);
      cls.$it.getIndex = (o: AsObject, i: number, rt: Runtime) => {
        const a: FloatVector = o.$a;
        if (i >= a.length) {
          throw rt.error("RangeError", 1125, i, a.length);
        }

        return rt.float(a.data[i]);
      };
      cls.$it.setIndex = (o: AsObject, i: number, value: Value, rt: Runtime) =>
        setFloatElement(rt, o, i, rt.toNumber(value));
      floatSearchMethods(rt, cls);
    }
  }
}

/** Vector.<T>: the specialized classes for int, uint and Number, else Vector$object's for T; made once each. */
function vectorOf(rt: Runtime, param: AsObject | null): AsObject {
  const made = rt.vectorClasses.get(param);
  if (made) {
    return made;
  }

  const cls = makeVector(rt, param);
  rt.vectorClasses.set(param, cls);
  return cls;
}

function makeVector(rt: Runtime, param: AsObject | null): AsObject {
  const kind =
    param === null
      ? "Vector$object"
      : param.$it.name === "int"
        ? "Vector$int"
        : param.$it.name === "uint"
          ? "Vector$uint"
          : param.$it.name === "Number"
            ? "Vector$double"
            : "Vector$object";
  // The specialized classes are internal to their package.
  const base = rt.resolve(rt.cls(rt.ns(1, VEC), kind));
  const [, convert, fill] = VECTORS.find(([k]) => k === kind) ?? VECTORS[3];
  prepareVector(rt, base, convert, fill);
  if (kind !== "Vector$object" || param === null) {
    return base;
  }

  let cls = rt.specialized.get(param);
  if (!cls) {
    cls = rt.specializeVector(base, param);
    prepareVector(rt, cls, convert, fill);
    rt.specialized.set(param, cls);
    // A class's instances, as coerce checks them, by the traits found once.
    const ref = cls.$param;
    if (typeof ref === "object") {
      const traits = param.$it;
      cls.$convert = (rt: Runtime, _cls: AsObject, v: Value) => {
        if (v === null || v === undefined) {
          return null;
        }

        return v.$traits === traits || rt.isInstanceOf(v, traits) ? v : rt.coerce(v, ref);
      };
    }
  }

  return cls;
}

/** Float vectors coerce search values to float; the generic object's AS3 methods do not. */
function floatSearchMethods(rt: Runtime, cls: AsObject): void {
  const proto = rt.objectTraits.instance();
  proto.$p = cls.$prototype;
  proto.$d.set("constructor", cls);
  proto.$dontEnum = new Set(["constructor", "indexOf", "lastIndexOf"]);
  cls.$prototype = proto;
  cls.$it.proto.$p = proto;
  for (const name of ["indexOf", "lastIndexOf"] as const) {
    const search = function (
      this: AsObject,
      value: Value,
      from: Value = name === "indexOf" ? 0 : 0x7fffffff,
    ): number {
      const needle = Math.fround(rt.toNumber(value));
      const raw = rt.toInt(from);
      const elements: FloatVector = this.$a;
      const start = raw < 0 ? Math.max(elements.length + raw, 0) : Math.min(raw, elements.length);
      if (name === "indexOf") {
        for (let i = start; i < elements.length; i++) {
          if (elements.data[i] === needle) {
            return i;
          }
        }
      } else {
        for (let i = Math.min(start, elements.length - 1); i >= 0; i--) {
          if (elements.data[i] === needle) {
            return i;
          }
        }
      }

      return -1;
    };
    Object.assign(search, { $min: 1, $max: 2, $length: 2 });
    const binding = cls.$it.find(qname(namespace(NS_Public, AS3), name));
    cls.$it.proto[methodKey(binding >> 3)] = search;
    cls.$it.proto[boundKey(binding >> 3)] = search;
    proto.$d.set(name, rt.newFunctionObject(search, null));
  }
}
