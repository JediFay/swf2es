// Bitmaps put on whole pixels as Flash draws them (the walk, walk.ts): a
// Bitmap only moved is drawn texel for pixel on the pixel its twips round
// to, and a store shown at the display's resolution on the screen's.

/**
 * Whether the placement at `places[at]` only moves a Bitmap, at `unit` of
 * Flash's pixels a stage pixel; if so, `out` is it moved onto whole pixels
 * of Flash's. Flash draws such a bitmap texel for pixel, smoothed or not,
 * on the pixel its twips round to, a fraction of 8 twips (0.4 of a pixel)
 * or more up (the bitmap-sampling case, drawn in adl).
 */
export function wholePixels(
  places: Float64Array,
  at: number,
  unit: number,
  out: Float64Array,
): boolean {
  if (
    places[at + 1] !== 0 ||
    places[at + 2] !== 0 ||
    Math.abs(places[at] * unit - 1) > 1e-9 ||
    Math.abs(places[at + 3] * unit - 1) > 1e-9
  ) {
    return false;
  }

  out[0] = places[at];
  out[1] = 0;
  out[2] = 0;
  out[3] = places[at + 3];
  out[4] = Math.floor((Math.round(places[at + 4] * unit * 20) + 12) / 20) / unit;
  out[5] = Math.floor((Math.round(places[at + 5] * unit * 20) + 12) / 20) / unit;
  return true;
}

/**
 * Whether `placed`, a quad's texels' placement, lands each texel on one of
 * the screen's pixels, `unit` target pixels a stage pixel: axis-aligned,
 * unmirrored and a pixel a texel. Its translation is then moved onto a
 * whole pixel, as wholePixels moves a Bitmap's.
 */
export function wholeTexels(placed: Float64Array, unit: number): boolean {
  if (
    placed[1] !== 0 ||
    placed[2] !== 0 ||
    Math.abs(placed[0] * unit - 1) > 1e-6 ||
    Math.abs(placed[3] * unit - 1) > 1e-6
  ) {
    return false;
  }

  placed[4] = Math.round(placed[4] * unit) / unit;
  placed[5] = Math.round(placed[5] * unit) / unit;
  return true;
}
