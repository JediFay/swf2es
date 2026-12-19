// A field's text laid out as Flash lays it out (docs/architecture/text.md,
// "Text"): lines, and each character's place on them, in twips, which the
// metrics, the line and character queries, autoSize and the renderer all
// read. adl sets the rules, with fonts of rectangles from the tests' SWF
// writer.
// Word-break classes after Ruffle's html/line_wrapping.rs and wstr/src/utils.rs
// (https://github.com/ruffle-rs/ruffle), MIT OR Apache-2.0,
// Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { type Font, type Glyph, glyphOf } from "@swf2es/format";
import { deviceMetrics, type FontSet } from "./fonts.js";
import type { CharFormat } from "./text.js";

export const TWIPS = 20;
/** The gutter: 2 pixels between the field's edge and its text, each side. */
export const GUTTER = 2 * TWIPS;
const BULLET = 36 * TWIPS;

/** A character laid out: where it starts on its line and how far it advances, in twips. */
export interface LaidChar {
  index: number;
  x: number;
  /**
   * Where advanced text's pen stood as it started the character, in
   * fractions of a twip, which Saffron draws it at (scene/advanced.ts);
   * x is that truncated, where its boundaries start.
   */
  at: number;
  advance: number;
  /** Its pair's kerning, which shortens its advance and, drawn, moves it: its boundaries stay where they were. */
  kern: number;
  /** Its embedded font and glyph; null for a device font's character, or one the font lacks. */
  font: Font | null;
  glyph: Glyph | null;
  /** Whether the font can show this character. Newlines and missing glyphs are skipped. */
  shown: boolean;
  format: CharFormat;
}

export interface Line {
  /** Its characters, [start, end) of the text, a newline that ends it included. */
  start: number;
  end: number;
  /** Its left and top in the field, gutter, margins, indent and alignment in, and its width. */
  x: number;
  y: number;
  width: number;
  ascent: number;
  descent: number;
  leading: number;
  chars: LaidChar[];
}

export interface TextLayout {
  lines: Line[];
  /** textWidth and textHeight, in twips. */
  width: number;
  height: number;
}

/** What a field gives its layout. */
export interface LayoutField {
  /** SWF 8 changed which trailing spaces count towards an aligned line. */
  swfVersion?: number;
  text: string;
  formats: readonly CharFormat[];
  defaultFormat: CharFormat;
  /** The field's width, in pixels. */
  width: number;
  wordWrap: boolean;
  embedFonts: boolean;
  fonts: FontSet | null;
  /** Whether its type is "input": the empty line a final newline leaves then counts in its height. */
  input: boolean;
  /** "advanced" lays an embedded font's text out with its pen in fractions of a twip; "normal" by default. */
  antiAliasType?: string;
}

/** A character's measure in its format: its font and glyph, its advance and the line height it asks, in twips. */
interface Measure {
  font: Font | null;
  glyph: Glyph | null;
  advance: number;
  /** The pen advance in twips (untruncated for advanced text), or a tab's grid interval. */
  pen: number;
  /** Whether it starts a run of another font, size, style or spacing, where the pen is truncated. */
  run: boolean;
  kern: number;
  ascent: number;
  descent: number;
  shown: boolean;
}

/** Font units, or pixels for `em` 1, to twips at `size`, truncated as Flash does. */
function twips(units: number, size: number, em: number): number {
  return Math.trunc((units * size * TWIPS) / em);
}

/** A whole-pixel size, as a TextFormat keeps it; 0 for none. */
function sizeOf(format: CharFormat): number {
  return Math.max(0, format.size);
}

