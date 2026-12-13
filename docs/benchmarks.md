# Benchmarks

How to time swf2es, the reference numbers to compare a change with, and
a line for each change that moved them. The renderer's design and what
it is judged by are in [renderer.md](renderer.md#measuring); the native
module's kernels are held to the JavaScript they replaced by unit tests,
and their speed-ups are in the pull requests that moved them (#653,
#655, #657, #660).

A change is measured on a benchmark made for the path it touches first,
then on a real scene for the overall picture. Two builds are run in turn,
interleaved (A, B, B, A, ...), each in a process of its own, so that both
see the same load on the machine; a build against a copy of itself
differs by 2 or 3%, so only a gain that repeats is kept. Run one
benchmark at a time, on a machine doing nothing else heavy.

## Running them

### Against other players

`tests/bench/players.ts` compiles a self-timing benchmark into a SWF and
plays it in swf2es and in Ruffle's web build, each in headless Chrome,
and in Flash, as AIR's `adl -nodebug` runs it (the debugger slows its JIT
by about 1.7× on object creation). The players take turns in an order
that changes each run, every section traces its time by the SWF's own
clock, and every other line must be as Flash traces it. adl is the one
`oracle/flash.ts` takes: by default the one in swf2es's container
(`oracle/containers.ts`), on Xvfb, where the dated figures below were
taken since 2026-12-11 (before, a desktop's adl under Wine on Xwayland,
which may move the display benchmarks);
`SWF2ES_ADL=/path/to/sdk/bin/adl` times a desktop's.

    node tests/bench/players.ts [--runs N] [--ruffle DIR] [--only swf2es,ruffle,flash]
      [--write-swf OUT] [bench...]

- `enumeration`: for-in and for each over Arrays, Vectors, Objects and
  Dictionaries (`tests/bench/enumeration/Enumeration.as`);
- `dictionary`: gets, misses, writes, `in` and deletion on strong and weak
  Dictionaries (`dictionary/DictionaryAccess.as`);
- `vector`: indexed reads, writes, push and pop on Vectors and Arrays of
  int, Number, String, Object and a class (`vector/VectorAccess.as`);
- `pixels`: a BitmapData's pixels set and read whole, by ByteArray and by
  Vector (`pixels/BitmapPixels.as`);
- `bitmap-ops`: BitmapData's other common operations: pixels set and read
  one at a time, copyPixels, fillRect, draw, colorTransform, threshold,
  scroll, copyChannel and floodFill (`bitmap-ops/BitmapOps.as`; see
  "BitmapData operations against Flash" below);
- `random`: Math.random summed, scaled to an index and compared, ten
  million calls each (`random/Random.as`); `tests/bench/random.ts` times
  Flash's generator against JavaScript's in node;
- `draw-path`: a path of 25 commands, its points moved, cleared and drawn
  again by Graphics.drawPath 40,000 times (`draw-path/DrawPath.as`);
- `primitives`, `typed`, `untyped`, `native-collections`, `display`,
  `display-readd`, `display-frames`, `as3pb` and `lz4`: see "AVM2 against
  Flash" below;
- `avm1-*`: see "AVM1 against Flash".

`avm1` and `avm2` name the groups. `--ruffle DIR` (or `SWF2ES_RUFFLE`) names
Ruffle's unpacked self-hosted build; without it Ruffle is left out.
`--write-swf OUT` writes each benchmark's SWF into OUT and plays none,
to profile one in node or open it elsewhere. The draft comparison branch
(#835) adds `drawing`, scenes of vectors, bitmaps, filters, text,
redrawn graphics and a Pixel Bender fill at three loads each, and
`stage3d`, played at 60 frames a second on the GPU through the browser
build's element, with frame times and memory; startup; and Flash
Player's projectors under Wine. The 0.1.25 numbers below were taken with
it.

### The player in Chrome

`tests/player/bench.ts` plays a synthetic SWF in headless Chrome and
prints the median and p90 of a frame's tick (the timeline and scripts),
draw (the display list's walk, plan and GL calls) and gl (the wait for GL
to finish), after the first frames warm up. Chrome draws with SwiftShader
by default, CPU time that compares run to run on one machine; `--gpu`
draws on the machine's GPU (on a machine with two,
`VK_DRIVER_FILES=/usr/share/vulkan/icd.d/intel_icd.x86_64.json` or
`nvidia_icd.x86_64.json` picks one).

    node tests/player/bench.ts [scene] [--gpu] [--counts] [--allocs] [--checkout DIR] [--json]

- by default, 2,000 shapes placed from a few characters, some moving,
  turning and replaced each frame (`--shapes N`);
- `--town N`: N hairline-outlined characters of many parts on loops of
  different lengths, some glowing, mirrored or walking, among scenery,
  all clips with frame scripts; nearest a busy room;
- `--text N`: N TextFields of an embedded font, a tenth taking new text
  each frame (`--normal`, `--device` for other kinds);
- `--blends N`: N shapes alone in a blend mode each, over bands;
- `--scripted N`: N rigs whose parts are scripted clips, replaced each
  frame (`--still` keeps them, for the walk of a deep tree whose scripts
  rarely run);
- `--readback N`: each frame a new BitmapData of 546 by 693, an outline
  of N edges drawn into it, its getColorBoundsRect and those pixels read
  into a ByteArray after a 54-byte header (`--opaque` for an opaque
  bitmap): a fresh bitmap's texture, the readback after a draw and the
  scan;
- `--timelines N`: N sprites of their own, each 240 frames (`--loop K`)
  of 12 parts moving and a third of them fading, as tweens laid out frame
  by frame are; with `--allocs`, what the timelines hold after a full
  collection;
- `--drawn-once N`: N distinct shapes, `--per-frame K` (20) of them shown
  on each frame and taken away on the next, each once in the loop; with
  `--allocs` and a run longer than a shape's paths stand unread (5 s),
  what the shapes drawn keep after a full collection; with more frames
  than the loop, what showing them again costs;
- `--deck N`: one shape of N wobbly contours stacked almost on top of
  each other, filled even-odd, whose crossings make libtess2 slow with
  the square of N (`--paint gradient` or `bitmap`; `--ratio-change`
  makes it a morph at a new ratio each frame, tessellated anew;
  `--deck-turn T` turns each contour T from the last rather than 0.004,
  and at 1e-4 brings 80 to 100 of them within hundredths of a pixel of
  each other, where lyon's triangles can fail the native check both ways
  and libtess2 fills them); the `tess` line, for every scene, is the
  draw's time in the tessellator;
- and others for one path each: `--rig`, `--pulse`, `--branches`,
  `--toggle`, `--masks`, `--scroll`, `--stamps`, `--pen`, `--triangles`,
  `--redraw`, `--vectors` (the script's header says what each plays).

`--counts` adds the GL calls a frame, `--allocs` the KB allocated,
`--checkout DIR` plays another built checkout on the same SWF, and
`--write-swf FILE` writes the SWF for another player.

`--swf FILE` plays a SWF of one's own instead, in real time as the web
element plays it: on each animation frame the player advances by the time
passed, streamed sound and all, and draws what changed, with the samples
the element takes for the quality, at `--resolution R` canvas pixels a
stage pixel (a device pixel ratio). It plays `--frames N` of the SWF's
frames, all by default, and lists the animation frames whose work took
longer than one of the SWF's frames (`--spike MS`), the worst `--top N`,
each with what the renderer did in it: programs linked and the ms Chrome
waited for them, programs drawn with for the first time, buffers made
and copied, textures uploaded, filter passes, layers composited and morph shapes blended for a
new ratio. `--cpu-profile FILE` samples the whole play and names the
functions each listed frame spent its time in. It reports too how long
the first frame took and how many programs the renderer linked before
it. Keep SWFs that may not be shared out of the repository: the file is
only an argument.

    node tests/player/bench.ts --swf FILE [--frames N] [--resolution R] [--spike MS] [--top N]
      [--gpu] [--cpu-profile FILE] [--checkout DIR] [--json]

`tests/player/draw-counts.ts` holds the GL calls a frame to
`draw-counts.json`, which may only go down.

### The player's walks in node

`tests/player/walk-bench.ts` times the walks a frame makes of the display
list, on a tree of some 13,000 objects (`--rigs 400`) without rendering:
the median of a whole tick, and of a lone `runFrameScripts` that finds
nothing to run, in microseconds, over `--reps 5` runs of `--frames 200`.

    node --expose-gc tests/player/walk-bench.ts [--orphans N] [--menu K] [--old N]
      [--playing N] [--churn N] [--list N [--moving K] [--scroll]]

- `--orphans N`: N hidden panels kept off the list, each held by an
  event listener, as content keeps hidden panels;
- `--menu K`: a script builds a menu of K rows whose buttons' states are
  scripted clips, each made running the frame scripts due, as Flash does;
- `--old N`: N rigs of a version 9 SWF on the stage, which every round of
  frame scripts lists;
- `--playing N`: N clips that play on beside the still rigs, so the tick
  times mostly the advance walk;
- `--churn N`: N clips whose timelines place and remove children every
  frame, listening for ADDED and REMOVED;
- `--list N`: a still pointer over a scrolled list of N rows of text
  fields and buttons, what an idle UI list asks each frame end.

### Morphs

`tests/player/morph-bench.ts` animates curved, outlined morphs, shared or
unique (`--unique`), in step or phased (`--phases`), at repeating or
fresh ratios (`--loop 0`); it reports frame times, cache requests and
misses, and retained memory, `--allocs` allocation and `--counts` the
native calls.

    node tests/player/morph-bench.ts [--morphs 32] [--edges 32] [--loop 96] [--phases] [--unique] [--gpu]

### Two builds, pixel for pixel

- `node tests/player/render-bench.ts <checkout A> <checkout B> [--gpu]
  [--runs 3]`: the renderer's fixtures in two checkouts, A/B then B/A,
  with pixel hashes compared ([renderer.md](renderer.md#measuring)).
- `node tests/bench/bitmap-draws.ts <checkout A> <checkout B> [cases,
  6000] [seed, 1] [--big]`: random BitmapData draws and copies in every
  blend mode, each pixel compared, for a change to `drawBitmap` or
  `copyPixels` that must draw what it drew before, faster.
- `node tests/bench/filters.ts [<checkout A> <checkout B>] [runs, 7]
  [--calls 120] [--size 200] [case...]`: `BitmapData.applyFilter` with an
  inner glow, a glow, a drop shadow, an inner one and a knocked-out
  glow on a half-transparent bitmap, in node, each checkout in turn and
  the order flipped every run, saying whether their pixels are equal:
  for a change to the render module's filter kernels (`blur.zig`).

### The compiler and runtime in node

Each of these compiles an AS3 file with swf2es, runs it in node, and
checks its lines other than the times against avmshell's:

| Benchmark | Times |
|---|---|
| `tests/bench/untyped/run.ts` | names read, written and called on values typed `*`, through the runtime's lookup |
| `tests/bench/typed/run.ts` | `new` of known classes, calls through interfaces and `super`, static `astype` and `istype`, and `astypelate` |
| `tests/bench/enumeration/run.ts` | for-in and for each over every kind of collection |
| `tests/bench/native-collections/run.ts` | the natives that walk Arrays and Vectors: map, filter, sort, conversion |
| `tests/bench/vector/run.ts` | indexed Vector and Array access |
| `tests/bench/primitives/run.ts` | String's, int's and Number's methods on typed values |
| `tests/bench/bytearray/run.ts` | ByteArray's reads and writes of a fixed size on values typed ByteArray |
| `tests/bench/dictionary/run.ts` | Dictionary access; `memory.ts` beside it, what one keeps |
| `tests/bench/globals/run.ts` | thousands of script-level variables and functions, as Crossbridge compiles C |

    node tests/bench/<name>/run.ts [runs]                  the builds now
    node tests/bench/<name>/run.ts <dir A> <dir B> [runs]  two snapshots, interleaved

A snapshot is `node tests/programs/ab.ts --snapshot <dir>`: the runtime's
and the compiler's builds as they are, so a change can be timed by
snapshot, change, build, snapshot again. `node tests/programs/ab.ts <dir
A> <dir B>` times as3pb with the two. `pnpm bench [file.abc...]` times
the ABC parser, the bytecode decoder and typed verification in the
release build (abcdump.abc from the last conformance run without files),
and `tests/bench/dxt.ts` the native DXT encoder against TypeScript's.

Run `node tests/bench/typed/run.ts` to time casts, or
`node tests/bench/typed/run.ts <dir A> <dir B> 7` to compare two snapshots.
In `typed/Shell.as` each static test checks nine million values against `Vec`.
The `asNull` loop uses Haxe's `pushnull`, `astype Vec` sequence. Its
counterpart `isNull` uses `istype Vec`. Both opcodes also run on undefined,
a `Vec` instance (hit) and a plain object (miss). The loops count strict
matches against the expected result, including object identity for `asHit`.
ASC emits the late opcodes for ordinary AS3 expressions, so the shell
loads the static bytecode directly before timing each loop.

The `asLate` cases use ordinary AS3 casts, which ASC compiles to `astypelate`.
Each counts hits in nine million casts from a prefilled `Vector.<Object>`.
They time an exact match, a cast to the parent or grandparent, a miss,
an interface match and a null input separately. The player benchmark uses
`typed/Typed.as` alone.

### The desktop app's sockets and WebSockets

`tests/desktop/relay-bench.ts` has servers in a process of their own send
many small messages, 8 sockets 20,000 of 48 bytes each and 4 WebSockets
20,000 of 32, and the desktop app's main-process side of them
(`connections.ts`, `websocket-connections.ts`, through `relay.ts` where
the checkout has it) take them in node, without Electron. It counts the
IPC messages the page would be sent, the socket's reads, the stores they
made and a batch's joins among them, collections and CPU time. Each
message is serialized by V8's serializer, as IPC serializes it, so the
CPU time holds serialization, but not the posting to the page nor the
page's side.

    node tests/desktop/relay-bench.ts [runs]                             this checkout
    node tests/desktop/relay-bench.ts <checkout A> <checkout B> [runs]   two, interleaved
        [--burst N]   the messages a server writes a turn, 40 by default
        [--busy MS]   the main process held MS ms of every 2 MS, as by its other work

`tests/desktop/keepalive-bench.ts` has servers in a process of their own,
http and https on loopback (the certificate made with openssl, https
skipped without), answer 1 KB to each of 200 GETs, one after another and
then all at once, made by `network.ts` in node as a SWF's URLLoaders make
them, and counts the connections the servers took. Loopback has no round
trip to speak of, so what a connection saves there is the main process's
own work, TLS's handshake above all; over a real network each also saves
its round trips.

    node tests/desktop/keepalive-bench.ts [runs]                             this checkout
    node tests/desktop/keepalive-bench.ts <checkout A> <checkout B> [runs]   two, interleaved
        [--loads N]   the loads of each kind, 200 by default

## AVM1 startup and scene changes

`pnpm bench:avm1 [--runs 5] [--frames 600]` measures what AVM1 content
pays to start, to enter a scene for the first time and to run warmed
ticks, in fresh node processes and without rendering: a generated,
three-scene movie whose stopped scenes each install an `onEnterFrame`
doing arithmetic, property and array access. It reports compiler time,
compiled block counts, the JS heap after collection and wasm memory;
warmed ticks must compile no further blocks, and the script's result is
checked.

`pnpm bench:avm1 --compare /path/to/built-checkout --json /tmp/avm1.json`
compares that checkout (A) with this one (B), alternating A/B and B/A
order. Each timing shown is the median across runs; the JSON keeps every
run. These are script and timeline CPU times, not frame rates.

`--swf /path/to/movie.swf --replay steps.json` replays a local movie:

```json
[
  { "label": "title", "ticks": 120, "expectFrame": 64 },
  { "label": "open", "click": [320, 294], "ticks": 60 },
  { "label": "attack", "click": ["arena", "controls", "attack"], "ticks": 150, "repeat": 3 },
  { "label": "warm", "ticks": 600 }
]
```

A click is in stage coordinates or at the origin of a named clip reached
through its parents; a step may also give `text` for keyboard input,
`next: true` to resume a stopped root, or `expectFrame` to check where
the replay is. Without a replay, the SWF plays for `--frames` ticks.
`tests/bench/avm1-sas2.json` replays a locally supplied AVM1 game through
its first victory and level-up screen; the SWF is not in the repository.

`node tests/bench/avm1-names.ts [<checkout A> <checkout B>] [runs, 5]`
times AVM1's name lookups on clips with many children, two built
checkouts interleaved: the pointer moved over a thousand clips, each
asked whether it takes the pointer as a button (`onPress` and the rest),
and a script reading members a clip does not have, then a child by name.

Against Flash, AVM1 is timed by `players.ts`: see "AVM1 against Flash"
below.

## AVM1 against Flash

`node tests/bench/players.ts avm1` times six AVM1 benchmarks in swf2es
(headless Chrome), Flash (adl `-nodebug`) and, given `--ruffle DIR`,
Ruffle's web build. Each is an AS1 source under `tests/bench/avm1/`,
compiled by `tests/avm1-script.ts` as Flash's compiler writes it into a
SWF 8, after `Bench.as`, which times each section by the Date over its
rounds after a tenth of them to warm up. Every section also traces a
checksum of its work, from its first call; `players.ts` prints where a
player's trace parts from Flash's and still times it, so a run is only
sound if it prints none.

- **avm1-loop** (`Loop.as`): int-like and Number arithmetic, Math's
  functions and a string built by `+=`, in functions (registers), and the
  int loop again on the timeline (variables by name), for a quarter of the
  rounds: 10 to the function's 40, so per iteration the timeline's is
  about 3.3 times slower than the function's, not faster.
- **avm1-members** (`Members.as`): an object's members by literal name
  and by a name in a variable, an Array read, written, pushed and popped
  by index, and for..in over 100 members.
- **avm1-calls** (`Calls.as`): a timeline function, methods on prototypes
  as AS2's classes compile (`_global`, Extends, `super`), an inherited
  method, `new`, and Function's `call` and `apply`.
- **avm1-scope** (`Scope.as`): timeline variables from a function, `with`
  on an object and on a clip, `_root` and `_parent` paths, and `eval` and
  `set` of dotted and slash paths.
- **avm1-clips** (`Clips.as`): 300 clips attached, duplicated or created
  empty, then removed; the attached one is a library symbol of one shape.
- **avm1-frames** (`EnterFrame.as`): 2,000 clips, each with an
  `onEnterFrame`; 30 frames that move them in their own variables only
  (script), then 30 that also set `_x`, `_y`, `_rotation` and `_alpha`
  (display). The SWF's frame rate is 255 so that Flash's frames are not
  held to its pace; an empty handler on the same clips runs at that pace,
  so it is only a warm-up and is not timed. swf2es draws each changed
  frame as the web host does, multisampled, because adl draws its hidden
  window: larger shapes made Flash's display phase twenty times slower.
  A phase is timed over 31 ticks for its 30 frames of work, so Flash may
  wait out one idle frame at its pace (4 ms or more), a few percent at
  most. Ruffle's web build plays at the display's rate and is drawn at
  100 × 50 CSS pixels, so its avm1-frames numbers, bracketed, are not its
  work alone and not comparable.

Medians of 5 runs, i9-13900H: swf2es in Google Chrome 159.0.8154.58
(SwiftShader) on 2026-12-11, AIR 51.5.1's adl under Wine in swf2es's
container earlier the same day, Ruffle 0.8.0, in ms. swf2es is
0.1.55-dev, dev at adf2bd87e. Flash's and Ruffle's medians are those of
the 0.1.54 run (2026-12-11, 02:36), as neither has changed since: the same
adl image (`localhost/swf2es-flash-adl:85722ce9d6b5`), the same Ruffle,
the same machine; swf2es was timed alone (`--only swf2es`) at 23:14. The
tests launch the Chrome for Testing build that the root's playwright-core
pins (159.0.8154.6), an early build of the 159 branch that runs much AS3
slower than the Google Chrome users have, so these figures are swf2es in
Google Chrome stable (`SWF2ES_CHROME=/usr/bin/google-chrome`).

| Section | swf2es | Flash | Ruffle | Flash / swf2es |
|---|---|---|---|---|
| int-arith | 109 | 460 | 641 | 4.2× |
| number-arith | 121 | 515 | 515 | 4.3× |
| math-calls | 197 | 806 | 748 | 4.1× |
| string-concat | 39 | 449 | 235 | 11.5× |
| int-arith-timeline | 91 | 702 | 475 | 7.7× |
| object-named | 112 | 657 | 646 | 5.9× |
| object-keyed | 107 | 656 | 614 | 6.1× |
| array-read | 28 | 154 | 218 | 5.5× |
| array-write | 29 | 228 | 315 | 7.9× |
| array-push-pop | 51 | 234 | 278 | 4.6× |
| for-in | 23 | 143 | 119 | 6.2× |
| function-call | 83 | 523 | 314 | 6.3× |
| method-call | 185 | 999 | 696 | 5.4× |
| inherited-call | 193 | 992 | 650 | 5.1× |
| construct | 202 | 847 | 695 | 4.2× |
| call-apply | 179 | 853 | 610 | 4.8× |
| timeline-vars | 95 | 540 | 447 | 5.7× |
| with-object | 75 | 440 | 286 | 5.9× |
| with-clip | 73 | 360 | 427 | 4.9× |
| root-paths | 69 | 303 | 640 | 4.4× |
| parent-paths | 71 | 279 | 736 | 3.9× |
| eval-set | 109 | 380 | 254 | 3.5× |
| attach-remove | 113 | 155 | 125 | 1.4× |
| duplicate-remove | 95 | 143 | 90 | 1.5× |
| create-remove | 89 | 129 | 100 | 1.4× |
| enterframe-script | 82 | 353 | (1345) | 4.3× |
| enterframe-display | 652 | 725 | (1631) | 1.1× |

swf2es is ahead of Flash's AVM1 interpreter in every section, 4 to 11.5
times in script that touches no clip. It is closest where clips are
involved: the display's properties and drawing (1.1×), making and
removing clips (1.4–1.5×), and `eval` and paths through clips
(3.5–4.9×).

What moved since the 0.1.54 run: against 0.1.54 timed in Google Chrome
(same machine, same Chrome, 5 runs), every script section is within 4%
but array-push-pop (47 → 51 ms), as no change since touched AVM1's
compiled code. Against the pinned build's figures that 0.1.54's tables
showed, int-arith (74 → 109) and object-named (137 → 112) move the most,
both for the browser. enterframe-display took 652–655 ms in two runs,
against 582 for 0.1.54 in Google Chrome and 633 in the pinned build;
that phase is mostly drawing, which Chrome 159's SwiftShader made slower
than Chrome 158's (292 ms on 2026-12-04), and it stays at 1.1×. adl's
AVM1 times moved by under 8% when it moved into swf2es's container (Wine
11.0 on Xvfb, no GPU), before the 0.1.54 run.

Ahead of an interpreter is still slow for JavaScript: the int loop's
iteration takes 90–130 ns, depending on the Chrome. A profile in node on
2026-11-15 points at:

- **The operand stack in memory.** A function's code keeps AVM1's stack
  as an array across actions, `st.push(r1 = st.pop()); st.pop();` for a
  store to a register, and every operation is a `V.*` call that checks
  its operands' types, `V.toBoolean(V.not(V.less2(...)))` for a loop's
  test.
- **A call's allocations.** `call` makes an activation, a Scope and an
  object for locals at every call, though a DefineFunction2 that keeps
  everything in registers never reads that object; with property lookups
  by Map (`exact`), it is most of avm1-calls.
- **A clip's allocations.** A clip attached and removed allocates about
  5 KB: the clip itself, Maps for its depths and its AVM1 object's
  properties, an activation, its face, native and name, and splice's
  arrays; the collector is about 11% of avm1-clips. `splice` at index 0
  (`Container.takeOut`) is about 6% of its samples, but moving the
  children by hand gained nothing that repeated.
- **Path parsing.** `targetPath` parses a path each time, about 10% of
  eval-set; the rest of it is the lookups the parse interleaves.

Changes after the 2026-11-15 run, on the same machine, medians of 6
interleaved runs of `--only swf2es`, in ms:

- 2026-11-15: `removed()` keeps its answer on the clip until a parent
  changes or a level is made (`parentage`), rather than walking to the
  level at every reference: with-clip 78.5 → 74, root-paths 92.5 → 68,
  parent-paths 99 → 69, eval-set 117.5 → 113.
- 2026-11-15: a clip's frame entry a field of it, and only clips' places
  in a WeakMap, so placing and entering add no WeakMap entries for the
  collector to walk (with the line above): attach-remove 115 → 107,
  duplicate-remove 107.5 → 95.5, create-remove 97.5 → 87.5.

## AVM2 against Flash

`node tests/bench/players.ts avm2` times every AS3 benchmark in swf2es
(headless Chrome), Flash (adl `-nodebug`) and, given `--ruffle DIR`,
Ruffle's web build: the seven above (enumeration, dictionary, vector,
pixels, bitmap-ops, random, draw-path) and nine more. random and
display-readd are timed but not in the tables here, and bitmap-ops and
draw-path have tables of their own under "Reference numbers", as
bitmap-ops leaves out the sections whose pixels are not Flash's. Each but lz4 is compiled by ASC 2.0 against playerglobal into a
SWF of version 18 (Flash Player 11.5's, for JSON; the four older ones
ran as SWF 10 in the earlier dated rows, and Flash's enumeration total
moved 3,759 to 3,756 with it), and times its sections by the Date. Every section also traces a checksum
or a count of its work, which must be as Flash traces it: `players.ts`
prints a line a player traces otherwise beside Flash's, and still times
it, so a run is only sound if it prints none for swf2es. Each runs as
one long script, which ScriptLimits allows 1,200 s, in the first frame
(lz4's in the second, after Crossbridge's preloader), but for
display-frames.

- **primitives** (`primitives/Primitives.as`): String's `charCodeAt`,
  `charAt`, `indexOf`, `substring`, `substr` and `slice`, and int's and
  Number's `toString` and `toFixed`, on typed values.
- **typed** (`typed/Typed.as`): `new` of classes shallow and deep in a
  hierarchy and with class-typed arguments, and calls the compiler binds:
  a class's method given its own class, a subclass and null, through an
  interface (one class, then four), through `super`, with parameters of
  int, uint, Number, Boolean and String, and on a final class; a setter
  and a getter overridden three classes deep that call `super`'s
  (superSetter, superGetter); and a walk up a tree whose every step is
  `parent || maskee`, a value joined of two branches (joined). Each
  section is one loop of 3 to 9 million iterations, without a warm-up.
- **untyped** (`untyped/Untyped.as`): names on values typed `*`: a tree
  of the file's own display-like classes (getters, setters and methods by
  name, no flash.display), JSON-decoded data objects, dynamic Objects,
  calls on several classes, string building, names on many classes,
  number and object keys into Arrays, Vectors, Dictionaries and Objects,
  methods on a prototype, and names written as strings. One run of each
  loop, without a warm-up.
- **native-collections** (`native-collections/Collections.as`): Array's
  `map`, `filter`, `forEach`, `every` and `some`, Vector's `map` and
  `filter`, a numeric `sort` of a copy of each, over 8,192 numbers, and a
  Vector made from the Array; 80 rounds after 12. Array's `indexOf` and
  `lastIndexOf` are timed on an Array of 8 numbers and on the 8,192.
- **display** (`display/Display.as`): 300 Sprites made, placed, added to a
  layer on the stage and removed; 300 of the library's "ball" (a
  MovieClip of one shape, linked to Ball) added, their `width` read, and
  removed from the top; 300 Shapes drawn by `graphics` and added, then
  `removeChildren`; 300 named Sprites found by `getChildByName` and
  removed by name; and 300 kept Sprites moved by `addChildAt`,
  `swapChildrenAt` and `setChildIndex`. 200 rounds each after 20 to warm
  up, as avm1/Bench.as runs its own.
