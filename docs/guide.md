# Using swf2es

swf2es plays SWF files in the browser and on the desktop, compiling their
ActionScript to JavaScript as they load.

## Overview

Choose a starting point for playing a SWF, adding one to a website, or
using the developer tools.

### Play a SWF

Use the [web player](https://swf2es.dev/play/) to try a SWF in your browser. The
[desktop player](#play-a-swf-on-the-desktop) opens local SWFs and hosted
URLs in a window, and also plays AIR applications.

### Put a SWF on your website

[Load swf2es from a CDN](#from-a-cdn) for a page without a build step, or
[embed a SWF](#embed-a-swf-in-a-page) with the web package in your own
project. To update a page that already embeds Flash, use
[the Flash tag replacement](#replace-the-flash-tags-on-an-existing-page).

[Player options](#the-element-and-its-options) control playback and how
the SWF interacts with your page. The integration guides cover
[controlling clips from JavaScript](#scripting-a-movie),
[ExternalInterface](#externalinterface), [sockets and files](#sockets-and-files),
[workers](#workers), and [Content-Security-Policy](#webassembly-and-csp).

### Use the developer tools

[Compile ahead of time](#compile-ahead-of-time) to prepare a SWF's
ActionScript modules before it loads, including for use in the browser.
You can also [run a SWF headless in Node](#run-a-swf-headless-in-node) or
[generate TypeScript declarations](#declarations-of-a-swfs-classes) for
its ActionScript classes.

Compatibility varies by SWF; the [Compatibility page](https://swf2es.dev/compatibility/)
shows current coverage. The [README](../README.md) has a short introduction, and
[architecture.md](architecture.md) explains how the components fit together.

## Install

```sh
npm install @swf2es/web     # the element, for a page; it brings the rest
npm install -g @swf2es/cli  # the swf2es command, for node
npx @swf2es/desktop         # the desktop app, in Electron
```

The packages are ES modules with no dependencies outside `@swf2es/*`, but
for the desktop app's Electron.
Each package's README says what it is for.

## From a CDN

A page without a bundler loads `swf2es`, the browser build: `@swf2es/web`
and everything it loads, bundled by Rspack into a folder of ES modules
that find one another by relative URL (`packages/swf2es`).

### Add a player

One script defines the element:

```html
<script type="module" src="https://unpkg.com/swf2es@0.1.66"></script>

<swf2es-player src="movie.swf" width="800" height="600"></swf2es-player>
```

### Configure before loading

Import `configure` from the same URL as the browser build so that the page
has one copy. Load a module beside your HTML:

```html title="index.html"
<div id="player"></div>
<script type="module" src="./player.js"></script>
```

Configure the page in `player.js`, then create the player:

```js title="player.js"
import { configure } from "https://unpkg.com/swf2es@0.1.66";

configure({
  cache: { maxBytes: 128 * 1024 * 1024 },
  relativeUrls: "movie",
});

const movie = document.createElement("swf2es-player");
movie.setAttribute("src", "movie.swf");
movie.setAttribute("width", "800");
movie.setAttribute("height", "600");
document.getElementById("player").append(movie);
```

Players with a `src` already in the markup can start as the module loads,
before the script calls `configure`. An element can instead omit `src`
and call `load()` after configuration, as in the
[embedding example](#embed-a-swf-in-a-page). To disable its cache alone,
use `cache="false"` on the element.

See [page-wide configuration](#page-wide-configuration) for more options,
and [Stage3D](#stage3d) to give SWFs a Context3D.

### Replace existing Flash embeds

For a page with Flash `<object>` or `<embed>` tags, use this in
`player.js` instead of creating a player yourself:

```js title="player.js"
import { configure, watchFlash } from "https://unpkg.com/swf2es@0.1.66";

configure({ cache: { maxBytes: 128 * 1024 * 1024 } });

// Replace Flash tags now and as the page adds more.
const stop = watchFlash();
```

Call `stop()` to stop watching for changes. `replaceFlash()` replaces
only the Flash tags already on the page. See
[replacing Flash tags](#replace-the-flash-tags-on-an-existing-page) for
plug-in detection and other options.

### Pin the version

Until 1.0 a minor release may break a page, so pin a version: on unpkg at least
the minor one (`swf2es@0.1` redirects to the newest 0.1 release, whose
files then load together); on jsDelivr the exact one
(`https://cdn.jsdelivr.net/npm/swf2es@0.1.66`), as it serves a range
without redirecting, and the files loaded later would follow the range.
`swf2es.js` defines the element; `codegen.wasm`, the renderer and the
workers' host load with the first player, `worker.js` for a SWF that uses
workers, and Stage3D's code only on a page that configures it, its backend
only once a SWF asks for a context.

### Content-Security-Policy

A page with a Content-Security-Policy allows, in `script-src`, the CDN's
origin, `'wasm-unsafe-eval'` and `'unsafe-eval'`: the player evaluates
the JavaScript it compiles a SWF's ActionScript to, so without
`'unsafe-eval'` only modules compiled ahead of time play, ActionScript 3's
and AVM1's (ActionScript 1 and 2) alike, and only in a player the page
sets up itself, a `Scripting` or an `Avm1` given `precompiledModules`
([below](#compile-ahead-of-time)): the element takes no precompiled
modules. Flash Workers also need `worker-src`
with the CDN's origin and `blob:` ([Workers](#workers)):

```
script-src 'self' https://unpkg.com 'unsafe-eval' 'wasm-unsafe-eval'; worker-src https://unpkg.com blob:
```

This permits the external `player.js` above. Inline scripts need their
own nonce or hash in the policy.

A policy that sets `connect-src` or `default-src` lists the CDN there too,
for `codegen.wasm`. A cross-origin isolated page, which workers sharing
memory need, works with either CDN: both send
`Cross-Origin-Resource-Policy: cross-origin` and CORS headers.

### Host the files yourself

To host it yourself, serve the package's `dist/` folder as it is
(`npm pack swf2es` has it) and load `dist/swf2es.js` from it; serve
`.wasm` as `application/wasm`, and from another origin, with
`Access-Control-Allow-Origin`. In a checkout, `pnpm build` builds the
folder (`packages/swf2es/build.ts`).

## Libraries

A SWF's ActionScript 3 links against `builtin.abc` (avmplus' standard
library, MPL-2.0) and a playerglobal (the `flash.*` classes). swf2es ships
both: `builtinLibrary` in `@swf2es/runtime`, the avmplus submodule's
`oracle/avmplus/generated/builtin.abc` (`tools/avmplus-libraries.ts`
embeds it), and its own playerglobal, `playerglobalLibrary` in
`@swf2es/player`: Flash Player's API, compiled from `as3/playerglobal`
(Ruffle's AS3 and the player's own, see [as3/README.md](../as3/README.md)).
`@swf2es/player` and `@swf2es/player/libraries` export all three
libraries the player loads, `airLibrary` among them, so nothing needs
setting up.

## Embed a SWF in a page

`@swf2es/web` defines `<swf2es-player>` when it loads. It takes the same
main attributes as an `<embed>`. The page calls `configure()` once, before the
first player loads:

### Minimal embed

```html
<swf2es-player id="movie" width="800" height="600"
  flashvars="lang=en" scale="showAll" allowscriptaccess="sameDomain">
</swf2es-player>

<script type="module">
  import { configure } from "@swf2es/web";

  configure({
    // Optional: room for a large game's compiled modules (64 MiB by default).
    cache: { maxBytes: 256 * 1024 * 1024 },
  });

  const movie = document.getElementById("movie");
  movie.addEventListener("error", (e) => console.error(e.detail.error));
  await movie.load("movie.swf"); // resolves once the SWF plays
</script>
```

### Serve the modules

The packages are ES modules, so serve them with a bundler or an import map
for `@swf2es/*` (`tests/player/serve.ts` has one), the renderer's
`@swf2es/player/scene`, `@swf2es/render/cpu`, `@swf2es/render/webgl`, `@swf2es/render/ramps`
and `@swf2es/context3d/device` among them.

### Compiled module cache

The element keeps the modules it compiles from a SWF's ActionScript 3, and
from the libraries it links against, in the page's IndexedDB (a database
named `swf2es-modules`), so that the next visit reads them rather than
compiling them again: in headless Chrome a SWF that only traces loaded in
156 ms rather than 184 on a repeat visit, as3pb in 185 rather than 254, and
a large application's module took 250 ms to compile against 10 to read.
They are written once the page is idle, and take at most 64 MiB,
the least recently used going first; `cache: { maxBytes }` sets another
limit. A browser that keeps nothing for the page just means no cache, and
the SWF compiles as on a first visit: a private window, Safari clearing the
storage of a site not visited for days, third-party storage blocked for a
page in another site's frame, or a database that fails or is slow to open.
`cache: false` keeps none, for a site whose storage or consent policy needs
that. A page whose players are in its markup, as one that loads the
browser build from a CDN, may start them before any of its scripts could
configure them, so `cache="false"` on an element does the same for that
player alone: it neither reads nor writes the cache, and opens no
database on its account, while the page's other players share theirs.
The attribute is read when a movie loads. Only `"false"` means anything:
`cache="true"` does not turn the cache back on where `configure` set it
off.

### Custom ActionScript libraries

`configure({ libraries: { builtin, playerglobal } })` takes URLs of
other ABCs to load in place of the shipped ones, each optional: a page
that would rather play on Flash Player's own playerglobal gives its URL.

## The element and its options

Use HTML attributes for one player and `configure()` for page-wide
settings. Set configuration before the first SWF loads.

### Page-wide configuration

```js
import { configure } from "@swf2es/web";

configure({
  cache: { maxBytes: 128 * 1024 * 1024 },
  relativeUrls: "movie",
  apiVersion: "root",
  bitmapResolution: "display",
  allowCapture: false,
});
```

Defaults are 64 MiB of module cache, page-relative asset URLs, the latest
API version, stage-resolution bitmaps and browser consent for capture.

Call `configure()` before loading. Later calls replace the supplied fields;
already-loaded compiler and library URLs stay in use. Element attributes
can override page defaults, but cannot re-enable caching or capture
disabled by the page.

See the [full interface](#configuration-reference) and
[CDN setup](#configure-before-loading).

### Element attributes

```html
<swf2es-player src="movie.swf" width="800" height="600"
  quality="high" scale="showAll" bgcolor="#202028"
  flashvars="lang=en" allowscriptaccess="sameDomain">
</swf2es-player>
```

| Attribute | Purpose |
| --- | --- |
| `src` | The SWF's URL; `load()` can also take its bytes. |
| `width`, `height` | The element's size, in pixels or CSS lengths. |
| `scale` | `showAll`, `noBorder`, `exactFit` or `noScale`. |
| `salign` | Align the stage with `T`, `B`, `L`, `R` or their combinations. |
| `quality` | `low`, `medium`, `high` or `best`. |
| `bgcolor` | Override the stage's background colour. |
| `wmode` | `transparent` lets the page show through the stage. |
| `flashvars` | URL-encoded name/value pairs passed to the SWF. |
| `allowscriptaccess` | `sameDomain`, `always` or `never` for [ExternalInterface](#externalinterface) and fscommand. |
| `preloadas3` | `true` prepares [scripting](#scripting-a-movie) for an AS3 timeline with no code of its own. |
| `preloadavm1` | `true` prepares [scripting](#scripting-a-movie) for an AS1 or AS2 timeline with no code of its own. |
| `allownetworking` | `all`, `internal` or `none` for networking and page access. |
| `base`, `relativeurls` | Where the SWF's relative asset URLs resolve. |
| `cache` | `false` disables the module cache for this element. |
| `loadingscreen` | `false` hides the [loading screen](#loading-screen) for this element, `true` shows it. |

Capture, audio, fullscreen, API-version and worker attributes are
described below and in [Worker settings](#workers).

### Camera and microphone

The browser asks for permission when a SWF uses a device. Capture needs
HTTPS or localhost; an iframe must allow `camera` and/or `microphone`.
Before consent, devices appear with labels such as `Camera`, `Camera 2`
and `Microphone`. The real labels appear when the browser provides them.

```html
<swf2es-player src="movie.swf" allowcapture="false"></swf2es-player>
```

`configure({ allowCapture: false })` refuses capture for new loads.
Changing `allowcapture` to `false` also stops active capture; reload before
enabling it again. Replacing or destroying a player stops its devices,
including permission requests that finish later.

### Relative asset URLs

Asset URLs resolve against the page by default. `base="."` uses the
SWF's directory; other `base` values resolve against the page. To use
each SWF's URL as its base:

```js
configure({ relativeUrls: "movie" });
```

An element can set `relativeurls="movie"` instead. These settings apply
when a movie loads. For Flash tags replaced by `replaceFlash()`, use
`configure()` to set `relativeUrls`.

### API version

Choose which Flash API classes and members a SWF can see:

- `"latest"` — the default; exposes all implemented APIs.
- `"root"` — uses the root SWF's version for it and its loaded SWFs, as
  Flash did. AIR applications and workers stay at the latest version.
- A number — uses that SWF version, such as `12`.

```html
<swf2es-player src="movie.swf" apiversion="root"></swf2es-player>
```

For all players, use `configure({ apiVersion: "root" })`. The setting is
read at load time. Precompiled modules must use the same API version
([AOT options](#compile-ahead-of-time)).

### Smooth animation (experimental)

In the [web player](https://swf2es.dev/play/), switch **Smooth Animation (2×)**
on or off below the stage without restarting the movie. In an embed, use
`configure` to change the same setting.

```js
configure({ interpolate: true });
```

By default the player draws each move at the position the SWF gives it.
With smoothing on, the player can draw a small 2D move twice, halfway
and then at its destination. A 24 fps SWF can show 48 positions a second
and a 30 fps SWF can show 60. The SWF's scripts, timeline and hit tests
keep their usual timing. The picture can trail a hit test by half a frame
(about 21 ms at 24 fps), and the extra draws cost rendering time.

The player follows changes to `stage.frameRate`. It suspends smoothing
above 30 fps and resumes it at 30 fps or below. It skips extra draws
when the display is too slow or Stage3D is active. It does not create
new artwork. It can smooth small turns and changes in scale as well as
movement across the stage. A jump over 64 stage pixels, a turn over 30°,
a scale change by a factor greater than 1.5, a flip or a change in skew
goes straight to its destination.

Try **Orbit** for rotation, **Crowd** for moving parts that turn and
resize, or **Bounce** for glowing shapes with additive blending. With
**Show stats** on, watch **shown**. On a fast enough display, it can
reach 60 fps in Orbit and Bounce or 48 fps in Crowd.

Call `configure({ interpolate: false })` to turn it off. Either setting
takes effect during playback for all players on the page.

### Sharp bitmaps

```js
configure({ bitmapResolution: "display" });
```

Draws eligible vector-backed bitmaps at display resolution, keeping them
sharp when enlarged. Script-visible pixels stay unchanged. Direct pixel
writes and other unsupported updates fall back to stage resolution.

The default is `"stage"`. Display resolution uses more GPU memory and
drawing work; scales are capped at 4× and the default total budget is
256 MiB. See [bitmap rendering details](architecture/bitmaps.md#bitmaps-at-the-displays-resolution)
for eligibility, replay and lifetime limits.

### Drawing into bitmaps

A SWF that calls `BitmapData.draw` on a display object and then reads
the pixels can spend much of its time waiting for WebGL. By default the
player can draw on the CPU when it sees this pattern. To force WebGL for
bitmap draws, set `drawer` before the first load.

```js
configure({ drawer: "gpu" });
```

In automatic mode the web player waits for the CPU module before starting playback.
It uses WebGL if the module fails to load, if a draw needs a feature
only WebGL provides, or if the draw is too large for the time saved on
readback. The stage always uses WebGL. A SWF that mainly displays its
bitmaps can run faster with `"gpu"`. The two paths can
differ at edges on hardware GPUs. Even with software WebGL, filters
can amplify rounding differences in nearly transparent pixels. See the
[readback measurements](benchmarks.md#bitmap-draws-followed-by-a-read).

### Loading and lifecycle

`load(url | bytes)` starts or replaces a movie. `ready` waits for the
current load, and `destroy()` releases its graphics, audio and sockets.
Bytes passed to `load()` without an explicit `base`, and `blob:` URLs, are
treated as opaque under `allowscriptaccess="sameDomain"`, so
`ExternalInterface` is denied. Set `allowscriptaccess="always"` (or a
same-origin `base` for bytes) if trusted content needs page access.

```js
const movie = document.querySelector("swf2es-player");
movie.addEventListener("error", (event) => console.error(event.detail.error));
await movie.load("another.swf");
```

Events include `load`, `error`, `progress` and `fscommand`. `progress`
is a `ProgressEvent` for the SWF's own download, with `loaded` and
`total` bytes. `total` is 0 when the server sends no length. With Stage3D enabled,
`stagelayout` reports changes to `scaleMode` and `align` in `event.detail`.
Call `movie.destroy()` when the player is no longer needed.

### Loading screen

While a SWF downloads and its code compiles, the player shows the swf2es
mark and a progress bar over the stage. It goes away once the SWF plays,
fails, or another load replaces it.

It only fades in once a load has taken 150 ms, so a fast or cached load
shows nothing. It sits on the stage's colour: the element's `bgcolor`, or
the SWF's own background once the player has read it, or the browser's
light or dark background before then. Under `wmode="transparent"` it has
no background, and the page shows through.

Put your own markup in its place with a child in the `loading-screen`
slot. Your page's CSS styles it, and the element's `progress` events
drive it:

```html
<swf2es-player src="game.swf">
  <div slot="loading-screen" class="my-loading">Loading the game…</div>
</swf2es-player>
```

Or give a factory to `configure()`. It gets an empty container over the
stage for each load and returns what should hear that load's progress.
The container is inside the element's shadow root, so style what you put
in it inline or with `adoptedStyleSheets`. The element's own children
don't change.

```js
configure({
  loadingScreen(container) {
    const bar = document.createElement("progress");
    bar.style.cssText = "place-self: center; width: 60%";
    container.append(bar);
    return {
      progress(loaded, total) {
        if (total > 0) bar.value = loaded / total;
      },
      remove() {
        // The container goes after this. Stop any timers here.
      },
    };
  },
});
```

`total` is 0 when the size isn't known: the server sent no length, or
more bytes came than it said, as with a compressed response whose
encoding the browser hides.

`configure({ loadingScreen: false })` shows nothing on any player, and
`loadingscreen="false"` turns it off for one element. `loadingscreen="true"`
brings the built-in screen back for an element when the page turned it
off. Either attribute takes effect mid-load too: turned off and on again,
the same screen hides and comes back, so a factory is called once for
each load. A slotted child wins over both the built-in screen and a
factory.

Change the built-in screen's look with custom properties on the element:

```css
swf2es-player {
  --swf2es-loading-screen-background: #101418;
  --swf2es-loading-screen-color: #e8e8e8;
  --swf2es-loading-screen-accent: #ff7a1a;
}
```

The screen is exposed as `::part(loading-screen)` too. While a SWF
loads, the player inside the element reports itself busy to assistive
technology, and the built-in bar is a progressbar with its percentage.
The element leaves its `ElementInternals` alone, so a subclass of it can
still call `attachInternals()`.

### Logging

The player writes a SWF's `trace()` output, its warnings and the errors a
SWF threw and nothing caught. By default they go to the browser console,
`trace()` on `console.log` as before. Pick how much you want with
`logLevel`:

```js
configure({ logLevel: "warn" });
```

| `logLevel` | Writes |
| --- | --- |
| `off` | Nothing. |
| `error` | Uncaught errors from the SWF. |
| `warn` | Those, and what the player couldn't do for the SWF. |
| `info` | Those, and the SWF's `trace()`. The default. |
| `debug` | Those, and each load's steps. |

A single level writes it and everything above it in the table. To pick
levels one by one, pass an array. This writes errors and the SWF's
`trace()`, but no warnings:

```js
configure({ logLevel: ["error", "info"] });
```

An empty array writes nothing, like `"off"`. A value that isn't a level
gets one console warning a page, however often `configure` is called
with it, and a misspelt single level falls back to `"info"`.

To send the lines somewhere else, give a `logger` with a method for each
level you want. A level it has no method for isn't written. `console`
works as one, `trace()` then landing on `console.info`:

```js
configure({
  logLevel: "debug",
  logger: {
    error: (message) => myLog.push(["error", message]),
    info: (message) => myLog.push(["info", message]),
  },
});
```

Both apply to every player on the page and take effect at the next line,
so you can change them while a SWF plays. A background worker's lines
come through the same logger. An error thrown by your logger is reported
on the page and doesn't stop the SWF.

### Sound and unmute

Browsers hold sound until a click or keypress. The player shows a
“Click to unmute” button and fires `audioblocked`, then `audiounblocked`
when playback resumes. Clicking or typing on the SWF also unmutes it.

```html
<swf2es-player src="movie.swf" unmuteprompt="false"></swf2es-player>
```

Use this attribute, or `configure({ unmutePrompt: false })`, for your own
control. Its click/key handler calls `movie.player?.audio?.resume()`.
The built-in button unmutes without forwarding that input to the SWF.
The desktop app allows sound immediately.

### Full screen

```html
<swf2es-player src="movie.swf" allowfullscreen="true"
  allowfullscreeninteractive="true"></swf2es-player>
```

These attributes let a SWF request fullscreen from a click or key handler;
Esc exits. AIR applications loaded with `loadAir()` need the gesture but not
these attributes; standalone SWFs promoted to AIR still honour them.
The SWF receives `FullScreenEvent` on entry and exit.

A page can also call `movie.requestFullscreen()` from a user gesture.
Custom desktop hosts can supply `configure({ fullScreen })` instead.
See [fullscreen behaviour](architecture/services.md#full-screen) for
layout and security details.

### Performance meter

```js
const movie = document.querySelector("swf2es-player");
movie.performanceMeter = true;
movie.performanceMeterCorner = "top-right";
```

Right-click the player for **Show stats**, **Hide stats** or **Move stats**.
The meter starts hidden. Menu choices persist for the origin; code changes
affect that player without updating storage.

The meter shows played fps, displayed fps, frame time, draw calls,
readbacks and memory. Displayed fps can fall below played fps when
rendering falls behind or exceed it with
[smooth animation](#smooth-animation-experimental). The readbacks figure
counts the times the player read pixels back from the GPU since the meter
appeared, their total wait and the longest one. Small bitmaps read back
together count once. Each read waits for the
GPU to finish its queued work, which takes tens of milliseconds on some
systems. A stutter that coincides with a new readback points there.
It does no ongoing work while hidden.

`performancemeter="false"` hides the menu controls and ignores stored
preferences for that player. `configure({ performanceMeter: false })`
sets the page default. Scripts can still set the properties.
`performancemeterchange` reports `shown` and `corner` in `event.detail`.

See the [web embedding reference](architecture/web.md#performance-meter) for styling,
persistence keys and measurement details.

### Frame statistics

Set `movie.frameListener` to receive a reused `FrameStats` object for each
frame update. Copy values you keep, and set the listener to `null` to
stop. Use `drew` to detect drawing; a coarse clock can report zero time.

| Field | Meaning |
| --- | --- |
| `time` | Timestamp from `performance.now()`. |
| `frames`, `frameRate` | Frames advanced and the SWF's target frame rate. |
| `play`, `draw` | CPU time in milliseconds. |
| `drew` | Whether the stage was drawn. |
| `shown` | False for background timer frames. |
| `extraFrame` | True when a smoothed move reaches its destination between SWF frames. |

For an existing player and `<output id="frame-time">`, update once a second:

```js
const movie = document.querySelector("swf2es-player");
const output = document.getElementById("frame-time");
let nextUpdate = 0;

movie.frameListener = (stats) => {
  if (stats.time < nextUpdate) {
    return;
  }

  nextUpdate = stats.time + 1000;
  output.textContent = `${stats.play.toFixed(2)} ms play, ${stats.draw.toFixed(2)} ms draw`;
};
```

`movie.wasmMemory` reports compiler/native Wasm memory, and `movie.gl`
exposes the rendering context. With Stage3D on, a SWF's first context moves
the stage onto a new canvas and context, so read `movie.gl` again rather
than keep it. See the [web embedding reference](architecture/web.md#frame-statistics)
for timing and memory accounting details.

### Stage3D

SWFs get no Context3D unless the page turns Stage3D on: without it,
`requestContext3D` reports ErrorEvent #3702, as Flash did without a GPU.

#### Turn it on

```js
import { configure } from "https://unpkg.com/swf2es@0.1.66";

configure({ stage3D: true });
```

`true` uses the built-in WebGL 2 backend, and loads no backend until a SWF
asks for one: the backend loads at the SWF's first `requestContext3D`, from
the same build and version as the element (a chunk of the browser build, or
a dynamic import of `@swf2es/context3d` for a bundled `@swf2es/web`), and a
SWF that never asks plays exactly as with Stage3D off. `false` or `null`
turns it off again for the SWFs loaded after.

Stage3D needs WebGL 2. A backend that fails to load leaves Stage3D
unavailable for that movie.

#### Create the WebGL2 backend

To configure the canvases or the backend yourself, give `stage3D` a
surface factory instead. It supplies a canvas and Context3D backend for
each context; the player releases it on disposal or stop. A bundled page
that writes its own factory installs the backend alongside the web package
(`stage3D: true` needs only `@swf2es/web`, which depends on it):

```sh
npm install @swf2es/web @swf2es/context3d
```

Keep the factory in its own module so it can load on demand:

```js title="stage3d.js"
import { WebGLContext3D } from "@swf2es/context3d/webgl";

export function createStage3D() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) {
    throw new Error("WebGL2 is unavailable");
  }

  const destroy = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
  try {
    return { canvas, context: new WebGLContext3D(gl), destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}
```

For a page using the browser build from a CDN, use this import in
`stage3d.js` instead. Keep its version the same as the browser build's:

```js
import { WebGLContext3D } from "https://unpkg.com/@swf2es/context3d@0.1.66/dist/webgl/index.js";
```

#### Load the backend on demand

A factory given directly is imported with the page. A loader, `{ load }`,
imports it at a SWF's first Context3D request instead, as `true` does its
own. Configure it before loading the SWF. This example uses a bundler; for
the CDN build, import `configure` from the pinned browser-build URL shown
[above](#configure-before-loading).

```html
<swf2es-player id="movie" width="800" height="600"></swf2es-player>

<script type="module">
  import { configure } from "@swf2es/web";

  configure({
    stage3D: {
      async load() {
        const { createStage3D } = await import("./stage3d.js");
        return createStage3D;
      },
    },
  });

  const movie = document.getElementById("movie");
  movie.addEventListener("error", (event) => console.error(event.detail.error));
  await movie.load("stage3d.swf");
</script>
```

A failed load leaves Stage3D unavailable for that movie. Set `stage3D: null`
before loading another movie to disable it.

#### Profiles and display resolution

All profiles through `standardExtended` are served, with back-buffer sizes
from 32 to 16384 pixels a side. Lower GPU limits reduce the actual drawing
resolution. Best-resolution buffers can follow the display's pixel ratio
and consume substantially more memory.

See the [backend reference](../packages/context3d/README.md) for profiles
and the [web embedding reference](architecture/web.md#stage3d-profiles-and-resolution) for resolution,
compatibility differences and memory costs.

### Configuration reference

Import `Configuration` as a type when checking your own settings:

```ts
import { configure, type Configuration } from "@swf2es/web";

const options: Configuration = {
  relativeUrls: "movie",
  cache: { maxBytes: 128 * 1024 * 1024 },
};
configure(options);
```

The full interface has the following shape. `Stage3DSurfaceFactory`,
`Stage3DSurfaceLoader`, `RelativeUrls`, `SocketProxy`, `WindowFullScreen`,
`LoadingScreenFactory`, `LoadingScreen`, `LogLevel`, `LogLineLevel` and `Logger` are exported by `@swf2es/web`; the other named types are exported by
`@swf2es/player`. See the
[typed source](../packages/web/src/config.ts) for each field's contract.

```ts
interface Configuration {
  libraries?: { builtin?: string; playerglobal?: string };
  codegen?: string;
  socketProxy?: ((host: string, port: number) => string | null) | SocketProxy[];
  secureSocketProxy?: ((host: string, port: number) => string | null) | SocketProxy[];
  sockets?: SocketHost;
  capture?: CaptureHost | null;
  allowCapture?: boolean;
  webSockets?: WebSocketHost | null;
  autoAirWebSockets?: boolean;
  fileHost?: FileHost | null;
  fetch?: FetchHost;
  loadPolicyFile?: (url: string) => void;
  memory?: (() => MemoryUsage) | null;
  storage?: SharedObjectStorage | null;
  sandboxType?: string;
  relativeUrls?: RelativeUrls;
  cache?: boolean | { maxBytes?: number };
  apiVersion?: ApiVersionOption;
  stage3D?: boolean | Stage3DSurfaceFactory | Stage3DSurfaceLoader | null;
  workers?: boolean;
  workerUrl?: string | URL;
  unmutePrompt?: boolean;
  performanceMeter?: boolean;
  interpolate?: boolean;
  bitmapResolution?: "stage" | "display";
  drawer?: "gpu" | "auto";
  loadingScreen?: boolean | LoadingScreenFactory;
  logLevel?: LogLevel | readonly LogLineLevel[];
  logger?: Logger | null;
  build?: string;
  fullScreen?: WindowFullScreen | null;
  air?: {
    application: AirApplication;
    fileSystem?: FileSystemHost | null;
    encryptedStore?: EncryptedStoreHost | null;
  } | null;
}
```

Host options such as `sockets`, `fetch`, `fileHost`, `capture` and `air`
are for embedders supplying their own services. Ordinary browser pages
can use the built-in hosts and configure only the settings they need.

## WebAssembly and CSP

Fills, lines and BitmapData's filters and pixel operations are computed by
`@swf2es/native/render`'s Wasm module, which the page must let compile:
with WebAssembly SIMD, and under a CSP with `'wasm-unsafe-eval'`. Include
that entry in the import map: the player loads it with itself, so a
page without it has no player. Where it cannot compile, the SWF does not
play, and the element says why.

## Workers

ActionScript's workers (`flash.system.Worker`) run on Web Workers by
default, as in Flash. `configure({ workers: false })` turns them off for
the page, and `workers="false"` or `"true"` on an element for its own
SWFs. Under an import map, map `@swf2es/player-hosts/workers` too, or
SWFs play without workers (the console says why). The
workers load `@swf2es/player-hosts`' `dist/thread/`, which needs no import
map, from wherever the package is served (a CDN's needs CORS, and under a
Content-Security-Policy, `worker-src` with the CDN's origin and `blob:`:
the worker starts on a `blob:` module of the page's that imports the
script, and a module worker's imports are held to `worker-src` too);
`configure({ workerUrl })` names another script, such as a bundler's.
Sharing memory between workers (a shareable ByteArray, Mutex, Condition)
needs a cross-origin isolated page: serve it with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: credentialless`. Elsewhere workers only
pass messages, and sharing throws an error that says so
([workers.md](workers.md)).

## Replace the Flash tags on an existing page

```js
import { configure, watchFlash } from "@swf2es/web";

// Each Flash <object>/<embed> becomes a <swf2es-player> with its params, now and as the
// page adds more, until stop(). replaceFlash() does it once, for the tags there now.
const stop = watchFlash();
```

Many old pages look for Flash before they write a Flash tag, swfobject
among them, and write "Flash Player required" in its place when they find
none. So `watchFlash` also lists Flash Player's plug-in in
`navigator.plugins`, after the browser's own: "Shockwave Flash" with the
description "Shockwave Flash 32.0 r0", the version `Capabilities.version`
reports, and its MIME types `application/x-shockwave-flash` and
`application/futuresplash` in `navigator.mimeTypes`. It does by default,
as it swaps the tags such a page writes later;
`watchFlash(document, { plugin: false })` leaves it out. `replaceFlash`
does not by default, as it swaps only the tags there now, and a page that
looked later would write tags nothing swaps;
`replaceFlash(document, { plugin: true })` lists it.
`installFlashPlugin()` lists it alone. Where a browser will not have
`navigator.plugins` replaced, the plug-in is named on its own listing
(`navigator.plugins["Shockwave Flash"]`, `namedItem`), which is what
detection scripts ask, but not counted in its `length`, as the browser
will not index it. There is no `ActiveXObject`: old scripts take a page
that has one for Internet Explorer's, which no page now is, and every
detection script asks `navigator` first.

A page's script that looks as it loads runs before any module does, so
before `watchFlash`. On such a page, load the browser build's
`dist/plugin.js`, a classic script that only lists the plug-in, before
the page's scripts (`crossorigin` lets it load on a cross-origin isolated
page whose policy is `require-corp`, too):

```html
<script src="https://unpkg.com/swf2es@0.1.66/dist/plugin.js" crossorigin></script>
<script src="swfobject.js"></script>
<script type="module">
  import { watchFlash } from "https://unpkg.com/swf2es@0.1.66";

  watchFlash();
</script>
```

A bundler's output, where that is a classic script loaded before the
page's, can call `installFlashPlugin` from `@swf2es/web/plugin`, which
imports nothing else. Each frame has a `navigator` of its own: detection
in an `<iframe>` needs `plugin.js` loaded in that frame.

Pass `plugin: false` where a page's scripts would do worse for finding
Flash:

- libraries that prefer Flash where they detect it pick their SWF over
  the HTML5 path that works: SoundManager 2 with `preferFlash`, the Flash
  techs of old JW Player, Flowplayer and video.js, the uploaders
  SWFUpload, Plupload and Uploadify, ZeroClipboard. swf2es may play those
  SWFs, but less well than the browser does what they stand in for;
- a script that checks whether `navigator` was tampered with can tell
  the plug-in is not the browser's own, and may take the page for a bot's.

## Scripting a movie

Try the [scripting playground](https://swf2es.dev/playground/) with a sample
or your own SWF. Run starts a fresh movie. The editor accepts TypeScript
and JavaScript and suggests members when you type `movie.`. Use a self-contained
SWF. The preview disables SWF networking and Flash Workers. Only run scripts you trust.

For ActionScript 3, the editor reads the public classes in the SWF. In the
Hero sample, type `movie.create("demo.Hero", 0, 0).` to see `move` and the
methods inherited from MovieClip. Open the **hero.d.ts** tab to browse the
declarations or use the download button to save them. Switching tabs keeps
your script and the movie running. Classes loaded later and fields added at
runtime are outside this snapshot.

To use the downloaded types with `@swf2es/web` in your own project, put
`hero.d.ts` beside your script and import its `Movie` type.

```ts
import { scripting } from "@swf2es/web";
import type { Movie } from "./hero.js";

const movie = scripting(element) as Movie;
const hero = movie.create("demo.Hero", 240, 120);
movie.root.addChild(hero);
hero.move(30, 0);
```

Use `scripting(element)` for ActionScript 3 or `scripting(element, "avm1")`
for [ActionScript 1 and 2](#actionscript-1-and-2). The SWF needs no callbacks. The page can leave
`allowscriptaccess="never"` in place. That setting controls the SWF's access
to the page through [ExternalInterface](#externalinterface) and fscommand.

### Move a named clip

This example expects a MovieClip named `hero` on the main timeline and a
frame labelled `walk` inside it.

```js
import { scripting } from "@swf2es/web";

const element = document.querySelector("swf2es-player");
await element.ready;
const movie = scripting(element);
const hero = movie.root.hero;
if (hero) {
  hero.gotoAndPlay("walk");
  hero.x = 200;

  const off = movie.onFrame(() => {
    hero.x += 2;
    if (hero.x >= 400) {
      off();
      hero.stop();
    }
  });
}
```

For an AS3 animation with no code, the player can skip loading the
ActionScript runtime. Set `preloadas3="true"` before loading to make its
clips available too.

```html
<swf2es-player src="animation.swf" preloadas3="true"></swf2es-player>
```

### Find children and control playback

- `movie.root.hero` reads a public ActionScript member first, then looks
  for a direct child named `hero`. A miss gives `undefined`.
- Use `movie.root.getChildByName("hero")` to find the child currently on
  the display list. It returns `null` for a miss. A timeline property can
  still refer to a clip after `removeChild` takes it off the display list.
- Read or set `x` and `y` in the parent's coordinates. On a MovieClip,
  read `currentFrame` and `totalFrames`, call `play()` or `stop()`, or pass
  a frame number (starting at 1) or label to `gotoAndPlay` or `gotoAndStop`.
- A saved reference follows the same object. Look up its name again if
  the timeline replaces it.

### Create objects and call methods

`movie.create(name, ...args)` runs the ActionScript constructor. For a
display object, call `addChild` to put it on stage. This example uses a
SWF that defines `game.Hero` with a constructor that takes two coordinates,
a `move` method and a static `created` counter.

```js
const group = movie.create("flash.display.Sprite");
movie.root.addChild(group);

const hero = movie.create("game.Hero", 100, 200);
group.addChild(hero);
hero.gotoAndPlay("walk");
hero.move(10, 0);

const Hero = movie.getClass("game.Hero");
console.log(Hero.created);
```

Both functions look in the main movie's application domain. Use
`game.Hero` or `game::Hero`. Public fields, getters, setters and methods
use the SWF's API version. Looking up a class can run its initializer.
An unknown class or an uncaught ActionScript exception throws a JavaScript
`Error`.

Pass strings, numbers, booleans, `null`, `undefined` or references from the
same load. For example, `group.getChildAt(0) === hero` after the code above.
To pass an array, create it with `movie.create("Array")` and call `push`.
The player rejects JavaScript objects and references from other movies,
and JavaScript functions unless [`movie.fn`](#pass-a-function-to-actionscript)
wraps them. The names `then` and `toJSON` are reserved for JavaScript.

In TypeScript, supply the public members you use as a type argument.

```ts
const hero = movie.create<{ move(dx: number, dy: number): void }>("game.Hero", 100, 200);
movie.root.addChild(hero);
hero.move(10, 0);
const Hero = movie.getClass<{ created: number }>("game.Hero");
```

### Inspect a class or object

`movie.getDefinitionNames()` lists the main movie's own definitions without
running their initializers. Names use `package::Name` and can include
functions as well as classes. Classes from the Flash library are available
through `getClass` even though they are absent from this list.

```js
console.log(movie.getDefinitionNames());
const type = movie.describe(movie.getClass("game.Hero"));
console.table(type.methods);          // static methods
console.table(type.instance.methods); // instance methods, no new Hero needed
console.table(movie.describe(hero).properties);
```

`movie.describe(handle)` returns a plain JavaScript snapshot (`MovieType`).
It includes inherited public declarations, the class that declared each
member, property types and access, and method signatures with optional
parameters marked. It skips dynamic fields and unresolved parent interfaces
and never calls getters.
Keep the snapshot for repeated use. Editing it leaves the movie unchanged.

### Listen to ActionScript events

Use `movie.on` with a clip or any other AS3 `IEventDispatcher` in the
same movie. This example starts the walk when you click the hero.

```js
const off = movie.on(hero, "click", (event) => {
  hero.gotoAndPlay("walk");
  console.log(event.target);
});
```

The callback runs during AS3 dispatch at the default priority, at the
target or as the event bubbles. It receives the live AS3 event, so you
can call `stopPropagation()` or, for a cancelable event, `preventDefault()`.
The browser reports callback errors and dispatch continues.

Call `off()` later to stop listening. A custom dispatcher can call your
listener during registration, before `movie.on` returns. If removal
throws, the callback stays silent and you can retry.

### Hook a method

`movie.hook(className, member, hook)` runs `hook` in place of one of a
class's own methods. Every call from then on reaches it, however the
SWF makes the call: typed or untyped, through an interface, or from the
page. Call `call.original` to run the method, with the same or other
arguments. What the hook returns becomes the method's result, converted to
the method's return type.

```js
const unhook = movie.hook("game.Hero", "move", (call) => {
  const [dx, dy] = call.args;
  console.log(call.self.name, "moves by", dx, dy);
  return call.original(dx * 2, dy); // twice as fast
});
// later
unhook();
```

- `call.self` is the receiver, or `null` for a static method. `call.args`
  holds the arguments as primitives or references, as elsewhere. A call
  the compiler typed gives them converted to the parameters' types; an
  untyped one (on a `*` or `Object` value) gives them as the caller passed
  them, and the method converts them, and checks their count, when
  `original` calls it.
- Name a getter or setter as `"get score"` or `"set score"`, and a static
  member with `"static "` in front: `"static create"`, `"static get count"`.
- Public names are looked up as the SWF sees them. For a private, protected
  or internal member, pass its namespace and name:
  `{ namespace: "game:Hero", name: "heal" }`. ASC names a class's private
  and protected namespaces `package:Class` (`Class` alone in the top-level
  package) and its package's internal namespace by the package name. A name
  that matches nothing, or more than one member, throws.
- Several hooks on one method run in the order you added them. Each one's
  `original` calls the next, and the last one's calls the method. Each
  `unhook()` removes its own hook alone.
- Hook a method on the class that declares it. A subclass that inherits it
  runs the hook too. A subclass that overrides it runs its own method
  instead, and reaches the hook only when it calls `super`.
- A method closure, such as `hero.move` given to `addEventListener`, is
  the same object hooked or not, so removing a listener works either way.
  One the SWF took before the hook calls the hook once the method is read
  from the same object again (by the SWF, or by the page through a
  reference); until then, one it holds, such as a listener added in a
  constructor, keeps calling the method without the hook. The same holds
  the other way: after `unhook()`, a closure that went through the hook
  calls the method directly again once the method is read from its
  object; one held and never read again still passes through the hook's
  empty wrapper, which costs a little on each call.
- An exception the hook throws reaches ActionScript as an `Error` with its
  message, unless it is one `original` threw, which ActionScript gets back
  as it was. Throwing a reference throws its object.
- Methods of the Flash library that run as native code, such as
  `addChild`, the methods of `int`, `uint`, `Number`, `Boolean`, `String`
  and `Namespace`, which compiled code calls directly on their values,
  cannot be hooked. For ActionScript 1 and 2, see
  [below](#hook-a-function).

Until the first hook, the player runs as it does without the scripting
API: nothing checks whether a method is hooked. While a hook is on, its
method's calls pay for the hook. Installing or removing one empties the
player's lookup caches, as loading a SWF's classes does, and in V8 a
hook's calls can leave untyped calls and method closure reads in general,
and the hooked method's own call sites, a little slower (a few percent, a few nanoseconds a call)
until the page is reloaded.

### Pass a function to ActionScript

`movie.fn(fn)` makes an ActionScript `Function` that calls `fn` with its
arguments as primitives or references, and returns its result to
ActionScript. Pass it wherever ActionScript takes a function.

```js
const listener = movie.fn((event) => console.log(event.type));
hero.addEventListener("click", listener);
```

Its `length` is the function's. An exception it throws reaches ActionScript
as an `Error` with its message. An `async` function works too: the promise it
returns is `undefined` to ActionScript.

### Follow movie frames

`movie.onFrame(fn)` calls `fn` once per movie tick after frame scripts
and before drawing. Several ticks can share a draw. Extra frames from
[Smooth Animation](#smooth-animation-experimental) add no calls.
Call the returned function to unsubscribe.

In both VMs, loading another SWF or calling `destroy()` removes the
listeners and hooks and invalidates the old references. Get fresh controls after
the next load. Asking before the movie is ready or for the wrong VM throws.

### ActionScript 1 and 2

Use the SWF's own variable and clip names. For example, a MovieClip in
AVM1 has `_x` and `_currentframe`. You can also call functions the SWF
defines on the timeline.

```js
import { scripting } from "@swf2es/web";

await element.ready;
const movie = scripting(element, "avm1");
const hero = movie.root.hero;
if (hero) {
  hero.gotoAndStop("walk");
  hero._x = 100;
  const off = movie.onFrame(() => {
    hero._x += 2;
    if (hero._x >= 200) {
      off();
    }
  });
}
```

In TypeScript, use `movie.root.hero as Avm1Clip` for a known clip and
`Avm1Object` for any other object. The web package exports both, with
`Avm1Movie` and `Avm1Global`.

Lookups follow the SWF version. SWF 6 and earlier ignore case. A removed
clip reference can reach a new clip at the same path. Call methods on
their object so they receive it as `this`. Use `onFrame` to follow the
movie without replacing its own `onEnterFrame`.

An ActionScript exception that nothing catches in a call, read or write of
yours throws a JavaScript `Error` with its text. If a function of yours
that ActionScript called lets it through, ActionScript can catch the
original.

For a timeline with no ActionScript, set `preloadavm1="true"` before
loading.

#### Classes and objects

`movie.global` is `_global`, where ActionScript 2 keeps its classes and
packages and Flash its own objects. `movie.create(name, ...args)` runs a
constructor by its name there, as `new` does.

```js
const Hero = movie.global.game.Hero;
console.log(Hero.created); // a static variable
const hero = movie.create("game.Hero", "Ann");
const again = movie.create(Hero, "Bo");
const list = movie.create("Array", hero, again);
```

A function on the timeline is not in `_global`. Pass its reference:
`movie.create(movie.root.Hero)`. A name that is no function there throws an
`Error`, as does an exception the constructor does not catch. The compiler
puts a class in `_global` when the timeline reaches its first use, so one
exported in a later frame is missing until then.

A class linked to a library symbol, in the Linkage dialog or by
`Object.registerClass`, gives an object with the class's methods but no
clip, in Flash too. To put one on stage, attach the symbol by its linkage
name, which runs the constructor on the new clip:

```js
const init = movie.create("Object");
init.hp = 3; // set before the constructor runs
const depth = movie.root.getNextHighestDepth(); // SWF 7 and later
const hero = movie.root.attachMovie("HeroSymbol", "hero1", depth, init);
```

#### Pass a function

`movie.fn(fn)` makes an ActionScript function that calls yours with its
arguments as primitives or references. Set it as a handler or pass it as a
callback. What it returns goes back to ActionScript.

```js
hero.onRelease = movie.fn(function () {
  this._alpha = 50;
});
movie.root.list.sort(movie.fn((a, b) => a.score - b.score));
```

ActionScript's `this` is your function's `this`. An arrow function has none
of its own, so `movie.self` gives the same: the `this` of the page function
ActionScript is calling now, or `null` outside one. Read it before any
`await`.

```js
const fade = movie.fn(() => {
  movie.self._alpha -= 10;
});
hero.onPress = fade;
villain.onPress = fade;
```

An `async` function works too: the promise it returns is `undefined` to
ActionScript. An exception it throws can be caught in ActionScript, as an
`Error` with its message, or as the value itself if you throw a primitive
or a reference. One that nothing catches ends the calling script, as in
Flash, and is reported as an uncaught error of the page. A function has no
`length` in AVM1.

Flash stops a movie whose scripts run for 15 seconds without a break, or
the time the SWF sets. Time in your functions and listeners counts.

#### Listen to events

ActionScript 1 and 2 have one handler for each event, such as `onRelease`.
Setting it from the page replaces the SWF's. `movie.on(target, handler,
listener)` leaves it alone and calls your function after it, with the same
arguments and `this`. It returns a function that stops listening.

```js
const off = movie.on(hero, "onRelease", () => console.log("clicked"));

const { Key } = movie.global;
movie.on(Key, "onKeyDown", () => console.log(Key.getCode()));
movie.on(movie.root.loader, "onLoadInit", (clip) => clip.stop());
```

- The target can be a clip, a button, a text field, any object whose
  handlers the player calls (`LoadVars`, `XML`, `Sound`, `XMLSocket`), or
  one that broadcasts: `Key`, `Mouse`, `Stage`, `Selection`, a
  `MovieClipLoader` or the SWF's own `AsBroadcaster`.
- The SWF may set its handler later, change it, delete it, inherit it or
  have none. Reading it gives the SWF's own, never yours.
- While you listen for a button event (`onPress`, `onRelease`,
  `onRollOver` and the others), a clip takes the pointer as one with that
  handler does: it shows the hand cursor, Tab reaches it, and buttons
  inside it no longer get the pointer. One listened to for `onUnload` stays
  a frame after its removal. Listening for the wheel on `Mouse` keeps it
  from scrolling the page.
- Handlers have ActionScript's names: `onRelease`, not `click`. A name the
  player never calls is not reported.
- A clip you attach has had its `onLoad` before you can listen.
- If the SWF's `onRelease` removes the clip, your listener still runs, and
  `this` is the removed clip, with nothing on it. If the clip's own
  `on(release)` removes it, Flash sends no `onRelease`, and nothing is heard.
- Clips have these events from SWF 6. A disabled clip gets no button
  events. `onKeyDown` on a clip needs the focus, so listen to `Key`.
- An event is a call the player makes. A handler the SWF calls itself, as
  in `hero.onRelease()`, is not one.
- An error in your function is reported and the movie goes on.
- Listeners go with their object, and stay when `loadMovie` loads into the
  clip. If the timeline makes a new clip at the same path, listen to that
  one.

#### Hook a function

`movie.hook(target, name, hook)` runs `hook` in place of a function the SWF
defines. `call.original` runs that function, with the same or other
arguments, and what the hook returns is the call's result. It returns a
function that removes this hook alone.

```js
const { ship } = movie.root;
const unhook = movie.hook(ship, "toggleBlur", (call) => {
  console.log("Intercepting toggleBlur");
  return call.original(...call.args);
});
// later
unhook();
```

Give a clip or another object to hook what it runs under that name, its own
function or an inherited one. Give a class's name in `_global`, or its
prototype, to hook a method for all its instances:

```js
movie.hook("game.Hero", "move", (call) => call.original(call.args[0] * 2));
movie.hook("game.Hero", "static create", (call) => call.original("Ann"));
movie.hook("game.Hero", "get hp", () => 100);
movie.hook(movie.global.game, "Hero", (call) => call.original()); // the constructor
```

- `call.self` is ActionScript's `this`, `call.args` the arguments.
- `"get hp"` and `"set hp"` name the getter and setter of a property made
  by `addProperty` or AS2's `get` and `set`. `"static "` works with a
  class's name. For the class by reference, leave it out:
  `movie.hook(movie.global.game.Hero, "create", hook)`.
- The function stays the same object to the SWF. A hook on `ship` runs for
  every call on `ship`, by another name too: after
  `ship.onRelease = ship.toggleBlur`, set before the hook or after, a click
  runs it.
- An inherited function belongs to all that inherit it, so a hook on `ship`
  runs only for calls on `ship`.
- A function that is `ship`'s own counts as its own wherever it is called.
  If the SWF keeps the same function under other names too, a plain call of
  it, or a call through another object such as a button it was given to as a
  handler, runs the hook as well. The exception is an object that has it
  under the same name as `ship`. Check `call.self` to tell the calls apart.
- The hook follows the name. If a frame script makes the function again on
  each loop, or the SWF replaces or deletes it, the function found there
  next is hooked. The one before still runs the hook when it is called on
  `ship`, and no longer when called alone or through another object.
- A class hooked by its name is followed too: if the SWF makes the class or
  its prototype again, the new one is hooked, and the instances of the last
  one stay hooked. A hook on a reference, such as
  `movie.global.game.Hero.prototype`, stays on that object. A clip the
  timeline makes anew is another clip: hook that one, or its class.
- To hook many clips that share a method, hook their class. Each hook on one
  clip is looked at in every call of the shared method: with 100 clips
  hooked one by one, a call takes about 3 µs instead of 0.3.
- Run the function by `call.original`. `call.self.toggleBlur()` in its own
  hook runs the hook again, without end. Flash stops all the scripts of a
  movie that recurses too deep, and says nothing.
- A clip of a loaded SWF finds its functions as that SWF's version does, so
  up to SWF 6 the case of the name does not count.
- Several hooks on one function run in the order you added them. Each one's
  `original` calls the next.
- A subclass's own method runs instead of the hooked one, and reaches the
  hook when it calls `super`.
- An exception the function throws reaches the hook as an `Error`. If the
  hook throws it on, or another, ActionScript can catch it.
- Only the SWF's own functions can be hooked. Flash's, such as
  `gotoAndPlay` and `Array.prototype.push`, and those made by `movie.fn`
  throw: the SWF runs `stop()` and others as instructions, not as calls.

A movie without hooks runs as before. With one, other functions run as
fast as ever. Setting a property takes a few nanoseconds longer on the
objects the function was looked up on: the hooked one, the prototypes it
inherits from and, for a class by its name, `_global` and its packages.
Removing the hook gives most of that back.

#### Look at objects and classes

`movie.getDefinitionNames()` lists the functions the SWF put in `_global`,
its classes among them, and their packages. A class appears once its code
has run. `movie.describe(value)` gives a plain JavaScript snapshot of an
object, a clip or a class:

```js
console.log(movie.getDefinitionNames()); // ["game", "game.Hero"]
const type = movie.describe(movie.root.ship);
console.log(type.type, type.name, type.bases); // "movieclip", "Ship", ["Ship", "MovieClip", "Object"]
console.table(type.methods);
console.table(movie.describe(movie.global.game.Hero).instance.methods);
```

- `methods` and `properties` hold what the object has now, its own (`own`)
  and what it inherits, with the class whose prototype has it as
  `declaredBy`. `native` marks Flash's own functions, which cannot be hooked.
- ActionScript 1 and 2 keep no declarations at run time. A variable
  appears once it is set, with the `typeof` its value has now. Parameters and
  declared types are unknown.
- No getter is called, so a getter's `type` is `null`.
- An array's elements are left out.
- A clip's named children are listed. Its built-in properties, such as
  `_x`, are the same for every clip and are not.
- A class that `_global` does not lead to has no name: `name` is `null`, or
  that of the nearest class it extends that has one.

## ExternalInterface

When a SWF calls `ExternalInterface.addCallback`, the callback becomes a
method of the element. When it calls `ExternalInterface.call`, the call
runs in the page as it did under Flash's plug-in. `allowscriptaccess`
decides whether a SWF may do either:

```js
// The SWF: ExternalInterface.addCallback("setScore", setScore);
//          ExternalInterface.call("onLevelDone", 3, { stars: 2 });
window.onLevelDone = (level, result) => console.log(level, result.stars);

const movie = document.querySelector("swf2es-player");
await movie.ready;
movie.setScore(120); // arrays and objects go both ways; the call is synchronous
```

The page's calls into the SWF need no `eval`. Any SWF that runs can reach
the page through another's code, so on a page that mixes trusted and
untrusted SWFs, do not give script access to any of them
([why](architecture/services.md#externalinterface)).

## Compile ahead of time

### Compile the modules

The `swf2es` command (`packages/cli`) writes the same modules the player
would compile, a log for each, and a `manifest.json` of their keys:

```sh
swf2es movie.swf -o movie.swf2es --emit-libraries
```

against the libraries the player loads: builtin.abc and swf2es's
playerglobal, and AIR's library too with `--air`, all shipped with the
command. `--lib` names others in their place, in order, such as Flash
Player's playerglobal for a player given that one. `--api` names the API
version the player plays at (its `apiVersion`): `latest` by default,
`root` for a player at `apiversion="root"` that plays the SWF as its main
movie, the version from the SWF's header, or a SWF version, that of the
root that loads it. A player at another version compiles the modules
itself. In a checkout, `node packages/cli/dist/main.js` is the command.

An AVM1 SWF (ActionScript 1 and 2) compiles to one module, `avm1.js`,
which takes no library, so `--lib`, `--air` and `--api` do not apply:

```sh
swf2es movie.swf -o movie.swf2es
```

### Use precompiled modules

The player reads them as a module cache. Chain an IndexedDB cache behind
it to keep whatever the command did not compile:

```js
import { createCodegen } from "@swf2es/codegen";
import { builtinLibrary, Player, playerglobalLibrary, Scripting } from "@swf2es/player";
import { indexedDbModuleCache } from "@swf2es/player-hosts/indexeddb";
import { chainCaches, precompiledModules } from "@swf2es/player-hosts/precompiled";

const bytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const codegen = await createCodegen(await WebAssembly.compileStreaming(fetch("/codegen.wasm")));
const scripting = new Scripting(codegen, {
  url: new URL("movie.swf", location.href).href,
  moduleCache: chainCaches(
    precompiledModules("/movie.swf2es/manifest.json", { importModules: true }),
    indexedDbModuleCache(),
  ),
});
await scripting.loadLibraries([builtinLibrary, playerglobalLibrary]);
const player = new Player(await bytes("movie.swf"), scripting);
await player.start(); // nothing compiled: every module came from movie.swf2es
```

An AVM1 SWF's player is an `Avm1`, given the cache the same way. Each SWF
it loads with `loadMovie` or imports has a module of its own, compiled
by the command too and chained in:

```js
import { createCodegen } from "@swf2es/codegen";
import { Avm1, Player } from "@swf2es/player";
import { chainCaches, precompiledModules } from "@swf2es/player-hosts/precompiled";

const bytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const codegen = await createCodegen(await WebAssembly.compileStreaming(fetch("/codegen.wasm")));
const avm1 = new Avm1(codegen, {
  url: new URL("movie.swf", location.href).href,
  moduleCache: chainCaches(
    precompiledModules("/movie.swf2es/manifest.json", { importModules: true }),
    precompiledModules("/child.swf2es/manifest.json", { importModules: true }),
  ),
});
const player = new Player(await bytes("movie.swf"), null, avm1);
await player.start(); // its actions came from movie.swf2es, child.swf's will from child.swf2es
```

The element (`swf2es-player`) does not take precompiled modules; an AVM1
SWF there compiles its blocks as they first run.

### Matching domains and API versions

A module the command wrote is found only for the SWF in the position it
was compiled for: loaded after the same libraries into a domain that sees
nothing else, as the main movie or by a `Loader` into
`new ApplicationDomain(null)`. Other modules compile as usual. If `importModules` is on and the libraries were
compiled with `--emit-libraries`, every module is imported rather than
evaluated, so the page runs under `script-src 'self' 'wasm-unsafe-eval'`,
without `'unsafe-eval'`.

An AVM1 SWF's module has neither domains nor API versions: it is found
for the SWF's bytes wherever the SWF plays, as the main movie, loaded by
`loadMovie` or `MovieClipLoader`, imported, or loaded by an ActionScript 3
`Loader` from a URL. One that `Loader.loadBytes` loads compiles as it
runs. With `importModules`, an AVM1 SWF whose modules, and those of the
SWFs it loads, were all compiled runs under that same policy.

To draw the player, see `RenderView` (`@swf2es/player/scene`,
`packages/player/src/scene/view.ts`) and how the element uses it
(`packages/web/src/playback.ts`).

## Run a SWF headless in node

### Play in node

`playInNode` (`@swf2es/player-hosts/node-play`) plays a SWF in node as a
standalone player would: its scripts, timeline, timers, loads, sockets
and Workers, frames played in real time at the SWF's frame rate,
with no stage to display.

```ts
import { playInNode } from "@swf2es/player-hosts/node-play";

const play = playInNode("movie.swf", {
  // or bytes, or an http(s) or file: URL
  parameters: { server: "game.example" }, // flashvars, or "server=game.example"
});
play.on("trace", (line) => {}); // trace() also goes to stdout unless `trace: null`
await play.ready; // loaded, its document class constructed
const code = await play.exited; // fscommand("quit"), System.exit(code), or play.stop()
```

The handle has `player` and `scripting` once ready, `frames` played,
`stop(code)`, and the events `trace`, `fscommand`, `uncaught` and
`exit`. Its options:

- `fps` holds the frame rate at a number, against what the SWF's scripts
  set; `frames` ends it once that many have played.
- `manual: true` plays a frame only as `await play.step(n)` asks, each
  after the loads asked for before it have arrived, and with `getTimer()`
  and the timers following the frames, so that a test runs the same each
  time. A load whose server never answers holds the step until `stop()`.
- `frames` ends it at exactly that many stepped by hand; in real time it
  may play a few more, as each call plays every frame due to catch up.
- `trace`, `onUncaught` and `onRefused` take a line, an error no script
  caught, and why a request or socket was refused: stdout, and stderr for
  the other two, by default; null for nowhere.
- `externalInterface` takes an `ExternalInterfaceHost`; without one,
  `ExternalInterface.available` is false.
- `drawer` takes a renderer for `BitmapData.draw` of display objects;
  without one, that draw is not supported, and nothing else needs one.
- `collectGarbage: false` never has V8 collect the whole heap between two
  frames, which it does as the heap grows while the SWF has weak frame
  listeners (below).
- `fetch`, `socket`, `storage` (memory by default), `platform`,
  `quality`, `apiVersion`, `base` and `url` (the SWF's, where it is
  given as bytes) are as for `Scripting`.

`flash.system.System.totalMemory` and `totalMemoryNumber` report V8's
heap in use and its array buffers, `freeMemory` the heap V8 holds and
does not use, and `privateMemory` the process's resident set: Flash
counted its own allocator's pages, which these stand in for, and they
come out alike (in adl, a 50 MB ByteArray adds 50 MB to `totalMemory`,
and the process's memory is in the hundred megabytes). In a browser
they are 0 unless the host opts in, with `configure({ memory:
browserMemory() })` or `Scripting`'s `memory` option: Chrome's
`performance.memory` counts the whole page's heap, the player's caches
and compiler among it, so a SWF that acts once `totalMemory` passes a
mark may act sooner than in Flash.

While the SWF has weak frame listeners, `playInNode` has V8 collect the
whole heap between two frames as it grows (`collectGarbage`), since V8's
own collections seldom free an object with a weak `ENTER_FRAME` listener,
which each frame reads. It needs no `--expose-gc`. The thread stops for
each, longer the larger its heap, whatever fills it: a tenth of a second
or two with 200 to 350 MB in use, about half a second with 1 GB, three
times in a row a second apart, and a thirtieth of the time at most. A
host with much of its own in memory may play the SWF in a `worker_threads`
Worker, whose heap is its own, or turn it off and let what such listeners
hold grow.

What a SWF loads into an `ApplicationDomain` it keeps stays, as in Flash:
content that loads new SWFs into one for days grows with them.

### Sandboxes and policy files

The SWF plays in Flash's sandbox for it, and its requests and sockets
are judged as Flash Player judged them (`NodeNetwork`,
`@swf2es/player-hosts/node`), by the same policy code and the same
places for addresses as the desktop app's:

- From an http(s) URL it is `remote`: no local file, and its own
  origin's data. A local one is `localWithNetwork` where its
  FileAttributes' UseNetwork bit is set, reaching the network and no
  file but itself, else `localWithFile`, reading the files beside it and
  below, by their real paths, and no network. `sandboxType:
  "localTrusted"` reaches both, unjudged.
- Reading data from another origin, or sending it headers of its own,
  needs that origin's `/crossdomain.xml` (and those
  `Security.loadPolicyFile` named, as its meta-policy allows) to grant
  the SWF's domain, or `domain="*"` for a local SWF.
- A place more private than the SWF's own (this machine, a private
  network, link-local addresses such as a cloud's metadata service at
  169.254.169.254) needs its policy file to grant the SWF whatever the
  request is for: an image or a SWF to show, a send, as well as data.
  A remote SWF ranks where its address is, once `playInNode` has fetched
  it, and no redirect may take that fetch somewhere more private; a local
  SWF, and one given as bytes with an http(s) `url`, rank as the
  internet.
- Every socket, its own server's included, needs the server's socket
  policy: the master one on port 843 (`socketPolicyPort`), then those
  `Security.loadPolicyFile` named, then the one on the port itself.
  Refused, the socket fails with an IOErrorEvent.
- Each host is resolved once a request or socket; its policy file is
  read from that address and the request or socket goes to it, the name
  in the Host header and TLS's SNI. A name that resolves elsewhere the
  next time (DNS rebinding) reaches only what a policy there spoke for.
  Addresses no request reaches (0.0.0.0, multicast, broadcast) and the
  ports browsers block are refused.
- `ignorePolicyFiles: true` takes the policy files of every host on the
  internet to grant whatever one could, and `ignorePolicyFiles: ["host",
  ...]` those of the hosts named, wherever they are, as the desktop
  app's `--ignore-policy-files`. `nodeSocketHost()` asks the same of its
  sockets, as a local SWF's by default; `nodeSocketHost({ sandboxType:
  "localTrusted" })` connects anywhere unasked, as it did before it
  asked.

A response, the SWF's own and each it loads, is held up to
`maxResponseBytes`, counted after decompressing (128 MB by default, as
the desktop app's), so a small compressed bomb stops there, and a local
file read is a regular file of that size at most; a larger one fails as
a load that failed, with an IOErrorEvent.

That is all it enforces. It does not stand in for a sandbox around the
process: a SWF reaches whatever an address's policy file grants, makes
as many loads as it likes and holds what its scripts build, takes as
much time as it likes, and `localTrusted`, `ignorePolicyFiles` or a
`fetch` or `socket` of your own turn the checks above off as far as
they say. A host's resolver is trusted, and its first address is the
one used. An untrusted SWF belongs in a process or container whose own
network and file system are what it may reach.

### Set up the player yourself

`playInNode` is the player's own pieces put together; a host that wants
them otherwise sets them up itself:

```ts
import { readFile } from "node:fs/promises";
import { createCodegen } from "@swf2es/codegen";
import { builtinLibrary, Player, playerglobalLibrary, Scripting } from "@swf2es/player";

const wasm = await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm")));
const scripting = new Scripting(await createCodegen(await WebAssembly.compile(wasm)), {
  print: (line) => console.log(line), // trace()
  realTime: null, // getTimer() follows the frames, so every run prints the same
});
await scripting.loadLibraries([builtinLibrary, playerglobalLibrary]);

const player = new Player(await readFile("movie.swf"), scripting);
await player.start(); // the document class and the first frame
for (let frame = 2; frame <= 10; frame++) {
  await scripting.settled(); // loads asked for in the last frame arrive
  player.tick();
}
player.destroy();
```

### Drawing into bitmaps in node

Use `cpuDrawer()` for a SWF that calls `BitmapData.draw` on display
objects. It draws into the SWF's bitmaps without a browser or GPU.
Pass the drawer at startup so the first frame and the document class
can use it. Stage images are available on request.

```ts
import { cpuDrawer } from "@swf2es/player/cpu";
import { playInNode } from "@swf2es/player-hosts/node-play";

const drawer = cpuDrawer();
try {
  const play = playInNode("movie.swf", { drawer, frames: 60 });
  await play.ready;
  await play.exited;
  console.log(drawer.unsupported, drawer.refused);
} finally {
  drawer.destroy();
}
```

With a `Player` of your own, set `scripting.drawer` for ActionScript 3
and `player.avm1.drawer` for AVM1 before calling `player.start()`.
One drawer can serve both.

The drawer handles shapes, bitmaps, gradients, textured `drawTriangles`
meshes, projected display objects such as a Sprite with `rotationY`,
embedded fonts including advanced text, masks, blend layers and filters.
Device text is left out in node by default. A draw that needs a shader
the CPU cannot run gives a transparent image. Both count in `unsupported`.
A draw beyond the rasterizer's size or memory limits counts in
`refused`.

### Device fonts in node

Pass a font provider at startup so the same fonts determine line
breaks, the widths a script reads and the pixels in a capture.
Embedded fonts work without a provider. The browser uses its canvas
by default.

For example, an application that installs `@napi-rs/canvas` can use
its canvas for both measurement and drawing.

```ts
import { createCanvas } from "@napi-rs/canvas";
import { canvasFonts } from "@swf2es/player";
import { cpuDrawer } from "@swf2es/player/cpu";
import { playInNode } from "@swf2es/player-hosts/node-play";

const drawer = cpuDrawer();
const deviceFonts = canvasFonts(createCanvas);
const play = playInNode("movie.swf", { deviceFonts, drawer, manual: true });
try {
  await play.ready;
  const frame = drawer.render(play.player!);
  console.log(frame?.missingDeviceText);
} finally {
  play.stop();
  drawer.destroy();
}
```

With your own player, pass `deviceFonts` to `Scripting` or `Avm1`.
For a movie without scripts you can use
`new Player(bytes, null, null, deviceFonts)`. The provider can also be
an object implementing `DeviceFontProvider` from `@swf2es/player`.
Its synchronous `measureText` and `rasterize` methods take a CSS font
and text. Return white text on transparent straight RGBA pixels.
The player consumes the pixels before the next call, so the provider
can reuse its buffer. Return `null` for text the host cannot supply.

Install or register the fonts you need before playback. Measurements
and glyphs are cached by provider. A different set of fonts needs a
new provider. The available fonts and their metrics can differ from
Flash's. Without a provider, node uses approximate measurements and
reports missing text on the frame.

### Save a stage frame in node

Use the same drawer to capture the stage. With manual playback,
`ready` gives you the first frame. Each `await play.step()` advances
one frame. Calling `render` leaves the playhead where it is.

```ts
import { writeFile } from "node:fs/promises";
import { cpuDrawer } from "@swf2es/player/cpu";
import { playInNode } from "@swf2es/player-hosts/node-play";

const drawer = cpuDrawer();
const play = playInNode("movie.swf", { drawer, manual: true });
try {
  await play.ready;
  const frame = drawer.render(play.player!, { scale: 0.5 });
  if (!frame) {
    throw new Error("The CPU could not draw this stage");
  }
  if (frame.missingDeviceText) {
    console.warn("The image is missing device text");
  }
  await writeFile("thumbnail.png", frame.png());
} finally {
  play.stop();
  drawer.destroy();
}
```

By default the image has the SWF's size and background colour and
uses the player's current quality. `scale` sets output pixels per
stage pixel. `transparent: true` starts with transparent black.
`quality` can override the quality for this image alone with `"LOW"`,
`"MEDIUM"`, `"HIGH"` or `"BEST"`.

The frame owns its `pixels`, a `Uint32Array` of premultiplied
`0xAARRGGBB` words in rows from the top left, `width` by `height`.
You can keep it after another render or after destroying the drawer.
`frame.png()` encodes those pixels on demand. For frequent captures,
try `frame.png({ fastCompression: true })`. It skips row filtering and
usually encodes faster. Both modes preserve the same pixels. Files
can grow considerably, especially for smooth gradients.

For pixel comparisons, `cpuDrawer()` snaps triangle vertices to a
sixteenth of a sample pixel, like SwiftShader. To compare with a GPU
using eight subpixel bits, use `cpuDrawer({ subpixelBits: 8 })`.
This changes edge coverage independently of the stage quality.

A stage that needs an unsupported command, such as a Pixel Bender
shader, returns `null` and increments
`drawer.unsupported`. Missing device text also counts as unsupported
and the rest of the stage is still drawn.

If a frame exceeds a size or memory limit, `render` returns `null`
and increments `drawer.refused`. This includes a resolved image over
128 MiB or a blur wider than 255 pixels after scaling. Try a smaller
`scale` for a thumbnail.

For large stages or bitmaps you can pass
`cpuDrawer({ threads: nodeRasterThreads() })`, importing
`nodeRasterThreads` from `@swf2es/player-hosts/node`. It divides the
image into bands and starts up to three additional threads on demand.
The default uses the calling thread alone. Call `drawer.destroy()`
when finished to release its memory and threads.

## Declarations of a SWF's classes

```sh
swf2es types movie.swf -o movie-types.ts --name Movie
```

writes TypeScript declarations of the classes the SWF's ActionScript 3
defines: for each, an interface of its instances' public members and one of
its static ones, keyed by qualified name in `MovieClasses` and
`MovieStatics`. A class extends the declarations of the one it extends in
the player's libraries (`@swf2es/player/as3-types`), so a subclass of
`flash.display.Sprite` has Sprite's members; a type that no library
defines is `avm2.Value`. `--air` takes AIR's library in too. With them, a
host's code reads a script's objects by name, checked as it compiles:

```ts
import type { avm2 } from "@swf2es/runtime";
import type { MovieClasses } from "./movie-types.js";

const hero = value as avm2.Ref<MovieClasses["game::Hero"]>;
const hp = scripting.rt.prop(hero, "hp"); // a number; "hpp" would not compile
scripting.rt.callProp(hero, "attack", null, 2);
```

## Play a SWF on the desktop

The desktop player opens SWFs and AIR applications in their own window.
Start it from the terminal, then use File › Open or drag a file onto the
window.

### Requirements

Install Node.js 22.18 or later, including npm. The first launch downloads
Electron's binary, about 100 MB, once.

### Open a local SWF

```sh
npx @swf2es/desktop movie.swf
```

To open the window first and choose a file from its menus:

```sh
npx @swf2es/desktop
```

### Open a hosted SWF

```sh
npx @swf2es/desktop https://example.com/movie.swf
```

The player loads the SWF's assets under Flash's sandbox and policy rules.
See [networking and permissions](#desktop-networking-and-permissions) if
content cannot reach its files or servers.

### Open an AIR application

Open the application's descriptor, or drop it onto the player window:

```sh
npx @swf2es/desktop app.xml
```

The descriptor names the application's content SWF. See
[AIR applications](#run-on-the-desktop) for root directories and application
arguments.

### Update or install the player

npx may run a version it cached before rather than a newer one.
`npx @swf2es/desktop@latest` takes the newest. To install a command you can
run without npx:

```sh
npm install -g @swf2es/desktop
swf2es-desktop movie.swf
```

Continue with [playback and settings](#desktop-playback-and-settings),
[command-line options](#desktop-command-line-options), or
[troubleshooting](#desktop-troubleshooting).

## Desktop playback and settings

The View menu controls how the player looks and draws. Menu choices such
as Stage3D, Sharp Bitmaps and Theme are remembered. Flags such as
`--theme` and `--bitmap-resolution` override a setting for one run.

### Fullscreen controls

A SWF or an AIR application that sets `Stage.displayState` takes the
window full screen, with no click needed, as in AIR and Flash's projector;
Esc or F11 leaves. F11 is the View menu's key for it; a SWF or an
application that acts on F11 itself, setting `Stage.displayState` in its
`keyDown` listener, has the key to itself, and one press toggles once.

### Fit a fixed-size movie to the window

If a movie stays small when you enlarge the window, turn on View › Fit
Fixed-Size Movie to Window. The movie sees its original stage size while
Desktop scales the picture and controls together, including in fullscreen.
Black bars fill any extra space. The setting is off by default and can
be changed during playback. A movie with no stage area uses the window size.
AIR apps opened by descriptor use their own window size.

### Smooth Animation

View › Smooth Animation (2×) can add an in-between frame for small 2D
moves, turns and changes in scale at up to 30 fps. It takes effect during
playback and lasts for the current run. Start with `--interpolate` to
enable it at launch. See [how it works and its limits](#smooth-animation-experimental).

### Stage3D playback

A SWF gets a Context3D, as in Flash Player and AIR on a desktop: Stage3D
content plays with nothing to set up. View › Stage3D turns
it off, after which a SWF's `requestContext3D` gets Error #3702, "Context3D
not available", and on again; the app remembers the choice and restarts
the movie playing.

### Sharper drawn bitmaps

View › Sharp Bitmaps keeps vector art a SWF draws into a bitmap at the
screen's resolution, so that a map flattened into a bitmap the stage's
size stays as sharp as the stage's own art in a maximised window
([the bitmap-resolution setting](#sharp-bitmaps)). Scripts read Flash's pixels
either way. It is off until chosen; the app remembers the choice and
restarts the movie playing, and `--bitmap-resolution=display` or `stage`
sets it for a single run.

### App theme

View › Theme makes the app light or dark, or follows the system, the
default: its pages, the element's performance meter and context menu
follow, and the title bar and menus where the platform allows. A SWF's
stage keeps its own background colour. The app remembers the choice, and
`--theme=light` or `--theme=dark` sets one for a single run.

### HTTP cache

The app caches the SWF's http and https GETs as a browser would, by what
the server's Cache-Control, Expires, ETag, Last-Modified and Vary say, up to
512 MB under the system's cache directory, after Flash's sandbox and policy
files have judged each request, cached or not; each SWF's origin has a
cache of its own. A response with no Cache-Control or Expires of its own is
kept for a day at most, by a guess from its Last-Modified, so a SWF updated
on its server may play in its old version until then: File › Clear HTTP
Cache empties the cache and picks up the new one. File › HTTP Cache turns it
off, which the app remembers.

## Desktop command line options

Pass options before the SWF or application descriptor. The
[Getting started page](#play-a-swf-on-the-desktop) covers opening content
without extra options.

### Command-line options

| Option | What it does |
| --- | --- |
| `--trace` | Prints what the SWF traces to the terminal: `trace()` to stdout, warnings and errors to stderr. |
| `--flashvars="a=1&b=2"` | Gives the SWF FlashVars, as a page's `flashvars` parameter: its `loaderInfo.parameters`, or an AVM1 SWF's `_root` variables. Repeated, they are joined. |
| `--param=name=value` | Gives the SWF one of the parameters a page's `<object>` or `<embed>` gave it, as the element's attribute of that name: `quality`, `scale`, `salign`, `wmode`, `bgcolor`, `menu`, `base` or `allowNetworking`. Repeatable. |
| `--log-network` | Prints each request, socket and WebSocket of the SWF to stderr: method, URL, status, size and time. The window's DevTools show none of them, as the main process sends them. |
| `--log-sockets` | `--log-network`, and what each socket and WebSocket sends and receives: its size and first 512 bytes, as text or in hex. It prints whatever the SWF sends, a login among it. |
| `--ignore-certificate-errors` | Does not verify any HTTPS or WSS server's certificate, for this run. |
| `--ignore-certificate-errors=dev.test,localhost` | The same for the hosts named alone, on any port. |
| `--ignore-policy-files` | Lets the SWF read every public host's data, send it headers and open sockets to it as if its cross-domain policy files allowed it, for this run. This machine and private networks still need their own policy file. |
| `--ignore-policy-files=data.example,localhost` | The same for the hosts named alone, exactly (not their subdomains), this machine's and private networks' too. |
| `--allow-socket=game.example:9000,127.0.0.1:*` | Lets the SWF the command line opens connect sockets to those servers without asking, for this run (`*`: every port of that host). Repeatable. A remote SWF still needs the server's socket policy. |
| `--no-http-cache` | Neither reads nor keeps the HTTP cache, for this run. |
| `--api-version=root` | Plays the SWF and what it loads at its own SWF version's API version (its workers at the latest), as Flash did, which hides the classes and members of later players; an AIR application stays at the latest. `latest`, the default, shows them all; a number plays them at a root of that SWF version's. |
| `--theme=dark` | The app's look for this run: `system`, `light` or `dark`, over View › Theme's, which stays as it was unless one is chosen from that menu during the run. |
| `--interpolate` | Starts with [Smooth Animation](#smooth-animation-experimental) on for this run. Toggle it in View › Smooth Animation (2×) during playback. |
| `--bitmap-resolution=display` | Keeps vector art the SWF draws into a bitmap at the screen's resolution for this run, over View › Sharp Bitmaps', as `configure({ bitmapResolution })` does; `stage`, Flash's, turns it off. |
| `--raster-threads=3` | Shares large draws into bitmaps among that many threads besides the player's own, for this run: 0 to 16, none by default. Helps most with `--software-gl`: a 620 × 860 bitmap drawn and read each frame took 27 ms with 3, 73 without. On a fast GPU it changed nothing. The pixels are the same, and each thread takes up to 20 MB. |
| `--software-gl` | Draws with SwiftShader, on the CPU: where Chromium takes no GPU (a server, Xvfb), or one that gives WebGL but not WebGL 2. Only for SWFs you trust. |
| `--proxy=socks5://host:1080` | Sends the SWF's requests, sockets and WebSockets through a SOCKS5 proxy, for this run (`socks5h://` is the same). |
| `--proxy=http://user:pass@host:3128` | The same through an HTTP proxy, by a `CONNECT` tunnel for each connection; either kind takes a username and password. |
| `-- arguments...` | After an AIR application's descriptor: the application's own arguments. |

### SWF parameters and application arguments

A SWF built for a page reads what its `<object>` or `<embed>` gave it, and
gets it from the command line:

```sh
npx @swf2es/desktop --flashvars="user=guest&lang=en" --param=scale=noScale --param=salign=TL movie.swf
npx @swf2es/desktop "https://example.com/movie.swf?user=guest"   # the query is among its parameters
```

They mean what they mean to the element, case-insensitive in their names
as in a page; any other name is left out, as the app says. Write them with
`=`: a value may also follow as an argument of its own, but not one that
starts with `-`, which other switches would read as theirs. `base` is an
http or https URL, or a relative one, resolved against the SWF's own URL
as a page's against the page's: for a local SWF, its directory or below,
where it reads. The loads it resolves are judged by the SWF's sandbox as
any other. A SWF URL's query
is among its parameters as Flash had it, the FlashVars over it. They are
for the SWF the command line names, a second start's handed to the app
already open too, and stay with it as it is reloaded; one opened from the
menus, the recent list or a drop gets none. `allowScriptAccess`,
`allowFullScreen` and `allowFullScreenInteractive` change nothing here, as
the app says: ExternalInterface stays off, and a SWF's full screen is the
window's, always allowed. An AIR application gets none, as the app says:
it has no page.

npx reads the first `--` on its command line as the end of its own
options, so an application's arguments need one before the package too:
`npx -- @swf2es/desktop app.xml -- --server=local` (with `-y`, `npx -y --
@swf2es/desktop …`). The installed command, `swf2es-desktop`, takes them as
they are.

See [networking and permissions](#desktop-networking-and-permissions)
for certificate, policy and proxy settings, and
[troubleshooting](#desktop-troubleshooting) for software rendering.

## Desktop networking and permissions

The desktop player applies Flash's file and network rules to ordinary
SWFs and asks before their first socket connection to a host and port.
AIR applications have application-sandbox file and network access without
that socket prompt.

Where no one is there to answer the prompt, on a server or in a test,
`--allow-socket` answers it for the SWF the command line opens, for the
servers it names alone:

```sh
npx @swf2es/desktop --allow-socket=game.example:9000,game.example:9001 https://game.example/client.swf
npx @swf2es/desktop --allow-socket=127.0.0.1:* local-client.swf   # every port of that host
```

Each entry is a host and a port, or `*` for every port of that host; an
IPv6 address goes in brackets (`[::1]:843`). There is no wildcard host:
`*:843` stops the app, as does any entry it cannot read, rather than
leaving it at a prompt. It is for this run, saved nowhere, and does not
cover a SWF opened later from the menus, the recent list or a drop, even
the same one; it stays as the SWF is reloaded. Like Allow Once and Always
Allow, it belongs to the SWF the window plays, so the SWFs that one loads
share it. It
answers only the prompt: a SWF without network access still gets no
socket, and a remote SWF still needs the server's socket policy, unless
`--ignore-policy-files` stands in for it.
Camera and microphone access has its own permission dialog. These
settings are separate from the browser's CORS and device-permission controls.

### SWF sandboxes

Each SWF plays in the sandbox Flash Player gave it. A local SWF goes by its
UseNetwork bit: it reads the files beside it and reaches no network, or
reaches the network, and sockets you allow, and reads no local file. A SWF
opened by its URL plays in Flash's remote sandbox. ActionScript 3 plays on
the builtin.abc and playerglobal the player ships.

### Certificate and policy exceptions

`--ignore-certificate-errors` is for a server of your own whose certificate
it signed itself. Whoever sits between you and such a host can then read and
change what the SWF loads from it, so name the hosts you mean, and leave the
switch off otherwise. It is never remembered: the app says so on stderr each
time it starts with it.

`--ignore-policy-files` is for a SWF you trust whose servers no longer
serve the policy files Flash asked for. It takes away what those files
guarded: the SWF reads, as your machine, whatever your machine reaches of
the hosts it covers, and may send it anywhere. No cookies or passwords go
with its requests, so your accounts on those sites stay out of its reach,
but what is open to your network position is not (a site that trusts your
address, say). Bare, it covers public hosts alone: a SWF from the internet
still reaches your machine and your local network only where a policy file
there grants it, unless you name the host (`--ignore-policy-files=localhost`,
`=192.168.1.5`). A name matches as written, not its subdomains nor its
address. Flash's other rules stay: a local SWF without UseNetwork reaches
no network, sockets still ask you first, and `--log-network` ends the line
of each request the switch let through in `allowed by --ignore-policy-files`.
It covers every SWF the running app opens, one you double-click into it
later included; a second start with the switch hands its SWF to the app
already open, which keeps what it started with. It is never remembered,
and the app says on stderr what it covers each time it starts with it.

Both `--ignore-certificate-errors=` and `--ignore-policy-files=` take host
names and addresses, matched exactly as a URL writes them, whatever their
case, an IPv6 address with or without brackets. An address written another
way (`127.1`, `192.168.010.5`) is the address it stands for, a port
(`dev.test:8443`) is taken as every port of the host, a wildcard (`*`,
`*.dev.test`) matches nothing, and an entry that is not a host alone
(`https://dev.test`, `dev.test/x`) is left out; the app says each of these
on stderr.

### Proxy connections

`--proxy` is never remembered either, and the app says on stderr which
proxy it uses (its credentials, which come from the command line alone,
never). Every connection the main process makes for the SWF goes through
it: http and https loads, policy files, sockets and an AIR application's
WebSockets. TLS is the app's own, over the tunnel, so certificates are
checked as without a proxy. The app still resolves a host itself, to tell
whether it is on this machine or your network, which a SWF from the
internet may not reach without a policy file there, and then asks the
proxy for the address it judged. A host this machine cannot resolve, such
as a `.onion` or a host on the network behind the proxy, is sent to the
proxy by name instead. The proxy looks the name up again for each
connection, and whoever controls the name can point it at a machine
inside the proxy's network between one connection and the next. So a
policy file there does not count, and a SWF reaches such a host, even
its own, only if you name it: `--ignore-policy-files=intranet.example`.
A `.onion` or `.i2p` name cannot be pointed elsewhere, so a SWF from one
reads its own host without the switch; any other host still needs it.
A SWF from such a host otherwise counts as one from the internet. A
proxy that fails or refuses is a
failed load or socket to the SWF, and a line on stderr saying why. An HTTP
proxy that allows `CONNECT` only to port 443, as Squid does by default,
refuses plain http and sockets on other ports.

### Camera and microphone permissions

The desktop app asks before a movie uses your camera or microphone. The dialog
names the top-level movie's source and the requested kind, camera or microphone.
A loaded child movie uses that same attribution. Devices have numbered
placeholder names until their real labels are available. The window title
shows active capture. View › Stop Camera and Microphone stops both until
the movie is reloaded. Consent is cleared when the movie or page closes.
If a movie freezes while stopping capture, the app terminates its renderer
to release the devices and offers to reload it. A responsive page awaiting a slow device is allowed to
finish opening, then stops the late stream; the title stays marked until closure
is confirmed. On macOS, system permission is required as well.

[apps/desktop/README.md](../apps/desktop/README.md) has the rest: the menus,
the sandboxes in full, sockets, files and AIR applications.

## Desktop troubleshooting

For files or servers a SWF cannot access, start with
[networking and permissions](#desktop-networking-and-permissions).
For an older cached SWF, see [clearing the HTTP cache](#http-cache).

### Software rendering and headless systems

The player draws with WebGL 2. Where Chromium takes no GPU, because there
is none or its blocklist refuses the one there is, as on a server, a CI
runner or a virtual machine, nothing draws and the app says so on stderr.
`--software-gl` draws with SwiftShader, Chromium's GPU on the CPU, instead.
Chromium calls SwiftShader unsafe for untrusted content, as it compiles code
in the GPU process, which on Linux runs outside Chromium's sandbox, so use it
for SWFs you trust.

On a server with no display, run the app under Xvfb, whose only GL Chromium
refuses:

```sh
xvfb-run -a npx @swf2es/desktop --software-gl --trace movie.swf
```

Where a Wayland session is about (`WAYLAND_DISPLAY`, or
`XDG_SESSION_TYPE=wayland`), Electron goes to it rather than to Xvfb: add
`--ozone-platform=x11`.

### File-name casing on Linux

On Linux, a local file a SWF or an AIR application names that is not there
as named is found as Windows and macOS find it, ignoring case, so content
made there finds its files whatever case it names them in. Where two names
in a directory differ only in case, neither is taken.

### Run from a checkout

In a checkout of the repository the app runs from its sources:

```sh
pnpm build
pnpm --filter @swf2es/desktop start movie.swf
```

## Play an AIR application in a page

### Load an AIR package

The element also plays an AIR application from its package (`.air`), a
ZIP of its folder, or the files of one. `openAirApp` finds the
descriptor: the package's `META-INF/AIR/application.xml`, or else the
shallowest `*-app.xml`. `loadAir` then plays its content SWF under AIR's
API and the application sandbox, as adl does:

```js
import { openAirApp } from "@swf2es/web";

const response = await fetch("/games/MyGame.air");
const app = openAirApp(new Uint8Array(await response.arrayBuffer()));
const movie = document.querySelector("swf2es-player");
movie.addEventListener("airexit", (e) => console.log("exit", e.detail.code));
await movie.loadAir(app, { arguments: ["--level", "3"] }); // InvokeEvent's arguments
```

### Application files and storage

The application's files are held in memory. `File` sees them under its
directory, `FileStream` reads them (at once, or over frames with
`openAsync`), `app:` and `file:` URLs into it load from there, and any
other URL goes to the network as a page's would. Its own directory is
read-only, as an installed application's is. What it writes elsewhere,
in its storage directory (`app-storage:`) or the user's directories, is
kept in the browser's IndexedDB by the application's id, and is there
the next time the page plays it; `loadAir(app, { keepFiles: false })`
keeps it in memory alone, for that play. `File.createTempFile()` and
`File.createTempDirectory()` make theirs in its cache directory
(`File.cacheDirectory`, `/cache`), kept the same way until it deletes
them, as AIR leaves them for the application to delete.
`EncryptedLocalStore` keeps its items in IndexedDB too, by the
application's id: a page has no keychain to encrypt them by, and the
browser keeps them as it keeps the site's other data.
The element is its one window, at the descriptor's size, and
`flash.display.Screen` has the one screen the page is on (`window.screen`);
the play page opens `.air` and `.zip` files too.

### HTTP error responses

A `URLLoader` or `URLStream` whose response tells an HTTP error (404, 500)
gets the response's body in an AIR application, here and in the desktop
app, as in AIR: with a listener for `httpResponseStatus` added before
`load`, the load completes, the body its `data`; without one it ends in
`ioError`, the body in `data` all the same. A SWF that is no AIR
application gets `ioError` and no data, as in Flash Player.

### Standalone AIR SWFs

A SWF played on its own that names a class only AIR has, such as
`NativeApplication` or `File`, plays as an AIR application too: the
browser's Flash Player would refuse it (VerifyError #1014). Its directory
holds it alone, and its `app:` URLs load any other file from beside it on
the server. Storage for a fetched SWF is keyed by its origin and pathname
under a `url:` prefix (ignoring query strings and fragments); bytes and
`blob:` loads keep files and `EncryptedLocalStore` items in memory only.
Fullscreen still honours `allowfullscreen` and `allowfullscreeninteractive`,
and `air.net.WebSocket` is disabled unless the page sets
`configure({ autoAirWebSockets: true })` or supplies `webSockets`.

### Run on the desktop

The [desktop app](#play-a-swf-on-the-desktop) runs an AIR application from
its descriptor on disk instead, with the real file system, sockets, WebSockets and the
network, as adl runs one:

```sh
npx @swf2es/desktop app.xml [root-dir] [-- arguments...]
```

The descriptor's first window's content SWF plays from `app:/`, at the
descriptor's size and with its title; the arguments after `--` reach its
InvokeEvent, and `flash.display.Screen` has the system's displays, their
`colorDepth` counted as AIR counts it (32 for true colour, where the
system says 24). File › Open, or a descriptor dropped on the window, runs the
application too, from its own directory; the app asks first, as an
application reaches your files and the network unasked.

## Sockets and files

### TCP over WebSocket relays

A browser cannot open TCP connections. Each `flash.net.Socket` goes
instead through a WebSocket relay that you run, for example
[websockify](https://github.com/novnc/websockify), which carries binary
frames to the server:

```js
configure({
  socketProxy: [{ host: "server.example", port: 9000, proxyUrl: "wss://relay.example/9000" }],
  // or a function: (host, port) => `wss://relay.example/${host}/${port}`, null to refuse
});
```

A player you set up yourself takes `socket:` from
`webSocketSocketHost(urlFor)` (`@swf2es/player-hosts/websocket`). In node,
`nodeSocketHost()` (`@swf2es/player-hosts/node`) connects directly, once
the server's socket policy allows it, as Flash Player asked (see [Play in
node](#play-in-node)), and so does the desktop app, through its main
process; both send each write
at once, without Nagle's algorithm, unless an AIR SWF set `tcpNoDelay`
to false before it connected. An embedder with a transport of its own
gives it as `configure({ sockets })`; its `connect(host, port, events,
options)` gets `options.noDelay` where the SWF set `tcpNoDelay`.

### SecureSocket and TLS

`flash.net.SecureSocket` works in node and the desktop app. The desktop
asks for the same host-and-port permission as a plain socket, then checks
the TLS certificate against the original hostname, including through a
proxy. It exposes the peer's `X509Certificate` and distinguished names.
A SWF can add DER certificates with `addBinaryChainBuildingCertificate`;
they apply only to that Socket. In AIR mode, a self-signed leaf requires the application to
accept AIR 51's cancelable `certificateError` event explicitly; Flash Player mode refuses it. Expired,
wrong-name and broken-chain certificates are refused.

#### TLS relay configuration

In a browser, SecureSocket goes through a relay of its own that is the TLS
client: it connects to the server with TLS, validates the server's
certificate, and carries the plaintext to the page over `wss://`, in binary
frames as a plain socket's relay does. It is opt-in, apart from
`socketProxy`, in the same forms:

```js
configure({
  secureSocketProxy: [{ host: "server.example", port: 443, proxyUrl: "wss://relay.example/tls" }],
});
```

TLS ends at the relay, so the trust is the relay's: the SWF sees
`serverCertificateStatus` "trusted" once the relay's WebSocket opens, and
`serverCertificate` is null. Certificates added with
`addBinaryChainBuildingCertificate` are still checked as DER, but they
never reach the relay, which validates against its own trust store. A
relay the page reaches over plain `ws://` is refused, unless it is on
`localhost`, `127.0.0.1` or `[::1]`, so the plaintext never crosses a
network. A relative `proxyUrl` resolves against the page's base URL, as
the WebSocket would resolve it. A refused or failed relay fails the socket
with IOErrorEvent #2031 and status "unknown".

#### Relay trust and failures

The relay must validate the server's certificate and host name. The name it
validates is its own configured target, not the host the SWF asked for, so
mapping each host and port to the relay for that server is the page's
responsibility. [websockify](https://github.com/novnc/websockify)
validates from version 0.13.0 with `--ssl-target` (with Python's default
context: the system's CAs and the target's host name); older versions do
not. websockify accepts the WebSocket before it connects, so a server it
cannot reach or validate shows up as a connect, then a close, not an
IOErrorEvent: in between, `serverCertificateStatus` reads "trusted", and
what the SWF writes on connect goes to the relay, which drops it. No
byte from a server it refused reaches the SWF. A relay that connects
first and accepts the WebSocket only then fails as Flash does. Without
`secureSocketProxy`, `SecureSocket.isSupported` is false. A player you set up yourself gives
`webSocketSecureSocketHost(urlFor)` (`@swf2es/player-hosts/websocket`) as
its SocketHost's `secure`; any other `SocketHost` may implement that
capability itself.

### AIR WebSockets

An AIR application opened with `loadAir()` uses the page's own `WebSocket`
for `air.net.WebSocket`. Standalone SWFs promoted to AIR require
`configure({ autoAirWebSockets: true })` or an explicit `webSockets` host.
An embedder whose page may not connect, as the desktop app's, whose main
process holds the connections, gives a `WebSocketHost` of its own as
`configure({ webSockets })`: its `connect(url, protocols, events)` opens
a connection, tells `events` its `open`, `message`, `close` and `error`,
and returns its `send` and `close`.

### File dialogs

FileReference and FileReferenceList use the browser's file chooser. Saving
uses the File System Access picker where available, or a Blob download;
uploads and downloads use the player's host fetch. A custom embedder can
supply `configure({ fileHost })` (`FileHost` from `@swf2es/player`), or set
`fileHost: null` to make dialogs cancel. The desktop app supplies native
dialogs. Browser dialogs require a recent user click or keypress.
