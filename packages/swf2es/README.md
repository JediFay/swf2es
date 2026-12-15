# swf2es

Plays SWF files on a web page from one `<script>` tag: the
`<swf2es-player>` element, `replaceFlash` and `watchFlash` for a page's
Flash tags, and ExternalInterface. It is
[`@swf2es/web`](https://www.npmjs.com/package/@swf2es/web) and the rest of
[swf2es](https://github.com/swf2es/swf2es) bundled into a folder of ES
modules that loads from a CDN, with nothing to install or build. A page
that has a bundler installs `@swf2es/web` instead.

```html
<script type="module" src="https://unpkg.com/swf2es@0.1.59"></script>

<swf2es-player src="movie.swf" width="800" height="600"></swf2es-player>
```

jsDelivr serves it too, at `https://cdn.jsdelivr.net/npm/swf2es@0.1.59`.
The module exports what `@swf2es/web` does. To call it, import it from the
same URL, so that the page has one copy:

```html
<script type="module">
  import { configure, watchFlash } from "https://unpkg.com/swf2es@0.1.59";

  // Optional: compiled modules are kept in IndexedDB for the next visit in
  // 64 MiB by default; a large game may want more, and `cache: false` keeps none.
  configure({ cache: { maxBytes: 256 * 1024 * 1024 } });
  watchFlash(); // the page's Flash <object> and <embed> tags become players
</script>
```

Players already in the markup start as the module loads, before any
script that imports it runs, so a page that configures its players adds
them from that script, after `configure`. To keep a player in the markup
out of the module cache, as a storage or consent policy may need, give it
`cache="false"`: it neither reads nor writes the cache, and makes no
database for it, while the page's other players keep theirs.

```html
<swf2es-player src="movie.swf" width="800" height="600" cache="false"></swf2es-player>
```

`watchFlash` also lists Flash Player's plug-in in `navigator.plugins`,
for the page's scripts that look for Flash before they write its tags
(`watchFlash(document, { plugin: false })` leaves it out; the
[guide](https://swf2es.dev/docs/#replace-the-flash-tags-on-an-existing-page)
says when to). A module runs only once the page has been read, after
such a script that looks as it loads, as swfobject does; for that one,
load `dist/plugin.js`, a classic script that lists the plug-in alone
(1.8 KB), before it, in each frame that looks:

```html
<script src="https://unpkg.com/swf2es@0.1.59/dist/plugin.js" crossorigin></script>
<script src="swfobject.js"></script>
```

## Relative URLs

A SWF's relative URLs resolve as Flash Player's plug-in resolved them:
against the page, or against the element's `base`, where `base="."` is
the SWF's directory and any other value is relative to the page. A page
that plays SWFs from elsewhere sets `relativeurls="movie"` on the
element, or `configure({ relativeUrls: "movie" })` for all of them, to
resolve them against each SWF's own URL. Like `base`, the attribute is
read when a movie loads; `replaceFlash` carries `base` from a Flash tag
but not `relativeurls`, which only `configure` sets for those players.

## Versions

Name a version in the URL. Until 1.0, a minor release (0.2) may change
what a page sees, so pin at least the minor version: unpkg's
`swf2es@0.1` takes 0.1's fixes as they are released, and redirects to the
exact version, whose files the page then loads together. On jsDelivr, pin
the exact version (`swf2es@0.1.59`): it serves a range without
redirecting, so the files the main one loads later would come from
whatever version the range names by then.

## What it loads

`swf2es.js` defines the element (1.8 MB, 0.7 MB compressed). The rest
lies beside it and loads as a page needs it: `codegen.wasm`, the
compiler, the renderer's chunk and the Flash Workers' host, a small one,
with the first player; `worker.js` only for a SWF that uses workers;
Stage3D's chunk only on a page that configures it.

## Content-Security-Policy

A page with a CSP needs, in `script-src`:

- the CDN's origin (`https://unpkg.com`);
- `'wasm-unsafe-eval'`, for its WebAssembly: the compiler, and the native
  code that draws and decodes;
- `'unsafe-eval'`, for the JavaScript the SWF's ActionScript is compiled
  to. Without it, only modules compiled ahead of time play: see
  [Compile ahead of time](https://swf2es.dev/docs/#compile-ahead-of-time).

and, for Flash Workers, `worker-src` with the CDN's origin and `blob:`: a
browser starts a worker only on a script of the page's origin, so swf2es
starts it on a `blob:` module of the page's that imports `worker.js`, and
a module worker's imports are held to `worker-src` too. If the policy sets
`connect-src` or `default-src`, the CDN's origin goes there as well, for
`codegen.wasm`, and so do the origins of the SWFs and what they load; if
it sets `style-src`, that needs `'unsafe-inline'`, for the element's
styles. For example:

```
script-src 'self' https://unpkg.com 'unsafe-eval' 'wasm-unsafe-eval'; worker-src https://unpkg.com blob:
```

## Cross-origin isolation

Only a SWF whose workers share memory (a shareable ByteArray, Mutex,
Condition) needs a cross-origin isolated page, served with
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: credentialless` (or `require-corp`: unpkg
and jsDelivr send `Cross-Origin-Resource-Policy: cross-origin`).
Elsewhere workers pass messages, and sharing throws an error that says
so.

## Hosting it yourself

The package's `dist/` folder is the whole of it (`npm pack swf2es`, or
`node_modules/swf2es/dist/` after `npm install swf2es`). Serve it as it
is, anywhere, and load `dist/swf2es.js` from it: its files find one
another by relative URL. Serve `.wasm` as `application/wasm`. From
another origin, send `Access-Control-Allow-Origin` as a CDN does.

The [guide](https://swf2es.dev/docs/) covers the element's
attributes and options, workers, sockets, files and ExternalInterface.

Apache-2.0 with the notices of what it bundles from elsewhere
([LICENSE](LICENSE), [LICENSE.third-party](LICENSE.third-party)).
