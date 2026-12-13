import type { Font } from "@swf2es/format";
// The text display objects: a StaticText's placed glyphs, and a
// TextField's model, rectangle, layout and selection.
import type { avm2 } from "@swf2es/runtime";
import type { FontSet } from "../text/fonts.js";
import {
  GUTTER,
  layoutText,
  maxScrollH,
  maxScrollV,
  roomH,
  shownLines,
  type TextLayout,
  TWIPS,
} from "../text/layout.js";
import { placeGlyphs, type StaticGlyphs } from "../text/static.js";
import { type CharFormat, TextModel } from "../text/text.js";
import { CONTENT, DisplayObject } from "./displayobject.js";
import { halfEven } from "./geometry.js";
import type { Character, Library, StaticTextCharacter, TextCharacter } from "./timeline.js";
import { same } from "./value-lists.js";

/** A StaticText: DefineText's glyphs, which only a timeline places; its bounds the tag's. */
export class StaticTextObject extends DisplayObject {
  private recordEnds?: number[];
  private laidGlyphs: StaticGlyphs | null = null;

  constructor(
    public definition: StaticTextCharacter,
    private readonly characters: Map<number, Character>,
  ) {
    super();
    this.character = definition;
  }

  /** Ends of the placed glyphs in each authoring record, for a snapshot's indexInRun. */
  get snapshotRecordEnds(): number[] {
    if (this.recordEnds) {
      return this.recordEnds;
    }

    const ends: number[] = [];
    let count = 0;
    let font: Font | null = null;
    for (const record of this.definition.definition.records) {
      if (record.font !== null) {
        const c = this.characters.get(record.font);
        font = c?.type === "font" ? c.font : null;
      }

      for (const entry of record.glyphs) {
        if (font?.glyphs[entry.index]) {
          count++;
        }
      }

      ends.push(count);
    }

    this.recordEnds = ends;
    return ends;
  }

  /** Show another text in its place, its glyphs laid out when next asked for. */
  show(definition: StaticTextCharacter): void {
    this.definition = definition;
    this.character = definition;
    this.laidGlyphs = null;
    this.recordEnds = undefined;
    this.invalidate(CONTENT);
  }

  /**
   * Its glyphs as placed, and its text, found the first time they are
   * asked for: by then its SWF's fonts are all read, those defined after it
   * too.
   */
  get glyphs(): StaticGlyphs {
    this.laidGlyphs ??= placeGlyphs(this.definition, this.characters);
    return this.laidGlyphs;
  }
}

const TAG_ALIGNS = ["left", "right", "center", "justify"];

/** The fields whose fit a set size left pending, for the frame to settle before it is drawn. */
const pendingFits = new Set<TextObject>();

/** Every pending fit applied, as Flash applies them before it draws. */
export function settleFits(): void {
  for (const field of pendingFits) {
    field.settle();
  }

  pendingFits.clear();
}

/** Whether two scrollState()s differ. */
export function scrollMoved(a: readonly number[], b: readonly number[]): boolean {
  return a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2] || a[3] !== b[3];
}

/**
 * A TextField: placed by DefineEditText, or made by a script. Its text and
 * formats are a TextModel; a timeline's starts with its tag's text, read
 * as HTML if the tag says so, in the format the tag gives.
 */
