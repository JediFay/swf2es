// A SWF's characters, and its timelines as frames of display commands:
// what the root and each sprite place, move and remove on each frame, and
// the frames' labels. Definitions are read once, at load, as the whole
// file is there.
import {
  type ActionList,
  type Bitmap,
  type ButtonRecord,
  type CsmTextSettings,
  decodeLossless,
  type EditText,
  type Font,
  type Font4,
  type FontName,
  isAs3,
  isBitmapTag,
  type MorphShape,
  readActions,
  readBinaryData,
  readBitmap,
  readButton,
  readButtonSound,
  readCsmTextSettings,
  readEditText,
  readFont,
  readFont4,
  readFontAlignZones,
  readFontInfo,
  readFrameLabel,
  readMorphShape,
  readPlace,
  readRemove,
  readScalingGrid,
  readSceneData,
  readSound,
  readSoundStreamBlock,
  readSoundStreamHead,
  readSprite,
  readStartSound,
  readStaticText,
  readVideoStream,
  type SceneData,
  type Sound,
  type SoundInfo,
  type SoundStreamBlock,
  type SoundStreamHead,
  type StartSound,
  type StaticText,
  type Swf,
  scanShape,
  type Tag,
  tags,
  type VideoStream,
} from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import type { BitmapStore } from "../bitmap/bitmap.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";
import { FontSet } from "../text/fonts.js";
import type { DisplayObject, MovieClip } from "./display.js";
import type { Rect } from "./geometry.js";
import { ACTIONS, PLACE, type Places, REMOVE, TimelineStore } from "./places.js";
import type { ShapeBounds, ShapeLayer } from "./shapes.js";
import { TagShape } from "./tag-shapes.js";
import type { VideoObject } from "./videoobject.js";

/** A frame's name, or a scene's, and its frame, 1 the first. */
export interface FrameName {
  name: string;
  frame: number;
}

export interface Timeline {
  /**
   * What its frames do, in tag order, in its SWF's store (places.ts):
   * places, removals and, in an AVM1 timeline, its DoAction tags by their
   * bodies' offsets, which the clip queues as it reaches them (avm1/avm1.ts).
   */
  store: TimelineStore;
  /** Its first frame's index in the store. */
  first: number;
  frameCount: number;
  /**
   * The labels scripts read, in frame order: the scene data's where the
   * SWF has it (a root's DefineSceneAndFrameLabelData), even none, its
   * FrameLabel tags otherwise. One after the last frame is kept.
   */
  labels: readonly FrameName[];
  /** The labels a goto finds: those, or the FrameLabel tags where the scene data has none. */
  gotoLabels: readonly FrameName[];
  /** The first FrameLabel tag by frame, which currentFrameLabel reads, scene data or not. */
  frameLabels: ReadonlyMap<number, string>;
  /** Scenes by their first frame, in order; one unnamed scene of every frame without scene data. */
  scenes: readonly FrameName[];
  /** StartSound and StartSound2 tags by frame, 1 the first. */
  sounds: ReadonlyMap<number, readonly StartSound[]>;
  /** Its SoundStreamHead's stream, if it has one with blocks. */
  stream: SoundStream | null;
  /**
   * Whether it plays on from its last frame to its first: a timeline
   * without an End tag stays on its last, as Flash's does.
   */
  loops: boolean;
  /**
   * The frame it plays to before it loops or stays: the last its ShowFrame
   * tags end, which an AS3 timeline's header may say is not its last; all
   * its frames where not given.
   */
  played?: number;
  /**
   * An AVM1 timeline's DoAction tags after its last ShowFrame, by their
   * offsets, which Flash runs once, as the clip stays on its last frame.
   */
  tail?: readonly number[];
  /** How many bytes its tags take, a sprite's in its DefineSprite, which AVM1's getBytesTotal gives; the root's are the SWF's. */
  length?: number;
}

// What most timelines have none of, one for all: a program that goes on
// loading SWFs into a domain it keeps has thousands of timelines, each of
// which kept two empty tables and four arrays of its own.
const NO_LABELS: readonly FrameName[] = Object.freeze([]);
const NO_FRAME_LABELS: ReadonlyMap<number, string> = new Map();
const NO_SOUNDS: ReadonlyMap<number, readonly StartSound[]> = new Map();
const NO_TAIL: readonly number[] = Object.freeze([]);
/** The scenes of a timeline without scene data. */
const UNNAMED_SCENE: readonly FrameName[] = Object.freeze([Object.freeze({ name: "", frame: 1 })]);

/**
 * What an AVM1 movie's timelines tell its AVM1, as Flash's clips do in
 * tag order: a display object placed and made, before its first frame
 * runs, a frame entered, before its tags run, each DoAction tag reached,
 * a place at a depth already taken, which Flash's log tells of, and a
 * removal, which a clip with an unload handler outlives for a frame.
 */
