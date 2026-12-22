// What an AVM1 movie's calls out to the page are let through by: the page's
// ExternalInterface, where every SWF calling it is allowed, and the URLs of
// the SWFs whose code calls it or fscommand, known by their compiled blocks
// (docs/avm1.md, "ExternalInterface"); and what the page's own scripting of
// the movie goes through (docs/avm1.md, "The page's scripting").
import { avm1 } from "@swf2es/runtime";
import type { MovieClip } from "../display/display.js";
import type { ExternalInterfaceHost } from "../hosts.js";
import type { Avm1 } from "./avm1.js";
import { type Avm1Type, Reflection } from "./describe.js";
import type { ExternalHost } from "./globals/ExternalInterface.js";
import { type PageHook, PageHooks, type Slot } from "./hooks.js";
import { type PageListener, PageListeners } from "./listeners.js";
import type { Avm1Swf } from "./swf.js";

type Value = avm1.Value;

/** JavaScript's primitives that ActionScript has none of. */
const NOT_AVM1 = new Set(["symbol", "bigint"]);

/**
 * `error`, its stack made text now: V8 keeps the frames an unread stack is
 * made of, and through them the movie an Error the page keeps came out of.
 */
function settled<T extends Error>(error: T): T {
  void error.stack;
  return error;
}

/** The message of whatever the page threw, whose members may throw or be anything. */
function messageOf(error: unknown): string {
  try {
    return String(error instanceof Error ? settled(error).message : error);
  } catch {
    return "the page threw an exception";
  }
}

/** The page's ExternalInterface, and the SWFs that call out to the page. */
export class ExternalCalls implements ExternalHost {
  /** Page subscriptions run after the movie's own frame actions and timers. */
  afterFrame: (() => void) | null = null;
  /** A call from the page may change the stage between frames. */
  hostCalls = 0;

  /** Each SWF's blocks, by which a function's or block's code is known as that SWF's. */
  private readonly codeSwfs = new WeakMap<avm1.Region[], Avm1Swf>();
  /** The URLs of every SWF that has had code to run, unloaded ones too. */
  private readonly codeUrls = new Set<string>();
  /** The page's listeners for the movie's events, once it has one. */
  private listeners: PageListeners | null = null;
  /** The page's hooks on the movie's functions, once it has one. */
  private hooks: PageHooks | null = null;
  /** The ActionScript value each Error the page was given stands for, which thrown again is it again. */
  private readonly thrown = new WeakMap<object, { value: Value }>();
  /** What the page threw, by the throw it became, and by the Error made of it. */
  private readonly faults = new WeakMap<object, unknown>();
  /** What tells the page of an error of its code that nothing caught; the player's onUncaught without one. */
  report: ((error: unknown) => void) | null = null;

  constructor(
    private readonly movie: Avm1,
    private readonly host: ExternalInterfaceHost | null,
  ) {}

  get realm(): avm1.Realm {
    return this.movie.realm;
  }

  /**
   * The page's ExternalInterface, where it lets the code calling use it:
   * the SWF whose block or function is running, known by its code; where
   * a native is called with no code of a SWF's running, as a timer, a
   * network callback or the page's call calls one straight, every SWF that
   * has run code so far must be allowed, as AS3's natives ask when they
   * cannot tell their caller (hosts.ts's allows). The clip a function was
   * made in is not enough: a load can put another SWF in it.
   */
  externalBridge(): ExternalInterfaceHost | null {
    const host = this.host;
    const allows = host?.allows;
    if (host === null || allows === undefined) {
      return host;
    }

    return this.callerUrls().every((url) => allows.call(host, url)) ? host : null;
  }

  /**
   * The URL of the SWF whose code is running, known by its blocks; where
   * no SWF's code is running, as a timer, a network callback or the page
   * calls a native straight, every URL of a SWF that has had code.
   */
  callerUrls(): string[] {
    const caller = this.owner(this.movie.realm.current?.code);
    return caller !== undefined ? [caller.url] : [...this.codeUrls];
  }

