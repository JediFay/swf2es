import assert from "node:assert/strict";
import { test } from "node:test";
import { stageArea, timelinePpi } from "../../../../packages/player/dist/avm1/printing.js";
import { MovieClip } from "../../../../packages/player/dist/display/display.js";
import {
  A4,
  MAX_PAGES,
  MAX_PIXELS,
  MAX_PPI,
  PrintDocument,
} from "../../../../packages/player/dist/printing.js";
import * as w from "../../../swf-writer.ts";
import { files, play } from "./network.ts";

test("the legacy resolution fits even when both dimensions round up", () => {
  assert.equal(timelinePpi(1), MAX_PPI);
  for (let pages = 1; pages <= MAX_PAGES; pages++) {
    const scale = timelinePpi(pages) / 72;
    const pixels = Math.ceil(A4.width * scale) * Math.ceil(A4.height * scale);
    assert.ok(scale > 0 && pages * pixels <= MAX_PIXELS, String(pages));
  }
});

test("a loaded image prints at its own size without a print area", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const played = await play('createEmptyMovieClip("c",1).loadMovie("image.png");', {
    fetch: files({ "image.png": png }),
    decodeImage: async () => ({ width: 2, height: 3, rgba: new Uint8Array(24).fill(255) }),
  });
  await played.deliver();
  played.player.tick();
  const clip = played.avm1.root.children[0];
  assert.ok(clip instanceof MovieClip);
  assert.deepEqual(stageArea(played.avm1, clip), { x: 0, y: 0, width: 2, height: 3 });
});

test("a printed frame resolves imported children by their own IDs with scripts off", async () => {
  const lib = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      w.sprite(1, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.sprite(2, 1, [w.place({ character: 1, depth: 1 }), w.showFrame(), w.end()]),
      w.exportAssets([
        [2, "box"],
        [1, "child"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const played = await play("stop();", { fetch: files({ "lib.swf": lib }) }, 8, [
    w.importAssets("lib.swf", [
      [9, "box"],
      [10, "child"],
    ]),
    w.sprite(1, 1, [w.showFrame(), w.end()]),
    w.sprite(3, 2, [w.showFrame(), w.place({ character: 9, depth: 1 }), w.showFrame(), w.end()]),
    w.place({ character: 3, depth: 1 }),
  ]);
  const clip = played.avm1.root.children[0];
  assert.ok(clip instanceof MovieClip);
  const page = new PrintDocument(1).frameOf(clip, 2);
  assert.ok(page instanceof MovieClip);
  const origins = page.library.origins;
  assert.equal(origins?.size, 2);
  assert.equal(new Set(origins?.values()).size, 1);
  const box = page.children[0];
  assert.ok(box instanceof MovieClip);
  const child = box.children[0];
  assert.ok(child instanceof MovieClip);
  assert.equal(child.totalFrames, 2);
  assert.equal(child.avm1, null);
  assert.equal(clip.currentFrame, 1);
  assert.equal(clip.children.length, 0);
});