export interface TimelineActions {
  /** Before SWF 12, a field in a standalone AVM1 player caps an HTML font size at 127. */
  readonly legacyHtmlFontCap: boolean;
  /** A display object about to be placed by record `place` of `places`, before it is made: its clip actions. */
  placing(display: DisplayObject, places: Places, place: number): void;
  made(display: DisplayObject): void;
  entered(clip: MovieClip, frame: number): void;
  /** A goto's skipped frames: their exports and initializations, without their frame actions. */
  skipped(clip: MovieClip, first: number, last: number): void;
  actions(clip: MovieClip, tag: number): void;
  occupied(depth: number): void;
  /**
   * Whether `display`, about to be removed, stays until the next frame at
   * a depth below the timeline's, as Flash keeps a clip with an unload
   * handler; its unload comes now all the same.
   */
  keeps(display: DisplayObject): boolean;
}

/** A timeline's stream: the head, and each block with the frame it is on. */
export interface SoundStream {
  head: SoundStreamHead;
  blocks: SoundStreamBlock[];
  /** The block on each frame that has one, by frame. */
  byFrame: Map<number, number>;
  /** The blocks as one sound and the sample each starts at, made when the stream first plays. */
  sound?: { character: SoundCharacter; starts: number[] };
}

/**
 * What plays a library's timeline sounds (media/sounds.ts),
 * with a page's audio device; null where nothing plays them.
 */
export interface TimelineSounds {
  /** `clip` entered `frame`: its StartSound tags, and its stream's block there if it plays. */
  frame(clip: MovieClip, frame: number): void;
  /** `clip` stopped or jumped: its stream stops, to start again at a block it plays on to. */
  stopStream(clip: MovieClip): void;
  /** A sound of `library` that `owner` starts as SOUNDINFO says, as a button's state change does. */
  start(owner: DisplayObject, library: Library, id: number, info: SoundInfo): void;
  /** The timeline took `display` off: the streams of the clips in it stop, as they no longer play. */
  removed(display: DisplayObject): void;
}

export interface ShapeCharacter {
  type: "shape";
  id: number;
  /** The DefineShape's bounds: its records, read once into `layers`, are not kept. */
  shape: ShapeBounds;
  layers: ShapeLayer[];
}

/** DefineMorphShape or DefineMorphShape2, and its latest blends by ratio, least recent first (morph.ts). */
export interface MorphCharacter {
  type: "morph";
  id: number;
  morph: MorphShape;
  blends: Map<number, ShapeCharacter>;
  /** Its bitmap fills' bitmaps. */
  bitmap: (id: number) => BitmapCharacter | null;
}

export interface SpriteCharacter {
  type: "sprite";
  id: number;
  timeline: Timeline;
  /** DefineScalingGrid's 9-slice grid, in pixels, which its instances start with; null without. */
  grid: Rect | null;
}

export interface TextCharacter {
  type: "text";
  id: number;
  definition: EditText;
  /** The font it names by id, if the SWF defines it: its name and style, which the field shows its text in. */
  font: FontName | null;
  /** CSMTextSettings for it: advanced anti-aliasing and its settings. */
  csm?: CsmTextSettings;
}

/** DefineText or DefineText2: glyphs of its SWF's fonts, which it finds as it is shown (text/static.ts). */
export interface StaticTextCharacter {
  type: "static";
  id: number;
  definition: StaticText;
  /** CSMTextSettings for it: drawn with advanced anti-aliasing when it says so. */
  csm?: CsmTextSettings;
}

/** DefineButton or DefineButton2: the characters it shows in each state. */
export interface ButtonCharacter {
  type: "button";
  id: number;
  records: ButtonRecord[];
  trackAsMenu: boolean;
  /** DefineButtonSound's: over to up, up to over, over to down, down to over; null without. */
  sounds: ({ id: number; info: SoundInfo } | null)[] | null;
  /** DefineScalingGrid's 9-slice grid, in pixels; null without. */
  grid: Rect | null;
  /** Its records as places, made as it is first shown (buttonobject.ts). */
  places?: Places;
}

/** DefineFont through 3: its name and style, glyphs, and optional layout. */
export interface FontCharacter extends FontName {
  type: "font";
  font: Font;
}

/** DefineFont4: CFF fonts belong to the Flash Text Engine, not classic TextField layout. */
export interface CffFontCharacter extends FontName {
  type: "fontCff";
  font: Font4;
}

export type AnyFontCharacter = FontCharacter | CffFontCharacter;

/** A bitmap's pixels as every copy of it starts: premultiplied ARGB; 0 by 0 for what Flash cannot read. */
export interface BitmapPixels {
  width: number;
  height: number;
  transparent: boolean;
  pixels: Uint32Array;
}

export interface BitmapCharacter {
  type: "bitmap";
  id: number;
  definition: Bitmap;
  /**
   * A lossless bitmap's, inflated from its tag whenever asked for and held
   * only while something else holds them (losslessPixels), so a new object
   * each time though the same pixels; an image's once decoded, null until then.
   */
  pixels: BitmapPixels | null;
  /** The store bitmap fills draw it from, one for every shape; made when one is first drawn. */
  store?: BitmapStore;
}

/** DefineBinaryData's bytes, which a ByteArray subclass bound to them starts with. */
export interface BinaryCharacter {
  type: "binary";
  id: number;
  data: Uint8Array;
  /** The bytes every instance shares, as Flash's do until one is resized: made when the first is. */
  shared?: Uint8Array<ArrayBuffer>;
}

