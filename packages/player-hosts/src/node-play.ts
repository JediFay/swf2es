// A SWF played headless in node, as a standalone player plays it: its
// scripts, timeline, loads, sockets and Workers, frames played in real time
// or stepped. A host may supply a drawer for BitmapData.draw and capture
// the stage on demand. Requests and sockets are judged as Flash judged them
// (node-network.ts), its trace() goes to stdout, and fscommand("quit") or
// System.exit ends it.
import { EventEmitter } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import { createCodegen } from "@swf2es/codegen";
import {
  type ApiVersionOption,
  Avm1,
  builtinLibrary,
  type DeviceFontProvider,
  type Drawer,
  type ExternalInterfaceHost,
  type FetchHost,
  type FetchResult,
  fileAttributes,
  type PlatformCapabilities,
  Player,
  playerglobalLibrary,
  Scripting,
  type SharedObjectStorage,
  type SocketHost,
} from "@swf2es/player";
import {
  NodeNetwork,
  type NodeNetworkOptions,
  type NodeSandboxType,
  nodeMemory,
  nodeSocketHost,
  nodeWorkerHost,
  redirectOf,
} from "./node.js";
import { collectBetweenFrames, collectionDue } from "./node-collect.js";
import { forbiddenHeader } from "./policy.js";

export interface NodePlayOptions
  extends Omit<NodeNetworkOptions, "swf" | "sandboxType" | "onRefused"> {
  /**
   * The SWF's URL where it is given as bytes, for its sandbox, its
   * loaderInfo.url and its relative URLs: a file named movie.swf in the
   * working directory by default.
   */
  url?: string;
  /**
   * Its sandbox: by default "remote" for an http(s) SWF; for a local one,
   * "localWithNetwork" or "localWithFile" by its FileAttributes' UseNetwork
   * bit, as Flash Player and the desktop app chose. "localTrusted" reaches
   * files and the network with no policy file.
   */
  sandboxType?: NodeSandboxType;
  /** Its flashvars, loaderInfo.parameters: names and values, or a query string. */
  parameters?: Readonly<Record<string, string>> | string;
  /**
   * Where its relative URLs resolve, as a page's `base` parameter: against its own URL by default.
   */
  base?: string;
  /**
   * Frames a second: the SWF's own by default, as its scripts set it; a
   * number holds it there.
   */
  fps?: number;
  /**
   * Frames played before it ends, as if it quit; on and on by default. In
   * real time it may play a few more: Player.advance plays every frame due
   * in one call, as many as it takes to catch up (`frames` on the handle
   * counts what played). Stepped by hand, it ends at exactly this many.
   */
  frames?: number;
  /**
   * Whether frames play only as step() asks, for tests, rather than in
   * real time; getTimer() and the timers then follow the frames, so each
   * run plays the same. Each step waits for the loads asked for before
   * it: one whose server never answers holds it until stop().
   */
  manual?: boolean;
  /**
   * Where trace() writes a line: stdout by default, null for nowhere (the "trace" event still
   * comes).
   */
  trace?: ((line: string) => void) | null;
  /**
   * Each error no script caught: on stderr by default, null for nowhere
   * (the "uncaught" event still comes). The SWF plays on, as in Flash.
   */
  onUncaught?: ((error: unknown) => void) | null;
  /**
   * Told why each request or socket was refused: on stderr by default,
   * null for nowhere.
   */
  onRefused?: ((message: string) => void) | null;
  /** fscommand's commands, besides the "fscommand" event; "quit" ends the player either way. */
  fsCommand?: ((command: string, args: string) => void) | null;
  /** ExternalInterface's host: none by default, where ExternalInterface.available is false. */
  externalInterface?: ExternalInterfaceHost;
  /** BitmapData.draw's renderer for display objects. A cpuDrawer can also render the stage on demand. */
  drawer?: Drawer | null;
  /** Measure and draw device fonts, for example with canvasFonts(createCanvas). */
  deviceFonts?: DeviceFontProvider;
  /** The fetch of what the SWF loads: nodeFetchHost, judged as Flash judged it, by default. */
  fetch?: FetchHost;
  /**
   * Its sockets: nodeSocketHost, each as its server's socket policy allows, by default; null for
   * none.
   */
  socket?: SocketHost | null;
  /** Whether flash.system.Worker runs on worker threads: true by default. */
  workers?: boolean;
  /**
   * Whether V8 collects its whole heap between two frames as it grows, while the SWF has weak
   * frame listeners, whose objects V8's own collections never free: true by default. It stops the
   * thread for as long as the heap is large, whatever fills it, the host's own objects too.
   */
  collectGarbage?: boolean;
  /** Stage.quality to start at. */
  quality?: string;
  /** The API version the SWFs run at: "latest" by default. */
  apiVersion?: ApiVersionOption;
  /** Where local SharedObjects are kept: memory by default, for as long as it plays. */
  storage?: SharedObjectStorage;
  /** What Capabilities reports of the system. */
  platform?: Partial<PlatformCapabilities>;
}

