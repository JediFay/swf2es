# AGENTS.md

Instructions for coding agents working on swf2es. Humans may find them
useful too; the design itself is in [docs/architecture.md](docs/architecture.md),
and the specs and implementations to consult are in
[docs/references.md](docs/references.md).

## What this is

swf2es plays SWF files in the browser and compiles their ActionScript
bytecode to JavaScript. One compiler (`packages/codegen`, Zig →
`codegen.wasm`) runs both as the browser JIT and as the AOT compiler, and
must give **identical output** in both modes.

## Commands

```sh
git submodule update --init   # oracle/avmplus (Tamarin tests), tests/programs/as3pb and
                              # com-lz4-as3 (program tests), and
                              # vendor/minimp3, vendor/zlib, vendor/lzma-sdk, vendor/libtess2, vendor/jxrlib
                              # and vendor/wuffs (C compiled into packages/native's wasm)
pnpm install
pnpm exec playwright-core install --no-shell chromium   # the tests' browser: the Chrome for
                 # Testing build the root's exact playwright-core pins (Playwright's own Chromium
                 # build on Linux arm64), into Playwright's browser cache (~/.cache/ms-playwright,
                 # ~/Library/Caches/ms-playwright on macOS, %LOCALAPPDATA%\ms-playwright on
                 # Windows); pnpm install does not fetch it, a bump of playwright-core moves it;
                 # firefox and webkit install the same way, for a later runner across engines
pnpm build       # the pinned Zig → codegen.wasm (Zig downloaded once), then tsc -b for all
                 # packages, then the browser build
pnpm check       # Biome format + lint; `pnpm format` applies fixes
pnpm typecheck   # tests/ and oracle/ (.ts run directly by node)
pnpm test        # unit, conformance, library, program, fuzz, golden, player, web, site, packaging
                 # and desktop tests (needs podman or docker, and the pinned Chrome for Testing;
                 # leave SWF2ES_CHROME unset: it names another browser, warned about unless it is
                 # Chrome of the pinned version, as the references and draw counts are that build's;
                 # the desktop's are skipped without Electron's binary)
pnpm test:checked # the same with the player's shortcuts and the renderer's spans checked
                  # against full walks, and the compiler's tests on its 0xAA build
pnpm dlx knip                 # unused files, exports and dependencies (knip.json); before
                              # removing anything, see "Code generated code calls" below
pnpm determinism              # each module the same however it is compiled, and each method
                              # compiled alone its entry in the module (after the runners)
pnpm oracle path/to/file.as   # print avmshell's output for a file (oracle:abcdump its dump)
                              # what ASC, gcc and abcdump made is kept for every checkout in
                              # ~/.cache/swf2es/oracle ($XDG_CACHE_HOME; SWF2ES_ORACLE_CACHE
                              # names another directory)
pnpm oracle:pull              # pull the oracle's pinned container image
pnpm oracle:cases             # the unit tests' hand-built ABCs vs avmshell
pnpm tamarin [prefix...]      # Tamarin acceptance tests vs baseline.json (about 10 minutes
                              # uncached; SWF2ES_ORACLE_JOBS sets parallelism, default 10)
pnpm tamarin --update-baseline [prefix...]   # after an oracle or harness change
pnpm tamarin:swf2es [--update-baseline | --relax] [prefix...]   # the same tests in swf2es, vs
                              # swf2es-baseline.json (compiles them itself, without avmshell)
node oracle/flash.ts file.swf [frames] [capture...] [low|medium|high|best]
                              # what Flash traces and draws, with AIR's adl (not in CI); adl and
                              # amxmlc are SWF2ES_ADL and SWF2ES_AMXMLC, else, on Linux with podman
                              # or docker, the AIR SDK's in swf2es's container (oracle/containers/,
                              # built on first use: accept the licences at its prompt or with
                              # SWF2ES_FLASH_ACCEPT_LICENSES=yes), else an AIR SDK's on PATH;
                              # a run's first line says which adl. The oracles below take it so too
pnpm flash:build [adl|fp32|fp11|wine...]   # build the Flash runtimes' images again (adl by
                              # default; oracle/containers/README.md: licences, GPU, sizes);
                              # node oracle/containers.ts run adl <adl|amxmlc> [args...] runs
                              # one, --prune removes images of older sources
node oracle/projector.ts <fp32|fp32-debug|fp11|fp11-debug> file.swf [--timeout s]
                              [--capture sec:file.png] [--vnc port]   # Flash Player's projector
                              # in a container: a debug one's traces on stdout, 124 on timeout
node oracle/flash.ts --root file.swf [frames, 2 at least]   # what it traces run as the
                              # application's content, at its own version: traces only, AS3 only
node tests/player/run.ts [--shard i/n] [case...]   # the player's cases in Chrome vs Flash's
                              # frames (--shard: every n-th from the i-th, as CI splits them)
node tests/player/run.ts --update [case...]  # draw the player's references in Flash
                              # (SWF2ES_FLASH_FRESH=1: not from oracle/out/flash's cache)
node tests/player/run.ts --drawer cpu|check|auto [--all | case...] [--threads N]
                              # CPU_CASES vs Flash, CHECK_CASES on both drawers (check-floors.json)
                              # or the WebGL view's opt-in choice. --all skips only known gaps.
                              # --threads N gives the CPU's draws N extra threads for their bands
node tests/player/auto-drawer.ts     # automatic choice, GPU readbacks, CPU uploads and fallback
node tests/player/shared-draws.ts    # a shared view after GPU uploads released its sources
node tests/player/node.ts [case...] [--threads N]   # the player's traces and stage PNGs in node
                              # vs Flash's, CPU draws only. Listed gaps must still fail as listed.
                              # Images that differ go to tests/player/out/node/ (pnpm test).
node tests/player/corpus/fetch-ruffle.ts     # Ruffle's test corpus, for the two below
pnpm corpus [--update-baseline] [--diff [--dump]] [prefix...]   # the player on the corpus's avm1, avm2,
                              # timeline, import_assets and mixed_avm tests vs corpus/baseline.json (Chrome; about 5 minutes; CI's
                              # corpus job); a regression shows where it parts from Flash, --diff does so
                              # for every failing test, --dump with its whole trace; --distance ranks the
                              # failing tests by the lines they differ on, nearest to passing first
node tests/player/corpus/check-references.ts [prefix...]   # the corpus's expected outputs vs Flash
node tests/context3d/oracle.ts [--update] [--<fixture>]   # a Stage3D probe's trace in AIR vs its
                              # reference (tests/context3d/README.md); in a container it needs
                              # SWF2ES_FLASH_GPU=/dev/dri/renderD<n>, an Intel or AMD GPU's
                              # render node (ls -l /dev/dri/by-path), as on the CPU some differ
node tests/fuzz/abc.ts [cases, 2000] [seed, 1]   # malformed ABCs: codegen never traps, its modules
                              # parse, JIT equals AOT (SWF2ES_CHECKED=1 on the 0xAA build)
node tests/fuzz/avm1.ts [cases, 2000] [seed, 1]   # malformed AVM1 action blocks: the decoder
                              # and flow never trap, and decode a block the same after others
                              # (SWF2ES_CHECKED=1 on the 0xAA build)
node tests/fuzz/compress.ts [cases, 2000] [seed, 1]   # malformed CWS, ZWS, zlib and LZMA: the
                              # decoders never trap, refuse with CompressedDataError, and a
                              # SWF that decodes has its prefix
node tests/fuzz/pbj.ts [cases, 2000] [seed, 1]   # malformed Pixel Bender bytecode: readPbj
                              # refuses it as adl does or reads it, and the interpreter runs
                              # whatever it reads
node tests/fuzz/atf.ts [cases, 2000] [seed, 1]   # malformed ATF textures: their reading and
                              # JPEG XR and LZMA decoding never trap nor throw but AtfError, and
                              # each level decoded is its size
node tests/fuzz/image.ts [cases, 2000] [seed, 1]   # malformed PNGs, JPEGs and GIFs: Wuffs'
                              # decoders never trap nor throw, refuse with null, decode the same
                              # bytes alike, and a valid image decodes right after
node tests/fuzz/tessellate.ts [cases, 2000] [seed, 1]   # native fills match independent point
                              # coverage under both winding rules, including crossing contours
node tests/fuzz/raster.ts [cases, 2000] [seed, 1]   # the raster kernel's triangles: meshes cover
                              # each sample once, as the top-left rule read a sample at a time,
                              # flat fills blend as whole numbers, halved as their samples halved
                              # here, the same shaded sample by sample; malformed draws never trap
node tests/fuzz/displace.ts [cases, 2000] [seed, 1]   # BitmapData's displacement map in native:
                              # random filters, rects and maps give the JS reference's pixels bit
                              # for bit or are refused, and params of random words never trap
node tests/fuzz/domains.ts [steps, 3000] [seed, 1]   # drops, evictions, revivals and rebuilds of
                              # application domains change no module against a reference
node tests/fuzz/recovery.ts [seeds, 20] [first seed, 1] [steps, 300]   # panics injected into
                              # the compiler: createCodegen recovers to the domain an instance without
                              # them has, or loses it by design (COMPACT=1 TRANSIENT=1: with rebuilds)
node tests/fuzz/stepped.ts [seeds, 3] [first seed, 1] [steps, 200]   # stepped revivals of
                              # nested chains driven as the player drives them: liveness and modules as
                              # a compiler that never compacts, and no move refused
node tests/fuzz/saved.ts [cases, 2000] [seed, 1]   # malformed saved domains: refused, or rebuilt
                              # and then used, never a panic
node tests/player/spans-fuzz.ts [seeds, 60] [first seed, 1] [frames, 40]   # random changes to a
                              # tree of containers and shapes in Chrome: the renderer's spans,
                              # checked on odd seeds, draw each frame as a view that takes none
SWF2ES_FUZZ_STEPS=50000 SWF2ES_FUZZ_SEED=14 node --test tests/unit/player/playerglobal/flash/display/BitmapData.test.ts
                              # BitmapData's natives and filters fed odd numbers longer, or from
                              # another seed, than pnpm test's 2000 steps from 1; a failure names
                              # the two to reproduce it, SWF2ES_FUZZ_LOG=1 prints each step
node tests/player/leak.ts [--loads N] [--snapshots DIR] [--gpu] [mode...]   # load SWFs over and over in
                              # Chrome, unloaded or, as a game's gear, dropped (dropped, shared,
                              # churn), or bitmaps shown at the display's resolution dropped
                              # (bitmaps), or rooms of bitmaps drawn into on the GPU left for others
                              # (rooms: no framebuffer may hold a deleted texture); the heap after a
                              # full collection must stay bounded, and codegen's memory must not
                              # grow (part of pnpm test)
node tests/player/leak-node.ts [weak|vectors|kept...]   # the same headless in node: weak frame
                              # listeners' objects, SWFs naming Vectors, and what each SWF loaded
                              # into one kept domain adds (part of pnpm test)
node packages/cli/dist/main.js compile file.swf [-o dir] [--lib x.abc ...] [--emit-libraries] [--air]
                              [--api latest|root|<SWF version>]   # AOT: the player's modules for the
                              # SWF, their logs and a manifest (by default against the libraries the
                              # player ships, at the latest API version; `compile` may be left out)
node packages/cli/dist/main.js run file.abc [more.abc ...] [--lib x.abc ...] [--api <SWF version>]
                              # avmshell in node: the ABCs after builtin and shell_toplevel (the
                              # command's own by default), their output on stdout, avmshell's exit
                              # status; --api runs them at a SWF version's API version, as -api
node packages/cli/dist/main.js types file.swf [-o file.ts] [--air] [--name prefix]   # TypeScript
                              # declarations of a SWF's or an ABC's classes over the player's libraries'
node packages/cli/dist/main.js help [command]   # the commands, or one's options
node tests/packages/run.ts    # the packages as npm gets them: packed by pnpm, their tarballs' licences,
                              # notices, READMEs and files checked, installed offline into an empty
                              # project, every export imported, the command run, the browser build
                              # installed alone with no dependencies (part of pnpm test)
node tools/notices.ts [--update]   # each package's LICENSE, LICENSE.third-party and `license`, which
                              # a unit test holds to what its files' headers say came from elsewhere
node tools/avmplus-libraries.ts [--update]   # avmplus' builtin.abc and shell_toplevel.abc embedded
                              # in @swf2es/runtime and @swf2es/cli, from the submodule (after a bump)
node tools/as3-types.ts [--update]   # the TypeScript declarations of builtin's, playerglobal's and
                              # AIR's classes, for natives' Runtime.prop (docs/architecture/runtime.md);
                              # pnpm as3:playerglobal, as3:air and avmplus-libraries --update run it
node tools/version.ts <version>   # every published package at that version (docs/releasing.md)
node tools/publish.ts [--dry-run] # pack and publish the packages to npm in dependency order, passing
                              # by versions npm has; release.yml runs it on a tag v<version> on main
node tests/player/module-cache.ts   # the IndexedDB module cache in Chrome (part of pnpm test)
node tests/player/precompiled.ts    # AOT modules played in Chrome, imported under a policy
                              # without 'unsafe-eval' too (part of pnpm test)
node tests/player/resize.ts         # filters inside filters drawn while the renderer is resized
                              # in Chrome (part of pnpm test)
node tests/player/halved-draws.ts [--gpu]   # draws into bitmaps at 2 and 4 samples a side halved
                              # exactly, a half up, and the same after other draws as alone, whatever
                              # pooled textures they land in (part of pnpm test)
node tests/player/redraw.ts         # a drawing cleared and drawn again every frame keeps one
                              # frame's geometries, not one for each frame (part of pnpm test)
node tests/player/device-text-scale.ts [--write DIR]   # device text on a stage shown at 0.9 to 2
                              # canvas pixels a stage pixel as sharp as the browser draws it, and
                              # not rasterized again each frame of a resize (part of pnpm test)
node tests/player/display-bitmaps.ts [--write DIR]   # bitmaps shown at the display's
                              # resolution (bitmapResolution: "display") against the same art as
                              # vectors at 2.7 and 1.8, their textures' scales, and every pixel
                              # scripts read back the same as at Flash's (part of pnpm test);
                              # --write-bench FILE writes a scene for bench.ts --swf instead
node tests/player/draw-counts.ts [--update] [--gpu] [--runs N] [case...]   # GL draw calls,
                              # sub-draws, binds and uniform calls a frame in Chrome vs
                              # draw-counts.json, which may only go down (part of pnpm test)
node tests/player/shared-draws.ts   # switch to CPU draws after WebGL releases geometry and
                              # texture pixels, then back, including GPU writes (part of pnpm test)
node tests/player/context-loss.ts   # a WebGL context lost and given back mid-play draws the same
                              # in Chrome (part of pnpm test)
node tests/player/raster-kernel.ts [--gpu] [cases, 4000]   # the raster kernel against the WebGL
                              # backend's snapshot in Chrome: on SwiftShader its samples byte for
                              # byte, and its halved pixels too (part of pnpm test)
node tests/player/raster-textures.ts [--gpu] [cases, 3000]   # its textured fills the same way:
                              # bitmap fills nearest and smoothed, clamped, repeated and mirrored,
                              # of one colour and at the stage's pixel, byte for byte, by hand
                              # and through the CPU backend (part of pnpm test)
node tests/player/raster-gradients.ts [--gpu] [cases, 3000]   # and its gradients: ramps from
                              # records and of bytes, on lines and of their own, linear and radial
                              # about focal points, padded, reflected and repeated, byte for byte,
                              # each entry read the GPU's (part of pnpm test)
node tests/player/raster-masks.ts [--gpu] [cases, 3000]   # and its masks: masks within masks to
                              # the 255 a stencil counts and past it, of every paint, overlapping,
                              # of nothing, clipped by the target, scroll rectangles' unit quads,
                              # and commands no planner writes, byte for byte, by hand and through
                              # the CPU backend (part of pnpm test)
node tests/player/raster-blends.ts [--gpu] [cases, 1500]   # and its layers: every blend mode and
                              # alpha masks, nested, masked, colour-transformed, drawn straight,
                              # halved and held, across the target's sides and bands, through the
                              # CPU backend byte for byte, each formula mutated (part of pnpm test)
node tests/player/blended-draws.ts [cases, 1300] [seed, 1] [--gpu]   # BitmapData.draw's blend modes
                              # composited on the GPU against the CPU's (bitmap/composite.ts), byte
                              # for byte, each formula mutated; which the automatic drawer leaves
                              # there (part of pnpm test)
node tests/player/repeated-draws.ts [cases, 200] [seed, 1]   # one object drawn into a bitmap again
                              # and again from pixels kept, as drawn anew, in every blend mode; which
                              # stamps the automatic drawer keeps so (part of pnpm test)
node tests/player/raster-filters.ts [--gpu] [cases, 600]   # and its filtered layers: random chains
                              # of every filter it runs, held and nested, against the GPU's: one
                              # filter's within the checking drawer's bounds, chains' measured
                              # and reported (part of pnpm test);
                              # --bench [--runs N] times filtered draws, CPU against GPU, by size
node tests/player/raster-glyphs.ts [--gpu] [cases, 600]   # advanced text against the glyph
                              # program, turned, reflected, grid fitted and as a stencil, at 1,
                              # 2 and 4 samples a side before and after halving (part of pnpm test)
node tests/player/pixel-bender.ts [--gpu]   # Pixel Bender kernels as GLSL in Chrome against the CPU
                              # interpreter on random images (part of pnpm test)
node tests/player/native-images.ts [--update]   # the images node decodes with Wuffs
                              # (@swf2es/native/image) against what Chrome's decoders give, and
                              # tests/unit/native-image/digests.json (part of pnpm test)
node tests/player/radial-place.ts [--gpu]   # radial gradients' places as the fill program finds
                              # them in Chrome against the CPU's radialPlace (part of pnpm test)
node tests/web/run.ts               # @swf2es/web's element, replaceFlash and ExternalInterface in
                              # Chrome (part of pnpm test)
node packages/swf2es/build.ts       # the browser build, swf2es: @swf2es/web bundled by Rspack into
                              # packages/swf2es/dist/ for a CDN (the last step of pnpm build)
node tests/web/cdn.ts               # that folder served as a CDN serves it, from another origin, and
                              # pages that load it by one <script> tag under a CSP: AS3, AVM1 and
                              # Flash Workers on an isolated page in Chrome (part of pnpm test)
pnpm --filter @swf2es/desktop fetch-electron   # Electron's binary, once; pnpm install skips it
pnpm --filter @swf2es/desktop start [--trace] [file.swf]   # the desktop app (apps/desktop), which
                              # npm has as @swf2es/desktop (npx @swf2es/desktop file.swf);
                              # --trace prints the SWF's trace() to the terminal,
                              # --ignore-certificate-errors[=host,...] leaves HTTPS unverified,
                              # --allow-socket=host:port[,...] opens those sockets unasked
pnpm --filter @swf2es/site build   # the site (apps/site: Astro + Starlight; home, player at
                              # play/, the guide from docs/guide.md at docs/, licences) into
                              # apps/site/dist/site/, as GitHub Pages serves it (after pnpm
                              # build; ASC in the oracle's image)
pnpm dev                      # the same site from Astro's dev server, reloading as its pages
                              # change (after pnpm build; PORT names another port than 4321)
node tests/site/run.ts [--serve]   # the built site in Chrome under SITE_BASE (/ by default;
                              # SITE_BASE=/swf2es/ for a site under a path): the player's
                              # checks, and every page and link of the guide; or served to look
                              # at (part of pnpm test)
node tests/desktop/smoke.ts         # the desktop app in headless Electron: plays, draws, loads, a
                              # socket, a drop (part of pnpm test; skipped without Electron's binary)
node tests/desktop/raster-threads.ts   # its threads for draws into bitmaps (--raster-threads):
                              # none without the switch, started by a movie's first large draw,
                              # ended with it, the pixels as with none (part of pnpm test,
                              # skipped as the smoke test)
node tests/desktop/relay-bench.ts [<checkout A> <checkout B>] [runs] [--burst N] [--busy MS]
                              # the desktop app's sockets and WebSockets relayed in node from servers
                              # sending many small messages: IPC messages, reads, buffers, CPU
node tests/player/raster-bench.ts [--before DIR] [--runs N] [case...]   # CPU bitmap draws in
                              # Chrome, alternating with another built checkout, same pixel hashes
node tests/player/bench.ts --readback N [--drawer gpu|auto|cpu] [--readback-width W] [--gpu]
                              # N edges drawn into a bitmap, its pixels read back each frame
                              # (--readback-cycle RRUU uses R for read, U for display only);
                              # --threads N with auto or cpu, in any scene, adds N Web Workers
node tests/player/bench.ts --blended-draws N [--icons K] [--kept] [--backdrop B --pipelined] --drawer auto [--gpu]
                              # N heavy and K small new objects a frame drawn into bitmaps in add and
                              # read, which the automatic drawer knows by their kind alone
node tests/player/stamp-bench.ts [<checkout> ...] [--gpu] [--counts 10,100,1000] [--modes add] ...
                              # a small object stamped so many times a frame into one bitmap: by size,
                              # mode, place, object kept or new, shown or read, in built checkouts in turn
node tests/player/bench.ts --tiles N [--every K] [--tile-scale S] [--tile-size P] [--drawer gpu|auto|cpu] [--gpu]
                              # a scene of N parts captured in tiles in one frame, each read, as a
                              # page saves a large picture; each capture's tick
node tests/player/bench.ts --small-draws N [--every K] [--at-once | --shown] [--backdrop B] [--pipelined] [--gpu]
                              # N new objects drawn into small bitmaps at once, each read frames later
                              # (or at once, or only shown), over a stage of B gradients drawn each frame
node tests/player/bench.ts --avatar N [--filtered K] --node [--threads 0,1,3,7] [--digest]
                              # the CPU drawer alone with extra threads, checked by pixel hashes
node tests/player/bench.ts --node --stage [--swf file.swf] [--resolution R] [--threads 0,3] [--digest]
                              # CPU stage captures and whole frames timed separately. --digest
                              # checks the raw stage pixels at each thread count, without PNG encoding.
node tests/player/bench.ts [--shapes N] [--frames N] [--town N] [--blends N] [--gpu]   # time the
                              # player on a busy synthetic timeline in Chrome (--town: a busy room's
                              # mix, see docs/renderer.md; --blends: shapes alone in blend modes;
                              # --bitmaps N [--drawn K] [--respawn]: many lossless bitmaps, few drawn);
                              # keep a change only for a gain that repeats;
                              # --write-swf FILE writes its SWF for another player instead
node tests/player/bench.ts --swf file.swf [--frames N] [--resolution R] [--gpu] [--cpu-profile F]
                              # a SWF of one's own played in real time as the web element plays
                              # it: frame times and the frames that overran one of its frames,
                              # each with what the renderer did then (links, first draws, uploads,
                              # filter passes, morphs) and, profiled, where its time went
                              # (--pipelined: only the SWF's own reads wait for the GPU)
node tests/player/bench.ts [scene | --swf file.swf] --census [--gpu] [--json]   # the renderer's
                              # census of each frame: sub-draws by path, fill runs' lengths and what
                              # ended them, repeats instancing would take, blend layers by content
                              # and unchanged, objects walked against changed (docs/renderer.md)
node tests/player/census-check.ts   # the census's counts add up to GL's sub-draws on masks and
                              # blends, with and without multi-draw (part of pnpm test)
node tests/player/bench.ts --deck N [--paint solid|gradient|bitmap] [--ratio-change] [--deck-turn T] [--gpu]
                              # one even-odd fill of N densely crossing contours, which libtess2 is
                              # slow at; --ratio-change tessellates it anew each frame (tess: its time);
                              # --deck-turn 1e-4 brings them within hundredths of a pixel of each other
node tests/player/morph-bench.ts [--morphs N] [--edges N] [--loop N] [--phases] [--unique] [--gpu]
                              # animated morphs: frame time and cache work; --loop 0 visits fresh
                              # ratios, --allocs samples allocation, --counts counts native calls
node tests/player/growing-bench.ts [<checkout>...] [--shape circles,trail...] [--as stage,mask]
                              [--at 0,500,2000] [--frames N] [--runs N] [--gpu]   # a drawing that a
                              # script adds a piece to on every frame, on the stage or as a mask:
                              # frame times from the first piece and once it holds thousands
node tests/player/growing-counts.ts [shape...]   # one more piece in a drawing of 2,000: contours
                              # tessellated, lines stroked and bytes sent to GL, held to small
                              # numbers (part of pnpm test)
node tools/abc-surface/main.ts file.abc [--classes | --json]   # an ABC's classes, traits and
                              # signatures; how many methods are native and how many AS3
node tools/abc-surface/as3.ts lib.abc out-dir [package...] [--names dir]   # AS3 skeletons of
                              # an ABC's public API, parameter names from sources such as Ruffle's
pnpm as3                      # the AS3 libraries under as3/, compiled by ASC 1 in the oracle's
                              # image: as3:playerglobal, the player's playerglobal held to Flash
                              # Player's API and into playerglobal-library.ts; as3:air, the AIR
                              # library into air-library.ts
pnpm as3:format               # format them and the tests' scripts with Apache Royale's asformat,
                              # in its default style (SWF2ES_ASFORMAT names its script if it is not
                              # on the PATH); tools/as3-format.ts names what it leaves as written
SWF2ES_PLAYERGLOBAL=adobe ... # the unit, player, web and corpus tests on Flash Player's
                              # playerglobal in place of the player's own (tests/player/libraries.ts)
node packages/codegen/zig/build.ts [--update | --verify]   # the compiler, as pnpm build builds
                              # it (docs/zig-codegen.md); --update runs its inline tests (zig build
                              # test in packages/codegen/zig), builds with fresh caches and writes
                              # zig/digests.json, --verify fails where they differ (CI's codegen job)
node packages/codegen/zig/build.ts --names   # dist-test/codegen-names.wasm, by the pinned Zig:
                              # the compiler with the name section, so that a trap's stack names
                              # its functions
node packages/codegen/zig/build.ts --oracle  # dist-test/testing-nofree.wasm: the test build that
                              # never gives back what domains free, which a build that reuses freed
                              # memory must give the output of
node tests/golden/run.ts [--abcs] [--update]   # the generated code's digests (libraries, the unit
                              # tests' ABCs, conformance cases with and without line maps, as3pb, AVM1
                              # blocks) against tests/golden/digests.json; --abcs builds the ABCs ASC
                              # makes (kept in tests/golden/abcs/) again, as after a new case
node tests/parity/run.ts [--reference <ref>] [--deep] [--seed N] [--cases N] [suite...]   # old against new: a build of <ref>
                              # (zig-parity-3 by default: the end of the idiomatic pass; zig-parity-2 is
                              # after #1227's deliberate fix, zig-last-parity the last binary checked
                              # against AssemblyScript's).
                              # The reference is built once by this tree's pinned Zig into
                              # ~/.cache/swf2es/parity/; it and this tree's (built first where its sources
                              # moved) fed the same calls on 57 suites (libraries, tests' ABCs, Ruffle's
                              # corpus, the oracle's ABCs, mutated and fuzzed inputs, keys, lifetimes,
                              # random exports), byte for byte, and the 0xAA build against this tree's;
                              # every change to the compiler meant to keep its output runs it (not in CI).
                              # pnpm build first; all 57 run only with the corpus fetched (fetch-ruffle.ts)
                              # and the oracle's cache filled (by pnpm tamarin and pnpm test's conformance
                              # runs); SWF2ES_LOCAL_SWFS adds
                              # local SWFs, paths separated by ":" (";" on Windows), reported by number.
                              # The 12 fuzz-* suites (tests/parity/fuzz/) generate their cases: rejected
                              # links, bodies, handlers, floats, traits' names, links, the oracle's IR,
                              # parsing, owners, saved domains, compactions the policy finds due (in place
                              # and moves, with revivals after) and AVM1; their standard size adds about
                              # four and a half minutes; --deep adds the reviews' exhaustive parts, for
                              # changes to arenas, saving and loading, and compaction (about eight); --seed N (1)
                              # and --cases N (each suite's random cases) change them.
                              # Cases seeded from the oracle's cache follow what it holds, so their counts
                              # differ between hosts; a suite with none of its cache's or corpus's seeds
                              # says PARTIAL. A throw from this tree's builds fails the run, even one all
                              # three share, unless it is running out of memory. Where the reference
                              # can, the test builds' rebuild policy is pinned (domainPinPolicy), so
                              # that a compaction follows the weights, not memory's layout
node tests/bench/codegen-compile.ts [--reference <ref>] [--runs N]   # compile time of a build of
                              # <ref> against this tree's, interleaved, a warm-up pass each, N even
                              # (8): the libraries, the conformance cases, AVM1 blocks,
                              # SWF2ES_LOCAL_SWFS's SWFs and a rebuild; and both codegen.wasm's sizes
pnpm --filter @swf2es/native build:wasm   # rebuild packages/native's wasm (compress, mp3, image, and
                              # render: bitmap, tessellate, lines) with the pinned Zig, after the zig tests;
                              # pnpm build only checks their inputs' digests
pnpm bench [file.abc...]      # time the ABC parser, the decoder and the verifier
node tests/bench/untyped/run.ts [<dir A> <dir B>] [runs]   # untyped property access through the
                              # runtime's lookup, output vs avmshell; two ab.ts snapshots interleaved
node tests/bench/native-collections/run.ts [<dir A> <dir B>] [runs]   # the natives that walk Arrays
                              # and Vectors (map, filter, sort, conversion), as the one above
node tests/bench/bitmap-draws.ts <checkout A> <checkout B> [cases] [seed] [--big]   # random
                              # BitmapData draws and copies in two built checkouts, every pixel compared
node tests/bench/filters.ts [<checkout A> <checkout B>] [runs] [--calls N] [--size N] [case...]
                              # applyFilter's glows and drop shadows on a half-transparent bitmap
                              # in node, two checkouts interleaved, whether their pixels are equal
node tests/bench/enumeration/run.ts [<dir A> <dir B>] [runs]   # for-in and for each over Arrays,
                              # Vectors, Objects and Dictionaries, as the two above
node tests/bench/avm1-names.ts [<checkout A> <checkout B>] [runs]   # AVM1 names on clips of many
                              # children: the pointer moved over a thousand clips, each asked for
                              # onPress and the rest, and a script's member reads, two checkouts
node --expose-gc tests/bench/codegen-session.ts [--loads N] [--checkout DIR] [--cache] [--grows]
                              [--testing [--report]]
                              # codegen's memory over a long session played by the player in node:
                              # a large main SWF loading items into its domain, most of them again,
                              # and maps into children; memory, live and dead weight, what recovery
                              # holds, rebuilds and which exports grew memory, a window of loads at
                              # a time, and each compaction's pause and its longest call; --testing
                              # on the test build: pauses split into saving, parsing, linking,
                              # verifying and replaying, and what each table and dead ABCs take
                              # (testing/measure.zig), --report the whole report at the end
node tests/bench/codegen-strings.ts <before.wasm> <after.wasm> [pairs]   # AVM2 module emission
                              # in two builds of the Zig compiler, interleaved pairs, loading,
                              # linking and checking the text outside the timer
node tests/bench/typed/run.ts [<dir A> <dir B>] [runs]   # new of classes and calls the compiler
                              # binds (class-typed parameters given subclasses, interfaces, null),
                              # as the ones above
node tests/bench/hooks/run.ts [--runs N] [--before DIR]   # a method called in a loop from AS3
                              # while another of its class is hooked from the page, against none
                              # hooked, and the hooked one's own calls by a page hook and by the
                              # runtime's alone, then removed, with another class's untyped calls
                              # and method closures read and made; DIR, a built checkout, in turn
                              # with this one (one without hooks runs the same phases unhooked)
node tests/bench/avm1-hooks.ts [runs, 7] [--before DIR]   # AVM1 calls, `new` and members while
                              # another function of the same object is hooked from the page, against
                              # none hooked and the hook removed, and the hooked one's own calls;
                              # DIR, a built checkout, runs the unhooked case in turn
node tests/bench/vector/run.ts [<dir A> <dir B>] [runs]   # indexed reads, writes, push and pop on
                              # Vectors of int, Number, String, Object and a class, and on Arrays,
                              # as the ones above
node tests/bench/primitives/run.ts [<dir A> <dir B>] [runs]   # the methods of String, int and
                              # Number on values typed as them (charCodeAt, charAt, indexOf,
                              # substring, toString, toFixed), as the ones above
node tests/bench/bytearray/run.ts [<dir A> <dir B>] [runs]   # ByteArray's fixed-size reads and writes
                              # and copies between buffers on values typed ByteArray (each method,
                              # vertices, varints, growth, appends, an overriding subclass)
node tests/bench/players.ts [--runs N] [--ruffle DIR] [--only swf2es,ruffle,flash] [--drawer gpu|cpu|auto] [bench...]
                              # the enumeration and dictionary benchmarks as SWFs, timed in swf2es
                              # and Ruffle's web build (DIR, or SWF2ES_RUFFLE) in Chrome and in adl
                              # -nodebug
node tests/bench/players.ts --only swf2es,flash vector   # indexed reads, writes, push and pop on
                              # Vectors of int, Number, String, Object and a class, and on Arrays
node tests/bench/random.ts [runs] [calls]   # Flash's generator against JavaScript's Math.random
                              # in node, directly and through AS3's native (players.ts random: in Chrome)
node tests/bench/players.ts avm1   # AVM1: loops, members, calls, scopes, clips made and removed,
                              # onEnterFrame on 2,000 clips (docs/benchmarks.md, "AVM1 against Flash")
node tests/bench/players.ts avm2   # AS3: the avmshell benchmarks above, display objects, ENTER_FRAME
                              # on many Sprites, as3pb and LZ4 by Crossbridge ("AVM2 against Flash")
```