export interface SoundCharacter {
  type: "sound";
  id: number;
  definition: Sound;
}

/** Placements of a stream share smoothing and deblocking, including later placements. */
export interface VideoCharacter extends VideoStream {
  type: "video";
  views: Set<WeakRef<VideoObject>>;
}

export type Character =
  | ShapeCharacter
  | MorphCharacter
  | SpriteCharacter
  | ButtonCharacter
  | BitmapCharacter
  | TextCharacter
  | StaticTextCharacter
  | VideoCharacter
  | BinaryCharacter
  | FontCharacter
  | CffFontCharacter
  | SoundCharacter;

/** What a timeline can place: every character but data and fonts. */
export type DisplayCharacter = Exclude<
  Character,
  BinaryCharacter | FontCharacter | CffFontCharacter | SoundCharacter
>;

/** What Flash makes of a bitmap it cannot read. */
export const INVALID_PIXELS: BitmapPixels = {
  width: 0,
  height: 0,
  transparent: false,
  pixels: new Uint32Array(0),
};

export interface Library {
  characters: Map<number, Character>;
  root: Timeline;
  /** SymbolClass: the class each character is bound to, by qualified name "pkg::Name"; id 0 the document class. */
  classes: Map<number, string>;
  /**
   * Gives a display object the player just made its AS3 object, where the
   * SWF has scripts (Scripting.construct); null in an AVM1 movie. A clip's
   * first frame is entered on the way, by Sprite's constructChildren.
   */
  construct: ((display: DisplayObject, character: DisplayCharacter) => void) | null;
  /**
   * Where the error of a constructor a goto ran goes, as Flash reports it
   * apart from the goto; without it, the error reaches the goto's caller.
   */
  uncaught: ((error: unknown) => void) | null;
  /** Has the AS3 object of a child a frame played on placed made in the frame's construct phase; null where there are no scripts. */
  constructLater: ((display: DisplayObject, character: DisplayCharacter) => void) | null;
  /**
   * Makes alive, in order, the children a goto placed, all placed first;
   * what a button's early frame made meanwhile is not made again. Null
   * where there are no scripts.
   */
  constructPlaced:
    | ((placed: { display: DisplayObject; character: DisplayCharacter }[]) => void)
    | null;
  /**
   * The character, and its library, a place by class name makes
   * (Symbols.placedSymbol): the class's symbol, from whichever SWF bound
   * it; null for none. Absent where there are no scripts.
   */
  placedSymbol?:
    | ((className: string) => { character: DisplayCharacter; library: Library } | null)
    | null;
  /**
   * Tells of a display object the timeline just placed, before any
   * constructor runs, which Scripting names as Flash names what it places
   * (Scripting.bind). Absent where there are no scripts.
   */
  placed?: ((display: DisplayObject) => void) | null;
  /**
   * The font a field's font class names (DefineEditText's HasFontClass):
   * one registered by that class, or the font the class is bound to where
   * the SWF's domain defines it; null for neither. Absent where there are
   * no scripts.
   */
  classFont?: ((className: string) => FontName | null) | null;
  /**
   * Tells of `count` names a goto's frames gave objects it makes no child
   * of, as Flash makes and names each object the frames it replays place,
   * and keeps only what the jump leaves. Absent where there are no scripts.
   */
  passedOver?: ((count: number) => void) | null;
  /** Tells of a display object about to lose its parent, and whether the timeline takes it (a script's removal otherwise). */
  removing: ((display: DisplayObject, byTimeline: boolean) => void) | null;
  /** What an AVM1 movie's timelines tell its AVM1 (avm1/avm1.ts); null in an AS3 movie. */
  avm1?: TimelineActions | null;
  /** An AVM1 SWF's action blocks (format's readActions), which its places give the indices of theirs in; null in an AS3 SWF. */
  actions?: ActionList | null;
  /** The SWF's embedded fonts, by name, which its fields lay their text out in. */
  fonts: FontSet;
  /**
   * The library each character another SWF's ImportAssets gave it comes
   * from (imports.ts), which what is made of it is made with: its children,
   * its actions and its fonts are that SWF's.
   */
  origins?: Map<Character, Library>;
  /** The application domain its code was loaded into, where its class names resolve; the root's if none. */
  domain?: avm2.Domain;
  /** The SWF's version, which some behaviour of what it places follows. */
  version?: number;
  /** Plays its timelines' and buttons' sounds; null where nothing does. */
  sounds?: TimelineSounds | null;
}

/** The library `character` is made with: the one of the SWF it was imported from, else `library`. */
export function libraryOf(character: Character, library: Library): Library {
  return library.origins?.get(character) ?? library;
}

/**
 * Shapes by their tag's bytes, shared by every SWF that defines one alike:
 * a SWF loaded again, as each of a crowd of one creature may be, draws
 * with the first's fills and lines, which the renderer keeps by shape,
 * rather than building and holding its own. A shape filled with a bitmap
 * keeps to its SWF, whose bitmap it is. Held weakly: one no library holds
 * goes, and its entry after it.
 */
