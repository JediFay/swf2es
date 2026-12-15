// BitmapData.draw of display objects on the CPU (the CPU rasterizer's
// design, #1013), for hosts with no GPU. WebGL views import their CPU backend
// separately for automatic bitmap draws (auto.ts).
export type { RasterThread, RasterThreadHost } from "@swf2es/native/render";
export { CpuDrawer, type CpuDrawerOptions, cpuDrawer } from "./drawer.js";
