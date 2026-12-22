// AMF3, as avmplus' AvmPlusObjectOutput and AvmPlusObjectInput write and
// read it for ByteArray's writeObject and readObject: the markers, 29-bit
// references, and the string, object and traits tables, fresh for each
// call. A number is an integer if it is one of avmplus' int atoms: whole,
// not -0, and within 29 bits (avmshell is a 32-bit build). Doubles and
// Vector elements are big-endian whatever the ByteArray's byte order: avmplus
// writes AMF through a wrapper of its own.
// Dates too, as a reference or their time, Dictionaries, by name or object
// key, XML, as a reference or its toXMLString, and an IExternalizable by
// its writeExternal and readExternal.
//
// Translated from avmplus' core/AvmSerializer.cpp, this file is subject to
// the Mozilla Public License, v. 2.0: http://mozilla.org/MPL/2.0/.

import type { AsObject, TypeRef, Value } from "./descriptors.js";
import { FloatValue } from "./float.js";
import { NS_PackageInternal, NS_Public, namespace, publicQname, qname } from "./names.js";
import { type Bytes, bytesOf } from "./natives/bytes.js";
import { xmlToXMLString } from "./natives/xml/strings.js";
import type { Runtime } from "./runtime.js";
import { methodKey, slotKey, type Traits } from "./traits.js";
import { fromUtf8, utf8 } from "./utf8.js";

const kUndefined = 0;
const kNull = 1;
const kFalse = 2;
const kTrue = 3;
const kInteger = 4;
const kDouble = 5;
const kString = 6;
const kXmlDocument = 7;
const kDate = 8;
const kArray = 9;
const kObject = 10;
const kXml = 11;
const kByteArray = 12;
const kVectorInt = 13;
const kVectorUint = 14;
const kVectorDouble = 15;
const kVectorObject = 16;
const kDictionary = 17;
const kFloat = 21;
const kVectorFloat = 18;

const VECTOR_KINDS: Record<string, number> = {
  "__AS3__.vec::Vector$int": kVectorInt,
  "__AS3__.vec::Vector$uint": kVectorUint,
  "__AS3__.vec::Vector$double": kVectorDouble,
};

const KIND_OBJECT = 0;
const KIND_DATE = 1;
const KIND_ARRAY = 2;
const KIND_BYTEARRAY = 3;
const KIND_DICTIONARY = 4;
const KIND_XML = 5;
const KIND_XMLDOCUMENT = 6;

const READ_SLOT = 0;
const READ_GETTER = 1;
const READ_GET = 2;

const SET_SLOT_ANY = 0;
const SET_SLOT_INT = 1;
const SET_SLOT_UINT = 2;
const SET_SLOT_NUMBER = 3;
const SET_SLOT_BOOL = 4;
const SET_SLOT_STRING = 5;
const SET_SLOT_OBJECT = 6;
const SET_SLOT_CLASS = 7;
const SET_SLOT_COERCE = 8;
const SET_DYNAMIC = 9;
const SET_FALLBACK = 10;

interface SealedReader {
  readonly name: string;
  readonly key: string;
  readonly mode: number;
}

interface SealedCache {
  readonly apiVersion: number;
  readonly fields: SealedReader[];
}

interface ReaderSlot {
  readonly mode: number;
  readonly key: string;
  readonly type: TypeRef;
  acceptedTraits: Traits | null;
}

interface ReaderTraitsCache {
  readonly apiVersion: number;
  readonly slots: Map<string, ReaderSlot>;
}

const traitKindCache = new WeakMap<Traits, number>();
const sealedWriterCache = new WeakMap<Traits, SealedCache>();
const readerTraitsCache = new WeakMap<Traits, ReaderTraitsCache>();

function traitKind(traits: Traits): number {
  const cached = traitKindCache.get(traits);
  if (cached !== undefined) {
    return cached;
  }

  let kind = KIND_OBJECT;
  if (isA(traits, "Date")) {
    kind = KIND_DATE;
  } else if (isA(traits, "Array")) {
    kind = KIND_ARRAY;
  } else if (isA(traits, "flash.utils::ByteArray")) {
    kind = KIND_BYTEARRAY;
  } else {
    const vec = vectorKind(traits);
    if (vec !== 0) {
      kind = vec;
    } else if (isA(traits, "flash.utils::Dictionary")) {
      kind = KIND_DICTIONARY;
    } else if (isA(traits, "XML")) {
      kind = KIND_XML;
    } else if (isA(traits, "flash.xml::XMLDocument")) {
      kind = KIND_XMLDOCUMENT;
    }
  }

  traitKindCache.set(traits, kind);
  return kind;
}

