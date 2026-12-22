import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The player's unit tests mirror its sources (docs/architecture/player.md, "Source
// layout"): tests/unit/player/<path>.test.ts tests packages/player/src/<path>.ts,
// so that a module's tests are where its path says.
const tests = fileURLToPath(new URL("player/", import.meta.url));
const sources = fileURLToPath(new URL("../../packages/player/src/", import.meta.url));

// Tests that mirror no one file, each with why.
const crossCutting: Record<string, string> = {
  "time.test.ts": "the player's clock and pacing, apart from player.test.ts's frame counts",
  "display/transform.test.ts": "a display object's scales and rotation, apart from display.test.ts",
  "media/timeline-sounds.test.ts":
    "timeline sounds through the timeline, audio.ts, sounds.ts and the player",
  "media/mp3-unavailable.test.ts":
    "an engine that cannot compile the MP3 decoder, through library loading, extract.ts and Sound",
  "media/stream-sync.test.ts":
    "stream cursors and catch-up across the player, audio hosts, AVM1 and AS3 loaders",
  "playerglobal/natives-coverage.test.ts":
    "the natives the player's libraries declare against the runtime's and playerglobal's",
  "input/avm1-keys.test.ts":
    "keys and focus between an AS3 host and the AVM1 movies it loads: keyboard.ts, avm1.ts and AVM1's focus",
  "input/avm1-focus.test.ts":
    "one focus and one Selection across an AS3 host and its AVM1 movies: keyboard.ts, avm1.ts, Selection",
  "scripting/avm1-movie.test.ts":
    "AVM1 movies an AS3 Loader holds: loads.ts with sounds.ts, AVM1's Sound and Stage, and unloads",
  "bitmap/library-bitmaps.test.ts":
    "a SWF's lossless bitmaps inflated when wanted and let go of once uploaded: timeline.ts, bitmap.ts, paints.ts",
  "class-constructors.test.ts":
    "one hidden class for a class's objects from compiled new, rt.construct, allocate, Event.clone and AMF",
  "playerglobal/flash/utils/describeType.test.ts":
    "flash.utils.describeType, which playerglobal has in AS3: as3/playerglobal/src/flash/utils/describeType.as",
  "playerglobal/air-only.test.ts":
    "AIR's classes on the web and in AIR: playerglobal's marks, codegen's series, lookups by name",
};

test("each test under tests/unit/player mirrors a source of the player", () => {
  const files = readdirSync(tests, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".test.ts"));
  assert.ok(files.length > 0);

  const strays = files.filter(
    (file) =>
      !(file in crossCutting) && !existsSync(`${sources}${file.replace(/\.test\.ts$/, ".ts")}`),
  );
  assert.deepEqual(strays, []);

  const gone = Object.keys(crossCutting).filter((file) => !files.includes(file));
  assert.deepEqual(gone, [], "an allowed test that no longer exists");
});