const sharedShapes = new Map<number, { tag: Uint8Array; shape: WeakRef<ShapeCharacter> }[]>();
const sharedGone = new FinalizationRegistry<{ hash: number; tag: Uint8Array }>(({ hash, tag }) => {
  const list = sharedShapes.get(hash)?.filter((entry) => entry.tag !== tag) ?? [];
  if (list.length > 0) {
    sharedShapes.set(hash, list);
  } else {
    sharedShapes.delete(hash);
  }
});

/**
 * Bitmaps by their tag's bytes, as shapes are: a SWF loaded again reads
 * the first's pixels rather than inflating its own and keeping them, its
 * images decode once (images.ts), and its fills draw from one store and
 * one texture of them (characterStore), as an animation a crowd of loads
 * plays holds a copy of each frame's bitmap, not one a load. DefineBits
 * keeps to its SWF, as it is read with that SWF's JPEGTables.
 */
const sharedBitmaps = new Map<number, { tag: Uint8Array; definition: WeakRef<Bitmap> }[]>();
const bitmapsGone = new FinalizationRegistry<{ hash: number; tag: Uint8Array }>(({ hash, tag }) => {
  const list = sharedBitmaps.get(hash)?.filter((entry) => entry.tag !== tag) ?? [];
  if (list.length > 0) {
    sharedBitmaps.set(hash, list);
  } else {
    sharedBitmaps.delete(hash);
  }
});

/**
 * The largest bitmap tag shared, in bytes: each entry keeps a copy of its
 * tag to tell it from another of the same hash, and hashes it at each read,
 * which pays for a crowd of small ones, not for one large atlas.
 */
const SHARED_BITMAP_MOST = 1 << 20;

/**
 * The bitmap tag `t` defines, the one a SWF read before defined alike where
 * there is one; an image from a copy of its tag if `copied`.
 */
function sharedBitmap(
  bytes: Uint8Array,
  t: Tag,
  tables: Uint8Array | null,
  copied: boolean,
): Bitmap {
  // A short header is a bitmap Flash refuses: read as invalid, never shared with a long one.
  // A lossless definition is read from a copy of its tag, which it inflates from whenever its
  // pixels are wanted: a store of it kept after its SWF is unloaded holds that, not the SWF.
  const lossless = t.code === tags.DefineBitsLossless || t.code === tags.DefineBitsLossless2;
  const own = lossless || (copied && viewsSwf(t.code));
  const tag = bytes.subarray(t.offset, t.offset + t.length);
  if (t.code === tags.DefineBits || !t.long || t.length > SHARED_BITMAP_MOST) {
    return own
      ? readBitmap(new Uint8Array(tag), { ...t, offset: 0 }, tables)
      : readBitmap(bytes, t, tables);
  }

  const hash = sampledHash(t.code, tag);
  for (const entry of sharedBitmaps.get(hash) ?? []) {
    const definition = entry.definition.deref();
    if (definition && sameBytes(entry.tag, tag)) {
      return definition;
    }
  }

  const kept = own ? new Uint8Array(tag) : tag;
  const definition = own
    ? readBitmap(kept, { ...t, offset: 0 }, tables)
    : readBitmap(bytes, t, tables);
  share(sharedBitmaps, hash, { tag: kept, definition: new WeakRef(definition) });
  bitmapsGone.register(definition, { hash, tag: kept });
  return definition;
}

type LosslessBitmap = Extract<Bitmap, { type: "lossless" }>;

/**
 * Each lossless bitmap's pixels as last inflated, held weakly: a store made
 * of them holds them till its texture is made of them (BitmapStore's
 * `uploaded`), and they go once none does, to be inflated again from the
 * tag if they are wanted again. What Flash cannot read is remembered.
 */
const inflated = new WeakMap<LosslessBitmap, WeakRef<Uint32Array>>();
const unreadable = new WeakSet<LosslessBitmap>();
/**
 * The pixels of bitmaps a script or a new store wanted again after a
 * collection took theirs, kept from then on: a symbol instantiated over and
 * over would otherwise be inflated after each, up to some 10 ms for 1024 by
 * 1024. A texture made again, after going idle or with a lost context, does
 * not keep them: that would keep every bitmap shown after one lost context,
 * and it uploads them anyway, a cost of the same order.
 */
const wantedAgain = new WeakMap<LosslessBitmap, Uint32Array>();

/**
 * A lossless bitmap's pixels, inflated if nothing holds them; kept from then
 * on where they were inflated before and `keep` (wantedAgain).
 */
export function losslessPixels(definition: LosslessBitmap, keep = true): BitmapPixels {
  const { width, height, transparent } = definition;
  const held = wantedAgain.get(definition) ?? inflated.get(definition)?.deref();
  if (held) {
    return { width, height, transparent, pixels: held };
  }

  if (unreadable.has(definition)) {
    return INVALID_PIXELS;
  }

  const decoded = decodeLossless(definition);
  if (!decoded) {
    // Data that inflated once inflates again: what failed is memory, which a store must not
    // take for a bitmap Flash cannot read, 0 by 0 though it is not.
    if (inflated.has(definition)) {
      throw new RangeError("swf2es: a bitmap's pixels could not be inflated again");
    }

    unreadable.add(definition);
    return INVALID_PIXELS;
  }

  if (keep && inflated.has(definition)) {
    wantedAgain.set(definition, decoded.pixels);
  }

  inflated.set(definition, new WeakRef(decoded.pixels));
  return decoded;
}