function sealedReadersOf(rt: Runtime, traits: Traits): SealedReader[] {
  const cached = sealedWriterCache.get(traits);
  if (cached !== undefined && cached.apiVersion === rt.apiVersion) {
    return cached.fields;
  }

  const fields: SealedReader[] = [];
  const hooked = traits.properties !== null;
  for (let t: Traits | null = traits; t; t = t.base) {
    for (const [name, list] of t.bindings) {
      for (const b of list) {
        const kind = b.value & 7;
        const isPublic = b.ns.kind === NS_Public && b.ns.uri === "" && b.version <= rt.apiVersion;
        if (isPublic && (kind === 2 || kind === 7) && !traits.isTransient(b.value)) {
          if (hooked) {
            fields.push({ name, key: "", mode: READ_GET });
          } else {
            const resolved = traits.find(publicQname(name, rt.userVersions));
            const rkind = resolved & 7;
            if (rkind === 2 || rkind === 3) {
              fields.push({ name, key: slotKey(resolved >> 3), mode: READ_SLOT });
            } else if (rkind === 5 || rkind === 7) {
              fields.push({ name, key: methodKey(resolved >> 3), mode: READ_GETTER });
            } else {
              fields.push({ name, key: "", mode: READ_GET });
            }
          }
        }
      }
    }
  }

  sealedWriterCache.set(traits, { apiVersion: rt.apiVersion, fields });
  return fields;
}

function readerCacheFor(rt: Runtime, traits: Traits): ReaderTraitsCache {
  let cache = readerTraitsCache.get(traits);
  if (cache === undefined || cache.apiVersion !== rt.apiVersion) {
    cache = { apiVersion: rt.apiVersion, slots: new Map() };
    readerTraitsCache.set(traits, cache);
  }

  return cache;
}

function readerSlotIn(
  rt: Runtime,
  traits: Traits,
  cache: ReaderTraitsCache,
  name: string,
): ReaderSlot {
  const existing = cache.slots.get(name);
  if (existing !== undefined) {
    return existing;
  }

  let slot: ReaderSlot;
  if (traits.properties !== null) {
    slot = { mode: SET_FALLBACK, key: name, type: null, acceptedTraits: null };
  } else {
    const b = traits.find(publicQname(name, rt.userVersions));
    if (b !== 0) {
      const kind = b & 7;
      if (kind === 2) {
        const id = b >> 3;
        const type = traits.slotType(id);
        let mode: number;
        switch (type) {
          case null:
            mode = SET_SLOT_ANY;
            break;
          case "int":
            mode = SET_SLOT_INT;
            break;
          case "uint":
            mode = SET_SLOT_UINT;
            break;
          case "Number":
            mode = SET_SLOT_NUMBER;
            break;
          case "Boolean":
            mode = SET_SLOT_BOOL;
            break;
          case "String":
            mode = SET_SLOT_STRING;
            break;
          case "Object":
            mode = SET_SLOT_OBJECT;
            break;
          case "float":
          case "void":
            mode = SET_SLOT_COERCE;
            break;
          default:
            mode = SET_SLOT_CLASS;
            break;
        }

        slot = { mode, key: slotKey(id), type, acceptedTraits: null };
      } else {
        slot = { mode: SET_FALLBACK, key: name, type: null, acceptedTraits: null };
      }
    } else if (
      traits.dynamic &&
      !traits.refusesNames &&
      traits.setIndex === undefined &&
      traits === rt.objectTraits
    ) {
      slot = { mode: SET_DYNAMIC, key: name, type: null, acceptedTraits: null };
    } else {
      slot = { mode: SET_FALLBACK, key: name, type: null, acceptedTraits: null };
    }
  }

  cache.slots.set(name, slot);
  return slot;
}

/** A class's AMF3 description: its alias, its sealed properties, whether it is dynamic, and externalizable. */
interface ClassInfo {
  name: string;
  sealed: SealedReader[];
  dynamic: boolean;
  externalizable: boolean;
}

interface ReaderClassEntry {
  readonly name: string;
  readonly sealed: string[];
  readonly slots: ReaderSlot[];
  readonly dynamic: boolean;
  readonly externalizable: boolean;
  readonly cls: AsObject;
  readonly isPlainObject: boolean;
}

/**
 * Where an IExternalizable's writeExternal writes or its readExternal
 * reads, as flash.utils' ObjectOutput and ObjectInput see the stream: its
 * ByteArray, and the byte order and encoding of their own, big-endian AMF3
 * until set, whatever the ByteArray's.
 */
export interface ExternalStream {
  readonly bytes: Bytes;
  littleEndian: boolean;
  objectEncoding: number;
}

// IExternalizable's traits, by runtime: each writeObject describes its
// classes afresh, and looking the interface up by name each time cost AMF3
// a tenth of its time. Whether a class implements it is asked each time,
// as an interface it names may link only later.
const externalizableTraits = new WeakMap<Runtime, Traits>();

function isExternalizable(rt: Runtime, traits: Traits): boolean {
  let iface = externalizableTraits.get(rt);
  if (iface === undefined) {
    iface = rt.classNamed("flash.utils::IExternalizable").$it as Traits;
    externalizableTraits.set(rt, iface);
  }

  return traits.isSubtypeOf(iface);
}

/** One of flash.utils' internal ObjectOutput or ObjectInput, over `stream`. */
function externalStream(rt: Runtime, name: string, stream: ExternalStream): AsObject {
  const cls = rt.resolveName(qname(namespace(NS_PackageInternal, "flash.utils"), name));
  const o = rt.constructClass(cls, []);
  o.$amf = stream;
  return o;
}