/** The line height a format asks, with no character: its font's ascent and descent. */
function heightOf(field: LayoutField, format: CharFormat): { ascent: number; descent: number } {
  const size = sizeOf(format);
  if (field.embedFonts) {
    const font = field.fonts?.find(format.font, format.bold, format.italic) ?? null;
    return font?.layout
      ? { ascent: twips(font.ascent, size, font.em), descent: twips(font.descent, size, font.em) }
      : { ascent: 0, descent: 0 };
  }

  // Flash measures a nonpositive device font at one pixel.
  const deviceSize = Math.max(1, size);
  const m = deviceMetrics(
    format.font,
    deviceSize,
    format.bold,
    format.italic,
    field.fonts?.deviceFonts,
  );
  return { ascent: Math.trunc(m.ascent * TWIPS), descent: Math.trunc(m.descent * TWIPS) };
}

function measure(field: LayoutField, code: number, format: CharFormat, previous: number): Measure {
  const size = sizeOf(format);
  // A TextFormat keeps a spacing of NaN or Infinity as given; laid out, it is none.
  const spacing = Math.trunc(format.letterSpacing * TWIPS) || 0;
  if (field.embedFonts) {
    const font = field.fonts?.find(format.font, format.bold, format.italic) ?? null;
    if (!font?.layout) {
      return {
        font,
        glyph: null,
        advance: 0,
        pen: 0,
        run: false,
        kern: 0,
        ascent: 0,
        descent: 0,
        shown: false,
      };
    }

    const ascent = twips(font.ascent, size, font.em);
    const descent = twips(font.descent, size, font.em);
    const glyph = glyphOf(font, code);
    if (!glyph) {
      return {
        font,
        glyph: null,
        advance: 0,
        pen: 0,
        run: false,
        kern: 0,
        ascent,
        descent,
        shown: false,
      };
    }

    // A pair's kerning shortens the second character, as adl has it where
    // the pair ends the text. Before another character, adl's boundaries
    // give it to the first instead in normal text, and in advanced text
    // only some of the time: the player keeps to the rule at the end.
    const pair = format.kerning && previous >= 0 ? font.kerning.get((previous << 16) | code) : 0;
    const kern = pair ? twips(pair, size, font.em) : 0;
    // Kerned, the advance and the pair's adjustment are summed in the font's
    // units and truncated once: 230 − 77 units at 11 pixels is 32 twips, not 49 − 16.
    const advance = twips(glyph.advance + (pair || 0), size, font.em) + spacing;
    // Advanced text keeps its pen in fractions of a twip, and only where a
    // character lands is truncated, as adl lays it out: 230 units of a
    // 1024 em at 10 pixels move it 44.92 twips, and eight of them land at
    // 0, 44, 89, 134 and on to 359, not at multiples of 44. Fitting to the
    // pixel grid ("pixel") moves advances only by the font's alignment
    // zones, which the player does not read yet: it is laid out as "none".
    const pen =
      field.antiAliasType === "advanced"
        ? ((glyph.advance + (pair || 0)) * size * TWIPS) / font.em + spacing
        : advance;
    return { font, glyph, advance, pen, run: false, kern, ascent, descent, shown: true };
  }

  const m = deviceMetrics(format.font, size, format.bold, format.italic, field.fonts?.deviceFonts);
  const advance = twips(m.advance(String.fromCharCode(code)), size, size) + spacing;
  return {
    font: null,
    glyph: null,
    advance,
    pen: advance,
    run: false,
    kern: 0,
    ascent: twips(m.ascent, size, size),
    descent: twips(m.descent, size, size),
    shown: true,
  };
}

/** In an unsorted list Flash takes the first stop past the pen. Only record highs can be reached. */
function tabStops(format: CharFormat): number[] {
  const stops: number[] = [];
  const margin = Math.trunc(format.leftMargin * TWIPS) + GUTTER;
  for (const value of format.tabStops) {
    // Flash stores the absolute stop as signed 32-bit twips.
    const stop = (margin + value * TWIPS) | 0;
    if (Number.isFinite(value) && (stops.length === 0 || stop > stops[stops.length - 1])) {
      stops.push(stop);
    }
  }

  return stops;
}