interface NodePlayEvents {
  trace: [line: string];
  fscommand: [command: string, args: string];
  uncaught: [error: unknown];
  exit: [code: number];
}

/**
 * How often, at least, a real-time player is advanced: a display's rate, which Player.advance paces
 * by.
 */
const DISPLAY_RATE = 60;
const MAX_REDIRECTS = 10;
/** The bytes of "WorkerDomain", which a SWF that starts workers names. */
const WORKER_DOMAIN = Buffer.from("WorkerDomain");

let codegenModule: Promise<WebAssembly.Module> | null = null;

/** codegen.wasm compiled, once a process: each player instantiates it. */
function compiledCodegen(): Promise<WebAssembly.Module> {
  codegenModule ??= readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm")))
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((error: unknown) => {
      codegenModule = null;
      throw error;
    });
  return codegenModule;
}

/** A file's URL or a path as a URL: http, https and file URLs as given, anything else a path. */
function urlOf(text: string): URL {
  if (/^(https?|file):/i.test(text)) {
    return new URL(text);
  }

  return pathToFileURL(resolve(text));
}

/** Whether the SWF's code names WorkerDomain, so may start a worker; an LZMA one may. */
function namesWorkers(bytes: Uint8Array): boolean {
  let body: Uint8Array;
  try {
    switch (String.fromCharCode(bytes[0])) {
      case "F":
        body = bytes;
        break;
      case "C":
        body = inflateSync(bytes.subarray(8));
        break;
      default:
        return true;
    }
  } catch {
    return true;
  }

  return Buffer.from(body.buffer, body.byteOffset, body.byteLength).includes(WORKER_DOMAIN);
}

function memoryStorage(): SharedObjectStorage {
  const kept = new Map<string, Uint8Array>();
  return {
    get: (key) => kept.get(key) ?? null,
    set: (key, bytes) => {
      kept.set(key, bytes.slice());
    },
    remove: (key) => {
      kept.delete(key);
    },
  };
}

/**
 * A local file as the player takes one, from the real path it was judged
 * at: its bytes, status 0. Only a regular file of `max` bytes at most, so
 * that no device or endless file is read whole.
 */
async function readLocal(path: string, max: number, signal: AbortSignal): Promise<FetchResult> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) {
      return { bytes: null, status: 0, headers: [], local: true };
    }

    return { bytes: await readFile(path, { signal }), status: 0, headers: [], local: true };
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }

    return { bytes: null, status: 0, headers: [], local: true };
  }
}

/**
 * The fetch of what a SWF loads, through node's HTTP and file system, each
 * request and each of its redirects judged by `network` as Flash judged it
 * and sent to the address it was judged at (NodeNetwork.exchange); a
 * refused one fails, as the player's loads take a failed fetch. The
 * headers Flash let no SWF send are refused too.
 */
