import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import type { ComposedLine } from "./compose.js";
import { engineString } from "./values.js";

const lines = ["unjustified", "allButLast", "allIncludingLast", "allButMandatoryBreak"];
const styles = ["pushInKinsoku", "pushOutOnly", "prioritizeLeastAdjustment"];

export function textJustifierNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class TextJustifierNatives {
    declare $locale: string;
    declare $lineJustification: string;

    get locale(): string {
      return this.$locale ?? "en";
    }

    "flash.text.engine:TextJustifier::setLocale"(value: string | null): void {
      if (value === null) {
        throw s.rt.error("TypeError", 2007, "locale");
      }

      if (value.length < 2) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$locale = value;
    }

    get lineJustification(): string {
      return this.$lineJustification ?? "unjustified";
    }

    set lineJustification(value: string | null) {
      this.$lineJustification = engineString(s, "lineJustification", value, lines);
    }
  }

  class SpaceJustifierNatives {
    declare $letterSpacing: boolean;
    declare $minimumSpacing: number;
    declare $optimumSpacing: number;
    declare $maximumSpacing: number;

    // The source range need not contain the default optimum of 1. Copy all
    // three limits together so intermediate states never trigger validation.
    "flash.text.engine:SpaceJustifier::cloneSpacing"(source: SpaceJustifierNatives): void {
      this.$minimumSpacing = source.$minimumSpacing;
      this.$optimumSpacing = source.$optimumSpacing;
      this.$maximumSpacing = source.$maximumSpacing;
    }

    get letterSpacing(): boolean {
      return this.$letterSpacing ?? false;
    }

    set letterSpacing(value: boolean) {
      this.$letterSpacing = value;
    }

    get minimumSpacing(): number {
      return this.$minimumSpacing ?? 0.5;
    }

    set minimumSpacing(value: number) {
      if (value < 0 || value > (this.$optimumSpacing ?? 1)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$minimumSpacing = value;
    }

    get optimumSpacing(): number {
      return this.$optimumSpacing ?? 1;
    }

    set optimumSpacing(value: number) {
      if (value < (this.$minimumSpacing ?? 0.5) || value > (this.$maximumSpacing ?? 1.5)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$optimumSpacing = value;
    }

    get maximumSpacing(): number {
      return this.$maximumSpacing ?? 1.5;
    }

    set maximumSpacing(value: number) {
      if (value < (this.$optimumSpacing ?? 1)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      this.$maximumSpacing = value;
    }
  }

  class EastAsianJustifierNatives {
    declare $style: string;
    declare $trailingSpaces: boolean;

    get justificationStyle(): string {
      return this.$style ?? "pushInKinsoku";
    }

    set justificationStyle(value: string | null) {
      this.$style = engineString(s, "justificationStyle", value, styles);
    }

    get composeTrailingIdeographicSpaces(): boolean {
      return this.$trailingSpaces ?? false;
    }

    set composeTrailingIdeographicSpaces(value: boolean) {
      this.$trailingSpaces = value;
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::TextJustifier", TextJustifierNatives);
  avm2.registerNativeClass(natives, "flash.text.engine::SpaceJustifier", SpaceJustifierNatives);
  avm2.registerNativeClass(
    natives,
    "flash.text.engine::EastAsianJustifier",
    EastAsianJustifierNatives,
  );
  return natives;
}

// A line can fit at the minimum spacing yet report its width at the
// optimum. Only after wrapping is it known which spaces hang off the end.
export class SpaceLayout {
  private readonly indices: number[] = [];
  private readonly widths: number[] = [];
  private first = 0;
  private size = 0;
  private readonly minimum: number;
  private readonly optimum: number;
  private readonly maximum: number;
  shrink = 0;
  splitWords = false;

  constructor(private readonly justifier: avm2.AsObject) {
    this.minimum = Number.isFinite(justifier.$minimumSpacing) ? justifier.$minimumSpacing : 0.5;
    this.optimum = Number.isFinite(justifier.$optimumSpacing) ? justifier.$optimumSpacing : 1;
    this.maximum = Number.isFinite(justifier.$maximumSpacing) ? justifier.$maximumSpacing : 1.5;
    this.splitWords = this.optimum !== 1;
  }

  tab(first: number): void {
    this.first = first;
    this.shrink = this.indices.length = this.widths.length = 0;
  }

  space(index: number, advance: number, size: number): number {
    const width = Number.isFinite(advance) ? Math.max(0, advance) : 0;
    const adjusted = width * this.optimum;
    if (!Number.isFinite(adjusted)) {
      return width;
    }

    this.indices.push(index);
    this.widths.push(width);
    this.size = size;
    if (this.justifier.$lineJustification !== "unjustified") {
      this.shrink += width * (this.optimum - this.minimum);
    }

    return adjusted;
  }

  apply(line: ComposedLine, last: boolean, hard: boolean): void {
    const mode = this.justifier.$lineJustification;
    const edges = line.edges;

    // AIR leaves trailing spaces at the font's advance, even with a
    // different optimum. Disregard any spaces lost in a soft wrap.
    let end = line.count - (hard ? 1 : 0);
    let spaces = this.indices.length;
    while (spaces && this.indices[spaces - 1] >= end) {
      spaces--;
    }

    // Ideographic spaces hang too, without taking part in justification.
    while (end > this.first) {
      const space = spaces > 0 && this.indices[spaces - 1] === end - 1;
      if (edges[end] <= line.width && !(space && this.optimum === 0)) {
        break;
      }

      if (space) {
        spaces--;
      }

      end--;
    }

    let trailing = 0;
    let next = spaces;
    for (let i = end; i < line.count; i++) {
      if (this.indices[next] === i) {
        trailing += this.widths[next++] * (1 - this.optimum);
      }

      edges[i + 1] += trailing;
    }

    const extra = line.specified - line.width;
    if (
      !Number.isFinite(extra) ||
      !extra ||
      mode === "unjustified" ||
      (extra < 0 && (line.specified < 0 || (line.emergency && line.count === 1))) ||
      (extra > 0 &&
        mode !== "allIncludingLast" &&
        (last || (hard && mode === "allButMandatoryBreak")))
    ) {
      return;
    }

    let total = 0;
    for (let i = 0; i < spaces; i++) {
      total += this.widths[i];
    }

    const gaps = end - this.first - 1;
    if (gaps < 1 && (extra > 0 || !total)) {
      return;
    }

    // With no spaces AIR spreads the letters. Otherwise it only does
    // so by request and after the spaces reach their maximum.
    let gap = 0;
    if (!total) {
      gap = extra / gaps;
    } else if (extra > 0 && this.justifier.$letterSpacing) {
      const remaining = extra - total * (this.maximum - this.optimum);
      gap = Math.min(2 * this.size, Math.max(0, remaining / gaps));
    }

    if (gap) {
      line.spacing = { first: this.first, end, half: gap / 2 };
    }

    const grow = total ? (extra - gap * gaps) / total : 0;
    this.splitWords ||= grow !== 0;
    let shift = 0;
    let space = 0;
    for (let i = this.first; i < end; i++) {
      if (space < spaces && this.indices[space] === i) {
        shift += this.widths[space++] * grow;
      }

      // Each cluster owns half the gap on either side.
      edges[i + 1] += shift + gap * Math.min(gaps, i - this.first + 0.5);
    }

    for (let i = end + 1; i <= line.count; i++) {
      edges[i] += extra;
    }

    line.unjustified = line.width;
    line.width = edges[end] = line.specified;
  }
}