/** A lossless bitmap's pixels if something holds them still, without inflating them. */
export function heldPixels(definition: LosslessBitmap): Uint32Array | null {
  return wantedAgain.get(definition) ?? inflated.get(definition)?.deref() ?? null;
}

/** Whether a lossless bitmap's pixels are kept for being wanted again after they went. */
export function keptPixels(definition: LosslessBitmap): boolean {
  return wantedAgain.has(definition);
}

/** The character of a bitmap tag's definition. */
function bitmapCharacter(definition: Bitmap): BitmapCharacter {
  const { id } = definition;
  switch (definition.type) {
    case "lossless":
      return {
        type: "bitmap",
        id,
        definition,
        get pixels() {
          return losslessPixels(definition);
        },
      };
    case "invalid":
      return { type: "bitmap", id, definition, pixels: INVALID_PIXELS };
    default:
      return { type: "bitmap", id, definition, pixels: null };
  }
}

/**
 * FNV-1a over the tag's code, its length and up to 256 of its bytes, evenly
 * apart: a match is told by comparing the bytes, so the hash need only
 * spread the tags, and a large one costs no pass of its own.
 */
function sampledHash(code: number, tag: Uint8Array): number {
  let hash = Math.imul(0x811c9dc5 ^ code, 0x01000193);
  hash = Math.imul(hash ^ tag.length, 0x01000193);
  const step = Math.max(1, Math.floor(tag.length / 256));
  for (let i = 0; i < tag.length; i += step) {
    hash = Math.imul(hash ^ tag[i], 0x01000193);
  }

  return hash >>> 0;
}

/** `entry` among those of `hash`: nearly always the only one, in an array of one, not of room for more. */
function share<T>(table: Map<number, T[]>, hash: number, entry: T): void {
  const list = table.get(hash);
  if (list) {
    list.push(entry);
  } else {
    table.set(hash, [entry]);
  }
}