/** The next tab in field twips, before centering or right alignment. */
function nextTab(x: number, step: number, stops: number[] | null): number {
  if (stops === null) {
    return step > 0 ? Math.trunc((x + step) / step) * step : x;
  }

  let lo = 0;
  let hi = stops.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (stops[mid] <= x) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  return stops[lo] ?? x;
}

/**
 * The field's text in lines: broken at each newline, and with word wrap
 * before a word that does not fit without its trailing spaces (one that
 * ends at the room's edge fits), or between the characters of a
 * word longer than the line.
 */
export function layoutText(field: LayoutField): TextLayout {
  const { text, formats } = field;
  const lines: Line[] = [];
  let y = GUTTER;
  let start = 0;
  do {
    let end = text.indexOf("\r", start);
    const newline = end >= 0;
    end = newline ? end : text.length;
    const format = formats[start] ?? field.defaultFormat;
    const measures: Measure[] = [];
    let stops: number[] | null = null;
    for (let i = start; i < end; i++) {
      const glyphs = measures[i - start - 1];
      const previous = i > start && glyphs?.shown ? text.charCodeAt(i - 1) : -1;
      const code = text.charCodeAt(i);
      const m = measure(field, code, formats[i], previous);
      if (code === 9) {
        m.glyph = null;
        if (format.tabStops.length > 0) {
          stops ??= tabStops(format);
        } else if (field.embedFonts) {
          // Four half-heights, each truncated to twips before multiplying.
          m.pen = 4 * Math.trunc((m.ascent + m.descent) / 2);
        } else {
          const f = formats[i];
          const metrics = deviceMetrics(
            f.font,
            sizeOf(f),
            f.bold,
            f.italic,
            field.fonts?.deviceFonts,
          );
          m.pen = 4 * Math.round(metrics.averageWidth) * TWIPS;
        }
      }

      m.run = i > start && newRun(formats[i - 1], formats[i]);
      measures.push(m);
    }

    // The paragraph's lines: [from, to) of its characters each.
    // A bullet's paragraph is set in 36 pixels, as adl sets it.
    const bullet = format.bullet ? BULLET : 0;
    // Taken in int's arithmetic, as Flash's: a field as wide as int's least, which a width past
    // int's range sets, has room for any line (adl).
    const room =
      (Math.trunc(field.width * TWIPS) -
        2 * GUTTER -
        bullet -
        Math.trunc((format.leftMargin + format.rightMargin + format.blockIndent) * TWIPS)) |
      0;
    // A negative indent, a hanging one, moves the first line left, as far
    // as the gutter, and gives it no more room, as adl lays it out.
    const indent = Math.trunc(format.indent * TWIPS);
    const firstRoom = room - Math.max(0, indent);
    const margin = Math.trunc((format.leftMargin + format.blockIndent) * TWIPS);
    const breaks: [number, number][] = [];
    const left = GUTTER + bullet + margin;
    const firstLeft = GUTTER + bullet + Math.max(0, margin + indent);
    const trimSpaces =
      (field.swfVersion ?? 8) >= 8 &&
      (format.align === "center" || format.align === "right" || format.align === "justify");
    let from = 0;
    while (from < measures.length || breaks.length === 0) {
      let to = measures.length;
      if (field.wordWrap) {
        const first = breaks.length === 0;
        to = wrap(
          text,
          start,
          measures,
          from,
          first ? firstRoom : room,
          first ? firstLeft : left,
          stops,
          (field.swfVersion ?? 8) < 8,
        );
      }

      breaks.push([from, to]);
      from = to;
      if (from >= measures.length) {
        break;
      }
    }

    for (const [k, [a, b]] of breaks.entries()) {
      const origin = k === 0 ? firstLeft : left;
      const chars: LaidChar[] = [];
      let x = 0;
      let pen = 0;
      let ascent = 0;
      let descent = 0;
      for (let i = a; i < b; i++) {
        const m = measures[i];
        // A run of another size starts where the last one's text landed, as
        // adl lays advanced text out: 10, 13 and 17 pixels in one line.
        const at = m.run ? x : pen;
        const tab = text.charCodeAt(start + i) === 9;
        pen = tab ? nextTab(origin + x, m.pen, stops) - origin : at + m.pen;
        // A pen a negative spacing took left of 0 lands at 0, not -0.
        const next = Math.trunc(pen) || 0;
        chars.push({
          index: start + i,
          x,
          at,
          advance: next - x,
          kern: m.kern,
          font: m.font,
          glyph: m.glyph,
          shown: tab ? next > x : m.shown,
          format: formats[start + i],
        });
        x = next;
        ascent = Math.max(ascent, m.ascent);
        descent = Math.max(descent, m.descent);
      }

      if (a === b) {
        ({ ascent, descent } = heightOf(field, formats[start + a] ?? format));
      }

      const last = k === breaks.length - 1;
      const lineEnd = last && newline ? end + 1 : start + b;
      if (last && newline) {
        // A hard break carries a format of its own. Flash includes its font
        // in this line's height even though the break advances no glyph.
        const endFormat = formats[end];
        if (b > a && endFormat !== formats[end - 1]) {
          const metrics = heightOf(field, endFormat);
          ascent = Math.max(ascent, metrics.ascent);
          descent = Math.max(descent, metrics.descent);
        }

        chars.push({
          index: end,
          x,
          at: x,
          advance: 0,
          kern: 0,
          font: null,
          glyph: null,
          shown: false,
          format: formats[end],
        });
      }

      const lineRoom = k === 0 ? firstRoom : room;
      // From SWF 8 the measured width leaves out trailing spaces and
      // uses the original advances, even where justification widens them.
      if (trimSpaces) {
        let i = b;
        while (i > a) {
          const code = text.charCodeAt(start + i - 1);
          if (code !== 32 && code !== 160) {
            break;
          }

          i--;
        }

        if (i < b) {
          x = chars[i - a].x;
        }
      }

      if (format.align === "justify" && !last) {
        justify(text, chars, lineRoom);
      }

      const space = lineRoom - x;
      // Centred in the room left; right-aligned, one twip further left, as adl places it.
      const align =
        format.align === "center"
          ? Math.trunc(space / 2)
          : format.align === "right"
            ? space - 1
            : 0;
      const lineX = origin + Math.max(0, align);
      for (const c of chars) {
        c.x += lineX;
        c.at += lineX;
      }

      const leading = Math.trunc(format.leading * TWIPS);
      lines.push({
        start: start + a,
        end: lineEnd,
        x: lineX,
        y,
        width: x,
        ascent,
        descent,
        leading,
        chars,
      });
      y += ascent + descent + leading;
    }

    start = end + 1;
    if (!newline) {
      break;
    }

    // A newline at the end leaves an empty line after it.
    if (start === text.length) {
      const f = formats[end] ?? field.defaultFormat;
      const { ascent, descent } = heightOf(field, f);
      lines.push({
        start,
        end: start,
        x:
          GUTTER +
          Math.max(
            0,
            Math.trunc((f.leftMargin + f.blockIndent) * TWIPS) + Math.trunc(f.indent * TWIPS),
          ),
        y,
        width: 0,
        ascent,
        descent,
        leading: Math.trunc(f.leading * TWIPS),
        chars: [],
      });
      break;
    }
  } while (start <= text.length);

  return { lines, width: textWidth(lines), height: textHeight(text, lines, field.input) };
}

