// Horizontal Flash Text Engine composition. Character positions are UTF-16
// indices in the block. Each atom contributes one end index and one pen
// position, even for a surrogate pair or a CRLF.
import type { avm2 } from "@swf2es/runtime";
import type { LineDrawing } from "../../../../display/textline.js";
import type { DeviceFontProvider } from "../../../../text/device-fonts.js";
import type { DeviceItem } from "../../../../text/fonts.js";
import { deviceMetrics } from "../../../../text/fonts.js";
import { contentLength } from "./ContentElement.js";
import { type Direction, reorder } from "./direction.js";
import { baselinePosition, deviceFamily, faceMetrics } from "./metrics.js";
import { SpaceLayout } from "./TextJustifier.js";

type Element = avm2.AsObject;

type MirrorSpan = { element: Element; first: number; end: number };

type LineRun = DeviceItem & { firstAtom: number };

export class ComposedLine implements LineDrawing {
  runs: LineRun[] = [];
  words?: number[];
  mirrors?: MirrorSpan[];
  earlier?: number;
  before?: number;
  after?: number;
  readonly bounds = { xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
  readonly starts: number[];
  edges = [0];
  bidi?: Direction;
  rotation = "rotate0";
  // A tab or line break has no drawing run. Keep the extra information
  // needed by dump() only for these or otherwise exceptional formats.
  styles?: {
    first: number;
    end: number;
    family: string;
    size: number;
    bold: boolean;
    italic: boolean;
    shift: number;
    color: number;
    rotation: string;
    ascent: number;
  }[];

  graphics?: Map<number, { holder: Element; height: number }>;
  declare graphicOrder?: number[];
  hasTabs = false;
  ascent = 0;
  descent = 0;
  roman = 0;
  center = 0;
  totalAscent = 0;
  width = 0;
  unjustified?: number;
  spacing?: { first: number; end: number; half: number };
  specified: number;
  emergency = false;

  constructor(begin: number, width: number) {
    this.starts = [begin];
    this.specified = width;
  }

  inset(index: number, level?: number): number {
    const gap = this.spacing;
    if (!gap) {
      return 0;
    }

    // At an odd level the atom's left edge follows it in logical order.
    const edge = index + ((level ?? this.bidi?.levels[index] ?? 0) & 1);
    return edge > gap.first && edge < gap.end ? gap.half : 0;
  }

  logical(index: number): number {
    return this.bidi?.logical[index] ?? index;
  }

  visual(index: number): number {
    return this.bidi?.visual[index] ?? index;
  }

  get end(): number {
    return this.starts[this.starts.length - 1];
  }

  get count(): number {
    return this.starts.length - 1;
  }

  truncate(count: number, width: number): void {
    this.starts.length = this.edges.length = count + 1;
    this.width = width;
  }
}

/** Find the interval containing a character or pen position. */
export function interval(starts: number[], value: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  if (!(value >= starts[0] && value < starts[hi])) {
    return -1;
  }

  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= value) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return lo;
}

// AIR freezes whether a graphic occupies an atom until the block drops
// its creation data. The holder's contents, in contrast, stay live.
export function includesGraphic(block: Element, element: Element): boolean {
  const presence = block.$graphicPresence ?? new WeakMap<Element, boolean>();
  block.$graphicPresence = presence;
  let present = presence.get(element);
  if (present === undefined) {
    present = !!element.$holder?.$graphic;
    presence.set(element, present);
  }

  return present;
}

// Stream leaves twice, for measuring and for drawing. A length walk has
// already indexed ordinary groups. Detached views can share whole subtrees,
// including billions of positions occupied only by empty graphics. Remember
// their lengths for this composition alone and skip empty subtrees in bulk.
export class Cursor {
  private readonly parents: Element[] = [];
  private readonly views?: Map<Element, number>;
  private chains?: Map<Element, Element>;
  private group: Element;
  private collectMirrors = false;
  mirrorGroups?: Element[];
  private index = 0;
  private base = 0;
  private lastInk = -1;
  private work = 0;
  exhausted = false;
  position = 0;

  constructor(
    root: Element,
    private readonly block: Element,
  ) {
    this.group = root;
    if (root.$elements && root.$groupLength === undefined) {
      this.views = new Map();
    }
  }

