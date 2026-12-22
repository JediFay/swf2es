// What a for-in goes through, as avmplus' nextNameIndex: an Array's or a
// Vector's elements by index up to their length at each step, then the
// object's other names, each kept in a slot for as long as it is there, as
// in avmplus' hashtable, so that names come and go during a for-in without
// moving the others.

import type { AsObject, Value } from "./descriptors.js";
import { DictionaryKeys, NAMED } from "./dictionary-keys.js";
import { type DynamicProperties, GONE, type Walk } from "./dynamic-properties.js";
import { Namespace } from "./names.js";
import { FloatVector } from "./natives/float-vector.js";
import type { Runtime } from "./runtime.js";
import { firstAtOrAfter, hashed, indicesOf, retake, type SparseIndices } from "./sparse-indices.js";
import type { Traits } from "./traits.js";

/**
 * What for-ins over one object keep apart from its names: elements are
 * walked by index and get no slots. Its dynamic properties keep their
 * names' slots themselves (dynamic-properties.ts), and a Dictionary its
 * keys' (dictionary-keys.ts), by the same rules, as avmplus' hashtable.
 */
export interface Enumeration {
  /** A sparse Array's indices, while a for-in walks it. */
  sparse?: SparseIndices;
  /** Whether a long Array looked held as a dictionary when its last for-in started (see noteScattered). */
  scattered?: boolean;
}

/**
 * How many Arrays keep sparse indices, across runtimes, so that a for-in
 * over a dense one, as nearly all are, never looks for them. One collected
 * while it keeps them, its for-in left off, is never taken off: then they
 * are looked for, as before.
 */
let sparseKept = 0;

/**
 * The Array whose sparse indices a for-in last took or went on by, and
 * those, so that each of its steps past a gap finds them without a lookup
 * in the WeakMap. Let go when they are dropped; until then held, as
 * lastStep holds its object.
 */
let sparseOwner: AsObject = null;
let ownerSparse: SparseIndices | null = null;

/**
 * The Array a for-in walks whose elements look held as a dictionary by the
 * engine (see scattered), or is walked by its sparse indices, or null: its
 * steps look them up apart from every other Array's, and do not take the
 * quick step. Noted when its for-in starts, takes or goes on by its
 * indices, or comes back to it from another's, and let go when it ends;
 * until then held, as sparseOwner is.
 */
let scatteredOwner: AsObject = null;

/**
 * The long Array whose for-in last noted it not held as a dictionary
 * (noteScattered), so that an outer for-in over it, coming back to it at
 * each step, needs no lookup in the WeakMap to know. Let go as
 * scatteredOwner is.
 */
let denseOwner: AsObject = null;

/** Drop the sparse indices `o` keeps, if any: its for-in is over, or another starts. */
function dropSparse(enumerating: WeakMap<object, Enumeration>, o: AsObject): void {
  if (sparseKept === 0) {
    return;
  }

  const e = enumerating.get(o);
  if (e?.sparse !== undefined) {
    e.sparse = undefined;
    sparseKept--;
  }

  if (o === sparseOwner) {
    sparseOwner = null;
    ownerSparse = null;
  }
}

/** A name a for-in goes through: a string, or an object a Dictionary is keyed by. */
export type EnumeratedName = string | object;

/** The names below this come back from a for-in as numbers: avmplus' int atoms, of 29 bits. */
export const INT_ATOM_LIMIT = 0x10000000;

/** An object's own names, its elements' included, then its dynamic properties' and a Dictionary's keys. */
export function ownNames(o: AsObject): EnumeratedName[] {
  const names: EnumeratedName[] = [];
  if (o.$a instanceof FloatVector) {
    for (let i = 0; i < o.$a.length; i++) {
      names.push(String(i));
    }
  } else if (o.$a !== undefined) {
    for (const i of Object.keys(o.$a)) {
      names.push(i);
    }
  }

  if (o.$d) {
    names.push(...o.$d.keys());
  }

  if (o.$keys !== undefined) {
    for (const k of o.$keys.keys()) {
      names.push(k);
    }
  }

  return names;
}

