// Node's TCP and TLS transports for Socket and SecureSocket, each allowed as
// the server's socket policy allows it and made to the address it was
// judged at (node-network.ts), threads for flash.system.Worker and the CPU drawer,
// and the process's memory for flash.system.System;
// imported only by hosts that opt in.
import { connect } from "node:net";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type {
  MemoryUsage,
  SocketEvents,
  SocketHost,
  SocketTransport,
  WorkerHost,
} from "@swf2es/player";
import type { RasterThreadHost } from "@swf2es/player/cpu";
import type { ThreadStart } from "@swf2es/player/worker";
import { NodeNetwork, type NodeNetworkOptions } from "./node-network.js";
import { tlsSocket, validCertificate } from "./tls.js";

export {
  type NodeExchange,
  type NodeGrant,
  NodeNetwork,
  type NodeNetworkOptions,
  type NodeResponse,
  type NodeSandboxType,
  readSocketPolicy,
  redirectOf,
} from "./node-network.js";
export { type TlsTransport, tlsSocket, validCertificate } from "./tls.js";

/** What a refused socket tells the SWF, as Flash Player's IOErrorEvent. */
const SOCKET_ERROR = "Error #2031: Socket Error.";

export interface NodeSocketOptions extends NodeNetworkOptions {
  /**
   * The judge to ask, shared with the SWF's fetch host; one of its own, from the rest, by default.
   */
  network?: NodeNetwork;
}

/**
 * A host that connects ActionScript sockets to TCP or TLS directly from
 * Node, each once its server's socket policy allows it, as Flash Player
 * asked (NodeNetwork.allowSocket), and to the address it was asked at: with
 * no options, the policy must grant a local SWF (domain="*").
 * `ignorePolicyFiles` asks none of the hosts it covers; `sandboxType:
 * "localTrusted"` connects anywhere unasked.
 */
export function nodeSocketHost(options: NodeSocketOptions = {}): SocketHost {
  const network = options.network ?? new NodeNetwork(options);
  return {
    secure: {
      isCertificate: validCertificate,
      connect(host, port, events, options) {
        return allowed(network, host, port, events, (address, granted) => {
          const raw = connect({ host: address, port, noDelay: options.noDelay ?? true });
          // The certificate is checked against the name, whatever address it was reached at.
          return tlsSocket(raw, host, granted, options);
        });
      },
    },
    connect: (host, port, events, options) =>
      allowed(network, host, port, events, (address, granted) =>
        tcpSocket(address, port, granted, options),
      ),
  };
}

/**
 * A transport that opens with `open`, at the address `network` grants a
 * socket to `host`:`port`, and fails as a socket that could not connect
 * where it refuses one. What is sent meanwhile waits.
 */
function allowed<E extends SocketEvents>(
  network: NodeNetwork,
  host: string,
  port: number,
  events: E,
  open: (address: string, events: E) => SocketTransport,
): SocketTransport {
  // Unasked, at once, as an unjudged socket opens.
  const now = network.socketAtOnce(host);
  if (now !== null) {
    return open(now, events);
  }

  let transport: SocketTransport | null = null;
  let closed = false;
  const waiting: Uint8Array[] = [];
  const fail = () => {
    if (!closed) {
      closed = true;
      events.error(SOCKET_ERROR);
      events.close();
    }
  };
  network.allowSocket(host, port).then((grant) => {
    if (closed) {
      return;
    }

    if ("refused" in grant) {
      fail();
      return;
    }

    try {
      transport = open(grant.address, events);
    } catch {
      fail();
      return;
    }

    for (const bytes of waiting) {
      transport.send(bytes);
    }

    waiting.length = 0;
  }, fail);

  return {
    send: (bytes) => {
      if (transport) {
        transport.send(bytes);
      } else {
        waiting.push(bytes.slice());
      }
    },
    close: () => {
      closed = true;
      transport?.close();
    },
  };
}

