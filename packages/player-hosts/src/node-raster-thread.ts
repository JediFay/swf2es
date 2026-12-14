// A worker_threads Worker the CPU drawer draws bands on (node.ts's nodeRasterThreads).
import { parentPort } from "node:worker_threads";
import { serveRasterThread } from "@swf2es/player/cpu-thread";

const port = parentPort;
if (!port) {
  throw new Error("node-raster-thread.js runs only as a worker_threads Worker");
}

serveRasterThread({
  post: (message) => port.postMessage(message),
  listen: (receive) => port.on("message", receive),
});