export function nodeFetchHost(network: NodeNetwork): FetchHost {
  return async (request, signal, progress) => {
    for (const [name] of request.headers) {
      if (forbiddenHeader(name)) {
        throw new Error(`swf2es: a SWF may not send the header ${name}`);
      }
    }

    let url = new URL(request.url);
    let { method, headers, body } = request;
    const purpose = request.purpose ?? "data";
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const grant = await network.allowRequest(
        url,
        purpose,
        headers.map(([name]) => name),
      );
      if ("refused" in grant) {
        throw new Error(`swf2es: ${grant.refused}`);
      }

      if (url.protocol === "file:") {
        return readLocal(grant.address, network.maxResponseBytes, signal);
      }

      // Where a redirect took it: the SWF is judged and named by that.
      const moved = url.href === request.url ? {} : { url: url.href };
      // An error's body only where it is asked for, as an AIR application's URLLoader reads it.
      const read = (status: number) =>
        purpose !== "send" &&
        ((status >= 200 && status < 300) || (!!request.errorBody && status >= 400));
      const response = await network.exchange(url, grant.address, {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? null : body,
        signal,
        read,
        max: network.maxResponseBytes,
        ...(progress && {
          head: (status, head, total) => progress.open({ status, headers: head, ...moved }, total),
          data: (chunk) => progress.data(chunk),
        }),
      });
      const next = redirectOf(url, response);
      if (next) {
        // As browsers do: a 303, and a 301 or 302 after a POST, go on as a GET without the body.
        if (response.status === 303 || (method === "POST" && response.status <= 302)) {
          method = "GET";
          body = null;
          headers = [];
        }

        url = next;
        continue;
      }

      return { ...response, ...moved };
    }

    throw new Error("swf2es: too many redirects");
  };
}

/**
 * A SWF playing headless in node (playInNode). Its events: "trace" for
 * each line trace() writes, "fscommand", "uncaught" for each error no
 * script caught, and "exit" once it ends.
 */
export class NodePlayer extends EventEmitter<NodePlayEvents> {
  /**
   * Resolves once the SWF has loaded and its first frame has played, or rejects where it could not.
   */
  readonly ready: Promise<void>;
  /**
   * Resolves with the exit code once it ends: fscommand("quit")'s 0,
   * System.exit's code, the `frames` option's 0 once they have played,
   * or stop()'s. Rejects where it could not start.
   */
  readonly exited: Promise<number>;
  /** The player, once ready. */
  player: Player | null = null;
  /** Its scripting, once ready, for an ActionScript 3 SWF; null for an AVM1 one. */
  scripting: Scripting | null = null;
  /** The network judge its fetch and sockets ask, once ready. */
  network: NodeNetwork | null = null;
  /** Frames played. */
  frames = 0;
  private ended = false;
  /**
   * The code it ends with once the script that asked returns: fscommand("quit")'s or System.exit's.
   */
  private quitting: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private busy = 0;
  private finish: (code: number) => void = () => {};

  constructor(
    swf: Uint8Array | string,
    private readonly options: NodePlayOptions = {},
  ) {
    super();
    let fail: (error: unknown) => void = () => {};
    this.exited = new Promise<number>((done, failed) => {
      this.finish = done;
      fail = failed;
    });
    this.ready = this.start(swf).then(
      () => {
        if (!this.ended && this.quitting === null && !options.manual) {
          this.last = performance.now();
          this.schedule();
        }
      },
      (error: unknown) => {
        this.ended = true;
        fail(error);
        throw error;
      },
    );
    // Whoever waits on one of them hears of a failure; neither is unhandled for want of the other.
    this.exited.catch(() => {});
    this.ready.catch(() => {});
  }

