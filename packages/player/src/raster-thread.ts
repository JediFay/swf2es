// A thread the CPU drawer draws bands on (RasterThreadHost), for a host's
// worker script to run (@swf2es/player-hosts' node-raster-thread.ts and
// web-raster-thread.ts): native's raster kernel alone, none of the player,
// so that a thread loads only what it draws with. Not under cpu/, which a
// worker's tree must not hold (build-thread.test.ts).
export {
  type RasterThreadPort,
  serveRasterThread,
} from "@swf2es/native/render";
