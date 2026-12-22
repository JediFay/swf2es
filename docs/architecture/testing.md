# Testing against oracles

- **avmshell** (avmplus/Tamarin shell) for AS3 semantics: the output of the
  compiled test must match avmshell's `trace()` output exactly. The Tamarin
  acceptance suite supplies thousands of cases. A conformance case whose
  first lines hold `// avmshell: <args>` runs in avmshell with them, and
  in swf2es at the API version its `-api` names: `api-versions-air.as`
  runs in AIR's series of API versions, `api-versions-all.as` and
  `api-versions-swf12.as` at the versions of Flash Player roots of SWF 9
  and SWF 12. `pnpm determinism` and `tests/fuzz/abc.ts` compile at SWF_31,
  SWF_12 and VM_ALLVERSIONS.
  The oracle's avmshell is a 32-bit x86 build, whose C++ double arithmetic
  may run in the x87's extended precision. Where that shows, swf2es follows
  IEEE doubles and the cases avoid it: `Number.toString(radix)` of a value
  above 2^53 writes digits that are neither exact nor a double's, and in
  its JIT a multiplication past 2^53 comes out exact, as as3pb's wire
  checksum shows (`tests/programs` compares all but that line).
  `tests/programs` also builds C, LZ4's from the com-lz4-as3 submodule
  with a driver of its own (`tests/programs/lz4`), with the image's
  Crossbridge, and runs it as avmshell's projector and its ABC in
  swf2es. That avmshell has Crossbridge's ShellPosix, which swf2es's
  shell has not, so its start, which then goes as in a player, is left
  out of the comparison.
  for-in and for each visit an object's dynamic properties in the order
  they were added; avmplus visits them in its hashtable's, which for names
  that are not indexes follows their interned strings' addresses, so the
  cases do not depend on it.
