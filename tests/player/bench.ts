// Times the player on a synthetic SWF in headless Chrome: a few shape characters placed many times
// over, some moving each frame, some turning (which draws their lines again), a few replaced; what
// a busy timeline does. Prints the median and p90 of a frame's tick (the timeline), draw (the walk
// of the display list, the plan and its GL calls) and gl (the wait for GL to finish them) after the
// first frames warm up. Chrome's software GL draws by default, so the draw is CPU time that
// compares run to run on one machine; --gpu lets Chrome use the machine's GPU, for what a user
// would see, and the output names which drew.
//
// --antialias makes the renderer multisampled, as a host made with
// `antialias: true`: what blends and filters resolve of it counts in the
// draw and gl.
//
// --rig N plays instead N instances of one animated character, a sprite of
// 12 outlined parts that turn and swell on a loop of 24 frames, all in
// step, as a game's crowd of the same creature does: what the lines cost
// when only their transforms change. --swap has each part taken off and
// another put in its place on every frame instead, as a frame-by-frame
// timeline does: what changing children costs.
// --fresh has the parts swell to a new size on every frame, never coming
// round again, so each frame strokes their lines anew: new contexts for the
// renderer to take on, as objects that turn and stretch in a game give it.
// --blurred has each place write a blur on the part too, as a tween of a
// filtered part writes its filters on every frame: each part filtered on
// its own, run again as it turns. --glide has the parts slide instead of
// turning, a move alone, whose filters' output is kept. --filtered K
// blurs only every K-th part, as --blurred does all: each filter ends a
// run, which then draws only the parts between two, as in a game's
// creatures with a glow on every few parts.
// The rig has 12 parts, so any K of 12 or more blurs the first alone.
// --added adds the blurred parts to what is below (blend mode add), as a
// game's glowing effects do.
// --colored gives the blurred parts a colour transform, an alpha and
// offsets, which their chain's last pass applies to what the blur made;
// --fade changes the alpha on every frame, as a tween fades a creature.
//
// --pulse plays instead N rigs whose 12 parts are curved outlines, half of
// them swelling and shrinking a little as they turn, the others squashed
// one way, flipping as they turn about, as a game's creatures breathe and
// turn: each frame a new stretch for the lines, coming round again only
// with the loop, of --loop K frames (96). Their lines are --line W twips
// wide (1, a hairline's width on the screen, as most of a game's are).
// --squash F places each rig squashed to F of its height, so that its
// parts turn inside a parent scaled unevenly, as a game's limbs do inside
// a body squashed for a pose: each turn a stretch of its own.
// --pace MS waits that many milliseconds after each frame, so that what is
// kept by age (lines idle, scene/lines.ts) ages between the loop's turns.
//
// --masks N plays instead N panels of a scrolling list, each a sprite of
// 20 rows clipped by a rectangle on the timeline (clipDepth), the rows
// sliding up a little each frame, as a game's inventory, chat or shop
// does: what the stencil masks cost. --unmasked places the rectangle as a
// plain shape instead, the same art with no mask, which bounds what any
// cheaper clip (a scissor) could gain.
//
// --masked-filters N plays instead N sprites, each with a glow or a drop shadow under a script's
// mask of its own, a disc beside it on the stage: what a filtered object's kept output costs when
// its mask is drawn into it before the filters run. --mask-mode says what moves each frame:
// moving (the masks, against their sprites; the default), together (the sprites and their masks,
// by a script, alike), parent (a holder each pair is in), static (nothing, but a marker), the
// two alpha-moving and alpha-static (as moving and static with both cached as bitmaps, so that
// the masks clip by their alpha), or unmasked (as moving with no mask set, the discs drawn).
// --mask-offset P stands each mask P pixels right of its sprite (0), as masks seldom stand on
// their objects' origins: a fraction of a pixel, whose offset on the stage rounds otherwise
// from frame to frame as the two move.
//
// --blends N plays instead N shapes alone in a blend mode each, over bands
// of colour: half filled with a bitmap, half with a colour part clear, in
// add, screen, multiply, lighten, overlay and hard light in turn, every
// other one gliding each frame, as a game's effects and tinted art are:
// what a blend mode costs an object that is one fill. --blend-fills K cuts
// the coloured ones into K fills that meet, as a SWF's art in a blend
// mode often is; --blend-clips puts each shape in a clip of its own, which
// takes the blend mode, as a SWF usually blends its art; --blend-fresh
// draws under each shape in its clip the other in invert, which the shape
// reads as its mode left it (SceneList.below). --blend-after F
// draws the shapes normally till frame F, which gives each its blend mode,
// as a script sets one on art drawn for a while (a part asked to be looked
// into after its geometry's arrays were let go of: Parts.markFlat).
//
// --hover holds the mouse still over the stage's middle, as a user's often
// is, for what a SWF with scripts does for it each frame: with --scripted
// only, as the other SWFs have no scripts, and so no pointer.
//
// --idle K renders K times more after each frame with no tick between, as
// a host that draws on every animation frame does, and times those apart.
//
// --toggle N plays instead N text fields and N sprites drawn by Graphics,
// all taken off the list on one frame and put back on the next, as a
// pool's objects or a panel shown and hidden: what coming back costs.
// --toggle-static N does the same with N static texts of 24 glyphs and N
// shapes, the timeline's: what leaving costs, with glyphs that share a
// font's fills.
//
// --counts counts what the frames ask of GL (perFrame in --json's
// output), each call wrapped: left out, the frames are timed unwrapped.
//
// --scripted N plays instead N rigs whose 12 parts are clips of a class
// with a frame script, each frame taken off and new ones put in their
// place, turning and swelling; each new part's script calls a method on
// the root that looks its colour up and sets its colorTransform, as a
// game's animated characters colour their parts: what constructing
// objects, their events and frame scripts, and their lines cost. --still
// keeps the parts, moving them instead, on a root of two frames each with a
// script, so that every frame's scripts take two rounds: what walking a
// deep tree of scripted clips for frame scripts that rarely run costs.
//
// --branches N places N coloured branches of 128 shapes. A quarter replace
// one child each frame; the rest stay still, as scenery beside animated art.
// --toggle-branches N removes and reattaches those N branches every --toggle-every K frames.
//
// --still-crowd N plays instead a large scene that mostly stands still: N clips of 12 outlined
// shapes, in 8 groups, as a crowded room's scenery and idle characters are, of which one in 32
// plays, moving one part and swapping another's shape each frame, as a few animated characters
// do: what walking a scene costs when 1% of its objects change (docs/renderer.md, "Spans").
//
// --town N plays instead a busy town: N characters, each of its own parts
// (outlined in hairlines, as a game's are), on loops of different lengths:
// every eighth one's body breathing, a uniform pulse of a few percent, limbs that turn
// and swing, one that turns about (squashed across, then mirrored), a hand
// whose timeline swaps its shape on every frame, and a glowing weapon; half
// of them mirrored, every fourth glowing whole, every third walking to and
// fro, all of them clips of a class with frame scripts. Among
// them scenery: N clips of eight clips of two shapes, every fourth glowing,
// every fifth pulsing. What a crowded town's characters cost: new lines for
// new stretches, filters and the frame's walks.
//
// --timelines N plays instead N sprites of their own, each a timeline of
// --loop K frames (240) on which 12 parts move on every frame, every third
// fading too, each named where first placed, as a SWF's tweened animations
// are once laid out frame by frame: what its timelines hold in memory (with
// --allocs, after a full collection) and what playing them costs.
// --apart gives each sprite's parts a swell of their own phase, so that no two sprites draw their
// outlines at one scale in a frame, as instances of an animation started apart do: each stroke
// made at a scale is then one sprite's, drawn for a frame or a few and again a loop later.
//
// --pipelined waits for the GPU only every 30 frames, not after each, so
// that its work goes on behind the next frames' as a page's does: the
// frames' mean is then the slower of the page's and the GPU's share, where
// the median of each part is the page's alone. With --swf only what the SWF
// reads itself waits for the GPU, at the SWF's own pace: how long a
// readback stalls on a page.
//
// --scroll N plays instead a BitmapData of N by N shown in a Bitmap, into
// which a script draws a sprite of drifting dots each frame and then
// scrolls it a pixel up, as a preloader's trail of rising sparks does: a
// draw on the GPU followed by an operation on the store's pixels, which
// must not bring them back from the GPU each frame (with --counts,
// perFrame.readbacks).
//
// --triangles N plays instead a script that clears a Graphics and draws N
// textured triangles again on every frame, their vertices turning, with
// drawTriangles and a smoothed, repeating bitmap fill, as a 3D engine draws
// its meshes: what drawing them anew each frame costs, and whether it
// leaks. --culled has it cull half of them.
//
// --avatar N plays instead a script that each frame draws an avatar of N
// parts, wobbly outlines of curves filled with colours, gradients and a
// bitmap and lined, into a new BitmapData of 620 by 860 with
// drawWithQuality at BEST, four samples a side, and reads a pixel, as a game
// draws its characters' portraits: --filtered K gives K parts a glow or a
// shadow, --changing adds a part filled with a bitmap the script changes
// every frame. The avatar moves by whole pixels, so the same drawing
// lands in different places. --pose-frames N moves it a quarter pixel
// vertically every N frames, changing the drawing itself.
//
// --node plays the scene in node instead of Chrome, BitmapData's draws on
// the CPU (@swf2es/player/cpu), at each count of threads besides node's own
// in --threads (0,1,3,7 by default), --runs R (3) runs of each interleaved:
// each draw's time, the frames', the CPU time of every thread a frame, the
// speedup over one thread, the threads' start and memory, and what a shared
// draw posts to them (bench-node.ts). --digest adds a digest of every draw's
// pixels, which must be the same at every count of threads, and is for a
// change to the kernel that means to keep them to compare with one before.
// --node --stage times a stage capture each frame (--digest hashes it). It accepts
// a scene or --swf FILE. --resolution R sets its output pixels per stage pixel.
//
// --drawer gpu|cpu|auto selects the WebGL view (default), a CPU drawer
// for BitmapData draws, or the WebGL view's automatic choice. The stage
// stays on WebGL. Use --gpu to run WebGL on the machine's GPU. --threads N
// gives the CPU's draws N Web Workers besides the page's thread, as the
// desktop app's --raster-threads gives its automatic drawer.
//
// --readback-add snapshots the outline before additive composition.
// --readback-width W scales the bitmap and art together from 546 pixels
// wide. --readback-cycle repeats a pattern of R (read) and U (show with
// no read). --readback-fresh draws a new parent around the same art each
// frame so the heuristic only has its recent history to go by.
//
// --readback N plays instead a script that each frame makes a new
// BitmapData of 546 by 693, transparent (--opaque: opaque) and clear,
// draws a filled and lined outline of N edges into it, asks its
// getColorBoundsRect(0xFF000000, 0, false) and reads those pixels by
// copyPixelsToByteArray into a little-endian ByteArray after a 54-byte
// header, as a SWF that writes an image of its art each frame does: a
// fresh bitmap's texture, a draw on the GPU, its readback and a scan.
//
// --blended-draws N plays instead a script that each frame draws N objects,
// each a new parent around 40 ellipses filled with gradients, into new
// BitmapDatas of 580 by 600 with BlendMode.ADD, and reads a pixel of each:
// draws that need their pixels on the CPU, of objects the automatic drawer
// has not seen (docs/cpu-raster.md, "Trying the automatic drawer"). --parts
// P gives them P ellipses, --paint solid colours or a bitmap that changes
// each frame (every eighth ellipse), --filtered K a glow to K of them, and
// --kept draws the same object each time. --icons K adds K small ones a
// frame, each new too, which the CPU draws in well under a millisecond;
// alone with --blended-draws 0. --backdrop B moves B gradient ellipses the
// stage's size behind it all: with --pipelined a readback waits for them.
// --shown shows each bitmap in a Bitmap instead of reading it, --layer draws
// them all into one bitmap the stage's size, cleared each frame (--trail:
// faded by colorTransform, as a trail of particles is) and read once or shown,
// and --in MODE draws in another blend mode.
// It gives the first ten frames too, in which the drawer learns, and
// --json every tick.
//
// --tiles N plays instead a scene of N parts in nested clips, shapes filled
// with colours, gradients and bitmaps, half of them lined and one in a
// hundred glowing, of which a script takes a picture every --every K frames
// (6), the first of them included: at --tile-scale S (5) times its 960 by
// 495, at four samples a side, in tiles of --tile-size P pixels (512), each a
// new BitmapData drawn into and read, as a page saves a large scene as an
// image. The last tile of a row and of a column is cut short, so that one
// object is drawn at up to four sizes. It gives each capture's tick.
//
// --small-draws N plays instead a script that draws N new objects of
// --parts P shapes (4), each into a small new bitmap of its own, every
// --burst-every B frames (120), the first of them included, and then copies
// one of those bitmaps onto a sheet every --every K frames (3), as a game
// may draw its icons once and copy from each as it is first needed:
// the CPU needs the pixels then, which WebGL gives back once it is through
// with its frames. --at-once copies each as it is drawn, --shown shows them
// in Bitmaps and never reads one. --backdrop B moves B gradient ellipses the
// stage's size behind it all: with --pipelined a readback waits for them.
//
// --stamps N plays instead a stage-sized BitmapData shown in a Bitmap,
// into which a script draws N small shapes each frame, each at a place of
// its own, and never reads it, as a game stamps its blood and decals into
// its level's backdrop: what a draw costs that only shows (with --counts,
// perFrame.readbacks).
//
// --pen N plays instead a project player's pen: each frame a script
// clears a Shape and draws N filled and lined dots and N lines into it,
// stamps it into a stage-sized BitmapData, and moves N/4 sprites inside a
// scrolled pane, asking each its getRect on the stage, as a player keeps
// its sprites on the stage; 500 sprites it made stay off the display list
// with a listener for a frame's events, as an editor keeps its hidden
// parts. What drawing a pen's strokes anew and measuring sprites costs,
// and allocates (with --allocs).
//
// --text N plays instead N TextFields of an embedded font, with advanced
// anti-aliasing (--normal: normal), white and black at four sizes; each
// frame a tenth of them take new text and a seventh move half a pixel:
// what drawing text, and drawing it again, costs. --device makes them
// fields of 90 by 20 in the device font, _sans 12, every one of which
// takes new text each frame, as a page of counters does; --still keeps
// their text and moves their parent a pixel each frame instead, as a page
// of labels is drawn again under something else that moves.
//
// --vectors N plays N shapes built once, each a lined rounded rectangle and a translucent circle.
// They move and turn each frame, isolating submission and GPU work from rebuilding geometry.
//
// --redraw N plays instead N shapes that a script clears and draws again
// each frame, a half-transparent fill of two curves under a 2-pixel line
// whose curves bend with the frame, each moving on a path of its own: what
// filling and stroking shapes anew costs.
//
// --burst N plays instead one shape in add that a script clears and fills
// with N discs again each frame, over each other, as a burst of particles
// or a glow is drawn: what a drawing of many fills in a blend mode costs
// when it is never the same two frames running. --every K draws it again
// every K-th frame instead, as particles on a timer are.
//
// --deck N plays instead one shape of N wobbly contours of 200 points, stacked almost on top of
// each other, each turned a little from the last, filled even-odd (deck.ts), moving a pixel each
// frame: the fill libtess2 is pathologically slow at, its crossings growing with the square of N
// (#1104). --paint gradient or bitmap fills it with a linear gradient or a smoothed, repeating
// bitmap instead of a colour (solid). --ratio-change makes it a morph shape placed at a new ratio
// each frame, so that every frame tessellates it anew, as a tween of such a morph does.
// --deck-turn T turns each contour T radians from the last rather than 0.004: at 1e-4, 80 to 100
// contours come within hundredths of a pixel of each other, as a real morph's do at some ratios,
// where lyon's triangles can fail the module's check both ways and libtess2 fills them. The
// frames' tessellation (tess) is their draw's part spent in the tessellator, for every mode.
//
// --bitmaps N plays instead a SWF of N distinct lossless bitmaps, 128 by 128 each
// (DefineBitsLossless2), of which --drawn K (N / 10 by default) fill shapes on the stage,
// each moving a pixel each frame: what a library of bitmaps costs, most never shown, as an
// application's SWFs define them. What the page holds after a full collection is their
// pixels' memory; the first frame, their reading and drawing. With --respawn the K drawn are
// the bitmaps themselves, placed on the timeline and each replaced by a new instance every
// frame, as a SWF spawns copies of a bitmap symbol over and over: each a new store of the
// bitmap's pixels, which another kept or let go of may have to make again.
//
// --gradients N plays instead N gradient fills, linear and radial in turn, of three stops, each
// shared by --copies K (12) shapes (Graphics.copyFrom), all moving each frame, under --tint
// none, a colour transform of their own that changes each frame and clamps no stop (scale), one
// whose offsets clamp the stops (clamp), a fixed clamping one each (still), or LINEAR_RGB fills
// under changing multipliers (linear). The last three take the transform into the stops, a ramp
// for each copy (docs/architecture/compositing.md): what such ramps cost when many instances'
// differ, made anew each frame. The transforms never come round again within a run. --size S
// (36) makes the shapes S pixels a side.
//
// --still-shapes N plays instead N shapes of their own, each a wobbly outline of curves filled
// with a gradient and a disc of a colour inside it, both outlined, standing still on a grid: what
// the geometries of a library of distinct art hold once drawn (the geometry line). --change-every
// K plays them on a loop of K frames that takes one shape away halfway and puts it back at its end,
// an occasional change in a still scene's runs: its worst draw and tessellation (max) show what
// the change costs.
//
// --drawn-once N plays instead N distinct shapes of the kind --still-shapes draws, --per-frame K
// (20) of them shown on each frame and taken away on the next, each shown once in the loop: a large
// application's art, most of it drawn for a while and never again. With --allocs and a run longer
// than a shape's paths stand unread (5 s, display/tag-shapes.ts), what the page holds after a full
// collection is what the shapes drawn keep; with more frames than the loop, a shape shown again is
// tessellated and read from its tag again.
//
// --cpu-profile FILE samples the frames after the warm-up in Chrome's
// profiler and writes the profile there (DevTools' Performance panel opens
// it); the bench prints the functions that took the most time themselves.
//
// With --counts, each run also gives per-frame means of what the renderer asked of GL: draw calls
// and the draws they make, program, vertex array and framebuffer binds, uniform calls, stencil
// state and clears, buffer and texture uploads and their bytes, readbacks, and lines stroked anew.
// --census takes the renderer's census of each frame (census.ts; docs/renderer.md, "The census"):
// sub-draws by how they were drawn; the fill runs, their lengths and what ended each; repeats
// among the fills not merged, which instancing would draw as one; blend layers by what is drawn
// inside them and how many hold the frame before's content; and objects the walk visited against
// objects changed. Its methods are wrapped only when asked for, as --counts' are, so its frames'
// times are not to be compared with others'.
// --allocs samples the heap and gives the KB the frames allocated, the player's start left out;
// --profile FILE also writes the sampled profile there, for DevTools' Memory panel to open, and
// lists the functions that allocated most. After the frames, with the renderer still alive, it
// gives what the page holds after a full collection, the JS heap and array buffers' data apart;
// --snapshot FILE also writes a heap snapshot then.
//
//   node tests/player/bench.ts [--shapes N | --rig N [--fresh] [--blurred | --filtered K] [--added] [--glide]
//     [--colored [--fade]]
//     | --pulse N [--loop K] [--line W] [--squash F]
//     | --branches N | --toggle-branches N | --toggle N
//     | --toggle-static N | --still-shapes N [--change-every K] | --drawn-once N [--per-frame K] | --masks N [--unmasked] | --blends N [--blend-fills K] [--blend-clips]
//     [--blend-fresh] [--blend-after F]
//     | --masked-filters N [--mask-mode moving|together|parent|static|alpha-moving|alpha-static|unmasked] [--mask-offset P]
//     | --scripted N [--still] | --town N | --still-crowd N | --timelines N [--loop K] [--apart]
//     | --scroll N | --stamps N | --pen N
//     | --readback N [--opaque] [--readback-width W] [--readback-cycle RU...] [--readback-fresh]
//     | --blended-draws N [--icons K] [--parts P] [--paint solid|gradient|bitmap] [--filtered K] [--kept] [--backdrop B] [--shown] [--layer [--trail]] [--in MODE]
//     | --tiles N [--every K] [--tile-scale S] [--tile-size P]
//     | --small-draws N [--parts P] [--burst-every B] [--every K] [--at-once | --shown] [--backdrop B]
//     | --avatar N [--filtered K] [--pose-frames N] [--changing] [--node [--threads 0,1,3,7] [--runs R] [--digest]]
//     | --triangles N [--culled] | --redraw N | --burst N [--every K] | --vectors N | --text N [--normal | --device [--still]]
//     | --deck N [--paint solid|gradient|bitmap] [--ratio-change] [--deck-turn T]
//     | --bitmaps N [--drawn K] [--respawn]
//     | --gradients N [--copies K] [--size S] [--tint none|scale|clamp|still|linear]]
//     [--toggle-every K]
//     [--frames N] [--idle K] [--drawer gpu|cpu|auto [--threads N]]
//     [--swap] [--gpu] [--antialias] [--allocs [--profile FILE]] [--counts] [--census] [--pace MS]
//     [--hover] [--json] [--write-swf FILE] [--cpu-profile FILE] [--pipelined] [--snapshot FILE]
//     [--checkout DIR] [--no-multi-draw]
//   node tests/player/bench.ts --swf FILE [--frames N] [--resolution R] [--spike MS] [--top N]
//     [--gpu] [--cpu-profile FILE] [--checkout DIR] [--census] [--no-multi-draw] [--json]
//     [--bitmap-resolution display] [--drawer gpu|cpu|auto [--threads N]] [--pipelined]
//
// --no-multi-draw hides WEBGL_multi_draw from the renderer, which then draws
// as it does in a browser without it, as Firefox is; with --swf too.
//
// --swf FILE plays a SWF of one's own instead, in real time as the web element plays it
// (page.ts, playSwf): each animation frame advances the player by the time passed, streamed
// sound and all, and draws what changed, with the element's samples for the quality, at
// --resolution R canvas pixels a stage pixel. It plays --frames N of the SWF's frames (all by
// default) and lists the animation frames whose work took longer than one of the SWF's
// (--spike MS), the worst --top N, with what the renderer did in each: programs linked and the
// ms waited for them, programs first drawn with, buffers made and copied, textures uploaded,
// filter passes, composites and morphs blended anew. --cpu-profile FILE samples the whole play
// and names the functions each listed frame spent its time in. --census takes the renderer's
// census of every frame drawn, as for a synthetic scene. --bitmap-resolution display keeps vector
// art drawn into bitmaps at the canvas' resolution (RenderViewOptions' bitmapResolution), and
// reports the texture that held. The SWF is only an argument: keep
// one that may not be shared out of the repository.
//
// --checkout DIR plays another built checkout's packages (its packages/*/dist)
// with this harness and SWF, to compare two builds run in turn.
//
// --write-swf FILE writes the SWF the options make and stops, for another
// browser or player to play.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { zlibCompress } from "../../packages/format/dist/index.js";
import * as w from "../swf-writer.ts";
import { benchNode } from "./bench-node.ts";
import { stemFont } from "./cases.ts";
import { formatCensus, framesFrom, summarise } from "./census.ts";
import { benchPlayer, playPlayer } from "./chrome.ts";
import { DECK_BOX, deckContours } from "./deck.ts";
import { libraryAbcs } from "./libraries.ts";
import { compiler } from "./scripts.ts";

