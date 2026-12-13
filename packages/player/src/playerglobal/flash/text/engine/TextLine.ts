import { IDENTITY } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import { toStage } from "../../../../display/bounds.js";
import { CONTENT } from "../../../../display/displayobject.js";
import { apply, invert } from "../../../../display/geometry.js";
import { TextLineObject } from "../../../../display/textline.js";
import { listenersChanged } from "../../../../scripting/events.js";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { wordOnLeft } from "./boundaries.js";
import { ComposedLine, interval, refreshMirrors } from "./compose.js";
import { dumpLine, header } from "./dump.js";
import { baselinePosition } from "./metrics.js";
import { makeRegions } from "./TextLineMirrorRegion.js";
import { baselines, engineString } from "./values.js";

type Value = avm2.Value;

/** Static lines still belong to the list even though textBlock is null.
 * Conversely a replaced line can report a block after it left the list. */
export function releaseRange(first: Value, last: Value): void {
  const block = first.$lineList;
  const previous = first.$previous;
  const next = last.$next;
  if (previous) {
    previous.$next = next;
  } else if (block) {
    block.$firstLine = next;
  }

  if (next) {
    next.$previous = previous;
  } else if (block) {
    block.$lastLine = previous;
  }

  let line = first;
  while (line !== next) {
    const following = line.$next;
    line.$validity = "invalid";
    line.$lineList = line.$textBlock = null;
    line.$next = line.$previous = null;
    line = following;
  }

  // Releasing lines from the front one at a time must not walk the
  // same invalid suffix on every call.
  if (block) {
    if (block.$invalidTail !== first) {
      for (line = next; line && line !== block.$invalidTail; line = line.$next) {
        line.$validity = "invalid";
      }
    }

    block.$invalidTail = next;
    if (block.$boundaries) {
      block.$boundaries.line = null;
    }
  }
}

/** AIR keeps the display object, its parent, name and metadata. */
function resetLine(s: Scripting, line: Value, block: Value, data: ComposedLine): void {
  const display: TextLineObject = line.$display;
  line.$textBlock = block;
  line.$line = data;
  line.$mirrorRegions = null;
  line.$rawLength = data.end - data.starts[0];
  display.line = data;
  display.invalidate(CONTENT);
  if (display.children.length) {
    const changes = s.mirrorChanges;
    s.rt.callProperty(line, s.rt.publicName("removeChildren"));
    // A REMOVED handler may have released earlier lines, putting this
    // one into an invalid suffix just before it becomes valid again.
    block.$invalidTail = null;
    if (line.$line !== data) {
      throw s.rt.error("ArgumentError", 2004);
    }

    if (
      changes !== s.mirrorChanges &&
      block.$hasMirrors !== false &&
      line.$lineList === block &&
      !refreshMirrors(block, data)
    ) {
      data.mirrors = undefined;
      releaseRange(line, line);
      throw s.rt.error("flash.errors::MemoryError", 1000);
    }
  }

  const listeners = line.$listeners;
  if (listeners !== undefined) {
    line.$listeners = undefined;
  }

  if (listeners) {
    for (const type of listeners.keys()) {
      listenersChanged(s, line, type);
    }
  }

  line.$mouseEnabled = line.$mouseChildren = true;
  line.$opaqueBackground = null;
  display.setMask(null);
  display.setVisible(true);
  display.setBlendMode("normal");
  if (display.cachedAsBitmap) {
    display.setCachedAsBitmap(false);
  }

  if (display.filters.length) {
    display.filters = [];
  }

  if (display.scrollRect) {
    display.scrollRect = null;
    s.scrolled.add(display);
  }

  display.colorTransform = null;
  display.setMatrix(IDENTITY);
}

function preceding(line: ComposedLine, atom: number): number | undefined {
  if (atom < 0) {
    return line.before;
  }

  for (let i = line.runs.length - 1; i >= 0; i--) {
    const run = line.runs[i];
    if (run.firstAtom <= atom) {
      return run.text.codePointAt(line.starts[atom] - line.starts[run.firstAtom]);
    }
  }

  return undefined;
}