/** The traits a class's instances have, and their superclasses', for tests of what a value is. */
function isA(traits: Traits, name: string): boolean {
  for (let t: Traits | null = traits; t; t = t.base) {
    if (t.name === name) {
      return true;
    }
  }

  return false;
}

/**
 * A double as avmplus writes one: NaN as 7FFFFFFF E0000000, the NaN its
 * constants and conversions give (avmshell: writeObject(NaN), Number("x")),
 * where JavaScript's is 7FF8 0000 0000 0000. A NaN that arithmetic made is
 * FFF8 0000 0000 0000 there, which no JavaScript number tells apart.
 */
function writeDouble(view: DataView, at: number, v: number): void {
  if (Number.isNaN(v)) {
    view.setUint32(at, 0x7fffffff, false);
    view.setUint32(at + 4, 0xe0000000, false);
  } else {
    view.setFloat64(at, v, false);
  }
}

/** flash.xml.XMLDocument, where a player defines it; null in avmshell. */
function xmlDocumentClass(rt: Runtime): AsObject | null {
  try {
    return rt.classNamed("flash.xml::XMLDocument");
  } catch {
    return null;
  }
}

/** The kind of Vector a value is, or 0. */
function vectorKind(traits: Traits): number {
  if (traits.cls?.$param === "float") {
    return kVectorFloat;
  }

  for (let t: Traits | null = traits; t; t = t.base) {
    const kind = VECTOR_KINDS[t.name];
    if (kind) {
      return kind;
    }

    if (t.name === "__AS3__.vec::Vector$object") {
      return kVectorObject;
    }
  }

  return 0;
}

/**
 * As ClassInfo's constructor for output: the public variables (not
 * constants) and the public accessors with both a getter and a setter, of
 * the traits and then their bases', but [Transient] ones.
 */
function classInfoOf(rt: Runtime, traits: Traits): ClassInfo {
  // An IExternalizable writes itself, and is read back as its alias's class.
  if (isExternalizable(rt, traits)) {
    const name = rt.aliasOf(traits);
    if (name === "") {
      throw rt.error("ArgumentError", 2004);
    }

    return { name, sealed: [], dynamic: traits.dynamic, externalizable: true };
  }

  return {
    name: rt.aliasOf(traits),
    sealed: sealedReadersOf(rt, traits),
    dynamic: traits.dynamic,
    externalizable: false,
  };
}

/** An AMF3 writer over a ByteArray, for one writeObject. */
export class Writer implements ExternalStream {
  private readonly strings = new Map<string, number>();
  private readonly objects = new Map<object, number>();
  private readonly traits = new Map<Traits, [number, ClassInfo]>();
  littleEndian = false;
  objectEncoding = 3;

  constructor(
    private readonly rt: Runtime,
    private readonly out: Bytes,
  ) {}

  get bytes(): Bytes {
    return this.out;
  }

  private u8(v: number): void {
    const at = this.out.shortWrite(1);
    this.out.buffer[at] = v;
  }

  /** As WriteUint29: 1 to 4 bytes; 2^29 and above a RangeError. */
  private uint29(ref: number): void {
    if (ref < 0x80) {
      const at = this.out.shortWrite(1);
      this.out.buffer[at] = ref;
    } else if (ref < 0x4000) {
      const at = this.out.shortWrite(2);
      const b = this.out.buffer;
      b[at] = ((ref >> 7) & 0x7f) | 0x80;
      b[at + 1] = ref & 0x7f;
    } else if (ref < 0x200000) {
      const at = this.out.shortWrite(3);
      const b = this.out.buffer;
      b[at] = ((ref >> 14) & 0x7f) | 0x80;
      b[at + 1] = ((ref >> 7) & 0x7f) | 0x80;
      b[at + 2] = ref & 0x7f;
    } else if (ref < 0x40000000) {
      const at = this.out.shortWrite(4);
      const b = this.out.buffer;
      b[at] = ((ref >> 22) & 0x7f) | 0x80;
      b[at + 1] = ((ref >> 15) & 0x7f) | 0x80;
      b[at + 2] = ((ref >> 8) & 0x7f) | 0x80;
      b[at + 3] = ref & 0xff;
    } else {
      throw this.rt.error("RangeError", 2006);
    }
  }

  private double(v: number): void {
    const at = this.out.shortWrite(8);
    writeDouble(this.out.view, at, v);
  }

  /** As WriteString: the empty string as 1, else a reference to it or its UTF-8. */
  string(s: string): void {
    const len = s.length;
    if (len === 0) {
      this.uint29(1);
      return;
    }

    const ref = this.strings.get(s);
    if (ref !== undefined) {
      this.uint29(ref << 1);
      return;
    }

    this.strings.set(s, this.strings.size);
    if (len <= 64) {
      let ascii = true;
      for (let i = 0; i < len; i++) {
        if (s.charCodeAt(i) >= 0x80) {
          ascii = false;
          break;
        }
      }

      if (ascii) {
        this.uint29((len << 1) | 1);
        const at = this.out.shortWrite(len);
        const b = this.out.buffer;
        for (let i = 0; i < len; i++) {
          b[at + i] = s.charCodeAt(i);
        }

        return;
      }
    }

    const bytes = utf8(s);
    this.uint29((bytes.length << 1) | 1);
    this.out.write(bytes);
  }