const args = process.argv.slice(2);
const drawerAt = args.indexOf("--drawer");
const drawerName = drawerAt < 0 ? "gpu" : args[drawerAt + 1];
if (drawerName !== "gpu" && drawerName !== "auto" && drawerName !== "cpu") {
  throw new Error("--drawer takes gpu, auto or cpu");
}

if (args.includes("--node") && drawerAt >= 0 && drawerName !== "cpu") {
  throw new Error("--node draws on the CPU only");
}

// In node a list of counts to compare, read there; in Chrome one count for the run.
const rasterThreads =
  args.includes("--threads") && !args.includes("--node")
    ? Number(args[args.indexOf("--threads") + 1])
    : 0;
if (!Number.isInteger(rasterThreads) || rasterThreads < 0) {
  throw new Error("--threads takes one count of threads in Chrome, a list with --node");
}

if (rasterThreads > 0 && drawerName === "gpu") {
  throw new Error("--threads needs --drawer auto or cpu, or --node");
}

if (args.includes("--stage") && !args.includes("--node")) {
  throw new Error("--stage needs --node");
}

const drawer = drawerName === "gpu" ? undefined : drawerName;

/** What each --mask-mode moves (BenchMaskedFilters.as.template's MOTION), and how its masks clip. */
const MASK_MODES: Record<string, { motion: number; alpha: boolean; masked: boolean }> = {
  static: { motion: 0, alpha: false, masked: true },
  moving: { motion: 1, alpha: false, masked: true },
  together: { motion: 2, alpha: false, masked: true },
  parent: { motion: 3, alpha: false, masked: true },
  "alpha-static": { motion: 0, alpha: true, masked: true },
  "alpha-moving": { motion: 1, alpha: true, masked: true },
  unmasked: { motion: 1, alpha: false, masked: false },
};
const option = (name: string, fallback: number) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const shapes = option("shapes", 2000);
const rig = option("rig", 0);
const filtered = option("filtered", 0);
const added = args.includes("--added");
const colored = args.includes("--colored");
const fade = args.includes("--fade");
const branches = option("branches", 0);
const toggleBranches = option("toggle-branches", 0);
const toggleEvery = Math.max(1, option("toggle-every", 1));
const idleRenders = option("idle", 0);
const toggle = option("toggle", 0);
const masks = option("masks", 0);
const maskedFilters = option("masked-filters", 0);
const maskMode = args.includes("--mask-mode") ? args[args.indexOf("--mask-mode") + 1] : "moving";
const maskOffset = option("mask-offset", 0);
const blends = option("blends", 0);
const blendFills = Math.max(1, option("blend-fills", 1));
const blendClips = args.includes("--blend-clips");
const blendAfter = option("blend-after", 0);
const blendFresh = args.includes("--blend-fresh");
const scripted = option("scripted", 0);
const pulse = option("pulse", 0);
const town = option("town", 0);
const timelines = option("timelines", 0);
const stillCrowd = option("still-crowd", 0);
const stillShapes = option("still-shapes", 0);
const drawnOnce = option("drawn-once", 0);
const shownPerFrame = Math.max(1, option("per-frame", 20));
const scrolled = option("scroll", 0);
const stamps = option("stamps", 0);
const readbackAdd = args.includes("--readback-add");
const readback = option("readback", 0);
const readbackWidth = option("readback-width", 546);
const readbackCycle = args.includes("--readback-cycle")
  ? args[args.indexOf("--readback-cycle") + 1]
  : "R";
const readbackFresh = args.includes("--readback-fresh");
if (!Number.isInteger(readbackWidth) || readbackWidth < 1 || readbackWidth > 4096) {
  throw new Error("--readback-width takes an integer from 1 to 4096");
}

if (!readbackCycle || !/^[RU]+$/.test(readbackCycle)) {
  throw new Error("--readback-cycle takes a sequence of R (read) and U (show)");
}

const blendedDraws = option("blended-draws", -1);
const icons = option("icons", 0);
const drawnIn = args.includes("--in") ? args[args.indexOf("--in") + 1] : "add";
const tiles = option("tiles", 0);
const tilesEvery = Math.max(1, option("every", 6));
const tileScale = Math.max(1, option("tile-scale", 5));
const tileSize = Math.max(1, option("tile-size", 512));
const smallDraws = option("small-draws", 0);
const burstsEvery = Math.max(1, option("burst-every", 120));
const avatar = option("avatar", 0);
const poseFrames = option("pose-frames", 0);
if ((poseFrames | 0) !== poseFrames || poseFrames < 0) {
  throw new Error("--pose-frames takes a nonnegative integer");
}

const pen = option("pen", 0);
const redraws = option("redraw", 0);
const bursts = option("burst", 0);
const burstEvery = Math.max(1, option("every", 1));
const vectors = option("vectors", 0);
const triangles = option("triangles", 0);
const texts = option("text", 0);
const deck = option("deck", 0);
const bitmaps = option("bitmaps", 0);
const gradients = option("gradients", 0);
const copies = Math.max(1, option("copies", 12));
const gradientSize = Math.max(2, option("size", 36));
const tint = args.includes("--tint") ? args[args.indexOf("--tint") + 1] : "clamp";
if (!["none", "scale", "clamp", "still", "linear"].includes(tint)) {
  console.error("--tint is none, scale, clamp, still or linear");
  process.exit(2);
}
const drawnBitmaps = Math.min(bitmaps, option("drawn", Math.max(1, Math.floor(bitmaps / 10))));
const paint = args.includes("--paint") ? args[args.indexOf("--paint") + 1] : "solid";
const ratioChange = args.includes("--ratio-change");
const deckTurn = args.includes("--deck-turn")
  ? Number(args[args.indexOf("--deck-turn") + 1])
  : undefined;
if (!["solid", "gradient", "bitmap"].includes(paint)) {
  console.error("--paint is solid, gradient or bitmap");
  process.exit(2);
}
if (!Object.hasOwn(MASK_MODES, maskMode)) {
  console.error(`--mask-mode is ${Object.keys(MASK_MODES).join(", ")}`);
  process.exit(2);
}

const cpuProfile = args.includes("--cpu-profile")
  ? args[args.indexOf("--cpu-profile") + 1]
  : undefined;
const pace = option("pace", 0);
const profile = args.includes("--profile") ? args[args.indexOf("--profile") + 1] : undefined;
const toggleStatic = option("toggle-static", 0);
const frames = option("frames", 120);
if (args.includes("--hover") && scripted === 0) {
  console.error("--hover needs --scripted: the other SWFs have no scripts, and so no pointer");
  process.exit(2);
}

const WARMUP = 10;
const WIDTH = 800;
const HEIGHT = 600;
const TWIPS = 20;

// A 32-bit LCG, so the SWF is the same every run.
let seed = 7;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return (seed >>> 8) / 2 ** 24;
};

/** A character: a regular polygon of `sides`, outlined on odd ids, with a hole on id 8, a curved side on id 7. */
function character(id: number): Uint8Array {
  const sides = 2 + id;
  const r = 400;
  const point = (k: number): [number, number] => [
    Math.round(r * Math.cos((2 * Math.PI * k) / sides)),
    Math.round(r * Math.sin((2 * Math.PI * k) / sides)),
  ];
  const commands: (
    | { move: [number, number] }
    | { line: [number, number] }
    | { curve: [number, number, number, number] }
  )[] = [{ move: point(0) }];
  for (let k = 1; k <= sides; k++) {
    const [x, y] = point(k);
    if (id === 7 && k === 1) {
      commands.push({ curve: [Math.round(r * 1.4), Math.round(r * 0.4), x, y] });
    } else {
      commands.push({ line: [x, y] });
    }
  }

  const paths: { fill1: number; line?: number; commands: typeof commands }[] = [
    { fill1: 1, line: id % 2 ? 1 : undefined, commands },
  ];
  if (id === 8) {
    paths.push({
      fill1: 1,
      commands: [
        { move: [-150, -150] },
        { line: [150, -150] },
        { line: [150, 150] },
        { line: [-150, 150] },
        { line: [-150, -150] },
      ],
    });
  }

  return w.shape({
    id,
    bounds: [-r - 40, r + 40, -r - 40, r + 40],
    fills: [0xff000000 | ((id * 0x1f3b5d) & 0xffffff)],
    lines: id % 2 ? [{ width: 40, color: 0xff202020 }] : [],
    paths,
  });
}

