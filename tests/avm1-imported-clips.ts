// A SWF that places imported sprites with clip actions of its own beside a
// local one's: each event's block is the placing SWF's, while the sprite's
// frames, its #initclip and the clips its own timeline places run their own
// SWF's. The library has more blocks before its own than the importer, so a
// block looked up in the wrong SWF is another or none. One library places
// what it imports in turn. The player's case of it is traced in Flash.
import { ButtonCondition, ClipEvent } from "../packages/format/dist/index.js";
import { flashAssembler, script } from "./avm1-script.ts";
import * as w from "./swf-writer.ts";

const actions = (source: string, version: number) => [
  ...script(source, version)(flashAssembler()).end().bytes(),
];

const act = (source: string, version: number) => w.doAction(actions(source, version));

/** ImportAssets, as SWFs up to 7 have it, or ImportAssets2. */
export function imports(version: number, url: string, assets: [number, string][]): Uint8Array {
  if (version >= 8) {
    return w.importAssets(url, assets);
  }

  const body = new w.BitWriter().string(url).u16(assets.length);
  for (const [id, name] of assets) {
    body.u16(id).string(name);
  }

  return w.tag(57, body.done());
}

/** The events that come without the user, by name; initialize and construct are SWF 6's. */
const EVENTS: [number, string][] = [
  [ClipEvent.load, "load"],
  [ClipEvent.enterFrame, "enterFrame"],
  [ClipEvent.unload, "unload"],
  [ClipEvent.initialize, "initialize"],
  [ClipEvent.construct, "construct"],
];

/** CLIPACTIONS for each event of EVENTS, each block tracing `by`, the event and the clip's name. */
function clipActions(version: number, by: string): Uint8Array {
  const events = EVENTS.filter(([event]) => version >= 6 || event <= ClipEvent.data);
  return w.clipActions(
    version,
    events.map(([events, name]) => ({
      events,
      actions: actions(`trace("${by} ${name} " + this._name + " " + this.own);`, version),
    })),
  );
}

const sprite = (id: number, tags: Uint8Array[]) =>
  w.sprite(id, 1, [...tags, w.showFrame(), w.end()]);

const movie = (version: number, frameCount: number, tags: Uint8Array[]) =>
  w.swf({
    version,
    width: 40,
    height: 40,
    frameRate: 24,
    frameCount,
    tags: [
      ...(version >= 8 ? [w.fileAttributes(false)] : []),
      w.backgroundColor(0xffffff),
      ...tags,
      w.end(),
    ],
  });

/** A SWF and the files beside it that it loads. */
interface Movie {
  swf: Uint8Array;
  files: Record<string, Uint8Array>;
}

/**
 * The SWF of `version` and the files it imports from, named after `prefix`:
 * a box placed by PlaceObject2 and, from SWF 8, PlaceObject3, a local
 * sprite as they are, a wrap whose own timeline places a box of a third
 * SWF, a box attached, from SWF 6, as Flash's SWF 5 attaches no imported
 * one, and one duplicated.
 */