export function makeLine(
  s: Scripting,
  block: Value,
  previous: Value,
  data: ComposedLine | null,
  reuse: Value,
): Value {
  let line = reuse;
  if (!data) {
    // At zero width AIR resets the line but leaves it out of the list.
    resetLine(s, line, block, new ComposedLine(0, 0));
    return null;
  }

  if (!line) {
    line = s.constructAs(new TextLineObject(data), s.rt.classNamed("flash.text.engine::TextLine"));
    line.$line = data;
    line.$rawLength = data.end - data.starts[0];
    line.$textBlock = block;
  }

  if (previous?.$line.after !== undefined) {
    const prior: ComposedLine = previous.$line;
    data.before = preceding(prior, prior.count - 1);
    if (data.before !== undefined) {
      data.earlier = preceding(prior, prior.count - 2);
    }
  }

  // AIR defaults tabChildren to true through SWF 10, false from SWF 11.
  line.$tabChildren = s.rt.swfVersion < 11;

  // The new length consumes old lines in order. Entirely superseded
  // lines retain their links to one another and their old measurements.
  // A partially consumed line keeps its atoms but loses raw characters.
  const old = (previous ? previous.$next : block.$firstLine) ?? null;
  let next = old;
  let remaining = data.end - data.starts[0];
  let removed = null;
  while (next && remaining >= next.$rawLength) {
    next.$lineList = null;
    next.$validity = "invalid";
    remaining -= next.$rawLength;
    removed = next;
    next = next.$next;
  }

  if (removed) {
    old.$previous = removed.$next = null;
    if (block.$boundaries) {
      block.$boundaries.line = null;
    }
  }

  block.$invalidTail = block.$invalidTail === old ? next : null;
  line.$lineList = block;
  line.$previous = previous;
  line.$next = next;
  if (previous) {
    previous.$next = line;
  } else {
    block.$firstLine = line;
  }

  if (next) {
    next.$previous = line;
  } else {
    block.$lastLine = line;
  }

  if (reuse) {
    // Children see the new links during REMOVED, before composition
    // consumes any part of the next surviving line.
    resetLine(s, line, block, data);
    if (line.$lineList !== block) {
      return line;
    }
  }

  // REMOVED handlers still see the previous creation result and
  // can make this line fail before it contributes any boundaries.
  block.$composedThrough = data.end;
  block.$result = data.emergency ? "emergency" : "success";
  line.$validity = "valid";
  if (next && remaining && line.$next === next) {
    next.$rawLength -= remaining;
    next.$validity = "invalid";
  }

  if (data.mirrors) {
    makeRegions(s, line, data);
  }

  if (data.graphics) {
    const add = s.rt.publicName("addChild");
    for (const [atom, graphic] of data.graphics) {
      // A wrapper places the graphic without overwriting its own transform.
      const holder = graphic.holder;
      s.rt.setProperty(
        holder,
        s.rt.publicName("x"),
        data.edges[data.visual(atom)] + data.inset(atom),
      );
      s.rt.setProperty(holder, s.rt.publicName("y"), -graphic.height);
      s.rt.callProperty(line, add, holder);
      // ADDED handlers can recompose this line in another block.
      if (line.$line !== data) {
        break;
      }
    }
  }

  return line;
}