  /** A reference to an object already written, or false, adding it to the table. */
  private reference(o: object): boolean {
    const ref = this.objects.get(o);
    if (ref !== undefined) {
      this.uint29(ref << 1);
      return true;
    }

    this.objects.set(o, this.objects.size);
    return false;
  }

  /** As WriteAtom. */
  value(v: Value): void {
    const rt = this.rt;
    if (v instanceof FloatValue) {
      this.u8(kFloat);
      const at = this.out.shortWrite(4);
      this.out.view.setFloat32(at, v.value);
      return;
    }

    switch (typeof v) {
      case "undefined":
        this.u8(kUndefined);
        return;
      case "boolean":
        this.u8(v ? kTrue : kFalse);
        return;
      case "number":
        if ((v | 0) === v && (v !== 0 || 1 / v > 0) && v >= -0x10000000 && v < 0x10000000) {
          this.u8(kInteger);
          this.uint29(v & 0x1fffffff);
        } else {
          this.u8(kDouble);
          this.double(v);
        }
        return;
      case "string":
        this.u8(kString);
        this.string(v);
        return;
      default:
        break;
    }

    if (v === null) {
      this.u8(kNull);
      return;
    }

    // Functions are not serialized.
    if (v.$f) {
      this.u8(kUndefined);
      return;
    }

    const traits: Traits = rt.traitsOf(v);
    const kind = traitKind(traits);
    switch (kind) {
      case KIND_OBJECT:
        this.u8(kObject);
        this.object(v, traits);
        return;
      case KIND_ARRAY:
        this.u8(kArray);
        this.array(v);
        return;
      case KIND_BYTEARRAY:
        this.u8(kByteArray);
        if (!this.reference(v)) {
          const b = bytesOf(rt, v);
          this.uint29((b.length << 1) | 1);
          this.out.write(
            b === this.out ? b.buffer.slice(0, b.length) : b.buffer.subarray(0, b.length),
          );
        }
        return;
      case KIND_DATE:
        // As WriteDate: in the objects' table; new, an odd reference, 1, then its time.
        this.u8(kDate);
        if (!this.reference(v)) {
          this.uint29(1);
          this.double(v.$time ?? Number.NaN);
        }
        return;
      case KIND_DICTIONARY:
        this.dictionary(v);
        return;
      case KIND_XML:
        // As WriteXML: toXMLString, as toString leaves out a simple element's tags.
        this.u8(kXml);
        if (!this.reference(v)) {
          const bytes = utf8(xmlToXMLString(rt, v.$node));
          this.uint29((bytes.length << 1) | 1);
          this.out.write(bytes);
        }
        return;
      case KIND_XMLDOCUMENT:
        // A player's flash.xml.XMLDocument, which avmshell lacks: its toString, as Flash writes it.
        this.u8(kXmlDocument);
        if (!this.reference(v)) {
          const bytes = utf8(rt.toString(v));
          this.uint29((bytes.length << 1) | 1);
          this.out.write(bytes);
        }
        return;
      default:
        this.vector(v, kind);
        return;
    }
  }

  /**
   * As WriteDictionary: a reference, or how many entries, whether its keys
   * are weak, then each key and value. A name is a string, as avmplus writes
   * the integer names its table holds, and an object key the object.
   */
  private dictionary(d: AsObject): void {
    this.u8(kDictionary);
    if (this.reference(d)) {
      return;
    }

    const rt = this.rt;
    const names = rt.enumerableNames(d);
    const keys: [object, Value][] = d.$keys ? [...d.$keys] : [];
    this.uint29(((names.length + keys.length) << 1) | 1);
    this.u8(d.$weakKeys ? 1 : 0);
    for (const name of names) {
      this.value(name);
      this.value(rt.getProperty(d, publicQname(name, rt.userVersions)));
    }

    for (const [key, value] of keys) {
      this.value(key);
      this.value(value);
    }
  }

  /** As WriteArray: the dense part up to the first hole or function, then the rest by name. */
  private array(a: AsObject): void {
    if (this.reference(a)) {
      return;
    }

    const rt = this.rt;
    const elements: Value[] = a.$a;
    let dense = elements.length;
    for (let i = 0; i < elements.length; i++) {
      if (!(i in elements)) {
        dense = i;
        break;
      }
    }

    for (let i = 0; i < dense; i++) {
      if (elements[i]?.$f) {
        dense = i;
        break;
      }
    }

    this.uint29((dense << 1) | 1);
    for (const name of rt.enumerableNames(a)) {
      const index = Number(name);
      if (Number.isInteger(index) && index >= 0 && index < dense && String(index) === name) {
        continue;
      }

      const value = rt.getProperty(a, publicQname(name, rt.userVersions));
      if (value?.$f) {
        continue;
      }

      this.string(name);
      this.value(value);
    }

    this.string("");
    for (let i = 0; i < dense; i++) {
      this.value(elements[i]);
    }
  }