Run `pnpm check`, `pnpm build`, `pnpm typecheck` and `pnpm test` before
calling a change done; CI runs the same steps, and `pnpm corpus` in a job
of its own.

## Rules that must hold

- **Codegen is pure.** No DOM or node APIs, no clock, no randomness, and a
  method's output never depends on what was compiled before it.
  `codegen.wasm` may import only `env.abort`; a unit test enforces this.
- **Package boundaries.** `native` and `context3d` depend on nothing, `format` on `native`,
  `render` on `context3d` (and `native`, in `render/cpu` alone), `codegen` and `runtime` on
  `format`, `cli` on `format`, `codegen`, `runtime` and `player` (its libraries alone),
  `player` on `format`, `codegen`, `runtime`, `context3d`, `native` and `render`,
  `player-hosts` on `codegen` and `player`, `web` on `codegen`, `format`, `player`,
  `player-hosts` and `context3d` (its WebGL backend, imported dynamically alone), and
  `swf2es`, the browser build, on `codegen`, `player-hosts` and `web`, which it bundles.
  `codegen` never imports the runtime implementation. `native`, `format`, `codegen`,
  `runtime`, `context3d`'s and `render`'s cores, and `render/cpu` load no DOM or node types.
  Apps (`apps/*`) may use any package; no package may use an app.
  `tests/unit/boundaries.test.ts` checks this; change the table there only
  together with docs/architecture/overview.md.