/**
 * Notes whether long Array `o`, whose elements are `a`, looks held as a
 * dictionary (see scattered), as scatteredOwner, else as denseOwner. Found when a for-in over
 * it starts (`starting`) and kept, so that the for-in coming back to `o`
 * from another's, as an outer one does at each step while its body walks
 * something else, looks it up in the WeakMap rather than through the
 * Array's first indices again. An Array that turns sparse or dense during
 * the walk keeps what it started with: that costs time, no result.
 */
function noteScattered(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[] | FloatVector,
  starting: boolean,
): void {
  if (a instanceof FloatVector) {
    return;
  }

  let e = enumerating.get(o);
  let apart = starting ? undefined : e?.scattered;
  if (apart === undefined) {
    apart = scattered(a);
    if (e === undefined) {
      e = {};
      enumerating.set(o, e);
    }

    e.scattered = apart;
  }

  if (apart) {
    scatteredOwner = o;
  } else {
    denseOwner = o;
    if (o === scatteredOwner) {
      scatteredOwner = null;
    }
  }
}

/**
 * The name of `o`, not a Dictionary, at a for-in's index among the names
 * past its elements, the index less their length.
 */
export function enumerated(o: AsObject, at: number, index: number): string | number {
  // The slots the step itself went through, without looking them up again.
  const walk =
    o === lastStep.o && index === lastStep.index && lastStep.walk !== null
      ? lastStep.walk
      : walkOf(o);
  return walk?.slots[at - 1] ?? unslotted(index);
}

/**
 * The name at a for-in's index that no slot holds: an element's, where the
 * index is negative, one a step by a sparse Array's indices gave (see
 * stepBy), found here so that the names of every other step are looked up
 * as before; else none.
 */
function unslotted(index: number): string | number {
  if (index >= 0) {
    return "";
  }

  const element = -index - 1;
  return element < INT_ATOM_LIMIT ? element : String(element);
}

/**
 * The value of the element a step by a sparse Array's indices gave at
 * for-in index `index`, negative, if `o` reads its elements as an Array
 * does (`plain`) and it is still there; else `missing`.
 */
export function sparseElement(o: AsObject, index: number, plain: boolean, missing: Value): Value {
  return plain ? scatteredElement(o.$a, -index - 1, missing) : missing;
}

/**
 * Element `element` of `a`, an Array a for-in walks that the engine holds
 * as a dictionary (see scattered), or `missing` for a hole: read here,
 * apart from where every other Array's are.
 */
function scatteredElement(a: Value[], element: number, missing: Value): Value {
  const value = a[element];
  return value !== undefined || element in a ? value : missing;
}

/** The value of `o`'s dynamic property `name`, or `missing` without one. */
function dynamicValue(o: AsObject, name: string, missing: Value): Value {
  const d: DynamicProperties | null | undefined = o.$d;
  if (!d) {
    return missing;
  }

  const value = d.get(name);
  return value !== undefined || d.has(name) ? value : missing;
}

/** The name of the element at a for-in's index, as a property's. */
export const elementName = (index: number) => String(index < 0 ? -index - 1 : index - 1);

function walkOf(o: AsObject): Walk | null {
  const d: DynamicProperties | null | undefined = o.$d;
  return d ? d.walk : null;
}

/**
 * The index after `index` of an enumerable name of `o`, or 0. As avmplus'
 * ArrayObject and TypedVectorObject, the elements come first, by their
 * length at each step, not when the for-in started, so it goes on through
 * those pushed or filled in during it; then the other names, whose indices
 * come after the elements' length, which moves them if it changes then.
 */
