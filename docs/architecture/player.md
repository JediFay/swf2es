# The player

The player keeps Flash's display list and timeline
(`packages/player/src`: `display/timeline.ts` reads a SWF's definitions and
frames, `display/display.ts` gathers the display list, whose kinds of
display object each have a module of their own: `displayobject.ts`,
`container.ts`, `movieclip.ts`, `buttonobject.ts`, `shapeobject.ts`,
`textobjects.ts`, `bitmapobject.ts`, `videoobject.ts`, with `walk.ts` for
the frame's walks and `instantiate.ts` for what a character makes), and
the renderer draws it (`scene/view.ts`, `RenderView`): each frame it walks
the display list into a scene list for `@swf2es/render`, keeping what a
display object drew while it is unchanged (see [Rendering](rendering.md#rendering)).

## Source layout

`packages/player/src` is grouped by what each part of the player does,
and the player's paths in this document are relative to it:

- `index.ts` is the package's default entry point; the separate experimental
  `@swf2es/player/context3d` entry installs Stage3D natives only when requested.
  `workers/thread.ts` is the entry a background worker imports
  (`@swf2es/player/worker`, with the primordial's messages in `workers/protocol.ts`);
  `player.ts` runs a SWF,
  `scripting.ts` connects it to the runtime and the compiler, with its
  parts in `scripting/`: `frame.ts` runs a frame's phases and a goto's
  cycle, `frame-scripts.ts` the rounds of frame scripts, `construct.ts`
  makes what timelines placed alive, `api-version.ts` picks the API
  version the SWFs run at, `connections.ts` keeps the hosts' sockets
  for destroy to close, `code.ts` compiles and links the SWFs' code
  into their application domains and tells whose code runs, `sha256.ts`
  names the ABCs it compiles, `events.ts` dispatches events to AS3
  listeners, `lifecycle.ts` tells display objects they were added or
  removed and keeps the orphans, `loads.ts` takes what Loaders and
  URLStreams ask for through the host and gives it to a frame,
  `symbols.ts` keeps what SymbolClass
  bound classes to, the fonts registered and the sounds' shared decodes,
  `timers.ts` keeps the clock and the timers that fire by it,
  `clipboard.ts` what the clipboard holds and when scripts may touch it,
  `full-screen.ts` the stage's display state and its full screen source rect,
  `workers.ts` the workers as one VM sees them, `handover.ts` the
  modules the primordial hands them (see [Workers](services.md#workers)).
  `hosts.ts`
  holds what a host may supply in place of the browser (navigation,
  shared objects' storage, the platform Capabilities reports, the
  clipboard's writes) with the browser's defaults, and the interfaces of what only a host supplies
  (ExternalInterface's page, a renderer's draws, fetches, sockets, the
  threads workers run on).
- `display/`: the display list and the timeline, and what they are made
  of: shapes, morphs, drawings and what they read back as, bounds and hit
  tests, 9-slice scaling, geometry, 3D matrices, colour transforms,
  gradients' ramps, and filters as records of their values.
- `text/`: text fields' model and layout, static text, fonts and CSS.
- `bitmap/`: the pixel store and its operations on the CPU, bitmap
  filters, decoded images and PNG and JPEG encoding.
- `media/`: sound: decoding and the host's device (`audio.ts`), MP3
  frames' headers (`mp3.ts`), what `Sound.extract` reads (`extract.ts`),
  and the sounds the player plays, the timeline's and scripts' channels
  (`sounds.ts`).
- `input/` handles the pointer (`pointer.ts`), its hit test (`hit-test.ts`)
  and drags (`drag.ts`), the keyboard and game controllers (`gamepad.ts`).
  Once a SWF uses `GameInput`, the player polls `navigator.getGamepads()`
  each frame. It lists axes first (`AXIS_0`, …), then buttons in
  browser order. As with XInput in AIR, the first button on a four-axis
  pad is `BUTTON_4`. A positive `sampleInterval` also allows samples
  between frames. Each changed control sends one event before `ENTER_FRAME`.
  After `pnpm build`, run `node tests/player/game-input.ts` to compare a
  controller's values in a SWF with the buttons the browser reports. The
  page also offers the SWF for download.
- `printing.ts` captures each `PrintJob.addPage` from the renderer. The
  [AVM1 print actions](../avm1.md#printing) share the same renderer and
  dialog. The browser and desktop player offer one virtual printer, initially A4
  portrait. A user gesture starts the job. The system dialog opens at
  `send()`, when the pages are ready, so `start()` cannot report a later
  cancellation. In AIR, paper selection, orientation and copies apply to the
  document. The dialog owns the final printer, page range and margins.
  AIR cannot print silently or open a separate page setup dialog.
  Pages are raster images at up to 144 ppi, including vector content.
  One job holds up to 32 million pixels or 256 sheets, counting copies.
  After `pnpm build`, run `node tests/web/printing.ts --serve` to print
  two sample pages or save them as a PDF.
- `cpu/`: the CPU drawer (`@swf2es/player/cpu`, `cpuDrawer`): a
  `RenderView` of no canvas over render's CPU backend, BitmapData's draws
  of display objects for a host with no GPU. The same directory holds
  the optional backend that a WebGL view loads with `drawer: "auto"`.
  Only this directory imports `@swf2es/render/cpu`.
- `scene/`: the view that drives `@swf2es/render` (`view.ts`,
  `RenderView`, `@swf2es/player/scene`: its state, the frame, the canvas
  and its context), the display list's walk (`walk.ts`) with its spans
  (`span-walk.ts`), masks (`mask-walk.ts`) and 3D objects' passes
  (`plane-pass.ts`), `BitmapData.draw`'s passes (`snapshots.ts`,
  `store-draws.ts`), and what only it uses: shapes' fills resolved (`fills.ts`)
  and made geometries (`shapes.ts`), kept while drawn with bitmaps'
  quads and glyphs' fills (`parts.ts`), the textures paints sample
  (`paints.ts`), a stale bitmap cache's shapes (`stale-shapes.ts`),
  lines stroked (`strokes.ts`) and kept by the transform they are seen
  through (`lines.ts`), masks (`masks.ts`), filters worked out into
  passes (`filters.ts`) and a filtered object's layer and kept output
  (`filter-layers.ts`), 3D objects' bitmaps and quads (`planes.ts`),
  text as items (`text.ts`) drawn with device text's runs
  (`text-items.ts`) and advanced text's glyph quads (`advanced.ts`), the
  pointer on the canvas (`pointer.ts`) and the context menu
  (`context-menu.ts`).
- `playerglobal/`: the `flash.*` classes, a path per package and class,
  and the AIR classes the player declares itself (`air/`, see
  [AIR's WebSocket](services.md#airs-websocket)).

`playerglobal/` holds AS3's bindings only, and depends one way: its
natives and hooks import the rest of the player, and the rest imports
playerglobal once, where `scripting.ts` registers `playerNatives` and
`playerHooks` from `playerglobal/index.ts` with the runtime. What the
player needs for itself, though a `flash.*` class shows it to scripts,
lives outside it: event dispatch, the host interfaces, the timeline's
sounds and the channels' state, a display object's root.
`tests/unit/boundaries.test.ts` rejects any other import of it.

`Scripting` (`scripting.ts`) is the runtime with playerglobal registered,
the display object its `create` hook takes, and the frame: its events,
frame scripts, gotos' cycles and the construction of what timelines
placed, each in a module of its own in `scripting/` (`frame.ts`,
`frame-scripts.ts`, `construct.ts`) as free functions given the
`Scripting`, which keeps the methods the natives and the player call
(`frame`, `runFrameScripts`, `gotoCycle`, `construct`), each calling into
them. What else scripts need that keeps state of its own is a part it
holds, a class in `scripting/` given the `Scripting` for what they
share: `code`, `symbols`, `lifecycle`, `loads`, `timers` and `workers`. The natives
and the player reach a part through it, as `s.loads.requestLoad`; the
host's own calls, `loadLibraries` and `settled`, stay on `Scripting`.

The unit tests mirror this tree: `tests/unit/player/<path>.test.ts` tests
`<path>.ts`, a playerglobal class's under
`playerglobal/flash/<package>/<Class>.test.ts`. `tests/unit/mirror.test.ts`
rejects a test that mirrors no source, but for the few that cut across
modules, which it lists with their reasons.

## Scripts and the display list

An AS3 SWF's display objects are AS3 objects: a timeline child whose
symbol has a class (`SymbolClass`) is an instance of that class, the root
is one of the document class, and `new Sprite()` in a script is on the
display list once added. The player keeps one object with two faces, as
Ruffle and AwayFL do: the runtime allocates every instance of
`flash.display::DisplayObject` and its subclasses through a `create` hook
on that class (hooks' allocation is inherited through `Traits.create`),
which attaches a player `DisplayObject` as `$display`, and the player's
object points back with `object`. The natives of the display classes
(`packages/player/src/playerglobal/flash/display/...`) read and write
`$display`. They are written as a class of getters, setters and methods,
whose members `registerNativeClass` (the runtime's `natives/define.ts`,
beside `plain`) registers under the names the compiler binds, `Class#get:x`, `Class#set:x`,
`Class#method` and `Class.method` for a static, each through `plain()`,
so it runs with the AS3 object as `this`; the class is only how they are
written, and a private native is registered by name beside it. The class
lives in the factory that makes the natives, so it closes over its
`Scripting`; an AVM1 movie's children, and a timeline child without a
class, have `object === null`, and nothing in `display/display.ts` or `scene/view.ts`
depends on which VM drives them.

Construction follows Flash's order, which playerglobal's own constructors
fix: `Sprite()` calls its private native `constructChildren()` after
`constructsuper`, so a symbol's first frame's children's classes are
constructed before the subclass's constructor body runs and can reach
them by name. The player constructs a timeline child whose symbol has a
class by making its player object, placing its first frame's children,
setting it as the one pending, and calling `rt.construct(cls)`: the
`create` hook takes the pending object instead of making one, and
`constructChildren` makes the placed children alive, so the constructor
finds them in `numChildren` before `super()` and constructed after it, as
the main and a loaded root do too (`instantiation_on_enter_frame`). A `new
Sprite()` from a script finds nothing pending, gets a fresh player object,
and places its first frame in `constructChildren`. Only a MovieClip plays
its timeline: the `create` hook stops a symbol of more than one frame whose
class extends Sprite but not MovieClip, the root's included, on its first
frame, as Flash does, where fl.controls' components keep their skins on a
second frame (the `sprite-frames` case). A timeline has as many frames as
its header says, but plays only as far as its ShowFrame tags end: from
there it loops to its first frame where an End tag ends it and it ended
more than one, and else stays, the root as well, still playing to
`isPlaying`, as adl shows (`end-tags`, the corpus's
`missing_frame_scripts`); its stream sound stops there, as a stopped
clip's does, which adl's harness, without sound, cannot show. A frame played on
places its new children at once, but makes their AS3 objects only after
`ENTER_FRAME`, in a construct phase before `frameConstructed`: until then
a script counts them in `numChildren` and `getChildAt` gives null. Their
classes are ready as the frame plays, their scripts run, and one taken off
before the phase is never made (`delayed_symbolclass`). A goto makes what
it places at once, but before version 10 one a frame script asks for of
another clip, which makes it once that script returns (`late-scripts-9`).
`EventDispatcher()` calls its private native
`ctor`, and `InteractiveObject()` calls `addEventListener`, so event
dispatch is part of the first slice: listeners by type and phase on the
player object, `dispatchEvent` through the player's parent chain
(`scripting/events.ts`), and the frame events the player broadcasts.
The player makes its events of an object put on the list or taken off
only where a listener on the object or above it would hear them: where
none does, no script runs, and none could tell. An event keeps its
fields in AS3, Event's and its subclasses' private variables, which
compiled code reads as slots: dispatch writes the target, current target
and phase into Event's and reads its flags there, by the slots
`eventFields` finds once (under Flash Player's playerglobal, the fields
its natives keep). An EventDispatcher made with a target dispatches as
that target, along its parent chain, its own listeners seeing the target
as the current one (`event-fields`).

A display object nobody named is named `instance` and the next of one
count for the player, which every SWF it loads shares, as it is made:
what a timeline places as it places it, a placed clip's first frame
then too, depth first, before any constructor or field initializer runs
and before the frame's ENTER_FRAME, a place the frame removes at once
among them, and what a script makes as its AS3 object is; a button's
states are named as it is made. A goto names each place the frames it
replays make, in their order, also those it keeps no child of: a clip
placed and removed between, and on a rewind the places of the children it
keeps, as Flash makes an object of each. `Loader.load` and
`loadBytes` take the next in the call, for the root of the SWF to come,
AS3's or AVM1's, which an image's Bitmap, named as it is made, or a load
that fails leaves unused, as Flash Player 32's projector and adl number
them (`tests/unit/player/scripting/name-order.ts`). A timeline child the
SWF names takes none, nor does the main SWF's root, `root1`, and the
stage has no name (`instance-names`).
Only a name from the SWF gives its parent a property of it.

## The frame

A frame runs in the order Flash runs one, which the Flash oracle fixed
case by case: the timelines advanced, which places children and
constructs their classes as it goes; `ENTER_FRAME`; `FRAME_CONSTRUCTED`;
the frame scripts `addFrameScript` registered, once for each frame a clip
enters and again for what a script's goto changes; `EXIT_FRAME`; `RENDER`
when a script invalidated the stage; then the frame is drawn. The first
frame, after the document class is constructed, has no `ENTER_FRAME`
(`events`). The frame events are broadcasts: each display object that
listens hears its own, on the display list or not, in the order the
objects first listened, with no capture or bubble phase. And `SymbolClass`
binds its classes after an eager `DoABC` has run its initializer, so an
instance that initializer makes of a bound class has no timeline children,
and one the constructor makes has (`init`). A goto a frame script asks for
waits until the script returns: `currentFrame` and the children read as
before it through the rest of the script, then the jump happens and the
frame it lands on has its script run in the same phase (`gotos`), before
the script of any child the jump placed, which is constructed with its
parent already on the landing frame (`gotoChild`); a goto from anywhere
else happens at once. All the timelines advance before any frame script
runs, parents' scripts before their children's (`nested`); the clips
whose scripts are to run are fixed as the phase begins, so one a script
removes still runs its own (`loads`, `orphans`).

So are the scripts the walk runs. A script `addFrameScript` registers for
the frame its clip is on while frame scripts run is not the walk's: the
clip waits for the walk to end, and its script runs then, with the others
registered so, in the order they were registered, those they register
after them. It runs though its frame ran a script already, or the walk
would have run the one it replaced, which then runs twice; each call
counts once, however many of its pairs name the frame, and two calls
twice. A clip made with `new` in a frame script runs its first frame's
this way, after the script, in that order: the timeline children its
`super()` made register theirs before it does, and run them first. One
registered outside them, in a constructor or a listener, makes its frame
due again: the next walk runs it, though it ran there before, as adl
shows (`late-scripts`, `late-queue`, the corpus's
`frame_script_cleanup*` and `frame_script_construct`). A goto's cycle,
and a button's early frame, take those registered before them, due in
their own walk, which runs them in its order, and run those registered
in it after it, before their `EXIT_FRAME`. Before version 10, a goto
that a script asks for, to another frame with a script, puts the clip
among them too, once for each goto: the frame a frame script's own goto
lands on has its script run after the walk, not at once, and so has the
frame another frame script sends a clip to, whose children the jump
placed are made once that script returns, and run theirs after it. The
walk runs the landing script as well only where the clip's frame had a
script due as it began, not yet run: then it runs twice; a clip whose
frame ran its script, or has none, as a playing clip's often has not, is
passed by (`late-scripts-9`, `late-queue-9`, the corpus's
`swf_9_frame_script_*`). Scripts that send their clip back and forth, or
register themselves again, or make a clip that does, keep coming: Flash
hangs, and the player's outermost pass of frame scripts runs at most 64
of a clip's, those a goto's cycle or a button's early frame takes over
among them, and 4096 in all, then takes the clip's frame as run. A clip a
frame script made, whose `super()` made a button with an early frame,
still loses a first frame's script it registers after `super()` in that
frame's scripts (below); one registered later runs.

A frame walks the display list once to find the clips that advance, and
once for each round of frame scripts, which a busy scene of some 13,000
objects felt. A walk reads each object's `frameChildren`, a container's
own children array, a button's states, one empty list for the rest, and
its `kind`, not its class, and calls into no object with nothing under
it. Each container can keep the list of clips and buttons at and under it
in that order (`walkList`), with where each clip's own end, for one that
sits a frame out with all it holds; a clip or container that comes, goes
or moves under it drops the lists from its parent up, and the next walk
of everything makes them again, copying those still kept below (a list of
fewer than 32 is not kept, but walked again within its parent's). A
shape or text swapped, as a timeline swaps them on every frame, drops
none. When the frame's walks visited everything, that took a tick in
`walk-bench.ts`'s 13,000 objects from 284 to 117 µs and a round of
scripts from 122 to 44. Since they go by marks (below), only a walk of
everything makes or reads the lists: a round that walks everything, a
button being made, and the checked build's walk of every clip to advance;
the walks by marks visit marked children in the lists' order instead. A
button's states, which it changes without its parent knowing, are walked
as they are. Another round runs only when the last ran a script and
something a round reads changed since it walked, which `scriptWork`
counts: a clip's frame, its frame scripts, `makingChildren` or
`timelineChild`, a children list or a button's states, an object made
alive, the orphans, what scripts made and the scripts' phase. A round
leaves each clip it lists on a frame whose script ran, or held back as it
would be again, so with none of those changed another finds nothing; a
frame whose scripts only stop their clips or set properties takes one. The
checked build's tests (`pnpm test:checked`) run each round left out
anyway and fail if it finds anything to do.

A round walks only where a script may be due. A clip is due when its
frame is not the one whose script last ran (`scriptedFrame`); one that
becomes due marks itself and everything a round walks to reach it
(`markScriptsDue`): its parents, the buttons it is a state of (a state a
button does not show has no parent), and its orphan entry, up to a clip
or button marked already. A child put under a container carries its mark
up, and so does a state given to a button, or a button made to run its
states' first scripts. A round passes by an orphan, a root or a clip not
marked with all it holds, and leaves the mark on what it walks only where
a clip due is at or under it, as one whose script is yet to run must be
found by a round inside its own. Its queue is the whole walk's but for
the clips not due as it walks, which would run nothing there unless a
script made them due before their turn: a goto does, but from version 10
its cycle runs their script at once. A clip of a SWF before version 10,
whose gotos run no cycle, is listed by every round, due or not, as the
whole walk lists it (`listedAlways`): it is marked as it is made alive,
and its mark stays, so a game that loads older asset SWFs walks those
clips and what leads to them, not everything: with `walk-bench.ts --old
50` (650 such clips) a menu of `--orphans 300 --menu 50` went from 58 to
3.5 ms, and with `--old 200` (2,600) from 65 to 11 ms. After an overflow and
without a stage, rounds walk everything; a button being made has all
under it walked, as its round may be the only one to reach it. Once its orphans
held no script due, a menu of buttons a script makes, each running the
frame scripts due, no longer walks them all for each: in
`walk-bench.ts --orphans 300 --menu 50` a menu went from 56 to 1.5 ms,
and a tick from 550 to 350 µs; with `--orphans 1000 --menu 200`, from
about 560 to 5.2 ms. The checked build walks every round both
ways, and fails unless the walk of what is marked lists the clips due in
the whole walk's order and each of the others runs nothing in its turn.

The walk that finds the clips to advance goes by marks too
(`advanceDue`, display/advance.ts), as most clips' advance does nothing:
stopped, or of one frame. A clip's advance does something when it is to
sit the frame out (`fresh`), has a stream to stop, is an AVM1 clip to
stop on its last frame, or plays and has a frame to go on to or loop to
(`MovieClip.advances`, read from `advance` case by case). What makes a
clip so marks it and everything the walk passes to reach it, with the
stops `markScriptsDue` has: `fresh`, a stream, `playing` set, a new frame
or timeline; a new clip is marked as it is made, and a child put under a
container, or a state given to a button, carries its mark up. The walk
lists the clips that advance, in the whole walk's order, passes by what
is not marked, and leaves a mark only where such a clip is at or under it.
It finds them before any advances, so that list is the whole walk's but
for clips that would do nothing in their turn, unless something made
them do something first. Another clip's advance changes only its own
frame, stream and children, but scripts run among the advances: the
listeners of what the timeline puts in and takes off, a named child's
property on its parent, a class's first script as the timeline places its
symbol. Most make no clip left out advance, and cost nothing more. One
that does goes through a setter that marks the clip, which tells the
advances (`AdvanceWatch.changed`) of a clip made before the walk and not
on its list that now advances (`late`). The advances log every change
since the walk to what it read: children, a button's states, parents,
`skipsAfter`, the orphans made and dropped. At the first such clip they
find every clip again as the whole walk found them, from the display list
with those changes undone, and advance all those after the one advancing
(after its second turn, for a button's state walked from two buttons).
In `walk-bench.ts --playing 10 --orphans 1000`, a tick went from 785 to
263 µs (means of three runs' medians), and the stage alone from 160 to
54; with 50 clips whose timelines place and take off children every
frame and hear each (`--churn 50`), from 2,465 to 569 µs, their clips
found again in none of the 3,000 ticks. The checked build walks both ways
every tick, fails unless the clips listed are the whole walk's that
advance, in its order, advances them all, and fails if one left out
advances, or changes as it does, with no clip left out told of; where one
was, the clips found again must be the whole walk's.

In a SWF of version 9 or earlier, a clip a script sends to a frame, by a
goto from its frame script, its listener or another clip's, sits the next
frame out with everything in it: none of them advances, and from the
frame after they go on as before (`goto-children`, recorded as version
9). A goto to the frame it is on counts, so one sent there at every
`ENTER_FRAME` stands still with all in it; a clip off the display list
sits its next frame out there and no later one; and a kid sent to a frame
in the frame its parent was sits out the parent's frame only, not one
more. The player keeps the frame count of the goto on the clip, not a
flag. From version 10 a goto leaves the frames that follow as they were.
The version is the clip's own SWF's, which the case does not try across
a loaded SWF.

From version 10 a goto, once it happens, runs a frame of its own: what it
placed is made alive, and anything frames placed that is still waiting to
be, then `FRAME_CONSTRUCTED` is broadcast, the frame scripts due anywhere
on the display list run, the goto's new frame's among them, and
`EXIT_FRAME` is broadcast, all before the goto returns to a listener that
asked for it, or before the frame script that asked for it is left behind
(`goto-cycle`, `goto-cycle-nested`). A goto in one of those scripts runs
its own inside, and the frame's own phases then find the scripts already
run. A script's goto on itself waits for it even while another clip's
cycle runs inside it. Two scripts that send their clip to each other's
frame nest cycles without end; Flash gives up some 1400 deep, and the
player throws AS3's stack overflow, #1023, at 256, after which no goto
cycle runs for the rest of the frame, so scripts that catch it cannot
start it over. A frame script that asks for a goto and then throws still
has its goto, and the scripts after it still run, as adl has it. What a
goto's cycle runs throws no error into the goto's caller: an error a
script, listener or constructor in the cycle throws is reported as
uncaught, and the cycle and its caller go on, as in Flash and Ruffle.
The goto itself still throws to its caller its own errors: the stack
overflow, #1023, and an unknown scene or label, #2108 and #2109.

A button made in a SWF after version 9 whose up state has a clip runs
such a frame too, once its states are made and its parent has its named
property, before its own constructor: the frame scripts due on the
display list, the orphans' and those of what scripts made, its states'
among them. A clip whose `super()` is making that button has its first
frame's script run there if it registered it before `super()`; else it
keeps it for later when a timeline placed it, by a frame or a frame
script's goto, or a script made it with `new` outside the frame's own
frame scripts, and one a frame script made loses it, as adl shows
(`button-frame-order`, Ruffle's `frame_script_button_order`). Before its
`FRAME_CONSTRUCTED`, that frame makes alive what is placed and not yet
alive, as a frame's construct phase does: so a goto places every child
of the frame it lands on before it makes any alive, and a button among
them makes the rest alive in its early frame, ahead of the clip whose
constructor is making it, as adl shows (`goto-place-first`). A parent's
`FRAME_CONSTRUCTED` listener then finds them all: Flash's own component
parameters are set from one, once for each frame, and a clip made after
it kept none.

A goto plays or stops its clip as it happens, before the frame it lands
on has its script run, so a `stop()` or `play()` there has the last word:
a clip whose every frame stops stays where `gotoAndPlay` from another
clip's script or a listener sends it. A goto a frame script asks for of
its own clip plays or stops it only once the script has returned, over a
`play()` or `stop()` the script calls after it; `nextFrame` and
`prevFrame` past either end stop the clip where it is (`goto-stops`).
`isPlaying` is Flash's own flag apart from the playhead, false for a clip
no script has played, and true still after a deferred `gotoAndStop` or
a `nextFrame` past the end, as adl shows; the player reads the playhead.

A root's scenes and labels come from its DefineSceneAndFrameLabelData;
a timeline without one, or whose data names no scene, a sprite's always,
is one scene named "" whose labels are its FrameLabel tags (`scenes`,
`frame-labels`). The first scene starts at frame 1 whatever its data says,
and a goto finds the FrameLabel tags' labels where the data lists none,
though scripts read none there (the corpus's `movieclip_currentlabels_dupes2`
and `movieclip_goto_scene_last_frame_label`). To a script,
`currentFrame` counts from its scene's first frame, while `totalFrames`
is the whole timeline's. `currentScene.labels`, which `currentLabels`
reads, are the scene's labels counted from its first frame;
`currentLabel` is the last label at or before the frame in any scene;
and `currentFrameLabel` reads FrameLabel tags alone, scene data or not.
`scenes` and `currentScene` make new objects at each read. A goto's
frame number counts from the scene it names, or the clip's, and a label
is found in that scene only: an unknown scene throws #2108, and an
unknown label #2109 where the timeline has named scenes, while in an
unnamed one it is the number 0, frame 1. `prevScene` and `nextScene` go
to the first frame of the scene before or after, or of their own past
either end, and play.

## Errors nothing caught

An error nothing caught is reported, and what was running goes on, as
adl shows. A listener's error never reaches the dispatcher: the
listeners after it still run, and a script's `dispatchEvent` returns as
if none had thrown, whoever dispatched, the player (frame events, a
Timer's, a Loader's, a Socket's, the pointer's and the keyboard's) or a
script. So does the error of a frame script, of a Timer's own tick, of
a load's delivery, of a constructor the timeline or a goto runs, and of
a document class's constructor: the scripts, loads and children after
it still come. The main SWF's root plays on as far as its constructor
got, its first frame's script and its listeners kept, as adl shows; a
load whose document class throws has no INIT or COMPLETE. A host that
passes `onUncaught` to Scripting gets each error as it happens, those
between frames, in a pointer, keyboard or ExternalInterface handler,
included, and `Player.start` and `Player.advance` then throw none; an
error the hook itself throws is kept and thrown as the frame ends. Without it, the frame throws them
once it has run to its end: one alone, or several as an
AggregateError, the one that stopped the frame early, if any, first;
those between frames come with the next frame's. An ExternalInterface
callback's own error goes back to the page that called it. A child its
parent's first frame places is made in the parent's `super()`, and its
error still reaches the parent's constructor.

Before the host, the SWF hears of it: an `UncaughtErrorEvent`, as adl
dispatches it (`scripting/uncaught.ts`, the player case
`uncaught-errors`). Its target is the LoaderInfo of the SWF whose code
the player called, the listener, frame script, timer closure or
constructor, not of the SWF whose function threw, and the listeners of
that LoaderInfo's `uncaughtErrorEvents` hear it at the target. A loaded
SWF's goes on, capturing and bubbling, through its Loader's
`uncaughtErrorEvents`, then those of the LoaderInfo of the SWF the Loader
is on the display list of, and so on to the main SWF's; a Loader on no
list ends the path, and no display object hears it. A LoaderInfo's
`uncaughtErrorEvents` and its Loader's are two dispatchers, each the
current target as its owner. `error` is the value thrown, of any type.
An ErrorEvent dispatched where no listener of its type, in either phase,
is on its target or above it is such an error too: told as the dispatch
begins, the event for `error`, its target still null, to the SWF whose
code dispatched it, the innermost on the stack. One the player
dispatches between scripts is the SWF's that asked for what is being
delivered, a URLLoader's, URLStream's or Sound's load, as adl tells a
loaded SWF's URLLoader's failure to that SWF; any other, a Loader's or a
socket's, is the main SWF's here. What a listener of the
UncaughtErrorEvent throws is dropped. `preventDefault()` keeps the error
from the host, which otherwise gets it as above, an unheard ErrorEvent
as Flash words it ("Error #2044: Unhandled ioError:. text=…"). An error
of the player's own, which no script could catch, is no event but the
host's alone; so is what is not supported yet, which a script's own
catch gets as an AS3 error but a listener that prevents every error
must not hide; so are AVM1's, which has no such event, and a background
worker's once its own listeners let it pass. The SWF is told from the
function the player called (`Runtime.moduleOf`): one a script made, by
the global object its scope begins with, a bound method by its
receiver's class. Where the player has no function to name, or it is a
class's own method, an Error is the outermost SWF's on the stack it was
made with, and any other value the main SWF's.

An AS3 error keeps the JavaScript stack it was made on, for a host to
say where an error nothing caught came from: `Runtime.stackOf` gives its
lines from the first compiled method's, whose names begin with `$`. In
the release player AS3 never sees it (`getStackTrace` gives null); in
the debugger player `getStackTrace` gives the error as a string, then a
line `\tat Name()` for each compiled method on that stack, named as Flash
names it ("Test/get x", "Test$cinit", "global$init",
"Function/<anonymous>"). Codegen spells that name into each function's
identifier, "$_" and the name with `$` escapes
(`zig/src/avm2/emit/stack-names.zig`), and the runtime reads it back
(`stackNames` in `errors.ts`), so release builds run and emit nothing more
for it. A module minified after it was compiled ahead of time loses those
names, and its stack traces with them. Flash also lists its native
methods' frames, which have no compiled function here and are left out.

## A timeline's places over a child

A `PlaceObject` with the move flag that names another character at an
occupied depth makes no new object in Flash: the child stays, the same
AS3 object with its matrix, sign and angle, and only a `Shape`,
`MorphShape` or `StaticText` no script has touched takes the new
character's graphic: a `Shape` or `MorphShape` a shape's or a morph's,
either kind for either, and a `StaticText` a text's glyphs
(`static-text-replace`). Flash also gives a `Shape` a text's glyphs and a
`StaticText` a shape's fills, which the player does not. A clip, a
touched object, and a `Shape` a sprite is placed over all stay as they
were. What touches, by the `replaces` case's 26 depths: the transform
properties (`x = x` counts), `alpha`, `filters`, `blendMode`,
`scrollRect`, `opaqueBackground` and `scale9Grid`, each set to what it
was, and the `transform` setters; what does not: `visible`, `mask` and
`cacheAsBitmap`, whatever they are set to (`scripted-touch`), `metaData`,
`accessibilityProperties`, and `name`, which Flash refuses for a
timeline-placed object with error #2078. The player keeps a `scripted`
flag on the display object for that.

A `Shape` Flash caches as a bitmap (by `cacheAsBitmap`, PlaceObject3's
flag, or filters, for each of which Flash reads `cacheAsBitmap` true)
takes the new shape all the same, but Flash goes on drawing the bitmap it
cached of the old one while the two have the same bounds; with other
bounds it draws the new one (`cache-replace`, `scripted-touch`). The
cache goes stale for good, and the new shape shows, once the object's
scale, turn or skew, its colour or its filters change, or its parent's
scale, or once a frame is drawn with the cache off; a move, by a script
or the timeline, keeps it, as reads of its width do. A mask clips by the
shape it is, not the one its cache shows. The player keeps the shape it
showed, with the matrix and colour it was cached at (`StaleCache`), and
draws it until one of those changes. A `StaticText` draws its new glyphs
cached or not. A clip that loops back over a replaced, cached child is
not covered: adl makes the child anew there yet draws the replacement.

A goto forward does the same, whatever the frames between named at the depth;
a rewind keeps a child placed before the target only if the character
the frames finally name is its own, and makes a new one for another
(Ruffle's `place_object_replace_2`: the same object through two forward
jumps, a new one on the rewind that ends on the other shape). A `PlaceObject`
without the move flag at a depth already taken is let be, whatever it
names, playing or in a goto's replay (`same-depth`, the corpus's
`place_object_same_depth_frame`), and one with the move flag that names a
character where nothing is places nothing (`rewind-first`). A rewind, the loop to the first frame
among them, takes off what the timeline placed after the target, but for
a child at a depth the frames replayed end on a place without the move
flag at, with the child's ratio: that child stays, a clip its character
too, and takes the place, its transform given anew as for a first
placing, and the moves after it; an untouched `Shape` or `MorphShape`
takes the place's shape or morph there, as a move's would (`morph-shapes`,
where the loop puts a morph back over a shape placed later)
(`same-depth`, `rewind-first`); what comes before that place at the
depth, a removal among it, does not matter. The ratio decides, not the
character: authoring tools give each placement a ratio of its own, and
adl shows a rewind take a child whose ratio is not the one the frames
replayed give for another object, whenever it was placed. A later clip of
another ratio, and a clip, shape, morph or text field the first frame
placed that a move after the target gave another ratio, are made anew;
a later child of the same ratio stays (`rewind-ratio`, `rewind-kinds`;
Ruffle's `survives_rewind` compares the ratio only for children placed
after the target, and for morphs, and takes a place with no ratio for a
match where Flash takes it for 0). A clip's own loop makes the
children it places anew alive in the frame's construct phase, after
ENTER_FRAME, as playing on to a frame does; what it takes off is gone by
ENTER_FRAME (`loop-ratio`). Flash's matrix is
exact at the quarter turns, 0 and not the doubles' cosine of 90°, so the
player's is.

A child a script has transformed takes nothing more from the timeline's
places that a script could set: no matrix, colour transform, ratio,
visibility, blend mode or filters, from a move or from the place a
rewind or the loop takes it back to, which leaves what the script set
(`scripted-moves`). Flash keeps this per object, not per property:
setting `x`, even to what it was, keeps the colour transform the moves
give from it too. What touches is the transform properties, `alpha`,
`filters`, `blendMode`, `scrollRect`, `opaqueBackground`, `scale9Grid`
and the `transform` setters, each set to what it was or not, a text
field's `width` and `height` too, which size its field rather than scale
it; a `filters` list refused with #2005 is none; `visible`, `mask` and
`cacheAsBitmap` are no touch here either. The player keeps a `transformed`
flag for this, which every touch sets with `scripted`. A MorphShape a script moved
stays at its ratio. Ruffle's `transformed_by_script` does the same, set
by fewer setters: not by `blendMode`, `filters`, `scrollRect`,
`opaqueBackground` or `scale9Grid`. In adl the 3D setters touch as well,
`z`, `rotationX`, `rotationY`, `rotationZ`, `scaleZ` and
`transform.matrix3D`, and so they do in the player.

## Orphans

A clip a script takes off the display list plays on in Flash, an
orphan, and so does one a script makes with `new` and never adds: its
timeline advances and its frame scripts run each frame, with `parent`
and `stage` null, until it is put back, where it carries on from the
frame it reached, or until it is collected (the `orphans` case; Ruffle
keeps them by weak reference, and so does the player
(`scripting/lifecycle.ts`), with `WeakRef`, so
an orphan nothing refers to stops as Flash's does, and a test that wants
one to play on holds it). What refers to it includes the frame events it
listens for: a strong `ENTER_FRAME` listener keeps a clip alive in Flash,
the well-known leak, ticking on with nothing else referring to it, and
the player's broadcast lists (`BroadcastTargets`, `scripting/events.ts`)
hold such a listener's object as strongly. A weak one
(`useWeakReference`) holds neither its function nor its object: measured
in adl, a panel of shapes taken off the list whose only `ENTER_FRAME`
listener is weak, a method of its own or a closure, ticks until
`System.gc` and from the next frame on is heard no more, while one with a
strong listener ticks on. That panel, which its children refer to, waits
for the collector; one that Flash's reference counting frees stops almost
at once, where the player's runs on until V8 collects it, which may take
minutes, and on a large heap hardly happens by itself at all. V8 holds
what a `WeakRef` gave to the end of the job, and its own major
collections mostly start as a frame's scripts allocate, after the frame
read every such listener's object; and marking hundreds of megabytes
spans frames, each of which reads them again. (Of 1,600 panels let go of,
some 1,200 were alive at once, and more with `--no-incremental-marking`,
which marks at once: a collection that began 6 ms after the read, in its
job, freed none of 511, and one V8 ran between frames, near the heap's
limit, all but the last few.) A collection made
whole between two frames frees them, which a page cannot ask for. In node
the player asks for one as its heap grows (`node-collect.ts`): half as
large again, and 32 MB, as after the last, three rounds a second apart, as
V8 keeps an object's hidden class, which leads to its prototype, two
collections longer, and then none for thirty times as long as the three
took. A round took 70 to 200 ms at 200 to 350 MB, and 300 to 550 with a
host's 600 MB to 1 GB beside the player, as it is the whole thread's heap
that is collected. So one is asked for only while something listens
weakly for a frame's events (`Scripting.broadcastsWeakly`), never for an
AVM1 SWF, and a host may have none (`collectGarbage: false`). A Flash
Worker's own thread asks for none.
A weak closure on an object still held stops once collected,
and a weak method of an object still alive goes on, a method closure
living as long as its receiver (`weak-listeners`). So a broadcast list
holds an object while it has a strong listener for the event and only by
a `WeakRef` otherwise, in the order it first listened either way, and a
weak listener holds its function by a `WeakRef`, dropped by the dispatch
that finds it collected; `hasEventListener` and `willTrigger` leave such
ones out. A listener added again, strong or weak, at any priority, stays
as first added, as in Flash. The player's tests force V8's collector at
a SWF's `System.gc`, before the next frame (`collectGarbage`). Flash frees an orphan nothing refers to almost at once, by
reference counting, where the browser's collector may wait minutes, and
a game's removed characters would play on by the thousand; so an orphan
plays for 120 frames at most, then stops on a frame whose script has
run, its timeline sounds stopped, and carries on from there if a script
puts it back. The player cannot see what a script holds, so one held
stops too, where Flash's plays on; one whose subtree listens for a
frame's events plays on: a strong listener holds it in Flash as well,
and with weak ones only, a held orphan plays on as Flash's does, and one
held by nothing until it is collected (the orphan's entry refers to it
weakly). An orphan with nothing to play, no clip or button in it and no
listener for a frame's events, is left out of the frame's walks, as the
sprites and bitmaps a game removes by the thousand are; it joins them,
with the frames it has left, once it or a child of it is given a child or
such a listener. A clip a script makes with `new`, added or not, runs its first
frame's script at the end of that frame's script phase, after the
display list's, in the order made, and sits out the next frame's
advance: made in frame 1, it is on its frame 1 through frame 2 and on
frame 2 in frame 3. The order Flash runs the orphans' scripts in, among
themselves and against the display list's, shifts with the case's layout
(three recordings gave three orders), so the player has an order of its
own, the orphans before the display list, the most recently created clip
first, each subtree in tree order, and the case reports what the clips
logged rather than tracing from them.
The timeline's removal is different: the clip advances and runs the
script of the frame that removed it and then stops for good; and the
property the parent had under the clip's instance name is set to null,
where a script's `removeChild` leaves it. `unloadAndStop` stops a
`Loader`'s content before letting it go, so it does not become an orphan;
`unload` lets it play on, as Flash does.

## A SWF's code

The player loads a SWF's code through `@swf2es/codegen`'s `Codegen`: each
`DoABC`, in tag order, is added to one domain after the builtins and
playerglobal's declarations, all of a SWF's before any of them compiles,
since avmplus has a frame's ABCs loaded before it verifies a method, so a
class in the first tag may extend or name one in the last (the corpus's
`property_priority`, five tags by mxmlc); each is then compiled whole,
by its index in the domain, unless a module cache has it (see [Caching
modules](modules.md#caching-modules)), loaded, and run
unless the tag's lazy flag defers it to its first use, as Flash defers it.
`SymbolClass` then binds character ids to classes by qualified name
through the runtime's name resolution; id 0 is the document class,
constructed on the root clip before the first frame.

A module is loaded as the factory a strict `Function` returns, not
imported: a document keeps every module it imports while it lives, so the
code of SWFs long unloaded stayed (some 4.5 MB a player made again, its
libraries' code and all), where a function's code goes once nothing
refers to it. JavaScriptCore's frames name no script for a
`Function`'s code, whatever its `sourceURL`, so there, as a `Function`
made once tells (`scripting/evaluate.ts`), a SWF's module is evaluated
in a document as a classic script from a Blob URL of its own, which its
frames name and whose code goes with the SWF as a `Function`'s does,
and by a `Function` once a script does not run where a `Function`
does: refused by a Content-Security-Policy without `blob:` in
`script-src` or by Trusted Types, not loaded within 5 s, or loaded but
not run, as by a DOM that runs no scripts. Until one has run, the
modules' scripts go one at a time, so that such a policy reports one
refusal, not one a module. A module whose script did not run is
evaluated by a `Function` all the same, which throws its source's error
where it has one. Without a script, as in a Worker, which has no
document, or under such a policy, JavaScriptCore's frames tell no SWF's
code from the host's, and every SWF's code is the main SWF's to
`Runtime.codeDomain`: its domain for `currentDomain`, a load's default
domain and the rest. `SharedObject.getLocal` fails closed with Error
#2134 instead once a second SWF has loaded code, rather than keying
another SWF's save under the main SWF's URL. The scripts load asynchronously, so a SWF's modules
are all evaluated before any loads into the runtime; where none waits,
the link goes on in the same turn. Measured in WebKitGTK's MiniBrowser, loading
and unloading children as `tests/player/leak.ts` does, the heap after a
collection grew 8.4 KB a load over 290 loads; with a `Function` each,
every child's code taken for the host's made each load's default domain
a child of the last, a chain kept whole, 145 to 234 KB a load. A script
took some 0.2 ms longer to evaluate than a `Function` for a module of
110 KB.

What the player keeps of a loaded SWF beside the SWF itself, the domain and origin of each module's script for the stack,
its symbols and its fonts for those registered later, it keeps
weakly, so that the SWF, its code included, goes with its last object
(some 300 KB a load of a small SWF stayed otherwise). Once a runtime
domain is collected, which its descendants' keep from happening while
they live, the compiler drops its application domain (see [Parsing, linking and verifying](compiler.md#parsing-linking-and-verifying)), and
`Code` its ABCs' hashes and the findings it told the compiler. A
collection may come hundreds of loads later, so `Code` evicts a loaded
SWF's domain from the compiler as soon as its ABCs are compiled, unless
a link is in progress in it or under it, and keeps their bytes to revive
it, with its evicted ancestors, when a SWF is loaded into it or under it;
a domain revived stays, as one loaded into again, and the root's and the
main SWF's are never evicted. A revival after a compaction links every
live ABC again, 1.2 to 1.4 s on a large application's domain, so `Code`
asks for it a part at a time (`Codegen.reviveDomain` stepped): the
compiler revives a large domain by a move, and the link that needs it
waits, while frames and other loads go on, the compaction's slices then
asked for every 16 ms rather than every 100 so that a busy page gives
the move a third of its time; a link asks again, with the chain's bytes
as they are then, after each slice, even one that threw. A link that has
waited 3 s, or one in a hidden page, whose timers fire once a second if
at all, has the rest made at once, blocking as a revival did before; the
3 s count from when a link first waits, so a revival begun early, while
no link waits for it, goes on a part at a time unless the page is hidden. A
revival starts as soon as a load's first kilobyte shows a SWF whose
FileAttributes mark ActionScript 3 (`Code.reviveEarly`), so that the move
goes on while the rest arrive and the loads before it link; the domains
it revives are kept live only once a link needs them, so that a load
that fails midway keeps none. After a drop or an eviction it asks the
compiler to compact when the page is next idle (`requestIdleCallback`,
else a timer), not in a load's frame, a slice at a time
(`Codegen.compactStep`): the compiler moves its domain into a new
instance a part at a time while loads go on, and `Code` asks again while
it is moving, each idle callback's time, or 6 ms when the callback comes
on its timeout, the page busy, which is 100 ms while a move is under
way, so that a busy page gives it a few percent of its time; with no
idle callbacks, as in Safari and workers, a timer gives one as often. The compiler's memory then holds
the live domains' ABCs, not every ABC loaded since the last collection.
Over 8000 loads of a large application's small SWFs, none collected,
its memory stayed at the 128 MB compiling the main SWF had grown it to,
with no rebuild for the first 1600 loads and eleven in all, some 75 ms
each in node; without them it grew to 256 MB some 3000 loads on, and
to 512 MB by 8000. Each module is given only the hashes of the ABCs it
names as linked (`domainLinked`): joining every ABC's for each compile
had grown it to 256 MB by 7500 loads on its own. Those rebuilds were of
small live domains; one whose live ABCs weigh a hundred megabytes takes
seconds, most of it verifying them again, and `compact` does it in a new
instance of the compiler that takes the old one's place, so that memory
comes back down to what the live ABCs need (see [Parsing, linking and
verifying](compiler.md#parsing-linking-and-verifying)).

A domain loaded into again stays, and so does every ABC in it, for as
long as the domain lives. An online game that loads each player's gear
into one domain for a whole session loads the same SWFs into it over and
over, and each such load added its ABCs to the compiler, about 150 KB of
its memory for a small gear SWF, and their bytes and hashes to `Code`.
Yet a SWF whose every ABC the domain's chain has loaded already defines
nothing there: each of its names is defined before. As measured in adl
(the player case `reload-domain`), Flash runs its scripts again, static
initializers and all, but its names, its own code's included, find the
first load's classes, its content is of the first load's class, and its
code's `currentDomain` is the domain it was loaded into; and it lets the
SWF go with its code. So `Code.link` links such a SWF into a child of
that domain of its own, whose lookups go to the domain first and so find
what they did, and `Code.codeDomain` gives the domain for the child, for
`currentDomain`, `getDefinitionByName` and a load's default domain. The
child is evicted once linked, as a loaded SWF's domain is, with no copy
of its ABCs kept to revive it, as nothing loads into it or under it, and
goes with the SWF's code. Loaded so five times a
second, 80 small SWFs in turn, the compactions this asks for rebuilt the
compiler's domain once every 15 seconds or so, about 40 ms each from an
idle callback, as often as loads into new domains each have it rebuilt,
whose rebuilds are shorter as fewer ABCs stay live. A SWF only some of whose ABCs were loaded before still
links into the domain, as its new ones define names there, and as Flash
gives the domain its new classes. (Two things Flash does differently
are apart from this: the code of a SWF loaded from bytes finds no
`parentDomain` of its own domain in adl, where the main SWF's code
finds it; and domain memory here is the runtime's one, not each
domain's.)

That a module's code keeps its Abc has a limit: emitted code reaches `A`
only for `newclass` and `newactivation`, so a module with neither keeps
it only through its domain's globals, its scripts' entries, and not even
those if every name it defines was defined in the chain before; code of
such a module may then still run after its Abc went, and codeUrl and
codeLibrary fall back to the main SWF's. The
symbols bound to names nothing defined (`Symbols.unbound`) are still
kept for good, their libraries with them.

`tests/player/leak.ts` loads SWFs over and over, by Loaders and in
players made again, and checks that the heap stays bounded, that
codegen's memory, and what its live ABCs hold of it, does not grow where
one player loads them all, and that a text field kept from a SWF let go
still takes a font registered after a collection. Its `dropped`,
`shared` and `churn` modes do as an online game does with each player's
gear, never unloading it: each SWF in a Loader of its own, taken off the
stage and forgotten; the same SWFs loaded over and over into one
application domain by Loaders each loads the next into, the domain's
instances of their classes kept a while; and each loaded once, instances
of its classes made and dropped every frame.

`tests/player/leak-node.ts` does so headless in node: panels with weak
`ENTER_FRAME` listeners, collected only as the player asks; SWFs whose
code names Vectors, each in a domain of its own, which must go; and SWFs
each of its own class loaded into one domain the content keeps.

That domain keeps them all, as Flash's does: an `ApplicationDomain` holds
its scripts and classes for as long as it lives (avmplus' `Domain`), and
in adl a class got from one after its `Loader`, its instances and every
other reference were dropped and `System.gc` ran still had its statics,
and made its clip, bitmaps and sound again. The memory it takes there is
some 110 KB of `System.totalMemory` for a SWF of 12 KB (165 KB of the
process's), and the `LoaderInfo` and content stay too. So a game that
loads the gear of each player that passes into one domain grows without
end in Flash as well, only its display objects going; loading a SWF
again whose ABCs are all there already keeps nothing more
(`Code.link`). What the player can do is keep little of each: a module's
source without the hashes of the ABCs before it, which made the cost of
the n-th grow with n (`scripting/evaluate.ts`), no view of the SWF's
bytes for its filters and shapes, and none of the tables most timelines
and classes leave empty. 2,000 such SWFs, of 40 KB or so, came to 352 MB
of heap from 564; what is left of each, some 150 KB, is the engine's
closures and hidden classes, the compiler's tables, the module's source
and the shapes' tags.