  rewind(root: Element, collectMirrors = false): void {
    this.collectMirrors = collectMirrors;
    if (collectMirrors && root.$eventMirror) {
      this.mirrorGroups = [root];
    }

    this.group = root;
    this.parents.length = 0;
    this.index = this.base = this.position = this.work = 0;
    this.lastInk = -1;
    this.exhausted = false;
  }

  seek(target: number): Element {
    while (this.group.$elements) {
      // Bound the walk as well as the atom list for repeated deep views.
      if (this.views && ++this.work > 4000000) {
        this.exhausted = true;
        return null;
      }

      const group = this.group;
      const children = group.$elements;
      if (this.index === 0 && this.position < target && group.$groupLength !== undefined) {
        let hi = children.length;
        while (this.index + 1 < hi) {
          const mid = (this.index + hi) >>> 1;
          if (this.base + children[mid].$groupStart <= target) {
            this.index = mid;
          } else {
            hi = mid;
          }
        }

        this.position = this.base + children[this.index].$groupStart;
        if (this.position > this.base) {
          // A partial walk only proves the suffix empty. The same group
          // can appear again later, where its prefix must still be read.
          this.lastInk = this.base;
        }
      }

      if (this.index === children.length) {
        if (this.views) {
          // A negative length marks a view with no atoms at all.
          const size = this.position - this.base;
          this.views.set(group, this.lastInk < this.base ? -size : size);
        }

        if (!this.parents.length) {
          return null;
        }

        if (group.$eventMirror && this.mirrorGroups) {
          this.mirrorGroups.pop();
        }

        this.base = this.parents.pop();
        this.index = this.parents.pop();
        this.group = this.parents.pop();
        continue;
      }

      let child = children[this.index++];
      if (this.views && child.$elements?.length === 1) {
        // A shared subtree may be reached through thousands of nested
        // single-child groups. Cross each such chain once per composition.
        const head = child;
        while (child.$elements?.length === 1 && !child.$eventMirror) {
          child = this.chains?.get(child) ?? child.$elements[0];
        }

        if (head !== child) {
          this.chains ??= new Map();
          this.chains.set(head, child);
        }
      }

      if (child.$elements) {
        const size = this.views?.get(child) ?? child.$groupLength;
        if (size !== undefined && (size <= 0 || this.position + size <= target)) {
          if (size > 0) {
            this.lastInk = this.position;
          }

          this.position += Math.abs(size);
          continue;
        }

        if (child.$elements.length) {
          if (this.collectMirrors && child.$eventMirror) {
            this.mirrorGroups ??= [];
            this.mirrorGroups.push(child);
          }

          this.parents.push(group, this.index, this.base);
          this.group = child;
          this.base = this.position;
          this.index = 0;
        }

        continue;
      }

      const length = contentLength(child);
      if (
        !length ||
        (child.$traits.name === "flash.text.engine::GraphicElement" &&
          !includesGraphic(this.block, child))
      ) {
        this.position += length;
        continue;
      }

      this.lastInk = this.position;
      if (this.position + length > target) {
        return child;
      }

      this.position += length;
    }

    return null;
  }
}

// Group depth times leaf count can dwarf the actual text. In node,
// 65,536 regions and their rectangles retain about 16 MiB. Refuse a
// larger line before publishing it with an incomplete region vector.
const MAX_REGIONS = 65536;

function addMirrors(
  line: ComposedLine,
  groups: Element[] | undefined,
  child: Element,
  first: number,
  end: number,
): boolean {
  // Trailing spaces and hard breaks have atoms but no mirror area.
  if (line.bidi ? first >= line.bidi.mirrorEnd : line.edges[first] >= line.width) {
    return true;
  }

  line.mirrors ??= [];
  const regions = line.mirrors;
  if (regions.length + (groups?.length ?? 0) + (child.$eventMirror ? 1 : 0) > MAX_REGIONS) {
    return false;
  }

  if (groups) {
    for (let i = 0; i < groups.length; i++) {
      regions.push({ element: groups[i], first, end });
    }
  }

  if (child.$eventMirror) {
    regions.push({ element: child, first, end });
  }

  return true;
}