/** Place a justified line, widening inner spaces without changing its measured width. */
function justify(text: string, chars: LaidChar[], room: number): void {
  let end = chars.length;
  while (end > 0 && text[chars[end - 1].index] === " ") {
    end--;
  }

  let width = 0;
  let spaces = 0;
  for (let i = 0; i < end; i++) {
    width += chars[i].advance;
    if (text[chars[i].index] === " ") {
      spaces++;
    }
  }

  if (spaces > 0 && room > width) {
    const extra = Math.trunc((room - width) / spaces);
    for (let i = 0; i < end; i++) {
      if (text[chars[i].index] === " ") {
        chars[i].advance += extra;
      }
    }
  }

  let x = 0;
  for (const c of chars) {
    c.x = x;
    c.at = x;
    x += c.advance;
  }
}

// These bind to the preceding or following character even in scripts that normally break
// between any two characters. AIR's line breaks include small kana and presentation forms.
const BOTH = "\u00a0\u0f0c\u2007\u2011\u202f\ufeff";
const OPENING = "([{（［｛〈《「⁅『【〖〚﴾﹙〝︻﹁﹃︵༺༼᚛〈〔〘︷︹︽︿﹛﹝｢‚„⁽₍" + BOTH;
const CLOSING =
  ")]}）］｝〉》?!;:,.」⁆』】〕〙﹞﴿﹚？！；：，．、。〜︺﹀﹂﹄︶〟" +
  "։‼⁄⁾₎๚๛༻༽᚜។៖ៗ៘៙៚〉々〗〛〞ぁぃぅぇぉっゃゅょゎ゛゜ゝゞァィゥェォッャュョヮヵヶ・ヽ︸︼︾﹐﹒﹔﹕﹖﹗﹜｡｣､･ｧｨｩｪｫｬ" +
  BOTH;