  /** A unit's code belongs to its SWF, even after another movie fills the same clip. */
  owner(code: avm1.Region[] | undefined): Avm1Swf | undefined {
    return code && this.codeSwfs.get(this.movie.realm.units.get(code)?.blocks[0] ?? code);
  }

  /** `swf`'s code compiled: its blocks known as its own, and its URL among those that ran code. */
  ownCode(swf: Avm1Swf): void {
    for (const block of swf.blocks) {
      this.codeSwfs.set(block, swf);
    }

    if (swf.blocks.length > 0) {
      this.codeUrls.add(swf.url);
    }
  }

  /**
   * `body`, the page's call into a callback, run between frames or inside
   * a call out, in the root's activation as a timer's callback runs, and
   * what it queued run after it: what it returned, undefined where it did
   * not run or threw.
   */
  callIn(body: (cx: avm1.Activation) => Value): Value {
    const movie = this.movie;
    const root = movie.root as MovieClip | null;
    const cx = root === null || movie.halted || !movie.loaded ? null : movie.activationOf(root);
    if (cx === null) {
      return undefined;
    }

    let result: Value;
    movie.timers.begin();
    try {
      movie.rt.call(cx, () => {
        result = body(cx);
      });
      movie.queue.run();
    } finally {
      movie.timers.end();
    }

    return result;
  }

  /**
   * `callIn` for the page's scripting, which hears what ActionScript threw
   * and did not catch as an Error: ExternalInterface's callbacks give
   * undefined, as Flash's do, and stay with callIn.
   */
  private callOut(body: (cx: avm1.Activation) => Value): Value {
    let failure: Error | null = null;
    const result = this.callIn((cx) => {
      try {
        return body(cx);
      } catch (error) {
        if (error instanceof avm1.Avm1Throw) {
          failure = this.caught(error, this.faultOf(error));
          return undefined;
        }

        throw error;
      }
    });
    if (failure !== null) {
      throw failure;
    }

    return result;
  }

  /** Use GetMember and SetMember so a removed clip follows its path,
   * and lookups and conversions use the main SWF's version. */
  getMember(o: object, key: string, wrap: (value: Value, depth: number) => Value): Value {
    const version = this.movie.version;
    let depth = 1;
    const value = this.callOut((cx) => {
      const member = this.movie.rt.version(version).getMember(cx, key, o);
      // Capture super's starting point before a queued action or another
      // property read can change it, as CallMethod does for this version.
      if (version >= 7 && member instanceof avm1.ScriptFunction) {
        depth = Math.max(avm1.foundDepth, 1);
      }

      return member;
    });

    return wrap(value, depth);
  }

  setMember(o: object, key: string, value: Value): void {
    this.hostCalls++;
    this.callOut((cx) => {
      this.movie.rt.version(this.movie.version).setMember(cx, value, key, o);
      return undefined;
    });
  }

  invoke(fn: object, receiver: object | undefined, args: Value[], depth: number): Value {
    this.hostCalls++;
    return this.callOut(() => {
      const self =
        receiver instanceof avm1.Avm1Object && receiver.display
          ? receiver.display.live()
          : receiver;
      if (self === null) {
        return undefined;
      }

      return avm1.invoke(fn, self, args, this.movie.version, receiver ? depth : 0);
    });
  }

  callable(value: object): boolean {
    return value instanceof avm1.Avm1Function;
  }

  /**
   * `new` of a function, or of the class a dotted name names from
   * `_global`, looked up as the main SWF's code looks names up. A name or
   * an object that is no function throws a TypeError, and what the lookup
   * or the constructor throws and does not catch an Error with its text.
   */
  construct(constr: object | string, args: Value[]): Value {
    const version = this.movie.version;
    let outcome: "stopped" | "refused" | "made" = "stopped";
    this.hostCalls++;
    const made = this.callOut((cx) => {
      const fn = typeof constr === "string" ? this.named(cx, constr) : constr;
      if (!(fn instanceof avm1.Avm1Function)) {
        outcome = "refused";
        return undefined;
      }

      const object = this.realm.construct(fn, args, version);
      outcome = "made";
      return object;
    });

    switch (outcome as "stopped" | "refused" | "made") {
      case "stopped":
        throw settled(new Error("swf2es: this movie's scripts no longer run"));
      case "refused": {
        const what =
          typeof constr === "string" ? `called ${JSON.stringify(constr)}` : "to construct";
        throw settled(new TypeError(`swf2es: no ActionScript class ${what}`));
      }
      case "made":
        return made;
    }
  }

