import { avm1 } from "@swf2es/runtime";
import { VideoObject } from "../../display/videoobject.js";

/** Only a placed Video has a display object. `new Video()` has just the prototype. */
export function videoOf(self: avm1.Value): VideoObject | null {
  const display = self instanceof avm1.Avm1Object ? self.display?.live()?.display?.target : null;
  return display instanceof VideoObject ? display : null;
}

const initialized = new WeakSet<avm1.Avm1Object>();

/** adl installs these properties on the current prototype at its first placement. */
export function videoPrototype(
  realm: avm1.Realm,
  video: { constr: avm1.Avm1Function; proto: avm1.Avm1Object } | null,
  version: number,
): avm1.Avm1Object {
  if (!video) {
    return realm.objectProto;
  }

  const current = avm1.get(video.constr, "prototype", version);
  const proto = current instanceof avm1.Avm1Object ? current : video.proto;
  if (initialized.has(proto)) {
    return proto;
  }

  initialized.add(proto);
  const property = (name: string, read: (display: VideoObject) => avm1.Value) => {
    const p = proto.define(name, undefined, avm1.VERSION_6);
    p.get = realm.method((self) => {
      const display = videoOf(self);
      return display ? read(display) : undefined;
    });
    return p;
  };

  // _width and _height are the placed box. These are the source's dimensions.
  property("width", (d) => d.source?.picture?.width ?? 0);
  property("height", (d) => d.source?.picture?.height ?? 0);
  property("smoothing", (d) => d.smoothing).set = realm.method((self, args, version) => {
    const display = videoOf(self);
    if (display) {
      display.smoothing = avm1.toBoolean(args[0], version);
    }

    return undefined;
  });
  property("deblocking", (d) => (d.character?.type === "video" ? d.character.deblocking : 0)).set =
    realm.method((self, args, version) => {
      const stream = videoOf(self)?.character;
      if (stream?.type === "video") {
        const value = avm1.toNumber(args[0], version);
        stream.deblocking = value > 0 && value < 2147483648 ? Math.min(7, Math.trunc(value)) : 0;
      }

      return undefined;
    });

  return proto;
}
