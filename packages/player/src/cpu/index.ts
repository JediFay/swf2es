// BitmapData.draw of display objects on the CPU (the CPU rasterizer's
// design, #1013), for hosts with no GPU: the one part of the player that
// imports @swf2es/render/cpu, kept off the scene entry and the index so
// that neither a page nor the workers' tree loads it unasked.
export type { RasterThread, RasterThreadHost } from "@swf2es/native/render";
export { CpuDrawer, type CpuDrawerOptions, cpuDrawer } from "./drawer.js";
