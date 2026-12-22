// Exercise the WebGL view's choice on real draws, including the readback
// and upload that change its mind. A dropped read must break the same
// assertion as a drawer that never switches.
//
//   node tests/player/auto-drawer.ts
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const { RenderView } = await import("@swf2es/player/scene");
    const { BitmapObject } = await import("/player/display/bitmapobject.js");
    const { BitmapStore } = await import("/player/bitmap/bitmap.js");
    const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    const options = { width: 10, height: 10, checked: true };
    const auto = { ...options, drawer: "auto" };
    const assert = (ok, message) => {
      if (!ok) {
        throw new Error(message);
      }
    };
    const store = (transparent = true) => new BitmapStore(10, 10, transparent, 0x88336699);
    const object = () => new BitmapObject(new BitmapStore(5, 4, true, 0x80ffc040));
    const draw = (view, o, dst = store()) => {
      assert(view.drawInto(dst, o, m, 2, 3, 5, 4, 2), "draw refused");
      return dst;
    };
    const reference = new RenderView({ ...options, drawer: "gpu" });
    assert(reference.drawerReady === null && !reference.textures.shared, "GPU override installed the automatic drawer");
    const o = object();
    const expected = draw(reference, o);
    assert(expected.newerOnGpu, "GPU override read back");
    const pixels = expected.readable;
    assert(pixels[32] !== pixels[0], "empty GPU reference");
    const same = (dst, ref = pixels) => {
      const actual = dst.readable;
      assert(actual.length === ref.length && actual.every((p, i) => p === ref[i]), "wrong composite");
    };
    assert(!performance.getEntriesByType("resource").some(r =>
      /\\/(player|render)\\/cpu\\//.test(r.name)), "GPU override loaded CPU code");

    const gone = new RenderView(auto);
    gone.destroy();
    assert(!(await gone.drawerReady) && !gone.companion, "installed into a destroyed view");

    const testSwitch = (view, drop) => {
      const choice = view.paints.choice;
      const read = choice.read;
      const a = draw(view, o);
      assert(a.newerOnGpu, "first draw was not on the GPU");
      if (drop) {
        choice.read = () => {};
      }
      same(a);
      choice.read = read;
      const b = draw(view, o);
      assert(b.newerOnGpu, "switched before the second read");
      same(b);
      const c = draw(view, o);
      assert(c.newerOnGpu, "switched before the third read");
      same(c);
      const d = draw(view, o);
      assert(!d.newerOnGpu, "missed switch after the third read");
      same(d);
    };
    const mutant = new RenderView(auto);
    assert(await mutant.drawerReady, "no automatic drawer");
    let mutation;
    try {
      testSwitch(mutant, true);
    } catch (e) {
      mutation = e.message;
    } finally {
      mutant.destroy();
    }
    assert(mutation === "missed switch after the third read", "dropped R escaped the test");

    // Checked draws keep a separate source for comparison. Prove that
    // the normal view composites directly and that a missed reservation
    // uses the same snapshot fallback exactly once.
    const direct = new RenderView({ ...auto, checked: false });
    assert(await direct.drawerReady, "no direct drawer");
    try {
      const kernel = direct.companion.kernel;
      const over = kernel.tryOver.bind(kernel);
      let writes = 0;
      kernel.tryOver = (...args) => {
        const result = over(...args);
        if (result === true) writes++;
        return result;
      };
      testSwitch(direct, false);
      assert(writes === 1 && direct.drawerCounts.checked === 0, "missing direct composition");
      const opaque = draw(direct, o, store(false));
      same(opaque, draw(reference, o, store(false)).readable);
      assert(writes === 2, "opaque composition missed the instance");
      // Flattening (8, 3) or (-1, 3) to a valid offset on this
      // 10 × 10 store would wrap a 5 × 4 draw across rows.
      for (const [x, y] of [[8, 3], [-1, 3], [2, 3.5]]) {
        const clipped = store();
        assert(direct.drawInto(clipped, o, m, x, y, 5, 4, 2), "clipped draw refused");
        const old = kernel.tryOver;
        kernel.tryOver = () => null;
        const expected = store();
        assert(direct.drawInto(expected, o, m, x, y, 5, 4, 2), "clipped reference refused");
        kernel.tryOver = old;
        same(clipped, expected.readable);
      }
      assert(writes === 2, "used direct composition outside whole rows");
      kernel.tryOver = () => null;
      const fallback = draw(direct, o);
      assert(!fallback.newerOnGpu, "failed reservation forced a GPU write");
      same(fallback);
      kernel.tryOver = over;
      const gpu = draw(reference, o);
      assert(gpu.newerOnGpu, "GPU destination already read");
      const twice = draw(reference, o, draw(reference, o));
      same(draw(direct, o, gpu), twice.readable);

      // Settle a snapshot on the CPU. Refusing it must clear the hold
      // even though an equally fast successful snapshot would keep it.
      const choice = direct.paints.choice;
      const key = object();
      const slow = () => {
        assert(choice.prefersSnapshot(key, 20, 1), "early snapshot trial");
        choice.snapshotTime(key, 20, 1, true, 3);
      };
      for (let i = 0; i < 3; i++) {
        slow();
      }
      for (let i = 0; i < 2; i++) {
        assert(!choice.prefersSnapshot(key, 20, 1), "missing snapshot trial");
        choice.snapshotTime(key, 20, 1, false, 20);
      }

      direct.companion.trySnapshotArgb = () => null;
      const result = direct.snapshot(key, m, 5, 4, 1);
      same({ readable: result }, reference.snapshot(key, m, 5, 4, 1));
      for (let i = 0; i < 3; i++) {
        slow();
      }
      assert(!choice.prefersSnapshot(key, 20, 1), "refused snapshot kept the CPU hold");

      // A GPU that keeps losing its trials, each of which reads back, is tried less and less
      // often: each lost trial doubles the CPU draws before the next. A win starts again.
      const cycle = (o, gpuMs) => {
        let draws = 0;
        while (choice.prefersSnapshot(o, 20, 1)) {
          choice.snapshotTime(o, 20, 1, true, 3);
          draws++;
          assert(draws < 10_000, "never tried the GPU again");
        }
        // The probes, and where the GPU won, the GPU's hold.
        for (let gpu = 0; !choice.prefersSnapshot(o, 20, 1); gpu++) {
          assert(gpu < 10_000, "trial never settled");
          choice.snapshotTime(o, 20, 1, false, gpuMs);
        }
        // The draw that ended the trial was the hold's first.
        choice.snapshotTime(o, 20, 1, true, 3);
        return draws;
      };
      const losing = object();
      cycle(losing, 30);
      const holds = [1, 2, 3, 4].map(() => cycle(losing, 30));
      assert(
        holds[1] > holds[0] * 1.8 && holds[2] > holds[1] * 1.8 && holds[3] > holds[2] * 1.8,
        "lost trials did not back off: " + holds,
      );
      const winning = object();
      cycle(winning, 30);
      cycle(winning, 30);
      cycle(winning, 1);
      const after = cycle(winning, 30);
      assert(after <= holds[0] + 3, "a won trial kept the backoff: " + after + " against " + holds[0]);

      // The streak is the object's: a draw of another size, which makes the trial anew, keeps it.
      const dropped = object();
      cycle(dropped, 30);
      const first = cycle(dropped, 30);
      choice.snapshotTime(dropped, 40, 1, true, 3);
      cycle(dropped, 30);
      const kept = cycle(dropped, 30);
      assert(kept > first * 1.8, "a new trial lost the streak: " + kept + " after " + first);

      // A CPU much slower than its trial measured ends even a long wait, after three such draws
      // in a row, as one may be a pause: the GPU is tried again within the trial's own hold.
      const grown = object();
      for (let i = 0; i < 4; i++) {
        cycle(grown, 30);
      }
      const paused = object();
      for (let i = 0; i < 4; i++) {
        cycle(paused, 30);
      }
      let rearm = 0;
      while (choice.prefersSnapshot(grown, 20, 1)) {
        choice.snapshotTime(grown, 20, 1, true, 10);
        assert(++rearm < 120, "a slower CPU kept its wait");
      }
      // One slow draw among the usual ones leaves the wait.
      choice.snapshotTime(paused, 20, 1, true, 10);
      for (let i = 0; i < 300; i++) {
        assert(choice.prefersSnapshot(paused, 20, 1), "one slow draw ended the wait");
        choice.snapshotTime(paused, 20, 1, true, 3);
      }

      // A size that moves, which makes the trial anew each time, is held by the wait all the same.
      const tween = object();
      for (let i = 0; i < 3; i++) {
        cycle(tween, 30);
      }
      for (let i = 0; i < 300; i++) {
        const size = i % 40 < 20 ? 20 : 40;
        assert(choice.prefersSnapshot(tween, size, 1), "a new size started a trial in the wait");
        choice.snapshotTime(tween, size, 1, true, 3);
      }
    } finally {
      direct.destroy();
    }

    // A small first draw can stay with the recently edited pixels. The
    // same draw into a current texture, or into a fresh bitmap, starts on GL.
    const stamps = new RenderView({ ...auto, checked: false });
    assert(await stamps.drawerReady, "no automatic stamp drawer");
    try {
      const edited = (width = 1024) => {
        const dst = new BitmapStore(width, 1024, true, 0x88336699);
        dst.setPixel32(0, 0, 0xff804020);
        return dst;
      };
      const target = edited();
      const key = object();
      const texture = stamps.paints.storeTexture;
      stamps.paints.storeTexture = function(store, idle) {
        assert(store !== target, "requested a destination texture for a CPU stamp");
        return texture.call(this, store, idle);
      };
      draw(stamps, key, target);
      stamps.paints.storeTexture = texture;
      assert(!target.newerOnGpu && stamps.drawerCounts.cpu === 1, "uploaded the whole stamp destination");
      same(target, draw(reference, key, edited()).readable);
      const current = edited();
      stamps.render(new BitmapObject(current));
      assert(draw(stamps, key, current).newerOnGpu, "reused CPU choice on a current texture");
      const fresh = new BitmapStore(1024, 1024, true, 0);
      assert(draw(stamps, object(), fresh).newerOnGpu, "trained from an untouched store");

      // An existing texture becomes stale on a CPU edit. Two different
      // stamps then reach the next display, along with the untouched pixels.
      const reused = edited();
      const control = edited();
      const display = new BitmapObject(reused);
      stamps.render(display);
      for (const dst of [reused, control]) dst.setPixel32(512, 512, 0xff307090);
      const stamp = object();
      for (const x of [3, 10]) {
        assert(stamps.drawInto(reused, stamp, m, x, 1, 5, 4, 2), "CPU stamp refused");
        assert(reference.drawInto(control, stamp, m, x, 1, 5, 4, 2), "reference stamp refused");
        assert(!reused.newerOnGpu, "uploaded the stale destination");
        same(reused, control.readable);
      }
      const uploads = stamps.drawerCounts.uploads;
      stamps.render(display);
      assert(stamps.drawerCounts.uploads === uploads, "counted a read stamp as unread");
      assert(draw(stamps, stamp, reused).newerOnGpu, "missed current texture after display");
      same(reused, draw(reference, stamp, control).readable);

      const source = draw(stamps, object(), new BitmapStore(32, 32, true, 0));
      assert(source.newerOnGpu, "missing GPU source fixture");
      const sampled = draw(stamps, new BitmapObject(source), edited());
      assert(source.newerOnGpu && sampled.newerOnGpu, "read the GPU source for a clipped stamp");

      const image = new Uint32Array(32 * 32).fill(0xff427597);
      const library = new BitmapStore(32, 32, false, 0, image, () => image);
      const sprite = new BitmapObject(library);
      stamps.render(sprite);
      assert(library.releasedPixels, "missing released source fixture");
      assert(draw(stamps, sprite, edited()).newerOnGpu && library.releasedPixels, "decoded a released source for a stamp");
      const largeSource = new BitmapObject(edited());
      stamps.render(largeSource);
      assert(draw(stamps, largeSource, edited()).newerOnGpu, "copied a large source for a clipped stamp");

      // Four CPU results shown without a script read must still switch the
      // source to WebGL, even when the next destination needs an upload.
      const shownKey = object();
      for (let i = 0; i < 4; i++) {
        // Different sizes keep a timing trial from interrupting the upload streak.
        const dst = draw(stamps, shownKey, edited(1024 + i));
        assert(!dst.newerOnGpu, "stopped before four unread uploads");
        stamps.render(new BitmapObject(dst));
      }
      assert(draw(stamps, shownKey, edited()).newerOnGpu, "ignored the four-upload switch");
    } finally {
      stamps.destroy();
    }

    // Small bitmaps drawn and read later: the first read brings the others, each its own
    // pixels, but for those drawn, filled or copied into since, which hold what they do now.
    for (const drawer of ["gpu", "auto"]) {
      const many = new RenderView({ ...auto, checked: false, drawer });
      await many.drawerReady;
      try {
        let waits = 0;
        const { readTexture, readTextures } = many.backend;
        many.backend.readTexture = function (...args) {
          waits++;
          return readTexture.apply(this, args);
        };
        many.backend.readTextures = function (...args) {
          waits++;
          return readTextures.apply(this, args);
        };
        const make = (view, i) => {
          const dst = new BitmapStore(7 + (i % 13), 9 + (i % 5), i % 3 > 0, 0x44112233);
          const art = new BitmapObject(new BitmapStore(5, 4, true, 0x80000000 + i * 0x31415));
          assert(view.drawInto(dst, art, m, i % 4, i % 3, 5, 4, 2), "draw refused");
          return dst;
        };
        const alter = (view, stores) => {
          draw(view, object(), stores[3]);
          stores[5].onGpu((copy) => copy.fill({ x: 1, y: 1, width: 3, height: 2 }, 0xff204060));
          stores[8].onGpu((copy) =>
            copy.copy(stores[9], { x: 0, y: 0, width: 4, height: 4 }, 2, 2));
        };
        const stores = Array.from({ length: 60 }, (_, i) => make(many, i));
        const alone = Array.from({ length: 60 }, (_, i) => make(reference, i));
        reference.paints.readsAhead.take = () => null;
        same(stores[20], alone[20].readable);
        assert(waits === 1 && many.paints.readsAhead.fetched === 59, "one read brought " +
          many.paints.readsAhead.fetched + " of 59 others");
        alter(many, stores);
        alter(reference, alone);
        for (let i = 59; i >= 0; i--) {
          same(stores[i], alone[i].readable);
        }

        // The three altered: one's read brings the other two.
        assert(waits === 2, waits + " waits for 60 small bitmaps");
        assert(!many.drawerCounts || many.drawerCounts.readbacks <= 2, "reads that waited for nothing told");
      } finally {
        delete reference.paints.readsAhead.take;
        many.destroy();
      }
    }

    // The performance meter wraps the context's reads while it shows: it leaves them as they
    // were called, counts a batch as the one wait it is, and nothing stays bound after.
    {
      const { PerformanceMeter } = await import("/web/meter.js");
      const view = new RenderView({ ...auto, checked: false, drawer: "gpu" });
      const host = document.createElement("div");
      document.body.append(host);
      const meter = new PerformanceMeter(host.attachShadow({ mode: "open" }), () => ({ codegen: 0, native: 0 }));
      try {
        const { gl } = view;
        const colors = [0xffc04020, 0xff20c040, 0xff4020c0, 0xffa0a020, 0xff20a0a0, 0xffa020a0];
        const batch = (message) => {
          const stores = colors.map((color) =>
            draw(view, new BitmapObject(new BitmapStore(5, 4, false, color))));
          const { fetched } = view.paints.readsAhead;
          stores.forEach((dst, i) =>
            assert(dst.getPixel32(3, 4) === colors[i], message + ": wrong pixels"));
          assert(view.paints.readsAhead.fetched === fetched + 5, message + ": not read together");
          assert(gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) === null, message + ": buffer left bound");
          assert(gl.getError() === gl.NO_ERROR, message + ": GL error");
        };
        meter.attach(gl, true);
        meter.show(true);
        batch("meter shown");
        assert(meter.counter.reads === 1, meter.counter.reads + " readbacks metered for one wait");
        assert(draw(view, object()).getPixel32(3, 4) !== 0, "a read alone after a batch");
        assert(meter.counter.reads === 2, "a read alone not metered");
        meter.show(false);
        batch("meter hidden");
        assert(!Object.hasOwn(gl, "readPixels") && !Object.hasOwn(gl, "getBufferSubData"), "still wrapped");

        // A read that throws midway leaves the next ones as they were.
        gl.readPixels = () => { throw new Error("refused"); };
        const [a, b] = [draw(view, object()), draw(view, object())];
        let thrown = "";
        try {
          void a.readable;
        } catch (e) {
          thrown = e.message;
        }
        delete gl.readPixels;
        assert(thrown === "refused", "no read thrown");
        same(b);
        same(a);
      } finally {
        meter.attach(null, false);
        host.remove();
        view.destroy();
      }
    }

    // What the CPU keeps refusing, as art past the kernel's memory, is not planned for it
    // again after every three reads. The choice hears of each draw's parts too.
    const refusing = new RenderView({ ...auto, checked: false });
    assert(await refusing.drawerReady, "no refusing drawer");
    try {
      let attempts = 0;
      refusing.companion.trySnapshotArgb = () => (attempts++, null);
      const { choice } = refusing.paints;
      const prefers = choice.prefers;
      const parts = new Set();
      choice.prefers = function (o, dst, samples, paints, entries) {
        parts.add(entries);
        return prefers.call(this, o, dst, samples, paints, entries);
      };
      const key = object();
      for (let i = 0; i < 80; i++) {
        same(draw(refusing, key));
      }

      assert(attempts === 2, attempts + " attempts at a draw the CPU refuses");
      assert(parts.size === 1 && parts.has(1), "parts told: " + [...parts]);
    } finally {
      refusing.destroy();
    }

    // A rotating set of keys. A late read older than the last sixteen
    // writes must not tip the prior, and a GPU destination takes precedence.
    const history = new RenderView(auto);
    assert(await history.drawerReady, "no history");
    try {
      const oldest = draw(history, object());
      const gpu = draw(history, object());
      for (let i = 0; i < 4; i++) {
        draw(history, object());
      }
      for (let i = 0; i < 11; i++) {
        same(draw(history, object()));
      }
      same(oldest);
      const last = draw(history, object());
      assert(last.newerOnGpu, "a read older than the history changed the prior");
      same(last);
      const fresh = draw(history, object());
      assert(!fresh.newerOnGpu, "twelve fresh readbacks did not change the prior");
      same(fresh);
      const key = object();
      assert(draw(history, key, gpu).newerOnGpu, "a cold key took a newer GPU destination");
      for (let i = 0; i < 4; i++) {
        draw(history, key);
      }
      assert(draw(history, object()).newerOnGpu, "a readback did not age out of the prior");
    } finally {
      history.destroy();
    }

    // If every key is new, per-object upload streaks never advance.
    // Once the movie just shows its results it must still return to WebGL.
    const rotating = new RenderView(auto);
    assert(await rotating.drawerReady, "no rotating drawer");
    try {
      for (let i = 0; i < 12; i++) {
        same(draw(rotating, object()));
      }
      for (let i = 0; i < 5; i++) {
        const dst = draw(rotating, object());
        assert(!dst.newerOnGpu, "lost recent readbacks too early");
        rotating.render(new BitmapObject(dst));
      }
      const next = draw(rotating, object());
      assert(next.newerOnGpu, "uploads of fresh keys never aged out the reads");
      same(next);
    } finally {
      rotating.destroy();
    }

    // A hidden stage plays many frames without a render. Use fresh ids
    // and real upload bytes. A checked draw would itself drain the lists.
    const { IDLE_FRAMES, KEEP_FRAMES } = await import("@swf2es/render");
    const hidden = new RenderView({ ...auto, checked: false, preserveDrawingBuffer: true });
    assert(await hidden.drawerReady, "no hidden drawer");
    const t = hidden.textures;
    const stage = () => {
      const gl = hidden.gl;
      const bytes = new Uint8Array(400);
      gl.readPixels(0, 0, 10, 10, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return bytes;
    };
    // A ramp slot can be refilled in place, keeping its generation. Age
    // a stage span just long enough for a snapshot to reuse its first
    // slot (the root's tint is ignored), then show the untouched stage.
    const { Container, ShapeObject, CONTENT } = await import("/player/display/display.js");
    const { Drawing } = await import("/player/display/drawing.js");
    const { IDENTITY_COLOR } = await import("/player/display/color.js");
    const rows = new Container();
    const ramp = {
      type: "gradient", radial: false, focal: 0, spread: 0, linearRgb: false,
      matrix: { ...m, a: 0.006, d: 0.006, tx: 5, ty: 5 },
      stops: [{ ratio: 0, color: 0xffff0000 }, { ratio: 255, color: 0xff0000ff }],
    };
    for (let i = 0; i < 8; i++) {
      const row = new ShapeObject(null);
      const ink = row.drawing = new Drawing();
      ink.beginFill(ramp);
      ink.drawRect(0, i, 10, 1);
      ink.endFill();
      row.colorTransform = { ...IDENTITY_COLOR, rAdd: 30 + 20 * i };
      row.invalidate(CONTENT);
      rows.addChildAt(row, i);
    }
    hidden.render(rows);
    hidden.render(rows);
    const tinted = stage();
    assert(tinted[9 * 40 + 36] !== tinted[2 * 40 + 36], "test missed gradient tints");
    hidden.frame();
    hidden.frame();
    hidden.snapshot(rows.children[0], m, 10, 10, 1);
    hidden.render(rows);
    assert(stage().every((b, i) => b === tinted[i]), "stale gradient ramp on resumed stage");

    hidden.render(o);
    const original = stage();
    hidden.frame();
    const at = t.frame;
    hidden.render(o);
    hidden.frame();
    assert(t.frame === at + 1, "a rendered frame aged the registries twice");
    for (let i = 0; i < IDLE_FRAMES * 4; i++) {
      const src = store();
      src.setPixel32(4, 4, 0xff00ff00);
      hidden.snapshot(new BitmapObject(src), m, 10, 10, 1);
      hidden.frame();
    }
    const peak = t.count;
    for (let i = 0; i < IDLE_FRAMES + KEEP_FRAMES + 3; i++) {
      hidden.frame();
    }
    const retained = t.heldBytes;
    hidden.render(o);
    same({ readable: stage() }, original);
    assert(!t.pending.length, "resumed frame left pending uploads");
    hidden.destroy();

    const event = (surface, name) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for " + name)), 5000);
      surface.canvas.addEventListener(name, () => {
        clearTimeout(timer);
        // Let the browser finish delivering the event before asking for the next one.
        setTimeout(resolve, 0);
      }, { once: true });
    });

    // Repeated snapshots into fresh tinted bitmaps. Set the cost with
    // the clock so this exercises the slow path on any machine.
    const { drawDisplayObject } = await import("/player/bitmap/draw.js");
    const icons = new RenderView({ ...auto, checked: false });
    assert(await icons.drawerReady, "no automatic icon drawer");
    const clip = new Container();
    const art = new Container();
    const ink = new Drawing();
    ink.beginFill({ type: "solid", color: 0xffc04020 });
    ink.drawRect(0, 0, 4, 3);
    ink.endFill();
    const leaf = new ShapeObject({
      type: "shape", id: 1, layers: ink.layers,
      shape: { bounds: { xMin: 0, xMax: 80, yMin: 0, yMax: 60 }, edgeBounds: null },
    });
    art.addChildAt(leaf, 0);
    clip.addChildAt(art, 0);
    const take = () => icons.snapshot(clip, m, 5, 4, 1);
    let time = 0, cost = 0;
    Object.defineProperty(performance, "now", { configurable: true, value: () => time += cost });
    try {
      const expected = take();
      cost = 3;
      take().fill(0);
      assert(icons.drawerCounts.cpu === 2, "kept a cheap snapshot");
      for (let i = 0; i < 6; i++) {
        const dst = new BitmapStore(5, 4, true, 0);
        const tint = { ...IDENTITY_COLOR, rAdd: i + 1 };
        drawDisplayObject(icons, dst, clip, m, tint, "normal", null, 1);
        assert(dst.readable[0] === 0xffc04020 + ((i + 1) << 16), "reused a previous tint");
      }
      assert(icons.drawerCounts.reused === 6 && !icons.drawerCounts.gpu, "repeated an icon draw");
      take().fill(0);
      same({ readable: take() }, expected);

      // The stage cleared the flags. Only the leaf's stamp reveals the
      // edit. Real draws still count toward the automatic WebGL trial.
      for (let i = 1; i <= 3; i++) {
        leaf.matrix.tx = i;
        leaf.invalidate(CONTENT);
        icons.render(clip);
        const pixels = take();
        assert(!pixels[i - 1] && pixels[i] === expected[0], "stale icon after stage render");
        same({ readable: take() }, pixels);
      }
      const counts = icons.drawerCounts;
      assert(counts.cpu === 4 && counts.gpu === 1 && counts.reused === 11, "lost the WebGL trial");

      // A refused CPU attempt can mean a source is still loading. Its
      // fallback must not prevent the next attempt. Twice the size, as
      // new objects of the clip's kind are in the trial it has begun.
      const cpu = icons.companion;
      const attempt = cpu.trySnapshotArgb;
      cpu.trySnapshotArgb = () => null;
      const fallback = icons.snapshot(art, m, 10, 8, 1);
      cpu.trySnapshotArgb = attempt;
      same({ readable: icons.snapshot(art, m, 10, 8, 1) }, fallback);
      assert(icons.drawerCounts.cpu === counts.cpu + 1, "kept a refused snapshot");

      const before = take();
      const hits = icons.drawerCounts.reused;
      const lose = icons.gl.getExtension("WEBGL_lose_context");
      const lost = event(icons, "webglcontextlost");
      lose.loseContext();
      await lost;
      assert(!take().some(Boolean), "used cached pixels while lost");
      const restored = event(icons, "webglcontextrestored");
      lose.restoreContext();
      await restored;
      same({ readable: take() }, before);
      assert(icons.drawerCounts.reused === hits, "used a snapshot past restoration");
    } finally {
      delete performance.now;
      icons.destroy();
    }

    // A new object each time, 20 ms on the CPU and 5 on WebGL by the clock:
    // one a frame stays. At 50 ms the fourth goes to WebGL. What draws take a lost context does not
    // count, or their 500 ms would send the rest back.
    const news = new RenderView({ ...auto, checked: false });
    assert(await news.drawerReady, "no drawer for new objects");
    let clock = 0;
    let cpuCost = 20;
    let gpuCost = 5;
    Object.defineProperty(performance, "now", { configurable: true, value: () => clock });
    try {
      const costs = (on, name, cost) => {
        const draw = on[name];
        on[name] = function(...args) {
          clock += cost();
          return draw.apply(this, args);
        };
      };
      costs(news.companion, "trySnapshotArgb", () => cpuCost);
      costs(news.backend, "snapshot", () => gpuCost);
      const drawn = (count) => {
        const { cpu, gpu } = news.drawerCounts;
        let last;
        for (let i = 0; i < count; i++) {
          const parent = new Container();
          parent.addChildAt(art, 0);
          last = news.snapshot(parent, m, 5, 4, 1);
        }
        return { pixels: last, cpu: news.drawerCounts.cpu - cpu, gpu: news.drawerCounts.gpu - gpu };
      };
      for (let i = 0; i < 10; i++) {
        news.frame();
        assert(drawn(1).cpu === 1, "20 ms a frame tried WebGL in frame " + i);
      }

      // The frame before counts too.
      news.frame();
      news.frame();
      cpuCost = 50;
      const slow = drawn(3);
      const fast = drawn(20);
      assert(slow.cpu === 3 && fast.gpu === 20, "new objects stayed on the CPU: " + fast.cpu);
      same({ readable: fast.pixels }, slow.pixels);
      const lose = news.gl.getExtension("WEBGL_lose_context");
      const lost = event(news, "webglcontextlost");
      lose.loseContext();
      await lost;
      gpuCost = 500;
      assert(!drawn(20).pixels.some(Boolean), "drew into a lost context");
      const restored = event(news, "webglcontextrestored");
      lose.restoreContext();
      await restored;
      gpuCost = 5;
      const again = drawn(20);
      assert(again.gpu === 20, "a lost context's draws counted against WebGL: " + again.cpu);
      same({ readable: again.pixels }, slow.pixels);
    } finally {
      delete performance.now;
      news.destroy();
    }

    const view = new RenderView(options);
    view.render(o);
    assert(await view.drawerReady, "failed to install after an early upload");
    try {
      let lose = view.gl.getExtension("WEBGL_lose_context");
      const expectedSnapshot = view.snapshot(o, m, 5, 4, 1);
      const lost = event(view, "webglcontextlost");
      lose.loseContext();
      await lost;
      assert(!view.drawInto(store(), o, m, 2, 3, 5, 4, 2), "drew into a lost context");
      assert(!view.snapshot(o, m, 5, 4, 1).some(Boolean), "changed context loss fallback");
      const restored = event(view, "webglcontextrestored");
      lose.restoreContext();
      await restored;
      same({ readable: view.snapshot(o, m, 5, 4, 1) }, expectedSnapshot);

      // Loss while taking the checked reference must not turn a clear
      // fallback into a mismatch with a successful CPU draw.
      lose = view.gl.getExtension("WEBGL_lose_context");
      const during = event(view, "webglcontextlost");
      const snapshotGpu = view.backend.snapshot;
      view.backend.snapshot = function(...args) {
        view.backend.snapshot = snapshotGpu;
        lose.loseContext();
        return snapshotGpu.apply(this, args);
      };
      view.snapshot(o, m, 5, 4, 1);
      view.backend.snapshot = snapshotGpu;
      await during;
      const again = event(view, "webglcontextrestored");
      lose.restoreContext();
      await again;
      same({ readable: view.snapshot(o, m, 5, 4, 1) }, expectedSnapshot);
      assert(peak <= IDLE_FRAMES + 2 && !retained, "hidden uploads " + peak + ", bytes " + retained);

      testSwitch(view, false);
      const opaque = draw(view, o, store(false));
      assert(!opaque.newerOnGpu, "opaque CPU draw missed");
      same(opaque, draw(reference, o, store(false)).readable);
      const show = dst => view.render(new BitmapObject(dst));
      show(opaque);
      assert(view.drawerCounts.uploads === 0, "a read CPU result counted as an upload");
      const upload = () => {
        const dst = draw(view, o);
        assert(!dst.newerOnGpu, "early return to WebGL");
        show(dst);
        show(dst);
      };
      for (let i = 0; i < 3; i++) {
        upload();
      }
      same(draw(view, o));
      for (let i = 0; i < 4; i++) {
        upload();
      }
      assert(view.drawerCounts.uploads === 7, "missing or double-counted upload");
      assert(draw(view, o).newerOnGpu, "did not return to WebGL");

      const p = object();
      const shown = draw(view, p);
      show(shown);
      const reads = view.drawerCounts.readbacks;
      same(shown);
      const changed = draw(view, p);
      changed.fillRect({ x: 0, y: 0, width: 2, height: 1 }, 0xffffffff);
      assert(changed.getPixel32(0, 0) === 0xffffffff, "missed fill");
      assert(view.drawerCounts.readbacks === reads, "read counted after show or overwrite");
      const first = draw(view, p);
      const second = draw(view, p);
      same(first);
      same(second);
      same(draw(view, p));
      const fourth = draw(view, p);
      assert(fourth.newerOnGpu, "a late read completed a broken streak");
      same(fourth);
      const source = draw(view, p);
      assert(!source.newerOnGpu, "streak never completed");
      const before = view.drawerCounts.uploads;
      view.snapshot(new BitmapObject(source), m, 10, 10, 1);
      show(source);
      assert(view.drawerCounts.uploads === before, "CPU source counted as an unread upload");

      // A CPU source or destination newer on WebGL must be read back,
      // but a refused CPU attempt still draws once on WebGL.
      const newer = draw(view, object());
      assert(newer.newerOnGpu, "new object started on the CPU too early");
      const prior = view.drawerCounts.readbacks;
      view.snapshot(new BitmapObject(newer), m, 10, 10, 1);
      assert(view.drawerCounts.readbacks === prior + 1, "CPU source read missed");
      const old = draw(view, object());
      const twice = draw(reference, o);
      draw(reference, p, twice);
      draw(view, p, old);
      assert(!old.newerOnGpu, "trained object did not take GPU destination");
      same(old, twice.readable);
      const cpu = view.companion;
      const snapshot = cpu.trySnapshotArgb;
      cpu.trySnapshotArgb = () => null;
      const refused = draw(view, p);
      cpu.trySnapshotArgb = snapshot;
      assert(refused.newerOnGpu && view.drawerCounts.fallbacks === 1, "missing fallback");
      same(refused);
      for (let i = 0; i < 2; i++) {
        const retrain = draw(view, p);
        assert(retrain.newerOnGpu, "fallback did not start a fresh GPU streak");
        same(retrain);
      }
      const back = draw(view, p);
      assert(!back.newerOnGpu, "never recovered from the fallback");
      same(back);

      const big = new BitmapStore(768, 768, true, 0);
      assert(view.drawInto(big, p, m, 0, 0, 768, 768, 4) && big.newerOnGpu, "ignored budget");
      big.dispose();
      const counts = view.drawerCounts;
      assert(counts.cpu > 0 && counts.cpu === counts.checked, "an automatic draw was unchecked");
      cpu.trySnapshotArgb = function(...args) {
        const pixels = snapshot.apply(this, args);
        pixels[0] ^= 1;
        return pixels;
      };
      let difference;
      try {
        view.snapshot(o, m, 5, 4, 1);
      } catch (e) {
        difference = e.message;
      } finally {
        cpu.trySnapshotArgb = snapshot;
      }
      assert(difference?.includes("differs from WebGL"), "corrupt pixel escaped the check");
      assert(cpu.held, "no raster memory");
      for (let i = 0; i < 122; i++) {
        view.frame();
      }
      assert(!cpu.held, "idle drawer held its raster memory");
      same(draw(view, p));
      return JSON.stringify(counts);
    } finally {
      view.destroy();
      reference.destroy();
    }
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
console.log(`automatic bitmap draws passed, ${value}`);