  /**
   * What ActionScript threw to the page, as an Error the page's code may
   * throw on for the same value (`exception`): the page's own Error where
   * it was one of its functions that threw it, else one with its text.
   */
  private caught({ value }: avm1.Avm1Throw, fault?: unknown): Error {
    let error: Error;
    if (fault instanceof Error) {
      error = fault;
    } else {
      let text = "ActionScript threw an exception";
      try {
        text = avm1.stringOf(value, this.movie.version) || text;
      } catch (thrown) {
        if (!(thrown instanceof avm1.Avm1Throw)) {
          throw thrown;
        }
      }

      error = settled(new Error(text));
    }

    this.thrown.set(error, { value });
    return error;
  }

  /**
   * A function of the movie's that runs `run` with its `this` and
   * arguments, with a `prototype` of its own as the SWF's functions have.
   * What `run` throws should come of `exception`.
   */
  newFunction(run: (self: Value, args: Value[]) => Value): avm1.Avm1Function {
    const realm = this.realm;
    const fn = realm.rawMethod(run);
    const prototype = new avm1.Avm1Object(realm.objectProto);
    prototype.define("constructor", fn, avm1.DONT_ENUM);
    fn.define("prototype", prototype, avm1.DONT_ENUM | avm1.DONT_DELETE);
    return fn;
  }

  /**
   * What to throw in ActionScript for `error`, which the page's code threw:
   * `object` where it is a handle's, a primitive as it is, what
   * ActionScript threw to the page again, and else an Error of its message.
   * It throws nothing itself, whatever the page threw.
   */
  exception(error: unknown, object: object | undefined): Error {
    // The SWF stopped for good under the page's call: no ActionScript catches that.
    if (this.stops(error)) {
      return error;
    }

    let value: Value;
    if (object !== undefined) {
      value = object;
    } else if (avm1.isPrimitive(error as Value) && !NOT_AVM1.has(typeof error)) {
      value = error as Value;
    } else {
      const known = this.thrown.get(error as object);
      if (known !== undefined) {
        value = known.value;
      } else {
        const message = messageOf(error);
        try {
          value = this.realm.construct(this.realm.Error.constr, [message], this.movie.version);
          // ActionScript that catches it may throw it on.
          this.faults.set(value as object, error);
        } catch (failure) {
          // A setter the SWF put on Error's prototype threw, or the stack has run out.
          if (!(failure instanceof avm1.Avm1Throw)) {
            return failure as Error;
          }

          value = message;
        }
      }
    }

    const thrown = new avm1.Avm1Throw(value);
    this.faults.set(thrown, error);
    return thrown;
  }

  /** Whether `error` ends the SWF's code for good, and is no error of the page's nor of the player's. */
  stops(error: unknown): error is Error {
    return error instanceof avm1.Halt;
  }

  /** What the page threw that became `thrown`, or the Error made of it that ActionScript threw on. */
  private faultOf(thrown: avm1.Avm1Throw): unknown {
    return this.faults.get(thrown) ?? this.faults.get(thrown.value as object);
  }

  /** A throw nothing caught: one of the page's own code told to the page. */
  uncaught(value: Value, thrown: avm1.Avm1Throw | undefined): void {
    for (const key of [thrown, value]) {
      if (key instanceof Object && this.faults.has(key)) {
        const fault = this.faults.get(key);
        if (this.report !== null) {
          this.report(fault);
        } else {
          this.movie.onUncaught(fault);
        }

        return;
      }
    }
  }

