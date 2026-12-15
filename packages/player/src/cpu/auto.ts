// The browser loads this chunk for the automatic drawer, the default in WebGL views.
import { CpuBackend } from "@swf2es/render/cpu";
import { DrawChoice } from "../scene/choice.js";

export function automatic(limit: number) {
  const backend = new CpuBackend({
    textureLimit: limit > 0 ? Math.min(32768, limit) : undefined,
    drainsRegistries: false,
  });
  const choice = new DrawChoice();
  let idle = 0;
  let last = 0;

  // As CpuDrawer.frame, return the instance's memory after 120 idle frames.
  function frame(): void {
    idle = backend.held && last === choice.cpu ? idle + 1 : 0;
    last = choice.cpu;
    if (idle > 120) {
      backend.release();
    }
  }

  return { backend, choice, frame };
}
