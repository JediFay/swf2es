// NetConnection's AS2 face, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/netconnection.rs and core/src/net_connection.rs
// have it: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors. connect(null) is the local connection, connected at once;
// an http or https URL is Flash Remoting: each call is queued, and the
// frame's calls go together as one AMF0 packet POSTed to the URL, the
// connection's headers with them, each call's answer, /n/onResult or
// /n/onStatus, going to its responder. An RTMP URL fails at the frame's
// end, as adl's does without a server; any other connects nothing.
import { avm1 } from "@swf2es/runtime";
import { Reader, Writer } from "../amf.js";
import type { Avm1Net } from "../net.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What NetConnection asks of the player. */
export interface NetConnectionHost {
  readonly realm: avm1.Realm;
  readonly version: number;
  readonly net: Avm1Net;
  /** `o[name](...args)` in the root's activation. */
  callback(o: Obj, name: string, args: Value[]): void;
  /** The name Object.registerClass gave `constr`, which AMF0 writes an object of as typed; null for none. */
  registeredName(constr: Value): string | null;
  /** An XML node's text, as its toString gives it; null for anything else. */
  xmlText(o: Obj): string | null;
}

/** A remoting header: its name, whether the server must understand it, its AMF0 value. */
interface Header {
  readonly name: string;
  readonly mustUnderstand: boolean;
  readonly value: Uint8Array;
}

/** A call waiting for the frame's packet: its method, its arguments' AMF0, who answers. */
interface Call {
  readonly method: string;
  readonly args: Uint8Array;
  readonly responder: Obj | null;
}

/**
 * A connection: the local one, Flash Remoting's to `url`, an RTMP server's
 * that fails, or one to what is neither, which does nothing.
 */
interface Connection {
  readonly self: Obj;
  readonly kind: "local" | "remoting" | "rtmp" | "other";
  /** Remoting's URL; null for the others. */
  readonly url: string | null;
  /** What `uri` reads. */
  readonly uri: Value;
  /** Whether it failed, as an RTMP connection has by the end of its frame. */
  failed: boolean;
  headers: Header[];
  queue: Call[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bytes, joined once. */
function join(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }

  return out;
}

/**
 * A call's arguments as AMF0, a strict array of them, written with one
 * table of references, the array itself the first (adl: an argument met
 * twice, or an array or object holding itself, is a reference, the first
 * argument's object 1); or with `first` 0, a header's value, itself the
 * first (adl).
 */
export function remotingValue(
  v: Value | Value[],
  typedName: (constr: Value) => string | null,
  version: number,
  xml: (o: Obj) => string | null,
  first = 0,
): Uint8Array {
  const w = new Writer(typedName, version, null, { xmlText: xml, first });
  if (first === 1 && Array.isArray(v)) {
    w.arguments(v);
  } else {
    w.value(v as Value);
  }

  return w.finish();
}

/** A u16-long UTF-8 string, no marker. */
function utf(text: string): Uint8Array {
  const b = encoder.encode(text).subarray(0, 0xffff);
  return join([Uint8Array.of(b.length >> 8, b.length & 0xff), b]);
}

const u16 = (n: number) => Uint8Array.of((n >> 8) & 0xff, n & 0xff);
const u32 = (n: number) =>
  Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);

/** An AMF0 remoting packet: version 0, the headers, the calls, each answered at /1, /2... */
function packet(headers: Header[], calls: Call[]): Uint8Array {
  const out: Uint8Array[] = [u16(0), u16(headers.length)];
  for (const h of headers) {
    out.push(utf(h.name), Uint8Array.of(h.mustUnderstand ? 1 : 0), u32(h.value.length), h.value);
  }

  out.push(u16(calls.length));
  calls.forEach((call, i) => {
    out.push(utf(call.method), utf(`/${i + 1}`), u32(call.args.length), call.args);
  });
  return join(out);
}

