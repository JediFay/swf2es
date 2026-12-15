import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument, coerceInstance } from "../../display/InteractiveObject.js";
import { boundary, reportUnformatted } from "./boundaries.js";
import { contentLength, hasMirrors, invalidateLines } from "./ContentElement.js";
import { compose } from "./compose.js";
import { dumpLine, header } from "./dump.js";
import { makeLine, releaseRange } from "./TextLine.js";
import { baselines, engineString, rotations } from "./values.js";

type Value = avm2.Value;

export function textBlockNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  let tabVector: avm2.AsObject;

  class TextBlockNatives {
    declare $content: avm2.AsObject;
    declare $font: avm2.AsObject;
    declare $fontSize: number;
    declare $baseline: string;
    declare $bidi: number;
    declare $nonLinear: boolean;
    declare $rotation: string;
    declare $justifier: avm2.AsObject;
    declare $boundaries: Value;
    declare $graphicPresence: Value;
    declare $composedThrough: number;
    declare $hasMirrors: boolean | undefined;
    declare $tabs: avm2.AsObject[] | null;

    get content(): Value {
      return this.$content ?? null;
    }

    set content(value: Value) {
      const element = coerceArgument(s, value, "flash.text.engine::ContentElement");
      if (element?.$group) {
        throw s.rt.error("ArgumentError", 2004);
      }

      // AIR allows two blocks to retain the same root. The element's back
      // pointer follows the last setter, including a clear of either block.
      if (this.$content) {
        this.$content.$textBlock = null;
      }

      invalidateLines(this);
      this.$content = element;
      if (element) {
        element.$textBlock = this;
      }
    }

    get baselineFontDescription(): Value {
      return this.$font ?? null;
    }

    set baselineFontDescription(value: Value) {
      this.$font = coerceArgument(s, value, "flash.text.engine::FontDescription");
    }

    get baselineFontSize(): number {
      return this.$fontSize ?? 12;
    }

    set baselineFontSize(value: number) {
      if (value < 0) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$fontSize = value;
    }

    get baselineZero(): string {
      return this.$baseline ?? "roman";
    }

    set baselineZero(value: string | null) {
      this.$baseline = engineString(s, "baselineZero", value, baselines);
    }

    get bidiLevel(): number {
      return this.$bidi ?? 0;
    }

    set bidiLevel(value: number) {
      if (value < 0) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$bidi = value;
      invalidateLines(this);
    }

    get applyNonLinearFontScaling(): boolean {
      return this.$nonLinear ?? true;
    }

    set applyNonLinearFontScaling(value: boolean) {
      this.$nonLinear = value;
    }

    get lineRotation(): string {
      return this.$rotation ?? "rotate0";
    }

    set lineRotation(value: string | null) {
      this.$rotation = engineString(s, "lineRotation", value, rotations);
      invalidateLines(this);
    }

    "flash.text.engine:TextBlock::getTextJustifier"(): Value {
      return this.$justifier ?? null;
    }

    "flash.text.engine:TextBlock::setTextJustifier"(value: Value): void {
      if (value == null) {
        throw s.rt.error("TypeError", 2007, "textJustifier");
      }

      if (
        !s.rt.isInstance(value, s.rt.classNamed("flash.text.engine::SpaceJustifier")) &&
        !s.rt.isInstance(value, s.rt.classNamed("flash.text.engine::EastAsianJustifier"))
      ) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$justifier = value;
      invalidateLines(this);
    }

    "flash.text.engine:TextBlock::getTabStops"(): Value {
      if (!this.$tabs) {
        return null;
      }

      // The vector belongs to the caller but each TabStop is shared.
      const copy = tabVector.$it.instance();
      copy.$a = this.$tabs.slice();
      copy.$fixed = false;
      return copy;
    }

    "flash.text.engine:TextBlock::setTabStops"(value: Value): void {
      if (value == null) {
        this.$tabs = null;
        invalidateLines(this);
        return;
      }

      tabVector ??= s.rt.applyType(s.rt.classNamed("__AS3__.vec::Vector"), [
        s.rt.classNamed("flash.text.engine::TabStop"),
      ]);
      const stops = coerceInstance(s, value, tabVector).$a;
      let previous = 0;
      for (const stop of stops) {
        const position = stop.$tabStop?.position ?? 0;
        if (!(position >= previous)) {
          throw s.rt.error("ArgumentError", 2004);
        }

        previous = position;
      }

      this.$tabs = stops.slice();
      invalidateLines(this);
    }

    declare $firstLine: Value;
    declare $lastLine: Value;
    declare $result: string | null;

    dump(): string {
      let xml = `${header}<block>\n`;
      for (let line = this.$firstLine; line && line.$validity !== "invalid"; line = line.$next) {
        xml += dumpLine(line.$line, "  ");
      }
      return `${xml}</block>\n`;
    }

    get firstLine(): Value {
      return this.$firstLine ?? null;
    }

    get firstInvalidLine(): Value {
      for (let line = this.$firstLine; line; line = line.$next) {
        if (line.$validity !== "valid") {
          return line;
        }
      }

      return null;
    }

    get lastLine(): Value {
      return this.$lastLine ?? null;
    }

    get textLineCreationResult(): string | null {
      return this.$result ?? null;
    }

    getTextLineAtCharIndex(index: number): Value {
      if (this.$content && (index < 0 || index >= contentLength(this.$content))) {
        throw s.rt.error("RangeError", 2006);
      }

      for (let line = this.$firstLine; line; line = line.$next) {
        const start = line.$line.starts[0];
        if (index >= start && index < start + line.$rawLength) {
          return line;
        }
      }

      return null;
    }

    findNextAtomBoundary(index: number): number {
      return boundary(s, this, index, false, false);
    }

    findPreviousAtomBoundary(index: number): number {
      return boundary(s, this, index, false, true);
    }

    findNextWordBoundary(index: number): number {
      return boundary(s, this, index, true, false);
    }

    findPreviousWordBoundary(index: number): number {
      return boundary(s, this, index, true, true);
    }

    releaseLineCreationData(): void {
      this.$composedThrough = 0;
      this.$boundaries = undefined;
      this.$graphicPresence = undefined;
      this.$hasMirrors = undefined;
    }

    releaseLines(start: Value, end: Value): void {
      const first = coerceArgument(s, start, "flash.text.engine::TextLine");
      const last = coerceArgument(s, end, "flash.text.engine::TextLine");
      if (!first || !last) {
        throw s.rt.error("TypeError", 2007, first ? "lastLine" : "firstLine");
      }

      if (first.$lineList !== this || last.$lineList !== this) {
        throw s.rt.error("ArgumentError", 2004);
      }

      // AIR accepts either order, even after edits have invalidated the indices.
      for (let a = first, b = last; ; a = a?.$next, b = b?.$next) {
        if (a === last) {
          releaseRange(first, last);
          return;
        }

        if (b === first) {
          releaseRange(last, first);
          return;
        }
      }
    }

    "flash.text.engine:TextBlock::DoCreateTextLine"(
      previous: Value,
      width: number,
      offset: number,
      fit: boolean,
      reuse: Value,
    ): Value {
      if (!this.$content) {
        throw s.rt.error("ArgumentError", 2005, "", "");
      }

      const begin = previous?.$line.end ?? 0;
      if (reuse) {
        releaseRange(reuse, reuse);
      }

      this.$hasMirrors ??= hasMirrors(s, this.$content);
      const data = compose(this, begin, width, offset, fit, s.deviceFonts);
      switch (data) {
        case "unformatted":
          reportUnformatted(s);
          return null;
        case "tooManyRegions":
          throw s.rt.error("flash.errors::MemoryError", 1000);
      }

      if (typeof data === "string") {
        this.$result = data;
        if (reuse && !width && data === "insufficientWidth") {
          makeLine(s, this, previous, null, reuse);
        }

        return null;
      }

      return makeLine(s, this, previous, data, reuse);
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextBlock", TextBlockNatives);
  return natives;
}