/** The SWF: `shapes` instances on frame 1, then each frame 30% move, 10% turn and 2% are replaced. */
function synthetic(): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  const origin = Array.from({ length: shapes }, () => [
    Math.round(random() * WIDTH * TWIPS),
    Math.round(random() * HEIGHT * TWIPS),
  ]);
  for (let i = 0; i < shapes; i++) {
    tags.push(
      w.place({
        depth: i + 1,
        character: 1 + (i % 8),
        matrix: { tx: origin[i][0], ty: origin[i][1] },
      }),
    );
  }

  tags.push(w.showFrame());
  for (let f = 2; f <= frames; f++) {
    for (let i = 0; i < shapes; i++) {
      const [x, y] = origin[i];
      const kind = i % 50;
      if (kind < 15) {
        // Moving: along a circle, a translation only.
        const a = f / 10 + i;
        tags.push(
          w.place({
            depth: i + 1,
            move: true,
            matrix: {
              tx: x + Math.round(600 * Math.cos(a)),
              ty: y + Math.round(600 * Math.sin(a)),
            },
          }),
        );
      } else if (kind < 20) {
        // Turning: the linear part changes, so the lines are drawn again.
        const a = f / 20 + i;
        tags.push(
          w.place({
            depth: i + 1,
            move: true,
            matrix: {
              a: Math.cos(a),
              b: Math.sin(a),
              c: -Math.sin(a),
              d: Math.cos(a),
              tx: x,
              ty: y,
            },
          }),
        );
      } else if (kind === 20) {
        // Replaced by another character, a new child in the display list.
        tags.push(
          w.place({ depth: i + 1, character: 1 + ((i + f) % 8), matrix: { tx: x, ty: y } }),
        );
      }
    }

    tags.push(w.showFrame());
  }

  tags.push(w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: frames, tags });
}

/** A part of the rig: a polygon of `sides`, filled and outlined thick, so that its joins are many and round. */
function part(id: number, sides: number): Uint8Array {
  const r = 300;
  const point = (k: number): [number, number] => [
    Math.round(r * Math.cos((2 * Math.PI * k) / sides)),
    Math.round(r * Math.sin((2 * Math.PI * k) / sides) * 0.6),
  ];
  const path: ({ move: [number, number] } | { line: [number, number] })[] = [{ move: point(0) }];
  for (let k = 1; k <= sides; k++) {
    path.push({ line: point(k) });
  }

  return w.shape({
    id,
    bounds: [-r - 60, r + 60, -r - 60, r + 60],
    fills: [0xff000000 | ((id * 0x2a6f3d) & 0xffffff)],
    lines: [{ width: 60, color: 0xff101010 }],
    paths: [{ fill1: 1, line: 1, commands: path }],
  });
}

/**
 * The rig: `count` instances of a sprite whose 12 parts turn and swell on a
 * loop of 24 frames. With `swap`, each part is taken off on every frame and
 * another put in its place, as a frame-by-frame animation's timeline does:
 * each frame changes the sprite's children, not only their transforms. With
 * `fresh`, the loop is as long as the run and the parts swell to a size no
 * other frame has. With `blurred`, each place writes a blur on its part,
 * or on every `filtered`-th part alone if that is given; with `glide`, the
 * parts slide to and fro instead of turning and swelling.
 */