  /** As WriteTypedVector. */
  private vector(v: AsObject, kind: number): void {
    this.u8(kind);
    if (this.reference(v)) {
      return;
    }

    const elements: Value[] = v.$a;
    this.uint29((elements.length << 1) | 1);
    this.u8(v.$fixed ? 1 : 0);
    // A numeric Vector's elements in bytes reserved at once, which may move
    // the buffer: its view is read after.
    if (kind === kVectorFloat) {
      const at = this.out.shortWrite(elements.length * 4);
      const view = this.out.view;
      for (let i = 0; i < elements.length; i++) {
        view.setFloat32(at + i * 4, v.$a.data[i]);
      }
    } else if (kind === kVectorDouble) {
      const at = this.out.shortWrite(elements.length * 8);
      const view = this.out.view;
      for (let i = 0; i < elements.length; i++) {
        writeDouble(view, at + i * 8, elements[i]);
      }
    } else if (kind === kVectorInt || kind === kVectorUint) {
      const at = this.out.shortWrite(elements.length * 4);
      const view = this.out.view;
      for (let i = 0; i < elements.length; i++) {
        view.setUint32(at + i * 4, elements[i] >>> 0);
      }
    } else {
      const param = v.$traits.cls.$param;
      this.string(param ? this.rt.aliasOf(this.rt.classOf(param).$it) : "*");
      for (const e of elements) {
        this.value(e);
      }
    }
  }

  /** As WriteScriptObject: its class, by reference or described, then its sealed and dynamic properties. */
  private object(o: AsObject, traits: Traits): void {
    if (this.reference(o)) {
      return;
    }

    let known = this.traits.get(traits);
    if (known) {
      this.uint29((known[0] << 2) | 1);
    } else {
      const info = classInfoOf(this.rt, traits);
      known = [this.traits.size, info];
      this.traits.set(traits, known);
      const flags = (info.externalizable ? 4 : 0) | (info.dynamic ? 8 : 0);
      this.uint29(3 | flags | (info.sealed.length << 4));
      this.string(info.name);
      for (let i = 0; i < info.sealed.length; i++) {
        this.string(info.sealed[i].name);
      }
    }

    const info = known[1];
    if (info.externalizable) {
      const write = this.rt.getProperty(o, publicQname("writeExternal", this.rt.userVersions));
      if (write?.$f) {
        this.rt.callValue(write, o, [externalStream(this.rt, "ObjectOutput", this)], null);
      }

      return;
    }

    const sealed = info.sealed;
    for (let i = 0; i < sealed.length; i++) {
      const f = sealed[i];
      if (f.mode === READ_SLOT) {
        this.value(o[f.key]);
      } else if (f.mode === READ_GETTER) {
        this.value(traits.proto[f.key].call(o));
      } else {
        this.value(this.rt.getProperty(o, publicQname(f.name, this.rt.userVersions)));
      }
    }

    if (info.dynamic) {
      const writer = this.rt.dynamicPropertyWriter;
      if (writer) {
        this.dynamicProperties(writer, o);
      } else {
        const own: Map<string, Value> | null = o.$d;
        if (own !== null && own.size > 0 && o.$a === undefined) {
          const hidden: Set<string> | undefined = o.$dontEnum;
          own.forEach((value, name) => {
            if (hidden?.has(name) || value?.$f || name.length === 0) {
              return;
            }

            this.string(name);
            this.value(value);
          });
        } else if (o.$a !== undefined) {
          for (const name of this.rt.enumerableNames(o)) {
            const value = this.rt.getProperty(o, publicQname(name, this.rt.userVersions));
            if (value?.$f || name.length === 0) {
              continue;
            }

            this.string(name);
            this.value(value);
          }
        }
      }

      this.string("");
    }
  }

  /**
   * As ObjectEncoding.dynamicPropertyWriter has it: its
   * writeDynamicProperties called with the object and a
   * DynamicPropertyOutput that writes here, if it is an object.
   */
  private dynamicProperties(writer: AsObject, o: AsObject): void {
    const rt = this.rt;
    const f = rt.getProperty(writer, publicQname("writeDynamicProperties", rt.userVersions));
    if (f === null || typeof f !== "object") {
      return;
    }

    const cls = rt.resolveName(
      qname(namespace(NS_PackageInternal, "flash.net"), "DynamicPropertyOutput"),
    );
    const output = rt.constructClass(cls, []);
    output.$amf = this;
    rt.callValue(f, writer, [o, output], null);
  }

  /** As WriteDynamicProperty: a name and its value, whatever they are. */
  dynamicProperty(name: string, value: Value): void {
    this.string(name);
    this.value(value);
  }
}