  /**
   * `call` called after `object`'s handler `name` each time the player
   * calls it, until what this gives is called; a removed clip's reference
   * listens to the clip at its path, and throws where there is none.
   */
  listen(object: object, name: string, call: PageListener): () => void {
    const live = this.live(object);
    this.listeners ??= new PageListeners(this.movie);
    return this.listeners.add(live, name, call);
  }

  /**
   * `call` run in the place of a function of the SWF's, until what this
   * gives is called: the one `member` names on `target`, or on the
   * instances of the class a dotted name names from `_global`, on the
   * class itself after "static ". "get " or "set " before a property's name
   * is its getter or setter.
   */
  hook(target: object | string, member: string, call: PageHook): () => void {
    let name = member;
    let on: Value = target;
    if (typeof target === "string") {
      const isStatic = name.startsWith("static ");
      name = isStatic ? name.slice(7) : name;
      const path = isStatic ? target : `${target}.prototype`;
      on = this.callOut((cx) => this.named(cx, path));
      if (!(on instanceof avm1.Avm1Object)) {
        throw settled(
          new TypeError(`swf2es: no ActionScript class called ${JSON.stringify(target)}`),
        );
      }
    }

    const slot: Slot = name.startsWith("get ") ? "get" : name.startsWith("set ") ? "set" : "value";
    this.hooks ??= new PageHooks(this.movie);
    return this.hooks.add(
      this.live(on as object),
      slot === "value" ? name : name.slice(4),
      slot,
      (self, args, original) => this.hooked(call, self, args, original),
    );
  }

  /** One call of a page's hook, which gets what the function throws as an Error, as its own calls' throws. */
  private hooked(
    call: PageHook,
    self: Value,
    args: Value[],
    original: (args: Value[]) => Value,
  ): Value {
    // What ends the scripts, past a limit or for good, ends them whatever the page makes of it.
    let end: { error: unknown } | null = null;
    const proceed = (given: Value[]): Value => {
      // After an `await` no ActionScript is running for it to be called from.
      if (this.realm.current === null) {
        this.hostCalls++;
        return this.callOut(() => original(given));
      }

      try {
        try {
          return original(given);
        } catch (error) {
          throw error instanceof avm1.Avm1Throw ? this.caught(error, this.faultOf(error)) : error;
        }
      } catch (error) {
        if (!this.thrown.has(error as object)) {
          end = { error };
        }

        throw error;
      }
    };

    try {
      return call(self, args, proceed);
    } finally {
      if (end !== null) {
        // biome-ignore lint/correctness/noUnsafeFinally: it replaces what the page returned or threw.
        throw (end as { error: unknown }).error;
      }
    }
  }

  /** `object`'s members, its class and its prototypes' as they are now, no getter called. */
  describe(object: object): Avm1Type {
    return new Reflection(this.realm, this.movie.version).describe(this.live(object));
  }

  /** The classes the SWF put on `_global`, and the packages they are in. */
  definitions(): string[] {
    return new Reflection(this.realm, this.movie.version).definitions();
  }

  /** What a dotted name names from `_global`, looked up as the main SWF's code looks names up. */
  private named(cx: avm1.Activation, path: string): Value {
    let value: Value = this.realm.global;
    for (const name of path.split(".")) {
      value = this.movie.rt.version(this.movie.version).getMember(cx, name, value);
    }

    return value;
  }

  /** The object a reference reaches now, a clip's the one at its path: none for one removed, which throws. */
  private live(object: object): avm1.Avm1Object {
    const live =
      object instanceof avm1.Avm1Object && object.display !== null ? object.display.live() : object;
    if (!(live instanceof avm1.Avm1Object)) {
      throw settled(new TypeError("swf2es: this clip was removed"));
    }

    return live;
  }

  /** Whether the page listens to `object` for one of the handlers `names`. */
  hears(object: avm1.Avm1Object, names: readonly string[]): boolean {
    return this.listeners?.hears(object, names) ?? false;
  }
}