- **The Tamarin baseline is avmshell's behaviour**, failures included:
  swf2es must reproduce what avmshell prints, not what a test expects.
  Update `tests/tamarin/baseline.json` only when the oracle or the harness
  changes, never to make swf2es pass. A test whose avmshell result follows
  the current date or time is relaxed (`--relax`: its counts and output set
  to null, so they are not compared) rather than updated.
  `tests/player/corpus/baseline.json` is the player's own standing on
  Ruffle's corpus, failures included:
  a change may not lower a test's standing, and one that raises it
  updates the baseline with `--update-baseline`.
- **avmshell is the reference.** For AS3 semantics, the expected result is
  what avmshell prints, not what JavaScript or the spec suggests. Add a case
  under `tests/conformance/cases/` for any semantic you implement. For the
  player's API (`flash.*`, AVM1's globals, drawing), Flash is the reference:
  what it traces and draws under AIR's adl (`oracle/flash.ts`), where
  avmshell, which has no player, may differ.
- **The generated code moves only on purpose.** `tests/golden/digests.json`
  holds the digests of what the compiler makes of the libraries, the unit
  tests' ABCs, the conformance cases and AVM1 blocks. A change that means
  to move the generated code updates it (`node tests/golden/run.ts
  --update`) in the same commit; any other change leaves it as it is.