export class TextObject extends DisplayObject {
  readonly model: TextModel;
  /** The embedded fonts its text may be in: its SWF's. */
  fonts: FontSet | null = null;
  /**
   * Its text as last laid out, and what that layout was made from, compared
   * one by one as the layout is asked for, many times a frame.
   */
  private laid: TextLayout | null = null;
  private laidRevision = 0;
  private laidWidth = 0;
  private laidWordWrap = false;
  private laidEmbedFonts = false;
  private laidPassword = false;
  private laidType = "";
  private laidAntiAlias = "";
  /** The field's rectangle, in its own pixels: from (left, top), width by height. */
  left = 0;
  top = 0;
  width = 100;
  height = 100;
  border = false;
  borderColor = 0;
  background = false;
  backgroundColor = 0xffffff;
  multiline = false;
  wordWrap = false;
  type = "dynamic";
  embedFonts = false;
  autoSize = "none";
  /**
   * A script set the text, the size or the autoSize of a field that fits
   * itself: as in Flash, the fit waits for its size to be asked, its
   * transform to change or the frame to be drawn, and is by the autoSize it
   * has by then; a wordWrap set meanwhile wraps at the size the field has
   * (adl).
   */
  private fitPending = false;
  selectable = true;

  get wasStatic(): boolean {
    return this.definition?.definition.wasStatic ?? false;
  }

  maxChars = 0;
  displayAsPassword = false;
  get condenseWhite(): boolean {
    return this.model.condenseWhite;
  }

  set condenseWhite(value: boolean) {
    this.model.condenseWhite = value;
  }

  antiAliasType = "normal";
  gridFitType = "pixel";
  sharpness = 0;
  thickness = 0;
  restrict: string | null = null;
  mouseWheelEnabled = true;
  alwaysShowSelection = false;
  useRichTextClipboard = false;
  /**
   * How far the text is scrolled sideways, in twips: as a script or the
   * caret left it, and no further than new text scrolls, though a change of
   * type or size leaves it (adl).
   */
  private scrollX = 0;
  /** The text's revision the scroll was last kept within. */
  private scrolledRevision = -1;
  /** The first line shown, from 1: as a script, the wheel or the caret left it, and no further than new text scrolls. */
  private lineScroll = 1;
  /**
   * Told as a script, new text or the caret may have moved its scroll or
   * how far it scrolls: an AVM1 field's onScroller comes as the frame ends,
   * if they moved since it last came (Avm1.tellScrollers).
   */
  scrollTold: ((field: TextObject) => void) | null = null;
  /** scrollV, maxScrollV, scrollH and maxScrollH as onScroller last told them. */
  toldScroll: readonly number[] = [1, 1, 0, 0];
  /** The selection, from the end it was started at to the caret, as text indices; empty, a caret alone. */
  private anchorAt = 0;
  private caretAt = 0;
  /** Whether it has the keyboard's focus, an input field then showing its caret. */
  focused = false;
  /** The StyleSheet its HTML is styled by, or null. */
  styleSheet: avm2.AsObject | null = null;
  /** Under a sheet, the HTML a script last set, which htmlText gives back as it was set. */
  htmlSource: string | null = null;
  /** Setting AS3 defaultTextFormat makes the next whole-text assignment apply it, even to equal text. */
  defaultFormatPending = false;
  /** Under a sheet, its HTML styled again, as a change to the sheet asks. */
  restyle: (() => void) | null = null;