function looseBreak(code: number): boolean {
  return code >= 0x2300 || (code >= 0x600 && code < 0x1e00) || (code >= 0x500 && code < 0x530);
}

/** The end, exclusive, of a wrapped line from `from` with `room` twips. */
function wrap(
  text: string,
  start: number,
  measures: Measure[],
  from: number,
  room: number,
  origin: number,
  stops: number[] | null,
  legacy: boolean,
): number {
  let width = 0;
  let i = from;
  while (i < measures.length) {
    // The next word, measured only until it runs past the room: a word
    // longer than many lines is not measured again for each of them.
    let wordEnd = i;
    let wordWidth = width;
    let fitOffset = 0;
    let previous = 0;
    while (wordEnd < measures.length) {
      const index = start + wordEnd;
      const code = text.charCodeAt(index);
      if (wordEnd > i) {
        if (code === 32 && !(looseBreak(previous) && OPENING.includes(text[index - 1]))) {
          break;
        }

        if (looseBreak(previous) || looseBreak(code)) {
          if (
            !(previous >= 0xd800 && previous <= 0xdbff && code >= 0xdc00 && code <= 0xdfff) &&
            !OPENING.includes(text[index - 1]) &&
            !CLOSING.includes(text[index])
          ) {
            break;
          }
        } else if (previous === 32 || previous === 45 || (legacy && code === 45)) {
          break;
        }
      }

      previous = code;
      const m = measures[wordEnd];
      if (code === 9) {
        const at = Math.trunc(wordWidth);
        wordWidth = nextTab(origin + at, m.pen, stops) - origin;
        if (i !== from) {
          // Flash measures a word from its own start to decide if it fits,
          // then places its tabs relative to the line when laying it out.
          const local = at + fitOffset - width;
          fitOffset = width + nextTab(origin + local, m.pen, stops) - origin - wordWidth;
        }
      } else {
        wordWidth = (m.run ? Math.trunc(wordWidth) : wordWidth) + m.pen;
      }

      if (Math.trunc(wordWidth + fitOffset) > room) {
        // Trailing spaces stay with the line, including NBSP. Inside a word NBSP binds.
        let end = i > from ? i : Math.max(wordEnd, from + 1);
        while (end < measures.length) {
          const trailing = text.charCodeAt(start + end);
          if (trailing !== 32 && trailing !== 160) {
            break;
          }

          end++;
        }

        return end;
      }

      wordEnd++;
    }

    width = wordWidth;
    i = wordEnd;
    while (i < measures.length && text[start + i] === " ") {
      const m = measures[i];
      width = (m.run ? Math.trunc(width) : width) + m.pen;
      i++;
    }
  }

  return measures.length;
}

