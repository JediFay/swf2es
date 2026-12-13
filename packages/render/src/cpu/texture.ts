import { LINE_TEXELS, type TextureData } from "../textures.js";

/** The widest and tallest texture the kernel reads (raster.zig's max_texture). */
const TEXTURE_SIDE = 32767;

/** Check before recovering any pixels, since a source may require a GPU readback. */
export function fits(texture: TextureData): boolean {
  const { width, height } = texture;
  return (
    !texture.source &&
    width >= 1 &&
    height >= 1 &&
    width <= TEXTURE_SIDE &&
    height <= TEXTURE_SIDE &&
    (texture.line === undefined || (width === LINE_TEXELS && height === 1))
  );
}