  constructor(
    readonly definition: TextCharacter | null,
    initialText = true,
    library: Library | null = null,
    /** The constructing movie can differ from a linked field's symbol library. */
    readonly swfVersion = library?.version ?? 0,
  ) {
    super();
    this.fonts = library?.fonts ?? null;
    this.model = new TextModel(swfVersion || 8, library?.avm1?.legacyHtmlFontCap);
    this.model.changed = this.textChanged;
    this.character = definition;
    const edit = definition?.definition;
    if (!edit) {
      return;
    }

    this.left = edit.bounds.xMin / 20;
    this.top = edit.bounds.yMin / 20;
    this.width = (edit.bounds.xMax - edit.bounds.xMin) / 20;
    this.height = (edit.bounds.yMax - edit.bounds.yMin) / 20;
    this.multiline = edit.multiline;
    this.wordWrap = edit.wordWrap;
    this.type = edit.readOnly ? "dynamic" : "input";
    this.displayAsPassword = edit.password;
    this.autoSize = edit.autoSize ? "left" : "none";
    this.selectable = edit.selectable;
    // A border in the tag is Flash's border and white background together.
    this.border = edit.border;
    this.background = edit.border;
    this.maxChars = edit.maxLength ?? 0;
    this.embedFonts = edit.useOutlines;
    const csm = definition.csm;
    if (csm) {
      this.antiAliasType = csm.useFlashType ? "advanced" : "normal";
      this.gridFitType = ["none", "pixel", "subpixel"][csm.gridFit] ?? "none";
      this.thickness = csm.thickness;
      this.sharpness = csm.sharpness;
    }

    // A font class names a class, not a font: the field shows its text in the font behind it.
    const fontClass = edit.fontClass;
    const font =
      definition.font ?? (fontClass === null ? null : (library?.classFont?.(fontClass) ?? null));
    const color = edit.color;
    const legacyHtml = !!library?.actions && edit.html;
    this.model.defaultFormat = {
      ...this.model.defaultFormat,
      font: font?.name ?? fontClass ?? this.model.defaultFormat.font,
      bold: !legacyHtml && (font?.bold ?? false),
      italic: !legacyHtml && (font?.italic ?? false),
      size: edit.fontHeight === null ? 12 : edit.fontHeight / 20,
      // RGBA as the tag stores it.
      color:
        color === null ? 0 : ((color & 0xff) << 16) | (color & 0xff00) | ((color >>> 16) & 0xff),
      align: legacyHtml && (!edit.hasText || swfVersion < 8) ? "left" : this.tagAlign,
      leftMargin: edit.leftMargin / 20,
      rightMargin: edit.rightMargin / 20,
      indent: edit.indent / 20,
      leading: edit.leading / 20,
    };
    if (!initialText) {
      this.model.setText("");
    } else if (edit.html) {
      this.model.setHtml(edit.text, edit.multiline);
    } else {
      this.model.setText(edit.text);
    }
  }

  /** Its text laid out, as of now: made again only when the text, its formats or the field changed. */
  get layout(): TextLayout {
    if (
      this.laid === null ||
      this.laidRevision !== this.model.revision ||
      // NaN the same as NaN, so that a field that NaN made no width is not laid out each time.
      !same(this.laidWidth, this.width) ||
      this.laidWordWrap !== this.wordWrap ||
      this.laidEmbedFonts !== this.embedFonts ||
      this.laidPassword !== this.displayAsPassword ||
      this.laidType !== this.type ||
      this.laidAntiAlias !== this.antiAliasType
    ) {
      const text = this.model.text;
      this.laid = layoutText({
        // A password's characters are laid out, and drawn, as asterisks; its lines stay.
        text: this.displayAsPassword ? text.replace(/[^\r]/g, "*") : text,
        swfVersion: this.swfVersion,
        formats: this.model.formats,
        defaultFormat: this.model.defaultFormat,
        width: this.width,
        wordWrap: this.wordWrap,
        embedFonts: this.embedFonts,
        fonts: this.fonts,
        input: this.type === "input",
        antiAliasType: this.antiAliasType,
      });
      // Marked current only once laid out: a layout that throws is tried again when next asked for.
      this.laidRevision = this.model.revision;
      this.laidWidth = this.width;
      this.laidWordWrap = this.wordWrap;
      this.laidEmbedFonts = this.embedFonts;
      this.laidPassword = this.displayAsPassword;
      this.laidType = this.type;
      this.laidAntiAlias = this.antiAliasType;
    }

    this.keepScroll();
    return this.laid;
  }

  /**
   * The scroll kept within new text's maxScrollH and maxScrollV, as Flash
   * keeps it as the text changes, but not as the field's size does (adl).
   * A scroll it moves is told, as a script's is (scrollTold).
   */
  private keepScroll(): void {
    if (this.scrolledRevision !== this.model.revision) {
      this.scrolledRevision = this.model.revision;
      const x = Math.min(this.scrollX, maxScrollH(this));
      const v = Math.min(this.lineScroll, maxScrollV(this));
      if (x !== this.scrollX || v !== this.lineScroll) {
        this.scrollX = x;
        this.lineScroll = v;
        this.scrollTold?.(this);
      }
    }
  }