/** FNV-1a over the tag's code and bytes. */
function tagHash(code: number, tag: Uint8Array): number {
  let hash = Math.imul(0x811c9dc5 ^ code, 0x01000193);
  for (let i = 0; i < tag.length; i++) {
    hash = Math.imul(hash ^ tag[i], 0x01000193);
  }

  return hash >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/** The shape a DefineShape tag defines, as another SWF defined it alike if one did. */
function shapeOf(
  bytes: Uint8Array,
  t: Tag,
  bitmap: (id: number) => BitmapCharacter | null,
  version: number,
): ShapeCharacter {
  const tag = bytes.subarray(t.offset, t.offset + t.length);
  const hash = tagHash(t.code, tag);
  for (const entry of sharedShapes.get(hash) ?? []) {
    const shared = entry.shape.deref();
    if (shared && sameBytes(entry.tag, tag)) {
      return shared;
    }
  }

  const shape = scanShape(bytes, t.code, t.offset, t.length);
  // Its bitmap fills' bitmaps, its lines' too, as the SWF has them now, which defines them before
  // the shapes that use them; a shape with any is the SWF's own, not shared.
  let bitmaps: Map<number, BitmapCharacter | null> | undefined;
  if (shape.bitmaps.length > 0) {
    bitmaps = new Map();
    for (const id of shape.bitmaps) {
      bitmaps.set(id, bitmap(id));
    }
  }

  // Its own copy: the shape outlives the SWF's bytes, in another library that shares it, or in
  // its own, kept by a domain the SWF's classes went into. Not slice(), a view where a host in
  // node gives a Buffer.
  const source = new Uint8Array(tag);
  const character = new TagShape(
    shape.id,
    { bounds: shape.bounds, edgeBounds: shape.edgeBounds },
    source,
    t.code,
    0,
    t.length,
    version,
    bitmaps,
  );
  if (!bitmaps) {
    share(sharedShapes, hash, { tag: source, shape: character.weak });
    sharedGone.register(character, { hash, tag: source });
  }

  return character;
}

/** What a SWF's timelines are read into: their store, and their names, each string once. */
interface Into {
  store: TimelineStore;
  strings: Map<string, string>;
  /** Whether what would view the SWF's bytes reads copies of its tags (copiesTags). */
  copied: boolean;
}

/** Whether a tag's character, or a timeline's stream, holds a view of its data, not what is read of it. */
function viewsSwf(code: number): boolean {
  switch (code) {
    case tags.DefineSound:
    case tags.DefineBinaryData:
    case tags.DefineFont4:
    case tags.DefineBitsJPEG2:
    case tags.DefineBitsJPEG3:
    case tags.DefineBitsJPEG4:
    case tags.SoundStreamBlock:
      return true;
    default:
      return false;
  }
}

/** The most bytes of a SWF's tags copied, and the part of the SWF they may be. */
const COPIED_MOST = 1 << 20;
const COPIED_PART = 1 / 4;

/**
 * Whether a SWF's sounds, images and data are copied out of it: views would
 * keep all of its bytes for as long as a domain its classes went into, which
 * may outlive it. Only where they are few of them, so that a large SWF
 * loads as fast and takes no more memory; and not an AVM1 one, whose actions
 * are read from its bytes as they run.
 */
function copiesTags(swf: Swf): boolean {
  let size = 0;
  for (const t of swf.tags) {
    if (viewsSwf(t.code)) {
      size += t.length;
    }
  }

  return size <= Math.min(COPIED_MOST, swf.bytes.length * COPIED_PART);
}

/** `read` of tag `t`, or of a copy of it alone if `copied`. */
function readTag<T>(
  read: (bytes: Uint8Array, t: Tag) => T,
  bytes: Uint8Array,
  t: Tag,
  copied: boolean,
): T {
  // Not slice(), which gives a view of a node Buffer.
  return copied
    ? read(new Uint8Array(bytes.subarray(t.offset, t.offset + t.length)), { ...t, offset: 0 })
    : read(bytes, t);
}

/**
 * Morphs by their tag's bytes, as shapes are: a SWF loaded again blends at
 * the ratios the first already blended, and its blends' layers are the
 * first's, which the renderer keeps the triangles of, so a tween a crowd of
 * loads plays is tessellated once at each ratio, not once a load. A morph
 * filled with a bitmap keeps to its SWF, whose bitmap it is (and whose
 * version alone tells whether that bitmap is smoothed). Held weakly: one no
 * library holds goes, with its blends, and its entry after it.
 */
const sharedMorphs = new Map<number, { tag: Uint8Array; morph: WeakRef<MorphCharacter> }[]>();
const morphsGone = new FinalizationRegistry<{ hash: number; tag: Uint8Array }>(({ hash, tag }) => {
  const list = sharedMorphs.get(hash)?.filter((entry) => entry.tag !== tag) ?? [];
  if (list.length > 0) {
    sharedMorphs.set(hash, list);
  } else {
    sharedMorphs.delete(hash);
  }
});

/** The morph a DefineMorphShape tag defines, as another SWF defined it alike if one did. */
function morphOf(
  bytes: Uint8Array,
  t: Tag,
  library: Map<number, Character>,
  version: number,
): MorphCharacter {
  const tag = bytes.subarray(t.offset, t.offset + t.length);
  const hash = tagHash(t.code, tag);
  for (const entry of sharedMorphs.get(hash) ?? []) {
    const shared = entry.morph.deref();
    if (shared && sameBytes(entry.tag, tag)) {
      return shared;
    }
  }

  const morph = readMorphShape(bytes, t.code, t.offset, t.length, version);
  // Neither end's records bring styles of their own (readMorphShape).
  const filled =
    morph.fills.some(({ start }) => start.type === "bitmap") ||
    morph.lines.some(({ start }) => start.fill?.type === "bitmap");
  if (filled) {
    return {
      type: "morph",
      id: morph.id,
      morph,
      blends: new Map(),
      bitmap: (id) => {
        const c = library.get(id);
        return c?.type === "bitmap" ? c : null;
      },
    };
  }

  // No reference to this SWF's library or bytes: another library can keep it after it is unloaded.
  const character: MorphCharacter = {
    type: "morph",
    id: morph.id,
    morph,
    blends: new Map(),
    bitmap: () => null,
  };
  const own = new Uint8Array(tag);
  share(sharedMorphs, hash, { tag: own, morph: new WeakRef(character) });
  morphsGone.register(character, { hash, tag: own });
  return character;
}

function timelineOf(
  bytes: Uint8Array,
  list: Tag[],
  frameCount: number,
  library: Map<number, Character>,
  jpeg: { tables: Uint8Array | null },
  actions: ActionList | null,
  // The SWF's version, which its shapes' bitmap fills are read by.
  version: number,
  into: Into,
  length?: number,
): Timeline {
  const avm1 = actions !== null;
  const ended = list.at(-1)?.code === tags.End;
  const last = list.length - (ended ? 2 : 1);
  // Each frame's commands, kind and argument in turn, until they go into the store.
  const frames: number[][] = [[]];
  const tagged: FrameName[] = [];
  const frameLabels = new Map<number, string>();
  const sounds = new Map<number, StartSound[]>();
  let head: SoundStreamHead | null = null;
  const blocks: SoundStreamBlock[] = [];
  const byFrame = new Map<number, number>();
  let scenes: SceneData | null = null;

  for (let index = 0; index < list.length; index++) {
    const t = list[index];
    const frame = frames[frames.length - 1];
    switch (t.code) {
      case tags.ShowFrame:
        // The last ShowFrame closes the current frame with no further commands to collect.
        if (index !== last) {
          frames.push([]);
        }
        break;
      case tags.PlaceObject:
      case tags.PlaceObject2:
      case tags.PlaceObject3:
      case tags.PlaceObject4:
        frame.push(
          PLACE,
          into.store.places.add(readPlace(bytes, t, actions ?? undefined), into.strings),
        );
        break;
      case tags.RemoveObject:
      case tags.RemoveObject2:
        frame.push(REMOVE, readRemove(bytes, t));
        break;
      case tags.DoAction:
        if (avm1 && t.length > 0) {
          frame.push(ACTIONS, t.offset);
        }
        break;
      case tags.FrameLabel: {
        const name = readFrameLabel(bytes, t);
        tagged.push({ name, frame: frames.length });
        // A frame may have aliases: gotos find every name, currentFrameLabel the first.
        if (!frameLabels.has(frames.length)) {
          frameLabels.set(frames.length, name);
        }
        break;
      }
      case tags.StartSound:
      case tags.StartSound2: {
        const list = sounds.get(frames.length) ?? [];
        list.push(readStartSound(bytes, t));
        sounds.set(frames.length, list);
        break;
      }
      case tags.SoundStreamHead:
      case tags.SoundStreamHead2:
        head ??= readSoundStreamHead(bytes, t);
        break;
      case tags.SoundStreamBlock:
        // A block before the head, or a second on a frame, has no place in the stream.
        if (head && !byFrame.has(frames.length)) {
          byFrame.set(frames.length, blocks.length);
          blocks.push(readSoundStreamBlock(bytes, t, head.format));
        }
        break;
      case tags.DefineSceneAndFrameLabelData:
        scenes = readSceneData(bytes, t);
        break;
      case tags.DefineShape:
      case tags.DefineShape2:
      case tags.DefineShape3:
      case tags.DefineShape4: {
        // Its bitmap fills' bitmaps, which a SWF defines before the shapes that use them.
        const bitmap = (id: number) => {
          const c = library.get(id);
          return c?.type === "bitmap" ? c : null;
        };
        const shape = shapeOf(bytes, t, bitmap, version);
        library.set(shape.id, shape);
        break;
      }
      case tags.DefineMorphShape:
      case tags.DefineMorphShape2: {
        const morph = morphOf(bytes, t, library, version);
        library.set(morph.id, morph);
        break;
      }
      case tags.DefineSprite: {
        const sprite = readSprite(bytes, t);
        library.set(sprite.id, {
          type: "sprite",
          id: sprite.id,
          timeline: timelineOf(
            bytes,
            sprite.tags,
            sprite.frameCount,
            library,
            jpeg,
            actions,
            version,
            into,
            t.length - 4,
          ),
          grid: null,
        });
        break;
      }
      case tags.DefineButton:
      case tags.DefineButton2: {
        const button = readButton(bytes, t);
        for (const record of button.records) {
          // A copy, not a view that would keep the whole SWF's bytes.
          record.filters = record.filters && new Uint8Array(record.filters);
        }

        library.set(button.id, {
          type: "button",
          id: button.id,
          records: button.records,
          trackAsMenu: button.trackAsMenu,
          sounds: null,
          grid: null,
        });
        break;
      }
      case tags.DefineButtonSound: {
        const given = readButtonSound(bytes, t);
        const button = library.get(given.id);
        if (button?.type === "button") {
          button.sounds = given.sounds;
        }
        break;
      }
      case tags.DefineScalingGrid: {
        const { id, grid } = readScalingGrid(bytes, t);
        const symbol = library.get(id);
        if (symbol?.type === "sprite" || symbol?.type === "button") {
          symbol.grid = {
            xMin: grid.xMin / 20,
            yMin: grid.yMin / 20,
            xMax: grid.xMax / 20,
            yMax: grid.yMax / 20,
          };
        }
        break;
      }
      case tags.DefineFont:
      case tags.DefineFont2:
      case tags.DefineFont3: {
        const font = readFont(bytes, t);
        library.set(font.id, {
          type: "font",
          id: font.id,
          name: font.name,
          bold: font.bold,
          italic: font.italic,
          font,
        });
        break;
      }
      case tags.DefineFontInfo:
      case tags.DefineFontInfo2: {
        const info = readFontInfo(bytes, t);
        const font = library.get(info.id);
        if (font?.type === "font") {
          font.name = font.font.name = info.name;
          font.bold = font.font.bold = info.bold;
          font.italic = font.font.italic = info.italic;
          for (let i = 0; i < Math.min(info.codes.length, font.font.glyphs.length); i++) {
            font.font.glyphs[i].code = info.codes[i];
          }
        }
        break;
      }
      case tags.DefineFontAlignZones: {
        const { id, csmHint } = readFontAlignZones(bytes, t);
        const font = library.get(id);
        if (font?.type === "font") {
          font.font.csmHint = csmHint;
        }
        break;
      }
      case tags.CSMTextSettings: {
        const csm = readCsmTextSettings(bytes, t);
        const text = library.get(csm.id);
        if (text?.type === "static" || text?.type === "text") {
          text.csm = csm;
        }
        break;
      }
      case tags.DefineFont4: {
        const font = readTag(readFont4, bytes, t, into.copied);
        library.set(font.id, {
          type: "fontCff",
          id: font.id,
          name: font.name,
          bold: font.bold,
          italic: font.italic,
          font,
        });
        break;
      }
      case tags.DefineText:
      case tags.DefineText2: {
        const definition = readStaticText(bytes, t);
        library.set(definition.id, { type: "static", id: definition.id, definition });
        break;
      }
      case tags.DefineEditText: {
        const definition = readEditText(bytes, t);
        const font = definition.fontId === null ? null : library.get(definition.fontId);
        library.set(definition.id, {
          type: "text",
          id: definition.id,
          definition,
          font: font?.type === "font" ? font : null,
        });
        break;
      }
      case tags.DefineBinaryData: {
        const { id, data } = readTag(readBinaryData, bytes, t, into.copied);
        library.set(id, { type: "binary", id, data });
        break;
      }
      case tags.DefineVideoStream: {
        // AVM1 places a box for a live camera. Embedded VideoFrame tags are not decoded.
        if (avm1) {
          const definition = readVideoStream(bytes, t);
          library.set(definition.id, { type: "video", ...definition, views: new Set() });
        }
        break;
      }
      case tags.DefineSound: {
        const definition = readTag(readSound, bytes, t, into.copied);
        library.set(definition.id, { type: "sound", id: definition.id, definition });
        break;
      }
      case tags.JPEGTables:
        jpeg.tables = bytes.slice(t.offset, t.offset + t.length);
        break;
      default:
        if (isBitmapTag(t.code)) {
          const definition = sharedBitmap(bytes, t, jpeg.tables, into.copied);
          library.set(definition.id, bitmapCharacter(definition));
        }
    }
  }

  // An AVM1 timeline has as many frames as its ShowFrame tags end, whatever
  // its header says, as Flash plays and loops one (the corpus's
  // looping_real_*): what follows the last places nothing, and its actions
  // run with the last frame where the timeline loops, and once after it, as
  // the clip stops there, where it does not (`tail`): a timeline of one
  // frame, or without an End tag (adl, and the corpus's `looping_child_*`).
  // An AS3 one has as many as its header says, but plays only as far as
  // its ShowFrame tags end, and loops from there only with an End tag, as
  // the root does too (adl, and the corpus's `missing_frame_scripts`).
  const loops = ended;
  // The frames ShowFrame tags end: what follows the last opens one more.
  let played = list[last]?.code === tags.ShowFrame ? frames.length : frames.length - 1;
  let tail: number[] = [];
  if (!avm1) {
    frames.length = Math.max(1, Math.min(frames.length, frameCount || 1));
    played = Math.max(1, Math.min(played, frames.length));
    while (frames.length < (frameCount || 1)) {
      frames.push([]);
    }
  } else if (list[last]?.code !== tags.ShowFrame) {
    const after = frames.length > 1 ? frames[frames.length - 1] : [];
    for (let c = 0; c < after.length; c += 2) {
      if (after[c] === ACTIONS) {
        tail.push(after[c + 1]);
      }
    }

    frames.length = Math.max(1, frames.length - 1);
    if (loops && frames.length > 1) {
      for (const tag of tail) {
        frames[frames.length - 1].push(ACTIONS, tag);
      }

      tail = [];
    }
  }

  // Scene data counts frames from 0; a frame name from 1, as scripts do.
  const named = (list: { frame: number; name: string }[]) =>
    list.map(({ frame, name }) => ({ name, frame: frame + 1 }));
  // Scene data that names no scene is none, as Flash reads it; its first
  // scene starts the timeline whatever frame it gives.
  const data = (scenes as SceneData | null)?.scenes.length ? (scenes as SceneData) : null;
  const labels = data ? named(data.labels).sort((a, b) => a.frame - b.frame) : tagged;
  const sceneList = data ? named(data.scenes) : UNNAMED_SCENE;
  if (data) {
    sceneList[0].frame = 1;
  }

  const gotoLabels = labels.length > 0 ? labels : tagged;
  return {
    store: into.store,
    first: into.store.addFrames(frames),
    frameCount: frames.length,
    labels: labels.length > 0 ? labels : NO_LABELS,
    gotoLabels: gotoLabels.length > 0 ? gotoLabels : NO_LABELS,
    frameLabels: frameLabels.size > 0 ? frameLabels : NO_FRAME_LABELS,
    scenes: sceneList,
    sounds: sounds.size > 0 ? sounds : NO_SOUNDS,
    stream: head && blocks.length > 0 ? { head, blocks, byFrame } : null,
    loops,
    played: avm1 ? frames.length : played,
    tail: tail.length > 0 ? tail : NO_TAIL,
    length,
  };
}

/** The characters a SWF defines, and its root timeline. */
export function readLibrary(swf: Swf, deviceFonts?: DeviceFontProvider): Library {
  const characters = new Map<number, Character>();
  // An AVM1 SWF's action blocks, which its places' clip actions are among.
  const actions = isAs3(swf) ? null : readActions(swf);
  const into = {
    store: new TimelineStore(),
    strings: new Map<string, string>(),
    copied: actions === null && copiesTags(swf),
  };
  const root = timelineOf(
    swf.bytes,
    swf.tags,
    swf.frameCount,
    characters,
    { tables: null },
    actions,
    swf.header.version,
    into,
  );
  into.store.seal();
  const fonts = new FontSet(deviceFonts);
  for (const c of characters.values()) {
    if (c.type === "font") {
      fonts.add(c.font);
    }
  }

  return {
    characters,
    root,
    classes: new Map(),
    construct: null,
    constructLater: null,
    constructPlaced: null,
    uncaught: null,
    removing: null,
    fonts,
    version: swf.header.version,
    sounds: null,
    actions,
  };
}
