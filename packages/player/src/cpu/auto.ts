// The browser loads this chunk for the automatic drawer, the default in WebGL views.
import type { RasterThreadHost } from "@swf2es/native/render";
import { CpuBackend } from "@swf2es/render/cpu";
import { DrawChoice } from "../scene/choice.js";

/**
 * The CPU's side of the drawer, for textures of at most `limit`, its large
 * draws on `threads` too, beside a WebGL that is `software` or a GPU's.
 */
export function automatic(limit: number, threads: RasterThreadHost | null, software: boolean) {
  const backend = new CpuBackend({
    textureLimit: limit > 0 ? Math.min(32768, limit) : undefined,
    drainsRegistries: false,
    threads: threads ?? undefined,
  });
  let starting = false;
  const load = () => {
    // WebGL takes a draw too large for one thread until the others have loaded.
    if (threads && !starting) {
      starting = true;
      void backend.startThreads();
    }

    return backend.threads;
  };
  const choice = new DrawChoice(threads?.threads, load, software);
  let idle = 0;
  let last = 0;

  // As CpuDrawer.frame, return the instance's memory after 120 idle frames.
  function frame(): void {
    choice.frame();
    idle = backend.held && last === choice.cpu ? idle + 1 : 0;
    last = choice.cpu;
    if (idle > 120) {
      backend.release();
    }
  }

  return { backend, choice, frame };
}