- **Code generated code calls is not dead.** Compiled modules reach the
  runtime by name: the emitters in `packages/codegen/zig/src` write runtime
  helpers' and Runtime members' names as strings, natives are bound by name
  from ABC metadata, and AVM1's helpers by the AVM1 emitter. No tool sees
  those callers, so before removing or renaming anything in
  `packages/runtime` or the player's natives, grep the emitters and the
  native tables for it, and run conformance, Tamarin, programs, libraries
  and the corpus.
- **Never edit `oracle/avmplus`.** It is a submodule (MPL-2.0). Patches go to
  the swf2es/avmplus fork. Code translated from avmplus stays in files of
  its own that carry the MPL-2.0 header; nothing from avmplus goes into an
  Apache-2.0 file, so the MPL's file-level copyleft never reaches the rest.
- **Only redistributable SWFs** go into the repository.

## Code style

- TypeScript everywhere, including tests and scripts (`.ts`, not `.mjs`).
  Files node runs directly must use erasable syntax only: no enums,
  namespaces or parameter properties; `import type` for types; `.ts`
  extensions on relative imports.
- Biome formats and lints (2 spaces, double quotes, semicolons, 100
  columns). Braces are required on every `if`, `else` and loop.
- A chain of `if`/`else if` that only compares one value with constants is
  a `switch` (cases that share a body stack their labels); keep `if`s where
  any branch tests something else.