- **display-readd** (`display/Readd.as`): 300 kept Sprites added to a
  layer and removed (readd), beside 300 Sprites made, added and removed
  (fresh), four pairs in one frame, 600 rounds each after 60: each readd
  should take as long as the first, however many fresh Sprites the frame
  has left off the list before it.
- **display-frames** (`display/EnterFrame.as`): 10,000 Sprites, each a
  square drawn once, each with an ENTER_FRAME listener of its own: 30
  frames that move them in their own fields (script), then 30 that also
  set `x`, `y`, `rotation` and `alpha` (display), after an untimed
  warm-up. As avm1-frames, at 255 frames a second, drawn as the web host
  draws, multisampled; five times its clips, since Flash's JIT ran 2,000
  listeners in less than a frame at 255 fps, which would have timed its
  pace (about 121 ms for 31 frames) rather than its work.
- **as3pb** (`tests/programs/as3pb`): its benchmark, 100 messages
  encoded and decoded 300 times by protobuf through ByteArray and
  through domain memory, by AMF3 (`writeObject`/`readObject`) and by
  JSON; the data sizes and the wire checksum are compared.
- **lz4** (`tests/programs/lz4`): LZ4's C compiled by Crossbridge's gcc
  `-O4` into a SWF, with `lz4/Console.as` as its console: 2 MB of
  prose, of noise and of sparse records, each compressed and
  decompressed 50 times by the block format and compressed once by HC
  at level 9, in domain memory; sizes and xxh32 checksums compared. It times itself by getTimer, which the test page
  then keeps by the wall clock.