/** Whether `b` lays out in another run from `a`: another font, size, style or spacing. */
function newRun(a: CharFormat, b: CharFormat): boolean {
  return (
    a !== b &&
    (a.font !== b.font ||
      a.size !== b.size ||
      a.bold !== b.bold ||
      a.italic !== b.italic ||
      a.letterSpacing !== b.letterSpacing)
  );
}

function textWidth(lines: Line[]): number {
  let width = 0;
  for (const line of lines) {
    width = Math.max(width, line.width);
  }

  return width;
}

/**
 * The lines' heights, leading and all, but for the last one's leading
 * where there are two lines or more, as adl counts them; an empty field
 * counts one line only for input, and the empty line a final newline leaves counts only
 * in an input field, where the caret can stand on it.
 */
function textHeight(text: string, lines: Line[], input: boolean): number {
  if (text.length === 0 && !input) {
    return 0;
  }

  const count = lines.length - (text.endsWith("\r") && !input ? 1 : 0);
  let height = 0;
  for (let i = 0; i < count; i++) {
    const line = lines[i];
    height += line.ascent + line.descent + line.leading;
  }

  return count > 1 ? height - lines[count - 1].leading : height;
}

/** The line a character is on: the last one starting at or before it. */
export function lineOf(layout: TextLayout, index: number): number {
  let lo = 0;
  let hi = layout.lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.lines[mid].start <= index) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return lo;
}

/** The lines of a field's layout that fit its height from line `first`: one at least. */
export function shownLines(field: { layout: TextLayout; height: number }, first: number): number {
  const lines = field.layout.lines;
  const room = roomV(field);
  let n = 0;
  let used = 0;
  for (let i = first; i < lines.length; i++) {
    used += lines[i].ascent + lines[i].descent;
    if (n > 0 && used > room) {
      break;
    }

    used += lines[i].leading;
    n++;
  }

  return Math.max(1, n);
}

/**
 * The room for text across a field, inside its gutters, in twips; none where it is narrower.
 * Taken in int's arithmetic, as the paragraphs' room.
 */
export function roomH(field: { width: number }): number {
  return Math.max(0, (Math.round(field.width * TWIPS) - 2 * GUTTER) | 0);
}

/**
 * The room for lines down a field, inside its gutters, in twips: in int's arithmetic, so that
 * a field as tall as int's least, which a height past int's range sets, shows every line (adl).
 */
function roomV(field: { height: number }): number {
  return (field.height * TWIPS - 2 * GUTTER) | 0;
}

/**
 * How far a field's text scrolls sideways, in twips: the furthest a line
 * reaches past the room inside the gutters, its margin, block indent,
 * indent and alignment in but not the right margin, and an input field's
 * a quarter of the room further, the step its caret scrolls it by (adl;
 * the corpus's `edittext_max_scroll_h_basic`). None for a field that wraps.
 */
export function maxScrollH(field: {
  layout: TextLayout;
  width: number;
  wordWrap: boolean;
  type: string;
}): number {
  if (field.wordWrap) {
    return 0;
  }

  let reach = 0;
  for (const line of field.layout.lines) {
    reach = Math.max(reach, Math.max(0, line.x - GUTTER) + line.width);
  }

  const room = roomH(field);
  const over = reach - room + (field.type === "input" ? Math.floor(room / 4) : 0);
  return Math.max(0, over);
}

/**
 * The last first line a scroll can show: the first whose top is no further
 * above the text's bottom, textHeight down, than the field's height inside
 * its gutters. The empty line a final newline leaves in a field other than
 * an input one counts nothing in textHeight, so a field scrolls to it only
 * where no line fits (adl; the corpus's `edittext_max_scroll_v_basic`).
 */
export function maxScrollV(field: { layout: TextLayout; height: number }): number {
  const lines = field.layout.lines;
  if (lines.length === 0) {
    return 1;
  }

  const room = roomV(field);
  const top = lines[0].y + field.layout.height - room;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].y >= top) {
      return i + 1;
    }
  }

  return lines.length;
}