export function importedClips(version: number, prefix: string): Movie {
  const init = (id: number, source: string) =>
    version >= 6 ? [w.doInitAction(id, actions(source, version))] : [];
  const deep = movie(version, 1, [
    sprite(1, [act(`trace("deep filler");`, version), act(`trace("deep filler");`, version)]),
    sprite(2, [act(`this.own = "deep"; trace("deep frame " + this._name);`, version)]),
    w.exportAssets([[2, "Deep"]]),
    w.showFrame(),
  ]);
  const library = movie(version, 1, [
    sprite(1, [
      ...Array.from({ length: 9 }, () => act(`trace("library filler");`, version)),
      w.place({
        depth: 1,
        character: 1,
        clipActions: w.clipActions(version, [
          { events: ClipEvent.load, actions: actions(`trace("library filler");`, version) },
        ]),
      }),
    ]),
    sprite(3, []),
    sprite(2, [
      act(`this.own = "library"; trace("library frame " + this._name);`, version),
      w.place({
        depth: 1,
        character: 3,
        name: "inner",
        clipActions: clipActions(version, "library"),
      }),
    ]),
    ...init(2, `_global.inits = "library";`),
    imports(version, `${prefix}-deep.swf`, [[20, "Deep"]]),
    sprite(4, [
      act(`trace("library wrap frame " + this._name);`, version),
      w.place({
        depth: 1,
        character: 20,
        name: "deep",
        clipActions: clipActions(version, "library"),
      }),
    ]),
    w.exportAssets([
      [2, "Box"],
      [4, "Wrap"],
    ]),
    w.showFrame(),
  ]);
  const placed = (depth: number, character: number, name: string, visible?: boolean) =>
    w.place({ depth, character, name, visible, clipActions: clipActions(version, "main") });
  const removed = version >= 8 ? [1, 2, 3, 4] : [1, 2, 3];
  const swf = movie(version, 4, [
    imports(version, `${prefix}-library.swf`, [
      [9, "Box"],
      [10, "Wrap"],
    ]),
    sprite(5, [act(`this.own = "main"; trace("main frame " + this._name);`, version)]),
    ...init(5, `_global.inits += " main";`),
    placed(1, 5, "local"),
    placed(2, 9, "box"),
    placed(3, 10, "wrap"),
    ...(version >= 8 ? [placed(4, 9, "box3", true)] : []),
    act(`trace("main frame 1 " + _global.inits);`, version),
    w.showFrame(),
    act(
      `trace("main frame 2");
${version >= 6 ? `attachMovie("Box", "attached", 10);` : ""}
box.duplicateMovieClip("copy", 11);
wrap.deep.duplicateMovieClip("deeper", 12);`,
      version,
    ),
    w.showFrame(),
    w.showFrame(),
    act(`copy.removeMovieClip(); trace("main frame 4"); stop();`, version),
    ...removed.map((depth) => w.remove(depth)),
    w.showFrame(),
  ]);

  return {
    swf,
    files: {
      [`${prefix}-library.swf`]: library,
      [`${prefix}-deep.swf`]: deep,
    },
  };
}

/** Variables loaded into an imported sprite whose place has a clip action for them. */
export function importedData(version: number, prefix: string): Movie {
  const library = movie(version, 1, [
    sprite(
      1,
      Array.from({ length: 3 }, () => act(`trace("library filler");`, version)),
    ),
    sprite(2, []),
    w.exportAssets([[2, "Box"]]),
    w.showFrame(),
  ]);
  const swf = movie(version, 1, [
    imports(version, `${prefix}-library.swf`, [[9, "Box"]]),
    w.place({
      depth: 1,
      character: 9,
      name: "box",
      clipActions: w.clipActions(version, [
        {
          events: ClipEvent.data,
          actions: actions(`trace("data " + this._name + " " + this.loaded);`, version),
        },
      ]),
    }),
    act(`trace("main"); box.loadVariables("${prefix}.txt"); stop();`, version),
    w.showFrame(),
  ]);

  return {
    swf,
    files: {
      [`${prefix}-library.swf`]: library,
      [`${prefix}.txt`]: new TextEncoder().encode("&loaded=yes"),
    },
  };
}

/** The user's events, by name. */
const INPUT = [
  "mouseDown",
  "mouseUp",
  "keyDown",
  "keyUp",
  "press",
  "release",
  "releaseOutside",
  "rollOver",
  "rollOut",
  "dragOver",
  "dragOut",
  "keyPress",
] as const;

/** What a user does on it: the pointer moved, pressed and let go at places of the stage, and keys typed. */
export const INPUT_STEPS: (
  | [type: "move" | "down" | "up", x: number, y: number]
  | [type: "key", key: string]
)[] = [
  ["move", 100, 90],
  ["move", 40, 40],
  ["down", 40, 40],
  ["up", 40, 40],
  ["down", 40, 40],
  ["move", 100, 90],
  ["move", 40, 40],
  ["move", 100, 90],
  ["up", 100, 90],
  ["move", 140, 40],
  ["down", 140, 40],
  ["up", 140, 40],
  ["down", 140, 40],
  ["move", 100, 90],
  ["move", 140, 40],
  ["move", 100, 90],
  ["up", 100, 90],
  ["move", 140, 40],
  ["move", 40, 140],
  ["down", 40, 140],
  ["up", 40, 140],
  ["key", "a"],
  ["key", "b"],
];