export function nextIndex(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  index: number,
): number {
  // What the last step read of the object stands: past its first step, no need to look again.
  const known = o === lastStep.o && index === lastStep.index;
  stepKnown = known;
  let a: Value[] | FloatVector | undefined;
  if (known) {
    a = lastStep.elements;

    // The element right after the last, there and not hidden: nearly every
    // step. Not over an Array walked by its sparse indices, where the one
    // after is a hole nearly every time, nor one held as a dictionary
    // (scatteredOwner, which the step that made an Array sparseOwner made
    // it too).
    if (
      a !== undefined &&
      lastStep.hidden === undefined &&
      index < a.length &&
      o !== scatteredOwner &&
      index in a
    ) {
      lastStep.index = index + 1;
      return index + 1;
    }
  } else {
    a = o.$a;
    lastStep.elements = a;
    lastStep.walk = null;
    if (a !== undefined) {
      // Not the keys of a Dictionary whose for-in was left off.
      lastStep.keys = null;
    }
  }

  const next =
    a === undefined
      ? nextOfNames(o, index, known)
      : nextOfElements(enumerating, o, a, index, known);
  if (next === 0) {
    letGo();
  } else {
    lastStep.o = o;
    lastStep.index = next;
    if (!known) {
      lastStep.hidden = o.$dontEnum;
      lastStep.traits = o.$traits;
    }
  }

  return next;
}

/**
 * As nextIndex, over an object without elements: a Dictionary by its keys,
 * any other by the names of its dynamic properties.
 */
function nextOfNames(o: AsObject, index: number, known: boolean): number {
  // One is a Dictionary or not for good: past its first step, no need to look again.
  const keys = known ? lastStep.keys : dictionaryKeys(o);
  lastStep.keys = keys;
  return keys !== null ? keys.next(o, index) : nextNameIndex(o, index, index === 0, known);
}

function dictionaryKeys(o: AsObject): DictionaryKeys | null {
  const keys = o?.$keys;
  return keys instanceof DictionaryKeys ? keys : null;
}

/**
 * The keys of Dictionary `o` at a for-in's index, which hold its names and
 * values there; null for any other object.
 */
export function dictionaryAt(o: AsObject, index: number): DictionaryKeys | null {
  return o === lastStep.o && index === lastStep.index ? lastStep.keys : dictionaryKeys(o);
}

/**
 * The step a for-in last took: the object, the index it gave, and what the
 * step read of the object: its elements, its hidden names, its traits and
 * its keys if a Dictionary, so that the next step and the nextName and
 * nextValue right after it need not read them again. The steps of every
 * for-in go through this one code, over objects of every class, where the
 * engine finds each of those by a lookup, several to a step: more than the
 * step itself costs. Let go when a for-in ends.
 *
 * What it keeps must stand for as long as the object is the same: one
 * without elements never gains them, and its traits and whether it is a
 * Dictionary are for good; whoever gives an object other elements, or its
 * first hidden name, says so (forgetStep).
 */
const lastStep: {
  o: AsObject;
  index: number;
  /** Its elements, undefined for an object without any. */
  elements: Value[] | FloatVector | undefined;
  /** Its names hidden from for-ins, undefined while it has had none. */
  hidden: Set<string> | undefined;
  traits: Traits | undefined;
  keys: DictionaryKeys | null;
  /** The slots of the names it went through, past any elements: the object's, as they never change. */
  walk: Walk | null;
} = {
  o: null,
  index: 0,
  elements: undefined,
  hidden: undefined,
  traits: undefined,
  keys: null,
  walk: null,
};

/**
 * Whether the step nextIndex is taking goes on from the last, so that the
 * last one's hidden names are its object's: else they are read from the
 * object, by a step that comes to ask, which one over an object with
 * nothing to go through never does.
 */
let stepKnown = false;

function hiddenOf(o: AsObject): Set<string> | undefined {
  return stepKnown ? lastStep.hidden : o.$dontEnum;
}

/**
 * `o` has other elements than it had (its storage, not what is in it), or
 * its first hidden name: a for-in's next step over it reads them again.
 */
export function forgetStep(o: AsObject): void {
  if (o === lastStep.o) {
    letGo();
  }
}

/**
 * The names an arguments object hides when made, callee alone: one set for
 * them all, as making a Set for each cost a call of such a method more
 * than the rest of its arguments did, till ownHidden gives one its own.
 */
export const ARGUMENTS_HIDDEN: ReadonlySet<string> = new Set(["callee"]);

/** `o`'s hidden names, to change: its own, copied first if they are the arguments objects' shared ones. */
export function ownHidden(o: AsObject): Set<string> | undefined {
  if (o.$dontEnum === ARGUMENTS_HIDDEN) {
    o.$dontEnum = new Set(ARGUMENTS_HIDDEN);
    // A for-in's step keeps the set it read.
    forgetStep(o);
  }

  return o.$dontEnum;
}

