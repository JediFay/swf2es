// A Web Worker the CPU drawer draws bands on (workers.ts's webRasterThreads).
import { serveRasterThread } from "@swf2es/player/cpu-thread";

// The DOM's types, not a worker's, are this package's: its global scope as a worker sees it.
const scope = globalThis as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};
serveRasterThread({
  post: (message) => scope.postMessage(message),
  listen: (receive) => {
    scope.onmessage = (event) => receive(event.data);
  },
});
