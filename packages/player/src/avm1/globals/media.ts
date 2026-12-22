// Local capture uses the same devices as AS3. NetStream is still a placeholder.

import { avm1 } from "@swf2es/runtime";
import type { CaptureDevice } from "../../hosts.js";
import { CameraState } from "../../media/camera.js";
import { captureDeviceName, captureDeviceNames } from "../../media/capture-devices.js";
import { microphoneRates } from "../../media/capture-resampler.js";
import { MicrophoneState } from "../../media/microphone.js";
import { type Avm1Capture, Avm1Device } from "../capture.js";
import { videoOf } from "./Video.js";

const HIDDEN = avm1.DONT_ENUM | avm1.DONT_DELETE;

/**
 * A class whose prototype has `methods`, each doing nothing, from the
 * version its flags give; `made` sees each object new makes.
 */
function placeholderClass(
  realm: avm1.Realm,
  methods: [name: string, flags: number][],
  made?: (self: avm1.Avm1Object, args: avm1.Value[]) => void,
): { constr: avm1.Avm1Function; proto: avm1.Avm1Object } {
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self, args) => {
      made?.(self, args);
      return self;
    },
    () => undefined,
  );

  for (const [name, flags] of methods) {
    proto.define(
      name,
      realm.method(() => undefined),
      HIDDEN | flags,
    );
  }

  return { constr, proto };
}

type Value = avm1.Value;
type Device = CameraState | MicrophoneState;

/** AS2's get returns the same object each time. Only these objects have device state. */
function deviceClass<T extends Device>(
  realm: avm1.Realm,
  capture: Avm1Capture,
  kind: "Camera" | "Microphone",
  states: Map<avm1.Avm1Object, T>,
  create: (client: Avm1Device, device: CaptureDevice, index: number) => T,
  properties: (
    device: T,
    property: (name: string, read: () => Value, flags?: number) => void,
  ) => void,
) {
  const { constr, proto } = placeholderClass(realm, []);
  const objects = new Map<number, avm1.Avm1Object>();
  const devices = () => {
    const { session } = capture;
    if (session.unprepared) {
      // A computed name may have escaped the scan. A later call can see the devices.
      void session.prepare();
    }

    return kind === "Camera" ? session.host?.cameras : session.host?.microphones;
  };

  constr.define(
    "get",
    realm.method((_, args, version) => {
      const index = args[0] === undefined ? 0 : Math.trunc(avm1.toNumber(args[0], version));
      const device = devices()?.[index];
      if (
        !device ||
        capture.destroyed ||
        (kind === "Microphone" && !capture.session.host?.openMicrophone)
      ) {
        return null;
      }

      const existing = objects.get(index);
      if (existing) {
        return existing;
      }

      const object = realm.construct(constr, [], version) as avm1.Avm1Object;
      const state = create(new Avm1Device(capture, object), device, index);
      states.set(object, state);
      objects.set(index, object);

      const property = (name: string, read: () => Value, flags = avm1.VERSION_6) => {
        const field = object.add(name, undefined, flags | avm1.DONT_DELETE | avm1.READ_ONLY);
        field.get = realm.method(() => read());
      };

      property("name", () => captureDeviceName(devices()?.[index] ?? device, index, kind));
      property("index", () => index);
      property("muted", () => state.muted);
      property("activityLevel", () => state.activityLevel);
      properties(state, property);
      return object;
    }),
    0,
  );

  const names = constr.add("names", undefined, 0);
  names.get = realm.method((_, __, version) =>
    realm.newArray(captureDeviceNames(devices() ?? [], kind), version),
  );
  names.set = realm.method(() => undefined);

  const method = (
    name: string,
    apply: (state: T, args: Value[], version: number) => void,
    flags = avm1.VERSION_6,
  ) => {
    proto.define(
      name,
      realm.method((self, args, version) => {
        const state = states.get(self);
        if (state) {
          apply(state, args, version);
        }

        return undefined;
      }),
      HIDDEN | flags,
    );
  };

  return { constr, method };
}

function integer(value: Value, version: number, fallback = 0): number {
  return value === undefined ? fallback : avm1.toNumber(value, version) | 0;
}

function level(value: Value, version: number, fallback: number): number {
  return Math.max(0, Math.min(100, integer(value, version, fallback)));
}