export function textLineNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  function check(data: ComposedLine, index: number): void {
    if (index < 0 || index >= data.count) {
      throw s.rt.error("RangeError", 2006);
    }
  }

  class TextLineNatives {
    declare $line: ComposedLine;
    declare $rawLength: number;
    declare $display: TextLineObject;
    declare $validity: string;
    declare $textBlock: Value;
    declare $lineList: Value;
    declare $next: Value;
    declare $previous: Value;
    declare $mirrorRegions: Value;

    get textBlock(): Value {
      return this.$textBlock;
    }

    get previousLine(): Value {
      return this.$previous;
    }

    get nextLine(): Value {
      return this.$next;
    }

    get mirrorRegions(): Value {
      return this.$mirrorRegions ?? null;
    }

    getMirrorRegion(value: Value): Value {
      const mirror = coerceArgument(s, value, "flash.events::EventDispatcher");
      const regions = this.$mirrorRegions?.$a;
      // AIR reads the mutable vector directly, even when it is null.
      if (!regions) {
        throw s.rt.error("TypeError", 1009);
      }

      for (let i = 0; i < regions.length; i++) {
        const region = regions[i];
        if (!region) {
          throw s.rt.error("TypeError", 1009);
        }

        if (region.$mirror === mirror) {
          return region;
        }
      }

      return null;
    }

    get validity(): string {
      return this.$validity;
    }

    set validity(value: string | null) {
      if (value == null) {
        throw s.rt.error("TypeError", 2007, "validity");
      }

      // Custom validity strings are allowed on a valid line. Once
      // invalid, a line needs recomposition before it can be valid again.
      if (
        value === "possiblyInvalid" ||
        (value !== "static" &&
          (this.$validity === "static" || (this.$validity === "invalid" && value !== "invalid")))
      ) {
        throw s.rt.error("ArgumentError", 2008, "validity");
      }

      if (value === "static") {
        if (this.$lineList) {
          this.$lineList.$invalidTail = null;
        }

        this.$textBlock = null;
      }

      this.$validity = value;
    }

    get textBlockBeginIndex(): number {
      return this.$line.starts[0];
    }

    get rawTextLength(): number {
      return this.$rawLength;
    }

    get specifiedWidth(): number {
      return this.$line.specified;
    }

    get textWidth(): number {
      return this.$line.width;
    }

    get unjustifiedTextWidth(): number {
      return this.$line.unjustified ?? this.$line.width;
    }

    dump(): string | null {
      return this.$validity === "invalid" ? null : header + dumpLine(this.$line, "");
    }

    get ascent(): number {
      return this.$line.ascent;
    }

    getBaselinePosition(baseline: string | null): number {
      const name = engineString(s, "baseline", baseline, baselines);
      const line = this.$line;
      return name === "roman" ? line.roman : baselinePosition(name, line);
    }

    get descent(): number {
      return this.$line.descent;
    }

    get textHeight(): number {
      return this.$line.ascent + this.$line.descent;
    }

    get totalAscent(): number {
      return this.$line.totalAscent;
    }

    get totalDescent(): number {
      return this.$line.descent;
    }

    get totalHeight(): number {
      return this.$line.totalAscent + this.$line.descent;
    }

    get hasTabs(): boolean {
      return this.$line.hasTabs;
    }

    get hasGraphicElement(): boolean {
      return this.$line.graphics !== undefined;
    }

    get atomCount(): number {
      return this.$line.count;
    }

    flushAtomData(): void {
      this.$line.words = undefined;
    }

    getAtomTextRotation(index: number): string {
      check(this.$line, index);
      return this.$line.rotation;
    }

    getAtomBidiLevel(index: number): number {
      const data = this.$line;
      check(data, index);
      return data.bidi?.levels[data.logical(index)] ?? 0;
    }

    getAtomWordBoundaryOnLeft(index: number): boolean {
      check(this.$line, index);
      return wordOnLeft(this.$line, this.$line.logical(index));
    }

    getAtomIndexAtCharIndex(index: number): number {
      return this.$line.visual(interval(this.$line.starts, index));
    }

    getAtomIndexAtPoint(stageX: number, stageY: number): number {
      const matrix = invert(toStage(this.$display, s.stage));
      if (!matrix) {
        return -1;
      }

      const [x, y] = apply(matrix, stageX, stageY);
      const data = this.$line;
      const atom = interval(data.edges, x);
      const ascent = data.graphics?.get(data.logical(atom))?.height ?? data.ascent;
      return y >= -ascent && y < data.descent ? atom : -1;
    }

    getAtomBounds(index: number): Value {
      const data = this.$line;
      check(data, index);
      const ascent = data.graphics?.get(data.logical(index))?.height ?? data.ascent;
      return s.rt.construct(
        s.rt.classNamed("flash.geom::Rectangle"),
        data.edges[index],
        -ascent,
        data.edges[index + 1] - data.edges[index],
        ascent + data.descent,
      );
    }

    getAtomCenter(index: number): number {
      check(this.$line, index);
      return (this.$line.edges[index] + this.$line.edges[index + 1]) / 2;
    }

    getAtomGraphic(index: number): Value {
      const data = this.$line;
      check(data, index);
      if (!data.graphics) {
        return null;
      }

      // AIR returns the last graphic through the *next* visual atom,
      // including for text between graphics and after the last one.
      let order = data.graphicOrder;
      if (!order) {
        order = [...data.graphics.keys()];
        if (data.bidi) {
          for (let i = 0; i < order.length; i++) {
            order[i] = data.visual(order[i]);
          }
          order.sort((a, b) => a - b);
        }

        order.push(data.count + 1);
        data.graphicOrder = order;
      }

      const at = interval(order, index + 1);
      return at < 0 ? null : (data.graphics.get(data.logical(order[at]))?.holder.$graphic ?? null);
    }

    getAtomTextBlockBeginIndex(index: number): number {
      check(this.$line, index);
      return this.$line.starts[this.$line.logical(index)];
    }

    getAtomTextBlockEndIndex(index: number): number {
      check(this.$line, index);
      return this.$line.starts[this.$line.logical(index) + 1];
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextLine", TextLineNatives);
  return natives;
}
