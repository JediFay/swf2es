// BitmapData.draw of display objects on the CPU (the CPU rasterizer's
// design, #1013), for hosts with no GPU. A WebGL host can opt into a
// separate, dynamically imported CPU backend for its view (auto.ts).
export type { RasterThread, RasterThreadHost } from "@swf2es/native/render";
export { CpuDrawer, type CpuDrawerOptions, cpuDrawer } from "./drawer.js";