/** A packet's messages' targets and values read, null where it is no packet. */
function messagesOf(
  bytes: Uint8Array,
  realm: avm1.Realm,
  version: number,
): [target: string, value: Value][] | null {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 2;
    const text = () => {
      const n = view.getUint16(at);
      at += 2;
      if (at + n > bytes.length) {
        throw new RangeError("past the end");
      }

      const s = decoder.decode(bytes.subarray(at, at + n));
      at += n;
      return s;
    };
    const value = () => {
      const reader = new Reader(bytes.subarray(at), realm, version);
      const v = reader.value();
      at += reader.at;
      return v;
    };
    const headers = view.getUint16(at);
    at += 2;
    for (let i = 0; i < headers; i++) {
      text();
      at += 5;
      value();
    }

    const count = view.getUint16(at);
    at += 2;
    const messages: [string, Value][] = [];
    for (let i = 0; i < count; i++) {
      const target = text();
      text();
      at += 4;
      messages.push([target, value()]);
    }

    return messages;
  } catch {
    return null;
  }
}

/**
 * The connections open, held by their objects weakly, and those with calls
 * waiting, sent a packet each at the end of a frame and let go.
 */
export class Remoting {
  private readonly connections = new WeakMap<Obj, Connection>();
  private waiting = new Set<Connection>();
  private failing = new Set<Connection>();
  private streamed = new Set<Connection>();

  constructor(private readonly host: NetConnectionHost) {}

  /** `c`'s call queued for the frame's end. */
  queue(c: Connection, call: Call): void {
    c.queue.push(call);
    this.waiting.add(c);
  }

  /** A frame's end: each RTMP connection made failed, and each connection's calls sent as one packet. */
  flush(): void {
    // A stream on a connection to what is neither remoting nor RTMP has
    // its onStatus told nothing (adl).
    const streamed = this.streamed;
    this.streamed = new Set();
    for (const c of streamed) {
      if (this.connections.get(c.self) === c) {
        this.host.callback(c.self, "onStatus", []);
      }
    }

    const failing = this.failing;
    this.failing = new Set();
    for (const c of failing) {
      if (this.connections.get(c.self) === c) {
        c.failed = true;
        this.status(c.self, "NetConnection.Connect.Failed", "error");
      }
    }

    const waiting = this.waiting;
    this.waiting = new Set();
    for (const c of waiting) {
      if (c.url === null || c.queue.length === 0 || this.connections.get(c.self) !== c) {
        continue;
      }

      const calls = c.queue;
      c.queue = [];
      const body = packet(c.headers, calls);
      this.host.net.fetch(
        {
          url: c.url,
          method: "POST",
          headers: [["Content-Type", "application/x-amf"]],
          body,
        },
        (result) => this.answered(c, calls, result.bytes),
      );
    }
  }

  private answered(c: Connection, calls: Call[], bytes: Uint8Array | null): void {
    const host = this.host;
    if (bytes === null) {
      // A failed request: the connection's onStatus with nothing, if it is still open.
      if (this.connections.get(c.self) === c) {
        host.callback(c.self, "onStatus", []);
      }

      return;
    }

    // Flash ignores an answer that is no packet.
    for (const [target, value] of messagesOf(bytes, host.realm, host.version) ?? []) {
      const m = /^\/(\d+)\/(onResult|onStatus)$/.exec(target);
      const responder = m ? calls[Number(m[1]) - 1]?.responder : null;
      if (m && responder) {
        host.callback(responder, m[2], [value]);
      }
    }
  }

  connection(self: Obj): Connection | undefined {
    return this.connections.get(self);
  }

  /**
   * A stream made on `self`: whether it has a stream's state, as on a
   * connection made that has not failed.
   */
  streams(self: Obj): boolean {
    const c = this.connections.get(self);
    if (c?.kind === "other") {
      this.streamed.add(c);
    }

    return c !== undefined && !c.failed;
  }

  /** `self` connected as `kind`, `uri` its URI; the connection it had closed first. */
  open(self: Obj, kind: Connection["kind"], uri: Value, url: string | null = null): void {
    if (this.connections.has(self)) {
      this.close(self, false);
    }

    const c: Connection = { self, kind, url, uri, failed: false, headers: [], queue: [] };
    this.connections.set(self, c);
    if (kind === "local") {
      this.status(self, "NetConnection.Connect.Success");
    } else if (kind === "rtmp") {
      this.failing.add(c);
    }
  }

