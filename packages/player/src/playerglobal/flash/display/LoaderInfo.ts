// flash.display.LoaderInfo: what is known of a SWF or image, the main one's or a
// Loader's; Loads.loaderInfo makes one and keeps its facts on it.
import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../scripting.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

interface SwfFacts {
  version: number;
  frameRate: number;
  width: number;
  height: number;
  as3: boolean;
}

interface ImageFacts {
  width: number;
  height: number;
  contentType: string;
}

/** A LoaderInfo's facts about its SWF, which Flash refuses to tell before the SWF is loaded: Error #2099. */
function factsOf(
  s: Scripting,
  info: { $swf: SwfFacts | null; $image: ImageFacts | null },
): SwfFacts {
  if (info.$image) {
    throw s.rt.error("Error", 2098);
  }

  if (!info.$swf) {
    throw s.rt.error("Error", 2099);
  }

  return info.$swf;
}

/** Error #2099 until `info` has its content's facts, an image's or a SWF's. */
function checkLoaded(
  s: Scripting,
  info: { $swf: SwfFacts | null; $image: ImageFacts | null },
): void {
  if (!info.$image) {
    factsOf(s, info);
  }
}

/**
 * The UncaughtErrorEvents of `owner`, a Loader or a LoaderInfo, made when
 * first asked for: each has its own, as in Flash, where a loaded SWF's
 * error is told to its LoaderInfo's, then its Loader's (scripting/uncaught.ts).
 */
export function uncaughtErrorEvents(s: Scripting, owner: AsObject): AsObject {
  if (!owner.$uncaught) {
    owner.$uncaught = s.rt.construct(s.rt.classNamed("flash.events::UncaughtErrorEvents"));
  }

  return owner.$uncaught;
}

export function loaderInfoNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class LoaderInfoNatives {
    declare $loader: AsObject | null;
    declare $content: AsObject | null;
    declare $bytes: Uint8Array | null;
    declare $swf: SwfFacts | null;
    /** Whether its SWF is its content yet: Flash's contentType is null till then, through the last PROGRESS. */
    declare $typed: boolean;
    declare $image: ImageFacts | null;
    declare $url: string | null;
    /** What `parameters` tells (Loads.loaderInfo): its LoaderContext's, its URL's query, or the main SWF's flashvars. */
    declare $params: ReadonlyMap<string, string>;
    /** The application domain its content loads into, as its load chose it; unset for the main SWF's. */
    declare $domain: avm2.Domain | undefined;
    /** The URL the content gets when it is placed, for a load from bytes. */
    declare $dynamic: string | undefined;
    /** The URL of the SWF the Loader belongs to, even before its first load. */
    declare $loaderURL: string | null;
    declare $loaded: number;
    declare $total: number;
    declare $shared: AsObject | undefined;
    declare $uncaught: AsObject | undefined;

    get loader(): Value {
      return this.$loader;
    }

    get content(): Value {
      return this.$content;
    }

    get url(): Value {
      return this.$url;
    }

    get loaderURL(): Value {
      return this.$loaderURL;
    }

    get isURLInaccessible(): boolean {
      return false;
    }

    get bytesLoaded(): number {
      return this.$loaded;
    }

    get bytesTotal(): number {
      return this.$total;
    }

    // The domain its load chose (Loads.loadDomain), or the main SWF's.
    get applicationDomain(): Value {
      return this.$domain || this.$swf
        ? s.code.applicationDomainOf(this.$domain ?? s.mainDomain)
        : null;
    }

    get swfVersion(): number {
      return factsOf(s, this).version;
    }

    get actionScriptVersion(): number {
      return factsOf(s, this).as3 ? 3 : 2;
    }

    get frameRate(): number {
      return factsOf(s, this).frameRate;
    }

    get width(): number {
      return (this.$image ?? factsOf(s, this)).width;
    }

    get height(): number {
      return (this.$image ?? factsOf(s, this)).height;
    }

    get contentType(): Value {
      return (
        this.$image?.contentType ??
        (this.$swf && this.$typed ? "application/x-shockwave-flash" : null)
      );
    }

    get sharedEvents(): Value {
      if (!this.$shared) {
        this.$shared = s.rt.construct(s.rt.classNamed("flash.events::EventDispatcher"));
      }

      return this.$shared;
    }

    get sameDomain(): boolean {
      checkLoaded(s, this);
      return true;
    }

    get childAllowsParent(): boolean {
      checkLoaded(s, this);
      return true;
    }

    get parentAllowsChild(): boolean {
      checkLoaded(s, this);
      return true;
    }

    get parentSandboxBridge(): Value {
      return null;
    }

    set parentSandboxBridge(_v: Value) {
      // One sandbox.
    }

    get childSandboxBridge(): Value {
      return null;
    }

    set childSandboxBridge(_v: Value) {
      // One sandbox.
    }

    /** The SWF's bytes as a ByteArray, when they are known. */
    get bytes(): Value {
      if (!this.$bytes) {
        return null;
      }

      const array = s.rt.construct(s.rt.classNamed("flash.utils::ByteArray")) as AsObject;
      const b = avm2.bytesOf(s.rt, array);
      b.write(this.$bytes);
      b.position = 0;
      return array;
    }

    // A new object at each ask, as Flash's: a script that changes one changes no other.
    "flash.display:LoaderInfo::_getArgs"(): Value {
      const args = s.rt.objectTraits.instance();
      for (const [name, value] of this.$params) {
        s.rt.setProperty(args, s.rt.publicName(name), value);
      }

      return args;
    }

    "flash.display:LoaderInfo::_getUncaughtErrorEvents"(): Value {
      return uncaughtErrorEvents(s, this);
    }

    "flash.display:LoaderInfo::_setUncaughtErrorEvents"(v: Value): void {
      this.$uncaught = v;
    }

    static getLoaderInfoByDefinition(_object: Value): Value {
      return null;
    }
  }

  avm2.registerNativeClass(natives, "flash.display::LoaderInfo", LoaderInfoNatives);
  return natives;
}
