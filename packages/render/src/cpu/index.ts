// The renderer's CPU backend (docs/renderer.md, "The backend"): stage frames and
// BitmapData draws in @swf2es/native's raster kernel, the only part of the renderer that
// imports native.
export { CpuBackend, type CpuBackendOptions } from "./backend.js";
