// SharedObject, AS1 and AS2's local kind, as Ruffle's (https://github.com/
// ruffle-rs/ruffle) core/src/avm1/globals/shared_object.rs and
// core/src/avm1/amf.rs have it: MIT OR Apache-2.0, Copyright (c) 2018-2022
// Ruffle LLC and Ruffle contributors. Its data is kept in the host's
// storage as the .sol file Flash writes for AVM1, AMF0, under the key AS3's
// SharedObject uses (playerglobal/flash/net/SharedObject.ts), so that
// one SWF's saves are found whichever AVM reads them.
//
// A .sol file: 0x00BF, the length of what follows, "TCSO", 00 04 00 00 00
// 00, the name (u16 length, UTF-8), the AMF version as a u32 (0 here), then
// each of the data's properties: its name (u16 length), its AMF0 value, a 0.
import { avm1 } from "@swf2es/runtime";
import { AMF3_KEY, type SharedObjectStorage, sharedObjectPath } from "../../hosts.js";
import { put, Reader, Writer } from "../amf.js";

const encoder = new TextEncoder();

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What SharedObject reads of the movie. */
export interface SharedObjectHost {
  readonly realm: avm1.Realm;
  /** The main SWF's URL, used to migrate same-origin child default saves. */
  readonly url: string;
  /** The SWF whose code is running, whose URL keys its objects. */
  currentSwf(): { readonly url: string };
  /** The sandbox the host placed the main SWF in, to separate localWithNetwork saves. */
  readonly sandboxType: string;
  readonly storage: SharedObjectStorage;
  /** The name Object.registerClass gave `constr`, which AMF0 writes an object of as typed; null for none. */
  registeredName(constr: Value): string | null;
  /** The class Object.registerClass bound to `name`, which a typed object is read back as; null for none. */
  registeredClass(name: string, version: number): avm1.Avm1Function | null;
  /** An XML document's text, which a .sol file writes it as; null for anything else. */
  xmlDocumentText(o: Obj): string | null;
  /** An XML document of `text`, of Flash's own XML class, as a .sol file's is read back. */
  xmlDocument(text: string, version: number): Value;
}

