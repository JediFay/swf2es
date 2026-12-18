// The Stage3D backend `configure({ stage3D: true })` loads as a SWF first asks
// for a context: @swf2es/context3d's WebGL 2 Context3D, each on a canvas of
// its own. Imported only from stage3d.ts, and only then, so that a page and a
// SWF that never ask for a context load none of it (a chunk of its own in the
// browser build).
import { WebGLContext3D } from "@swf2es/context3d/webgl";
import type { Stage3DSurfaceFactory } from "./stage3d.js";

/** A canvas and its WebGL 2 context for each Context3D, lost as the surface is destroyed. */
export const webglStage3D: Stage3DSurfaceFactory = () => {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) {
    throw new Error("WebGL2 is unavailable");
  }

  try {
    return {
      canvas,
      // Flash Player's own resource limits, the context's defaults: tighter ones refused scenes
      // that play in Flash, an engine retrying the allocation every frame.
      context: new WebGLContext3D(gl),
      destroy: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
    };
  } catch (error) {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    throw error;
  }
};