/** What each event told under them in Flash Player 32's plug-in, in SWF 6 and 8. */
export const INPUT_TOLD = [
  "local rollOver",
  "imported mouseDown",
  "local mouseDown",
  "local press",
  "imported mouseUp",
  "local mouseUp",
  "local release",
  "imported mouseDown",
  "local mouseDown",
  "local press",
  "local dragOut",
  "local dragOver",
  "local dragOut",
  "imported mouseUp",
  "local mouseUp",
  "local releaseOutside",
  "imported rollOver",
  "imported mouseDown",
  "local mouseDown",
  "imported press",
  "imported mouseUp",
  "local mouseUp",
  "imported release",
  "imported mouseDown",
  "local mouseDown",
  "imported press",
  "imported dragOut",
  "imported dragOver",
  "imported dragOut",
  "imported mouseUp",
  "local mouseUp",
  "imported releaseOutside",
  "imported rollOver",
  "imported rollOut",
  "button rollOver",
  "imported mouseDown",
  "local mouseDown",
  "button press",
  "imported mouseUp",
  "local mouseUp",
  "button release",
  "imported keyDown",
  "local keyDown",
  "local keyPress",
  "imported keyUp",
  "local keyUp",
  "imported keyDown",
  "local keyDown",
  "imported keyPress",
  "imported keyUp",
  "local keyUp",
];

/** A sprite of an area to press, an actions' tag before it moving the blocks' numbers on. */
const area = (id: number, shape: number, version: number) =>
  sprite(id, [act("var own = 1;", version), w.place({ depth: 1, character: shape })]);

const square = (id: number) =>
  w.shape({
    id,
    bounds: [0, 1600, 0, 1600],
    fills: [0x336699],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [1600, 0] },
          { line: [1600, 1600] },
          { line: [0, 1600] },
          { line: [0, 0] },
        ],
      },
    ],
  });

/**
 * A stage of 200 pixels a side with a local sprite at its top left, an
 * imported one at its top right, each 80 pixels a side and with a clip
 * action for each of the user's events, keyPress's key an `a` and a `b`,
 * and an imported button at its bottom left, whose blocks are its
 * library's. `say` defines `_global.say`, which each event is told to.
 */
export function importedInput(version: number, prefix: string, say: string): Movie {
  const sized = (tags: Uint8Array[]) =>
    w.swf({
      version,
      width: 200,
      height: 200,
      frameRate: 24,
      frameCount: 1,
      tags: [
        ...(version >= 8 ? [w.fileAttributes(false, true)] : []),
        ...tags,
        w.showFrame(),
        w.end(),
      ],
    });
  const clip = (depth: number, character: number, name: string, tx: number, key: number) =>
    w.place({
      depth,
      character,
      name,
      matrix: { tx },
      clipActions: w.clipActions(
        version,
        INPUT.map((event) => ({
          events: ClipEvent[event],
          ...(event === "keyPress" ? { key } : {}),
          actions: actions(`_global.say(this._name + " ${event}");`, version),
        })),
      ),
    });
  const on = (condition: number, name: string) => ({
    conditions: condition,
    actions: actions(`_global.say("button ${name}");`, version),
  });
  const library = sized([
    square(1),
    area(2, 1, version),
    w.button2(3, 1, [
      on(ButtonCondition.idleToOverUp, "rollOver"),
      on(ButtonCondition.overUpToOverDown, "press"),
      on(ButtonCondition.overDownToOverUp, "release"),
    ]),
    w.exportAssets([
      [2, "Area"],
      [3, "Button"],
    ]),
  ]);
  const swf = sized([
    act(say, version),
    imports(version, `${prefix}-library.swf`, [
      [9, "Area"],
      [10, "Button"],
    ]),
    square(1),
    area(5, 1, version),
    clip(1, 5, "local", 0, 97),
    clip(2, 9, "imported", 2000, 98),
    w.place({ depth: 3, character: 10, name: "button", matrix: { ty: 2000 } }),
  ]);

  return { swf, files: { [`${prefix}-library.swf`]: library } };
}