/** Device behaviour follows Adobe's ActionScript 2.0 reference. adl has no devices here. */
export function cameraClass(realm: avm1.Realm, capture: Avm1Capture): avm1.Avm1Function {
  const { constr, method } = deviceClass(
    realm,
    capture,
    "Camera",
    capture.cameras,
    (client, device, index) => new CameraState(client, device, index),
    (camera, property) => {
      property("bandwidth", () => camera.bandwidth);
      property("currentFps", () => camera.currentFPS);
      property("fps", () => camera.fps);
      property("height", () => camera.height);
      property("keyFrameInterval", () => camera.keyFrameInterval);
      property("loopback", () => camera.loopback);
      property("motionLevel", () => camera.motionLevel);
      property("motionTimeOut", () => camera.motionTimeout);
      property("quality", () => camera.quality);
      property("width", () => camera.width);
    },
  );

  method("setCursor", () => {});
  method("setKeyFrameInterval", (camera, args, v) => {
    camera.keyFrameInterval = Math.max(1, Math.min(300, integer(args[0], v, 15)));
  });
  method("setLoopback", (camera, args, v) => {
    camera.loopback = avm1.toBoolean(args[0], v);
  });
  method("setMode", (camera, args, v) => {
    const fps = avm1.toNumber(args[2], v);
    camera.setMode({
      width: Math.max(1, integer(args[0], v, 160)),
      height: Math.max(1, integer(args[1], v, 120)),
      fps: args[2] !== undefined && Number.isFinite(fps) ? Math.max(1, Math.min(1000, fps)) : 15,
      favorArea: args[3] === undefined || avm1.toBoolean(args[3], v),
    });
  });
  method("setMotionLevel", (camera, args, v) => {
    camera.motionLevel = level(args[0], v, 50);
    camera.motionTimeout = Math.max(0, integer(args[1], v, 2000));
  });
  method("setQuality", (camera, args, v) => {
    camera.bandwidth = Math.max(0, integer(args[0], v, 16384));
    camera.quality = level(args[1], v, 0);
  });

  return constr;
}

export function microphoneClass(realm: avm1.Realm, capture: Avm1Capture): avm1.Avm1Function {
  const { constr, method } = deviceClass(
    realm,
    capture,
    "Microphone",
    capture.microphones,
    (client, device, index) => new MicrophoneState(client, device, index),
    (mic, property) => {
      property("codec", () => mic.codec.toUpperCase(), avm1.VERSION_10);
      property("encodeQuality", () => mic.encodeQuality, avm1.VERSION_10);
      property("framesPerPacket", () => mic.framesPerPacket, avm1.VERSION_10);
      property("gain", () => mic.gain);
      property("rate", () => mic.rate);
      property("silenceLevel", () => mic.silenceLevel);
      property("silenceTimeOut", () => mic.silenceTimeout);
      property("useEchoSuppression", () => mic.useEchoSuppression);
    },
  );

  method(
    "setCodec",
    (mic, args, v) => {
      switch (avm1.stringOf(args[0], v).toUpperCase()) {
        case "SPEEX":
          mic.codec = "Speex";
          mic.setRate(16);
          break;
        case "NELLYMOSER":
          mic.codec = "NellyMoser";
          break;
      }
    },
    avm1.VERSION_10,
  );
  method(
    "setEncodeQuality",
    (mic, args, v) => {
      mic.encodeQuality = Math.max(0, Math.min(10, integer(args[0], v, 6)));
    },
    avm1.VERSION_10,
  );
  method(
    "setFramesPerPacket",
    (mic, args, v) => {
      mic.framesPerPacket = Math.max(1, Math.min(10, integer(args[0], v, 2)));
    },
    avm1.VERSION_10,
  );
  method("setGain", (mic, args, v) => {
    mic.gain = level(args[0], v, 50);
    mic.settings();
  });
  method("setRate", (mic, args, v) => {
    const rate = integer(args[0], v, 8);
    if (microphoneRates.has(rate)) {
      mic.setRate(rate);
    }
  });
  method("setSilenceLevel", (mic, args, v) => {
    mic.silenceLevel = level(args[0], v, 10);
    mic.silenceTimeout = Math.max(0, integer(args[1], v, 2000));
  });
  method("setUseEchoSuppression", (mic, args, v) => {
    mic.useEchoSuppression = avm1.toBoolean(args[0], v);
    mic.settings();
  });

  return constr;
}