  /**
   * The text or its formats changed: the scroll kept within them at once,
   * not as it is next read, so that text set twice keeps it as Flash does
   * whether or not anything reads it between. A field not scrolled has
   * nothing to keep, and is laid out no sooner.
   */
  private readonly textChanged = (): void => {
    if (this.lineScroll > 1 || this.scrollX > 0) {
      this.keepScroll();
    }
  };

  /**
   * scrollV, maxScrollV, scrollH and maxScrollH as Event.SCROLL and
   * onScroller compare them, a pending fit settled first: the last two in
   * twips, finer than AS3 reads them, as Flash Player 32 dispatched SCROLL
   * for a maxScrollH that moved by less than a pixel.
   */
  scrollState(): number[] {
    this.settle();
    return [this.scrollV, maxScrollV(this), this.scrollX, maxScrollH(this)];
  }

  /** Bottom of the text clip, in field pixels. Flash lets the first visible embedded line
   * overhang a short field once its two gutters fit. Saffron clips three pixels below it. */
  textClipBottom(first: number): number {
    const gutter = GUTTER / TWIPS;
    const bottom = this.height - gutter;
    if (!this.embedFonts || this.height < 2 * gutter || !this.model.text) {
      return bottom;
    }

    const lines = this.layout.lines;
    const line = lines[Math.min(Math.max(0, first), lines.length - 1)];
    const lineBottom = gutter + (line.ascent + line.descent) / TWIPS;
    const extent =
      this.antiAliasType === "advanced" ? Math.min(lineBottom, this.height + 3) : lineBottom;
    return Math.max(bottom, extent);
  }

  /** The first line shown, from 1. */
  get scrollV(): number {
    this.keepScroll();
    return this.lineScroll;
  }

  set scrollV(line: number) {
    this.keepScroll();
    this.lineScroll = line;
  }

  /** How far the text is scrolled sideways, in pixels to the twip. */
  get scrollH(): number {
    this.keepScroll();
    return this.scrollX / TWIPS;
  }

  set scrollH(pixels: number) {
    this.scrollX = Math.max(0, Math.round(pixels * TWIPS));
  }

  /**
   * Fit the field to its text, as autoSize does: its height to the text's
   * and the gutters, and its width too unless it wraps, keeping its left,
   * centre or right edge where it was.
   */
  fit(): void {
    if (this.autoSize === "none" || this.fitPending) {
      return;
    }

    const layout = this.layout;
    const height = (layout.height + 2 * GUTTER) / 20;
    if (!this.wordWrap) {
      const room = this.type === "input" ? this.caretRoom() : 0;
      let width = layout.width + 2 * GUTTER + room;

      // Flash moves the local edges around the anchor. Its matrix stays put.
      switch (this.autoSize) {
        case "center": {
          const left = Math.round(this.left * TWIPS);
          const oldWidth = Math.round(this.width * TWIPS);
          const center = Math.trunc((2 * left + oldWidth) / 2);
          const half = Math.trunc(width / 2);
          this.left = (center - half) / TWIPS;
          width = 2 * half;
          break;
        }
        case "right": {
          const right = Math.round(this.left * TWIPS) + Math.round(this.width * TWIPS);
          this.left = (right - width) / TWIPS;
          break;
        }
      }

      this.width = width / TWIPS;
    }

    this.height = height;
    this.invalidate(CONTENT);
  }