/** An AMF3 reader over a ByteArray, for one readObject. */
export class Reader implements ExternalStream {
  private readonly strings: string[] = [];
  private readonly objects: AsObject[] = [];
  private readonly classes: ReaderClassEntry[] = [];
  private vecIntCls: AsObject | null = null;
  private vecUintCls: AsObject | null = null;
  private vecDoubleCls: AsObject | null = null;
  littleEndian = false;
  objectEncoding = 3;

  constructor(
    private readonly rt: Runtime,
    private readonly input: Bytes,
  ) {}

  get bytes(): Bytes {
    return this.input;
  }

  private u8(): number {
    const at = this.input.shortRead(1);
    return this.input.buffer[at];
  }

  /** As ReadUint29. */
  private uint29(): number {
    let byte = this.u8();
    if (byte < 128) {
      return byte;
    }

    let ref = (byte & 0x7f) << 7;
    byte = this.u8();
    if (byte < 128) {
      return ref | byte;
    }

    ref = (ref | (byte & 0x7f)) << 7;
    byte = this.u8();
    if (byte < 128) {
      return ref | byte;
    }

    ref = (ref | (byte & 0x7f)) << 8;
    return (ref | this.u8()) >>> 0;
  }

  private double(): number {
    const at = this.input.shortRead(8);
    return this.input.view.getFloat64(at);
  }

  private u32(): number {
    const at = this.input.shortRead(4);
    return this.input.view.getUint32(at);
  }

  private find<T>(list: T[], i: number): T {
    if (i >= list.length) {
      throw this.rt.error("RangeError", 2006);
    }

    return list[i];
  }

  /** As ReadString. */
  string(): string {
    const ref = this.uint29();
    if ((ref & 1) === 0) {
      return this.find(this.strings, ref >>> 1);
    }

    const length = ref >>> 1;
    if (length === 0) {
      return "";
    }

    // A short ASCII string straight from the input, a character at a time;
    // any other through fromUtf8.
    const input = this.input;
    const at = input.position;
    if (length <= 64 && input.available >= length) {
      const b = input.buffer;
      let ascii = "";
      let k = 0;
      for (; k < length && b[at + k] < 0x80; k++) {
        ascii += String.fromCharCode(b[at + k]);
      }

      if (k === length) {
        input.position = (at + length) >>> 0;
        this.strings.push(ascii);
        return ascii;
      }
    }

    const s = fromUtf8(input.readView(length));
    this.strings.push(s);
    return s;
  }

  /**
   * As ObjectInput::SetObjectProperty: a property that cannot be set, as on
   * a sealed class, is skipped, the error written to the console.
   */
  private set(o: AsObject, name: string, value: Value): void {
    try {
      this.rt.setProperty(o, publicQname(name, this.rt.userVersions), value);
    } catch (e) {
      if (e instanceof Error) {
        throw e;
      }

      this.rt.print(this.rt.toString(e));
    }
  }

  /** As ReadAtom. */
  /** As ReadDictionary: a reference, or its entries, each key a string or an object; anything else is 2004. */
  private dictionary(): AsObject {
    const rt = this.rt;
    const ref = this.uint29();
    if ((ref & 1) === 0) {
      return this.find(this.objects, ref >>> 1);
    }

    const length = ref >>> 1;
    const weakKeys = this.u8() !== 0;
    const d = rt.constructClass(rt.dictionaryClass(), [weakKeys]);
    this.objects.push(d);
    for (let i = 0; i < length; i++) {
      const key = this.value();
      const value = this.value();
      if (typeof key === "string") {
        rt.setProperty(d, publicQname(key, rt.userVersions), value);
      } else if (typeof key === "object" && key !== null) {
        d.$keys.set(key, value);
      } else {
        throw rt.error("ArgumentError", 2004);
      }
    }

    return d;
  }

  value(): Value {
    const rt = this.rt;
    const type = this.u8();
    switch (type) {
      case kUndefined:
        return undefined;
      case kNull:
        return null;
      case kFalse:
        return false;
      case kTrue:
        return true;
      case kInteger:
        return (this.uint29() << 3) >> 3;
      case kFloat: {
        const at = this.input.shortRead(4);
        return rt.float(this.input.view.getFloat32(at));
      }
      case kDouble:
        return this.double();
      case kString:
        return this.string();
      case kDictionary:
        return this.dictionary();
      case kDate: {
        // As ReadDate: a reference, or a new Date of the time that follows.
        const ref = this.uint29();
        if ((ref & 1) === 0) {
          return this.find(this.objects, ref >>> 1);
        }

        const date = rt.constructClass(rt.builtinClass("Date"), []);
        date.$time = this.double();
        this.objects.push(date);
        return date;
      }
      case kArray:
        return this.array();
      case kObject:
        return this.object();
      case kByteArray: {
        const ref = this.uint29();
        if ((ref & 1) === 0) {
          return this.find(this.objects, ref >>> 1);
        }

        const o = rt.constructClass(rt.byteArrayClass(), []);
        this.objects.push(o);
        const length = ref >>> 1;
        if (length > 0) {
          const b = bytesOf(rt, o);
          b.setLength(length, true);
          b.buffer.set(this.input.readView(length));
        }

        return o;
      }
      case kVectorInt:
      case kVectorUint:
      case kVectorDouble:
      case kVectorObject:
      case kVectorFloat:
        return this.vector(type);
      case kXmlDocument:
      case kXml: {
        // As ReadXML: an XMLDocument's too is read as XML, made from its text, where there is
        // no flash.xml.XMLDocument; a player's is read as one, as Flash reads it.
        const ref = this.uint29();
        if ((ref & 1) === 0) {
          return this.find(this.objects, ref >>> 1);
        }

        const text = fromUtf8(this.input.readView(ref >>> 1));
        const document = type === kXmlDocument ? xmlDocumentClass(rt) : null;
        const xml = rt.constructClass(document ?? rt.builtinClass("XML"), [text]);
        this.objects.push(xml);
        return xml;
      }
      default:
        throw rt.error("RangeError", 2006);
    }
  }

