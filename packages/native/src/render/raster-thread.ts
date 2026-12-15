// A thread a RasterKernel draws bands on (raster-pool.ts): what a host's
// worker script runs, as @swf2es/player-hosts' node-raster-thread.ts does.
import { RasterKernel } from "./raster-kernel.js";
import { PING, READY, RELEASE, type SharedDraw } from "./raster-pool.js";

/** How a thread hears its caller and answers it: a worker's port. */
export interface RasterThreadPort {
  post(message: unknown): void;
  listen(receive: (message: unknown) => void): void;
}

/**
 * Draws the bands it claims of each draw its caller's kernel posts, in an
 * instance of its own, kept from draw to draw with its textures' copies
 * as the caller keeps its own, and let go of as the caller lets its own
 * go. It answers its caller's first message, once its instance is made,
 * that it can draw.
 */
export function serveRasterThread(port: RasterThreadPort): void {
  const kernel = new RasterKernel();
  port.listen((message) => {
    if (message === PING) {
      kernel.prepare();
      port.post(READY);
    } else if (message === RELEASE) {
      kernel.release();
    } else if (Array.isArray(message)) {
      // Only the discarded textures of a draw posted to other workers.
      for (const id of message) {
        kernel.dropTexture(id);
      }
    } else if (typeof message === "object" && message !== null && "seq" in message) {
      kernel.drawShared(message as SharedDraw);
    }
  });
}