// AIR visits leaves in logical order. Within a leaf it emits one set
// of mirrors per contiguous visual piece, from left to right. Reorder
// once per leaf even if thousands of groups mirror the same atoms.
function visualMirrors(line: ComposedLine): boolean {
  const spans = line.mirrors;
  const bidi = line.bidi;
  if (!spans || !bidi) {
    return true;
  }

  // Zero marks unmirrored atoms, including the trailing whitespace
  // which may now sit on the left of the visible text.
  const owner = new Uint32Array(line.count);
  for (let i = 0; i < spans.length; i++) {
    const { first, end } = spans[i];
    if (!i || first !== spans[i - 1].first) {
      owner.fill(i + 1, first, Math.min(end, bidi.mirrorEnd));
    }
  }

  type Piece = { first: number; end: number; next?: Piece };
  const pieces: (Piece | undefined)[] = new Array(spans.length + 1);
  let count = 0;
  for (let end = line.count; end > 0; ) {
    let first = end - 1;
    const leaf = owner[bidi.logical[first]];
    while (first && owner[bidi.logical[first - 1]] === leaf) {
      first--;
    }

    if (leaf) {
      if (++count > MAX_REGIONS) {
        return false;
      }
      pieces[leaf] = { first, end, next: pieces[leaf] };
    }

    end = first;
  }

  const result: MirrorSpan[] = [];
  for (let i = 0; i < spans.length; i++) {
    for (let piece = pieces[i + 1]; piece; piece = piece.next) {
      for (let j = i; j < spans.length && spans[j].first === spans[i].first; j++) {
        if (result.length === MAX_REGIONS) {
          return false;
        }
        result.push({ element: spans[j].element, first: piece.first, end: piece.end });
      }
    }
  }

  line.mirrors = result.length ? result : undefined;
  return true;
}

/** REMOVED handlers can change the mirrors after layout. Walk just
 * the leaves that fit, keeping the positions already measured. */
export function refreshMirrors(block: Element, line: ComposedLine): boolean {
  line.mirrors = undefined;
  const root = block.$content;
  if (!root || !line.count) {
    return true;
  }

  if (!root.$elements) {
    return (
      !root.$eventMirror ||
      (addMirrors(line, undefined, root, 0, line.count) && visualMirrors(line))
    );
  }

  const cursor = new Cursor(root, block);
  cursor.rewind(root, true);
  let atom = 0;
  while (atom < line.count) {
    const child = cursor.seek(line.starts[atom]);
    if (!child) {
      return !cursor.exhausted && visualMirrors(line);
    }

    cursor.position += contentLength(child);
    const first = atom;
    while (atom < line.count && line.starts[atom] < cursor.position) {
      atom++;
    }

    const groups = cursor.mirrorGroups;
    if ((groups?.length || child.$eventMirror) && !addMirrors(line, groups, child, first, atom)) {
      return false;
    }
  }

  return visualMirrors(line);
}

const mark = /\p{Mark}/u;

export function extendsAtom(last: number, code: number): boolean {
  if (code < 0x300) {
    return last === 13 && code === 10;
  }

  return (
    code === 0x200c ||
    code === 0x200d ||
    (code >= 0x1f1e6 && code <= 0x1f1ff && last >= 0x1f1e6 && last <= 0x1f1ff) ||
    mark.test(String.fromCodePoint(code))
  );
}

function atomEnd(text: string, start: number, code: number): number {
  if (code === 13 && text.charCodeAt(start + 1) === 10) {
    return start + 2;
  }

  let end = start + (code > 0xffff ? 2 : 1);
  while (end < text.length && text.charCodeAt(end) >= 0x300) {
    const next = text.codePointAt(end) ?? 0;
    if (!extendsAtom(code, next)) {
      break;
    }

    end += next > 0xffff ? 2 : 1;
  }

  return end;
}

// Keep the field measured from its stop until a break or the next tab
// fixes its extent. During fitting, account for the shift without moving
// all the edges again for every atom.
class AlignedTab {
  private decimal?: number;
  private matched = 0;
  private prefix?: number[];
  breaks?: { count: number; width: number; anywhere: boolean }[];

  constructor(
    private readonly first: number,
    private readonly target: number,
    private readonly gap: number,
    private readonly center: boolean,
    readonly token: string,
  ) {}

  private extend(length: number, code: number, prefix: number[]): number {
    while (length && this.token.charCodeAt(length) !== code) {
      length = prefix[length - 1];
    }

    return this.token.charCodeAt(length) === code ? length + 1 : 0;
  }