  /** As ReadArray: the named part first, then the dense one. */
  private array(): AsObject {
    const rt = this.rt;
    const ref = this.uint29();
    if ((ref & 1) === 0) {
      return this.find(this.objects, ref >>> 1);
    }

    const length = ref >>> 1;
    const a = rt.array(new Array(length));
    this.objects.push(a);
    for (;;) {
      const name = this.string();
      if (name.length === 0) {
        break;
      }

      this.set(a, name, this.value());
    }

    for (let i = 0; i < length; i++) {
      a.$a[i] = this.value();
    }

    return a;
  }

  /** As ReadTypedVector. */
  private vector(type: number): AsObject {
    const rt = this.rt;
    const ref = this.uint29();
    if ((ref & 1) === 0) {
      return this.find(this.objects, ref >>> 1);
    }

    const length = ref >>> 1;
    const fixed = this.u8() !== 0;
    let cls: AsObject;
    if (type === kVectorObject) {
      const name = this.string();
      // As getClassClosureFromAlias: a class with no alias, as String, reads as Object.
      const param = name === "*" ? null : rt.classByAlias(name, true);
      cls = rt.vectorClass(param);
    } else if (type === kVectorInt) {
      this.vecIntCls ??= rt.vectorClass(rt.builtinClass("int"));
      cls = this.vecIntCls;
    } else if (type === kVectorUint) {
      this.vecUintCls ??= rt.vectorClass(rt.builtinClass("uint"));
      cls = this.vecUintCls;
    } else if (type === kVectorDouble) {
      this.vecDoubleCls ??= rt.vectorClass(rt.builtinClass("Number"));
      cls = this.vecDoubleCls;
    } else {
      cls = rt.vectorClass(rt.builtinClass("float"));
    }

    // A numeric Vector's elements, when all are there, at once: into its
    // storage, each as its type reads it. Else each on its own, to fail
    // where avmplus does; an empty one reads none, even at the end, where
    // shortRead would fail even for no bytes.
    const size = type === kVectorDouble ? 8 : 4;
    if (type !== kVectorObject && length > 0 && this.input.available >= length * size) {
      const at = this.input.shortRead(length * size);
      const view = this.input.view;
      if (type === kVectorFloat) {
        const v = rt.constructClass(cls, [length]);
        this.objects.push(v);
        const data: Float32Array = v.$a.data;
        for (let i = 0; i < length; i++) {
          data[i] = view.getFloat32(at + i * 4);
        }

        v.$fixed = fixed;
        return v;
      }

      const v = rt.constructClass(cls, []);
      this.objects.push(v);
      const elements: Value[] = v.$a;
      if (type === kVectorDouble) {
        for (let i = 0; i < length; i++) {
          elements.push(view.getFloat64(at + i * 8));
        }
      } else if (type === kVectorInt) {
        for (let i = 0; i < length; i++) {
          elements.push(view.getInt32(at + i * 4));
        }
      } else {
        for (let i = 0; i < length; i++) {
          elements.push(view.getUint32(at + i * 4));
        }
      }

      v.$fixed = fixed;
      return v;
    }

    const v = rt.constructClass(cls, [length]);
    this.objects.push(v);

    // Each element through the Vector's own setter, which converts it to
    // its type, as setProperty would reach it for an index.
    const setIndex = v.$traits.setIndex as NonNullable<Traits["setIndex"]>;
    for (let i = 0; i < length; i++) {
      const value =
        type === kVectorDouble
          ? this.double()
          : type === kVectorFloat
            ? rt.float(this.input.view.getFloat32(this.input.shortRead(4)))
            : type === kVectorObject
              ? this.value()
              : this.u32();
      setIndex(v, i, value, rt);
    }

    v.$fixed = fixed;
    return v;
  }