  /** Flash reserves a quarter of the default embedded font's line height for the caret,
   * even when the last run uses a different font or size. */
  private caretRoom(): number {
    const format = this.model.defaultFormat;
    if (!this.embedFonts) {
      return Math.trunc((Math.max(0, format.size) * TWIPS * 250) / 1024);
    }

    const quarter = this.caretQuarter(format);
    let room = Math.trunc(quarter);
    if (format.italic) {
      const text = this.model.text;
      if (text.length === 0) {
        room += Math.ceil(quarter);
      } else if (text.endsWith("\r")) {
        // The extra allowance uses the break's own font and rounds down.
        const end = this.model.formats[text.length - 1];
        room += Math.trunc(end === format ? quarter : this.caretQuarter(end));
      }
    }

    return room;
  }

  private caretQuarter(format: CharFormat): number {
    const font = this.fonts?.find(format.font, format.bold, format.italic);
    if (
      !font?.layout ||
      (this.avm1 && (font.bold !== format.bold || font.italic !== format.italic))
    ) {
      return 0;
    }

    const size = Math.max(0, format.size) * TWIPS;
    const ascent = Math.trunc((font.ascent * size) / font.em);
    const descent = Math.trunc((font.descent * size) / font.em);
    return (ascent + descent) / 4;
  }

  /** A script set its text, its size or its autoSize: under autoSize, the fit waits (fitPending). */
  deferFit(): void {
    if (this.autoSize !== "none" && !this.fitPending) {
      this.fitPending = true;
      pendingFits.add(this);
    }
  }

  /**
   * The fit left pending, applied: as its position, size or bounds are
   * asked, its transform is set, or the frame is drawn; not as its scale,
   * its rotation or its text metrics are asked, or its alpha set (adl).
   */
  settle(): void {
    if (this.fitPending) {
      this.fitPending = false;
      this.fit();
    }
  }

  /** The link under a field-local point, inside the visible part of a laid-out character. */
  linkAt(x: number, y: number): string {
    const lines = this.layout.lines;
    const first = Math.min(this.scrollV - 1, lines.length - 1);
    const px = x - this.left;
    const py = y - this.top;
    const gutter = GUTTER / TWIPS;
    if (
      px < gutter ||
      px >= this.width - gutter ||
      py < gutter ||
      py >= this.textClipBottom(first)
    ) {
      return "";
    }

    const last = first + shownLines(this, first);
    const tx = (px + this.scrollH) * TWIPS;
    const ty = py * TWIPS + lines[first].y - GUTTER;
    for (let i = first; i < last; i++) {
      const line = lines[i];
      if (ty >= line.y && ty < line.y + line.ascent + line.descent) {
        for (const c of line.chars) {
          if (c.shown && c.x <= tx && tx < c.x + c.advance) {
            return c.format.url;
          }
        }

        break;
      }
    }

    return "";
  }

  /** The text, \r between its lines. */
  get text(): string {
    return this.model.text;
  }

  /** The raw paragraph alignment of the authored field, including before any text is present. */
  get tagAlign(): string {
    return TAG_ALIGNS[this.definition?.definition.align ?? 0] ?? "left";
  }

  /** The alignment of its first paragraph. */
  get align(): string {
    return (this.model.formats[0] ?? this.model.defaultFormat).align;
  }

  /** The end the selection was started at, within the text as it is now, which a script may have shortened. */
  get anchor(): number {
    return Math.min(this.anchorAt, this.model.text.length);
  }

  /** The caret, within the text as it is now. */
  get caret(): number {
    return Math.min(this.caretAt, this.model.text.length);
  }

  /** The selection's first and last index, in order. */
  get selection(): [number, number] {
    const [anchor, caret] = [this.anchor, this.caret];
    return anchor <= caret ? [anchor, caret] : [caret, anchor];
  }

