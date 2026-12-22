# The demo site

`apps/site` is the static site published by `.github/workflows/pages.yml`
from `main` to https://swf2es.dev/: a player for the SWFs
people open, the guide, and how compatible swf2es is. Astro builds it, Starlight frames each page
(header, search, sidebar, light and dark themes), and a static host is all
it needs. Its pages, under the base path:

- `/` — the home page: what swf2es is, the way to the player and the
  guide, how it works, and its compatibility and benchmark figures, worked
  out from the repository as the site builds. The benchmark figures come from
  the "AVM2 against Flash" and "AVM1 against Flash" tables of
  [benchmarks.md](../benchmarks.md) (`benchmarks.ts`): Flash is the
  comparison, and Ruffle's time a third, muted bar on Flash's and swf2es'
  scale, cut where it runs past it. A time the docs bracket keeps its bar
  and has an asterisk, which a line below explains. The pointer on a row
  brings up how many times as fast swf2es is as each. What the page says of the runs is read
  there too: the "Medians of" paragraph, which names Ruffle's version, a
  release or a nightly's date, in its first sentence or a later one, and
  the sentence "Ruffle's bracketed figures are not comparable: in
  <benchmark> it …; in <benchmark> its …", which must explain each total
  or AVM1 section with a bracket and no other. The paragraph "Timed but not
  among these totals: …" goes into the footnote whole. Ratios are rounded
  down, so that none reads better than the medians. The build fails where
  these do not read so. Its first section plays the
  Bounce demo when asked, by the browser build the player uses, over the function of
  `demos/Bounce.as` that draws each ball, read from the file as it builds. A link with `?swf=`, which
  the player took when it was the home page, goes on to `play/` with its
  query. A SWF dropped or chosen on its close is kept in the browser's
  IndexedDB and opened by the player page at `play/?open=dropped`
  (`src/handoff.ts`), which takes it from there: a `File` cannot travel in
  a URL, and it never leaves the browser.
- `/play/` — the player: one `<swf2es-player>`, the panels a person trying
  a SWF wants around it, and the demos. It plays from the browser build,
  `packages/swf2es/dist/` as a CDN serves it, copied to `player/`: the page
  imports `@swf2es/web`'s API from `player/swf2es.js`, which finds its
  chunks, `codegen.wasm` and `worker.js` beside itself. Its own scripts
  (`src/`) are bundled by Rspack (`bundle.ts`) from what `tsc` wrote into
  `app/main.js`, `@swf2es/web` left out for that URL, with Stage3D's backend
  in `app/stage3d.js`, loaded when Stage3D is enabled. The adjacent Sharp Bitmaps
  switch selects display resolution for vector art drawn into bitmaps. Both
  switches start off, and changing either restarts the current SWF.
  Smooth Animation (2×) also starts off and can be toggled during playback.
  A first visit loads
  some 17 files, two levels deep, where the packages' own modules under an
  import map were over 900, ten levels deep, in waves of round trips that
  Pages' CDN also answered with 429 when they came too fast. The page
  preloads `player/swf2es.js` beside `app/main.js`. Until the SWF's first
  frame a loading state covers the stage: the player's code, then the
  SWF's download, with its percentage where the server gives its length,
  then its start, while the status line says each step. A page script or
  browser build that fails to load or run says so there instead
  (`play.astro`'s classic script, which listens until `main.ts` says it
  runs, and only to the site's own `app/`, `player/` and `player/chunks/`
  scripts); without JavaScript, the stage and the status line say the
  player needs it. The service worker asks the server again for the page
  and every file that keeps its name across deploys (`app/`, `player/`, but
  not `player/chunks/`, named by content), where Pages answers 304, so one
  deploy's `swf2es.js` never asks for a chunk another removed; offline, it
  falls back on what the browser's cache has.
- `/docs/` — the guide, made from `docs/guide.md` as it builds, so the
  repository keeps one copy: `guide.ts` is a content loader that makes
  each `##` section a page, the guide's introduction at the top of the
  first, and `/docs/` redirects there. It reads
  the Markdown as GitHub does (fences by their character and length,
  headings numbered when repeated), sends links to the repository's other
  files to GitHub at the site's commit, and links to a heading to the page
  that has it. The sidebar links Architecture to `docs/architecture.md` on
  GitHub.