  // A continuation extends the last atom without adding a new right edge.
  findDecimal(line: ComposedLine, text: string, i: number, end: number, right?: number): void {
    if (this.decimal !== undefined) {
      return;
    }

    if (this.token.length === 1) {
      if (right !== undefined && text.charCodeAt(i) === this.token.charCodeAt(0)) {
        this.decimal = (line.edges[line.count] + right) / 2;
      }

      return;
    }

    // Tokens can span leaves. Grow the KMP prefix table only as far
    // as the text actually matches, even for an enormous token.
    this.prefix ??= [0];
    const prefix = this.prefix;
    for (let j = i; j < end; j++) {
      this.matched = this.extend(this.matched, text.charCodeAt(j), prefix);
      if (this.matched > prefix.length) {
        const k = prefix.length;
        prefix.push(this.extend(prefix[k - 1], this.token.charCodeAt(k), prefix));
      }

      if (this.matched === this.token.length) {
        const start = line.end + j + 1 - i - this.matched;
        const atom =
          right !== undefined && start === line.end ? line.count : interval(line.starts, start);
        // A token may end inside an atom, but it must start at its boundary.
        if (atom >= 0 && line.starts[atom] === start) {
          this.decimal = (line.edges[atom] + (line.edges[atom + 1] ?? right)) / 2;
          return;
        }

        this.matched = prefix[this.matched - 1];
      }
    }
  }

  remember(count: number, width: number, anywhere: boolean): void {
    // Completing a token can move several earlier breaks past the limit.
    // Keep alternatives only while a prefix is still being matched.
    if (this.matched && this.decimal === undefined) {
      this.breaks ??= [];
      this.breaks.push({ count, width, anywhere });
      // Repeated partial matches can otherwise retain the entire line.
      if (this.breaks.length > 2 * this.matched) {
        this.breaks = this.breaks.slice(-this.matched);
      }
    } else if (this.breaks) {
      this.breaks.length = 0;
    }
  }

  shift(right: number): number {
    // A soft wrap can discard the atom containing the decimal token.
    const span = Math.min(right, this.decimal ?? right) - this.target;
    return Math.min(this.gap, this.center ? span / 2 : span);
  }

  align(line: ComposedLine, right: number): void {
    const shift = this.shift(right);
    for (let i = this.first; i <= line.count; i++) {
      line.edges[i] -= shift;
    }

    line.width -= shift;
  }
}

export type Composition =
  | ComposedLine
  | "complete"
  | "insufficientWidth"
  | "unformatted"
  | "tooManyRegions";