- Separate logical steps inside a function with a blank line (after guard
  clauses, around loops, before the final `return`). Biome cannot enforce
  this, so keep it by hand.
- Comments explain why, not what. Keep them short, and leave out comments
  that only restate a name, a type or the obvious.
- Prefer no new dependencies; ask before adding one.

### Zig (`packages/codegen/zig`)

- Zig 0.17.0, pinned (`tools/zig.ts`), and the ReleaseSafe build shipped:
  every index, cast and overflow checked, a failed check a panic
  (`src/panic.zig`), from which `createCodegen` recovers in a new instance
  (docs/zig-codegen.md, section 7). Never turn safety off for a file or a
  function to win time; measure, and fix the hot path instead.
- Group files by bytecode, then by compiler stage (`avm2/abc/`, `avm2/link/`,
  `avm2/ir/`, `avm2/emit/`), not by kind: no `utils/`. A helper lives next to
  its only user; what AVM1 and AVM2 come to share lives beside `avm2/`.
- Indices are `u32`, not `usize`, so that a native build reads the tables
  as the wasm does. Wrapping arithmetic that the output depends on is
  written as such (`+%`, `*%`); anything else that overflows is a bug.
- Memory is arenas (`src/memory.zig`): one a call, given back as the next
  call starts, and one a domain (`Box`, `src/compile.zig`). Allocate a
  call's scratch from the call's arena and what outlives the call from the
  domain's; nothing is freed one by one.