- `/compatibility/` — how much of ActionScript and Flash Player swf2es
  runs as Flash does, every figure worked out as the site builds by
  `compatibility.ts`, from what the repository's tests keep, so a deploy
  from `main` is as current as its baselines:
  - ActionScript 3: `tests/tamarin/swf2es-baseline.json` against
    avmshell's `baseline.json`, by the rules of `tests/tamarin/score.ts`,
    which `swf2es.ts` scores its runs with, by suite, with the tests left
    out said;
  - Ruffle's corpus: `tests/player/corpus/baseline.json`, tests passed
    (`standing.ts`, as `run.ts` counts them) and lines matched by area, and what stops the most, by the groups of
    `unimplemented-natives.json` the natives in their errors fall in;
  - the `flash.*` API: the player's playerglobal, read from
    `playerglobal-library.ts` with `tools/abc-surface/read.ts`. Its
    surface is Flash Player's (`pnpm as3:playerglobal` checks it), so no
    file of Adobe's is needed: a member counts as implemented unless it is
    a native `unimplemented-natives.json` lists, which
    `natives-coverage.test.ts` keeps to exactly the natives the player
    does not register, Stage3D's counted as a host that gives Stage3D
    installs them (`installContext3D`). AIR's own API is left out, by its API versions
    (`tools/playerglobal-air.ts` marks the AIR-only classes Flash's
    playerglobal leaves unmarked) and the list's `air` group;
  - the player's features, by hand, with counts from the same list.

  Reading and scoring all three takes about 25 ms, so every build does it
  afresh; `tests/unit/site/compatibility.test.ts` checks the scoring.
- `/notices/` — the licences, below. `notices.html`, their old address,
  sends its links on.

The base path is `SITE_BASE`, by default `/`, as Pages serves it on the
site's own domain. Its origin is `SITE_ORIGIN`, by default `https://swf2es.dev`;
with the base it makes the site's address, which `llms.txt` and the canonical links give whole.
`facts.ts` reads them once, with what the pages show of the build (its
commit, the avmplus commit, the files under each licence),
and the pages take them, and the compatibility page's figures, through
virtual modules (`astro/site.ts`), as Astro bundles them away from
`facts.ts`'s own URL.

`build.ts` stages what the player loads in Astro's public directory
(`dist/public/`): the browser build (builtin.abc and playerglobal inside
it), the page's bundled script, the demos, the licence texts and the
service worker. Then it runs Astro, which writes
the pages, with Pagefind's index for the search, into
`apps/site/dist/site/`, the folder Pages publishes.

- **A SWF** comes from a file the browser reads, never uploaded; from a
  URL the page fetches, which works only where the server allows another
  origin (CORS); from `?swf=`; or from a demo. What the page names by a
  relative URL resolves against the site's root, which `app/main.js` finds
  from its own URL, wherever the page is. The page reads a SWF's bytes
  itself, for the header it shows, and gives them to the element with
  `base` set to the URL they came from, so the SWF's own loads resolve as
  if the element had fetched it. Its `allowscriptaccess` is `never`: a
  stranger's SWF does not script the page.
- **Keys** pressed in the player are the SWF's: Starlight's search opens
  on Ctrl or Cmd+K from the window, and the stage stops that key on its
  way there.
- **Isolation**: GitHub Pages sends no headers of a site's choosing, so a
  service worker at the site's root (`src/service-worker.ts`, registered by
  `isolation.ts`) adds COOP and COEP to the site's own responses, for
  every page, and the player's first visit loads it again once it serves
  it ([workers.md](../workers.md)). At most two automatic replacements
  allow one interrupted bootstrap to recover. Persistent worker bypass
  reaches the unisolated player instead of a reload loop. A temporary
  `__swf2es_isolation` query parameter carries the retry count across the
  browser's isolation boundary; success or fallback removes it, preserving
  the caller's other parameters and fragment. Bypass reloads reuse the site's
  active registration, avoiding registration jobs that can stall under CPU
  throttling.
- **The console** shows what the element sends to the browser's console,
  trace on `console.log` and uncaught errors on `console.error`, which
  the page wraps. **The stats** count the frames the player's `advance`
  plays, wrapped on the instance, the main thread's time per animation
  frame, and Chromium's JS heap.
- **Report a problem** opens a new issue filled in with the build, the
  browser, the renderer, the SWF's header and the last errors: never the
  SWF, nor a local file's name.
- **No sockets**: a static site has no WebSocket relay. Compiled modules
  are kept in IndexedDB (`cache`, on by default).
- **The demos** are built from the repository's sources as the site is:
  `demos/Bounce.as` compiled by ASC in the oracle's image, an AVM1 SWF
  whose actions `tests/avm1-script.ts` writes, and the player benchmark's
  crowd. The workflow pulls the oracle's image for the first.
- **Licences**: `notices/` gives builtin.abc's MPL-2.0 and lists the
  files translated from avmplus and taken from Ruffle, found by their
  headers as the site builds, with the licences of minimp3, libtess2, lyon,
  zlib, the LZMA SDK and jxrlib.

`tests/site/run.ts`, part of `pnpm test`, builds the site and checks it in
Chrome under `SITE_BASE`, `/` by default (`SITE_BASE=/swf2es/` checks it under
a path, as GitHub Pages serves a site without a domain of its own): the
player's checks, the old addresses, and that every page of the guide renders
and every link within the site leads somewhere, and that the compatibility
page shows figures above zero and links only to files the repository has.
`--serve` serves it to look at.
