// Flash treats each space and each ideograph as a word. Alphabetic and
// numeric runs can include punctuation depending on both its neighbours.
import type { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { contentLength, hasMirrors } from "./ContentElement.js";
import { type ComposedLine, Cursor, extendsAtom, includesGraphic } from "./compose.js";

const OTHER = 0;
const LETTER = 1;
const NUMBER = 2;
const KANA = 3;
const CONNECTOR = 4;
const MID_LETTER = 5;
const MID_NUMBER = 6;
const MID_BOTH = 7;
const individual = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Thai}]/u;
const kana = /[\p{Script=Katakana}\u30fc]/u;
const letter = /\p{Letter}/u;
const digit = /\p{Nd}/u;

function kind(code: number): number {
  if ((code | 32) >= 97 && (code | 32) <= 122) {
    return LETTER;
  }

  if (code >= 48 && code <= 57) {
    return NUMBER;
  }

  switch (code) {
    case 95:
      return CONNECTOR;
    case 39:
    case 46:
    case 0x2018:
    case 0x2019:
      return MID_BOTH;
    case 58:
    case 0xb7:
      return MID_LETTER;
    case 44:
    case 59:
    case 0x66c:
      return MID_NUMBER;
  }

  if (code < 128) {
    return OTHER;
  }

  const char = String.fromCodePoint(code);
  if (individual.test(char)) {
    return OTHER;
  }

  if (kana.test(char)) {
    return KANA;
  }

  if (letter.test(char)) {
    return LETTER;
  }

  return digit.test(char) ? NUMBER : OTHER;
}

// Only spans longer than one UTF-16 unit need storage. The next and
// previous boundary are otherwise just one unit away.
function span(spans: number[], start: number, end: number): void {
  if (end > start + 1) {
    spans.push(start, end);
  }
}

function edge(spans: number[], at: number, previous: boolean): number {
  const pos = previous ? at - 1 : at;
  let lo = 0;
  let hi = spans.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pos < spans[mid * 2]) {
      hi = mid;
    } else if (pos >= spans[mid * 2 + 1]) {
      lo = mid + 1;
    } else {
      return spans[mid * 2 + (previous ? 0 : 1)];
    }
  }

  return previous ? at - 1 : at + 1;
}

class Words {
  readonly spans: number[] = [];
  private start = -1;
  private left = OTHER;
  private pending = -1;

  push(code: number, at: number): void {
    if (code === 0xad && this.start >= 0) {
      return;
    }

    const right = kind(code);
    const left = this.left;
    if (this.pending >= 0) {
      if (left !== right) {
        span(this.spans, this.start, this.pending);
        this.start = at;
      }

      this.pending = -1;
    } else if (
      (left === LETTER && (right === MID_LETTER || right === MID_BOTH)) ||
      (left === NUMBER && (right === MID_NUMBER || right === MID_BOTH))
    ) {
      this.pending = at;
      return;
    } else if (
      left === OTHER ||
      right === OTHER ||
      right > CONNECTOR ||
      (left !== CONNECTOR && right !== CONNECTOR && (left === KANA) !== (right === KANA))
    ) {
      this.finish(at);
      this.start = at;
    }

    this.left = right > CONNECTOR ? OTHER : right;
  }

  finish(end: number): void {
    if (this.start >= 0) {
      span(this.spans, this.start, this.pending >= 0 ? this.pending : end);
    }

    this.left = OTHER;
    this.start = this.pending = -1;
  }
}

class Boundaries {
  readonly atoms: number[] = [];
  readonly words = new Words();
  begin = -1;
  end = 0;
  line: avm2.Value;
  private atom = -1;
  private last = -1;

  add(text: string, base: number, composed: number): void {
    for (let i = 0; i < text.length; ) {
      const code = text.codePointAt(i) ?? 0;
      const at = base + i;
      if (this.atom < 0) {
        this.begin = at;
      } else if (code === 0x200b && at < composed) {
        // During layout AIR attaches a zero-width space to the prior
        // block atom. A table queried before layout stays as it was.
        this.last = code;
        i++;
        continue;
      } else if (!extendsAtom(this.last, code)) {
        span(this.atoms, this.atom, at);
      } else {
        this.last = code;
        i += code > 0xffff ? 2 : 1;
        continue;
      }

      if (this.last === 0x200b) {
        this.words.finish(at);
      }

      this.atom = at;
      this.words.push(code, at);
      this.last = code;
      i += code > 0xffff ? 2 : 1;
    }

    this.end = base + text.length;
  }