  /**
   * Play `frames` frames now, each in its turn, with the network's events
   * delivered between them; for a manual player, though any may step.
   * Resolves with how many played.
   */
  async step(frames = 1): Promise<number> {
    await this.ready;
    const player = this.player as Player;
    let played = 0;
    for (let i = 0; i < frames && !this.ended && this.quitting === null; i++) {
      // What the last frame asked to load arrives first, as the frames wait on nothing else.
      await (this.scripting ?? player.avm1)?.settled();
      if (this.ended || this.quitting !== null) {
        break;
      }

      this.applyRate();
      try {
        player.tick();
      } catch (error) {
        this.uncaught(error);
      }

      player.undrawn();
      played++;
      this.played(1);
      await new Promise((next) => setImmediate(next));
      if (this.collectionDue()) {
        collectBetweenFrames();
      }
    }

    return played;
  }

  /** End it, `exited` resolving with `code`. */
  stop(code = 0): void {
    if (this.ended) {
      return;
    }

    this.ended = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    // Policy files still asked for keep no process alive, and refuse nothing more.
    this.network?.close();
    this.player?.destroy();
    this.emit("exit", code);
    this.finish(code);
  }

  /**
   * End once the script that asked has returned, as the standalone player closed: no frame after.
   */
  private quit(code: number): void {
    if (this.quitting === null && !this.ended) {
      this.quitting = code;
      setImmediate(() => this.stop(code));
    }
  }

  private async start(swf: Uint8Array | string): Promise<void> {
    const options = this.options;
    const stderr = (line: string) => process.stderr.write(`swf2es: ${line}\n`);
    const onRefused = options.onRefused === undefined ? stderr : options.onRefused;
    const judge = (url: URL, sandboxType: NodeSandboxType) => {
      const network = new NodeNetwork({
        ...options,
        swf: url.href,
        sandboxType,
        onRefused: onRefused ?? undefined,
      });
      this.network = network;
      return network;
    };

    let bytes: Uint8Array;
    let url = typeof swf === "string" ? urlOf(swf) : null;
    let network: NodeNetwork | null = null;
    if (url && (url.protocol === "http:" || url.protocol === "https:")) {
      // Judged by the address it came from, after its redirects: a place
      // more private than that needs its policy file.
      network = judge(url, options.sandboxType ?? "remote");
      try {
        ({ bytes, url } = await network.loadSwf(url));
      } catch (error) {
        if (this.ended) {
          return;
        }

        throw error;
      }
    } else if (url) {
      bytes = await readFile(fileURLToPath(url));
    } else {
      bytes = swf as Uint8Array;
      url = options.url ? urlOf(options.url) : pathToFileURL(resolve("movie.swf"));
    }

    const attributes = fileAttributes(bytes);
    const remote = url.protocol === "http:" || url.protocol === "https:";
    const sandboxType =
      options.sandboxType ??
      (remote ? "remote" : attributes & 0x01 ? "localWithNetwork" : "localWithFile");
    network ??= judge(url, sandboxType);
    const trace = options.trace === undefined ? (line: string) => console.log(line) : options.trace;
    const print = (line: string) => {
      this.emit("trace", line);
      trace?.(line);
    };
    const parameters =
      typeof options.parameters === "string"
        ? Object.fromEntries(new URLSearchParams(options.parameters))
        : options.parameters;
    const fsCommand = (command: string, args: string) => {
      this.emit("fscommand", command, args);
      options.fsCommand?.(command, args);
      if (command.toLowerCase() === "quit") {
        this.quit(0);
      }
    };
    const shared = {
      url: url.href,
      base: options.base,
      parameters,
      fetch: options.fetch ?? nodeFetchHost(network),
      socket: options.socket === null ? undefined : (options.socket ?? nodeSocketHost({ network })),
      sandboxType,
      print,
      onUncaught: (error: unknown) => this.uncaught(error),
      fsCommand,
      externalInterface: options.externalInterface,
      storage: options.storage ?? memoryStorage(),
      platform: options.platform,
      deviceFonts: options.deviceFonts,
      realTime: options.manual ? null : undefined,
      audio: null,
      navigate: null,
      fileHost: null,
    };

    const codegen = await compiledCodegen();
    let player: Player;
    if (attributes & 0x08) {
      const scripting = new Scripting(await createCodegen(codegen), {
        ...shared,
        apiVersion: options.apiVersion,
        clipboard: null,
        webSocket: null,
        memory: nodeMemory,
        exit: (code) => this.quit(code),
        loadPolicyFile: (policyUrl) => network.loadPolicyFile(policyUrl),
        workerHost:
          options.workers !== false && namesWorkers(bytes) ? nodeWorkerHost({ codegen }) : null,
      });
      scripting.drawer = options.drawer ?? null;
      await scripting.loadLibraries([builtinLibrary, playerglobalLibrary]);
      this.scripting = scripting;
      player = new Player(bytes, scripting);
    } else {
      const avm1 = new Avm1(await createCodegen(codegen), shared);
      avm1.drawer = options.drawer ?? null;
      player = new Player(bytes, null, avm1);
    }

    this.player = player;
    if (options.quality) {
      player.quality = options.quality;
    }

    this.applyRate();
    await player.start();
    // Stopped while it loaded: nothing else will let it go.
    if (this.ended && !player.destroyed) {
      player.destroy();
    }
  }

