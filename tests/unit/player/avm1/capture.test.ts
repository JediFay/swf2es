import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  CameraEvents,
  CameraPicture,
  CaptureHost,
  MicrophoneEvents,
} from "../../../../packages/player/dist/hosts.js";
import type { AudioHost } from "../../../../packages/player/dist/media/audio.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";
import { files, movie, play, take } from "./network.ts";

const device = { id: "fake", name: "" };
const host: CaptureHost = {
  cameras: [device],
  microphones: [device],
  openCamera() {
    throw new Error("unexpected camera");
  },
  openMicrophone() {
    throw new Error("unexpected microphone");
  },
};

test("capture waits only for actions that name devices, including a loaded SWF 6", async () => {
  let reads = 0;
  let releases = 0;
  const capture: CaptureHost = {
    ...host,
    get cameras() {
      return reads ? [device] : [];
    },
    async prepare() {
      reads++;
      await Promise.resolve();
      return true;
    },
    release() {
      releases++;
    },
  };
  const child = movie('trace(cAMera.get().name + " " + microphone.names[0]);', 6);
  const p = await play(
    'var CameraController = 1; var holder = createEmptyMovieClip("holder", 1); holder.loadMovie("child.swf");',
    { capture, fetch: files({ "child.swf": child }) },
  );
  assert.equal(reads, 0);
  await p.deliver();
  p.player.tick();
  assert.deepEqual(take(p), ["Camera Microphone"]);
  assert.equal(reads, 1);
  p.avm1.halted = true;
  assert.equal(releases, 1);
  p.player.destroy();
  assert.equal(releases, 1);
});

test("capture failure leaves AVM1 without devices, and new never gives a device", async () => {
  for (const capture of [null, { ...host, prepare: async () => false }]) {
    const p = await play(
      `
      trace(Camera.names.length + " " + Microphone.names.length + " " + (Camera.get() == null) + " " + (Microphone.get() == null));
      trace(new Camera().muted + " " + new Microphone().muted);
    `,
      { capture },
    );
    assert.deepEqual(take(p), ["0 0 true true", "undefined undefined"]);
    p.player.destroy();
  }
});

test("AVM1 motion needs a handler and removing the clip closes its camera", async () => {
  const cameras: CameraEvents[] = [];
  let snapshots = 0;
  let closed = 0;
  let reads = 0;
  const p = await play(
    `
    var c = Camera.get();
    c.setMode(640, 480, 30);
    c.setMode();
    c.setMotionLevel(0);
    var parent = _root.attachMovie("holder", "clip", 1);
    parent.screen.attachVideo(c);
    _root.onEnterFrame = function() {
      if (c.onActivity) {
        parent.removeMovieClip();
      } else {
        c.onActivity = function(on) { trace("motion " + on); };
      }
    };
  `,
    {
      capture: {
        ...host,
        openCamera(_, mode, events) {
          assert.deepEqual(mode, { width: 160, height: 120, fps: 15, favorArea: true });
          cameras.push(events);
          events.state("granted");
          return {
            close() {
              closed++;
            },
            setMode() {},
          };
        },
      },
    },
    8,
    [
      w.videoStream(1, 120, 90),
      w.sprite(2, 1, [w.place({ character: 1, depth: 1, name: "screen" }), w.showFrame(), w.end()]),
      w.exportAssets([[2, "holder"]]),
    ],
  );
  assert.equal(cameras.length, 1);
  const frame = {
    image: {} as CameraPicture["image"],
    width: 1,
    height: 1,
    time: 0,
    motion() {
      reads++;
      return new Uint8Array([0]);
    },
    retain() {
      snapshots++;
      return this;
    },
    readPixels() {
      throw new Error("unexpected pixel copy");
    },
  };
  cameras[0].frame(frame);
  assert.equal(reads, 0);
  p.player.tick();
  cameras[0].frame(frame);
  assert.equal(reads, 1);
  await p.deliver();
  assert.deepEqual(take(p), ["motion true"]);
  p.player.tick();
  assert.equal(closed, 1);
  assert.equal(snapshots, 0);
  cameras[0].frame(frame);
  assert.equal(reads, 1);
  p.player.destroy();
});

test("a page's listener for a camera's onActivity has its motion looked for, as a handler does", async () => {
  const cameras: CameraEvents[] = [];
  const p = await play(
    `var c = Camera.get(); c.setMotionLevel(0);
    _root.attachMovie("holder", "clip", 1).screen.attachVideo(c);`,
    {
      capture: {
        ...host,
        openCamera(_id, _mode, events) {
          cameras.push(events);
          events.state("granted");
          return { close() {}, setMode() {} };
        },
      },
    },
    8,
    [
      w.videoStream(1, 120, 90),
      w.sprite(2, 1, [w.place({ character: 1, depth: 1, name: "screen" }), w.showFrame(), w.end()]),
      w.exportAssets([[2, "holder"]]),
    ],
  );
  const { external, root } = p.avm1;
  const camera = external.getMember(root.avm1 as object, "c", (v) => v) as object;
  const stop = external.listen(camera, "onActivity", (_, args) => p.lines.push(`page ${args}`));
  const frame = {
    image: {} as CameraPicture["image"],
    width: 1,
    height: 1,
    time: 0,
    motion: () => new Uint8Array([0]),
    retain() {
      return this;
    },
    readPixels() {
      throw new Error("unexpected pixel copy");
    },
  };
  cameras[0].frame(frame);
  await p.deliver();
  assert.deepEqual(take(p), ["page true"]);
  stop();
  assert.equal(external.hears(camera as never, ["onActivity"]), false);
  p.player.destroy();
});