export function compose(
  block: Element,
  begin: number,
  width: number,
  offset: number,
  fit: boolean,
  provider?: DeviceFontProvider,
): Composition {
  const root = block.$content;
  const length = contentLength(root);
  if (begin >= length) {
    return "complete";
  }

  if (
    !root.$elements &&
    root.$traits.name === "flash.text.engine::GraphicElement" &&
    !includesGraphic(block, root)
  ) {
    return "complete";
  }

  const line = new ComposedLine(begin, width);
  const cursor = root.$elements ? new Cursor(root, block) : null;
  const justifier = block.$justifier;
  const spaces =
    justifier?.$traits.name === "flash.text.engine::SpaceJustifier" &&
    (justifier.$lineJustification !== "unjustified" || justifier.$optimumSpacing !== undefined)
      ? new SpaceLayout(justifier)
      : undefined;
  let stop = 0;
  let field: AlignedTab | undefined;
  let peeked: Element | undefined;
  let at = begin;
  let pen = 0;
  let wrap = 0;
  let wrapWidth = 0;
  let wrapAnywhere = false;
  let mandatory = false;
  let previousCode = -1;
  let possibleRtl = false;
  let continuations: Map<number, string> | undefined;
  let extra = 0;
  // Make progress even on a shared tree spanning billions of zero-width
  // characters. No one line can ask for more than MAX_LINE_WIDTH pixels.
  const limit = 1000000;
  scan: while (at < length) {
    const child = cursor ? (peeked ?? cursor.seek(at)) : root;
    peeked = undefined;
    if (!child || (cursor && cursor.position >= length)) {
      break;
    }

    // Even a forced fit must finish an atom split across leaves.
    if (line.emergency || line.count >= limit) {
      const first = child.$contentText?.codePointAt(0);
      if (cursor?.position !== at || first === undefined || !extendsAtom(previousCode, first)) {
        break;
      }
    }

    if (cursor && cursor.position > at) {
      at = cursor.position;
      line.starts[line.count] = at;
    }

    const format = child.$contentFormat?.$elementFormat;
    if (!format) {
      return "unformatted";
    }

    const graphic = child.$traits.name === "flash.text.engine::GraphicElement";
    const text: string = graphic ? "\ufdef" : child.$contentText;
    const font = format.fontDescription?.$fontDescription;
    const family = deviceFamily(font);
    const bold = font?.fontWeight === "bold";
    const italic = font?.fontPosture === "italic";
    const size = Number.isFinite(format.fontSize) ? format.fontSize || 12 : 0;
    const metrics = deviceMetrics(family, size, bold, italic, provider);
    const spacing = format.trackingLeft + format.trackingRight;
    const base = cursor?.position ?? 0;
    const until = base + text.length;
    if (cursor) {
      cursor.position = until;
    }

    while (at < until) {
      const i = at - base;
      const code = text.codePointAt(i) ?? 0;
      possibleRtl ||= code >= 0x590;

      // A combining mark at the start of the next leaf extends the
      // preceding atom even when the elements have different formats.
      if (i === 0 && line.count && extendsAtom(previousCode, code)) {
        const count = atomEnd(text, i, code);
        if (extra + count > limit) {
          break scan;
        }

        extra += count;
        continuations ??= new Map();
        const atom = line.count - 1;
        continuations.set(atom, (continuations.get(atom) ?? "") + text.slice(0, count));
        if (field && field.token.length > 1) {
          field.findDecimal(line, text, 0, count);

          // Finishing a token can move the field right. Recheck even
          // when there is no further atom to trigger a soft wrap.
          if (line.width - field.shift(line.width) - (spaces?.shrink ?? 0) > width) {
            if (wrap < line.count) {
              line.truncate(wrap, wrapWidth);
            }

            break scan;
          }
        }

        at = base + count;
        line.starts[line.count] = at;
        if ((line.emergency || line.count >= limit) && at < until) {
          break scan;
        }

        continue;
      }

      const hard = code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
      const tab = code === 9;
      let space = code === 32 || code === 0x3000 || hard;
      const end = atomEnd(text, i, code);
      let advance: number;

      if (graphic) {
        advance = child.$elementWidth ?? 15;
      } else if (tab) {
        if (field) {
          // Spaces count before another tab, but hang beyond a line break.
          if (pen - field.shift(pen) > width) {
            break scan;
          }

          field.align(line, pen);
          field = undefined;
          pen = line.edges[line.count];
        }

        const x = pen + offset;
        const stops = block.$tabs;
        while (stops && stop < stops.length && (stops[stop].$tabStop?.position ?? 0) <= x) {
          stop++;
        }

        const next = stops?.[stop]?.$tabStop;
        if (next?.position > x) {
          stop++;
          advance = next.position - x;
          if (next.position - offset <= width && next.alignment !== "start") {
            field = new AlignedTab(
              line.count + 1,
              pen + advance,
              advance,
              next.alignment === "center",
              next.alignment === "decimal" ? next.decimalAlignmentToken : "",
            );
          }
        } else {
          advance = 48 - (x % 48);
        }

        advance = Math.min(advance, width - pen);
      } else {
        advance = metrics.advance(hard ? " " : text.slice(i, end)) + spacing;
        if (spaces && (code === 32 || code === 160)) {
          advance = spaces.space(line.count, advance, size);
        }
      }

      const right = pen + (Number.isFinite(advance) ? Math.max(0, advance) : 0);
      if (field?.token && !tab) {
        field.findDecimal(line, text, i, end, right);
        if (space && !hard && field.token.length > 1) {
          // A marked space is not a break. At a leaf boundary seek
          // consumes the next leaf, so keep it for the next iteration.
          if (end > i + 1) {
            space = false;
          } else if (cursor && end === text.length && until < length) {
            peeked = cursor.seek(until);
            const first = peeked?.$contentText?.codePointAt(0);
            space = cursor.position !== until || first === undefined || !extendsAtom(code, first);
          }
        }
      }

      if (
        !space &&
        !(
          right <= width ||
          right - (field ? field.shift(right) : 0) - (!tab && spaces ? spaces.shrink : 0) <= width
        )
      ) {
        if (wrap > 0) {
          line.truncate(wrap, wrapWidth);
          break scan;
        }

        if (!line.count && !fit) {
          return "insufficientWidth";
        }

        line.emergency = true;
        if (line.count) {
          break scan;
        }
      }

      if (tab && spaces) {
        spaces.tab(line.count + 1);
      }

      at = base + end;
      previousCode = code;
      if (cursor && code === 13 && at === until && text.charCodeAt(i + 1) !== 10) {
        const following = cursor.seek(at);
        if (cursor.position === at && following?.$contentText?.charCodeAt(0) === 10) {
          at++;
        }
      }

      pen = right;
      line.starts.push(at);
      line.edges.push(pen);
      if (!space) {
        line.width = pen;
      }

      if (hard || ((line.emergency || line.count >= limit) && (!cursor || at < until))) {
        mandatory = hard;
        break scan;
      }

      if (space || tab || graphic || code === 45 || format.breakOpportunity === "any") {
        if (field && field.token.length > 1) {
          field.remember(wrap, wrapWidth, wrapAnywhere);
        }

        wrap = line.count;
        wrapWidth = line.width;
        wrapAnywhere = format.breakOpportunity === "any";
      }
    }
  }

  if (!line.count) {
    return "complete";
  }

  while (
    field?.breaks?.length &&
    line.width - field.shift(line.width) - (spaces?.shrink ?? 0) > width
  ) {
    const previous = field.breaks[field.breaks.length - 1];
    field.breaks.pop();
    line.truncate(previous.count, previous.width);
    wrapAnywhere = previous.anywhere;
  }

  field?.align(line, line.width);
  spaces?.apply(line, line.end === length, mandatory);

  // Word punctuation can bridge two letters even when a forced
  // break separates them. Keep only the neighbours, never the block.
  if ((line.emergency || wrapAnywhere) && line.end < length) {
    cursor?.rewind(root);
    const next = cursor ? cursor.seek(line.end) : root;
    line.after = next?.$contentText?.codePointAt(line.end - (cursor?.position ?? 0));
  }

  // Only allocate runs for text that stayed on this line. A soft wrap
  // can discard a partial word spanning several formatted elements.
  const mirrors = block.$hasMirrors !== false;
  const splitWords = spaces?.splitWords;
  cursor?.rewind(root, mirrors);
  let atom = 0;
  let baselineSize = 0;
  while (atom < line.count) {
    const child = cursor ? cursor.seek(line.starts[atom]) : root;
    if (!child) {
      break;
    }

    // AIR gives every mirrored group a separate region on each leaf,
    // from the outside in. Only the final pass knows which leaves fit.
    const groups = cursor?.mirrorGroups;
    const mirrored = mirrors && child.$eventMirror;
    const first = atom;
    if (child.$traits.name === "flash.text.engine::GraphicElement") {
      if (cursor) {
        cursor.position++;
      }
      line.graphics ??= new Map();
      const height = child.$elementHeight ?? 15;
      line.graphics.set(atom++, { holder: child.$holder, height });
      line.totalAscent = Math.max(line.totalAscent, height);
      if ((groups?.length || mirrored) && !addMirrors(line, groups, child, first, atom)) {
        return "tooManyRegions";
      }

      continue;
    }

    const format = child.$contentFormat.$elementFormat;
    const font = format.fontDescription?.$fontDescription;
    const family = deviceFamily(font);
    const bold = font?.fontWeight === "bold";
    const italic = font?.fontPosture === "italic";
    const size = Number.isFinite(format.fontSize) ? format.fontSize || 12 : 0;
    const metrics = deviceMetrics(family, size, bold, italic, provider);
    const shift = format.baselineShift;
    // The first face at the largest size supplies all the baselines.
    // Baseline shifts move ink, leaving those positions alone.
    if (size > baselineSize) {
      const face = faceMetrics(font);
      baselineSize = size;
      line.ascent = size * face.ascent;
      line.descent = size * face.descent;
      line.center = size * face.center;
    }
    const text: string = child.$contentText;
    const base = cursor?.position ?? 0;
    const until = base + text.length;
    if (cursor) {
      cursor.position = until;
    }

    let control = false;
    let whitespace = false;
    let run: LineRun | undefined;
    let start = 0;
    while (atom < line.count && line.starts[atom] < until) {
      const i = line.starts[atom] - base;
      const code = text.charCodeAt(i);
      if (code === 9 || code === 10 || code === 13 || code === 0x2028 || code === 0x2029) {
        control = true;
        line.hasTabs ||= code === 9;
        if (run) {
          run.text = text.slice(start, i);
          run = undefined;
        }
      } else {
        let pen = line.edges[atom];
        if (spaces) {
          // Canvas fallback draws a whole run, ignoring its individual pens.
          // Start a new run at each adjusted word, also isolating the spaces
          // in bidi text where a trailing space can precede the ink.
          if (splitWords) {
            const blank = code === 32 || code === 160;
            if (run && blank !== whitespace && (whitespace || possibleRtl || block.$bidi === 1)) {
              run.text = text.slice(start, i);
              run = undefined;
            }

            whitespace = blank;
          }

          pen += line.inset(atom);
        }

        if (!run) {
          const spacing = line.spacing;
          const gap = spacing && atom >= spacing.first && atom < spacing.end ? 2 * spacing.half : 0;
          start = i;
          run = {
            kind: "device",
            provider,
            firstAtom: atom,
            text: "",
            family,
            size,
            bold,
            italic,
            color: ((Math.round(format.alpha * 255) << 24) | (format.color & 0xffffff)) >>> 0,
            letterSpacing: format.trackingLeft + format.trackingRight + gap,
            ascent: metrics.ascent,
            descent: metrics.descent,
            x: pen + format.trackingLeft,
            top: -metrics.ascent - shift,
            pens: [],
          };
          line.runs.push(run);
        }

        const x = pen - run.x + format.trackingLeft;
        run.pens.push(x);
        for (let j = line.starts[atom] + 1; j < Math.min(until, line.starts[atom + 1]); j++) {
          run.pens.push(x);
        }
      }

      atom++;
    }

    if (control || format.alpha !== 1 || format.textRotation !== "auto") {
      line.styles ??= [];
      line.styles.push({
        first,
        end: atom,
        family,
        size,
        bold,
        italic,
        shift,
        color: ((Math.trunc(format.alpha * 255) << 24) | (format.color & 0xffffff)) >>> 0,
        rotation: format.textRotation,
        ascent: size * faceMetrics(font).ascent,
      });
    }

    if ((groups?.length || mirrored) && !addMirrors(line, groups, child, first, atom)) {
      return "tooManyRegions";
    }

    if (run) {
      run.text = text.slice(start, line.starts[atom] - base);
      const marks = continuations?.get(atom - 1);
      if (marks) {
        run.text += marks;
        const x = run.pens[run.pens.length - 1];
        for (let j = 0; j < marks.length; j++) {
          run.pens.push(x);
        }
      }
    }
  }

  const font = block.$font?.$fontDescription;
  if (font) {
    const face = faceMetrics(font);
    const size = block.$fontSize ?? 12;
    line.ascent = size * face.ascent;
    line.descent = size * face.descent;
    line.center = size * face.center;
  }
  if (block.$baseline && block.$baseline !== "roman") {
    line.roman = -baselinePosition(block.$baseline, line);
    line.ascent -= line.roman;
    line.descent += line.roman;
    line.center += line.roman;
    if (line.graphics) {
      line.totalAscent -= line.roman;
      for (const graphic of line.graphics.values()) {
        graphic.height -= line.roman;
      }
    }

    for (const run of line.runs) {
      run.top += line.roman;
    }
  }

  line.rotation = block.$rotation ?? "rotate0";
  if (possibleRtl || block.$bidi === 1) {
    reorder(line, block.$bidi ?? 0);
    if (line.mirrors && !visualMirrors(line)) {
      return "tooManyRegions";
    }
  }
  line.totalAscent = Math.max(line.totalAscent, line.ascent);
  line.bounds.yMin = -Math.ceil(line.totalAscent * 20) / 20;
  line.bounds.yMax = Math.ceil(line.descent * 20) / 20;
  line.bounds.xMax = Math.ceil(line.width * 20) / 20;
  return line;
}