- Running out of memory is `error.OutOfMemory` up to the export, which
  leaves the domain as it was (`Change`, `src/avm2/link/domain.zig`) and
  sets `codegenError()`. A row of the domain written in place is written
  inside a Change, so that a rollback writes it back; the test builds check
  this.
- Each area names its errors: `pub const Error = Rejected ||
  Allocator.Error` and the like, merged with `||`, every signature an
  explicit `Error!T` with the area's Error or a named subset of it (such
  as `Rejected!T` where memory is not allocated), never a set written
  inline, and a failure `return` of the error where it is found. avmplus'
  VerifyError number goes in a `Diagnostics` the caller passes
  (`src/avm2/abc/errors.zig`), as Zig's errors carry no payload. Where
  the semantics keep going (a method that fails to verify still gets its
  throwing stub), the failure is recorded, not unwound. The areas not yet
  converted keep their sticky error fields until their pass.
- An index that comes from the input needs an explicit comparison that
  rejects it with avmplus' error (`src/avm2/abc/constants.zig`), so that
  rejections match avmshell; a panic on malformed input is a bug, found by
  the fuzzers.
- In per-instruction code (the decoder, the verifier, the emitters' walks),
  prefer helpers that return a bool to ones that return an optional or a
  union, unless a measurement says otherwise: LLVM may pass an optional
  through memory in wasm, which costs a load and a larger frame at every
  call (`ir.opcodeIs` against `ir.opcode`). Tiny accessors on those paths
  are `inline fn` (`Binding.index`, `TypeRef.index`, `TypeId.index`): LLVM
  may put one out of line once it has enough callers, which cost the
  verifier 1–2% in the compile bench. Iterators (`struct` with `pub fn
  next(self: *It) ?T`) are welcome off those paths; on them, keep one only
  where the compile bench stays level (`TraitsTable.findFrom`, which every
  early-bound name goes through, stays a hand loop: walking `bases()` there
  cost conformance 1–1.7%).
- Each file's tests are at its end, run natively by `zig build test`
  (`node packages/codegen/zig/build.ts --update` runs them). The 0xAA
  build (`dist-test/testing-poison.wasm`) fills freed and rolled-back
  memory, and must give the same output.
- `AS QUIRK, KEPT AS IS` marks behaviour copied from the AssemblyScript
  compiler this one replaced, which the generated code depends on; it
  changes only with the golden digests. Comments that name
  `assembly/...` mean that compiler's files, at the tag `zig-last-parity`.
- Only digests of the wasm are checked in (`packages/codegen/zig/digests.json`);
  `node packages/codegen/zig/build.ts --update` after a change to the Zig
  sources writes them, and CI builds the wasm again and compares.

## Git

- Work on `dev`; `main` receives merges from `dev`.
- One logical change per commit, with a message that explains why.
- No `Co-Authored-By` or other attribution trailers in commit messages.