function rigSwf(
  count: number,
  swap = false,
  fresh = false,
  blurred = false,
  glide = false,
): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let i = 0; i < 4; i++) {
    tags.push(part(11 + i, 12 + 6 * i));
  }

  const loop = fresh ? frames : 24;
  const sprite: Uint8Array[] = [];
  for (let f = 0; f < loop; f++) {
    for (let i = 0; i < 12; i++) {
      const t = (2 * Math.PI * f) / loop;
      const a = 0.4 * Math.sin(t + i) * (i % 2 ? 1 : -1);
      const s = fresh ? 0.75 + (0.5 * ((f * 12 + i) % 997)) / 997 : 1 + 0.25 * Math.sin(t * 2 + i);
      const slide = glide ? Math.round(200 * Math.sin(t + i)) : 0;
      const matrix = {
        a: glide ? 1 : s * Math.cos(a),
        b: glide ? 0 : s * Math.sin(a),
        c: glide ? 0 : -s * Math.sin(a),
        d: glide ? 1 : s * Math.cos(a),
        tx: Math.round(400 * Math.cos(i)) + slide,
        ty: Math.round(400 * Math.sin(i * 1.7)),
      };
      const blurs = blurred && (filtered === 0 || i % filtered === 0) ? [3] : undefined;
      const blendMode = blurs && added ? 8 : undefined;
      const alpha = fade ? 0.55 + 0.4 * Math.sin(t * 3 + i) : 0.8;
      const colorTransform =
        blurs && colored ? { mult: [1, 1, 1, alpha], add: [24, -16, 32, 0] } : undefined;
      if (f === 0) {
        sprite.push(
          w.place({
            depth: i + 1,
            character: 11 + (i % 4),
            matrix,
            blurs,
            blendMode,
            colorTransform,
          }),
        );
      } else if (swap) {
        sprite.push(
          w.remove(i + 1),
          w.place({
            depth: i + 1,
            character: 11 + ((i + f) % 4),
            matrix,
            blurs,
            blendMode,
            colorTransform,
          }),
        );
      } else {
        sprite.push(w.place({ depth: i + 1, move: true, matrix, blurs, colorTransform }));
      }
    }

    sprite.push(w.showFrame());
  }

  tags.push(w.sprite(20, loop, [...sprite, w.end()]));
  const columns = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    tags.push(
      w.place({
        depth: i + 1,
        character: 20,
        matrix: {
          tx: Math.round(((i % columns) + 0.5) * (WIDTH / columns) * TWIPS),
          ty: Math.round((Math.floor(i / columns) + 0.5) * (HEIGHT / columns) * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** A part of the pulsing rig: a lens of two curves and a curved tail, outlined `line` twips wide. */
function curvedPart(id: number, line: number, bulge: number): Uint8Array {
  const r = 300;
  return w.shape({
    id,
    bounds: [-r - 60, r + 60, -r - 60, r + 60],
    fills: [0xff000000 | ((id * 0x2a6f3d) & 0xffffff)],
    lines: [{ width: line, color: 0xff101010 }],
    paths: [
      {
        fill1: 1,
        line: 1,
        commands: [
          { move: [-r, 0] },
          { curve: [-r / 2, -bulge, 0, -bulge / 2] },
          { curve: [r / 2, 0, r, -r / 3] },
          { line: [r * 0.8, r / 4] },
          { curve: [0, bulge, -r, 0] },
        ],
      },
      { fill1: 0, line: 1, commands: [{ move: [r, 0] }, { curve: [r * 1.2, r / 2, r * 0.9, r] }] },
    ],
  });
}

/**
 * The pulsing rig: `count` instances of a sprite whose 12 curved parts
 * turn on a loop of `loop` frames, the even ones swelling and shrinking a
 * little, the odd ones squashed across, flipping as they turn about.
 */
function pulseSwf(count: number, loop: number, line: number, squash = 1): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let i = 0; i < 4; i++) {
    tags.push(curvedPart(11 + i, line, 150 + 60 * i));
  }

  const sprite: Uint8Array[] = [];
  for (let f = 0; f < loop; f++) {
    for (let i = 0; i < 12; i++) {
      const t = (2 * Math.PI * f) / loop + i;
      const a = 0.4 * Math.sin(t);
      const s = 1 + 0.15 * Math.sin(2 * t);
      // Squashed across, flipping, never flat: a cosine kept a twentieth from none.
      const across = Math.cos(t);
      const sx = i % 2 ? Math.sign(across || 1) * Math.max(0.05, Math.abs(across)) : s;
      const sy = i % 2 ? 1 : s;
      const matrix = {
        a: sx * Math.cos(a),
        b: sx * Math.sin(a),
        c: -sy * Math.sin(a),
        d: sy * Math.cos(a),
        tx: Math.round(400 * Math.cos(i)),
        ty: Math.round(400 * Math.sin(i * 1.7)),
      };
      sprite.push(
        f === 0
          ? w.place({ depth: i + 1, character: 11 + (i % 4), matrix })
          : w.place({ depth: i + 1, move: true, matrix }),
      );
    }

    sprite.push(w.showFrame());
  }

  tags.push(w.sprite(20, loop, [...sprite, w.end()]));
  const columns = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    tags.push(
      w.place({
        depth: i + 1,
        character: 20,
        matrix: {
          a: 2 / columns,
          d: (2 / columns) * squash,
          tx: Math.round(((i % columns) + 0.5) * (WIDTH / columns) * TWIPS),
          ty: Math.round((Math.floor(i / columns) + 0.5) * (HEIGHT / columns) * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** `count` text fields in the device font, placed on the one frame, for the page to toggle (--toggle). */
function toggleSwf(count: number): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let i = 0; i < count; i++) {
    tags.push(
      w.editText(i + 1, `Damage ${i * 37}`, 2400, 400, 0, { color: 0xc02020 }),
      w.place({
        depth: i + 1,
        character: i + 1,
        matrix: { tx: ((i * 61) % 700) * TWIPS, ty: ((i * 29) % 560) * TWIPS },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/**
 * `count` static texts of 24 glyphs in a font of boxes, and as many shapes
 * of the synthetic timeline's characters, placed on the one frame, for the
 * page to toggle (--toggle-static).
 */
function toggleStaticSwf(count: number): Uint8Array {
  const letters = "abcdefgh";
  const tags: Uint8Array[] = [
    w.fileAttributes(true),
    w.backgroundColor(0xffffff),
    w.font3({
      id: 50,
      name: "Boxes",
      ascent: 800,
      descent: 200,
      glyphs: [...letters].map((char, k) => ({
        char,
        advance: 600,
        boxes: [
          [40, -100 - 60 * k, 560, 0],
          [100, -700, 300 + 30 * k, -150 - 60 * k],
        ],
      })),
    }),
  ];
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  for (let i = 0; i < count; i++) {
    const glyphs: [number, number][] = Array.from({ length: 24 }, (_, k) => [(i + k) % 8, 180]);
    tags.push(
      w.staticText({
        id: 100 + i,
        bounds: [0, 4400, -400, 100],
        records: [{ font: 50, height: 300, color: 0x204060, x: 0, y: 0, glyphs }],
      }),
      w.place({
        depth: 2 * i + 1,
        character: 100 + i,
        matrix: { tx: ((i * 61) % 700) * TWIPS, ty: ((i * 29) % 560) * TWIPS },
      }),
      w.place({
        depth: 2 * i + 2,
        character: 1 + (i % 8),
        matrix: { a: 0.1, d: 0.1, tx: ((i * 37) % 780) * TWIPS, ty: ((i * 53) % 580) * TWIPS },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** A closed polygon of `sides` about (cx, cy), `r` twips out, as a path's commands. */
function polygonPath(cx: number, cy: number, r: number, sides: number): w.PathCommand[] {
  const commands: w.PathCommand[] = [{ move: [cx + r, cy] }];
  for (let k = 1; k <= sides; k++) {
    const t = (2 * Math.PI * k) / sides;
    commands.push({ line: [Math.round(cx + r * Math.cos(t)), Math.round(cy + r * Math.sin(t))] });
  }

  return commands;
}

/**
 * A polygon of `sides` around the origin, `r` twips to its corners, cut
 * into `count` slices of colours that meet at its centre, as a
 * SWF's shape writes fills that meet: each edge between two once, with the
 * fill on each side.
 */
function slices(r: number, sides: number, count: number): Pick<w.ShapeSpec, "fills" | "paths"> {
  // A DefineShape's colours, whose alpha it leaves out.
  const colors = [0xb0d06030, 0xb03080d0, 0xb0e0c040, 0xb060c060, 0xb0a040c0, 0xb040c0c0];
  const corner = (k: number): [number, number] => {
    const t = (2 * Math.PI * k) / sides;
    return [Math.round(r * Math.cos(t)), Math.round(r * Math.sin(t))];
  };
  const paths: w.ShapeSpec["paths"] = [];

  for (let s = 0; s < count; s++) {
    const from = Math.round((s * sides) / count);
    const to = Math.round(((s + 1) * sides) / count);
    const arc: w.PathCommand[] = [{ move: corner(from) }];

    for (let k = from + 1; k <= to; k++) {
      arc.push({ line: corner(k) });
    }

    paths.push({ fill1: s + 1, commands: arc });
    // Turning clockwise, the slice on the right of a spoke going out begins at it.
    if (count > 1) {
      paths.push({
        fill0: ((s + count - 1) % count) + 1,
        fill1: s + 1,
        commands: [{ move: [0, 0] }, { line: corner(from) }],
      });
    }
  }

  return { fills: Array.from({ length: count }, (_, s) => colors[s % colors.length]), paths };
}

/**
 * `count` shapes alone in a blend mode each over four bands of colour, on a
 * loop of 48 frames: half a polygon filled with a 16 by 16 bitmap, half one
 * of a colour part clear, cut into `fills` slices of colours of their own
 * that meet at its centre, in add, screen, multiply, lighten, overlay and
 * hard light in turn, every other one gliding; or each in a clip that takes
 * the blend mode, where `clips`, over the other shape in invert where
 * `fresh` (--blends, --blend-fills, --blend-clips, --blend-fresh).
 */
function blendsSwf(
  count: number,
  fills: number,
  clips: boolean,
  after = 0,
  fresh = false,
): Uint8Array {
  const pixels: number[] = [];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      // Premultiplied ARGB: opaque squares and half-clear ones.
      pixels.push(...((x >> 2) % 2 === (y >> 2) % 2 ? [255, 230, 120, 40] : [128, 20, 60, 110]));
    }
  }

  const bandH = (HEIGHT / 4) * TWIPS;
  const bands = [0x203050, 0xc08040, 0x60a0c0, 0xe0e0d0];
  const tags: Uint8Array[] = [
    w.fileAttributes(true),
    w.backgroundColor(0x808080),
    w.shape({
      id: 1,
      bounds: [0, WIDTH * TWIPS, 0, HEIGHT * TWIPS],
      fills: bands,
      paths: bands.map((_, k) => ({
        fill1: k + 1,
        commands: [
          { move: [0, k * bandH] },
          { line: [WIDTH * TWIPS, k * bandH] },
          { line: [WIDTH * TWIPS, (k + 1) * bandH] },
          { line: [0, (k + 1) * bandH] },
          { line: [0, k * bandH] },
        ],
      })),
    }),
    w.tag(
      36,
      Uint8Array.from([2, 0, 5, 16, 0, 16, 0, ...zlibCompress(Uint8Array.from(pixels))]),
      true,
    ),
  ];
  const r = 30 * TWIPS;
  tags.push(
    w.shape({
      id: 3,
      bounds: [-r, r, -r, r],
      fills: [{ bitmap: 2, type: 0x42, matrix: { a: 40, d: 40 } }],
      paths: [{ fill1: 1, commands: polygonPath(0, 0, r, 24) }],
    }),
    w.shape({ id: 4, bounds: [-r, r, -r, r], ...slices(r, 24, fills) }),
  );
  if (clips || fresh) {
    for (const id of [3, 4]) {
      const under = fresh
        ? [w.place({ depth: 1, character: 7 - id, matrix: { tx: r / 2 }, blendMode: 10 })]
        : [];
      tags.push(
        w.sprite(id + 2, 1, [
          ...under,
          w.place({ depth: 2, character: id }),
          w.showFrame(),
          w.end(),
        ]),
      );
    }
  }

  const modes = [8, 4, 3, 5, 13, 14];
  const loop = 48;
  const columns = Math.ceil(Math.sqrt(count * (WIDTH / HEIGHT)));
  const rows = Math.ceil(count / columns);
  const at = (i: number, f: number) => ({
    tx: Math.round(
      ((i % columns) + 0.5) * (WIDTH / columns) * TWIPS +
        (i % 2 ? Math.sin((2 * Math.PI * f) / loop + i) * 20 * TWIPS : 0),
    ),
    ty: Math.round((Math.floor(i / columns) + 0.5) * (HEIGHT / rows) * TWIPS),
  });
  tags.push(w.place({ depth: 1, character: 1 }));
  for (let i = 0; i < count; i++) {
    tags.push(
      w.place({
        depth: i + 2,
        character: (clips || fresh ? 5 : 3) + (i % 2),
        matrix: at(i, 0),
        blendMode: after > 0 ? undefined : modes[Math.floor(i / 2) % modes.length],
      }),
    );
  }

  tags.push(w.showFrame());
  for (let f = 1; f < loop; f++) {
    // Each shape given its blend mode on frame `after`, the gliding ones moved as ever.
    const all = after > 0 && f === after;
    for (let i = all ? 0 : 1; i < count; i += all ? 1 : 2) {
      tags.push(
        w.place({
          depth: i + 2,
          move: true,
          matrix: i % 2 ? at(i, f) : undefined,
          blendMode: all ? modes[Math.floor(i / 2) % modes.length] : undefined,
        }),
      );
    }

    tags.push(w.showFrame());
  }

  tags.push(w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: loop, tags });
}

/**
 * `count` panels of a list of 20 rows that scrolls on a loop of 24 frames,
 * each clipped to its panel by a rectangle on depth 1, or with the
 * rectangle drawn under the rows instead where `unmasked` (--masks).
 */
function masksSwf(count: number, unmasked: boolean): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  const panelW = 100 * TWIPS;
  const panelH = 160 * TWIPS;
  tags.push(
    w.shape({
      id: 30,
      bounds: [0, panelW, 0, panelH],
      fills: [0xffe8e8f0],
      paths: [
        {
          fill1: 1,
          commands: [
            { move: [0, 0] },
            { line: [panelW, 0] },
            { line: [panelW, panelH] },
            { line: [0, panelH] },
            { line: [0, 0] },
          ],
        },
      ],
    }),
  );
  const rows = 20;
  const rowH = 20 * TWIPS;
  const loop = 24;
  const panel: Uint8Array[] = [];
  for (let f = 0; f < loop; f++) {
    if (f === 0) {
      panel.push(w.place({ depth: 1, character: 30, clipDepth: unmasked ? undefined : rows + 1 }));
    }

    for (let i = 0; i < rows; i++) {
      const matrix = {
        a: 0.4,
        d: 0.4,
        tx: (10 + (i % 4) * 25) * TWIPS,
        ty: 10 * TWIPS + i * rowH - Math.round((f / loop) * rows * rowH * 0.5),
      };
      panel.push(
        f === 0
          ? w.place({ depth: i + 2, character: 1 + (i % 8), matrix })
          : w.place({ depth: i + 2, move: true, matrix }),
      );
    }

    panel.push(w.showFrame());
  }

  tags.push(w.sprite(40, loop, [...panel, w.end()]));
  const columns = Math.ceil(Math.sqrt(count * 1.5));
  for (let i = 0; i < count; i++) {
    tags.push(
      w.place({
        depth: i + 1,
        character: 40,
        matrix: {
          tx: (i % columns) * Math.round(WIDTH / columns) * TWIPS,
          ty: Math.floor(i / columns) * Math.round(HEIGHT / Math.ceil(count / columns)) * TWIPS,
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** The scripted rig's classes: the root, whose setColor each part's first frame calls. */
const SCRIPTED_SOURCE = readFileSync(
  new URL("./scripts/BenchScripted.as", import.meta.url),
  "utf8",
);

/**
 * `count` rigs as --rig --swap makes them, each part a clip of the class
 * Part holding the part's shape, so that each frame constructs 12 Parts a
 * rig, whose first frames' scripts colour them (--scripted). With `still`,
 * the parts stay and move, as --rig's, on a root of two frames.
 */
function scriptedSwf(count: number, still: boolean): Uint8Array {
  const abc = compiler()("BenchScripted", SCRIPTED_SOURCE);
  // The page links it against these, which a fresh checkout has yet to copy out.
  libraryAbcs();
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let i = 0; i < 4; i++) {
    tags.push(
      part(11 + i, 12 + 6 * i),
      w.sprite(31 + i, 1, [w.place({ depth: 1, character: 11 + i }), w.showFrame(), w.end()]),
    );
  }

  const loop = 24;
  const sprite: Uint8Array[] = [];
  for (let f = 0; f < loop; f++) {
    for (let i = 0; i < 12; i++) {
      const t = (2 * Math.PI * f) / loop;
      const a = 0.4 * Math.sin(t + i) * (i % 2 ? 1 : -1);
      const s = 1 + 0.25 * Math.sin(t * 2 + i);
      const matrix = {
        a: s * Math.cos(a),
        b: s * Math.sin(a),
        c: -s * Math.sin(a),
        d: s * Math.cos(a),
        tx: Math.round(400 * Math.cos(i)),
        ty: Math.round(400 * Math.sin(i * 1.7)),
      };
      if (still && f > 0) {
        sprite.push(w.place({ depth: i + 1, move: true, matrix }));
        continue;
      }

      if (f > 0) {
        sprite.push(w.remove(i + 1));
      }

      sprite.push(w.place({ depth: i + 1, character: 31 + ((i + f) % 4), matrix }));
    }

    sprite.push(w.showFrame());
  }

  tags.push(w.sprite(20, loop, [...sprite, w.end()]), w.doAbc(abc, "BenchScripted"));
  tags.push(
    w.symbolClass([
      [0, "Main"],
      [31, "Part"],
      [32, "Part"],
      [33, "Part"],
      [34, "Part"],
    ]),
  );
  const columns = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i++) {
    tags.push(
      w.place({
        depth: i + 1,
        character: 20,
        matrix: {
          tx: Math.round(((i % columns) + 0.5) * (WIDTH / columns) * TWIPS),
          ty: Math.round((Math.floor(i / columns) + 0.5) * (HEIGHT / columns) * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), ...(still ? [w.showFrame()] : []), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: still ? 2 : 1, tags });
}

/** The scrolling trail's class (--scroll): dots drawn into a bitmap each frame, then scrolled up a pixel. */
const SCROLL_SOURCE = readFileSync(
  new URL("./scripts/BenchScroll.as.template", import.meta.url),
  "utf8",
);

/** The readback's class (--readback): a new bitmap drawn into, scanned and read each frame. */
const READBACK_SOURCE = readFileSync(
  new URL("./scripts/BenchReadback.as.template", import.meta.url),
  "utf8",
);

/** The readback (--readback): an outline of `edges` drawn into a new bitmap each frame, scanned and read. */
function readbackSwf(edges: number, opaque: boolean): Uint8Array {
  const name = `BenchReadback${edges}W${readbackWidth}${opaque ? "Opaque" : ""}${readbackFresh ? "Fresh" : ""}`;
  const source = READBACK_SOURCE.replaceAll("EDGES", String(edges))
    .replaceAll("TRANSPARENT", String(!opaque))
    .replaceAll("DRAW_MODE", readbackAdd ? '"add"' : '"normal"')
    .replaceAll("PIXELS", String(readbackWidth))
    .replaceAll("ROWS", String(Math.round((readbackWidth * 693) / 546)))
    .replaceAll("CYCLE", readbackCycle)
    .replaceAll("FRESH", String(readbackFresh));
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The avatar's class (--avatar): an avatar of many parts drawn at four samples a side each frame. */
const AVATAR_SOURCE = readFileSync(
  new URL("./scripts/BenchAvatar.as.template", import.meta.url),
  "utf8",
);

/**
 * The avatar (--avatar): `parts` filled and lined parts, `filtered` of them glowing or casting a
 * shadow, and with `changing` one more filled with a bitmap whose pixels change every frame, drawn
 * into a new 620 by 860 bitmap at four samples a side each frame.
 */
function avatarSwf(
  parts: number,
  filtered: number,
  changing: boolean,
  poseFrames: number,
): Uint8Array {
  const name = `BenchAvatar${parts}F${filtered}P${poseFrames}${changing ? "Changing" : ""}`;
  const source = AVATAR_SOURCE.replaceAll("PARTS", String(parts))
    .replaceAll("FILTERED", String(filtered))
    .replaceAll("POSE_FRAMES", String(poseFrames))
    .replaceAll("CHANGING", String(changing));
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The blended draws' class (--blended-draws): heavy and small objects drawn each frame in add. */
const BLENDED_DRAWS_SOURCE = readFileSync(
  new URL("./scripts/BenchBlendedDraws.as.template", import.meta.url),
  "utf8",
);

/** The blended draws (--blended-draws): `count` heavy objects and `icons` small ones a frame. */
function blendedDrawsSwf(count: number, icons: number): Uint8Array {
  const parts = option("parts", 40);
  const backdrop = option("backdrop", 0);
  const kept = args.includes("--kept");
  const show = args.includes("--shown");
  const layer = args.includes("--layer");
  const trail = args.includes("--trail");
  const fill = args.includes("--paint") ? paint : "gradient";
  const name = `BenchBlendedDraws${count}I${icons}P${parts}F${filtered}B${backdrop}${fill}${kept ? "Kept" : ""}${show ? "Shown" : ""}${layer ? "Layer" : ""}${trail ? "Trail" : ""}${drawnIn}`;
  const source = BLENDED_DRAWS_SOURCE.replaceAll("DRAWS", String(count))
    .replaceAll("ICONS", String(icons))
    .replaceAll("PARTS", String(parts))
    .replaceAll("FILTERED", String(filtered))
    .replaceAll("BACKDROP", String(backdrop))
    .replaceAll("PAINT_VALUE", fill)
    .replaceAll("KEPT", String(kept))
    .replaceAll("SHOWN", String(show))
    .replaceAll("LAYER", String(layer))
    .replaceAll("TRAIL", String(trail))
    .replaceAll("BLEND_VALUE", drawnIn);
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The tiled capture's class (--tiles): a scene drawn a tile at a time, each read. */
const TILES_SOURCE = readFileSync(
  new URL("./scripts/BenchTiles.as.template", import.meta.url),
  "utf8",
);

/** The tiled capture (--tiles): a scene of `parts`, a picture of it taken every `tilesEvery` frames. */
function tilesSwf(parts: number): Uint8Array {
  const name = `BenchTiles${parts}E${tilesEvery}S${tileScale}T${tileSize}`;
  const source = TILES_SOURCE.replaceAll("PARTS", String(parts))
    .replaceAll("EVERY", String(tilesEvery))
    .replaceAll("SCALE", String(tileScale))
    .replaceAll("TILE", String(tileSize));
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The small draws' class (--small-draws): new objects drawn into small bitmaps, read later. */
const SMALL_DRAWS_SOURCE = readFileSync(
  new URL("./scripts/BenchSmallDraws.as.template", import.meta.url),
  "utf8",
);

/** The small draws (--small-draws): `count` new objects drawn once each, their bitmaps read later. */
function smallDrawsSwf(count: number): Uint8Array {
  const parts = option("parts", 4);
  const every = Math.max(1, option("every", 3));
  const backdrop = option("backdrop", 0);
  const atOnce = args.includes("--at-once");
  const show = args.includes("--shown");
  const name = `BenchSmallDraws${count}P${parts}B${burstsEvery}E${every}D${backdrop}${atOnce ? "Once" : ""}${show ? "Shown" : ""}`;
  const source = SMALL_DRAWS_SOURCE.replaceAll("DRAWS", String(count))
    .replaceAll("PARTS", String(parts))
    .replaceAll("BURST", String(burstsEvery))
    .replaceAll("EVERY", String(every))
    .replaceAll("BACKDROP", String(backdrop))
    .replaceAll("AT_ONCE", String(atOnce))
    .replaceAll("SHOWN", String(show));
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The stamps' class (--stamps): COUNT shapes drawn each frame into a bitmap the stage's size. */
const STAMPS_SOURCE = readFileSync(
  new URL("./scripts/BenchStamps.as.template", import.meta.url),
  "utf8",
);

/** The stamps (--stamps): `count` shapes drawn into a stage-sized bitmap each frame, never read. */
function stampsSwf(count: number): Uint8Array {
  const source = STAMPS_SOURCE.replaceAll("COUNT", String(count))
    .replace("WIDTH", String(WIDTH))
    .replace("HEIGHT", String(HEIGHT));
  const abc = compiler()(`BenchStamps${count}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, `BenchStamps${count}`),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The masked filtered sprites' class (--masked-filters): COUNT sprites, each under a mask, moved as MOTION_VALUE says. */
const MASKED_FILTERS_SOURCE = readFileSync(
  new URL("./scripts/BenchMaskedFilters.as.template", import.meta.url),
  "utf8",
);

/**
 * `count` filtered sprites, each under a script's mask `offset` pixels right of it, moved as
 * --mask-mode `mode` says.
 */
function maskedFiltersSwf(count: number, mode: string, offset: number): Uint8Array {
  const { motion, alpha, masked } = MASK_MODES[mode];
  const source = MASKED_FILTERS_SOURCE.replaceAll("COUNT", String(count))
    .replaceAll("MOTION_VALUE", String(motion))
    .replaceAll("OFFSET", String(offset))
    .replaceAll("ALPHA", String(alpha))
    .replaceAll("MASKED", String(masked));
  const name = `BenchMaskedFilters${count}${mode.replace("-", "")}${String(offset).replace(/\W/g, "_")}`;
  const abc = compiler()(name, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 30,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The pen (--pen): COUNT dots and lines drawn and stamped each frame, sprites measured, others kept off the list. */
const PEN_SOURCE = readFileSync(new URL("./scripts/BenchPen.as.template", import.meta.url), "utf8");

/** The pen (--pen): `count` dots and lines drawn and stamped each frame, sprites measured, others kept. */
function penSwf(count: number): Uint8Array {
  const source = PEN_SOURCE.replaceAll("COUNT", String(count))
    .replaceAll("WIDTH", String(WIDTH))
    .replaceAll("HEIGHT", String(HEIGHT));
  const abc = compiler()(`BenchPen${count}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, `BenchPen${count}`),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** N TextFields in Stem (cases.ts), advanced or normal; a tenth take new text a frame, a seventh move. */
function textSwf(count: number, normal: boolean): Uint8Array {
  const source = `package {
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.text.*;

  public class Main extends Sprite {
    private var fields:Array = [];
    private var n:int = 0;

    public function Main() {
      for (var i:int = 0; i < ${count}; i++) {
        var t:TextField = new TextField();
        t.embedFonts = true;
        t.antiAliasType = "${normal ? "normal" : "advanced"}";
        t.defaultTextFormat = new TextFormat("Stem", 10 + (i % 4) * 4, i % 2 ? 0x000000 : 0x2040c0);
        t.autoSize = TextFieldAutoSize.LEFT;
        t.text = "123456 lmaW 123 lm";
        t.x = (i % 8) * 100;
        t.y = (int(i / 8) * 23) % 580;
        addChild(t);
        fields.push(t);
      }

      addEventListener(Event.ENTER_FRAME, frame);
    }

    private function frame(e:Event):void {
      n++;
      for (var i:int = n % 10; i < fields.length; i += 10) {
        fields[i].text = "lm " + (n % 6 + 1) + (int(n / 6) % 6 + 1) + " aW 1234";
      }

      for (i = n % 7; i < fields.length; i += 7) {
        fields[i].x += n & 1 ? 0.5 : -0.5;
      }
    }
  }
}`;
  const abc = compiler()("BenchText", source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      stemFont(1),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** N shapes built once, moving and turning each frame (--vectors). */
function vectorsSwf(count: number): Uint8Array {
  const source = `package {
  import flash.display.Shape;
  import flash.display.Graphics;
  import flash.display.Sprite;
  import flash.events.Event;

  public class Main extends Sprite {
    private var shapes:Vector.<Shape> = new Vector.<Shape>();
    private var frame:int = 0;

    public function Main() {
      for (var i:int = 0; i < ${count}; i++) {
        var shape:Shape = new Shape();
        var g:Graphics = shape.graphics;
        g.lineStyle(1, 0x202020);
        g.beginFill(0x3060c0 + (i * 2654435761 & 0x3f3f3f));
        g.drawRoundRect(-12, -8, 24, 16, 6, 6);
        g.endFill();
        g.beginFill(0xffffff, 0.6);
        g.drawCircle(0, 0, 5);
        g.endFill();
        addChild(shape);
        shapes.push(shape);
      }

      addEventListener(Event.ENTER_FRAME, step);
    }

    private function step(e:Event):void {
      frame++;
      for (var i:int = 0; i < shapes.length; i++) {
        var t:Number = frame * 0.02 + i * 0.37;
        var shape:Shape = shapes[i];
        shape.x = ${WIDTH / 2} + Math.cos(t * 1.3 + i) * ${WIDTH / 2 - 40};
        shape.y = ${HEIGHT / 2} + Math.sin(t * 0.9 + i * 0.5) * ${HEIGHT / 2 - 30};
        shape.rotation = (frame * 2 + i * 7) % 360;
      }
    }
  }
}`;
  const abc = compiler()(`BenchVectors${count}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** One shape in add, cleared and filled with N discs again every `every` frames (--burst). */
function burstSwf(count: number, every: number): Uint8Array {
  const source = `package {
  import flash.display.BlendMode;
  import flash.display.Shape;
  import flash.display.Sprite;
  import flash.events.Event;

  public class Main extends Sprite {
    private var burst:Shape = new Shape();
    private var frame:int = 0;

    public function Main() {
      burst.blendMode = BlendMode.ADD;
      addChild(burst);
      addEventListener(Event.ENTER_FRAME, step);
    }

    private function step(e:Event):void {
      frame++;
      if (frame % ${every} != 0) {
        return;
      }

      burst.graphics.clear();
      for (var i:int = 0; i < ${count}; i++) {
        var t:Number = frame * 0.03 + i * 0.37;
        burst.graphics.beginFill(0x402010 + (i % 5) * 0x081020, 0.6);
        burst.graphics.drawCircle(${WIDTH / 2} + Math.cos(t * 1.3 + i) * ${WIDTH / 3},
          ${HEIGHT / 2} + Math.sin(t * 0.9 + i * 0.5) * ${HEIGHT / 3}, 10 + (i % 7) * 3);
        burst.graphics.endFill();
      }
    }
  }
}`;
  const abc = compiler()(`BenchBurst${count}x${every}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x203040),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** N shapes cleared and drawn again each frame, moving (--redraw). */
function redrawSwf(count: number): Uint8Array {
  const source = `package {
  import flash.display.Shape;
  import flash.display.Sprite;
  import flash.events.Event;

  public class Main extends Sprite {
    private var shapes:Vector.<Shape> = new Vector.<Shape>();
    private var frame:int = 0;

    public function Main() {
      for (var i:int = 0; i < ${count}; i++) {
        var shape:Shape = new Shape();
        addChild(shape);
        shapes.push(shape);
      }

      addEventListener(Event.ENTER_FRAME, step);
    }

    private function step(e:Event):void {
      frame++;
      for (var i:int = 0; i < shapes.length; i++) {
        var t:Number = frame * 0.02 + i * 0.37;
        var shape:Shape = shapes[i];
        shape.x = ${WIDTH / 2} + Math.cos(t * 1.3 + i) * ${WIDTH / 2 - 40};
        shape.y = ${HEIGHT / 2} + Math.sin(t * 0.9 + i * 0.5) * ${HEIGHT / 2 - 30};
        shape.graphics.clear();
        shape.graphics.lineStyle(2, 0x204080);
        shape.graphics.beginFill(0x80c0ff, 0.5);
        shape.graphics.moveTo(-20, 0);
        shape.graphics.curveTo(0, -30 * Math.sin(t), 20, 0);
        shape.graphics.curveTo(0, 30 * Math.cos(t), -20, 0);
        shape.graphics.endFill();
      }
    }
  }
}`;
  const abc = compiler()(`BenchRedraw${count}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/**
 * `fills` gradient fills, each shared by `copies` shapes `size` pixels a side, moving, under
 * colour transforms as `tint` says (--gradients, --copies, --size, --tint).
 */
function gradientsSwf(fills: number, copies: number, tint: string, size: number): Uint8Array {
  const half = size / 2;
  const mode = ["none", "scale", "clamp", "still", "linear"].indexOf(tint);
  const source = `package {
  import flash.display.*;
  import flash.events.Event;
  import flash.geom.*;

  public class Main extends Sprite {
    private var shapes:Vector.<Shape> = new Vector.<Shape>();
    private var frame:int = 0;

    public function Main() {
      for (var j:int = 0; j < ${fills}; j++) {
        var source:Shape = new Shape();
        var box:Matrix = new Matrix();
        box.createGradientBox(${size}, ${size}, j * 0.3, -${half}, -${half});
        var first:uint = 0xff0000 + ((j * 2654435761) & 0x00ffff);
        var last:uint = 0x0000ff + ((j * 40503) & 0xffff00);
        source.graphics.beginGradientFill(j % 2 == 0 ? GradientType.LINEAR : GradientType.RADIAL,
          [first, 0xffffff, last], [1, 0.8, 1], [0, 128, 255], box, SpreadMethod.PAD,
          ${mode === 4 ? "InterpolationMethod.LINEAR_RGB" : "InterpolationMethod.RGB"});
        source.graphics.drawRoundRect(-${half}, -${half}, ${size}, ${size}, 10, 10);
        source.graphics.endFill();
        for (var i:int = 0; i < ${copies}; i++) {
          var shape:Shape = new Shape();
          shape.graphics.copyFrom(source.graphics);
          if (${mode} == 3) {
            shape.transform.colorTransform = new ColorTransform(1, 1, 1, 1, 20 + i * 18, 0, 0, -40 - i * 6);
          }

          addChild(shape);
          shapes.push(shape);
        }
      }

      addEventListener(Event.ENTER_FRAME, step);
    }

    private function step(e:Event):void {
      frame++;
      for (var i:int = 0; i < shapes.length; i++) {
        var shape:Shape = shapes[i];
        var t:Number = frame * 0.02 + i * 0.37;
        shape.x = ${WIDTH / 2} + Math.cos(t * 1.3 + i) * ${WIDTH / 2 - 30};
        shape.y = ${HEIGHT / 2} + Math.sin(t * 0.9 + i * 0.5) * ${HEIGHT / 2 - 30};
        // Never the same twice in a run: each frame's transforms are new.
        var p:Number = 0.5 + 0.5 * Math.sin(frame * 0.05 + i * 0.37);
        if (${mode} == 1 || ${mode} == 4) {
          shape.transform.colorTransform = new ColorTransform(0.5 + p * 0.5, 1 - p * 0.4, 0.7 + p * 0.3, 1, 0, 0, 0, 0);
        } else if (${mode} == 2) {
          shape.transform.colorTransform = new ColorTransform(1, 1, 1, 1, 30 + p * 200, 0, 0, -30 - p * 120);
        }
      }
    }
  }
}`;
  const abc = compiler()(`BenchGradients${fills}x${copies}${tint}${size}`, source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/**
 * N TextFields of 90 by 20 in _sans 12 (--text N --device), every one taking new text each frame;
 * `still` (--still), none, their parent moved a pixel instead.
 */
function deviceTextSwf(count: number, still: boolean): Uint8Array {
  const source = `package {
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.text.*;

  public class Main extends Sprite {
    private var fields:Array = [];
    private var n:int = 0;
    private var page:Sprite = new Sprite();
    private var still:Boolean = ${still};

    public function Main() {
      addChild(page);
      for (var i:int = 0; i < ${count}; i++) {
        var t:TextField = new TextField();
        t.defaultTextFormat = new TextFormat("_sans", 12, 0x000000);
        t.width = 90;
        t.height = 20;
        t.text = "text " + i;
        t.x = (i % 8) * 100;
        t.y = (int(i / 8) * 20) % 600;
        page.addChild(t);
        fields.push(t);
      }

      addEventListener(Event.ENTER_FRAME, frame);
    }

    private function frame(e:Event):void {
      n++;
      if (still) {
        page.x = n % 2;
        return;
      }

      for (var i:int = 0; i < fields.length; i++) {
        fields[i].text = "text " + i + " " + n;
      }
    }
  }
}`;
  const abc = compiler()("BenchDeviceText", source);
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The scrolling trail (--scroll): a bitmap of `size` a side that a script draws into and scrolls each frame. */
function scrollSwf(size: number): Uint8Array {
  const abc = compiler()(`BenchScroll${size}`, SCROLL_SOURCE.replace("SIZE", String(size)));
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, `BenchScroll${size}`),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** The triangles' class (--triangles): a grid of textured triangles drawn anew each frame. */
const TRIANGLES_SOURCE = readFileSync(
  new URL("./scripts/BenchTriangles.as.template", import.meta.url),
  "utf8",
);

/** The triangles (--triangles): `count` textured triangles a script draws anew each frame. */
function trianglesSwf(count: number, culled: boolean): Uint8Array {
  const name = `BenchTriangles${count}${culled ? "Culled" : ""}`;
  const abc = compiler()(
    name,
    TRIANGLES_SOURCE.replaceAll("COUNT", String(count)).replace(
      "CULLING",
      culled ? '"positive"' : '"none"',
    ),
  );
  libraryAbcs();
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x102040),
      w.doAbc(abc, name),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/**
 * The timelines (--timelines): `count` sprites, each with frames of its own,
 * `loop` of them, on which 12 parts move, every third fading as well; with `apart`, each sprite's
 * parts swell on a phase of its own.
 */
function timelinesSwf(count: number, loop: number, apart: boolean): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let i = 0; i < 4; i++) {
    tags.push(part(11 + i, 6 + 2 * i));
  }

  for (let c = 0; c < count; c++) {
    const sprite: Uint8Array[] = [];
    for (let f = 0; f < loop; f++) {
      const t = (2 * Math.PI * f) / loop;
      for (let i = 0; i < 12; i++) {
        const a = 0.5 * Math.sin(t * 2 + i + c);
        const s = 0.6 + 0.3 * Math.sin(t * 3 + i + (apart ? c * 0.77 : 0));
        const matrix = {
          a: s * Math.cos(a),
          b: s * Math.sin(a),
          c: -s * Math.sin(a),
          d: s * Math.cos(a),
          tx: Math.round(500 * Math.cos(i + t)),
          ty: Math.round(500 * Math.sin(i * 1.7 + t)),
        };
        const colorTransform =
          i % 3 === 0 ? { mult: [1, 1, 1, 0.6 + 0.4 * Math.sin(t * 4 + i)] } : undefined;
        sprite.push(
          f === 0
            ? w.place({
                depth: i + 1,
                character: 11 + (i % 4),
                name: `part${i}`,
                matrix,
                colorTransform,
              })
            : w.place({ depth: i + 1, move: true, matrix, colorTransform }),
        );
      }

      sprite.push(w.showFrame());
    }

    tags.push(w.sprite(100 + c, loop, [...sprite, w.end()]));
  }

  const columns = Math.ceil(Math.sqrt(count));
  const scale = 2 / columns;
  for (let c = 0; c < count; c++) {
    tags.push(
      w.place({
        depth: c + 1,
        character: 100 + c,
        matrix: {
          a: scale,
          d: scale,
          tx: Math.round(((c % columns) + 0.5) * (WIDTH / columns) * TWIPS),
          ty: Math.round((Math.floor(c / columns) + 0.5) * (HEIGHT / columns) * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** The town's classes: the root, and each character's, whose frame scripts count its loops. */
const TOWN_SOURCE = readFileSync(new URL("./scripts/BenchTown.as", import.meta.url), "utf8");

/**
 * The town (--town): `count` characters of their own parts, on loops of
 * different lengths, half of them mirrored, and scenery among them.
 */
function townSwf(count: number): Uint8Array {
  const abc = compiler()("BenchTown", TOWN_SOURCE);
  libraryAbcs();
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xd0e0c0)];
  const PARTS = 12;
  const symbols: [number, string][] = [[0, "Main"]];
  // Scenery's shapes, shared by all its clips.
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  let next = 1000;
  const characters: number[] = [];
  for (let c = 0; c < count; c++) {
    // Its own parts, each a clip of one frame holding a shape outlined in a hairline.
    const parts: number[] = [];
    for (let k = 0; k < PARTS; k++) {
      const shape = next++;
      const inner = next++;
      const clip = next++;
      tags.push(
        curvedPart(shape, 1, 120 + ((c * 37 + k * 53) % 200)),
        w.sprite(inner, 1, [w.place({ depth: 1, character: shape }), w.showFrame(), w.end()]),
        w.sprite(clip, 1, [w.place({ depth: 1, character: inner }), w.showFrame(), w.end()]),
      );
      parts.push(clip);
    }

    // A hand drawn frame by frame: four shapes, one swapped for the next on each frame.
    const hands: number[] = [];
    for (let k = 0; k < 4; k++) {
      hands.push(next);
      tags.push(curvedPart(next++, 1, 80 + 40 * k));
    }

    const hand = next++;
    const handFrames: Uint8Array[] = [];
    for (let f = 0; f < 4; f++) {
      handFrames.push(
        f === 0
          ? w.place({ depth: 1, character: hands[0] })
          : w.place({ depth: 1, move: true, character: hands[f] }),
        w.showFrame(),
      );
    }

    tags.push(w.sprite(hand, 4, [...handFrames, w.end()]));
    // The body: its parts turning and swinging on a loop of its own length.
    const loop = 36 + (c % 7) * 4;
    const body = next++;
    const frames: Uint8Array[] = [];
    for (let f = 0; f < loop; f++) {
      const t = (2 * Math.PI * f) / loop;
      for (let k = 0; k <= PARTS + 1; k++) {
        const swing = 0.35 * Math.sin(t + k);
        // Two parts pulse a few percent, one turns about, the rest only turn.
        const pulse = k === 2 || k === 5 ? 1 + 0.04 * Math.sin(2 * t + k) : 1;
        const across = k === 7 ? Math.cos(t) : 1;
        const sx = Math.sign(across || 1) * Math.max(0.05, Math.abs(across)) * pulse;
        const matrix = {
          a: sx * Math.cos(swing),
          b: sx * Math.sin(swing),
          c: -pulse * Math.sin(swing),
          d: pulse * Math.cos(swing),
          tx: Math.round(300 * Math.cos(k * 0.9)),
          ty: Math.round(450 * Math.sin(k * 1.3)),
        };
        const id = k < PARTS ? parts[k] : k === PARTS ? hand : parts[0];
        // The last a weapon, glowing.
        const glows = k === PARTS + 1 ? [{ color: 0x60c0ff, blur: 6, strength: 1.5 }] : undefined;
        frames.push(
          f === 0
            ? w.place({ depth: k + 1, character: id, matrix, glows })
            : w.place({ depth: k + 1, move: true, matrix }),
        );
      }

      frames.push(w.showFrame());
    }

    tags.push(w.sprite(body, loop, [...frames, w.end()]));
    // The character, a clip of the class Character: every eighth one's body breathing, its chest
    // rising a little.
    const figure = next++;
    const breaths: Uint8Array[] = [];
    for (let f = 0; f < loop; f++) {
      const s = c % 8 ? 1 : 1 + 0.01 * Math.sin((4 * Math.PI * f) / loop);
      breaths.push(
        f === 0
          ? w.place({ depth: 1, character: body, matrix: { a: 1, d: s } })
          : w.place({ depth: 1, move: true, matrix: { a: 1, d: s } }),
        w.showFrame(),
      );
    }

    tags.push(w.sprite(figure, loop, [...breaths, w.end()]));
    symbols.push([figure, "Character"]);
    // Every fourth glows whole, as a game marks a character; every third walks to and fro.
    const glows = c % 4 === 0 ? [{ color: 0xffe060, blur: 8, strength: 2 }] : undefined;
    if (c % 3 === 0) {
      const walker = next++;
      const steps: Uint8Array[] = [];
      for (let f = 0; f < 96; f++) {
        const matrix = { tx: Math.round(1200 * Math.sin((2 * Math.PI * f) / 96)) };
        steps.push(
          f === 0
            ? w.place({ depth: 1, character: figure, matrix, glows })
            : w.place({ depth: 1, move: true, matrix }),
          w.showFrame(),
        );
      }

      tags.push(w.sprite(walker, 96, [...steps, w.end()]));
      characters.push(walker);
    } else {
      const holder = next++;
      tags.push(
        w.sprite(holder, 1, [
          w.place({ depth: 1, character: figure, glows }),
          w.showFrame(),
          w.end(),
        ]),
      );
      characters.push(holder);
    }
  }

  // Scenery: clips of eight clips of two shapes, every fourth glowing, every fifth pulsing.
  const sceneryCount = count;
  const piece = next++;
  tags.push(
    w.sprite(piece, 1, [
      w.place({ depth: 1, character: 1, matrix: { a: 0.3, d: 0.3 } }),
      w.place({ depth: 2, character: 2, matrix: { a: 0.2, d: 0.2, tx: 100 } }),
      w.showFrame(),
      w.end(),
    ]),
  );
  const scenery = next++;
  const pieces: Uint8Array[] = [];
  for (let k = 0; k < 8; k++) {
    pieces.push(
      w.place({
        depth: k + 1,
        character: piece,
        matrix: { tx: (k % 4) * 300, ty: Math.floor(k / 4) * 300 },
      }),
    );
  }

  tags.push(w.sprite(scenery, 1, [...pieces, w.showFrame(), w.end()]));
  const pulsing = next++;
  const pulses: Uint8Array[] = [];
  for (let f = 0; f < 24; f++) {
    const s = 1 + 0.1 * Math.sin((2 * Math.PI * f) / 24);
    pulses.push(
      f === 0
        ? w.place({ depth: 1, character: scenery, matrix: { a: s, d: s } })
        : w.place({ depth: 1, move: true, matrix: { a: s, d: s } }),
      w.showFrame(),
    );
  }

  tags.push(
    w.sprite(pulsing, 24, [...pulses, w.end()]),
    w.doAbc(abc, "BenchTown"),
    w.symbolClass(symbols),
  );
  let depth = 1;
  for (let i = 0; i < sceneryCount; i++) {
    tags.push(
      w.place({
        depth: depth++,
        character: i % 5 === 0 ? pulsing : scenery,
        matrix: {
          tx: Math.round(((i * 97) % WIDTH) * TWIPS),
          ty: Math.round(((i * 61) % HEIGHT) * TWIPS),
        },
        glows: i % 4 === 0 ? [{ color: 0xfff080, blur: 4, strength: 1 }] : undefined,
      }),
    );
  }

  const columns = Math.ceil(Math.sqrt(count * 1.5));
  for (let c = 0; c < count; c++) {
    const flip = c % 2 ? -1 : 1;
    tags.push(
      w.place({
        depth: depth++,
        character: characters[c],
        matrix: {
          a: 0.12 * flip,
          d: 0.12,
          tx: Math.round(((c % columns) + 0.5) * (WIDTH / columns) * TWIPS),
          ty: Math.round((Math.floor(c / columns) + 0.6) * ((HEIGHT * 1.5) / columns) * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st... */
const ordinal = (n: number) => {
  const tens = Math.floor(n / 10) % 10;
  const suffix = tens === 1 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
};

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
};

/**
 * --still-crowd: `count` clips of 12 outlined shapes in 8 groups, each clip a quarter of its size and
 * coloured, every 32nd one playing a loop of 24 frames that moves a part and swaps another's shape.
 */
function stillCrowdSwf(count: number): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  // A clip's 12 parts, 4 across and 3 down, 800 twips apart.
  const parts = (): Uint8Array[] =>
    Array.from({ length: 12 }, (_, i) =>
      w.place({
        depth: i + 1,
        character: 1 + ((i * 3) % 8),
        matrix: { tx: (i % 4) * 800 + 400, ty: Math.floor(i / 4) * 800 + 400 },
      }),
    );
  tags.push(w.sprite(20, 1, [...parts(), w.showFrame(), w.end()]));
  const playing = [...parts(), w.showFrame()];
  for (let frame = 1; frame < 24; frame++) {
    playing.push(
      w.place({ depth: 1, move: true, matrix: { tx: 400 + (frame % 8) * 40, ty: 400 } }),
      w.place({ depth: 6, move: true, character: 1 + (frame % 8) }),
      w.showFrame(),
    );
  }

  tags.push(w.sprite(21, 24, [...playing, w.end()]));

  // Clips on a grid over the stage, a cell each, a clip 3200 by 2400 twips scaled into it.
  const across = Math.max(1, Math.ceil(Math.sqrt((count * WIDTH) / HEIGHT)));
  const cell = (WIDTH * TWIPS) / across;
  const scale = cell / 3200;
  const groups = 8;
  for (let g = 0; g < groups; g++) {
    const contents: Uint8Array[] = [];
    for (let k = g, depth = 1; k < count; k += groups, depth++) {
      contents.push(
        w.place({
          depth,
          character: k % 32 === 0 ? 21 : 20,
          matrix: {
            a: scale,
            d: scale,
            tx: Math.round((k % across) * cell),
            ty: Math.round(Math.floor(k / across) * cell * 0.75),
          },
          colorTransform: { add: [(k * 37) % 64, -((k * 17) % 48), (k * 29) % 64, 0] },
        }),
      );
    }

    contents.push(w.showFrame(), w.end());
    tags.push(w.sprite(30 + g, 1, contents), w.place({ depth: g + 1, character: 30 + g }));
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/**
 * Shape `id`, the `c`-th of a library of distinct art: a wobbly outline of 24 curves of radius `r`
 * twips, filled with a linear gradient, a disc inside it of a colour, and both outlined.
 */
function wobblyShape(id: number, c: number, r: number): Uint8Array {
  const edges = 24;
  const wobble = (k: number) => 1 + 0.25 * Math.sin(k * 1.7 + c * 0.61) * Math.cos(c * 0.37 + k);
  const point = (k: number, out: number): [number, number] => {
    const t = (2 * Math.PI * k) / edges;
    return [Math.round(out * r * Math.cos(t)), Math.round(out * r * Math.sin(t))];
  };
  const outline: w.PathCommand[] = [{ move: point(0, wobble(0)) }];
  for (let k = 0; k < edges; k++) {
    const [cx, cy] = point(k + 0.5, wobble(k + 0.5) * 1.15);
    const [x, y] = point(k + 1, wobble((k + 1) % edges));
    outline.push({ curve: [cx, cy, x, y] });
  }

  const d = Math.round(r * (0.25 + 0.1 * Math.sin(c)));
  const disc: w.PathCommand[] = [
    { move: [d, 0] },
    { curve: [d, d, 0, d] },
    { curve: [-d, d, -d, 0] },
    { curve: [-d, -d, 0, -d] },
    { curve: [d, -d, d, 0] },
  ];
  return w.shape({
    id,
    version: 3,
    bounds: [-2 * r, 2 * r, -2 * r, 2 * r],
    fills: [
      {
        type: 0x10,
        matrix: { a: r / 16384, d: r / 16384, b: (c % 5) * 0.004 },
        stops: [
          [0, 0xff000000 | ((c * 0x2a6f3d) & 0xffffff)],
          [255, 0xff000000 | ((c * 0x5d3b1f) & 0xffffff)],
        ],
      },
      0xc0000000 | ((c * 0x1f3b5d) & 0xffffff),
    ],
    lines: [{ width: 20, color: 0xff202020 }],
    paths: [
      { fill1: 1, line: 1, commands: outline },
      { fill1: 2, fill0: 1, line: 1, commands: disc },
    ],
  });
}

/**
 * `count` shapes of their own, standing still on a grid (--still-shapes): each a wobbly outline of
 * 24 curves filled with a linear gradient, a disc inside it of a colour, and both outlined, as a
 * SWF's library of distinct art is shown at once. What their geometries hold once drawn.
 */
function stillShapesSwf(count: number, every = 0): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  const r = 400;
  const across = Math.max(1, Math.ceil(Math.sqrt((count * WIDTH) / HEIGHT)));
  const cell = (WIDTH * TWIPS) / across;
  const scale = cell / (2.4 * r);
  for (let c = 0; c < count; c++) {
    const id = c + 1;
    tags.push(
      wobblyShape(id, c, r),
      w.place({
        depth: id,
        character: id,
        matrix: {
          a: scale,
          d: scale,
          tx: Math.round((c % across) * cell + cell / 2),
          ty: Math.round(Math.floor(c / across) * cell + cell / 2),
        },
      }),
    );
  }

  tags.push(w.showFrame());
  // A loop of `every` frames that takes one shape away halfway and puts it back at its end: an
  // occasional change in a still scene's runs.
  for (let f = 1; f < every; f++) {
    if (f === every >> 1) {
      tags.push(w.remove(Math.ceil(count / 2)));
    } else if (f === every - 1) {
      const c = Math.ceil(count / 2) - 1;
      tags.push(
        w.place({
          depth: c + 1,
          character: c + 1,
          matrix: {
            a: scale,
            d: scale,
            tx: Math.round((c % across) * cell + cell / 2),
            ty: Math.round(Math.floor(c / across) * cell + cell / 2),
          },
        }),
      );
    }

    tags.push(w.showFrame());
  }

  tags.push(w.end());
  return w.swf({
    width: WIDTH,
    height: HEIGHT,
    frameRate: 24,
    frameCount: Math.max(1, every),
    tags,
  });
}

/**
 * `count` distinct shapes (--drawn-once), `perFrame` of them shown on each frame and taken away on
 * the next, each shown once in the loop: a large application's art, most of it drawn for a while
 * and then not again, as a long session's rooms and items are. What it holds after a full
 * collection is what the shapes keep once drawn.
 */
function drawnOnceSwf(count: number, perFrame: number): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  const r = 400;
  for (let c = 0; c < count; c++) {
    tags.push(wobblyShape(c + 1, c, r));
  }

  const across = Math.max(1, Math.ceil(Math.sqrt((perFrame * WIDTH) / HEIGHT)));
  const cell = (WIDTH * TWIPS) / across;
  const scale = cell / (2.4 * r);
  const loop = Math.ceil(count / perFrame);
  for (let f = 0; f < loop; f++) {
    // The last frame may show fewer; the loop's first frame, played again, takes them all away.
    for (let k = 0; k < perFrame && f * perFrame + k < count; k++) {
      if (f > 0) {
        tags.push(w.remove(k + 1));
      }

      tags.push(
        w.place({
          depth: k + 1,
          character: f * perFrame + k + 1,
          matrix: {
            a: scale,
            d: scale,
            tx: Math.round((k % across) * cell + cell / 2),
            ty: Math.round(Math.floor(k / across) * cell + cell / 2),
          },
        }),
      );
    }

    tags.push(w.showFrame());
  }

  tags.push(w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: loop, tags });
}

/** Detailed, coloured branches whose independent timelines should not repack each other's art. */
function branchSwf(count: number): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  for (let id = 1; id <= 8; id++) {
    tags.push(character(id));
  }

  for (let branch = 0; branch < count; branch++) {
    const contents: Uint8Array[] = [];
    for (let i = 0; i < 128; i++) {
      contents.push(
        w.place({
          depth: i + 1,
          character: 1 + (i % 8),
          matrix: { tx: (i % 16) * 800, ty: Math.floor(i / 16) * 800 },
        }),
      );
    }

    contents.push(w.showFrame());
    const length = branch % 4 === 0 ? 24 : 1;
    for (let frame = 1; frame < length; frame++) {
      contents.push(w.place({ depth: 1, move: true, character: 1 + (frame % 8) }), w.showFrame());
    }

    contents.push(w.end());
    tags.push(
      w.sprite(20 + branch, length, contents),
      w.place({
        depth: branch + 1,
        character: 20 + branch,
        matrix: {
          a: 0.25,
          d: 0.25,
          tx: (branch % 4) * 4000 + 200,
          ty: Math.floor(branch / 4) * 2000 + 200,
        },
        colorTransform: { add: [24, -16, 32, 0] },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: 1, tags });
}

/**
 * The deck (--deck): one shape of `count` crossing contours filled even-odd with `paint`, moving
 * a pixel to and fro each frame; or, where `ratioChange`, a morph shape between two decks turned
 * and wobbled apart, placed at a ratio of its own each frame, so that each frame needs new
 * geometry.
 */
function deckSwf(count: number, paint: string, ratioChange: boolean, step?: number): Uint8Array {
  const pixels: number[] = [];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      pixels.push(...((x >> 2) % 2 === (y >> 2) % 2 ? [255, 230, 120, 40] : [255, 40, 90, 160]));
    }
  }

  const [x0, x1, y0, y1] = DECK_BOX.map((v) => v * TWIPS);
  const bounds: [number, number, number, number] = [x0, x1, y0, y1];
  // The gradient's square, 32768 twips a side, over the deck's box.
  const across = {
    a: (x1 - x0) / 32768,
    d: (y1 - y0) / 32768,
    tx: (x0 + x1) / 2,
    ty: (y0 + y1) / 2,
  };
  const paths = (contours: number[][]): w.PathCommand[][] =>
    contours.map((points) => {
      const at = (k: number): [number, number] => [
        Math.round(points[k] * TWIPS),
        Math.round(points[k + 1] * TWIPS),
      ];
      const commands: w.PathCommand[] = [{ move: at(0) }];
      for (let k = 2; k < points.length; k += 2) {
        commands.push({ line: at(k) });
      }

      commands.push({ line: at(0) });
      return commands;
    });
  const tags: Uint8Array[] = [
    w.backgroundColor(0xf0f0f0),
    w.tag(
      36,
      Uint8Array.from([2, 0, 5, 16, 0, 16, 0, ...zlibCompress(Uint8Array.from(pixels))]),
      true,
    ),
  ];
  const start = paths(deckContours(count, 0, 0, step));
  if (ratioChange) {
    const end = paths(deckContours(count, 0.25, 1.5, step));
    tags.push(
      w.morphShape({
        id: 1,
        startBounds: bounds,
        endBounds: bounds,
        fills: [
          paint === "gradient"
            ? {
                type: 0x10,
                startMatrix: across,
                endMatrix: { ...across, b: across.a / 2 },
                stops: [
                  [0, 0xff2040a0, 0, 0xff20a040],
                  [255, 0xffe0a020, 255, 0xffa020e0],
                ],
              }
            : paint === "bitmap"
              ? {
                  bitmap: 2,
                  type: 0x40,
                  startMatrix: { a: 40, d: 40 },
                  endMatrix: { a: 30, d: 50 },
                }
              : { start: 0xff3366cc, end: 0xffcc6633 },
        ],
        start: start.map((commands) => ({ fill1: 1, commands })),
        end,
      }),
    );
  } else {
    tags.push(
      w.shape({
        id: 1,
        version: 3,
        bounds,
        fills: [
          paint === "gradient"
            ? {
                type: 0x10,
                matrix: across,
                stops: [
                  [0, 0xff2040a0],
                  [255, 0xffe0a020],
                ],
              }
            : paint === "bitmap"
              ? { bitmap: 2, type: 0x40, matrix: { a: 40, d: 40 } }
              : 0xff3366cc,
        ],
        paths: start.map((commands) => ({ fill1: 1, commands })),
      }),
    );
  }

  for (let frame = 0; frame < frames; frame++) {
    tags.push(
      w.place({
        depth: 1,
        ...(frame === 0 ? { character: 1 } : { move: true }),
        ...(ratioChange
          ? { ratio: Math.round((frame * 65535) / Math.max(1, frames - 1)) }
          : { matrix: { tx: (frame % 2) * TWIPS } }),
      }),
      w.showFrame(),
    );
  }

  tags.push(w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: frames, tags });
}

/**
 * `count` lossless bitmaps of their own pixels, the first `drawn` filling a
 * square each on the stage, moving a pixel each frame (--bitmaps, --drawn).
 */
function bitmapsSwf(count: number, drawn: number, respawn: boolean): Uint8Array {
  const SIDE = 128;
  const tags: Uint8Array[] = [w.backgroundColor(0xf0f0f0)];
  for (let i = 0; i < count; i++) {
    // Bands of the bitmap's own colours, and a little noise, as art compresses.
    const raw = new Uint8Array(SIDE * SIDE * 4);
    const hue = (i * 47) & 0xff;
    for (let p = 0; p < SIDE * SIDE; p++) {
      const band = ((p % SIDE) >> 4) + ((p / SIDE) >> 4);
      const noise = random() < 0.1 ? 16 : 0;
      raw[p * 4] = 255;
      raw[p * 4 + 1] = (hue + band * 23 + noise) & 0xff;
      raw[p * 4 + 2] = (i + band * 41) & 0xff;
      raw[p * 4 + 3] = (255 - hue + band * 7) & 0xff;
    }

    const id = i + 1;
    tags.push(
      w.tag(
        36,
        Uint8Array.from([id & 0xff, id >> 8, 5, SIDE, 0, SIDE, 0, ...zlibCompress(raw)]),
        true,
      ),
    );
  }

  const side = SIDE * TWIPS;
  const square: w.PathCommand[] = [
    { move: [0, 0] },
    { line: [side, 0] },
    { line: [side, side] },
    { line: [0, side] },
    { line: [0, 0] },
  ];
  const across = Math.max(1, Math.floor(WIDTH / (SIDE / 2)));
  const at = (k: number) => ({
    tx: (k % across) * (SIDE / 2) * TWIPS,
    ty:
      (Math.floor(k / across) % Math.max(1, Math.floor(HEIGHT / (SIDE / 2)))) * (SIDE / 2) * TWIPS,
  });
  for (let k = 0; k < drawn && !respawn; k++) {
    tags.push(
      w.shape({
        id: count + 1 + k,
        version: 3,
        bounds: [0, side, 0, side],
        fills: [{ bitmap: k + 1, type: 0x41, matrix: { a: TWIPS, d: TWIPS } }],
        paths: [{ fill1: 1, commands: square }],
      }),
    );
  }

  for (let frame = 0; frame < frames; frame++) {
    for (let k = 0; k < drawn; k++) {
      const { tx, ty } = at(k);
      const matrix = { tx: tx + (frame % 2) * TWIPS, ty };
      if (respawn) {
        tags.push(
          ...(frame === 0 ? [] : [w.remove(k + 1)]),
          w.place({ depth: k + 1, character: k + 1, matrix }),
        );
      } else {
        tags.push(
          w.place({
            depth: k + 1,
            ...(frame === 0 ? { character: count + 1 + k } : { move: true }),
            matrix,
          }),
        );
      }
    }

    tags.push(w.showFrame());
  }

  tags.push(w.end());
  return w.swf({ width: WIDTH, height: HEIGHT, frameRate: 24, frameCount: frames, tags });
}

// --checkout DIR plays another built checkout's packages with this harness, for an A/B.
const checkout = args.includes("--checkout") ? args[args.indexOf("--checkout") + 1] : undefined;
const mounts: [string, string][] = [];
if (checkout) {
  for (const [prefix, pkg] of [
    ["player", "player"],
    ["native", "native"],
    ["format", "format"],
    ["render", "render"],
    ["codegen", "codegen"],
    ["context3d-backend", "context3d"],
    ["runtime", "runtime"],
  ]) {
    mounts.push([`/${prefix}/`, `${resolve(checkout)}/packages/${pkg}/dist/`]);
  }
}

async function inNode(input: Uint8Array | string): Promise<never> {
  // The benchmark page drives these scenes after loading the SWF.
  for (const flag of ["--toggle", "--toggle-branches", "--toggle-static", "--hover", "--idle"]) {
    if (args.includes(flag)) {
      throw new Error(`${flag} needs the browser benchmark`);
    }
  }

  const threads = args.includes("--threads")
    ? args[args.indexOf("--threads") + 1].split(",").map(Number)
    : [0, 1, 3, 7];
  const stage = args.includes("--stage") || typeof input === "string";
  await benchNode(input, {
    frames,
    warmup: WARMUP,
    threads,
    runs: option("runs", 3),
    json: args.includes("--json"),
    digest: args.includes("--digest"),
    stageScale: stage ? option("resolution", 1) : undefined,
  });
  // benchNode sets exitCode where the runs drew different pixels.
  process.exit(process.exitCode ?? 0);
}

if (args.includes("--swf")) {
  if (args.includes("--node")) {
    await inNode(args[args.indexOf("--swf") + 1]);
  }

  await playFile(args[args.indexOf("--swf") + 1]);
  process.exit(0);
}

function scriptStats(steps: { frames: number; advance: number }[]) {
  const ms = steps.filter((s) => s.frames > 0).map((s) => s.advance);
  return {
    mean: ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length),
    median: quantile(ms, 0.5),
    p99: quantile(ms, 0.99),
    max: Math.max(0, ...ms),
    ...(args.includes("--json") ? { ticks: ms } : {}),
  };
}

/**
 * --swf: the SWF at `path` played in real time, as the web element plays it, and each animation
 * frame's work timed: the frames that took longer than one of the SWF's listed with what the
 * renderer did in them.
 */
async function playFile(path: string): Promise<void> {
  const played = await playPlayer(new Uint8Array(readFileSync(path)), option("frames", 0), {
    gpu: args.includes("--gpu"),
    drawer,
    threads: rasterThreads,
    resolution: option("resolution", 1),
    mounts,
    cpuProfilePath: cpuProfile,
    census: args.includes("--census"),
    multiDraw: !args.includes("--no-multi-draw"),
    bitmapResolution:
      args.includes("--bitmap-resolution") &&
      args[args.indexOf("--bitmap-resolution") + 1] === "display"
        ? "display"
        : "stage",
    pipelined: args.includes("--pipelined"),
  });
  if (played.error) {
    console.error(played.error);
    process.exit(1);
  }

  const steps = played.steps;
  const profile = cpuProfile ? readProfile(cpuProfile) : null;
  const budget = 1000 / played.frameRate;
  const spikeMs = option("spike", budget);
  const total = steps.map((s) => s.advance + s.draw + s.gl);
  // The animation frames that played a frame or drew: at 30 fps on a 60 Hz display, half do neither.
  const working = total.filter((_, k) => steps[k].frames > 0 || steps[k].draw > 0);
  const spikes = steps.map((s, k) => ({ ...s, k, ms: total[k] })).filter((s) => s.ms > spikeMs);
  const linked = played.links.filter((l) => l.step >= 0);
  const startupLinks = played.links.filter((l) => l.step < 0);
  const playedFrames = steps.reduce((n, s) => n + s.frames, 0);
  const seconds = (steps.at(-1)?.at ?? 0) / 1000;
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  // The animation frames that played more than one of the SWF's, catching up, and none.
  const doubled = steps.filter((s) => s.frames > 1).length;
  const drew = steps.filter((t) => t.draw > 0);
  const report = {
    renderer: played.gpu,
    parallel: played.parallel,
    resolution: option("resolution", 1),
    samples: played.samples,
    frameRate: played.frameRate,
    frameCount: played.frameCount,
    frames: playedFrames,
    seconds: round(seconds),
    // Of the SWF's frames, the share its rate asked for in that time that played.
    kept: round(playedFrames / Math.max(1, seconds * played.frameRate)),
    firstFrameMs: round(played.first),
    rendererMadeMs: round(played.renderer),
    startupLinks: startupLinks.length,
    startupLinkMs: round(sum(startupLinks.map((l) => l.ms))),
    links: linked.length,
    linkMs: round(sum(linked.map((l) => l.ms))),
    worstLinkMs: round(Math.max(0, ...linked.map((l) => l.ms))),
    step: {
      median: round(quantile(working, 0.5)),
      p90: round(quantile(working, 0.9)),
      p99: round(quantile(working, 0.99)),
      max: round(Math.max(0, ...total)),
    },
    // The scripts' part of the frames that ran any.
    script: scriptStats(steps),
    doubled,
    // Of the frames that drew, the median ms drawing and waiting for the GPU.
    drawMedian: round(
      quantile(
        drew.map((t) => t.draw),
        0.5,
      ),
    ),
    glMedian: round(
      quantile(
        drew.map((t) => t.gl),
        0.5,
      ),
    ),
    displayMB: round(played.displayBytes / 2 ** 20),
    ...(drawer ? { drawer, drawerCounts: played.drawerCounts } : {}),
    spikeMs: round(spikeMs),
    spikes: spikes.map((s) => ({
      ...(profile ? { functions: within(profile, s.begun, s.ms) } : {}),
      // The frame shown after it: 0 before the first.
      frame: s.played + s.frames,
      frames: s.frames,
      atS: round(s.at / 1000),
      ms: round(s.ms),
      advance: round(s.advance),
      draw: round(s.draw),
      gl: round(s.gl),
      work: Object.fromEntries(Object.entries(s.work).map(([key, v]) => [key, round(v)])),
    })),
    ...(args.includes("--census") ? { census: summarise(framesFrom(played.census, 0)) } : {}),
  };
  if (args.includes("--json")) {
    console.log(JSON.stringify(report));
    return;
  }

  const ms = (v: number) => `${v.toFixed(1)} ms`;
  console.log(
    `${path.split("/").at(-1)}: ${report.frames} of ${report.frameCount} frames at ${report.frameRate} fps in ${report.seconds} s (${Math.round(report.kept * 100)}% of its rate kept), drawn by ${report.renderer}${report.parallel ? ", compiling in parallel" : ""} at ${report.resolution}x, ${report.samples} samples`,
  );
  console.log(
    `  start   first frame ${ms(report.firstFrameMs)}, renderer made in ${ms(report.rendererMadeMs)} with ${report.startupLinks} programs linked (${ms(report.startupLinkMs)})`,
  );
  console.log(
    `  links   ${report.links} while playing, ${ms(report.linkMs)} in all, the worst ${ms(report.worstLinkMs)}`,
  );
  console.log(
    `  step    median ${ms(report.step.median)}  p90 ${ms(report.step.p90)}  p99 ${ms(report.step.p99)}  max ${ms(report.step.max)}; ${doubled} played more than one frame`,
  );
  console.log(
    `  script  median ${ms(report.script.median)}  p99 ${ms(report.script.p99)}  max ${ms(report.script.max)}`,
  );
  if (report.displayMB > 0) {
    console.log(`  bitmaps ${report.displayMB} MB of texture at display resolution`);
  }
  console.log(`  spikes  ${spikes.length} over ${ms(spikeMs)}:`);
  const shown = option("top", 40);
  // The worst, listed in order of play.
  const worst = [...report.spikes]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, shown)
    .sort((a, b) => a.frame - b.frame);
  for (const spike of worst) {
    const work = Object.entries(spike.work)
      .map(([key, v]) => `${key} ${v}`)
      .join(", ");
    console.log(
      `    frame ${String(spike.frame).padStart(5)}${spike.frames > 1 ? ` (${spike.frames} played)` : ""} ${spike.atS.toFixed(1).padStart(6)} s  ${ms(spike.ms).padStart(9)} (advance ${spike.advance.toFixed(1)}, draw ${spike.draw.toFixed(1)}, gl ${spike.gl.toFixed(1)})  ${work}`,
    );
    for (const line of spike.functions ?? []) {
      console.log(`        ${line}`);
    }
  }
  if (spikes.length > shown) {
    console.log(`    and ${spikes.length - shown} more (--top N, --json)`);
  }

  if (report.census) {
    console.log(formatCensus(report.census).join("\n"));
  }
}

/** A sampled profile's samples, each at its time, and the frames they were taken in. */
interface SampledProfile {
  /** When playSwf's steps were timed from, in the profile's clock (µs). */
  startTime: number;
  times: Float64Array;
  samples: number[];
  frames: Map<number, { functionName: string; url: string; lineNumber: number }>;
}

function readProfile(path: string): SampledProfile {
  const profile = JSON.parse(readFileSync(path, "utf8")) as {
    startTime: number;
    nodes: {
      id: number;
      callFrame: { functionName: string; url: string; lineNumber: number };
      children?: number[];
    }[];
    samples: number[];
    timeDeltas: number[];
  };
  const times = new Float64Array(profile.samples.length);
  let t = profile.startTime;
  for (let i = 0; i < times.length; i++) {
    t += profile.timeDeltas[i];
    times[i] = t;
  }

  // The steps are timed from the page's profileMark, its first sample.
  const marks = new Set(
    profile.nodes.filter((n) => n.callFrame.functionName === "profileMark").map((n) => n.id),
  );
  const mark = profile.samples.findIndex((id) => marks.has(id));
  // A sample in wasm counts to the JS function that called into it: a tessellator's, a stroker's.
  const callers = new Map<number, number>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) {
      callers.set(child, node.id);
    }
  }
  const frames = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
  const named = (id: number) => {
    let at: number | undefined = id;
    while (
      at !== undefined &&
      /^(wasm-function|js-to-wasm|wasm-to-js)/.test(frames.get(at)?.functionName ?? "")
    ) {
      at = callers.get(at);
    }

    return at ?? id;
  };
  return {
    startTime: mark >= 0 ? times[mark] : profile.startTime,
    times,
    samples: profile.samples.map(named),
    frames,
  };
}

/**
 * The functions that took the most time themselves in `profile` between `from` ms after the
 * steps' start and `ms` later, each with its ms: what a spike's frame spent its time on.
 */
function within(profile: SampledProfile, from: number, ms: number): string[] {
  const { startTime, times, samples, frames } = profile;
  const begin = startTime + from * 1000;
  const end = begin + ms * 1000;
  const self = new Map<string, number>();
  for (let i = 0; i < times.length; i++) {
    if (times[i] < begin || times[i] >= end) {
      continue;
    }

    const frame = frames.get(samples[i]);
    if (!frame || frame.functionName === "(idle)") {
      continue;
    }

    const dt = ((times[i + 1] ?? times[i]) - times[i]) / 1000;
    const name = `${frame.functionName || "(anonymous)"} ${frame.url
      .replace(/[?#].*/, "")
      .split("/")
      .slice(-2)
      .join("/")}:${frame.lineNumber + 1}`;
    self.set(name, (self.get(name) ?? 0) + dt);
  }

  return [...self]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, t]) => `${t.toFixed(1)} ms ${name}`);
}

const swf =
  avatar > 0
    ? avatarSwf(avatar, filtered, args.includes("--changing"), poseFrames)
    : bitmaps > 0
      ? bitmapsSwf(bitmaps, drawnBitmaps, args.includes("--respawn"))
      : deck > 0
        ? deckSwf(deck, paint, ratioChange, deckTurn)
        : vectors > 0
          ? vectorsSwf(vectors)
          : redraws > 0
            ? redrawSwf(redraws)
            : bursts > 0
              ? burstSwf(bursts, burstEvery)
              : pen > 0
                ? penSwf(pen)
                : texts > 0
                  ? args.includes("--device")
                    ? deviceTextSwf(texts, args.includes("--still"))
                    : textSwf(texts, args.includes("--normal"))
                  : triangles > 0
                    ? trianglesSwf(triangles, args.includes("--culled"))
                    : scrolled > 0
                      ? scrollSwf(scrolled)
                      : readback > 0
                        ? readbackSwf(readback, args.includes("--opaque"))
                        : stamps > 0
                          ? stampsSwf(stamps)
                          : town > 0
                            ? townSwf(town)
                            : timelines > 0
                              ? timelinesSwf(
                                  timelines,
                                  option("loop", 240),
                                  args.includes("--apart"),
                                )
                              : stillCrowd > 0
                                ? stillCrowdSwf(stillCrowd)
                                : stillShapes > 0
                                  ? stillShapesSwf(stillShapes, option("change-every", 0))
                                  : drawnOnce > 0
                                    ? drawnOnceSwf(drawnOnce, shownPerFrame)
                                    : toggleBranches > 0
                                      ? branchSwf(toggleBranches)
                                      : toggle > 0
                                        ? toggleSwf(toggle)
                                        : toggleStatic > 0
                                          ? toggleStaticSwf(toggleStatic)
                                          : scripted > 0
                                            ? scriptedSwf(scripted, args.includes("--still"))
                                            : pulse > 0
                                              ? pulseSwf(
                                                  pulse,
                                                  option("loop", 96),
                                                  option("line", 1),
                                                  option("squash", 1),
                                                )
                                              : masks > 0
                                                ? masksSwf(masks, args.includes("--unmasked"))
                                                : maskedFilters > 0
                                                  ? maskedFiltersSwf(
                                                      maskedFilters,
                                                      maskMode,
                                                      maskOffset,
                                                    )
                                                  : blends > 0
                                                    ? blendsSwf(
                                                        blends,
                                                        blendFills,
                                                        blendClips,
                                                        blendAfter,
                                                        blendFresh,
                                                      )
                                                    : branches > 0
                                                      ? branchSwf(branches)
                                                      : rig > 0
                                                        ? rigSwf(
                                                            rig,
                                                            args.includes("--swap"),
                                                            args.includes("--fresh"),
                                                            args.includes("--blurred") ||
                                                              filtered > 0,
                                                            args.includes("--glide"),
                                                          )
                                                        : gradients > 0
                                                          ? gradientsSwf(
                                                              gradients,
                                                              copies,
                                                              tint,
                                                              gradientSize,
                                                            )
                                                          : blendedDraws >= 0
                                                            ? blendedDrawsSwf(blendedDraws, icons)
                                                            : tiles > 0
                                                              ? tilesSwf(tiles)
                                                              : smallDraws > 0
                                                                ? smallDrawsSwf(smallDraws)
                                                                : synthetic();
if (args.includes("--write-swf")) {
  writeFileSync(args[args.indexOf("--write-swf") + 1], swf);
  process.exit(0);
}

if (args.includes("--node")) {
  await inNode(swf);
}

const result = await benchPlayer(swf, frames, {
  drawer,
  threads: rasterThreads,
  gpu: args.includes("--gpu"),
  mounts,
  idleRenders,
  toggle: toggleBranches > 0 ? 0 : toggle > 0 ? toggle : toggleStatic > 0 ? 0 : -1,
  antialias: args.includes("--antialias"),
  toggleEvery,
  allocs: args.includes("--allocs"),
  profilePath: profile,
  pace,
  cpuProfilePath: cpuProfile,
  finishEvery: args.includes("--pipelined") ? 30 : 1,
  hover: args.includes("--hover"),
  snapshotPath: args.includes("--snapshot") ? args[args.indexOf("--snapshot") + 1] : undefined,
  metered: args.includes("--counts"),
  census: args.includes("--census"),
  multiDraw: !args.includes("--no-multi-draw"),
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}

/** Each meter's mean over `frames`, rounded to two places. */
function perFrame(frames: Record<string, number>[]): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const frame of frames) {
    for (const [key, value] of Object.entries(frame)) {
      sums[key] = (sums[key] ?? 0) + value;
    }
  }

  return Object.fromEntries(
    Object.entries(sums).map(([key, sum]) => [key, Math.round((sum / frames.length) * 100) / 100]),
  );
}

const tick = result.tick.slice(WARMUP);
const draw = result.draw.slice(WARMUP);
const gl = result.gl.slice(WARMUP);
const total = tick.map((t, i) => t + draw[i] + gl[i]);
const stats = (values: number[]) => ({
  median: quantile(values, 0.5),
  p90: quantile(values, 0.9),
  max: values.length > 0 ? Math.max(...values) : 0,
});
const tessellation = result.tessellation.slice(WARMUP);
const summary = {
  shapes:
    bitmaps > 0
      ? `${bitmaps} bitmaps, ${drawnBitmaps} drawn${args.includes("--respawn") ? ", a new instance each frame" : ""}`
      : deck > 0
        ? `deck of ${deck} contours, ${paint}, ${ratioChange ? "a new ratio each frame" : "moving"}`
        : vectors > 0
          ? `${vectors} shapes built once, moving and turning`
          : redraws > 0
            ? `${redraws} shapes drawn anew each frame`
            : bursts > 0
              ? `${bursts} discs drawn anew ${burstEvery > 1 ? `every ${burstEvery} frames` : "each frame"} in add`
              : pen > 0
                ? `pen of ${pen}`
                : texts > 0
                  ? `${texts} text fields, ${args.includes("--device") ? (args.includes("--still") ? "device font, still" : "device font") : args.includes("--normal") ? "normal" : "advanced"}`
                  : triangles > 0
                    ? `${triangles} textured triangles drawn each frame${args.includes("--culled") ? ", culled" : ""}`
                    : scrolled > 0
                      ? `scrolled bitmap of ${scrolled}`
                      : readback > 0
                        ? `readback of ${readback} edges${args.includes("--opaque") ? ", opaque" : ""}`
                        : town > 0
                          ? `town of ${town}`
                          : timelines > 0
                            ? `${timelines} timelines of ${option("loop", 240)} frames${args.includes("--apart") ? ", apart" : ""}`
                            : stillCrowd > 0
                              ? `still crowd of ${stillCrowd}, one in 32 playing`
                              : stillShapes > 0
                                ? `${stillShapes} distinct shapes, standing still`
                                : drawnOnce > 0
                                  ? `${drawnOnce} distinct shapes, ${shownPerFrame} shown a frame, each once`
                                  : toggleBranches > 0
                                    ? `toggle of ${toggleBranches} branches`
                                    : toggle > 0
                                      ? `toggle of ${toggle}`
                                      : toggleStatic > 0
                                        ? `static toggle of ${toggleStatic}`
                                        : scripted > 0
                                          ? `scripted rig of ${scripted}${args.includes("--still") ? ", still" : ""}`
                                          : pulse > 0
                                            ? `pulsing rig of ${pulse}, loop of ${option("loop", 96)}, lines ${option("line", 1)} twips${pace > 0 ? `, ${pace} ms apart` : ""}`
                                            : masks > 0
                                              ? `${masks} masked lists${args.includes("--unmasked") ? ", unmasked" : ""}`
                                              : maskedFilters > 0
                                                ? `${maskedFilters} filtered sprites under masks, ${maskMode}${maskOffset ? `, ${maskOffset} px apart` : ""}`
                                                : blends > 0
                                                  ? `${blends} blended shapes${blendFills > 1 ? `, ${blendFills} fills to a coloured one` : ""}${blendClips || blendFresh ? ", each in a blended clip" : ""}${blendFresh ? " over the other in invert" : ""}`
                                                  : branches > 0
                                                    ? `${branches} branches`
                                                    : rig > 0
                                                      ? `rig of ${rig}${["swap", "fresh", "blurred", "glide"].map((o) => (args.includes(`--${o}`) ? `, ${o}` : "")).join("")}${filtered > 0 ? `, every ${ordinal(filtered)} part blurred` : ""}${added ? ", added" : ""}`
                                                      : gradients > 0
                                                        ? `${gradients} gradients, ${copies} copies each, ${gradientSize} pixels, tint ${tint}`
                                                        : blendedDraws >= 0
                                                          ? `${blendedDraws} objects of ${option("parts", 40)} parts and ${icons} icons drawn into ${args.includes("--layer") ? "one bitmap" : "bitmaps"} in ${drawnIn} a frame and ${args.includes("--shown") ? "shown" : "read"}, ${args.includes("--kept") ? "the same" : "new"} each time${args.includes("--backdrop") ? `, over ${option("backdrop", 0)} ellipses` : ""}`
                                                          : tiles > 0
                                                            ? `a scene of ${tiles} parts drawn at ${tileScale}x in tiles of ${tileSize}, each read, every ${tilesEvery} frames`
                                                            : smallDraws > 0
                                                              ? `${smallDraws} new objects drawn into small bitmaps every ${burstsEvery} frames, ${args.includes("--shown") ? "shown" : args.includes("--at-once") ? "each read at once" : "read one by one later"}`
                                                              : shapes,
  ...(drawer ? { drawer, threads: rasterThreads } : {}),
  ...(readback > 0 ? { readbackWidth, readbackCycle, readbackFresh, readbackAdd } : {}),
  ...(blendedDraws >= 0
    ? { learning: stats(result.tick.slice(0, WARMUP)), ticks: result.tick }
    : {}),
  // Every capture, the first ones too, in which the drawer learns.
  ...(tiles > 0
    ? { captures: result.tick.filter((_, i) => i % tilesEvery === 0).map((t) => Math.round(t)) }
    : {}),
  // The frames that drew a burst of small draws, and all the ticks, which wait for the reads.
  ...(smallDraws > 0
    ? {
        bursts: result.tick.filter((_, i) => i % burstsEvery === 0).map((t) => Math.round(t)),
        tickMean: Math.round((tick.reduce((a, b) => a + b, 0) / tick.length) * 100) / 100,
      }
    : {}),
  counts: result.counts,
  heapMb: result.heap.map((b) => Math.round(b / 1e5) / 10),
  geometry: result.geometry,
  retainedMb: {
    heap: Math.round(result.retained.heap / 1e5) / 10,
    buffers: Math.round(result.retained.buffers / 1e5) / 10,
  },
  frames,
  swfBytes: swf.length,
  renderer: result.renderer,
  firstFrameMs: result.first,
  tick: stats(tick),
  draw: stats(draw),
  gl: stats(gl),
  tessellation: stats(tessellation),
  frame: stats(total),
  // The frames' mean, whole: pipelined, the time the slower of the page and the GPU takes a frame.
  frameMean: Math.round((total.reduce((a, b) => a + b, 0) / total.length) * 100) / 100,
  idle: stats(result.idle.slice(WARMUP * idleRenders)),
  // Each counter's mean over the measured frames: draws, binds, uploads, lines stroked.
  ...(args.includes("--counts") ? { perFrame: perFrame(result.meters.slice(WARMUP)) } : {}),
  ...(readback && args.includes("--counts")
    ? {
        readbackMs: stats(
          result.meters.slice(WARMUP).flatMap((f) => (f.readbacks ? [f.readbackMs] : [])),
        ),
      }
    : {}),
  // Frames are numbered from 2, as the meters are: those after the warm-up.
  ...(args.includes("--census")
    ? { census: summarise(framesFrom(result.census, WARMUP + 2)) }
    : {}),
  ...(args.includes("--allocs")
    ? { allocatedKbPerFrame: Math.round(result.allocated / 1024 / (frames - 1)) }
    : {}),
  ...(toggleBranches > 0
    ? {
        attached: stats(total.filter((_, i) => (i + WARMUP + 2) % 2 === 0)),
        detached: stats(total.filter((_, i) => (i + WARMUP + 2) % 2 === 1)),
        attachedDraw: stats(draw.filter((_, i) => (i + WARMUP + 2) % 2 === 0)),
        attachedGl: stats(gl.filter((_, i) => (i + WARMUP + 2) % 2 === 0)),
      }
    : {}),
};
/** A sampled CPU profile's self time by function and by where its code is from, in ms a frame. */
function selfTimes(path: string, measured: number): { areas: string[]; functions: string[] } {
  const profile = JSON.parse(readFileSync(path, "utf8")) as {
    nodes: {
      id: number;
      callFrame: { functionName: string; url: string; lineNumber: number };
    }[];
    samples: number[];
    timeDeltas: number[];
  };
  const byId = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
  const functions = new Map<string, number>();
  const areas = new Map<string, number>();
  for (let i = 0; i < profile.samples.length; i++) {
    const frame = byId.get(profile.samples[i]);
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    if (!frame || frame.functionName === "(idle)") {
      continue;
    }

    const url = frame.url.replace(/[?#].*/, "");
    const area = /^\(/.test(frame.functionName)
      ? frame.functionName
      : (/\/(player|render|runtime|codegen|format)\//.exec(url)?.[1] ?? (url ? "other" : "native"));
    const name = `${frame.functionName || "(anonymous)"} ${url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`;
    functions.set(name, (functions.get(name) ?? 0) + dt);
    areas.set(area, (areas.get(area) ?? 0) + dt);
  }

  const top = (m: Map<string, number>, n: number) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, v]) => `${(v / measured).toFixed(3).padStart(7)} ms  ${k}`);
  return { areas: top(areas, 12), functions: top(functions, 30) };
}

interface AllocNode {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: AllocNode[];
}

/**
 * A sampled heap profile's bytes by the function that allocated them, in KB a frame: those under
 * the bench's frames' tick and render alone, as allocatedKbPerFrame counts them.
 */
function allocSites(path: string, measured: number): string[] {
  const profile = JSON.parse(readFileSync(path, "utf8")) as { head: AllocNode };
  const sites = new Map<string, number>();
  const walk = (node: AllocNode, inBench: boolean, inFrame: boolean): void => {
    const { functionName, url, lineNumber } = node.callFrame;
    const bench = inBench || functionName === "benchSwf";
    const frame = inFrame || (bench && (functionName === "tick" || functionName === "render"));
    if (frame && node.selfSize > 0) {
      const file = url
        .replace(/[?#].*/, "")
        .split("/")
        .slice(-2)
        .join("/");
      const name = `${functionName || "(anonymous)"} ${file}:${lineNumber + 1}`;
      sites.set(name, (sites.get(name) ?? 0) + node.selfSize);
    }

    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i], bench, frame);
    }
  };
  walk(profile.head, false, false);

  return [...sites]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([k, v]) => `${(v / 1024 / measured).toFixed(1).padStart(7)} KB  ${k}`);
}

if (args.includes("--json")) {
  console.log(JSON.stringify(summary));
} else {
  const ms = (v: number) => `${v.toFixed(2)} ms`;
  console.log(
    `${summary.shapes}${typeof summary.shapes === "string" ? "" : " shapes"}, ${frames} frames, SWF of ${swf.length} bytes; first frame ${ms(result.first)}; drawn by ${result.renderer}${args.includes("--no-multi-draw") ? " without WEBGL_multi_draw" : ""}`,
  );
  console.log(
    `  counts  ${JSON.stringify(result.counts)}; JS heap ${summary.heapMb[0]} to ${summary.heapMb[1]} MB`,
  );
  console.log(
    `  held    ${summary.retainedMb.heap} MB of JS heap and ${summary.retainedMb.buffers} MB of array buffers after a full collection`,
  );
  if (result.geometry) {
    const mb = (bytes: number) => (bytes / 1e6).toFixed(1);
    const g = result.geometry;
    console.log(
      `  geometry ${g.count} held, their CPU copies ${mb(g.bufferBytes)} MB of buffers (${mb(g.vertexBytes)} MB vertices, ${mb(g.indexBytes)} MB indices; ${mb(g.smallBufferBytes)} MB small, ${mb(g.glyphBufferBytes)} MB glyph quads); the atlas's indices ${mb(g.ownBytes ?? 0)} MB`,
    );
  }

  console.log(
    `  tick    median ${ms(summary.tick.median)}  p90 ${ms(summary.tick.p90)}  max ${ms(summary.tick.max)}`,
  );
  if (summary.learning) {
    console.log(
      `  first   ${WARMUP} ticks: median ${ms(summary.learning.median)}  max ${ms(summary.learning.max)}`,
    );
  }

  if (summary.bursts) {
    console.log(`  bursts  ${summary.bursts.join(" ")} ms; tick mean ${ms(summary.tickMean ?? 0)}`);
  }

  if (summary.captures) {
    console.log(`  captures ${summary.captures.join(" ")} ms`);
  }

  console.log(
    `  draw    median ${ms(summary.draw.median)}  p90 ${ms(summary.draw.p90)}  max ${ms(summary.draw.max)}`,
  );
  console.log(`  gl      median ${ms(summary.gl.median)}  p90 ${ms(summary.gl.p90)}`);
  console.log(
    `  tess    median ${ms(summary.tessellation.median)}  p90 ${ms(summary.tessellation.p90)}  max ${ms(summary.tessellation.max)} (of the draw)`,
  );
  if (idleRenders > 0) {
    console.log(
      `  idle    median ${ms(summary.idle.median)}  p90 ${ms(summary.idle.p90)} a render`,
    );
  }
  if (toggleBranches > 0 || toggle > 0 || toggleStatic > 0) {
    // Frame k (from 2) takes the objects off on odd k; the warm-up's 10 are left out.
    const off = draw.filter((_, i) => (i + WARMUP + 2) % 2 === 1);
    const on = draw.filter((_, i) => (i + WARMUP + 2) % 2 === 0);
    console.log(
      `  draw    off median ${ms(quantile(off, 0.5))}  back median ${ms(quantile(on, 0.5))}`,
    );
  }

  console.log(
    `  frame   median ${ms(summary.frame.median)}  p90 ${ms(summary.frame.p90)}  mean ${ms(summary.frameMean)}`,
  );
  if (summary.allocatedKbPerFrame !== undefined) {
    console.log(`  allocs  ${summary.allocatedKbPerFrame} KB a frame, sampled`);
    if (profile) {
      console.log("  allocated a frame, by function:");
      console.log(
        allocSites(profile, frames - 1)
          .map((line) => `    ${line}`)
          .join("\n"),
      );
    }
  }

  if (summary.census) {
    console.log(formatCensus(summary.census).join("\n"));
  }

  if (cpuProfile) {
    // Profiled from the 12th frame (page.ts, PROFILED_FROM) to the last.
    const { areas, functions } = selfTimes(cpuProfile, frames - 11);
    console.log("  self time a frame, by area:");
    console.log(areas.map((line) => `    ${line}`).join("\n"));
    console.log("  self time a frame, by function:");
    console.log(functions.map((line) => `    ${line}`).join("\n"));
  }
}
