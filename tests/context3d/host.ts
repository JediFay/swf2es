import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { decodePng } from "../player/image.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import { fixtureSource } from "./fixtures.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const here = fileURLToPath(new URL(".", import.meta.url));
const out = `${here}out/`;
mkdirSync(out, { recursive: true });
libraryAbcs();
const scripts = compileScripts(
  [
    "Composition",
    "StageLayout",
    "StageWorker",
    "ProfileFallback",
    "StageWorkerLive",
    "Sharpness",
    "Dormant",
  ].map((name) => ({
    name,
    source: fixtureSource(name),
  })),
  out,
);
for (const name of [
  "Composition",
  "StageLayout",
  "StageWorker",
  "ProfileFallback",
  "StageWorkerLive",
  "Sharpness",
  "Dormant",
]) {
  const abc = scripts.get(name);
  assert.ok(abc);
  writeFileSync(`${out}${name}.swf`, bare(abc, 1, name, 96, 96));
}

interface Surface {
  slot: number;
  destroyed: boolean;
  handles: number;
  listeners: number;
  width: number;
  height: number;
  x: number;
  y: number;
}
interface Status {
  ready: boolean;
  errors: string[];
  canvases: number;
  overlayWidth: number;
  surfaces: Surface[];
}
interface Reference {
  points: number[][];
  samples: string[][];
}
interface Viewport {
  width: number;
  height: number;
  points: number[][];
  states: { scale: string; salign: string; samples: string[] }[];
}