/** The for-in is over: nothing of its object is kept, which would hold its class and all that hangs on it. */
function letGo(): void {
  lastStep.o = null;
  lastStep.elements = undefined;
  lastStep.hidden = undefined;
  lastStep.traits = undefined;
  lastStep.keys = null;
  lastStep.walk = null;
}

/**
 * Whether a for-in's step over `o` at `index` goes on from the last one
 * nextIndex gave, so that `o` is an ordinary object: no hook, no QName.
 */
export function continues(o: Value, index: number): boolean {
  return o === lastStep.o && index === lastStep.index;
}

/**
 * The value at `index` of the step a for-in took over `o`, if it goes on
 * from the last: an Array's element that is there, `plain` the traits of
 * an Array, a Vector's element, a Dictionary's key's value, or the value
 * of a dynamic property of an object without elements; else `missing`.
 * What nearly every value a for each reads, with one look at the step.
 */
export function stepValue(
  o: AsObject,
  index: number,
  plain: Traits | null,
  missing: Value,
  rt: Runtime,
): Value {
  if (o !== lastStep.o || index !== lastStep.index) {
    return missing;
  }

  const a = lastStep.elements as Value[] | undefined;
  if (a === undefined) {
    const keys = lastStep.keys;
    let name: string | undefined;
    if (keys !== null) {
      const value = keys.valueAt(index);
      if (value !== NAMED) {
        return value;
      }

      name = keys.nameAt(index) as string;
    } else {
      name = lastStep.walk?.slots[index - 1] as string | undefined;
    }

    return name === undefined ? missing : dynamicValue(o, name, missing);
  }

  if (index > a.length) {
    return missing;
  }

  const traits = lastStep.traits;
  if (traits !== plain) {
    // A Vector's element, by its class's hook, as nextValue reads it.
    const get = traits?.getIndex;
    return get !== undefined && index > 0 ? get(o, index - 1, rt) : missing;
  }

  // A step by a sparse Array's indices (see stepBy).
  if (index < 0) {
    return scatteredElement(a, -index - 1, missing);
  }

  const element = index - 1;
  if (o === scatteredOwner) {
    return scatteredElement(a, element, missing);
  }

  // A hole reads undefined too: only then is `in` asked.
  const value = a[element];
  return value !== undefined || element in a ? value : missing;
}

/** The elements of `o` at a for-in's index, whose length is where those end and its other names start. */
export function elementsAt(o: AsObject, index: number): Value[] | FloatVector | undefined {
  return o === lastStep.o && index === lastStep.index ? lastStep.elements : o?.$a;
}

/** The traits of `o` at a for-in's index. */
export function traitsAt(o: AsObject, index: number): Traits | undefined {
  return o === lastStep.o && index === lastStep.index ? lastStep.traits : o?.$traits;
}

/** As nextIndex, over an object with elements. */
function nextOfElements(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[] | FloatVector,
  index: number,
  known: boolean,
): number {
  // The start of a for-in, or a step from a negative index: both off the
  // path of a step over elements, which this one comparison is all of.
  if (index <= 0) {
    const next = startOrGoOn(enumerating, o, a, index, known);
    if (index < 0) {
      return next;
    }
  } else if (!known && o !== scatteredOwner && o !== denseOwner && a.length > SCATTERED_LENGTH) {
    noteScattered(enumerating, o, a, false);
  }

  const length = a.length;
  if (index < length) {
    const next =
      o === scatteredOwner
        ? nextScatteredElement(enumerating, o, a as Value[], index)
        : nextElement(enumerating, o, a, index);
    if (next !== 0) {
      return next;
    }
  }

  const at = index > length ? index - length : 0;

  // An Array that has never had other names needs no list of them.
  const next = at === 0 && !o.$d?.size ? 0 : nextNameIndex(o, at, false, known);
  if (next === 0) {
    // The for-in is over: its indices go with it.
    dropSparse(enumerating, o);
    if (o === scatteredOwner) {
      scatteredOwner = null;
    }

    if (o === denseOwner) {
      denseOwner = null;
    }

    return 0;
  }

  return length + next;
}