function tcpSocket(
  host: string,
  port: number,
  events: SocketEvents,
  options?: { noDelay?: boolean },
): SocketTransport {
  // At once unless the SWF set tcpNoDelay to false, as the desktop's sockets.
  const socket = connect({ host, port, noDelay: options?.noDelay ?? true });
  socket.on("connect", () =>
    events.open({
      localAddress: socket.localAddress ?? "",
      localPort: socket.localPort ?? 0,
      remoteAddress: socket.remoteAddress ?? "",
      remotePort: socket.remotePort ?? 0,
    }),
  );
  // Each chunk a buffer of its own, never written again.
  socket.on("data", (bytes) => events.data(bytes, true));
  socket.on("close", () => events.close());
  socket.on("error", () => events.error(SOCKET_ERROR));

  return {
    // Socket.flush has already combined its pending bytes into one chunk.
    send: (bytes) => socket.write(bytes),
    close: () => socket.destroy(),
  };
}

/**
 * The process's memory, for flash.system.System: what the VM uses for
 * the SWFs' objects (V8's heap in use and its array buffers) as
 * totalMemory, the heap V8 holds and does not use as freeMemory, and the
 * process's resident set as privateMemory. Flash counted its own
 * allocator's pages; these are the nearest node has.
 */
export function nodeMemory(): MemoryUsage {
  const usage = process.memoryUsage();
  return {
    total: usage.heapUsed + usage.arrayBuffers,
    free: Math.max(0, usage.heapTotal - usage.heapUsed),
    private: usage.rss,
  };
}

/** Background workers on worker_threads Workers running node-worker.js, given codegen compiled. */
export function nodeWorkerHost(options: { codegen: WebAssembly.Module }): WorkerHost {
  return {
    start(init, receive, failed) {
      const worker = new Worker(new URL("./node-worker.js", import.meta.url));
      worker.on("message", receive);
      worker.on("error", failed);
      const start: ThreadStart = { codegen: options.codegen, init };
      worker.postMessage(start);
      return {
        post: (message) => worker.postMessage(message),
        terminate: () => worker.terminate(),
      };
    },
  };
}

/**
 * The most threads nodeRasterThreads starts by default, besides the
 * caller's: with them a draw of a character's size took 2.6 to 3.6 times
 * less time for 12 to 23% more CPU, and with 7 3.3 to 5.4 times less for
 * 37 to 112% more (docs/cpu-raster.md, "Threads").
 */
const RASTER_THREADS = 3;

/**
 * Worker threads the CPU drawer draws a large draw's bands on, besides the
 * caller's (cpuDrawer's `threads`): by default one fewer than the cores
 * node may use, RASTER_THREADS at most; `minSamples` as RasterThreadHost
 * has it. They do not keep node running, and end as the drawer is
 * destroyed.
 */
export function nodeRasterThreads(
  options: { threads?: number; minSamples?: number } = {},
): RasterThreadHost {
  const threads =
    options.threads ?? Math.min(Math.max(availableParallelism() - 1, 0), RASTER_THREADS);
  return {
    threads,
    minSamples: options.minSamples,
    start(receive, failed) {
      // A file worker cannot inherit the input type of stdin or eval. In
      // that case import the file from a module string, keeping the host's
      // other options (some, including V8 flags, cannot be passed explicitly).
      const file = new URL("./node-raster-thread.js", import.meta.url);
      const typed =
        process.execArgv.some((arg) => /^--input[-_]type(?:=|$)/.test(arg)) ||
        /--input[-_]type/.test(process.env.NODE_OPTIONS ?? "");
      const worker = new Worker(
        typed
          ? new URL(`data:text/javascript,import ${encodeURIComponent(JSON.stringify(file.href))}`)
          : file,
      );
      worker.on("message", (message) => {
        // Listening refs the port. Keep it alive through the answer to PING, even
        // when awaiting startThreads is all that the caller has left to do.
        if (message === "ready") {
          worker.unref();
        }
        receive(message);
      });
      worker.on("error", failed);
      worker.on("exit", failed);
      return {
        post: (message) => worker.postMessage(message),
        terminate: () => void worker.terminate(),
      };
    },
  };
}