Medians of 5 runs, i9-13900H: swf2es in Google Chrome 159.0.8154.58
(SwiftShader) on 2026-12-11, AIR 51.5.1's adl under Wine in swf2es's
container earlier the same day, Ruffle 0.8.0, in ms. swf2es is
0.1.55-dev, dev at adf2bd87e, timed alone (`--only swf2es`) at 23:11;
Flash's and Ruffle's medians are those of the 0.1.54 run (2026-12-11,
02:36), as neither has changed since: the same adl image, the same
Ruffle, the same machine. The tests launch the Chrome for Testing build
that the root's playwright-core pins (159.0.8154.6), an early build of
the 159 branch that runs much of this script slower than the Google
Chrome users have (see "The pinned Chrome" after the tables), so these
figures are swf2es in Google Chrome stable
(`SWF2ES_CHROME=/usr/bin/google-chrome`). Typed has three sections more
than on 2026-12-04 (superSetter, superGetter, joined), and vector one
(uint-push-pop), so their totals are not the earlier totals' work.
Ruffle's figures are bracketed where they are not comparable:
display-frames is played at the display's rate in a page 100 × 50 CSS
pixels, as avm1-frames is; and Ruffle computes other results for as3pb
(its JSON size and wire checksum) and lz4 (every xxh32 checksum), so its
times there are of other work. swf2es traced the same lines as Flash in
every benchmark (Flash's traced again, in one untimed run of each).

| Section | swf2es | Flash | Ruffle | Flash / swf2es |
|---|---|---|---|---|
| **primitives** | | | | |
| charCodeAt | 14 | 40 | 655 | 2.86× |
| charAt | 22 | 74 | 493 | 3.36× |
| indexOf | 60 | 64 | 456 | 1.07× |
| substring | 54 | 312 | 431 | 5.78× |
| substr-slice | 55 | 227 | 388 | 4.13× |
| int-toString | 28 | 330 | 593 | 11.79× |
| number-toString | 50 | 604 | 221 | 12.08× |
| toFixed | 22 | 213 | 147 | 9.68× |
| total | 305 | 1,864 | 3,384 | 6.11× |
| **typed** | | | | |
| newSmall | 56 | 230 | 527 | 4.11× |
| newDeep | 72 | 258 | 910 | 3.58× |
| newChained | 46 | 234 | 693 | 5.09× |
| callClass | 40 | 34 | 1,154 | 0.85× |
| callSubclass | 42 | 33 | 1,154 | 0.79× |
| callInterface | 11 | 55 | 1,315 | 5.00× |
| interfaceCall | 14 | 20 | 525 | 1.43× |
| interfacePoly | 16 | 11 | 434 | 0.69× |
| superCall | 17 | 15 | 656 | 0.88× |
| superSetter | 65 | 162 | 2,682 | 2.49× |
| superGetter | 73 | 53 | 2,211 | 0.73× |
| joined | 146 | 430 | 2,822 | 2.95× |
| newArgs | 37 | 244 | 545 | 6.59× |
| callNull | 3 | 31 | 957 | 10.33× |
| callNumbers | 26 | 64 | 2,325 | 2.46× |
| callFinal | 13 | 24 | 1,051 | 1.85× |
| total | 677 | 1,898 | 19,961 | 2.80× |
| **untyped** | | | | |
| display | 145 | 83 | 471 | 0.57× |
| data | 75 | 62 | 176 | 0.83× |
| object | 295 | 353 | 790 | 1.20× |
| poly | 73 | 133 | 293 | 1.82× |
| string | 92 | 101 | 223 | 1.10× |
| names | 47 | 63 | 149 | 1.34× |
| churn | 81 | 70 | 154 | 0.86× |
| handles | 41 | 42 | 179 | 1.02× |
| many | 92 | 99 | 153 | 1.08× |
| proto | 26 | 37 | 98 | 1.42× |
| numkeys | 28 | 35 | 120 | 1.25× |
| objkeys | 29 | 93 | 102 | 3.21× |
| litkeys | 114 | 192 | 347 | 1.68× |
| total | 1,138 | 1,363 | 3,255 | 1.20× |
| **native-collections** | | | | |
| array-map | 14 | 39 | 45 | 2.79× |
| array-filter | 10 | 27 | 62 | 2.70× |
| array-forEach | 10 | 26 | 66 | 2.60× |
| array-every | 9 | 15 | 41 | 1.67× |
| array-some | 9 | 15 | 41 | 1.67× |
| array-indexOf-small | 179 | 415 | 1,216 | 2.32× |
| array-indexOf | 29 | 202 | 656 | 6.97× |
| vector-map | 14 | 27 | 45 | 1.93× |
| vector-filter | 10 | 22 | 65 | 2.20× |
| array-sort | 61 | 77 | 92 | 1.26× |
| vector-sort | 67 | 71 | 123 | 1.06× |
| vector-convert | 6 | 7 | 15 | 1.17× |
| total | 418 | 943 | 2,467 | 2.26× |
| **display** | | | | |
| sprite-add-remove | 93 | 229 | 1,463 | 2.46× |
| clip-add-remove | 189 | 737 | 3,997 | 3.90× |
| shape-add-remove | 125 | 225 | 140 | 1.80× |
| by-name | 120 | 314 | 6,350 | 2.62× |
| reorder | 44 | 1,204 | 107 | 27.36× |
| total | 571 | 2,709 | 12,057 | 4.74× |
| **display-frames** | | | | |
| enterframe-script | 40 | 224 | (3,678) | 5.60× |
| enterframe-display | 1,166 | 1,449 | (3,598) | 1.24× |
| total | 1,206 | 1,673 | (7,276) | 1.39× |
| **as3pb** | | | | |
| serialize-as3pb-bytes | 43 | 196 | (390) | 4.56× |
| serialize-as3pb-memory | 36 | 38 | (577) | 1.06× |
| serialize-amf3 | 169 | 505 | (591) | 2.99× |
| serialize-json | 279 | 3,306 | (451) | 11.85× |
| deserialize-as3pb-bytes | 51 | 78 | (580) | 1.53× |
| deserialize-as3pb-memory | 34 | 50 | (670) | 1.47× |
| deserialize-amf3 | 240 | 818 | (448) | 3.41× |
| deserialize-json | 188 | 727 | (475) | 3.87× |
| total | 1,040 | 5,718 | (4,182) | 5.50× |
| **lz4** | | | | |
| prose-compress | 40 | 79 | (1,863) | 1.98× |
| prose-decompress | 25 | 37 | (1,133) | 1.48× |
| prose-compress-hc | 8 | 13 | (49) | 1.63× |
| noise-compress | 18 | 10 | (203) | 0.56× |
| noise-decompress | 8 | 6 | (39) | 0.75× |
| noise-compress-hc | 120 | 128 | (4,732) | 1.07× |
| records-compress | 102 | 177 | (6,325) | 1.74× |
| records-decompress | 56 | 94 | (3,249) | 1.68× |
| records-compress-hc | 304 | 521 | (23,454) | 1.71× |
| total | 681 | 1,065 | (41,047) | 1.56× |

In the same run, the four older benchmarks' totals, and their sections
where swf2es is behind:

| Section | swf2es | Flash | Ruffle | Flash / swf2es |
|---|---|---|---|---|
| enumeration holey-in | 70 | 62 | 131 | 0.89× |
| enumeration holey-each | 77 | 59 | 419 | 0.77× |
| enumeration sparse-in | 175 | 67 | 122 | 0.38× |
| enumeration sparse-each | 180 | 73 | 358 | 0.41× |
| enumeration object1k-each | 71 | 61 | 171 | 0.86× |
| enumeration dict-strings-in | 76 | 67 | 89 | 0.88× |
| enumeration dict-strings-each | 83 | 68 | 89 | 0.82× |
| enumeration queue-in | 158 | 153 | 590 | 0.97× |
| enumeration queue-each | 160 | 151 | 687 | 0.94× |
| enumeration total | 3,138 | 3,746 | 9,947 | 1.19× |
| dictionary total | 390 | 2,132 | 1,508 | 5.47× |
| vector number-write-untyped | 110 | 108 | 361 | 0.98× |
| vector total | 1,271 | 5,117 | 50,705 | 4.03× |
| pixels setPixels-opaque | 17 | 15 | 132 | 0.88× |
| pixels setPixels-little-opaque | 15 | 14 | 117 | 0.93× |
| pixels setVector-opaque | 26 | 9 | 204 | 0.35× |
| pixels total | 331 | 443 | 1,246 | 1.34× |

Against Flash's JIT, swf2es is ahead in total in all twelve benchmarks:
from 1.19× (enumeration) and 1.20× (untyped) to 6.1× (primitives), 4–5.5×
on as3pb, Dictionaries, the display list and Vectors, 2.3–2.8× on typed
calls and Array's and Vector's natives, and 1.3–1.6× on LZ4's C, drawing
10,000 moving Sprites and BitmapData's pixels. Flash's slow string and
number formatting and JSON are far behind (toFixed 9.7×, int-toString
11.8×, as3pb's JSON encoding 11.9×), and so is its `new` (3.6–6.6×). But
ahead in total hides what is behind: 23 sections in this run, against 26
for 0.1.54 in the same Chrome (47 in the pinned build, as 0.1.54's
tables showed). Dictionary misses (strong16-miss 0.69× → 4.00×, #1460),
setVector on a transparent bitmap (0.94× → 1.47×, #1468) and untyped's
handles (0.95× → 1.02×) are no longer behind, and no section is newly
behind. The work list, furthest first:

- **setVector on an opaque bitmap** (0.35×), already explained above: a
  `Vector.<uint>`'s elements are doubles converted one at a time; and
  setPixels on an opaque bitmap (0.88–0.93×).
- **for-in and for each over a sparse Array** (0.38–0.41×), and walks of
  holey Arrays, string-keyed Dictionaries, Objects of 1,000 names and a
  queue (0.77–0.97×).
- **LZ4 on incompressible data** (noise-compress 0.56×, noise-decompress
  0.75×): the loop that hashes four bytes at every position and finds no
  match is nearly all domain memory reads and writes.
- **untyped names on a tree of objects** (untyped's display, 0.57×), and
  its data and churn loops (0.83–0.86×): getters, setters and methods
  called by name on class instances, dynamic properties of a dynamic
  class and of JSON's Objects.
- **typed calls V8 does not make as cheap as Flash's JIT**: an interface
  method on four classes in turn (0.69×), a getter that calls `super`'s
  three classes deep (superGetter, 0.73×; its setter is 2.49×), a method
  given a subclass of its parameter's class (0.79×), a class's own
  method (0.85×) and `super` (0.88×).
- **an untyped Number written into a Vector** (number-write-untyped,
  0.98×).

A profile in node on 2026-11-15 (the player playing each section alone,
its rounds raised, `--cpu-prof`; its timings were within 10% of Chrome's,
but LZ4's were up to twice them under the profiler) points at:

- **Sparse Arrays' indices taken at every walk.** A for-in over the
  sparse Array takes its indices again each time it starts, by
  `Object.keys` and a `Number()` of each key (`indicesOf`, 25% of the
  section), as they are dropped when a walk ends; the step's
  `enumerable` check is 18% more, and `startOrGoOn`, `takeSparse` and
  `sparseElement` 18% between them. avmplus walks its hashtable in place.
  Keeping the indices between walks would save about 40%, but cannot be
  kept exact cheaply: generated code stores an Array's elements in place
  and fills a hole within the length unseen by the runtime, so a cache
  could miss an index; a guard on that store, or a backing store that
  is not a plain array, would cost other code (tried 2026-11-16).
- **Untyped names through the runtime.** Every get, set and call on a
  value typed `*` is a call of `rt.getProperty` (17% of untyped's
  display), `setProperty` or `callProperty`, which looks the name up in
  the receiver traits' cache (`receiverTraits`, 7.5%) and dispatches on
  the entry's kind: a getter by `e.get.call(o)`, a dynamic property by
  a Map's `get` and then `has`. The site keeps nothing of what it found,
  where Flash's JIT caches it at the call site.
- **Domain memory by `rt.view`, ruled out.** Crossbridge's loads and
  stores are `rt.view.getInt32(address, true)` and the like, the DataView
  read from the runtime at every access. Holding the view in a local for
  the method, read again only after what can change the memory, was tried
  on 2026-11-16 and gained nothing (lz4's total 684–687 ms before, 682–687
  after; prose-compress slower): V8 makes the read cheap. The noise
  sections' gap looks like warm-up; the program's first run in node is
  about four times its steady state.
- **Typed calls.** The loops are compiled as they should be: `l1.$b4(l2)`
  calls the method's unchecked entry with no coercion when the argument
  is known to be a subclass, and an interface call is
  `o["$i0.5:Shape:area"]()`. What is left is V8's: the method fetched
  from the prototype at each call, the field loads in `Vec.dot` made
  polymorphic once Vec and Vec3 (one more field) both reach it, and an
  interface method on four prototypes.

What moved since the 0.1.54 run, against 0.1.54 timed in the same
Google Chrome (totals, ms): primitives 465 → 305, typed 916 → 677,
native-collections 551 → 418, Dictionaries 527 → 390, as3pb 1,558 →
1,040, pixels 368 → 331 and untyped 1,194 → 1,138; enumeration, vector,
display, display-frames and lz4 within 5%. The changes behind them:

- **Class constructors** (#1464, #1466): each class whose objects swf2es
  allocates itself has a constructor of its own, so V8 sees an
  allocation site for each class rather than one megamorphic
  `Traits.instance()`: typed's `new` sections halved (newSmall 113 → 56,
  newDeep 148 → 72, newChained 91 → 46, newArgs 93 → 37).
- **Runtime gains** (#1462, #1471, by Sxip): JSON's and AMF3's per-class
  descriptors cached (serialize-json 468 → 279, serialize-amf3 286 →
  169, deserialize-amf3 358 → 240, deserialize-json 283 → 188),
  `toFixed` without BigInt at exact midpoints (137 → 22), Array's
  `indexOf` on short Arrays (array-indexOf-small 314 → 179), and
  Dictionary's `in` misses (16–19 → 8–9).
- **Number fast paths** (#1467, #1474): plain numbers tested inline in
  untyped `+`, comparisons and conversions (untyped's display 154 →
  145, litkeys 125 → 114, numkeys and objkeys 33–34 → 28–29), and int's,
  uint's and Number's `toString` (int-toString 63 → 28, number-toString
  65 → 50).
- **Dictionary misses** (#1460): an absent object key read without making
  a name: strong16-miss 29 → 5, the other misses 22–23 → 4–5.
- **Loops** (#1459, #1461): a loop's exits written after it, and the
  default XML namespace checked only where `new` can reach XML's, so V8
  can keep a loop's Number unboxed. These matter most under Turbolev,
  which the pinned build runs (see below), and move little here.
- **BitmapData** (#1468, #1469, #1472): setVector-transparent 89 → 57;
  the other operations are in "BitmapData operations against Flash".

Four rows are slower than 0.1.54 in Google Chrome by more than the runs
vary, the same in a second run of five: Dictionary's strong16-delete-set
(20 → 26–29 ms, Flash 48; the other delete-sets are level),
serialize-as3pb-bytes (38 → 43–47, Flash 196), display's by-name (108 →
120–121, Flash 314) and display-readd's fresh Sprites (4–11%). None is
bisected; all are still well ahead of Flash.

**The pinned Chrome.** Since 2026-12-10 the tests launch the Chrome for
Testing build that the root's playwright-core pins (159.0.8154.6,
Playwright's chromium-1255), not the machine's Google Chrome. The pinned
build runs much of this script slower than Google Chrome 159.0.8154.58,
released later from the same branch, on the same machine, most likely
because Chrome for Testing turns on V8's Turbolev tier through
Chromium's field-trial testing config, which Google Chrome does not on
a fresh profile (#1459). 0.1.54 left 47 sections behind in it against
26 in Google Chrome, and its totals against the same Flash medians were
primitives 2.93× (4.01× in Google Chrome), vector 2.32× (3.95×) and
enumeration 1.00× (1.19×). The largest
differences were reads of a `Vector.<Number>` (number-read, 175 ms
against 27), `toFixed` (256 against 137), `int.toString` (124 against
63), the numeric sorts (92–99 against 60–67) and for-in and for each
over dense Arrays and Vectors (56–78 against 35–59). The 0.1.46 build
showed the same differences between the two Chromes, so they are the
browser's, not swf2es's. The figures above are therefore from Google
Chrome stable; the tests, and their references and draw counts, keep to
the pinned build. enterframe-display, at 1.24× (1.76× on 2026-12-04), is
drawing, which got slower in Chrome 159's SwiftShader whichever build:
0.1.46 drew avm1-frames' display phase in 553–566 ms in Google Chrome
159, against 292 ms in Chrome 158 on 2026-12-04.

adl changed before the 0.1.54 run too: it runs in swf2es's container
(Wine 11.0 on Xvfb, no GPU) rather than a desktop's Wine on Xwayland.
Flash's AS3 times moved little with it; its largest moves are typed's
newSmall (216 → 230 ms), callInterface (46 → 55) and callFinal (29 →
24), and enterframe-display (1,530 → 1,449).

## AVM2 startup

`pnpm bench:avm2 [--runs 5] [--frames 600] [--json /tmp/avm2.json]`
times the player's loader in fresh node processes. The generated movie
exercises captured functions, arrays, properties and frame events across
three scenes, with nested bodies left unused; the libraries, startup,
first-use scenes and warmed ticks are measured apart, each scene's value
is checked, and warmed ticks must compile no further modules.
`--swf /path/to/movie.swf` measures a local movie's startup and ticks,
without interaction.

## Reference numbers

Measured on one laptop (Intel Core i9-13900H; Intel Iris Xe and an
NVIDIA RTX 4060 Laptop GPU), Node 24 and Chrome, one benchmark at a time,
except where a section names another machine. They are for comparing
changes on one machine, not across machines.

### 0.1.31 against 0.1.30

2026-11-20, on a desktop: AMD Ryzen 9 9950X3D (16 cores, 32 threads),
60 GB, an AMD Radeon RX 7900 XTX that Chrome for Testing 154 reached
through ANGLE's Vulkan back end (RADV), Node 24.7, load average 1 to 2
before each run. The comparison branch's `players.ts --only swf2es
drawing stage3d pixels startup-hello startup-as3pb` was run in each
release's built checkout: 0.1.30's browser build is byte for byte the
CDN's (npm's `swf2es@0.1.30`), and 0.1.31's is integration/0.1.31's
(4fea0453). Four rounds each, old and new in turn, then four more of
`drawing` alone; then `bench.ts` four rounds each in alternating order,
twelve for the shapes and text scenes. Medians, with ranges. The
drawings, Stage3D, startup and the `--gpu` scenes drew on the Radeon;
`pixels` and the 2,000 shapes on SwiftShader, as the scripts have them.

Every drawing and Stage3D level holds 60 fps with a 17 ms median frame in
both versions, stage3d-20000 included, except:

| Level | 0.1.30 fps | 0.1.31 fps |
|---|---|---|
| text-800 | 59.3 (58.4–59.6) | 59.2 (58.8–59.4) |
| shader-400 | 59.8 (59.8–60.0) | 59.8 (59.6–60.0) |

What they lose is a few long frames in a run, alike in both versions: the
longest frame's median is 77 and 76 ms in text-800, 51 and 52 ms in
shader-400.

`pixels`, ms:

| Section | 0.1.30 | 0.1.31 |
|---|---|---|
| setPixels-opaque | 7.5 (7–8) | 7 (7–8) |
| setPixels-little-opaque | 6 (6–7) | 6 (6–6) |
| setPixels-transparent | 17.5 (17–18) | 18 (18–20) |
| setVector-opaque | 13 (13–13) | 13.5 (13–14) |
| setVector-transparent | 68.5 (67–70) | 70 (68–72) |
| getPixels-transparent | 42.5 (41–45) | 41.5 (41–43) |
| getVector-transparent | 51.5 (46–56) | 49.5 (48–51) |
| total | 207.5 (198–214) | 205.5 (202–213) |

Startup in Chrome, ms (cold in a new profile with the player's code
fetched, warm in the same page):

| SWF | | 0.1.30 | 0.1.31 |
|---|---|---|---|
| hello | cold | 237.5 (221–262) | 232.5 (216–243) |
| | warm | 59.5 (56–62) | 58 (57–61) |
| as3pb | cold | 323 (294–332) | 312 (296–314) |
| | warm | 96.5 (91–99) | 97 (92–98) |

The browser build's fetched files are 2,715 KB (817 KB in brotli), 19 KB
(5 KB) more than 0.1.30's.

`tests/player/bench.ts`, frame medians in ms:

| Scene | | 0.1.30 | 0.1.31 |
|---|---|---|---|
| `--town 200 --gpu` | frame | 8.91 (8.30–10.07) | 8.42 (8.33–8.99) |
| | tick | 0.87 (0.79–1.06) | 0.89 (0.88–0.94) |
| | draw | 4.43 (4.00–5.39) | 4.02 (3.89–4.51) |
| | gl | 3.38 (3.36–3.48) | 3.38 (3.37–3.41) |
| 2,000 shapes, SwiftShader | frame | 7.22 (7.01–7.44) | 7.35 (6.86–7.61) |
| `--text 600 --gpu` | frame | 1.61 (1.54–1.79) | 1.61 (1.52–1.82) |
| `--scripted 200 --hover --gpu` | frame | 13.06 (12.17–14.74) | 14.25 (13.16–15.22) |
| | tick | 8.36 (7.68–9.56) | 8.88 (8.52–10.25) |

All within noise but the scripted rigs, added for this release's
instance naming at placement and input. The shapes' first four rounds
had 0.1.31 4% slower, all of it in SwiftShader's GL wait, and the next
eight had it 2% faster. The scripted rigs, which replace 2,400 clips
with frame scripts every frame, tick about 5% slower in 0.1.31 (twelve
rounds; eight without `--hover` gave 8.35 (7.76–9.00) and 8.79
(8.29–10.20) ms, so input plays no part). That is about 0.2 µs for each
clip placed. Profiled over 600 frames, four rounds each, the added time
is in the player: #1121 has a clip's first frame placed as its parent's
frame places it, through `library.placed`, where 0.1.30 placed it from
`construct`. The first frames' work in all is no greater (0.71 ms a frame
under `construct` in 0.1.30, 0.68 under `library.placed` and
`enterFirstFrame` in 0.1.31), but `enterFirstFrame` and `placeFirstFrame`
take 0.36 ms a frame of self time where they took 0.09, with
`frameSounds`, `addFrameScript` and the AS3 object's creation a little
more besides. The collector's time is level. The town, whose clips with
frame scripts stay put, does not show it.

### 0.1.25 against 0.1.24

2026-11-16, the CDN build of each release swapped into the comparison
branch's `players.ts --only swf2es drawing stage3d pixels startup-hello
startup-as3pb` (three rounds on Intel, two on NVIDIA, old and new in
turn), then `bench.ts` four rounds each in alternating order. Medians,
with ranges.

Every drawing and Stage3D level holds 60 fps with a 17 ms median frame in
both versions, except:

| Level | GPU | 0.1.24 fps | 0.1.25 fps |
|---|---|---|---|
| vectors-8000 | Intel | 56.8 (56.6–56.8) | 56.6 (56.3–56.7) |
| filters-100 | Intel | 59.8 (56.8–60.1) | 60.0 (60.0–60.0) |
| filters-400 | Intel | 54.7 (53.0–55.3) | 57.0 (55.9–60.0) |
| text-800 | Intel | 59.2 (59.2–59.2) | 59.2 (59.2–59.2) |
| text-800 | NVIDIA | 57.7 (57.6–57.8) | 58.5 (58.4–58.6) |
| stage3d-8000 | Intel | 59.9 (46.8–60.0) | 48.1 (47.2–48.7) |
| stage3d-20000 | Intel | 34.2 (31.4–34.5) | 33.2 (32.2–35.1) |

stage3d-8000 on Intel is 47 to 52 fps in every run of either version but
two of 0.1.24's here, which fell on the frame-pairing rule's other side
as filters-400 does, so it is no change. NVIDIA's text-800, a frame a
second lower in 0.1.24's comparison, is back.

`pixels` on Intel, ms:

| Section | 0.1.24 | 0.1.25 |
|---|---|---|
| setPixels-opaque | 18 (17–20) | 17 (17–31) |
| setPixels-little-opaque | 15 (15–27) | 15 (15–22) |
| setPixels-transparent | 35 (35–41) | 35 (35–36) |
| setVector-opaque | 45 (42–59) | 37 (36–41) |
| setVector-transparent | 92 (90–100) | 90 (89–93) |
| getPixels-transparent | 89 (88–89) | 90 (88–90) |
| getVector-transparent | 94 (93–97) | 96 (93–97) |
| total | 397 (385–419) | 380 (380–403) |

setVector-opaque is #1020's.

Startup in Chrome, ms (Intel; cold in a new profile with the player's
code fetched, warm in the same page):

| SWF | | 0.1.24 | 0.1.25 |
|---|---|---|---|
| hello | cold | 344 (330–357) | 357 (357–359) |
| | warm | 95 (90–97) | 96 (90–97) |
| as3pb | cold | 474 (466–490) | 460 (459–485) |
| | warm | 156 (156–167) | 154 (152–157) |

The browser build's fetched files are 2,625 KB (791 KB in brotli), 1 KB
more than 0.1.24's.

`tests/player/bench.ts`, frame medians in ms:

| Scene | | 0.1.24 | 0.1.25 |
|---|---|---|---|
| `--town 200 --gpu`, Intel | frame | 25.89 (23.76–28.58) | 25.67 (23.14–27.44) |
| | tick | 3.67 (3.22–4.16) | 3.64 (3.08–4.30) |
| | draw | 8.15 (7.19–9.01) | 7.82 (7.11–8.94) |
| | gl | 13.94 (13.50–14.51) | 13.91 (13.27–14.23) |
| 2,000 shapes, SwiftShader | frame | 14.91 (14.89–15.01) | 15.03 (14.98–15.09) |
| `--text 600 --gpu`, Intel | frame | 5.54 (4.62–5.80) | 5.76 (5.60–6.11) |

Within noise, though the text bench's new build has come out a little
slower two releases running (5.54 to 5.65 ms, then 5.54 to 5.76), its
ranges overlapping each time: it is watched.

### The walks, 2026-11-14

From `walk-bench.ts`, each change against the dev before it, interleaved:

| Change | Scene | Before | After |
|---|---|---|---|
| Frame-script rounds by marks (#979) | menu of 200 rows built beside 1,000 orphans | 514–617 ms | 5.1–5.3 ms |
| | the same, tick | 1,575–1,770 µs | 720–776 µs |
| Old-version clips listed, not everything (#981) | menu of 50 beside 2,600 clips of a version 9 SWF | 64–66 ms | 10.8–11.1 ms |
| Advance only clips that advance (#994) | 1,000 orphans, 10 playing, 50 churning, tick | 2,250–2,580 µs | 543–588 µs |
| | default tree, tick | 156–163 µs | 53–55 µs |
| Pointer pick by kept bounds (#997) | still pointer over a list of 800 rows, tick | 2.05–2.16 ms | 0.156–0.160 ms |

The same week, `bench.ts --text 600` (#984) went from 1,804 to 604
uniform calls a frame, and decoding a 1,200 × 900 JPEG on a canvas in
memory rather than on the GPU (#980) from 8.4 to 4.9 ms on Intel and from
500 to 7.5 ms on SwiftShader.

### Against Flash

`players.ts`, swf2es in Chrome against `adl -nodebug`, ms:

| Benchmark | Date | swf2es | Flash | Ruffle |
|---|---|---|---|---|
| enumeration, total (#729) | 2026-11-05 | 5,350 | 3,759 | 10,371 (before #729) |
| dictionary, total (#727) | 2026-11-05 | 1,518 | 2,148 | 1,607 |
| vector, total (#745) | 2026-11-06 | 6,415 | 5,449 | |
| enumeration, total | 2026-11-15 | 3,490 | 3,756 | 10,542 |
| dictionary, total | 2026-11-15 | 669 | 2,154 | 1,627 |
| vector, total | 2026-11-15 | 1,568 | 5,002 | 55,277 |

Flash led on enumeration by its sparse Arrays and nested walks, both
since made faster (#747, #948, #949); swf2es leads on strong
Dictionaries and `in`, and since the typed Vector accesses at the call
site (#752) on Vectors too. The rows of 2026-11-15 are from that day's
run, which "AVM2 against Flash" above showed until its 2026-12-04 tables.

Bitmap pixel transfers (`pixels`, #962, 2026-11-13), medians of five
interleaved rounds, ms:

| Section | swf2es | adl |
|---|---|---|
| setPixels-opaque | 22 (17–30) | 15 |
| setPixels-little-opaque | 16 (15–19) | 14 |
| setPixels-transparent | 38 (34–46) | 93 |
| setVector-opaque | 38 (37–44) | 9 |
| setVector-transparent | 93 (90–105) | 85 |
| getPixels-transparent | 96 (88–107) | 123 |
| getVector-transparent | 100 (97–119) | 125 |

`setVector` on an opaque bitmap is still about four times adl's: a
`Vector.<uint>`'s elements are doubles read and converted one at a time,
which another storage for the Vector would fix.

BitmapData operations against Flash (`bitmap-ops`), medians of five
runs, i9-13900H, in ms: swf2es 0.1.55-dev (dev at adf2bd87e) in Google
Chrome 159.0.8154.58 (SwiftShader) on 2026-12-11, timed alone; adl
-nodebug (AIR 51.5.1, in swf2es's container) and Ruffle 0.8.0's web
build from #1470's run, earlier on 2026-12-11. As in "AVM2 against
Flash", swf2es's figures are from Google Chrome stable, not the pinned
Chrome for Testing the tests launch. Each section traces a hash of every
pixel it wrote, which every player must trace as Flash does; swf2es's
are Flash's in every section in the table. Bitmaps are 512 × 512 for
the pixel loops, draws and floodFill and 1,024 × 768 for the rest;
copyPixels copies 64 × 64 tiles over the whole destination,
fillRect-small fills it by 16 × 16 rects, and setPixel-shown and
setPixel-locked write a bitmap a Bitmap shows, the second between lock
and unlock. Ruffle's figure is bracketed where its hash is not Flash's.

| Section | swf2es | Flash | Ruffle | Flash / swf2es |
|---|---|---|---|---|
| setPixel-opaque | 52 | 45 | 699 | 0.87× |
| setPixel-transparent | 62 | 50 | 709 | 0.81× |
| setPixel32-opaque | 55 | 59 | 979 | 1.07× |
| setPixel32-transparent | 74 | 66 | 978 | 0.89× |
| setPixel-shown | 26 | 58 | 349 | 2.23× |
| setPixel-locked | 26 | 23 | 349 | 0.88× |
| getPixel-opaque | 37 | 39 | 648 | 1.05× |
| getPixel-transparent | 59 | 50 | 648 | 0.85× |
| getPixel32-opaque | 37 | 40 | 641 | 1.08× |
| getPixel32-transparent | 58 | 57 | 660 | 0.98× |
| copyPixels-opaque | 87 | 40 | 57 | 0.46× |
| copyPixels-merge | 105 | 19 | 72 | 0.18× |
| copyPixels-alphaBitmap | 166 | 31 | [443] | 0.19× |
| fillRect-full | 84 | 35 | 36 | 0.42× |
| fillRect-small | 54 | 22 | 46 | 0.41× |
| threshold-opaque | 46 | 26 | 81 | 0.57× |
| scroll | 4 | 4 | 29 | 1.00× |
| copyChannel | 189 | 153 | 177 | 0.81× |
| floodFill | 34 | 21 | 113 | 0.62× |

#1472 moved most of these, from #1470's run before it (2026-12-11, same
Chrome): scroll 236 → 4 ms, by a `copyWithin` a row;
floodFill 209 → 34, by scanlines over an Int32Array stack;
setPixel-shown and setPixel-locked 92 → 26, a store telling its Bitmaps
of a change once a round; setPixel-opaque and -transparent 118 and 116
→ 52 and 62, without unmultiplying; fillRect-small 85 → 54 and
fillRect-full 94 → 84, the Rectangle read from its slots, no closure and
a full-width rect one fill; and threshold-opaque 61 → 46, by operation
code rather than a closure a pixel. setPixel32-transparent went 66 → 74
in Google Chrome with setPixel's change, which made it 40% faster in the
pinned build (#1472 kept the variant best over both setPixel32
sections).

Six sections are timed but left out, as swf2es's pixels are not Flash's
there:

- draw-shape and draw-sprites (a gradient star and rings, and 8 Sprites of
  5 Shapes each, drawn turned): edge pixels' coverage and a gradient's
  steps differ. 252 and 194 ms against Flash's 5 and 5.
- draw-bitmap (a 256 × 256 bitmap drawn scaled 1.7 and turned, smoothed):
  nearly every pixel within 21 levels of Flash's. 15 ms against 5.
- colorTransform-opaque and colorTransform-transparent (a transform that
  also scales alpha by 0.95): a channel premultiplied again as
  `c * (a + 1) >> 8` is a level off Flash's on an opaque bitmap and tens
  of levels off on clear pixels, and an identity ColorTransform changes a
  transparent bitmap's pixels (0x807F7F7F becomes 0x807E7E7E), which
  Flash leaves as they are. Flash itself gives 0x3F044939 transformed as
  0x3E0C3546 in the 1,024 × 768 bitmap but 0x3E0C3142 in one of 6 pixels,
  the value swf2es gives in both. 159 and 161 ms against 8 and 7.
- threshold-transparent: adl compares a transparent source's pixel as it
  keeps it, premultiplied (0x80700000 is `==` 0x00380000 under the mask
  0x00FF0000, and 0x01FFFFFF is `!=` itself), where swf2es compares it
  unmultiplied in AS3 as well as in AVM1; Ruffle compares as adl does.
  110 ms against 19.

Where swf2es is behind, furthest first, and why (a Chrome profile of the
SWF and the natives' code, bitmap/bitmap.ts and bitmap/ops.ts, before
#1472, and what #1472 left):

- copyPixels-merge, 0.18×: about two thirds in the native over kernel and a
  third copying each 64 × 64 tile into and out of Wasm memory; a store
  kept in Wasm memory would save the copies, and the kernel wants a look
  at its 16-bit lanes.
- copyPixels-alphaBitmap, 0.19×: a JS loop calling `scale` and
  `composite` for each pixel, with the alpha bitmap's bounds tested at
  each; a native kernel op as the merge has.
- fillRect-small and fillRect-full, 0.41× and 0.42×: since #1472 the
  Rectangle is read from its slots, with no closure unless the GPU copy
  is newer, and a rect as wide as the store is one fill; still about
  2.4 times adl's, not profiled since.
- copyPixels-opaque, 0.46×: a `subarray` and `set` for each of a tile's
  64 rows (a plain loop for short rows measured slower in #1472); the
  copy in Wasm is left.
- threshold-opaque, 0.57×: a conditional chain on the operation for
  every pixel since #1472; a loop for each operation is left.
- floodFill, 0.62×: a scanline fill over an Int32Array stack since
  #1472, from 0.10×; not profiled since.
- copyChannel, setPixel-transparent and getPixel-transparent (0.81–0.85×),
  setPixel-opaque, setPixel-locked and setPixel32-transparent
  (0.87–0.89×): near Flash.

The draws spend most of their time in `readPixels`: each round's
getPixel32 brings the whole store back from the GPU, where the draw was
rendered at 4 × 4 samples a pixel, on SwiftShader. colorTransform's native
loop divides each channel by the alpha, three integer divisions a pixel
even at alpha 255 (20 ns a pixel); a reciprocal table, as `unmultiply`
has, would do. threshold-transparent is threshold-opaque's loop.

Graphics.drawPath (`draw-path`), medians of five runs on 2026-12-11:
swf2es 0.1.55-dev in Google Chrome, 101 ms; adl -nodebug, 87 ms
(0.86×), timed here for the first time with five runs. #1472, which
added it, read the path's Vectors from their storage (143.5 → 109 ms in
its own interleaved runs). Both trace the same lines. It is not in "AVM2 against Flash", whose twelve benchmarks the
home page counts.

### Generated code: as3pb

as3pb's benchmark (100 messages, 300 iterations; see Inputs below),
compiled by swf2es and run in node, its output matching avmshell's.
Totals, encode plus decode, in ms:

| | Through ByteArray | Through domain memory |
|---|---|---|
| First working version (#20) | 1104 | 1412 |
| Structured control flow (#22) | 289 | 410 |
| Runtime hot paths (#23, milestone 1, 2026-09-28) | 207 | 251 |
| finddef read at its site (#513, 2026-10-23) | 155 | 148 |
| AwayFL JIT, headless, first run (2026-09-28) | 525 | 689 |
| Ruffle 0.6.0, web, first run (2026-10-02) | 1118 | 1389 |
| PepperFlash (2026-09-28) | 188 | 83 |
| avmshell (its JIT, in the oracle's container, 2026-09-28) | 107 | 74 |

`pnpm bench`, after a warm-up, median of 5 samples, as last recorded
(2026-09-28, with typed verification):

| ABC | Size | Instructions | Parse | Decode every body | Per instruction | Typed verification |
|---|---|---|---|---|---|---|
| abcdump.abc | 32 KB | 6,489 | 0.056 ms | 0.240 ms | 37 ns | 1.42 ms |
| as3pb (avmshell build) | 209 KB | 96,575 | 0.128 ms | 2.90 ms | 30 ns | 13.3 ms |
| Tamarin `as3/Vector/initializerLargeVector` | 3.8 MB | 1,002,071 | 1.33 ms | 68.2 ms | 68 ns | 135 ms |

Verification's second pass, which walks every block again to emit its
IR, is 34% of as3pb's and 52% of initializerLargeVector's: in a worklist
that reaches a fixed point, each block's last visit follows the last
change to its entry state, so the IR could be kept from that visit.

## What changed and why

The compiler and runtime:

- #5: one decoder's buffers reused across bodies, 3.4 to 5.2 times
  faster decoding.
- #14: AssemblyScript's minimal runtime (below).
- #20–#23: typed comparisons, type references made once a module,
  elements by number, structured control flow, then Vectors kept packed,
  coercions without the builtin switch and no rest arrays on ByteArray's
  methods; as3pb 1104 → 207 ms.
- #27, #29: domain memory's length in a field and its DataView kept
  until the bytes move (253 → 224 ms, from a run of the build the table
  times at 251; runs vary by a few percent); registers swapped through a
  temporary rather than by destructuring, an array and an iterator a
  swap (224 → 199 ms). V8 refuses to inline the codec's small methods
  for their bytecode size; raising its limits gains about 7% more.
- #30: `utf8()` through `TextEncoder` from 96 characters; AMF numeric
  Vectors reserved at once (47 → 15 ms).
- #31: JSON through the host's `JSON.stringify` and `JSON.parse`,
  numbers in the host's digits (as3pb's stringify 2279 → 522 ms).
- #32: AMF3 decoding from views of the input, Vector classes kept
  (821 → 457 ms).
- #33: typed verification's bindings memoized, its tables half full.
- #248, #904: inline caches for untyped names, eight entries a name,
  kept on the traits past a name's room, and a sealed prototype's names.
- #513: finddef reads the global kept on the name at its site, as V8
  does not inline the call in a large method.
- #724–#730, #747, #948, #949: cheaper for-in starts, steps and ends,
  sparse Arrays by their indices, a step record that keeps what it read.
- #759, #947: an absent Dictionary key at a third of the cost; a weak
  Dictionary's references read once a job.
- #752, #754: typed Vector elements read and written at the call site;
  a class-typed parameter's own class tested inline.
- #762, #768, #770: known classes constructed in place, bound calls
  through an unchecked entry, interface and super calls bound, interface
  methods by an alias every implementer shares.
- #797: script objects of thousands of slots kept fast in V8.
- #1019: Array.NUMERIC sorts of numbers by the same quicksort on their
  doubles, the comparison inline (native-collections' sorts 95 → 55 ms).
- #908, #912, #891, #882: untyped keys and string names made cheaply.
- #938, #941, #943: a String's length read in place, a primitive's
  methods kept from their first call.

The player:

- #803: only objects ever given a pointer method are asked whether a
  clip is a button.
- #950, #854: a still stage ticks by a timer and leaves the canvas be.
- #954, #962: a BitmapData's pixels set and read in runs, the long ones
  in the native module; #900, #902 copyPixels by rows and SIMD.
- #979, #981: frame-script rounds walk only where a script may be due,
  with old-version clips always listed, since their gotos run no cycle.
- #980: images decoded on a canvas in memory, as a GPU canvas's readback
  waits for the GPU.
- #984: advanced text's tables in a texture rather than uniform arrays,
  which hung Intel GPUs and cost a 49-vector upload a draw.
- #994: the tick advances only clips whose advance does something.
- #997: a button's pick bounds kept while its hit test state stands
  still.
- #1012, on `bench.ts --readback 300 --gpu` (RTX 4060), a frame of a
  bitmap made, drawn into, scanned and read: a readback's bytes turned
  into words by swapping red and blue in whole words, and the bounds'
  pixels taken once, 10.55 → 9.69 ms; a fresh BitmapData's texture
  cleared on the GPU and its pixels made only when used, 9.69 → 7.70 ms
  (opaque 9.99 → 8.77); a ByteArray's words written at an unaligned
  offset by bytes for an opaque store, and through the scratch row for a
  transparent one, 7.70 → 6.98 ms (opaque 8.77 → 8.27);
  getColorBoundsRect reading each row from both ends to its first and
  last match, 6.98 → 4.77 ms.
- #1020: setVector on an opaque bitmap into a view of a run from the
  Vector's start (pixels' setVector-opaque 38 → 27 ms).

The desktop app:

- #1010: a page's socket and WebSocket events gathered into one IPC
  message a millisecond at most, the first after a quiet spell at once;
  sockets read into a buffer of their own, each read copied out at its
  length (`tests/desktop/relay-bench.ts`, medians of 6, with the main
  process free and then held 4 ms of every 8, `--busy 4`). IPC messages:
  WebSockets 80,008 → 200 and → 23; sockets 7,580 → 116 and 2,639 → 63.
  CPU: WebSockets 445 → 384 ms and 417 → 286; sockets 121 → 113 and 114
  → 113. Stores a read: 2.00 → 1.05, but a socket's reads in one batch
  are joined into another, so the bytes made a byte received went 2.00 →
  1.98 and → 1.60; collections 9 → 5 (12.0 → 4.4 ms) and 5 → 5 (4.9 →
  2.9 ms). A cheaper read comes sooner and carries less: reads 7,564 →
  15,790 and 2,623 → 5,852.
- #1023: keep-alive connections, a pool keyed by scheme, name, pinned address,
  port, route and certificate checking (`tests/desktop/keepalive-bench.ts`,
  200 loads of 1 KB from one loopback server, medians of 6): http one by
  one 74.1 → 47.6 ms, all at once 43.6 → 25.1 ms; https one by one 334.3
  → 39.6 ms, all at once 228.4 → 28.9 ms. Connections: 200 → 1 one by
  one, 200 → 6 all at once, a key's limit.

The renderer's are described in [renderer.md](renderer.md).

What paid, in the compiler: a call the emitter can make for a known type
in place of a helper shared by many kinds of values (`coerceTo`, the
Vector accessors), arrays kept as V8 wants them, and no rest arrays on
calls made millions of times. Small helpers V8 already inlines (domain
memory's, `findDef` in a small method) gained nothing when kept.

## The AssemblyScript runtime

What follows is history: codegen.wasm is Zig's since the port
([zig-codegen.md](zig-codegen.md)), its memory arenas given back a call at
a time, its every access checked in the build that ships. The compiler in
AssemblyScript used its `minimal` runtime: the TLSF allocator
and a collector that runs only when the host calls `__collect()`, which
the wrapper does between calls once memory has grown by 64 MB. The
`incremental` runtime collects during calls and pays a write barrier on
every store of an object reference: switching halved the decoder's time
per instruction on abcdump.abc and as3pb (67.5 → 37.0 and 61.6 → 30.0
ns) and took loading and verifying every Tamarin ABC from 9.8 to 5.5 s.
The `stub` runtime, which never frees, was no faster. Neither were the
optimizer's `converge` and `noAssert`, nor `uncheckedBehavior: "always"`;
releases used the last anyway, and a checked build ran the tests with
every access checked instead.

## Inputs

- **as3pb** ([33TU/as3pb](https://github.com/33TU/as3pb), MIT): a
  protobuf runtime for AS3, whose benchmark encodes and decodes through
  `ByteArray` and domain memory, so its bytecode covers bit operations,
  `lookupswitch`, `int`/`uint` coercions and the `li*`/`si*` opcodes in
  hot loops. Build it with `-compiler.float=false` (`AS3_FLOAT=false`),
  so that the same SWF runs in Flash Player and the non-float avmshell.
- **abcdump.abc**: avmplus' `utils/abcdump.as`, compiled by the oracle
  into `tests/conformance/out/` on every conformance run; MPL-2.0
  derived, so regenerated rather than committed.