/** After this many holes in a row, the next element is found by an Array's indices, so that a sparse one stays cheap. */
const HOLE_SCAN_LIMIT = 16;

/**
 * The index a for-in goes on from once it is given the first element of `o`
 * at or after `from`, or 0 without one: one more than the element's, or
 * that negated (see stepBy).
 */
function nextElement(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[] | FloatVector,
  from: number,
): number {
  const length = a.length;
  if (a instanceof FloatVector) {
    return from < length ? from + 1 : 0;
  }

  if (enumerable(o, a, from)) {
    return from + 1;
  }

  if (sparseKept !== 0 && keptSparse(enumerating, o)) {
    return stepBy(o, a, ownerSparse as SparseIndices, from);
  }

  // From the hole at `from`, up to HOLE_SCAN_LIMIT of them one by one.
  const scanned = Math.min(length, from + HOLE_SCAN_LIMIT);
  for (let i = from + 1; i < scanned; i++) {
    if (enumerable(o, a, i)) {
      return i + 1;
    }
  }

  return scanned === length ? 0 : stepBy(o, a, takeSparse(enumerating, o, a), scanned);
}

/**
 * As nextElement, over elements the engine holds as a dictionary (see
 * scattered): the same steps, with lookups of their own.
 */
function nextScatteredElement(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[],
  from: number,
): number {
  if (scatteredEnumerable(o, a, from)) {
    return from + 1;
  }

  if (sparseKept !== 0 && keptSparse(enumerating, o)) {
    return stepBy(o, a, ownerSparse as SparseIndices, from);
  }

  const length = a.length;
  const scanned = Math.min(length, from + HOLE_SCAN_LIMIT);
  for (let i = from + 1; i < scanned; i++) {
    if (scatteredEnumerable(o, a, i)) {
      return i + 1;
    }
  }

  return scanned === length ? 0 : stepBy(o, a, takeSparse(enumerating, o, a), scanned);
}

/** Whether `o` keeps sparse indices, then sparseOwner's, as ownerSparse, and scatteredOwner. */
function keptSparse(enumerating: WeakMap<object, Enumeration>, o: AsObject): boolean {
  if (o !== sparseOwner) {
    const sparse = enumerating.get(o)?.sparse;
    if (sparse === undefined) {
      return false;
    }

    sparseOwner = o;
    ownerSparse = sparse;
  }

  scatteredOwner = o;
  return true;
}

/** Take the indices of sparse Array `o` for the for-in over it. */
function takeSparse(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[],
): SparseIndices {
  let keeper = enumerating.get(o);
  if (keeper === undefined) {
    keeper = {};
    enumerating.set(o, keeper);
  }

  sparseKept++;
  const indices = indicesOf(a, 0);
  const sparse: SparseIndices = {
    indices,
    length: a.length,
    at: -1,
    given: -1,
    sinceTaken: 0,
    retaken: false,
    hashed: hashed(indices),
  };
  keeper.sparse = sparse;
  sparseOwner = o;
  ownerSparse = sparse;
  scatteredOwner = o;
  return sparse;
}

/**
 * The index a for-in goes on from after the first element of `o` at or
 * after `from` by its sparse indices, or 0. Where avmplus walks the Array
 * by index, that is one more than the element's, and the next step first
 * asks whether the hole right after it was filled, as avmplus reaches one
 * filled during the walk. Where avmplus walks its hashtable, such an
 * element is reached or not by where it hashes, which no order of indices
 * follows, and asking is a miss in the engine's dictionary-mode elements,
 * a third of what a step cost: the index given is negative, the element's
 * plus one negated, so that the next step comes straight back to the
 * indices (startOrGoOn), told apart by the comparison with 0 every step
 * makes already.
 */
function stepBy(o: AsObject, a: Value[], sparse: SparseIndices, from: number): number {
  const i = nextSparse(o, a, sparse, from);
  if (i < 0) {
    return 0;
  }

  return sparse.hashed ? -(i + 1) : i + 1;
}

