// Events no listener hears (scripting/events.ts's dispatchEvent): Flash
// leaves their target null, so that one dispatched again goes out as it
// is, not as a clone. A listener of the type on the target or an ancestor,
// in either phase, makes it the target's, whether it is called or not.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-events/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

/** What the SWF of class `name` with `source` traces as it starts. */
async function traced(name: string, source: string): Promise<string[]> {
  const lines: string[] = [];
  const scripting = new Scripting(
    await createCodegen(
      await WebAssembly.compile(
        await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
      ),
    ),
    { print: (line) => lines.push(line), realTime: null },
  );
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)(name, source), 1, name), scripting);
  await player.start();
  player.destroy();
  return lines;
}

test("an event nothing hears is no one's, and goes out again as it is", { skip }, async () => {
  const source = `package {
    import flash.display.Sprite;
    import flash.events.Event;
    import flash.events.EventDispatcher;
    public class Clone extends Sprite {
      public function Clone() {
        var e:Event;
        var none:EventDispatcher = new EventDispatcher();
        e = new Event("custom");
        trace("none: " + none.dispatchEvent(e) + " " + e.target + " " + e.currentTarget + " " + e.eventPhase);
        var other:EventDispatcher = new EventDispatcher();
        other.addEventListener("other", function(x:Event):void {});
        e = new Event("custom");
        other.dispatchEvent(e);
        trace("other type: " + e.target + " " + e.eventPhase);
        var removed:EventDispatcher = new EventDispatcher();
        var f:Function = function(x:Event):void {};
        removed.addEventListener("custom", f);
        removed.removeEventListener("custom", f);
        e = new Event("custom");
        removed.dispatchEvent(e);
        trace("removed: " + e.target);
        var capt:EventDispatcher = new EventDispatcher();
        capt.addEventListener("custom", f, true);
        e = new Event("custom");
        capt.dispatchEvent(e);
        trace("capture only: " + e.target);
        var kid:Sprite = new Sprite();
        addChild(kid);
        e = new Event("custom", true);
        kid.dispatchEvent(e);
        trace("bubbling kid, nobody: " + e.target);
        addEventListener("custom", f);
        e = new Event("custom", false);
        kid.dispatchEvent(e);
        trace("non-bubbling kid, parent hears: " + e.target);
        e = new Event("custom", true);
        kid.dispatchEvent(e);
        trace("bubbling kid, parent hears: " + e.target + " " + e.currentTarget);
        removeEventListener("custom", f);
        addEventListener("custom", f, true);
        e = new Event("custom", false);
        kid.dispatchEvent(e);
        trace("non-bubbling kid, parent captures: " + e.target);
        var stopper:EventDispatcher = new EventDispatcher();
        stopper.addEventListener("custom", function(x:Event):void { trace("in listener target " + x.target); });
        e = new Event("custom");
        none.dispatchEvent(e);
        trace("none again: " + e.target);
        stopper.dispatchEvent(e);
        trace("after stopper: " + e.target);
      }
    }
  }`;
  const lines = await traced("Clone", source);

  // As adl and Flash Player 32's debug projector trace it.
  assert.deepEqual(lines, [
    "none: true null null 2",
    "other type: null 2",
    "removed: null",
    "capture only: [object EventDispatcher]",
    "bubbling kid, nobody: null",
    "non-bubbling kid, parent hears: [object Sprite]",
    "bubbling kid, parent hears: [object Sprite] [object Clone]",
    "non-bubbling kid, parent captures: [object Sprite]",
    "none again: null",
    "in listener target [object EventDispatcher]",
    "after stopper: [object EventDispatcher]",
  ]);
});

test("a text line's mirror hears mouseOver and mouseOut though nothing listens for the moves", {
  skip,
}, async () => {
  const source = `package {
    import flash.display.Sprite;
    import flash.events.*;
    import flash.text.engine.*;
    public class Mirrors extends Sprite {
      private var line:TextLine;
      private function make():EventDispatcher {
        var mirror:EventDispatcher = new EventDispatcher();
        var format:ElementFormat = new ElementFormat(new FontDescription("_sans"), 20);
        line = new TextBlock(new GroupElement(new <ContentElement>[
          new TextElement("link", format, mirror), new TextElement("plain", format)])).createTextLine();
        addChild(line);
        return mirror;
      }
      private function hear(e:Event):void { trace("  " + e.type + " " + (e.target == line)); }
      private function at(type:String, atom:int):void {
        var e:Event = new MouseEvent(type, true, false, line.getAtomCenter(atom), -1);
        line.dispatchEvent(e);
        trace(type + " " + e.target);
      }
      public function Mirrors() {
        var mirror:EventDispatcher = make();
        mirror.addEventListener("mouseOver", hear);
        mirror.addEventListener("mouseOut", hear);
        trace("the line");
        at("mouseMove", 0);
        at("mouseMove", 6);
        at("mouseMove", 0);
        at("rollOut", 0);
        at("mouseDown", 0);

        trace("a child of the line");
        mirror = make();
        mirror.addEventListener("mouseOver", hear);
        mirror.addEventListener("mouseOut", hear);
        var kid:Sprite = new Sprite();
        line.addChild(kid);
        kid.y = -1;
        kid.x = line.getAtomCenter(0);
        kid.dispatchEvent(new MouseEvent("mouseMove", true, false, 0, 0));
        kid.x = line.getAtomCenter(6);
        kid.dispatchEvent(new MouseEvent("mouseMove", true, false, 0, 0));

        // The regions follow the pointer before anything listens.
        trace("a listener added over the region");
        mirror = make();
        trace(line.hasEventListener("mouseMove") + " " + line.hasEventListener("rollOut") + " " +
          line.hasEventListener("mouseOver") + " " + line.hasEventListener("mouseDown"));
        at("mouseMove", 0);
        mirror.addEventListener("mouseOver", hear);
        at("mouseMove", 0);
        at("mouseMove", 6);
        at("mouseMove", 0);
      }
    }
  }`;

  // As adl and Flash Player 32's debug projector trace it.
  assert.deepEqual(await traced("Mirrors", source), [
    "the line",
    "  mouseOver true",
    "mouseMove [object TextLine]",
    "  mouseOut true",
    "mouseMove [object TextLine]",
    "  mouseOver true",
    "mouseMove [object TextLine]",
    "  mouseOut true",
    "rollOut [object TextLine]",
    "mouseDown null",
    "a child of the line",
    "  mouseOver true",
    "  mouseOut true",
    "a listener added over the region",
    "true true false false",
    "mouseMove [object TextLine]",
    "mouseMove [object TextLine]",
    "mouseMove [object TextLine]",
    "  mouseOver true",
    "mouseMove [object TextLine]",
  ]);
});
