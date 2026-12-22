# The web embedding

`@swf2es/web` (`packages/web`) plays SWFs on any page, as Flash's plug-in
did and a browser extension will: a custom element, `<swf2es-player>`,
defined as the module loads, a function that swaps a page's Flash tags
for it, and a configuration the page sets once. It depends on the player
and on player-hosts, whose WebSocket relay carries flash.net.Socket.

The element (`element.ts`) takes an `<embed>`'s attributes, read as
Flash read them in `attributes.ts`: `src`,
`width` and `height` (a number is pixels, as an `<embed>`'s, anything
else a CSS length), `flashvars`, `scale`, `salign`, `wmode`, `bgcolor`,
`base`, `allowscriptaccess`, `allownetworking` and `quality`, and
`workers`, `unmuteprompt`, `relativeurls` and `cache` of its own ([Workers in the page](#workers-in-the-page)). Its
JavaScript side is `load(url | ArrayBuffer | Uint8Array)`, which plays a SWF in place of the
one playing; `ready`, which resolves once the SWF loading plays and
rejects with what kept it from playing; `destroy()`; and the events
`load`, `error` (the error in `detail`), `audioblocked`, `audiounblocked`
and `fscommand`, which also goes to the page's `<id>_DoFSCommand` as the
plug-in's did. Its size is its
attributes', or its SWF's stage, in `:host` rules the page's own styles
override. The host CSS properties `--swf2es-stage-width` and
`--swf2es-stage-height` give the intrinsic size in pixels when both
dimensions are positive. Desktop uses them to fit fixed-size movies.

A SWF with no code plays with no VM, unless it defines a
button or a text field: those take the pointer and the keys with no
script, as Flash's do, so such a SWF gets the VM its FileAttributes
name, Scripting or AVM1, with nothing to run in it. So does a SWF
with a sound of its own, a DefineSound or a stream's head
(`definesSound`): the timeline's sounds play through its VM's
SoundHost.

A browser holds a page's audio until the user's first click or key
(Chrome's autoplay rule), which Flash's plug-in never met. The player's
`AudioHost` tells the element when a sound waits on it (`blocked` and
`onBlocked`, `Player.audio`), and the element fires `audioblocked`,
shows a "Click to unmute" button over the stage (`unmute.ts`) unless
its `unmuteprompt` attribute or the page's `configure({ unmutePrompt })`
says not to, and fires `audiounblocked` as the device runs, or as the
SWF that held it is destroyed or replaced. The browser lets the device
resume only within the user's gesture, so the button's click calls
`AudioHost.resume` in its own handler, and stops there: the SWF and the
page's listeners never hear it. The click gives the element the focus
the button took, so the SWF keeps the keys and is not deactivated, and
the button hides only as the device runs, so a click the browser does not
count leaves it. A press or key anywhere else on the element is a gesture
too, and resumes a suspended device in a capturing listener, before the
host has told it as held as well as after, the SWF hearing it as ever.

Relative URLs resolve as Flash Player's plug-in (PepperFlash 32)
resolved them, one base for the whole player: AS3's and AVM1's, the
loaded SWFs' as the main one's, their loads, network requests, AVM1's
ImportAssets and getURL's windows alike (`attributes.ts`'s
`relativeBase`). Without `base` it is the page's URL, not the SWF's: a page at /page/ playing
/swf/main.swf has `loadMovie("child.swf")` and `new
URLRequest("child.swf")` load /page/child.swf. `base="."` is the SWF's
directory, and any other `base` resolves against the page's URL
(`base="assets/"` is /page/assets/). A loaded AVM1 movie's `_url` is
the URL it came from. A base's query and fragment are no directory
(`play.php?file=/games/a.swf`, `#/game/5`), and a page with no path, a
blob: or data: one, gives no base: each SWF's own URL then.

That is the default, for a page that embeds its own SWFs, its own
`<swf2es-player>` or Flash tags `replaceFlash` and `watchFlash` swap. A
player that re-hosts SWFs from elsewhere, whose page is not theirs,
takes their own URLs instead, as Flash's projector did: AS3's each
against the SWF that asks, AVM1's against the main SWF. The element's
`relativeurls` attribute chooses, `page` or `movie`, else the page's
`configure({ relativeUrls })`, else `page`; the site's player and the
desktop app configure `movie`, the split chosen in #1085. The element
reads `relativeurls`, as it reads `base`, when a movie loads; a change
while it plays waits for the next load. `replaceFlash` carries a Flash
tag's `base`, which Flash had, but no `relativeurls`, which it had not:
`configure` sets that for such players. A Flash Worker gets the
player's base with its other settings.

## Showing a player

`playback.ts` shows a player in the element: a `RenderView` whose
screen is the element's box taken into stage coordinates, and whose
resolution is the device's pixels to a stage pixel, so the canvas covers
the box and the view's pointer mapping, which reads the canvas's box, holds
for every placement. As in Flash, what lies past the stage's edges shows
in showAll's and noScale's margins, and a press there reaches the stage at
coordinates past its edges (negative to the left and above); the stage
keeps the SWF's size. exactFit, which leaves no margin, keeps a canvas of
the stage's size stretched by CSS. `layout.ts` places it as Flash's plug-in did:
showAll fits the stage whole, noBorder fills the element and crops,
exactFit stretches it, noScale leaves it its size, and `salign`'s T, B,
L and R hold the edges they name, the stage centred along an axis that
names neither; one that names both is held by its top or left edge, as
adl holds it with Stage3D and without (and as Ruffle does). A SWF whose header's frame does not start at (0, 0) is
placed by its frame all the same, as the projector and adl place it in
every mode and alignment: the stage's size is the frame's, its coordinates
stay the SWF's, the root at (0, 0), and the viewport is moved by the
frame's corner (`Player.originX`, `originY`), so the corner shows where a
stage's (0, 0) would and the pointer there is at the corner's coordinates.
A SWF a `Loader` loads is not moved by its frame. A stretched stage is drawn as fine as its finer axis
needs; no side passes 4096 device pixels. A ResizeObserver places it
again as the element changes, and each animation frame checks
`devicePixelRatio`, which a move to another display or a zoom changes.
`wmode="transparent"` draws no background, so the page shows through;
otherwise the stage's colour, `bgcolor`'s if given, fills the element
around the stage too. Each animation frame advances the player by the
time passed and draws when `changes` moved or the element did. The keys
go to the element, focusable and focused as it is pressed, as a plug-in
had them only while focused.

A SWF's `Stage.displayState` reaches the element as the player's
`FullScreenHost` (see [Full screen](services.md#full-screen)): the
Fullscreen API on the element, allowed by `allowfullscreen` and
`allowfullscreeninteractive` as Flash's plug-in read them, an AIR
application opened with `loadAir` needing neither (a standalone SWF promoted to
AIR still honours those attributes), and asked only while the browser counts a
user's gesture (`navigator.userActivation`), since a request it would turn
down must throw in the setter. `fullscreenchange` tells the player what it
did not ask for, the user's Esc or the page's own `requestFullscreen()` on
the element, and a request the browser rejects after all leaves the stage
normal again. `configure`'s `fullScreen` replaces all of it with the
embedder's window. In full screen with a `fullScreenSourceRect`, the
canvas is that part of the stage alone, fitted to the box and centred
(`sourceViewport`), the box's margins its background; in noScale the stage
is then the rect's size, else the box's.

It draws by the stage's quality (`Player.quality`): the element's
`quality` attribute at the start and as the page changes it, then what a
script sets, `Stage.quality` or AVM1's `_quality`, from the next frame.
Flash draws edges aliased and smooths no bitmap at low, a Bitmap's or a
bitmap fill's that asks for it among them, and supersamples on a grid
of 2×2 at medium and 4×4 at high and best (the `stage-quality-*` cases).
The canvas is not multisampled; the buffers the stage is drawn into
are, resolved onto it, but at low, where `RenderView.quality` also
smooths no bitmap. Medium and high are the GPU's multisampling, which
costs the GPU memory and bandwidth but no shading: supersampling, 4 or
16 times the pixels, would cost more than the edges show. The stage's
buffers and the filter and blend layers take 4 samples at medium, 8 at
high and 16 at best, as many as the GPU allows (`RenderView.samples`),
remade at the next frame. Flash covers an edge with 16 at high; 8 look alike but on
the longest, shallowest edges, at half the memory, and best takes 16.
Every sample costs its pixels 8 bytes, colour and depth-stencil, so a
canvas larger than about 1080p takes fewer (`fittingSamples`: what fits
256 MB, 4 at least): 8 at 1440p, 4 at 4K. A screen whose pixels are
finer than CSS pixels takes fewer for each of its own (`denseSamples`): at
a device pixel ratio of 2 or 3, 4 for 8 or 16, as many as cover a stage
pixel with what one takes; a stage only zoomed takes the quality's. A
BitmapData's draw at low quality smooths no bitmap either.

## The page's configuration

Fills and lines are drawn through `@swf2es/native/render`. Each
`RenderView` makes a `Tessellator` of its own, which compiles the render
module as it is made, unless it is given one (`fillTessellator`), and
disposes its Wasm scratch with itself. Where the page cannot load or
compile the module, the view throws and the SWF does not play, the
element saying why. A shape layer's fills are tessellated in one call
into one position and one index buffer (`packages/native/README.md`); a
fill the tessellator refuses (not finite, malformed or past its memory)
is left out. The renderer's geometry owns its buffers independently of
Wasm scratch, including for context restoration.

`configure` (`config.ts`) sets what every player on the page shares:
`libraries`, the URLs of a builtin.abc and a playerglobal.abc to load in
place of those swf2es ships (`builtinLibrary` and `playerglobalLibrary`),
either optional; `codegen`, codegen.wasm's URL, by
default what the import map gives `@swf2es/codegen/codegen.wasm`;
`socketProxy`, a function from a socket's host and port to a WebSocket
relay's URL or a list of them as Ruffle's, a socket without one refused
with #2031; `secureSocketProxy`, the same for SecureSocket, its relays the
TLS clients (services.md, "Secure sockets"), which SecureSocket.isSupported
follows; `sockets`, a SocketHost of the embedder's own that takes the
relays' place, as the desktop app's, which reaches TCP itself;
`webSockets`, a WebSocketHost of the embedder's own for
`air.net.WebSocket` in place of the page's WebSocket, as the desktop
app's, whose page has no network (`autoAirWebSockets` opts standalone SWFs
promoted to AIR into the page's WebSocket, off by default); `fetch`,
an embedder's fetch in place of the browser's for what the SWFs load and
for the SWF the element plays (purpose `movie`; `fetching.ts`), with
`loadPolicyFile`
and `sandboxType` for the player, as the desktop app judges requests by
Flash's sandboxes and policy files rather than CORS; `storage`, where
SharedObjects are kept in place of the page's localStorage; `relativeUrls`,
which the desktop app and the site's player set to `"movie"` (above); and
`cache`. The page fetches and compiles codegen.wasm once and the
libraries once, and each player instantiates the compiled module
and reads the same bytes. A player has a Codegen of its own: Scripting
resets the compiler it is given, and its domains' numbers are its own,
so two players on one instance would take each other's over. `cache`,
on by default, gives every player one IndexedDB module cache
(`player-hosts/indexeddb`, see [Caching modules](modules.md#caching-modules)),
in 64 MiB rather than the cache's own 256, as the page fills a visitor's
browser unasked; `{ maxBytes }` sets another size, which the desktop app
sets to 256 MiB, and `false` keeps none. The element makes it, and so
starts opening its database, once it has read a SWF that needs the VM,
while codegen.wasm and the libraries load. In headless Chrome a first visit loaded no slower for
it, its writes waiting for the page to be idle, and a repeat visit loaded
a SWF that only traces in 156 ms rather than 184, and as3pb in 185 rather
than 254. An element with `cache="false"` neither makes the cache nor
gives it to its Scripting (`moduleCacheOptions(false)`), so its SWFs
neither read nor write it and no database opens on its account, while
the page's other players share the one theirs made: a page whose players
are in its markup starts them as the module loads, before its scripts
could configure them, and a storage or consent policy still needs a way
out. No value of the attribute overrides a page's `cache: false`. The
opt-out is per element only: a module script has no `currentScript` to
carry an attribute on its tag, and a query on its URL would load a second
copy of the module beside the one the page imports.

The `drawer` setting defaults to `"auto"`. The view loads a CPU backend
asynchronously for `BitmapData.draw` of display objects. Set it to
`"gpu"` to keep those draws on WebGL and skip loading the CPU backend.
The stage still needs WebGL 2. See [choosing where to draw](bitmaps.md#choosing-where-to-draw).

## Player configuration details

The guide keeps setup examples short. These notes describe the timing,
persistence and compatibility behaviour behind the public options.

### API version selection

Flash ran a SWF, and everything it loaded, at its root SWF's API version:
a class or member of a later Flash Player than the root's version was not
there for its code, so an old SWF whose class named a getter of its own
`isPlaying` loaded, where a later root's would refuse it (VerifyError
#1053). The player runs every SWF at the latest API version by default,
which shows all of them whatever the SWF's version. `apiversion="root"`
on an element, or `configure({ apiVersion: "root" })` for all of them,
runs each at its root's, as Flash did: the root's version from its
header, and what it loads at the same; its workers run at the latest, as
they did in AIR. A number names a
root's SWF version instead, as `apiversion="12"`, for a SWF whose real
root was another, such as one a wrapper of another version loaded; and
`"latest"` the default. An AIR application stays at the latest with
`"root"`. Like `base`, it is read when a movie loads. Modules compiled
ahead of time are found only at the version they were compiled at
(`--api`; see [precompilation](../guide.md#compile-ahead-of-time)).

### Loading screen and logging

`loading-screen.ts` shows a screen over the stage from the moment a load
starts until the SWF plays, fails or another load replaces it: the
default is swf2es's mark and a bar of the SWF's bytes, as Ruffle's splash
shows its own. The whole screen fades in only after 150 ms, so a load
that is done by then shows nothing, and it sits on the stage's colour:
`bgcolor`, or the SWF's SetBackgroundColor once `readSwf` has run (before
the compile, most of a large SWF's wait), or Canvas before that, with
text dark or light against it; under `wmode="transparent"` it has no
background. It sits in a `loading-screen` slot, so a page's child in
`slot="loading-screen"` takes its place and keeps the page's CSS. A
`configure({ loadingScreen })` factory fills a fresh container in the
slot's fallback, in the shadow root, for each load, so the element's
children never change; a page's slotted child added later takes its
place, as fallback content gives way. Its `LoadingScreen` hears progress
and removal; what that code throws is reported as uncaught without
stopping the load. `fetchMovie` reads the SWF's body through the same
`FetchProgress` a SWF's loads use, and the element fires `progress` from
it whether a screen shows or not. A `Content-Length` the bytes outrun, as
a cross-origin gzip'd response's whose `Content-Encoding` is not exposed,
turns the total to 0 for the rest of the load. The `loadingscreen`
attribute decides per element, as `unmuteprompt` does, mid-load too,
where taken away and given back it conceals the load's view and shows
the same one again, so a factory is called at most once a load. The
built-in bar is the progressbar, so a page's slotted content keeps its own
semantics, and the player's box in the shadow root is `aria-busy` while it
loads; not the element's internals, which `attachInternals()` gives once
and a page's subclass may want.

`logging.ts` is the one way out for what the element and its SWFs write:
traces at info, what the player could not do at warn, uncaught errors at
error and the steps of a load at debug. `logLevel` is a threshold, or a
list of the levels to write and no others, worked out into a mask once
for each configuration `configure` makes, so a line costs a comparison
and a bit test; a value it does not know is warned of then, once a page
for each such value, which a page may configure again and again. A
`logger` may leave out levels, which are then not written. The default
logger keeps `trace()` on `console.log`, where the site's console and
the desktop app's `--trace` look for it. The player itself takes `print` for the
runtime and AVM1 and a `warn` for `Scripting`, which Context3D's
translated errors and what a SWF caught but the player did not support
go through, and a background worker posts its warnings to the primordial
as it posts its traces.

### Performance meter

The player's context menu has a "Show stats" item ("Hide stats" while it
shows), just above "About swf2es", that shows a small performance meter
in the player's top left corner. It shows the SWF's frames played a
second against its frame rate ("fps"), how many of them a second reached
the screen ("shown"), the player's ms in a frame (median and worst over
the last second), draw calls, the readbacks since it showed (how many
`readPixels` calls into an array and `getBufferSubData` calls, their total
wait and the longest; each waits for the GPU to finish what was queued
before it, and small bitmaps read back together are one), the JS heap where the browser
reports it, and the WebAssembly memories. The two frame figures part where the
display or the drawing cannot keep up: a SWF faster than the display, or
one whose drawing slows the display's frames, plays more than one frame
between two the browser shows and keeps its speed, and the frames in
between are never seen; so a 60 fps SWF on a display or GPU that
manages 30 a second shows "60.0 / 60 fps" and "30.0 fps" shown. Where
the host lags further still, the player plays one frame a display frame
and drops the time it cannot catch up, as Flash does, and "fps" falls
below the rate. With `configure({ interpolate: true })`, a second draw
of a move between SWF frames counts toward "shown" only. A 24 fps movie
can then show 48 fps while still playing 24. Choosing the item is the viewer's
choice and is kept in localStorage for every element of the origin; each
element applies it as its SWF starts, and the meter is off by default.
`performancemeter="false"` on an element leaves the item out and ignores
the kept choice, hiding a meter it showed. `configure({ performanceMeter:
false })` supplies that default where the element has no attribute;
`performancemeter="true"` overrides it. Removing an attribute reapplies the
page default and, where allowed, the stored choice. A script can show or hide the meter
with `element.performanceMeter = true` or `false` whatever the item, for
the page alone: it keeps nothing, so a page that wants its own control
remembered (the play page's Show stats button) writes the same key,
`swf2es.performanceMeter` set to `"1"`. While the meter shows, the menu
also has "Move stats", which moves it to the player element's next
corner, from top left to top right, bottom left and bottom right (in a
letterboxed or noScale player, a corner may be in the bars beside the
stage); Flash's menus have no submenus, nor has this one. The meter
never takes the pointer, in whichever corner. The corner is kept like
the choice to show it, under `swf2es.performanceMeterCorner` (none for
top left), and the opt-outs leave the item out too. A script moves it
with `element.performanceMeterCorner = "top-left"`, `"top-right"`,
`"bottom-left"` or `"bottom-right"`, for the page alone. The element
fires `performancemeterchange` (`event.detail.shown` and
`event.detail.corner`) as the meter shows, hides or moves. While hidden
it costs nothing: it hears no frames, runs no timer and leaves the WebGL
context alone. While shown, it counts draw calls by wrapping the
context's draw functions. Its background is 70% opaque, so the SWF shows
through, and each figure has a thin halo of the background colour to
keep it readable over white text or busy content; there is no backdrop
blur, which would cost the GPU every frame. A page can style it with the
custom properties `--swf2es-meter-font`, `--swf2es-meter-color`,
`--swf2es-meter-background`, `--swf2es-meter-border`,
`--swf2es-meter-muted` and `--swf2es-meter-opacity` (the background's,
from 0 to 1; 1 makes it opaque) on the element; by default it takes the
browser's light or dark colours. The opacity multiplies the background's
own alpha: a page whose background is already translucent, as `rgba(0,
0, 0, 0.6)`, sets `--swf2es-meter-opacity: 1`, or the box and the
figures' halo come out fainter still (and none at all for
`transparent`). In a forced-colours (high contrast) mode, which drops
the halo, the box is opaque.

### Frame statistics

A page can measure the player itself, as the meter does, by
setting `element.frameListener` to a function. After each animation frame
the player calls it with a `FrameStats` object: `time`, the frame's time
by `performance.now()`; `frames`, the SWF's frames it played, often 0
where the display runs faster than the SWF; `frameRate`, the SWF's rate
then; `play`, the ms those frames took (scripts, events, timeline and
sound); `drew`, whether it drew the stage; `draw`, the ms drawing took on
the CPU, with the little work just before it (keeping the text input's
focus, choosing samples again after a quality change), and 0 where it did
not draw; and `shown`, false for the frames a timer plays while the page
gets no animation frames, which draw nothing. `extraFrame` is true on
the second draw of a smoothed move between SWF frames, with `frames`
equal to zero. Tell a drawn frame by
`drew`, not by `draw`: a browser with a coarse clock (Safari's, or
Firefox's on a page that is not cross-origin isolated) may time a short
drawing as 0 ms. The same object comes each time, overwritten by the next
frame, so copy what you keep. There is one listener: setting it replaces
the one before. It holds across loads until set to `null`; without one
the player measures nothing, and the listener's own time is not counted
as the player's, so it does not change how frames are paced.
`element.wasmMemory` gives the bytes of the WebAssembly memories behind
the player: `codegen`, its compiler's, and `native`, the bitmap kernels',
tessellators' and decoders' on the page, which every player on it shares.
A Flash Worker's thread holds its own, which are not counted.
`element.gl` is the WebGL context it draws with, for counting draw calls.

### Stage3D profiles and resolution

With Stage3D on, a back buffer may be from 32 to 16384 pixels a side in
every profile, as Flash Player 32 and AIR 51 take one on a desktop GPU,
so a SWF that sizes its back buffer to its stage plays on a 2K or 4K
screen. `maxBackBufferWidth` and `maxBackBufferHeight` read 16384
whatever the GPU. Where the GPU allows less, the back buffer is drawn at
the largest size it allows and stretched to the size asked for; AIR
would read the GPU's own limit there and refuse larger sizes. In the
`baselineConstrained` profile AIR draws no back buffer larger than the
stage (Error #3710, or #3723 for SWFs before version 30); swf2es draws
it.

A back buffer configured with `wantsBestResolution` is drawn at the
screen's pixels: its size times `Stage.contentsScaleFactor`, which is the
page's `devicePixelRatio` (1 for an AIR application whose descriptor does
not ask for `<requestedDisplayResolution>high</requestedDisplayResolution>`,
as in AIR). `backBufferWidth`, `backBufferHeight` and `drawToBitmapData`
then count those pixels, the scissor rectangle stays in stage pixels, and
the canvas keeps its size on the page. The ratio holds the browser's zoom
too, which Flash kept apart as `browserZoomFactor` (1 here), so
`wantsBestResolutionOnBrowserZoom` adds nothing; a best-resolution back
buffer follows the ratio as the page is zoomed or moved to another screen,
and must be cleared again. It costs the ratio squared in memory: a
1920 by 1080 back buffer at a ratio of 2 is 3840 by 2160, 33 MB for each
of its colour, depth and stencil, and the canvas's two buffers, about
130 MB, and 265 MB more in multisampled buffers at 4x antialiasing; one of
3840 by 2160 at a ratio of 2 is four times all that.

Every Stage3D profile is served, from `baselineConstrained` to
`standardExtended`, `requestContext3DMatchingProfiles` taking the best
asked for, as Flash does on a desktop GPU. The standard profiles run AGAL 2
and 3 programs (conditionals, derivatives, depth output and their larger
register files), half-float textures and up to four colour outputs at once;
the packed 16-bit formats work in every profile. Instanced drawing, which
only AIR has, is not there yet.

## Workers in the page

`workers`, on by default as Flash had them, gives each player a
`webWorkerHost` (`player-hosts/workers`, see [Workers](services.md#workers)); the
element's `workers` attribute, `"true"` or `"false"`, decides for its own
SWFs over the configuration, and off, `Worker.isSupported` is false. A
player's host starts Web Workers ahead only for a SWF whose ABCs name
`WorkerDomain` (`workers.ts`), and the element awaits them before the SWF's first
frame, as Crossbridge's start a worker and wait for it in one script, for
ten seconds at most, so that a script that never says it loaded keeps
no SWF from playing; a
SWF that names no worker starts none, and one that a loaded SWF starts
later starts as it is asked for. The workers started ahead are the
page's, shared by its players, and go ten seconds after the last player
that used them does, the element's destroy among them. A host's
`ready` waits for each worker it started ahead though another player's
host took it before it loaded. The element imports
`player-hosts/workers` only when a SWF has workers, so a page whose
import map does not name it plays its SWFs without them.

A Web Worker sees no import map, so the worker script is
`player-hosts`' `dist/thread/`: `build-thread.ts`, after tsc, copies
`web-worker.js` and every module it imports, from player-hosts and the
packages under it, with each bare specifier made a relative path inside
the tree. The tree resolves wherever the package is served, under a
page's import map, from a CDN or from the desktop app as it serves the
packages, at the cost of its 3.9 MB loaded again by
the workers; `webWorkerHost` finds it beside its own module.
`workerUrl` names another script, a bundler's. A browser starts a
worker only on a script of the page's origin, and throws SecurityError
for another's, so a script from another origin starts through a `blob:`
module of the page's whose one line imports it: the script needs CORS,
as a CDN serves it, and a Content-Security-Policy that names
`worker-src` (or `script-src`) must allow `blob:`; where it does not,
the worker never runs, and the player reports its thread's failure
(where the browser refuses at once, `Worker.start` throws 3807). Shared memory
needs a cross-origin isolated page, which the demo site and the desktop
app are (see [docs/workers.md](../workers.md)); elsewhere workers pass
messages, and sharing memory with one throws the error that says so.

## ExternalInterface in the page

ExternalInterface (`external.ts`) speaks Flash's protocol, but takes
every call from a SWF as data. playerglobal's `call` first offers the
JavaScript it writes, `name(args)` inside `__flash__toXML`, which writes
an object's keys unquoted, as Flash's did, so a SWF's key such as
`a:(code),b` would run in the page: the host declines every one, and
playerglobal sends the call as an XML invocation instead. Its name is
read as written, unescaped, up to the first
`" returntype="xml"><arguments>`,
which the arguments after it cannot move, and its arguments parsed as
data. A name that is a path, `a.b.c` give or take spaces, is the
function that path finds, called on what holds it. Any other name, an
inline function's source as pages wrote them (`function(){return
window.location.href;}`), is evaluated alone, `(name)`, as the code the
SWF gave it to be, and what it gives applied to the arguments, without
an object for `this`; the arguments never reach eval.

A callback the SWF adds becomes a method of the element, called with an XML invocation
and answered in XML, so the page gets plain arrays and objects back,
synchronously, as from Flash; one that throws is reported and throws
"Error calling method on NPObject" into the page, an `<exception>`,
which marshallExceptions sends, throws its message, and one the page
kept after the SWF stopped does nothing. A callback whose name the
element already has, its own methods' or the DOM's (`destroy`,
`getAttribute`, `dispatchEvent`), or one of the protocols other code
looks for on any object (`then`, which would make the element a
thenable, `toJSON`, `handleEvent`), is refused with a warning, and the
element calls its own internals as `#private` methods and the DOM's
through functions taken as the module loads, never looked up on itself.
A value met again inside itself crosses as null, where Flash recursed
until its stack ran out.

`allowscriptaccess` is `always`, `never`, or by
default `sameDomain`, the calling SWF's origin the page's, an opaque
origin (including `blob:`, `data:` and `load(bytes)` without an explicit
`base`) no one's; a SWF it denies finds ExternalInterface unavailable and
its fscommand dropped, `available` false and a call throwing #2067, as
Ruffle has it, where Flash's plug-in threw a SecurityError.
`allownetworking` is `all`, `internal`, which takes ExternalInterface,
fscommand, navigateToURL and sendToURL away (Scripting's `sendToUrl`), or
`none`, which takes every fetch, socket and WebSocket too; Flash threw SecurityErrors for them, where
here they fail as networks do. `objectID` is the element's id, else its
name, as the plug-in's was the `<object>`'s id or the `<embed>`'s name.

## Replacing Flash tags

`replaceFlash(root)` (`replace.ts`) finds the Flash tags under `root`:
an `<object>` or `<embed>` of Flash's type, an `<object>` of its ActiveX
class, or one whose movie is a .swf. Each outermost one is replaced by
an element carrying what it and the Flash tags nested in it as
fallbacks say, the outer first: an IE `<object>`'s `<param>`s, then an
inner `<embed>`'s attributes for what those left out; and its id, name,
class, style, width and height, so the page's scripts and styles find
it. `watchFlash(root)` does it again for each tag the page adds later,
or makes Flash later by setting its src, type, data, classid or a
`<param>`'s value, until it is stopped. Where there is no
`customElements` registry, as in an extension's isolated world, where
it is null, the element is not defined and replaceFlash replaces
nothing.

## Letting go

`destroy()` (or the element's removal from the page, a microtask later,
so that a move is not one) releases everything a load holds: the
animation frame, the ResizeObserver, the pointer and keyboard bindings,
the renderer, which loses its GL context as it goes, the callbacks on
the element, the fetch of the SWF itself, and the player through
`Player.destroy` (see [Shutting down](services.md#shutting-down)): its
SharedObjects written, its sounds and AudioContext, its sockets and
fetches. A load that is still under way when the next load
or a destroy comes stops at its next step, and what it made is let go.

## Tests and what is missing

`tests/web/run.ts` plays a page in headless Chrome with two elements,
for two of the player tests' SWFs, and two Flash tags for
replaceFlash, a nested `<object>` and `<embed>` and an ActiveX
`<object>` with `allowScriptAccess` never, at two device pixels a CSS
pixel. It checks that each boots and draws (from a screenshot), the
tags' parameters, ExternalInterface both ways and none where it is
denied, a SWF's callbacks named `destroy`, `getAttribute` and
`dispatchEvent` refused, an object key written as code not run, one
fetch and compile of codegen.wasm and one fetch of each library, the canvas's size as the element widens, and that destroy and
removal let go: 20 elements made and destroyed leave no player and no
codegen instance after a collection, no WebSocket or AudioContext
open, and the heap within 256 KB of each. Full screen: a click's
handler refused without `allowfullscreen`, entering with it, the source
rect's canvas on the screen, the stage told as the browser leaves, a
request with no click refused, and the screen given back on destroy.

An AS3 SWF's scripts see the element's `scale` and `salign` as Stage's
scaleMode and align, and what they set there places the stage again; in
noScale the stage is the box's size, and Event.RESIZE follows it.

Not done yet: AVM1 custom context menus are not implemented; a
`javascript:` URL from navigateToURL never runs, allowed or not; and
`document[name]`, which found an `<embed>` by its name, does not find
the element. Nor can a page give the element modules compiled ahead of
time yet: its only cache is `cache`'s IndexedDB.

## A browser extension, later

A content script's isolated world has no registry (above), so the element
must be defined in the page's main world, where the page's
Content-Security-Policy applies to it. The player evaluates the modules it
compiles with `new Function` (on JavaScriptCore, as Blob URLs' scripts
where `blob:` is allowed, else by `Function` too),
and codegen is WebAssembly, so a page needs `'unsafe-eval'` and
`'wasm-unsafe-eval'` in its script-src, which an extension cannot lift for
the page, unless every module is compiled ahead of time and imported (see
[Pages without 'unsafe-eval'](modules.md#pages-without-unsafe-eval)). A page
with `object-src 'none'` had no Flash tags that worked, but replaceFlash
swaps them all the same. And under a CSP without eval, inline-function
calls come to nothing, but a call by a path still reaches any function
a global path names, `eval` itself among them: script access is the
page's whole, as it was in Flash.
