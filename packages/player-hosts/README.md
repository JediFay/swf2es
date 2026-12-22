# @swf2es/player-hosts

Optional hosts for the [swf2es](https://github.com/swf2es/swf2es) player,
each a subpath of its own, so that a page loads only what it uses.
[`@swf2es/web`](https://www.npmjs.com/package/@swf2es/web) uses those it
needs itself; this package is for a host built on `@swf2es/player`.

```sh
npm install @swf2es/player-hosts
```

- `@swf2es/player-hosts/capture`: `await browserCaptureHost()`, device
  enumeration without prompting and camera/microphone capture after browser consent.
  Pass it as `new Scripting(codegen, { capture })`; omitting it preserves
  the player's no-device behaviour. `lazyBrowserCaptureHost()` enumerates
  only when a SWF names Camera or Microphone, sparing every other SWF the
  browser's slow first enumeration at startup. A device the browser has not
  labelled yet, as before consent, is named `Camera`, `Camera 2`, `Microphone`
  and so on, never `""`, and its label replaces that once consent is given.
  Both return a `BrowserCaptureHost`: a `CaptureHost` with `refresh()`, which
  reads the devices again (call it after a grant the host did not ask for
  itself, as an embedder's own consent dialog), and `release()`, which stops
  its listening for device and permission changes; the player calls
  `release()` when it is destroyed.
- `@swf2es/player-hosts/indexeddb`: `indexedDbModuleCache()`, the compiled
  modules kept in IndexedDB for a page's next visit.
- `@swf2es/player-hosts/precompiled`: `precompiledModules()` reads what the
  `swf2es` command compiled ahead of time; `chainCaches()` puts a cache
  behind it.
- `@swf2es/player-hosts/websocket`: `webSocketSocketHost()`, flash.net.Socket
  over a WebSocket relay, and `webSocketSecureSocketHost()`, a SocketHost's
  `secure` for flash.net.SecureSocket over a relay that is itself the TLS
  client and validates the server's certificate. TLS ends at that relay:
  the SWF sees status "trusted" and no certificate, the certificates it adds
  never reach the relay, and a relay over plain `ws://` is refused unless it
  is on the loopback.
- `@swf2es/player-hosts/node`: `nodeSocketHost()`, flash.net.Socket over
  node's TCP and flash.net.SecureSocket over TLS, each once the server's
  socket policy allows it, as Flash Player asked, and to the address the
  policy was read at (`ignorePolicyFiles` asks none of the public hosts,
  or of the hosts it lists; `sandboxType: "localTrusted"` asks none
  anywhere), and `nodeWorkerHost()`,
  flash.system.Worker on worker threads. `nodeRasterThreads()` runs the CPU
  drawer's bands on worker threads (`@swf2es/player-hosts/node-raster-thread`).
  TLS uses node's default and system
  trust stores, plus certificates the SWF adds to that socket. `NodeNetwork`
  judges a SWF's requests and sockets by its sandbox and the sites' policy
  files, and `nodeMemory()` reports the process's memory for
  flash.system.System. The node entry also exports `tlsSocket()` for hosts
  that provide their own TCP routing and permission checks.
- `@swf2es/player-hosts/node-play`: `playInNode(swf, options)`, a SWF
  played headless in node, in real time or stepped by hand, its traces on
  stdout and as events, until `fscommand("quit")`, `System.exit` or
  `stop()`. Pass a `cpuDrawer()` from `@swf2es/player/cpu` as `drawer`
  for BitmapData draws and call `drawer.render(play.player!)` after
  `await play.ready` to capture a stage frame.
  `nodeFetchHost()` is the fetch it loads through, node's
  HTTP and file system judged by a `NodeNetwork`, each request sent to the
  address it was judged at.
- `@swf2es/player-hosts/policy`: Flash's cross-domain policy files, URL
  and socket: the parser, and what a set of them grants a SWF.
- `@swf2es/player-hosts/addresses`: where an IP address is, on this
  machine, a private network or the internet, and the ports no request
  reaches, as the desktop app and `NodeNetwork` rank them.
- `@swf2es/player-hosts/workers`: `webWorkerHost()`, flash.system.Worker
  on Web Workers, which run `@swf2es/player-hosts/web-worker`
  (`node-worker` is node's).
- `@swf2es/player-hosts/stage3d`: `stage3DCanvasHost()`, Stage3D's canvas
  layers in a page.

```js
import { playInNode } from "@swf2es/player-hosts/node-play";

const play = playInNode("movie.swf", { parameters: { level: "2" } });
play.on("trace", (line) => console.error("[swf]", line));
process.exitCode = await play.exited;
```

To measure and draw device fonts in node, pass
`deviceFonts: canvasFonts(createCanvas)` to `playInNode`. Import
`canvasFonts` from `@swf2es/player` and `createCanvas` from an optional
canvas package such as `@napi-rs/canvas`. The same provider handles
layout, bitmap draws and stage captures.

```js
import { indexedDbModuleCache } from "@swf2es/player-hosts/indexeddb";
import { chainCaches, precompiledModules } from "@swf2es/player-hosts/precompiled";

const moduleCache = chainCaches(
  precompiledModules("/movie.swf2es/manifest.json"),
  indexedDbModuleCache(),
);
// new Scripting(codegen, { moduleCache, ... })
```

An AVM1 SWF's player takes the command's modules alone: it never stores
one, so an IndexedDB cache would hold none, and it is asked nothing.

```js
const moduleCache = precompiledModules("/movie.swf2es/manifest.json");
// new Avm1(codegen, { moduleCache, ... })
```

`dist/thread/` holds copies of the modules a Web Worker loads, which
resolve without the page's import map.

Microphone capture uses a separate `capture-worklet.js` module beside the host.
Serve it with the other host files; the browser distribution includes it.
Capture still requires a secure context and browser permission.

The [guide](https://swf2es.dev/docs/) has more.

Apache-2.0 ([LICENSE](LICENSE)); the code from elsewhere in its copies of
the other packages, and its terms, in [LICENSE.third-party](LICENSE.third-party).