/** What a name may not hold, white space included: getLocal then gives null (Flash Player 32 allows %, as AS3's). */
const BAD_NAME = /[~&\\;:"',<>?#\s]/;

/** The .sol file of `data` under `name`: empty for no properties, as Flash writes none. */
function serialize(host: SharedObjectHost, name: string, data: Value, version: number): Uint8Array {
  if (!(data instanceof avm1.Avm1Object)) {
    return new Uint8Array(0);
  }

  const typedName = (c: Value) => host.registeredName(c);
  const xmlText = (o: Obj) => host.xmlDocumentText(o);
  const body = new Writer(typedName, version, data, null, Infinity, xmlText);
  // Each property a name, a value and a 0, the object's own references shared across them.
  const entry = new Writer(typedName, version, data, null, Infinity, xmlText);
  for (const key of avm1.keys(data, version).reverse()) {
    const v = avm1.find(data, key, version)?.get ? undefined : avm1.get(data, key, version);
    if (v instanceof avm1.Avm1Function) {
      continue;
    }

    entry.name(key);
    entry.value(v);
    entry.bytes(0);
  }

  if (entry.size === 0) {
    return new Uint8Array(0);
  }

  const title = encoder.encode(name).subarray(0, 0xffff);
  body.bytes(0x00, 0xbf);
  body.u32(0);
  body.bytes(0x54, 0x43, 0x53, 0x4f, 0, 4, 0, 0, 0, 0);
  body.u16(title.length);
  body.push(title);
  body.u32(0);
  body.push(entry.finish());

  const file = body.finish();

  new DataView(file.buffer).setUint32(2, file.length - 6);
  return file;
}

/**
 * The data a .sol file holds, its typed objects' constructors not yet run (the reader's
 * construct()), or null for one that is not AMF0's or whose bytes cannot be read.
 */
function deserialize(
  host: SharedObjectHost,
  bytes: Uint8Array,
  version: number,
): { data: Obj; reader: Reader } | null {
  if (bytes.length < 18 || bytes[0] !== 0x00 || bytes[1] !== 0xbf) {
    return null;
  }

  const realm = host.realm;
  const reader = new Reader(
    bytes,
    realm,
    version,
    true,
    Infinity,
    (text) => host.xmlDocument(text, version),
    (name) => host.registeredClass(name, version),
  );
  const data = realm.newObject(version);
  try {
    reader.at = 16;
    reader.name();
    // An AMF3 file, AS3's, is not AS2's to read.
    if (reader.u32() !== 0) {
      return null;
    }

    while (reader.at < bytes.length) {
      const key = reader.name();
      put(data, key, reader.value(), version);
      // The 0 after each value.
      reader.at++;
    }
  } catch (error) {
    // Bytes that cannot be read, which the reader and its DataView throw as a RangeError;
    // anything else is the player's or a script's, and goes on as any script's would.
    if (error instanceof RangeError) {
      return null;
    }

    throw error;
  }

  return { data, reader };
}

const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE;
/**
 * Marker suffix recording that a child's default save no longer falls back to a same-origin
 * loader's key: a zero-length value, so a storage host must keep an empty value as present.
 */
const MIGRATED_KEY = "#migrated";
const MIGRATED = new Uint8Array(0);

/** `_global.SharedObject`, and what writes its objects changed since read or written, as a player goes. */
export function sharedObjectClass(host: SharedObjectHost): {
  constr: Obj;
  flush(version: number): void;
} {
  const realm = host.realm;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self) => self,
    () => undefined,
  );
  /**
   * The objects getLocal made, by key, and what each was last read or written as; whether it
   * is a loaded child's default save, and whether it may fall back to its loader's now.
   */
  const open = new Map<
    string,
    { o: Obj; name: string; saved: Uint8Array; childDefault: boolean; migrates: boolean }
  >();
  const entryOf = (self: Obj) => {
    for (const entry of open.values()) {
      if (entry.o === self) {
        return entry;
      }
    }

    return undefined;
  };
  const method = (name: string, f: avm1.Native) => proto.define(name, realm.method(f), FIXED);
  const stub = () => undefined;

  constr.define(
    "getLocal",
    realm.method((_, args, v) => {
      const name = avm1.stringOf(args[0], v);
      if (name === "" || BAD_NAME.test(name)) {
        return null;
      }

      const currentUrl = host.currentSwf().url;
      let url: URL;
      try {
        url = new URL(currentUrl, "file:///");
      } catch {
        return null;
      }

      const secure = args.length > 2 && avm1.toBoolean(args[2], v);
      if (secure && url.protocol !== "https:") {
        return null;
      }

      // The SWF's own path by default; a path it names must lead to the SWF, as AS3's.
      const own = url.pathname.endsWith("/") ? `${url.pathname}[swf]` : url.pathname;
      const explicitPath = args.length > 1 && typeof args[1] === "string";
      let path = own;
      if (explicitPath) {
        const normal = sharedObjectPath(own, args[1] as string);
        if (normal === null) {
          return null;
        }

        path = normal;
      }

      // Flash puts localWithNetwork saves under #localWithNet, apart from localWithFile.
      const localNet = host.sandboxType === "localWithNetwork" && !/^https?:$/i.test(url.protocol);
      const domain = localNet ? "#localWithNet" : url.host;
      const key = `${domain}${path.startsWith("/") ? "" : "/"}${path}/${name}${secure ? "#secure" : ""}`;
      if (key.split("/").some((part) => part.startsWith("."))) {
        return null;
      }

      const known = open.get(key);
      if (known) {
        return known.o;
      }

      const o = new avm1.Avm1Object(avm1.get(constr, "prototype", v));
      avm1.nativeObjects.add(o);
      // Only a same-origin child's default save can fall back to its loader's key now. Whether
      // a child is same-origin is its loader's to decide, so any child's clear marks its key
      // (a same-origin loader may open it later), but only one that may fall back marks it
      // as it writes.
      const childDefault = !explicitPath && currentUrl !== host.url;
      let mainUrl: URL | null = null;
      if (childDefault) {
        try {
          const main = new URL(host.url, "file:///");
          mainUrl = sameOrigin(main, url) ? main : null;
        } catch {
          // A malformed main URL has no save to fall back to.
        }
      }

      let stored = readStorage(host.storage, key);
      // Desktop localWithNetwork SWFs previously wrote under their host (e.g.
      // file/<token>/x.swf/name); move only default own-path saves, never "/"
      // or directory keys, so clear() sticks.
      if (stored === null && !explicitPath && localNet) {
        const legacyKey = `${url.host}${own.startsWith("/") ? "" : "/"}${own}/${name}${secure ? "#secure" : ""}`;
        if (legacyKey !== key && !legacyKey.split("/").some((part) => part.startsWith("."))) {
          stored = readStorage(host.storage, legacyKey);
          if (stored !== null) {
            try {
              host.storage.set(key, stored);
              host.storage.remove(legacyKey);
              dropAmf3(host.storage, legacyKey);
            } catch {
              // Keep the read bytes without deleting the old key if storage refuses writes.
            }
          }
        }
      }

      // Same-origin child SWFs loaded via loadMovie previously wrote default saves under
      // the main SWF's path; read that own-path save as a fallback until the child writes
      // or clears its own key, never "/" or directories.
      if (
        stored === null &&
        mainUrl !== null &&
        readStorage(host.storage, key + MIGRATED_KEY) === null
      ) {
        const mainOwn = mainUrl.pathname.endsWith("/")
          ? `${mainUrl.pathname}[swf]`
          : mainUrl.pathname;
        const mainSuffix = `${mainOwn.startsWith("/") ? "" : "/"}${mainOwn}/${name}${secure ? "#secure" : ""}`;
        const candidates = localNet
          ? [`${domain}${mainSuffix}`, `${mainUrl.host}${mainSuffix}`]
          : [`${mainUrl.host}${mainSuffix}`];
        for (const legacyKey of candidates) {
          if (legacyKey !== key && !legacyKey.split("/").some((part) => part.startsWith("."))) {
            stored = readStorage(host.storage, legacyKey);
            if (stored !== null) {
              break;
            }
          }
        }
      }

      // swf2es 0.1.63 and earlier kept a directory named with a slash at its end apart, under
      // the path as named: move what it kept there, or drop it once the save that has taken
      // its place has been read.
      const named = explicitPath ? (args[1] as string) : own;
      const legacyKey = `${domain}${named}/${name}${secure ? "#secure" : ""}`;
      let stale: string | null = null;
      if (
        named !== path &&
        named.startsWith("/") &&
        !legacyKey.split("/").some((part) => part.startsWith("."))
      ) {
        if (stored !== null) {
          stale = readStorage(host.storage, legacyKey) === null ? null : legacyKey;
        } else {
          stored = readStorage(host.storage, legacyKey);
          if (stored !== null) {
            try {
              host.storage.set(key, stored);
              host.storage.remove(legacyKey);
              dropAmf3(host.storage, legacyKey);
            } catch {
              // Keep the read bytes without deleting the old key if storage refuses writes.
            }
          }
        }
      }

      const read = stored && deserialize(host, stored, v);
      if (read && stale !== null) {
        try {
          host.storage.remove(stale);
          dropAmf3(host.storage, stale);
        } catch {
          // Left for the next time it is opened.
        }
      }

      const data = read ? read.data : realm.newObject(v);
      // Read-only, as Flash's: a script that sets it leaves the data as it was.
      o.define("data", data, avm1.DONT_DELETE | avm1.READ_ONLY);
      const entry = {
        o,
        name,
        saved: serialize(host, name, data, v),
        childDefault,
        migrates: mainUrl !== null,
      };
      // Open before the typed objects' constructors run, so that one asking for this
      // SharedObject gets this object, and one that stops the script leaves it holding all
      // that was read, for a flush to write again rather than an empty save.
      open.set(key, entry);
      if (read) {
        read.reader.construct();
        entry.saved = serialize(host, name, data, v);
      }

      return o;
    }),
    0,
  );
  constr.define("getRemote", realm.method(stub), 0);
  constr.define("deleteAll", realm.method(stub), avm1.DONT_ENUM);
  constr.define("getDiskUsage", realm.method(stub), avm1.DONT_ENUM);

  // Written now: true, or false where storage refuses it, a full quota say. Flash writes no
  // empty one, and says it did.
  method("flush", (self, _, v) => {
    const entry = entryOf(self);
    if (!entry) {
      return undefined;
    }

    // Data nested too deep to write fails as a refused write does.
    let file: Uint8Array;
    try {
      file = serialize(host, entry.name, avm1.get(self, "data", v), v);
    } catch {
      return false;
    }

    if (file.length === 0) {
      return true;
    }

    for (const [key, e] of open) {
      if (e === entry) {
        try {
          host.storage.set(key, file);
        } catch {
          return false;
        }

        dropAmf3(host.storage, key);
        if (e.migrates) {
          markMigrated(host.storage, key);
        }
      }
    }

    entry.saved = file;
    return true;
  });
  // The file's size, header and all; 0 for none.
  method("getSize", (self, _, v) => {
    const entry = entryOf(self);
    if (!entry) {
      return undefined;
    }

    try {
      return serialize(host, entry.name, avm1.get(self, "data", v), v).length;
    } catch {
      return 0;
    }
  });
  // Every property of the data deleted, and the file with them.
  method("clear", (self, _, v) => {
    const entry = entryOf(self);
    const data = avm1.get(self, "data", v);
    if (data instanceof avm1.Avm1Object) {
      for (const key of avm1.keys(data, v)) {
        avm1.removeOwn(data, key, v);
      }
    }

    for (const [key, e] of open) {
      if (e === entry) {
        try {
          host.storage.remove(key);
        } catch {
          // Storage the host refuses keeps nothing to remove.
        }

        dropAmf3(host.storage, key);
        if (e.childDefault) {
          markMigrated(host.storage, key);
        }

        e.saved = new Uint8Array(0);
      }
    }

    return undefined;
  });
  for (const name of ["connect", "send", "close", "setFps", "onStatus", "onSync"]) {
    method(name, stub);
  }

  return {
    constr,
    // Flash wrote each open object as its SWF went: what a script changed since it was read or
    // written. Never a removal: an object whose stored file could not be read starts empty.
    flush(version) {
      for (const [key, entry] of open) {
        try {
          const file = serialize(host, entry.name, avm1.get(entry.o, "data", version), version);
          if (file.length && !sameBytes(file, entry.saved)) {
            host.storage.set(key, file);
            dropAmf3(host.storage, key);
            if (entry.migrates) {
              markMigrated(host.storage, key);
            }

            entry.saved = file;
          }
        } catch {
          // One that cannot be written keeps the others from nothing.
        }
      }
    },
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/** Read from storage without throwing if the host refuses access. */
function readStorage(storage: SharedObjectStorage, key: string): Uint8Array | null {
  try {
    return storage.get(key);
  } catch {
    return null;
  }
}

/** Whether two SWF URLs share an origin (for same-origin loader migration). */
function sameOrigin(a: URL, b: URL): boolean {
  if (/^https?:$/i.test(a.protocol) || /^https?:$/i.test(b.protocol)) {
    return a.origin === b.origin;
  }

  return a.protocol === b.protocol && a.host === b.host;
}

/** The AMF3 file AS3 may have kept for `key`, which the AMF0 one written there now replaces. */
function dropAmf3(storage: SharedObjectStorage, key: string): void {
  try {
    storage.remove(key + AMF3_KEY);
  } catch {
    // Storage the host refuses keeps nothing to remove.
  }
}

/** Record that a child's default save no longer falls back to a same-origin loader's key. */
function markMigrated(storage: SharedObjectStorage, key: string): void {
  try {
    storage.set(key + MIGRATED_KEY, MIGRATED);
  } catch {
    // Storage the host refuses keeps nothing to mark.
  }
}