test("attachAudio plays under the clip's Sound transform and closes on removal", async () => {
  const microphones: MicrophoneEvents[] = [];
  const volumes: number[] = [];
  let played = 0;
  let stopped = 0;
  let closed = 0;
  const audio: AudioHost = {
    decode() {
      throw new Error("unexpected decode");
    },
    stream(mix) {
      volumes.push(mix.volume);
      return {
        positionMs: 0,
        append(channels) {
          played += channels[0].length;
        },
        finish() {},
        stop() {
          stopped++;
        },
        setMix(next) {
          volumes.push(next.volume);
        },
      };
    },
  };
  const p = await play(
    `
    var mic = Microphone.get();
    trace(mic.codec + " " + mic.framesPerPacket);
    mic.setCodec("SPEEX");
    mic.setEncodeQuality(9);
    mic.setFramesPerPacket(4);
    trace(mic.codec + " " + mic.rate + " " + mic.encodeQuality + " " + mic.framesPerPacket);
    var speaker = _root.createEmptyMovieClip("speaker", 1);
    var sound = new Sound(speaker);
    sound.setVolume(25);
    speaker.attachAudio(mic);
    _root.onEnterFrame = function() {
      sound.setVolume(50);
      speaker.removeMovieClip();
    };
  `,
    {
      audio,
      capture: {
        ...host,
        openMicrophone(_, __, events) {
          microphones.push(events);
          events.state("granted");
          return {
            close() {
              closed++;
            },
            setMode() {},
          };
        },
      },
    },
    10,
  );
  assert.deepEqual(take(p), ["NELLYMOSER 2", "SPEEX 16 9 4"]);
  assert.equal(microphones.length, 1);
  microphones[0].samples(new Float32Array(512).fill(0.5), 44100);
  assert.ok(played > 0);
  p.player.tick();
  assert.deepEqual(volumes, [0.25, 0.5]);
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
  p.player.destroy();
});

test("unloading an AVM1 child releases only attachments it still owns on parent clips", async () => {
  for (const imported of [false, true]) {
    const source = `
      var c = Camera.get();
      Camera.prototype.onStatus = function(info) { trace("inherited " + info.code); };
      c.onStatus = function(info) { trace("child " + info.code); };
      _root.preview.attachVideo(c);
      _root.speaker.attachAudio(Microphone.get());
      trace("attached");
    `;
    const swf = (tags: Uint8Array[]) =>
      w.swf({
        version: 8,
        width: 10,
        height: 10,
        frameCount: 1,
        tags: [...tags, w.showFrame(), w.end()],
      });
    const child = imported ? swf([w.importAssets("lib.swf", [[9, "box"]])]) : movie(source);
    const library = swf([
      w.sprite(3, 1, [w.showFrame(), w.end()]),
      w.exportAssets([[3, "box"]]),
      w.doInitAction(3, [...script(source, 8)(flashAssembler()).end().bytes()]),
    ]);
    for (const takeover of ["none", "inherited", "getter"]) {
      const reclaim = takeover !== "none";
      const stopped: string[] = [];
      const cameras: CameraEvents[] = [];
      const p = await play(
        `
      var holder = createEmptyMovieClip("holder", 1);
      holder.loadMovie("child.swf");
      _root.onEnterFrame = function() {
        if (holder.c) {
          ${reclaim ? "preview.attachVideo(Camera.get()); speaker.attachAudio(Microphone.get());" : ""}
          ${
            takeover === "getter"
              ? `_root.saved = holder.c.onStatus;
                 holder.c.addProperty("onStatus", function() { trace("getter"); return _root.saved; }, null);`
              : ""
          }
          holder.unloadMovie();
          delete _root.onEnterFrame;
        }
      };
    `,
        {
          fetch: files({ "child.swf": child, "lib.swf": library }),
          capture: {
            ...host,
            openCamera(_, __, events) {
              cameras.push(events);
              return {
                close() {
                  stopped.push("camera");
                },
                setMode() {},
              };
            },
            openMicrophone() {
              return {
                close() {
                  stopped.push("microphone");
                },
                setMode() {},
              };
            },
          },
          audio: {
            stream() {
              throw new Error("no samples");
            },
            decode() {
              throw new Error("unexpected decode");
            },
          },
        },
        8,
        [
          w.videoStream(1, 120, 90),
          w.sprite(2, 1, [w.showFrame(), w.end()]),
          w.place({ character: 1, depth: 1, name: "preview" }),
          w.place({ character: 2, depth: 2, name: "speaker" }),
        ],
      );
      await p.deliver();
      p.player.tick();
      assert.deepEqual(take(p), ["attached"]);
      assert.equal(cameras.length, 1);
      p.player.tick();
      await p.deliver();
      assert.deepEqual(stopped.sort(), reclaim ? [] : ["camera", "microphone"]);
      cameras[0].state("granted");
      await p.deliver();
      assert.deepEqual(take(p), takeover === "getter" ? ["getter"] : []);
      p.player.destroy();
      assert.deepEqual(stopped.sort(), ["camera", "microphone"]);
    }
  }
});