/** What a stream on the local connection reads, which plays nothing, its buffer's time aside. */
const STREAM_VALUES: [string, avm1.Value][] = [
  ["audiocodec", 128],
  ["bufferLength", 0],
  ["bytesLoaded", 0],
  ["bytesTotal", 0],
  ["currentFps", 0],
  ["decodedFrames", 0],
  ["liveDelay", 0],
  ["time", 0],
  ["videocodec", 2048],
];

/** A stream made on a NetConnection: whether it has a stream's state (NetConnection.ts). */
export interface StreamConnections {
  streams(connection: avm1.Avm1Object): boolean;
}

/**
 * `_global.NetStream`: what plays a stream from SWF 5, what publishes or
 * closes one from SWF 6, getInfo from SWF 10. Its properties read
 * undefined, as a stream's do before it connects. The first stream made
 * on a NetConnection that connect took, failed not yet, gives the
 * prototype enumerable getters of a stream's state from SWF 6, over what
 * a script set there, which such a stream reads as one that has found
 * nothing to play (adl). Nothing plays, and play tells nothing.
 */
export function netStreamClass(
  realm: avm1.Realm,
  connections: StreamConnections,
): avm1.Avm1Function {
  const buffers = new WeakMap<avm1.Avm1Object, { time: number }>();
  const ofStream =
    (read: (buffer: { time: number }) => avm1.Value) =>
    (self: avm1.Avm1Object): avm1.Value => {
      const buffer = buffers.get(self);
      return buffer === undefined ? undefined : read(buffer);
    };
  let streamed = false;
  const made = (self: avm1.Avm1Object, args: avm1.Value[]) => {
    const connection = args.length > 0 ? args[0] : undefined;
    if (!(connection instanceof avm1.Avm1Object) || !connections.streams(connection)) {
      return;
    }

    buffers.set(self, { time: 0 });
    if (streamed) {
      return;
    }

    streamed = true;
    const getter = (name: string, read: (self: avm1.Avm1Object) => avm1.Value) => {
      const p = proto.add(name, undefined, avm1.VERSION_6);
      p.get = realm.method((self) => read(self));
    };

    for (const [name, value] of STREAM_VALUES) {
      getter(
        name,
        ofStream(() => value),
      );
    }

    getter(
      "bufferTime",
      ofStream((buffer) => buffer.time),
    );
  };
  const { constr, proto } = placeholderClass(
    realm,
    [
      ["attachAudio", avm1.VERSION_6],
      ["attachVideo", avm1.VERSION_6],
      ["close", avm1.VERSION_6],
      ["getInfo", avm1.VERSION_10],
      ["onPeerConnect", 0],
      ["pause", 0],
      ["play", 0],
      ["play2", 0],
      ["publish", 0],
      ["receiveAudio", 0],
      ["receiveVideo", 0],
      ["seek", 0],
      ["send", avm1.VERSION_6],
    ],
    made,
  );
  proto.define(
    "setBufferTime",
    realm.method((self, args, version) => {
      const buffer = buffers.get(self);
      if (buffer !== undefined) {
        buffer.time = avm1.toNumber(args[0], version);
      }

      return undefined;
    }),
    HIDDEN | avm1.VERSION_6,
  );

  for (const name of ["backBufferTime", "checkPolicyFile", "maxPauseBufferTime"]) {
    const p = proto.add(name, undefined, HIDDEN);
    p.get = realm.method((self) =>
      name === "checkPolicyFile" && buffers.has(self) ? false : undefined,
    );
    p.set = realm.method(() => undefined);
  }

  return constr;
}

/** Only a placed Video has a box in which to show the camera. */
export function videoClass(realm: avm1.Realm, capture: Avm1Capture) {
  const video = placeholderClass(realm, []);
  video.proto.define(
    "attachVideo",
    realm.method((self, args) => {
      const display = videoOf(self);
      if (display) {
        capture.attachVideo(display, args[0]);
      }

      return undefined;
    }),
    HIDDEN | avm1.VERSION_6,
  );
  video.proto.define(
    "clear",
    realm.method((self) => {
      videoOf(self)?.clear();
      return undefined;
    }),
    HIDDEN | avm1.VERSION_6,
  );

  return video;
}