  /** Sets a sealed property using its cached ReaderSlot, falling back to this.set on error/conversion. */
  private setSlot(o: AsObject, slot: ReaderSlot, name: string, val: Value): void {
    switch (slot.mode) {
      case SET_SLOT_ANY:
        o[slot.key] = val;
        return;
      case SET_SLOT_INT:
        if (typeof val === "number") {
          o[slot.key] = val | 0;
          return;
        }
        break;
      case SET_SLOT_UINT:
        if (typeof val === "number") {
          o[slot.key] = val >>> 0;
          return;
        }
        break;
      case SET_SLOT_NUMBER:
        if (typeof val === "number") {
          o[slot.key] = val;
          return;
        }
        break;
      case SET_SLOT_BOOL:
        if (typeof val === "boolean") {
          o[slot.key] = val;
          return;
        }
        break;
      case SET_SLOT_STRING:
        if (typeof val === "string" || val === null) {
          o[slot.key] = val;
          return;
        }
        break;
      case SET_SLOT_OBJECT:
        if (val !== undefined) {
          o[slot.key] = val;
          return;
        }
        o[slot.key] = null;
        return;
      case SET_SLOT_CLASS:
        if (val === null || val === undefined) {
          o[slot.key] = null;
          return;
        }

        if (
          typeof val === "object" &&
          slot.acceptedTraits !== null &&
          val.$traits === slot.acceptedTraits
        ) {
          o[slot.key] = val;
          return;
        }

        try {
          const coerced = this.rt.coerce(val, slot.type);
          // Cache only the slot's own declared class traits so a parent-domain class
          // never retains a subclass from a collectible child ApplicationDomain.
          if (
            coerced === val &&
            typeof val === "object" &&
            val.$traits !== undefined &&
            val.$traits === this.rt.traitsOfType(slot.type)
          ) {
            slot.acceptedTraits = val.$traits;
          }

          o[slot.key] = coerced;
        } catch (e) {
          if (e instanceof Error) {
            throw e;
          }

          this.rt.print(this.rt.toString(e));
        }
        return;
      case SET_DYNAMIC:
        o.$d.set(slot.key, val);
        return;
      default:
        break;
    }

    this.set(o, name, val);
  }

  /** As ReadScriptObject: its class, by reference or described, an instance of it, then its properties. */
  private object(): AsObject {
    const rt = this.rt;
    const ref = this.uint29();
    if ((ref & 1) === 0) {
      return this.find(this.objects, ref >>> 1);
    }

    let entry: ReaderClassEntry;
    if ((ref & 3) === 1) {
      entry = this.find(this.classes, ref >>> 2);
    } else {
      const externalizable = (ref & 4) !== 0;
      const dynamic = (ref & 8) !== 0;
      const count = ref >>> 4;
      const name = this.string();
      const sealed: string[] = new Array(count);
      for (let i = 0; i < count; i++) {
        sealed[i] = this.string();
      }

      // An unknown alias reads as an Object, which cannot read itself.
      const cls = rt.classByAlias(name, true);
      const traits: Traits = cls.$it;
      if (externalizable && !isExternalizable(rt, traits)) {
        throw rt.error("ArgumentError", 2173, name);
      }

      const cache = readerCacheFor(rt, traits);
      const slots: ReaderSlot[] = new Array(count);
      for (let i = 0; i < count; i++) {
        slots[i] = readerSlotIn(rt, traits, cache, sealed[i]);
      }

      entry = {
        name,
        sealed,
        slots,
        dynamic,
        externalizable,
        cls,
        isPlainObject: traits === rt.objectTraits,
      };
      this.classes.push(entry);
    }

    const cls = entry.cls;
    let o: AsObject;
    if (entry.isPlainObject) {
      o = rt.objectTraits.instance();
    } else if (cls.$new) {
      o = cls.$it.instance();
      cls.$it.proto.$init.call(o);
    } else {
      o = rt.constructClass(cls, []);
    }

    this.objects.push(o);
    if (entry.externalizable) {
      const read = rt.getProperty(o, publicQname("readExternal", rt.userVersions));
      if (read?.$f) {
        rt.callValue(read, o, [externalStream(rt, "ObjectInput", this)], null);
      }

      return o;
    }

    const sealed = entry.sealed;
    const slots = entry.slots;
    for (let i = 0; i < sealed.length; i++) {
      this.setSlot(o, slots[i], sealed[i], this.value());
    }

    if (entry.dynamic) {
      if (entry.isPlainObject) {
        const d: Map<string, Value> = o.$d;
        for (;;) {
          const name = this.string();
          if (name.length === 0) {
            break;
          }

          d.set(name, this.value());
        }
      } else {
        for (;;) {
          const name = this.string();
          if (name.length === 0) {
            break;
          }

          this.set(o, name, this.value());
        }
      }
    }

    return o;
  }
}

/** As Toplevel::writeObject: AMF3 only, as avmshell has no AMF0 (a player gives its own natives for it). */
export function writeObject(rt: Runtime, b: Bytes, v: Value): void {
  // As an ObjectEncoding, a signed enum: 2^31 and above are below 3.
  if ((b.objectEncoding | 0) < 3) {
    throw rt.error("ArgumentError", 1508, "objectEncoding");
  }

  new Writer(rt, b).value(v);
}

/** As Toplevel::readObject. */
export function readObject(rt: Runtime, b: Bytes): Value {
  if ((b.objectEncoding | 0) < 3) {
    throw rt.error("ArgumentError", 1508, "objectEncoding");
  }

  return new Reader(rt, b).value();
}