  /** `self`'s connection closed: Closed, and where a script closed remoting, onStatus with nothing. */
  close(self: Obj, explicit: boolean): void {
    const c = this.connections.get(self);
    if (c === undefined) {
      return;
    }

    this.connections.delete(self);
    this.waiting.delete(c);
    this.failing.delete(c);
    this.streamed.delete(c);
    this.status(self, "NetConnection.Connect.Closed");
    if (explicit && c.url !== null) {
      this.host.callback(self, "onStatus", []);
    }
  }

  private status(self: Obj, code: string, level = "status"): void {
    const { realm, version } = this.host;
    const event = realm.newObject(version);
    avm1.set(event, "code", code, version);
    avm1.set(event, "level", level, version);
    this.host.callback(self, "onStatus", [event]);
  }
}

/** `NetConnection`. */
export function netConnectionClass(host: NetConnectionHost, remoting: Remoting): Obj {
  const realm = host.realm;
  const made = new WeakSet<Obj>();
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self) => {
      made.add(self);
      return self;
    },
    () => undefined,
  );
  const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE;
  const typedName = (c: Value) => host.registeredName(c);
  const xml = (o: Obj) => host.xmlText(o);
  // A subclass's `super.call(...)` is the connection's call: super's `this` is it.
  const connectionOf = (self: Obj): Obj | null => {
    const o = self instanceof avm1.Avm1Super ? self.self : self;
    return made.has(o) ? o : null;
  };
  const getter = (name: string, get: (c: Connection | undefined) => Value) => {
    const p = proto.add(name, undefined, 0);
    p.get = realm.method((self) => {
      const o = connectionOf(self);
      return o === null ? undefined : get(remoting.connection(o));
    });
  };
  // From SWF 6, as adl has them; each gives undefined but connect.
  const answering = (name: string, f: (self: Obj, args: Value[], v: number) => Value) =>
    proto.define(
      name,
      realm.method((self, args, v) => {
        const o = connectionOf(self);
        return o === null ? undefined : f(o, args, v);
      }),
      FIXED | avm1.VERSION_6,
    );
  const method = (name: string, f: (self: Obj, args: Value[], v: number) => void) =>
    answering(name, (self, args, v) => {
      f(self, args, v);
      return undefined;
    });

  getter("protocol", (c) => (c?.kind === "local" ? "rtmp" : undefined));
  // True for anything given, whether or not it connects, but undefined up
  // to SWF 6; nothing given, or undefined up to SWF 6, connects nothing (adl).
  answering("connect", (self, args, v) => {
    if (args.length === 0) {
      return undefined;
    }

    const url = args[0];
    if (url === undefined && v <= 6) {
      return false;
    }

    if (url === undefined || url === null) {
      remoting.open(self, "local", url === null ? "null" : undefined);
      return true;
    }

    const text = avm1.stringOf(url, v);
    if (/^https?:\/\//i.test(text)) {
      remoting.open(self, "remoting", text, text);
    } else {
      remoting.open(self, /^rtm(p[a-z]*|fp):/i.test(text) ? "rtmp" : "other", text);
    }

    return true;
  });
  method("close", (self) => remoting.close(self, true));
  method("call", (self, args, v) => {
    const method = avm1.stringOf(args[0], v);
    const values = args.slice(2);
    const c = remoting.connection(self);
    if (c === undefined) {
      return;
    }

    // The local connection sends nothing, so writes nothing.
    if (c.url === null) {
      return;
    }

    const responder =
      args.length > 1 ? (args[1] instanceof avm1.Avm1Object ? args[1] : realm.newObject(v)) : null;
    remoting.queue(c, { method, args: remotingValue(values, typedName, v, xml, 1), responder });
  });
  method("addHeader", (self, args, v) => {
    const name = avm1.stringOf(args[0], v);
    const mustUnderstand = args.length > 1 ? avm1.toBoolean(args[1], v) : true;
    const value = remotingValue(args.length > 2 ? args[2] : null, typedName, v, xml);
    const c = remoting.connection(self);
    if (c !== undefined) {
      // One header of a name, its case aside: the last set.
      c.headers = c.headers.filter((h) => h.name.toLowerCase() !== name.toLowerCase());
      c.headers.push({ name, mustUnderstand, value });
    }
  });
  getter("isConnected", (c) => c?.kind === "local");
  getter("uri", (c) => c?.uri);
  return constr;
}