await withPage(
  "runSwf",
  async (evaluate, send) => {
    const call = async <T>(name: string, ...args: (string | number | boolean)[]): Promise<T> => {
      const result = await evaluate<T>(
        `import("/repo/tests/context3d/host-page.ts").then(m => m.${name}(${args.map((arg) => JSON.stringify(arg)).join(",")}))`,
      );
      assert.equal(result.exception, null, JSON.stringify(result));
      return result.value as T;
    };
    const capture = async (
      name: string,
      width: number,
      height: number,
      points: number[][],
      samples: string[],
    ): Promise<void> => {
      const result = await send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width, height, scale: 1 },
      });
      const png = Buffer.from(result.data, "base64");
      writeFileSync(`${out}host-${name}.png`, png);
      const image = decodePng(png);
      assert.equal(image.width, width);
      assert.equal(image.height, height);
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i];
        const pixel = image.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
        const expected = Buffer.from(samples[i], "hex");
        for (let c = 0; c < 4; c++) {
          assert.ok(
            Math.abs(pixel[c] - expected[c]) <= 1,
            `${name} (${x},${y}): ${pixel} != ${expected}`,
          );
        }
      }
    };
    const collect = async (): Promise<void> => {
      for (let i = 0; i < 8; i++) {
        await send("HeapProfiler.collectGarbage");
        await call("idle");
        if (await call<boolean>("collected")) {
          return;
        }
      }
      assert.fail("host retained retired objects");
    };
    const composition: Reference = JSON.parse(
      readFileSync(`${here}composition-reference.json`, "utf8"),
    );
    const viewport: Viewport = JSON.parse(readFileSync(`${here}viewport-reference.json`, "utf8"));
    // Configured, Stage3D is dormant till a SWF asks for a context: a SWF that never asks plays
    // as with it off, its canvas opaque, nothing added to the box, the same pixels, and the
    // element's backend not fetched. Asked mid-play, the stage moves onto a canvas that keeps
    // alpha above the context's layer, its pixels, a bitmap drawn on the GPU's among them, as
    // they were: through `stage3D: true`, first, a factory and a loader.
    const screen = async (name: string) => {
      const shot = await send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width: 96, height: 96, scale: 1 },
      });
      const png = Buffer.from(shot.data, "base64");
      writeFileSync(`${out}host-${name}.png`, png);
      return decodePng(png).data;
    };
    await call("open", false, true, "Dormant");
    const offLook = await call<object>("look");
    assert.deepEqual(offLook, {
      alpha: false,
      zIndex: "",
      isolation: "",
      layers: 0,
      canvases: 1,
    });
    const off = await screen("dormant-off");
    await call("close");
    await collect();
    for (const mode of ["builtin", true, "loader"]) {
      await call("open", mode, true, "Dormant");
      try {
        assert.deepEqual(await call("look"), offLook, `dormant with ${mode}`);
        assert.ok(Buffer.from(await screen(`dormant-${mode}`)).equals(Buffer.from(off)), `${mode}`);
        // The element's backend is fetched once a page: the first run, `true`'s, tells.
        const builtin = mode === "builtin";
        if (builtin) {
          assert.equal(await call("backendFetched"), false, "a SWF not asking fetched the backend");
        }

        await call("request");
        assert.deepEqual((await call<Status>("status")).errors, []);
        assert.deepEqual(await call("look"), {
          alpha: true,
          zIndex: "1",
          isolation: "isolate",
          layers: 1,
          canvases: 2,
        });
        if (builtin) {
          assert.equal(await call("backendFetched"), true);
        }
        const shown = await screen(`overlay-${mode}`);
        let moved = 0;
        for (let y = 0; y < 96; y++) {
          for (let x = 0; x < 96; x++) {
            const at = (y * 96 + x) * 4;
            const inside = x < 32 && y >= 56 && y < 88;
            for (let c = 0; c < 4; c++) {
              const expected = inside ? [0, 255, 0, 255][c] : off[at + c];
              if (Math.abs(shown[at + c] - expected) > 1) {
                moved++;
              }
            }
          }
        }
        assert.equal(moved, 0, `${mode}: the overlay moved ${moved} channels`);
      } finally {
        await call("close");
      }
      await collect();
    }

    // Sharp Bitmaps: a bitmap shown at the display's resolution before the first context shows
    // the same after the stage moves onto its overlay, drawn again from what it was drawn of.
    await call("open", "builtin", true, "Dormant", "display");
    try {
      await call("callRoot", "sharpen");
      await call("frames", 20);
      const sharp = await screen("sharp-before");
      await call("request");
      assert.deepEqual((await call<Status>("status")).errors, []);
      await call("frames", 2);
      const after = await screen("sharp-after");
      let moved = 0;
      for (let y = 0; y < 96; y++) {
        for (let x = 0; x < 96; x++) {
          if (x < 32 && y >= 56 && y < 88) {
            continue;
          }

          for (let c = 0; c < 4; c++) {
            const at = (y * 96 + x) * 4 + c;
            if (Math.abs(sharp[at] - after[at]) > 1) {
              moved++;
            }
          }
        }
      }
      assert.equal(moved, 0, `display-resolution bitmaps moved ${moved} channels at the switch`);
    } finally {
      await call("close");
    }
    await collect();

    // The performance meter shown before the first context counts the new context's GL calls.
    await call("open", "builtin", true, "Dormant");
    try {
      await call("meter", true);
      await call("callRoot", "animate");
      assert.ok((await call<number>("meterCalls")) > 0, "the meter counted no calls before");
      await call("request");
      // The meter's next update may still count frames drawn before the switch: wait it out.
      await new Promise((done) => setTimeout(done, 1200));
      assert.ok((await call<number>("meterCalls")) > 0, "the meter counted no calls after");
    } finally {
      await call("close");
    }
    await collect();

    await call("open", false);
    const unavailable = await call<Status>("status");
    assert.equal(unavailable.ready, false);
    assert.equal(unavailable.canvases, 1);
    assert.deepEqual(unavailable.surfaces, []);
    assert.deepEqual(unavailable.errors, []);
    await call("close");
    await collect();
    await call("open");
    try {
      await call("overlap", true);
      await capture(
        "overlap",
        96,
        96,
        [
          [12, 12],
          [52, 36],
        ],
        ["778899ff", "bbc3ccff"],
      );
      await call("overlap", false);
      for (let i = 0; i < composition.samples.length; i++) {
        await call("advance", i);
        await capture(`composition-${i}`, 96, 96, composition.points, composition.samples[i]);
      }
      assert.equal((await call<Status>("status")).canvases, 1);
      await call("reload");
      for (let i = 0; i < viewport.states.length; i++) {
        const state = viewport.states[i];
        await call("layout", state.scale, state.salign, viewport.width, viewport.height);
        await capture(
          `viewport-${i}`,
          viewport.width,
          viewport.height,
          viewport.points,
          state.samples,
        );
        for (const surface of (await call<Status>("status")).surfaces) {
          if (!surface.destroyed) {
            assert.equal(surface.width, 48);
            assert.equal(surface.height, 48);
            assert.equal(surface.listeners, 2);
          }
        }
      }
      await call("layout", "noScale", "TL", 96, 96);
      await send("Emulation.setDeviceMetricsOverride", {
        width: 400,
        height: 400,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await call("density", 2);
      const dense = await call<Status>("status");
      assert.equal(dense.overlayWidth, 192);
      for (const surface of dense.surfaces) {
        if (!surface.destroyed) {
          assert.equal(surface.width, 48);
          assert.equal(surface.height, 48);
          assert.equal(surface.x, surface.slot === 0 ? 8 : 24);
          assert.equal(surface.y, surface.slot === 0 ? 8 : 24);
        }
      }
      await send("Emulation.clearDeviceMetricsOverride");
      await call("density", 1);
      await call("layout", "noScale", "TL", 0, 0);
      await call("layout", "noScale", "TL", 96, 96);
      await call("recover");
      await capture("recovered", 96, 96, composition.points, composition.samples[0]);
      assert.deepEqual((await call<Status>("status")).errors, []);
      await call("recoverTwice");
      await capture("recovered-twice", 96, 96, composition.points, composition.samples[0]);
      assert.deepEqual((await call<Status>("status")).errors, []);
    } finally {
      await call("close");
    }
    await collect();
    const liveLayout: {
      width: number;
      height: number;
      points: number[][];
      validation: string;
      states: { mode: string; align: string; state: string; samples: string[] }[];
    } = JSON.parse(readFileSync(`${here}stage-layout-reference.json`, "utf8"));
    await call("open", true, true, "StageLayout");
    try {
      await call("layout", "showAll", "", liveLayout.width, liveLayout.height);
      assert.equal(await call("scriptState", true), liveLayout.validation);
      const handles = (await call<Status>("status")).surfaces
        .filter((s) => !s.destroyed)
        .map((s) => s.handles);
      for (let i = 0; i < liveLayout.states.length; i++) {
        const state = liveLayout.states[i];
        assert.equal(await call("scriptLayout", state.mode, state.align), state.state);
        await call("idle");
        await capture(
          `stage-layout-${i}`,
          liveLayout.width,
          liveLayout.height,
          liveLayout.points,
          state.samples,
        );
        const active = (await call<Status>("status")).surfaces.filter((s) => !s.destroyed);
        assert.deepEqual(
          active.map((s) => s.handles),
          handles,
        );
        assert.ok(active.every((s) => s.width === 48 && s.height === 48));
      }
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 124,
        y: 104,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 124,
        y: 104,
        button: "left",
        clickCount: 1,
      });
      assert.equal(await call("pointerState"), "124,104,124,104");
      await call("scriptLayout", "noScale", "BR");
      await call("idle");
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 124,
        y: 104,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 124,
        y: 104,
        button: "left",
        clickCount: 1,
      });
      assert.equal(await call("pointerState"), "28,56,28,56");
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: 84,
        y: 36,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: 84,
        y: 36,
        button: "left",
        clickCount: 1,
      });
      assert.equal(await call("pointerState"), "-12,-12,-12,-12");
      await call("scriptLayout", "noScale", "TL");
      await call("resize", 220, 160);
      assert.equal(await call("scriptState"), "noScale|TL|220|160|220,160,false,false,2,true;");
      await send("Emulation.setDeviceMetricsOverride", {
        width: 400,
        height: 400,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await call("density", 2);
      const dense = await call<Status>("status");
      assert.equal(dense.overlayWidth, 440);
      assert.ok(
        dense.surfaces.filter((s) => !s.destroyed).every((s) => s.width === 48 && s.height === 48),
      );
      assert.equal(await call("scriptState"), "noScale|TL|220|160|220,160,false,false,2,true;");
      await send("Emulation.clearDeviceMetricsOverride");
      await call("density", 1);
      await call("scriptLayout", "noScale", "TL");
      await call("resizeToShowAll");
      await call("resize", 240, 180);
      assert.equal(await call("scriptState"), "showAll|TL|96|96|240,180,false,false,2,true;");
      // The canvas covers the box: what lies past the stage shows in showAll's margins.
      assert.equal((await call<Status>("status")).overlayWidth, 240);
      assert.deepEqual((await call<Status>("status")).errors, []);
    } finally {
      await call("close");
    }
    await collect();
    await call("open", false, true, "StageLayout");
    try {
      await call("layout", "noScale", "TL", 192, 144);
      assert.equal((await call<Status>("status")).canvases, 1);
      // Without the opt-in the script sees the embedding's layout and the box's size, as with
      // it, and noScale's margins show the artwork past the stage.
      assert.equal(await call("scriptState"), "noScale|TL|192|144|192,144,false,false,2,true;");
      assert.equal((await call<Status>("status")).overlayWidth, 192);
      await capture("stage-layout-display-only", 192, 144, [[124, 104]], ["00ffffff"]);
      // An alignment naming both opposite edges is held by the top or left one without Stage3D
      // too: adl's pixels for the display list alone (README, "Live Stage").
      const both: [string, number[][], string[]][] = [
        [
          "TBLR",
          [
            [34, 34],
            [124, 104],
            [82, 58],
          ],
          ["ffffffff", "00ffffff", "112233ff"],
        ],
        [
          "LR",
          [
            [34, 58],
            [124, 128],
            [34, 34],
          ],
          ["ffffffff", "00ffffff", "112233ff"],
        ],
        [
          "TB",
          [
            [82, 34],
            [172, 104],
            [34, 34],
          ],
          ["ffffffff", "00ffffff", "112233ff"],
        ],
      ];
      for (const [align, points, samples] of both) {
        await call("scriptLayout", "noScale", align);
        await call("idle");
        await capture(`stage-layout-display-only-${align}`, 192, 144, points, samples);
      }
    } finally {
      await call("close");
    }
    await collect();
    // A back buffer configured for best resolution has the screen's pixels: a checkerboard of
    // its own pixels survives at a device pixel ratio of 2, and at 1 nothing changes.
    const board = async (name: string, ratio: number, sharp: boolean): Promise<void> => {
      const result = await send<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        clip: { x: 0, y: 0, width: 64, height: 64, scale: 1 },
      });
      const png = Buffer.from(result.data, "base64");
      writeFileSync(`${out}host-${name}.png`, png);
      const image = decodePng(png);
      assert.equal(image.width, 64 * ratio, name);
      let wrong = 0;
      for (let y = 2; y < image.height - 2; y++) {
        for (let x = 2; x < image.width - 2; x++) {
          const at = (y * image.width + x) * 4;
          const white = image.data[at] > 128 && image.data[at + 1] > 128;
          if (white !== ((x + y) % 2 === 0)) {
            wrong++;
          }
        }
      }
      // Without best resolution, the back buffer has half the screen's pixels: no checkerboard.
      assert.equal(wrong === 0, sharp, `${name}: ${wrong} screen pixels off the checkerboard`);
    };
    await call("open", true, true, "Sharpness");
    try {
      const surface = async (): Promise<Surface> => {
        const active = (await call<Status>("status")).surfaces.filter((s) => !s.destroyed);
        assert.equal(active.length, 1);
        return active[0];
      };
      assert.equal(await call("rootProperty", "sizes"), "1,64,64");
      assert.deepEqual(
        [(await surface()).width, (await surface()).height, await call("surfaceStyle")],
        [64, 64, ","],
      );
      await board("best-1", 1, true);
      await send("Emulation.setDeviceMetricsOverride", {
        width: 400,
        height: 400,
        deviceScaleFactor: 2,
        mobile: false,
      });
      await call("density", 2);
      assert.equal(await call("rootProperty", "sizes"), "2,128,128");
      assert.deepEqual(
        [(await surface()).width, (await surface()).height, await call("surfaceStyle")],
        [128, 128, "64px,64px"],
      );
      await board("best-2", 2, true);
      await call("rootCall", "plain");
      await call("idle");
      assert.equal(await call("rootProperty", "sizes"), "2,64,64");
      assert.equal((await surface()).width, 64);
      await board("plain-2", 2, false);
      await send("Emulation.clearDeviceMetricsOverride");
      await call("density", 1);
      assert.equal(await call("rootProperty", "sizes"), "1,64,64");
      assert.deepEqual((await call<Status>("status")).errors, []);
    } finally {
      await call("close");
    }
    await collect();
    await call("open", true, true, "StageWorker");
    try {
      assert.equal((await call<Status>("status")).canvases, 2);
      assert.deepEqual((await call<Status>("status")).errors, []);
      await capture("worker-and-stage3d", 96, 96, [[8, 8]], ["00ff00ff"]);
    } finally {
      await call("close");
    }
    await collect();
    await call("open", true, true, "ProfileFallback");
    try {
      assert.equal(await call("rootProperty", "fallback"), "3702,true,true,false,false");
      assert.equal((await call<Status>("status")).canvases, 2);
      await capture("unsupported-profile-fallback", 96, 96, [[8, 8]], ["00ff00ff"]);
      assert.deepEqual((await call<Status>("status")).errors, []);
    } finally {
      await call("close");
    }
    await collect();
    await call("open", true, true, "StageWorkerLive");
    try {
      assert.equal(await call("rootProperty", "workerState"), "running");
      assert.ok((await call<number>("rootProperty", "replies")) >= 2);
      assert.equal(await call("workerThreads"), 1);
      const live = await call<Status>("status");
      assert.equal(live.surfaces.filter((s) => !s.destroyed).length, 1);
      assert.deepEqual(live.errors, []);
      await capture("live-worker-no-child-stage3d", 96, 96, [[8, 8]], ["00ff00ff"]);
    } finally {
      await call("close");
    }
    await call("workersStopped");
    await collect();
    await call("queued");
    await collect();
    await call("cancelled");
    await collect();
    await call("failed");
    await collect();
    const heaps: number[] = [];
    for (let i = 0; i < 20; i++) {
      await call("open");
      if (i % 4 === 0) {
        await call("reload");
      }
      assert.deepEqual((await call<Status>("status")).errors, []);
      await call("close", i % 2 === 1);
      await collect();
      if (i === 3 || i === 19) {
        const heap = await send<{ usedSize: number; backingStorageSize: number }>(
          "Runtime.getHeapUsage",
        );
        heaps.push(heap.usedSize + heap.backingStorageSize);
      }
    }
    assert.ok(heaps[1] - heaps[0] < 1024 * 1024, `host heap growth: ${heaps}`);
    console.log(
      "context3d host: opt-in fallback, AIR composition/live Stage layout, input, resize/DPR, reentrancy, reload, loss/restoration and 20-load collection ok",
    );
  },
  false,
  {
    mounts: [
      ["/repo/", root],
      ["/context3d/", out],
    ],
    timeout: 180000,
  },
);