/**
 * What nextOfElements does first at a for-in's start, index 0: the indices
 * and the deleted names' slots a for-in left off kept are let go. From a
 * negative index, one stepBy gave, the whole step, by the indices alone,
 * then the Array's other names.
 */
function startOrGoOn(
  enumerating: WeakMap<object, Enumeration>,
  o: AsObject,
  a: Value[] | FloatVector,
  index: number,
  known: boolean,
): number {
  if (index === 0) {
    dropSparse(enumerating, o);
    walkOf(o)?.freeDeleted();
    if (a.length > SCATTERED_LENGTH) {
      noteScattered(enumerating, o, a, true);
    } else if (o === scatteredOwner) {
      scatteredOwner = null;
    }

    return 0;
  }

  const from = -index;
  let next = 0;
  if (from < a.length) {
    scatteredOwner = o;
    if (o === sparseOwner) {
      next = stepBy(o, a as Value[], ownerSparse as SparseIndices, from);
    } else {
      const sparse = sparseKept !== 0 ? enumerating.get(o)?.sparse : undefined;
      if (sparse !== undefined) {
        sparseOwner = o;
        ownerSparse = sparse;
        next = stepBy(o, a as Value[], sparse, from);
      } else {
        // Dropped when another for-in over the Array started: taken again from here.
        next =
          o === scatteredOwner
            ? nextScatteredElement(enumerating, o, a as Value[], from)
            : nextElement(enumerating, o, a, from);
      }
    }
  }

  // Past the last element, as a step from the Array's length.
  return next !== 0 ? next : nextOfElements(enumerating, o, a, a.length, known);
}

/**
 * The first element of `o` at or after `from` by its indices, brought up to
 * a length grown or shrunk since. One of them gone was deleted, or moved by
 * a reorder such as reverse: the first time, and then once as many have
 * been given since as a sixteenth of them, they are taken again, so that
 * one moved is found; between, those gone are passed over, so that a for-in
 * deleting ahead of itself stays linear. As in avmplus' hashtable, which a
 * sparse Array keeps its elements in, one moved may then be missed.
 */
function nextSparse(o: AsObject, a: Value[], sparse: SparseIndices, from: number): number {
  const length = a.length;
  if (length > sparse.length) {
    if (length - sparse.length <= HOLE_SCAN_LIMIT * HOLE_SCAN_LIMIT) {
      for (let i = sparse.length; i < length; i++) {
        if (i in a) {
          sparse.indices.push(i);
        }
      }
    } else {
      // Appended one by one: spread as arguments, many would overflow the stack.
      indicesOf(a, sparse.length, sparse.indices);
    }

    sparse.length = length;
  } else if (length < sparse.length) {
    retake(a, sparse);
  }

  let j = sparse.given === from - 1 ? sparse.at + 1 : firstAtOrAfter(sparse.indices, from);
  const apart = o === scatteredOwner;
  while (j < sparse.indices.length) {
    const i = sparse.indices[j];
    if (apart ? scatteredEnumerable(o, a, i) : enumerable(o, a, i)) {
      sparse.at = j;
      sparse.given = i;
      sparse.sinceTaken++;
      return i;
    }

    if (!sparse.retaken || sparse.sinceTaken * 16 >= sparse.indices.length) {
      retake(a, sparse);
      sparse.retaken = true;
      j = firstAtOrAfter(sparse.indices, from);
    } else {
      j++;
    }
  }

  return -1;
}

/** Whether element `i` of `o`, the object nextIndex steps over, is there and not hidden. */
function enumerable(o: AsObject, a: Value[], i: number): boolean {
  const hidden = hiddenOf(o);
  return i in a && (hidden === undefined || !hidden.has(String(i)));
}

/** As enumerable, over elements the engine holds as a dictionary (see scattered). */
function scatteredEnumerable(o: AsObject, a: Value[], i: number): boolean {
  const hidden = hiddenOf(o);
  return i in a && (hidden === undefined || !hidden.has(String(i)));
}

/** An Array no longer than this is held as a dictionary by the engine only after odd writes (see scattered). */
const SCATTERED_LENGTH = 1024;