  finish(): void {
    span(this.atoms, this.atom, this.end);
    this.words.finish(this.end);
  }
}

function scan(s: Scripting, block: avm2.AsObject, length: number): Boundaries | null {
  const root = block.$content;
  block.$hasMirrors ??= hasMirrors(s, root);
  const result = new Boundaries();
  const cursor = root.$elements ? new Cursor(root, block) : null;
  let at = 0;
  let scanned = 0;
  while (at < length) {
    const child = cursor ? cursor.seek(at) : root;
    if (cursor?.exhausted) {
      throw s.rt.error("Error", 1502);
    }

    if (!child || (!cursor && !child.$contentText && !includesGraphic(block, root))) {
      break;
    }

    const text = child.$contentText ?? "\ufdef";
    if (!child.$contentFormat?.$elementFormat) {
      return null;
    }

    // A small tree of shared views can represent billions of visible
    // characters. Bound work on those views, excluding skipped gaps.
    scanned += text.length;
    if (cursor && root.$groupLength === undefined && scanned > 4000000) {
      throw s.rt.error("Error", 1502);
    }

    result.add(text, cursor?.position ?? 0, block.$composedThrough ?? 0);
    at = result.end;
    if (cursor) {
      cursor.position = at;
    }
  }

  result.finish();
  return result;
}

export function reportUnformatted(s: Scripting): void {
  if (s.rt.debugger) {
    const error = s.rt.error("Error", 2175);
    s.rt.print(s.rt.callProperty(error, s.rt.publicName("getStackTrace")));
  }
}

export function boundary(
  s: Scripting,
  block: avm2.AsObject,
  at: number,
  word: boolean,
  previous: boolean,
): number {
  const root = block.$content;
  const length = root ? contentLength(root) : 0;
  if (at < 0 || at >= length) {
    throw s.rt.error("RangeError", 2006);
  }

  // Keep the last hit for successive key presses. A splice clears the
  // hint, so release never leaves a detached line rooted in the cache.
  let line = block.$boundaries?.line ?? block.$firstLine;
  while (line?.$previous && at < line.$line.starts[0]) {
    line = line.$previous;
  }

  while (line?.$next && at >= line.$line.starts[0] + line.$rawLength) {
    line = line.$next;
  }

  if (line && line.$validity !== "valid") {
    throw s.rt.error("Error", 2160);
  }

  const index: Boundaries | null = block.$boundaries ?? scan(s, block, length);
  if (!index) {
    reportUnformatted(s);
    return -1;
  }

  if (!root.$elements || root.$groupLength !== undefined) {
    index.line = line;
    block.$boundaries = index;
  }

  const pos = previous ? at - 1 : at;
  if (pos < index.begin || pos >= index.end) {
    throw s.rt.error("ArgumentError", 2006);
  }

  return edge(word ? index.words.spans : index.atoms, at, previous);
}

// The runs keep the text as composed even after editing or releasing the
// block. Derive the word table only for lines a script actually queries.
export function wordOnLeft(line: ComposedLine, atom: number): boolean {
  if (!line.words) {
    const words = new Words();
    if (line.earlier !== undefined) {
      words.push(line.earlier, line.starts[0] - 2);
    }

    if (line.before !== undefined) {
      words.push(line.before, line.starts[0] - 1);
    }

    let end = 0;
    for (const run of line.runs) {
      if (run.firstAtom > end) {
        words.finish(line.starts[end]);
      }

      end = run.firstAtom;
      const base = line.starts[end];
      while (end < line.count && line.starts[end] < base + run.text.length) {
        const at = line.starts[end++];
        words.push(run.text.codePointAt(at - base) ?? 0, at);
      }
    }

    if (line.after !== undefined && end === line.count) {
      words.push(line.after, line.end);
      words.finish(line.end + 1);
    } else {
      words.finish(line.starts[end]);
    }

    line.words = words.spans;
  }

  // For a right-to-left atom its visual left edge is the end of the
  // logical character range.
  const level = line.bidi?.levels[atom] ?? 0;
  const start = line.starts[atom + (level & 1)];
  return edge(line.words, start + 1, true) === start;
}