  /**
   * Select from `anchor` to `caret`, each kept within the text; a focused
   * field shows its caret there, and scrolls to show `shown`, the caret
   * unless told otherwise, or nothing for null: as Flash Player's does for
   * setSelection and the caret's moves, but not for a script's text, nor
   * in a field without the focus (adl scrolls that too), which scrolls to
   * its caret as it takes the focus.
   */
  select(anchor: number, caret: number, shown: number | null = caret): void {
    const length = this.model.text.length;
    const [a, c] = [Math.max(0, Math.min(length, anchor)), Math.max(0, Math.min(length, caret))];
    // A drag selects on every move, mostly what it had: redraw only for a
    // change. The same selection again scrolls nowhere either (adl).
    if (a === this.anchor && c === this.caret) {
      return;
    }

    this.anchorAt = a;
    this.caretAt = c;
    if (shown !== null && this.focused) {
      this.scrollTo(shown);
    }

    this.invalidate(CONTENT);
  }

  /**
   * Scroll so that the place before character `index` is in view, as Flash
   * scrolls to its caret (adl): down or up by the fewest lines, and
   * sideways by steps of a quarter of the room inside the gutters, from
   * where the field was scrolled, as few as bring it in: a caret at the
   * room's right edge is out of it.
   */
  scrollTo(index: number): void {
    // By the size a pending fit gives it, as Flash scrolls an autoSize field.
    this.settle();
    const lines = this.layout.lines;
    if (lines.length === 0) {
      return;
    }

    const i = Math.max(0, Math.min(this.model.text.length, index));
    let at = lines.length - 1;
    for (let l = 0; l < lines.length; l++) {
      if (i < lines[l].end) {
        at = l;
        break;
      }
    }

    let first = Math.max(0, Math.min(this.scrollV - 1, lines.length - 1));
    if (at < first) {
      first = at;
    } else {
      while (first < at && first + shownLines(this, first) - 1 < at) {
        first++;
      }

      // No further than a script may scroll it: a dynamic field's final empty line takes no room.
      first = Math.min(first, maxScrollV(this) - 1);
    }

    const line = lines[at];
    let x = line.x;
    const c = line.chars[i - line.start];
    if (c) {
      x = c.x;
    } else {
      for (let k = line.chars.length - 1; k >= 0; k--) {
        if (line.chars[k].shown) {
          x = line.chars[k].x + line.chars[k].advance;
          break;
        }
      }
    }

    // In twips, from the text's left edge inside the gutter.
    const place = x - GUTTER;
    const room = roomH(this);
    const step = Math.floor(room / 4);
    let scroll = this.scrollX;
    if (place < scroll) {
      scroll = step > 0 ? scroll - Math.ceil((scroll - place) / step) * step : place;
    } else if (place >= scroll + room) {
      scroll =
        step > 0 ? scroll + (Math.floor((place - scroll - room) / step) + 1) * step : place - room;
    }

    scroll = Math.max(0, Math.min(scroll, maxScrollH(this)));
    if (first + 1 !== this.scrollV || scroll !== this.scrollX) {
      this.scrollV = first + 1;
      this.scrollX = scroll;
      this.invalidate(CONTENT);
      // AS3 dispatches no SCROLL for a caret's scroll; AVM1 calls onScroller (adl).
      this.scrollTold?.(this);
    }
  }
}

const NO_OFFSET: readonly [number, number] = [0, 0];

/** The matrix's offset to a field's local top-left corner, in whole twips. */
export function fieldOffset(d: DisplayObject): readonly [number, number] {
  // Shared: every clip's _x and _y ask, the AVM1 hot path.
  if (!(d instanceof TextObject)) {
    return NO_OFFSET;
  }

  if (d.left === 0 && d.top === 0) {
    return NO_OFFSET;
  }

  const m = d.matrix;
  const x = Math.round(d.left * TWIPS);
  const y = Math.round(d.top * TWIPS);
  return [
    halfEven(Math.fround(Math.fround(m.a * x) + Math.fround(m.c * y))) || 0,
    halfEven(Math.fround(Math.fround(m.b * x) + Math.fround(m.d * y))) || 0,
  ];
}