- **Flash, as AIR's `adl` runs it**, for what the player draws and traces
  (`oracle/flash.ts`, `oracle/flash/Harness.as`). The harness is an AIR
  application that loads each SWF with a `Loader`, in a hidden window of
  the SWF's size, and sends back the frames asked for, drawn with
  `BitmapData.drawWithQuality` at the SWF's stage quality, and its traces.
  Frame 1 is the one its `INIT` follows and frame k the one after k - 1
  `EXIT_FRAME`s, a frame later for AVM1, whose movie in a `Loader` shows
  its frame 2 a frame late; adl prints an AVM1 movie's first frame's
  traces only with its second's, so a corpus test or case of one frame is
  run for two. A frame's load completions (`INIT`,
  `COMPLETE`) follow its `EXIT_FRAME`, so what their listeners change
  shows in the next frame's capture (the `loads-init` case captures frame
  3 for its unload at frame 2's `INIT`). A SWF's clips taken off the
  display list play on in Flash until collected, so a case that leaves
  one is recorded last, or its traces would reach the next case's. A SWF the harness runs is loaded content, and
  Flash constructs that before it is the `Loader`'s child: its document
  class finds `stage` null in its constructor, where a main movie's finds
  the stage, as the player's does. A case whose trace depends on that
  waits for the player's own `Loader`, to run as loaded content too.
  Flash runs a SWF and everything it loads at its root SWF's API version,
  so every SWF the harness loads runs at the harness's, whatever its own
  header says: SWF 51, AIR_20_0 in adl and SWF_31 in Flash Player's
  series. The player plays each case at it (`HARNESS_SWF_VERSION`,
  Scripting's `apiVersion`), which is the player's default, the latest.
  A case marked `root` runs as the application's content instead
  (`FlashJob.root`, `node oracle/flash.ts --root file.swf [frames]`), at
  its own SWF version, and the player plays it at the version it takes
  from the SWF's header (Scripting's `apiVersion: "root"`):
  `versioned-isplaying`, a SWF 12 class with its own `isPlaying`, which
  the harness refuses with VerifyError #1053; `versioned-loaded`, that
  class in a SWF 30 loaded by a SWF 12 root, which runs it at the root's
  (loaded by a later root, adl stops at its VerifyError with the dialog); `versioned-worker`, whose
  worker adl runs at the latest, not at its root's. adl runs a root in AIR's series of versions and
  the page in Flash Player's, which differ for SWF 9 and 10 and for AIR's
  own names: a case there is `air` too. With no harness around it,
  `oracle/flash/Swf2esOracleRoot.as`'s ABC, put first in its SWF, marks
  its traces and quits after its frames: such a case is traced only, of
  an AS3 SWF, and runs two frames at least, as the helper's end of the
  first frame comes before the EXIT_FRAME listeners the SWF adds in it
  (`run.ts` and `runFlash` refuse others, the latter for that job alone).
  An error it leaves uncaught before its first frame ends stops it with
  AIR's dialog, and it comes back incomplete, not run again; a root job
  times out a while after its last output. adl is not in CI (it runs the Windows AIR
  runtime under Wine), so what the player's tests compare against is drawn
  once and committed (`tests/player/references`, `node tests/player/run.ts
  --update`); CI needs only Chrome, and that Chrome is pinned: the
  Chrome for Testing build that the root's exact `playwright-core`
  devDependency names (on Linux arm64, Playwright's own Chromium build),
  with every codec branded Chrome has, which `pnpm exec playwright-core
  install --no-shell chromium` puts in Playwright's browser cache
  (`~/.cache/ms-playwright` on Linux, `~/Library/Caches/ms-playwright` on
  macOS, `%LOCALAPPDATA%\ms-playwright` on Windows;
  `PLAYWRIGHT_BROWSERS_PATH` moves it). It is the full build, not the
  headless shell, as the tests run `--headless=new` and the bench's
  `--gpu` path. `tests/player/chrome.ts` finds it by Playwright's
  `chromium.executablePath()` and launches it through its own
  DevTools-protocol driver, not Playwright's, printing its version once a
  run. A Chrome update, or SwiftShader's in it, moves what the cases draw,
  so it comes only with a bump of playwright-core, the references and
  draw counts checked again. Another Chromium draws other pixels (one
  that adds noise to canvases against fingerprinting failed over a
  hundred cases), and so may Chrome of another version: none on the PATH
  stands in for a missing build, `SWF2ES_CHROME` is best left unset, and a
  browser it names is warned about unless it is Google Chrome of the
  pinned version. CI caches the build by playwright-core's version.
  Firefox and WebKit install the same way (`pnpm exec playwright-core
  install firefox webkit`), for a later runner across engines. The
  oracles take adl and amxmlc from `SWF2ES_ADL` and `SWF2ES_AMXMLC`, else, on Linux
  with podman or docker, from swf2es's own container
  (`oracle/containers.ts`, its image built from `oracle/containers/`),
  else from an AIR SDK on PATH (`oracle/air-tools.ts`), and say which adl
  as they start. The image is built on first use, which asks for the
  runtimes' licences to be accepted (or takes
  `SWF2ES_FLASH_ACCEPT_LICENSES=yes`), in the foreground before any adl
  the oracle spawns. The container,
  the AIR SDK 51.5.1.1 under Wine 11.0 on Xvfb, gives what a desktop's adl
  gives, byte for byte, but for device text, which follows the X session
  (a desktop's Xft settings move a pixel by 1 here and there); results are
  cached without regard to which adl drew them. Stage3D in a container
  draws on the CPU, where some of `tests/context3d`'s probes differ from
  their references, drawn on a GPU: `SWF2ES_FLASH_GPU=/dev/dri/renderD<n>`
  gives the container an Intel or AMD GPU's render node to draw on. The
  context3d oracles that capture adl's window from the host's display
  (composition, viewport and stage layout) take no container for adl:
  `SWF2ES_ADL`'s, or an AIR SDK's on PATH; their amxmlc may still come from the
  container.
  [Ruffle's test corpus](https://github.com/ruffle-rs/ruffle/tree/master/tests/tests/swfs)
  supplies thousands of SWFs with Flash Player's traces, and some with its
  frames (`tests/player/corpus/fetch-ruffle.ts` fetches it, uncommitted). Flash
  under adl traces what their `output.txt` holds (`timeline/`: all 15 that
  finish; `visual/`: 104 of 107). The expected frames are not all Flash's,
  some are Ruffle's own, and Flash under adl draws 42 of the 101 in
  `visual/` within their tolerance or a pixel's anti-aliasing of it, so
  the oracle decides, not the corpus's PNGs (`tests/player/corpus/check-references.ts`).
- **Ruffle's corpus, as a baseline for the player** (`pnpm corpus`,
  `tests/player/corpus/run.ts`): the player plays each `avm1/`, `avm2/`,
  `timeline/`, `import_assets/` and `mixed_avm/` test that has Flash's
  `output.txt` for the frames its `test.toml` names, in Chrome as the
  player's tests run, and its trace is
  compared to Flash's line by line. The page runs the runtime as the
  debugger player, since Ruffle recorded its traces with one and adl is
  one: an uncaught error's line carries its text, "Error #1010: A term is
  undefined and has no properties.", where the release player's and
  avmshell's has the number alone. And it plays as Flash Player's debug
  projector logs (`debugLog`): AVM1 writes its warnings among the traces
  ("Warning: Uncaught exception, …" where a throw nothing caught ends a
  block, Avm1Options' `warnings`), and an AS3 error nothing caught is
  written into the trace as its text, the run playing on as Flash's does;
  the stack Flash writes after it is not, the player's having no files and
  lines. An error of the player's own, a JavaScript one, still ends the run. Flash recorded each test as its own
  root, so the player plays each at its root's API version (`apiVersion:
  "root"`), not at the player's default, the latest. `baseline.json`
  records each test's standing, as `tests/tamarin/swf2es-baseline.json` records swf2es's on
  Tamarin: the lines matched before the first difference, of how many,
  and what stopped the player, if anything. A change may not lower a
  standing, and one that raises it updates the baseline with
  `--update-baseline`; a test whose standing varies from run to run is
  set to null and not compared. The traces are compared, and the `.sol`
  files of the SharedObjects a test names (`[shared_objects]`), byte for
  byte after its run, as its scripts flushed them, a difference its error:
  the references come from a Flash Player stopped after the test's frames,
  not closed, which would also write what a script changed after its last
  flush (`avm1/amf0_serde_suite` deletes properties after it flushes). Each
  test's SharedObjects
  start empty, in memory, apart from every other test's; the tests Ruffle
  plays twice (`avm1/shared_object` and the others its
  `tests/tests/shared_object/mod.rs` lists, with no `test.toml`) are
  played twice, a frame each, the second run finding what the first flushed,
  their trace the two runs' one after the other (`output1.txt`, then
  `output2.txt`), and the file the first wrote compared. Flash Player 32
  writes those files byte for byte in UTC, the zone a date's offset is
  written in, so these tests play in UTC. The frames
  Flash drew are the oracle's matter (above), and a test needing audio,
  video or a default font is ignored, as the collector marks it. A test's
  `input.json`, the mouse, keys and text Ruffle's runner plays into it, is
  played as Ruffle plays it (`tests/player/replay.ts`): after each frame,
  the events up to the next `Wait`. A key's press sends its events and
  moves focus with Tab, and only the recorded text and editing keys edit
  a field, as Ruffle's input keeps them apart; a press is a first click
  unless its `index` counts it as a second, as Ruffle's runner has it.
  A test that gives its window (`viewport_dimensions`) recorded its
  positions in it, the stage shown whole and centred: they are scaled
  back to the stage's, and an AVM1 movie told the window's pixels to a
  stage pixel, which `_xmouse` is measured in.
  Flash's harness plays no input, so `check-references.ts` leaves these
  tests out.
  A test that does not finish in its time is a timeout, a standing of its
  own. The corpus is fetched, not committed: CI's `corpus` job, beside
  the test jobs on every pull request and every push to main or dev,
  plays it checked (`SWF2ES_CHECKED=1`, below), fetches it at
  `RUFFLE_COMMIT`, caches it by that commit, and fails on a lowered
  standing, naming the test, its standing before and after, and where its
  trace parts from Flash's. It is what says, in order of what real SWFs
  hit first, what the player lacks.

The AS3 half of a player test is an `.as` file beside its case, compiled
in the oracle's container by ASC against `builtin.abc` and
`playerglobal.abc` (which stays in the image, not the repository), and
placed in the
SWF the test builds as a `DoABC` with a `SymbolClass`. Flash's trace of
the SWF is recorded by `--update` beside its frames, and the player's
must match it line for line, as the conformance cases must match
avmshell's.

Node checks the same traces and stage captures without a browser or GPU.
`tests/player/node.ts` builds cases as `run.ts` does (`jobs.ts`) and
plays them as the page does (`play.ts`). The CPU drawer draws into
bitmaps and captures the requested stages. Both runners compare PNGs
with `frameMismatch`, using the same Flash references and tolerances.
Node writes differences under `out/node/<case>/`. `UNSUPPORTED` names
the individual captures that must report an unsupported command. A
resource refusal always fails. The cases whose
traces need what node lacks are in `NOT_IN_NODE`. Four read device
glyphs that need a canvas, and one waits for the audio host to report
the end of a sound. These run too. When one starts passing it must
come off the list.

In Chrome the stage stays on WebGL. `run.ts --drawer` sets the test
page's `?drawer` for `BitmapData.draw` of display objects.

- `cpu` runs `CPU_CASES` against the Flash references. Any draw
  the CPU omits or refuses fails the case.
- `check` runs `CHECK_CASES`, every case that draws display objects
  into bitmaps. `check-drawer.ts` takes both snapshots before changing
  the destination, so a draw that samples its own store sees the same
  source. The GPU's result is kept. The comparison on SwiftShader is
  byte for byte outside filtered rectangles, with
  [measured limits](../cpu-raster.md#5-correctness) inside them.
  Every mismatch is reported. The first three mismatches of at most
  262,144 pixels each also write both snapshots and a diff to
  `out/<case>/draw-<n>.*`. Unsupported draws are counted separately.
  Each case has a minimum number of comparisons in `check-floors.json`
  that can only go up (`--update-floors`).
- `auto` exercises the view's automatic choice. With
  `SWF2ES_CHECKED=1`, every selected CPU draw is checked against WebGL.
  `auto-drawer.ts` exercises readbacks, uploads, the budget, fallback
  and context loss. `shared-draws.ts` draws on the CPU after the GPU
  has released source arrays.

All three modes run under `pnpm test`. Use `--all` for every case
except known gaps. In CPU mode only `CPU_CASES` must have no omitted
draws. Every run, including the default GPU shards, checks that
membership of `CHECK_CASES` agrees with whether a case drew into a
bitmap.

CI (`.github/workflows/ci.yml`) runs `pnpm check`, the typecheck and the
native binaries' rebuild in a job of its own, the compiler's (its Zig
modules built again and held to their digests, and the generated code held
to `tests/golden/digests.json`) in another, and `pnpm test` and `pnpm
test:checked` split into parts side by side: the player's cases in
thirds (`run.ts --shard i/n`), its other checks, the compiler's packages
with `pnpm determinism` and the Tamarin subset after them, and the pages
and fuzzers. A test package that no part runs fails the lint job, so a
new one cannot drop out of CI unnoticed. The corpus is a job beside
them (above). The full Tamarin suite runs nightly (`tamarin.yml`), and
the desktop app's builds and the site's publishing have workflows of
their own.

## Proving the player's shortcuts

The player skips work it can show is idle: a round of frame scripts walks
only where a script may be due, a tick advances only the clips whose
advance does something, and a still pointer's pick keeps the bounds of
what has not moved. Each such shortcut has a check that does the full
work beside it and throws where the two differ, on in the checked build
(`SWF2ES_CHECKED`):

- `Scripting.checkRounds` walks every round of frame scripts in full and
  compares the queue with the pruned one, and runs the full queue to find
  a left-out clip that comes to mark a frame;
- the same flag has the advance walk (`display/advance.ts`) list every
  clip, compare its pruned list with that, and throw if a left-out clip
  advances before a late mark;
- `Scripting.checkPicks` makes a full pick, without kept bounds, beside
  each pick that used them, and picks at a frame end that would have
  skipped it;
- `RenderView.checkSpans` walks each object whose span of the scene list
  the frame took from the frame before, and compares the two entry for
  entry and row for row ([renderer.md](../renderer.md#spans)).
  `tests/player/spans-fuzz.ts` feeds it seeded random changes (moves,
  shapes drawn anew, added and removed, objects moved to other parents and
  places, visibility, colour, masks, bitmap caches, blends, BitmapData
  draws, the view's scale and viewport) and compares each frame with a
  view that takes no span, checked and unchecked; `pnpm test` runs 60
  seeds of 40 frames, and its arguments run more.

Unit tests are checked only when `tests/unit/checked.ts` is loaded, as
`tests/unit`'s test script and `pnpm test:checked` do; `SWF2ES_CHECKED=1
node --test file.test.ts` alone does not turn the checks on, so run one
file checked with `SWF2ES_CHECKED=1 node --import ./tests/unit/checked.ts
--test file.test.ts`. In Chrome, `SWF2ES_CHECKED=1` has the player cases
and the corpus open their page with `?checked`.

A check that never fails proves nothing, so a new shortcut comes with
mutation checks: drop one mark or invalidation on purpose, and a unit
test, or the checked build, must catch it. Marks that no test can catch
should be redundant by construction, and the pull request says why.

Two habits keep long runs from taking the machine down:

- **Compare display objects with `equal` from `tests/unit/same.ts`,**
  never `assert.equal`, `strictEqual` or `deepEqual`: node's assertion
  error prints both values in full, and a display object reaches its
  whole tree, bitmaps included, so one failed comparison has used tens
  of gigabytes.
- **Cap a long local run's memory with a cgroup** (`systemd-run --user
  --scope -p MemoryMax=8G -p MemorySwapMax=0 ...`), not `ulimit -v`: a
  virtual memory limit breaks WebAssembly, which reserves far more
  address space than it uses.

## Fuzzing the compiler

The JIT compiles whatever bytes a SWF holds, so codegen must reject any
malformed ABC with a VerifyError, never trap. `tests/fuzz/abc.ts` mutates
seed ABCs (the unit tests' hand-built ones and the conformance cases) a
few bytes at a time, mostly toward the end, where the method bodies are,
and checks that the compiler does not trap, that a module it accepts
imports as an ES module, and that each of its methods compiled alone is its
entry in the module. A seeded generator makes a run repeat; a failing case
is written to `tests/fuzz/out/failures/`. `pnpm test` runs a short round,
on the test build, whose every access is checked as the release build's
is, and `pnpm test:checked` the same on the build that fills freed and
rolled-back memory with 0xAA, which catches output that reads memory it
no longer owns.

`tests/fuzz/avm1.ts` does the same for AVM1's decoder and flow
(`codegen/zig/src/avm1/`): action blocks generated from the actions'
grammar, nested bodies and branches among them, and shapes at the edges
(bodies that jump back before their own start, long `WaitForFrame` chains,
deep nesting, blocks that read the same bytes from many offsets), mutated
a few bytes at a time or cut short. A block must decode without a trap, no
region may hold an action in two of its blocks, and a block must decode
the same again after others. The flow refuses a block whose regions would
hold more than 2M actions or whose decoding would read more than eight
bytes per byte of it (and a megabyte besides), so a crafted block costs
time in proportion to its size.

`tests/fuzz/pbj.ts` does it for Pixel Bender's bytecode, which a script
hands `Shader` as any bytes: kernels built of operations whose register
kinds and sizes adl takes, branches and matrices among them, mutated or
cut short or garbage alone. `readPbj` must refuse each with PbjError
(2004 or 2030) or read it, the same twice, and the interpreter must run
whatever it reads over a few pixels, any parameters and images, writing
only its output.

`tests/fuzz/domains.ts` gives two instances the same ABCs, child domains
and findings in a seeded random order, and lets one of them also drop,
evict, revive (in place, or by a new instance's load, as a stepped revival
is made) and rebuild domains; every module, entry, method compiled
alone and resolved slot type of a live ABC must come out of both the same.
Besides the conformance cases, it loads classes made to collide, and
again and again has a domain resolve a type its ancestor then defines
anew, the order a rebuild must not change.

`tests/fuzz/stepped.ts` drives a compiler large enough for revivals to
move as the player does: it asks for revivals of nested chains
`stepped`, asks again after each part of a move with the chain's bytes
as they are then, and evicts, drops, adds, compiles and panics
meanwhile, now and then finishing a revival at once; a reference that
never compacts revives in place as each revival lands. Every domain's
liveness and every live ABC's module must be the reference's, and no
move may be refused.