  /** The `fps` option's rate, held against what the SWF's scripts set. */
  private applyRate(): void {
    const fps = this.options.fps;
    if (fps && fps > 0 && this.player) {
      this.player.frameRate = fps;
      if (this.scripting) {
        this.scripting.frameRate = fps;
      }
    }
  }

  private schedule(): void {
    const player = this.player as Player;
    const interval = 1000 / Math.max(DISPLAY_RATE, player.frameRate);
    const wait = Math.max(0, interval - (performance.now() - this.last));
    this.timer = setTimeout(() => this.advance(), wait);
  }

  /** One call of a real-time player: the frames due since the last, none drawn. */
  private advance(): void {
    this.timer = null;
    const player = this.player as Player;
    const now = performance.now();
    const dt = now - this.last;
    this.last = now;
    this.applyRate();
    let n = 0;
    try {
      n = player.advance(dt, this.busy);
    } catch (error) {
      this.uncaught(error);
    }

    player.undrawn();
    this.busy = performance.now() - now;
    this.played(n);
    if (!this.ended && this.quitting === null) {
      this.schedule();
      if (this.collectionDue()) {
        setImmediate(collectBetweenFrames);
      }
    }
  }

  /** Whether to collect after this frame: only where frames read what V8's own collections then keep. */
  private collectionDue(): boolean {
    return (
      this.options.collectGarbage !== false &&
      collectionDue(this.scripting?.broadcastsWeakly ?? false)
    );
  }

  private played(n: number): void {
    this.frames += n;
    const most = this.options.frames;
    if (most !== undefined && this.frames >= most) {
      this.stop(0);
    }
  }

  private uncaught(error: unknown): void {
    this.emit("uncaught", error);
    const report = this.options.onUncaught;
    if (report !== undefined) {
      report?.(error);
      return;
    }

    // An AS3 event or thrown object may have no JavaScript toString.
    // Its own can throw too. A reporter failure becomes another uncaught error.
    let text: string;
    try {
      text =
        error instanceof Error
          ? (error.stack ?? String(error))
          : this.scripting
            ? this.scripting.rt.toString(error as never)
            : String(error);
    } catch {
      text = "an error that could not be described";
    }

    process.stderr.write(`swf2es: uncaught: ${text}\n`);
  }
}

/**
 * Play the SWF at `swf`, a path or an http(s) or file URL, or given as
 * bytes, headless in node. It loads and starts at once; listen for its
 * events before awaiting `ready`. See NodePlayOptions for the defaults.
 *
 *   const play = playInNode("movie.swf", { frames: 100 });
 *   play.on("trace", (line) => lines.push(line));
 *   const code = await play.exited;
 */
export function playInNode(swf: Uint8Array | string, options: NodePlayOptions = {}): NodePlayer {
  return new NodePlayer(swf, options);
}
