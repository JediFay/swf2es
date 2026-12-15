// Alternate between stage frames, bitmap draws on the CPU and GPU writes
// to the same stores. A single view must recover released geometry in one
// more walk without taking uploads or removals away from the stage.
//
//   node tests/player/shared-draws.ts
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const { RenderView } = await import("@swf2es/player/scene");
    const { CpuBackend } = await import("@swf2es/render/cpu");
    const { RELEASE_FRAMES } = await import("@swf2es/render");
    const { Container, ShapeObject, CONTENT } = await import("/player/display/display.js");
    const { Drawing } = await import("/player/display/drawing.js");
    const { BitmapObject } = await import("/player/display/bitmapobject.js");
    const { BitmapStore } = await import("/player/bitmap/bitmap.js");
    const w = 96;
    const h = 88;
    const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const view = new RenderView({
      drawer: "gpu", width: w, height: h, transparent: true, checked: true, preserveDrawingBuffer: true,
    });
    const cpu = new CpuBackend({
      textureLimit: view.backend.textureLimit, drainsRegistries: false,
    });
    view.shareDraws(cpu);
    const assert = (ok, why) => { if (!ok) throw new Error(why); };
    const same = (a, b, where) => {
      assert(a.length === b.length, where + " size");
      for (let i = 0; i < a.length; i++) {
        assert(a[i] === b[i], where + " at " + i + " got " + a[i] + " expected " + b[i]);
      }
    };
    const stage = () => {
      const gl = view.gl;
      const bytes = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return bytes;
    };
    const gpu = (o, n = 1, width = w, height = h) => {
      view.companion = null;
      try {
        return view.snapshot(o, identity, width, height, n);
      } finally {
        view.companion = cpu;
      }
    };
    const root = new Container();
    const star = scale => {
      const shape = new ShapeObject(null);
      const d = shape.drawing = new Drawing();
      d.beginFill({
        type: "gradient", radial: false, focal: 0, spread: 0, linearRgb: false,
        matrix: { ...identity, a: 0.045, d: 0.045, tx: 48, ty: 44 },
        stops: [{ ratio: 0, color: 0xff225588 }, { ratio: 255, color: 0xffffcc22 }],
      });
      // Too many vertices for a batch, so the GPU lets the arrays go.
      for (let i = 0; i <= 512; i++) {
        const a = i * Math.PI / 256;
        const r = (i % 2 ? 40 : 30) * scale;
        const x = 48 + r * Math.cos(a);
        const y = 44 + r * Math.sin(a);
        if (i) d.lineTo(x, y); else d.moveTo(x, y);
      }
      d.endFill();
      shape.invalidate(CONTENT);
      return shape;
    };
    const shape = star(1);
    root.addChildAt(shape, 0);
    root.addChildAt(star(0.5), 1);
    const library = Uint32Array.of(0xffff0000, 0xff00ff00, 0xff0000ff, 0);
    let restored = 0;
    const source = new BitmapStore(2, 2, true, 0, library, keep => {
      assert(!keep, "a renderer made a shared bitmap private");
      restored++;
      return library;
    });
    root.addChildAt(new BitmapObject(source), 2);
    const gs = view.geometries;
    const ts = view.textures;
    const released = () => {
      let count = 0;
      for (let id = 0; id < gs.size; id++) if (gs.released(id)) count++;
      return count;
    };
    let walks = 0;
    const plan = view.planAlone.bind(view);
    view.planAlone = o => { walks++; plan(o); };
    let cpuDraws = 0;
    const draw = cpu.trySnapshotArgb.bind(cpu);
    cpu.trySnapshotArgb = (...args) => {
      const pixels = draw(...args);
      if (pixels) cpuDraws++;
      return pixels;
    };
    const snapshot = (o, n = 1) => {
      const before = cpuDraws;
      const pixels = view.snapshot(o, identity, w, h, n);
      assert(cpuDraws === before + 1, "CPU did not draw, unsupported " + cpu.unsupported +
        ", refused " + cpu.refused);
      return pixels;
    };
    try {
      for (let i = 0; i <= RELEASE_FRAMES + 1; i++) view.render(root);
      const firstStage = stage();
      const gone = released();
      assert(gone >= 2, "test missed GPU release");
      assert(source.releasedPixels, "the shared bitmap still holds CPU pixels");
      const expected = gpu(root, 2);
      assert(expected[0] === 0xffff0000 && expected[44 * w + 48], "empty GPU reference");
      walks = 0;
      same(snapshot(root, 2), expected, "after release");
      assert(walks === 2, "expected exactly one more walk, got " + walks);
      assert(restored && source.releasedPixels, "the bitmap was not recovered and returned");
      assert(gs.added.length && gs.removed.length, "CPU took the GPU's geometry lists");
      const copies = cpu.textureCopies;
      const reads = restored;
      for (let i = 0; i <= RELEASE_FRAMES * 2; i++) {
        view.render(root);
        same(stage(), firstStage, "stage after CPU " + i);
        walks = 0;
        same(snapshot(root, 2), expected, "repeat " + i);
        assert(walks === 1, "a held geometry was rebuilt");
      }
      assert(cpu.textureCopies === copies, "unchanged pixels were recopied into Wasm");
      assert(restored === reads, "unchanged bitmap was recovered again");
      cpu.release();
      same(snapshot(root, 2), expected, "after releasing the instance");
      assert(restored === reads + 1 && source.releasedPixels, "missing or retained recovery");
      for (let i = 0; i <= RELEASE_FRAMES * 2; i++) view.render(root);
      assert(released() > 0, "CPU kept an idle geometry on a live stage");
      same(snapshot(root, 2), expected, "after a second release");

      const store = new BitmapStore(w, h, true, 0xff101010);
      const object = new BitmapObject(store);
      snapshot(object);
      assert(ts.pending.length > 0, "CPU emptied the upload list");
      view.render(object);
      assert(!ts.pending.length, "GPU did not get the upload");
      const into = () => {
        assert(view.drawInto(store, shape, identity, 0, 0, w, h, 1), "GPU draw failed");
        assert(store.newerOnGpu, "GPU write read back too early");
      };
      into();
      const written = gpu(object);
      same(snapshot(object), written, "a GPU draw");
      assert(!store.newerOnGpu, "missing readback for a sampled GPU texture");
      into();
      store.fillRect({ x: 1, y: 1, width: 7, height: 6 }, 0xffcc00ff);
      assert(store.newerOnGpu, "fill left the GPU");
      const filled = gpu(object);
      assert(filled[w + 1] === 0xffcc00ff && filled[w + 1] !== written[w + 1], "fill missed");
      same(snapshot(object), filled, "a GPU fill");
      into();
      const from = new BitmapStore(4, 3, true, 0xff229944);
      store.copyPixels(from, { x: 0, y: 0, width: 4, height: 3 }, 3, 5, false);
      assert(store.newerOnGpu, "copy left the GPU");
      const copied = gpu(object);
      assert(copied[5 * w + 3] === 0xff229944, "copy missed");
      same(snapshot(object), copied, "a GPU copy");
      store.fillRect({ x: 0, y: 0, width: 3, height: 3 }, 0xff0000ff);
      const changed = snapshot(object);
      assert(changed[0] === 0xff0000ff, "stale CPU update");
      same(gpu(object), changed, "pending CPU update");
      same(snapshot(object), changed, "after upload");
      // A later source with no CPU pixels, like a video. No earlier
      // source should have been read back during the capability probe.
      const mixed = new Container();
      mixed.addChildAt(object, 0);
      mixed.addChildAt(new BitmapObject(from), 1);
      gpu(mixed);
      const onlyGpu = ts.get(view.paints.storeTexture(from).id);
      onlyGpu.recover = undefined;
      into();
      const mixedGpu = gpu(mixed);
      const skipped = cpu.unsupported;
      same(view.snapshot(mixed, identity, w, h, 1), mixedGpu, "GPU-only source");
      assert(cpu.unsupported === skipped + 1, "unsupported source accepted");
      assert(store.newerOnGpu, "fallback read an earlier GPU texture");

      // Many draws while a hidden tab advances scripts but draws no
      // stage frames. Keep the final upload and both sides of id reuse.
      const hidden = new Container();
      const changing = new ShapeObject(null);
      const art = changing.drawing = new Drawing();
      hidden.addChildAt(object, 0);
      hidden.addChildAt(changing, 1);
      let last;
      for (let i = 0; i < 768; i++) {
        art.clear();
        art.beginFill({ type: "solid", color: 0xff000000 + i });
        art.drawRect(1, 1, 2 + i % 5, 3);
        art.endFill();
        changing.invalidate(CONTENT);
        store.setPixel32(0, 0, 0xff00ff00 + (i & 255));
        last = view.snapshot(hidden, identity, 8, 8, 1);
      }
      for (const list of [ts.pending, gs.added, gs.removed, gs.updated]) {
        assert(list.length <= 256, "hidden list of " + list.length);
      }
      view.render(hidden);
      same(gpu(hidden, 1, 8, 8), last, "resumed upload");
      const resumed = view.snapshot(hidden, identity, 8, 8, 1);
      same(resumed, last, "resumed geometry");
      const after = gpu(object);

      // A refused draw must use the existing plan on the GPU.
      const attempts = cpuDraws;
      cpu.trySnapshotArgb = () => null;
      walks = 0;
      same(view.snapshot(object, identity, w, h, 1), after, "refusal fallback");
      assert(cpuDraws === attempts && walks === 1, "fallback walked again");
      return gone + " geometries released, " + cpuDraws + " CPU draws";
    } finally {
      view.destroy();
    }
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
console.log(`shared bitmap draws passed, ${value}`);
