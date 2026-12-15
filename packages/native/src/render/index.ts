// The render module's wrappers, each over an instance of its own: fills
// (Tessellator), a layer's lines (LineBuilder, also a Tessellator's
// `tessellate.lines`) and BitmapData's CPU filters and pixel operations
// (BitmapKernel), BitmapData.draw of a bitmap (DrawKernel), DXT1/DXT5
// texture encoding (DxtEncoder), and triangles rasterized as the GPU draws
// them into a BitmapData (RasterKernel).
export { over } from "./argb.js";
export {
  BitmapKernel,
  type BitmapKernelOptions,
  type BitmapRect,
  type BitmapSource,
  type ConvolutionFilter,
  type CopyOp,
  type CopyProgress,
  type DisplacementFilter,
  type LayerFilter,
  type PerlinSetup,
  type PixelRegion,
  transferRows,
  WORDS_PLAIN,
  WORDS_PREMULTIPLY,
  WORDS_SOLID,
  WORDS_UNMULTIPLY,
} from "./bitmap-kernel.js";
export {
  DRAW_BEST,
  DRAW_BITMAP_TRANSFORM,
  DRAW_CLEAR_BORDER,
  DRAW_OPAQUE,
  DRAW_SKIP_ZERO_ALPHA,
  DRAW_SMOOTH,
  DRAW_SOURCE_OPAQUE,
  DRAW_TRANSFORM,
  type DrawJob,
  DrawKernel,
  type DrawResult,
} from "./draw-kernel.js";
export { DxtEncoder } from "./dxt-encoder.js";
export type { RasterGlyphs } from "./glyph-input.js";
export { LineBuilder, type LineBuilderOptions, type LineGeometry } from "./lines.js";
export {
  RASTER_GL_ADD,
  RASTER_GL_ALPHA_MASK,
  RASTER_GL_MULTIPLY,
  RASTER_GL_OFF,
  RASTER_GL_OVER,
  RASTER_GL_SCREEN,
  RASTER_MESH,
  RASTER_MIRROR,
  RASTER_PLANE,
  RASTER_RADIAL,
  RASTER_REPEAT,
  RASTER_SMOOTH,
  RASTER_SNAP,
  type RasterBlend,
  type RasterDestination,
  RasterKernel,
  type RasterKernelOptions,
  type RasterRect,
  type RasterTarget,
  type RasterTexture,
} from "./raster-kernel.js";
export type { RasterThread, RasterThreadHost } from "./raster-pool.js";
export { type RasterThreadPort, serveRasterThread } from "./raster-thread.js";
export {
  type FillGeometry,
  type FillTessellate,
  PATH_CUBIC,
  PATH_CURVE,
  PATH_LINE,
  PATH_MOVE,
  Tessellator,
  type TessellatorOptions,
} from "./tessellator.js";
