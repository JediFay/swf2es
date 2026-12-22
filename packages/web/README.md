# @swf2es/web

Plays SWF files on any web page: the `<swf2es-player>` element,
`replaceFlash` and `watchFlash` for a page's Flash tags, and
ExternalInterface. It is the package to install for a page; it brings the
rest of [swf2es](https://github.com/swf2es/swf2es) with it.

```sh
npm install @swf2es/web
```

```html
<swf2es-player id="movie" src="movie.swf" width="800" height="600"
  scale="showAll" allowscriptaccess="sameDomain"></swf2es-player>

<script type="module">
  import { configure } from "@swf2es/web"; // defines <swf2es-player>

  // Optional: compiled modules are kept in IndexedDB for the next visit in
  // 64 MiB by default; a large game may want more, and `cache: false` keeps none
  // (an element's `cache="false"` keeps none for its own SWFs).
  configure({ cache: { maxBytes: 256 * 1024 * 1024 } });

  const movie = document.getElementById("movie");
  movie.addEventListener("error", (e) => console.error(e.detail.error));
  await movie.ready; // resolves once the SWF plays
</script>
```

After `await movie.ready`, use [`scripting(movie)`](https://swf2es.dev/docs/scripting-a-movie/)
to control named clips, construct classes and call public ActionScript 3
methods. For example, `const clip = scripting(movie).create("flash.display.Sprite")`
creates a Sprite you can add with `scripting(movie).root.addChild(clip)`.
Use `scripting(movie).getDefinitionNames()` to list the movie's definitions
and `scripting(movie).describe(clip)` to inspect its public properties and methods.
Listen for AS3 events with `const off = scripting(movie).on(clip, "click", fn)`.
Call `off()` to unsubscribe.
Wrap a class's own method with `scripting(movie).hook("game.Hero", "move", (call) => call.original(...call.args))`,
and pass a JavaScript function to ActionScript as `scripting(movie).fn(fn)`.
For an AS3 animation with no code, add `preloadas3="true"` to the element
before loading. The SWF needs no access to the page.

For ActionScript 1 and 2, use `const legacy = scripting(movie, "avm1")`.
Read and set variables, call methods such as `legacy.root.hero.gotoAndStop("walk")`
and listen with `legacy.onFrame(fn)`. Hear a clip's event beside the SWF's
own handler with `legacy.on(legacy.root.hero, "onRelease", fn)`, construct
a class with `legacy.create("game.Hero")` and pass a JavaScript function to
ActionScript as `legacy.fn(fn)`. Wrap one clip's function with
`legacy.hook(legacy.root.hero, "walk", (call) => call.original(...call.args))`,
or a class's method by its name, `legacy.hook("game.Hero", "walk", hook)`.
`legacy.describe(legacy.root.hero)` lists what an object has. Set `preloadavm1="true"` before
loading a timeline with no code of its own.

Or turn a page's Flash `<object>` and `<embed>` tags into players:

```js
import { watchFlash } from "@swf2es/web";

watchFlash();
```

For the page's scripts that look for Flash before they write its tags,
as swfobject does, `watchFlash` also lists Flash Player's plug-in,
"Shockwave Flash 32.0 r0", in `navigator.plugins` and its MIME types in
`navigator.mimeTypes`, after the browser's own entries;
`watchFlash(document, { plugin: false })` leaves it out, and
`replaceFlash`, which swaps only the tags there now, lists it only with
`{ plugin: true }`. A script that looks before `watchFlash` runs needs
`installFlashPlugin` first, from `@swf2es/web/plugin` in a classic script
ahead of it. The
[guide](https://swf2es.dev/docs/replace-the-flash-tags-on-an-existing-page/)
says how, and when to leave the plug-in out: some libraries pick their
SWF over HTML5 that works once they find Flash.

ActionScript 3 needs no setup: builtin.abc and swf2es's own playerglobal
ship with the packages. The packages are ES modules: serve them through a
bundler or an import map. The page must let them compile WebAssembly
(`'wasm-unsafe-eval'` under a CSP).

For SWFs that use Stage3D, `configure({ stage3D: true })` gives them a
Context3D on the built-in WebGL 2 backend (`@swf2es/context3d`, a
dependency). It is loaded by a dynamic import at a SWF's first
`requestContext3D`, so a page whose SWFs never ask carries none of it, and
such a SWF plays exactly as with Stage3D off. A page can give its own
surface factory, or a loader of one, in place of `true`; `false` or `null`
turns Stage3D off, the default, where `requestContext3D` reports
ErrorEvent #3702.

Where the browser holds a page's sound until the user's first click, the
element shows a "Click to unmute" button over the SWF and fires
`audioblocked`, then `audiounblocked` once the sound plays;
`unmuteprompt="false"` leaves the button to the page.

While a SWF loads, the element shows a loading screen over the stage:
swf2es's mark and a bar of the SWF's bytes, faded in only once the load
has taken a moment. A child in `slot="loading-screen"` replaces it, as
does a factory given as `configure({ loadingScreen })`, and
`loadingscreen="false"` or `configure({ loadingScreen: false })` turns it
off. The element fires `progress` events for the SWF's download either
way.

What the players write, a SWF's `trace()`, warnings and uncaught errors,
goes to the console by default. `configure({ logLevel })` takes `"off"`,
`"error"`, `"warn"`, `"info"` or `"debug"`, or an array of the levels to
write, and `configure({ logger })` sends the lines elsewhere.

A SWF's relative URLs resolve as Flash Player's plug-in resolved them:
against the page, or against the element's `base`, where `base="."` is
the SWF's directory and any other value is relative to the page. A page
that plays SWFs from elsewhere sets `relativeurls="movie"` on the
element, or `configure({ relativeUrls: "movie" })` for all of them, to
resolve them against each SWF's own URL. Like `base`, the attribute is
read when a movie loads; `replaceFlash` carries `base` from a Flash tag
but not `relativeurls`, which only `configure` sets for those players.

The [guide](https://swf2es.dev/docs/) covers the element's
attributes and options, workers, sockets, files, ExternalInterface and
precompiled modules.

Apache-2.0 ([LICENSE](LICENSE)).