/** How many of an Array's first indices scattered looks through for a run of HOLE_SCAN_LIMIT holes. */
const SCATTERED_PROBE = 2 * HOLE_SCAN_LIMIT + 1;

/**
 * Whether `a` looks like an Array the engine holds as a dictionary, as it
 * holds one written past a gap of a thousand or so: longer than that, with
 * a run of HOLE_SCAN_LIMIT holes among its first indices. Its elements are
 * then looked up apart (scatteredEnumerable, scatteredElement): once the
 * engine has seen such an Array at one place in the code, its lookups
 * there go a slow way for every Array, five times slower, for good. Which
 * way an Array goes changes no result: one that looks otherwise than it
 * is costs time, no more. The engine also holds as a dictionary some this
 * calls dense, such as a dense head followed by far elements, or a short
 * Array after many deletes: those still share the other Arrays' lookups.
 */
function scattered(a: Value[]): boolean {
  let run = 0;
  for (let i = 0; i < SCATTERED_PROBE; i++) {
    if (i in a) {
      run = 0;
      if (SCATTERED_PROBE - i - 1 < HOLE_SCAN_LIMIT) {
        return false;
      }
    } else if (++run === HOLE_SCAN_LIMIT) {
      return true;
    }
  }

  return false;
}

/**
 * The index after `index` among the names of `o` but its elements, or 0,
 * `starting` a for-in over it.
 */
function nextNameIndex(o: AsObject, index: number, starting: boolean, known: boolean): number {
  // As the prototypes a for-in goes on to, whose methods are all hidden:
  // nothing to go through, and no slots to keep for it.
  if (index === 0 && !anyEnumerable(o)) {
    return 0;
  }

  const walk =
    index === 0
      ? (o.$d as DynamicProperties).startWalk(starting)
      : known && lastStep.walk !== null
        ? lastStep.walk
        : walkOf(o);
  lastStep.walk = walk;
  if (walk === null) {
    return 0;
  }

  // A name deleted since the for-in started is passed over.
  const slots = walk.slots;
  const live = walk.live;
  const hidden = hiddenOf(o);
  for (let i = index; i < slots.length; i++) {
    if (live[i] !== GONE && (hidden === undefined || !hidden.has(slots[i] as string))) {
      return i + 1;
    }
  }

  return 0;
}

/**
 * Whether prototype `p` has nothing a for-in goes through, as most have:
 * no names but hidden methods, no elements, keys or hook. Then a for-in
 * passes over it with nothing to set up, as one starting over it does
 * nothing, but for an Array's, whose start frees its deleted names'
 * slots: one that has kept slots is left to that.
 */
export function walkless(p: AsObject): boolean {
  const d: DynamicProperties | null | undefined = p.$d;
  if (d === null || d === undefined || (d.size !== 0 && !d.allHidden)) {
    return false;
  }

  const a: Value[] | FloatVector | undefined = p.$a;
  return (
    (a === undefined || (a.length === 0 && d.walk === null)) &&
    p.$keys === undefined &&
    p.$local === undefined &&
    !p.$traits?.properties
  );
}

/** Whether any dynamic property of `o` is not hidden. */
function anyEnumerable(o: AsObject): boolean {
  const d: DynamicProperties | null | undefined = o.$d;
  if (!d?.size || d.allHidden) {
    return false;
  }

  // Fewer hidden than there are names leaves one shown, whatever else is hidden.
  const hidden: Set<string> | undefined = o.$dontEnum;
  if (hidden === undefined || hidden.size < d.size) {
    return true;
  }

  for (const name of d.keys()) {
    if (!hidden.has(name)) {
      return true;
    }
  }

  d.allHidden = true;
  return false;
}

/**
 * A Namespace or QName, which enumerate "uri" and the name this gives
 * ("prefix" or "localName"), as avmplus' nextName does; else null.
 */
export function pairOf(o: Value): string | null {
  if (o instanceof Namespace) {
    return "prefix";
  }

  return typeof o === "object" && o !== null && o.$local !== undefined ? "localName" : null;
}

export const pairIndex = (index: number) => (index < 2 ? index + 1 : 0);
