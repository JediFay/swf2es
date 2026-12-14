// The displacement map the player computed in JS before the render module's
// (displace.zig) took it, kept as the kernel's reference: applyFilter for a
// displacement map, as adl computes it, which native-displace.test.ts holds
// the kernel to, bit for bit. What it shares with the player (the store's
// premultiply and unmultiply) it takes from there.
import {
  type BitmapStore,
  premultiply,
  unmultiply,
} from "../../../../packages/player/dist/bitmap/bitmap.js";
import type { PixelRect } from "../../../../packages/player/dist/bitmap/pixel-rect.js";
import type { Filter } from "../../../../packages/player/dist/display/filters.js";

/**
 * applyFilter of a displacement map, as the player had it: `rect` of the
 * source displaced into `dest` at (dx, dy), the rect alone written, clipped.
 */
export function applyDisplacement(
  dest: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  f: Filter,
  map: BitmapStore | null = null,
): boolean {
  const mx = dx - rect.x;
  const my = dy - rect.y;
  const shown = intersect(rect, { x: -mx, y: -my, width: dest.width, height: dest.height });
  if (!shown) {
    return true;
  }

  write(dest, displaceReference(source, rect, shown, f, map), shown, shown, mx, my);
  return true;
}

function intersect(p: PixelRect, q: PixelRect): PixelRect | null {
  const x0 = Math.max(p.x, q.x);
  const y0 = Math.max(p.y, q.y);
  const x1 = Math.min(p.x + p.width, q.x + q.width);
  const y1 = Math.min(p.y + p.height, q.y + q.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** The channel of an unmultiplied pixel a displacement reads: red 1, green 2, blue 4, alpha 8; any other none, 128. */
function channelOf(pixel: number, component: number): number {
  switch (component) {
    case 1:
      return (pixel >>> 16) & 0xff;
    case 2:
      return (pixel >>> 8) & 0xff;
    case 4:
      return pixel & 0xff;
    case 8:
      return pixel >>> 24;
    default:
      return 128;
  }
}

/**
 * A displacement map over `area` of the source: each pixel takes the
 * source's at itself moved by the map's channels there, (c − 128) × scale
 * / 256, between pixels linearly with weights in 256ths; past the source
 * rect as the mode says: wrapped, clamped, the pixel's own (ignore) or the
 * filter's colour. Where the map is not, it keeps its own.
 */
export function displaceReference(
  source: BitmapStore,
  rect: PixelRect,
  area: PixelRect,
  f: Filter,
  map: BitmapStore | null,
): Uint32Array {
  const pixels = source.pixels;
  const sw = source.width;
  const own = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < sw && y < source.height ? pixels[y * sw + x] : 0;
  const a = Math.floor(f.alpha * 255);
  const colour = premultiply(((a << 24) | (f.color & 0xffffff)) >>> 0);
  const result = new Uint32Array(area.width * area.height);
  for (let y = 0; y < area.height; y++) {
    const sy = area.y + y;
    for (let x = 0; x < area.width; x++) {
      const sx = area.x + x;
      const mx = sx - rect.x - f.mapPoint[0];
      const my = sy - rect.y - f.mapPoint[1];
      if (!map || mx < 0 || my < 0 || mx >= map.width || my >= map.height) {
        result[y * area.width + x] = own(sx, sy);
        continue;
      }

      const m = unmultiply(map.pixels[my * map.width + mx]);
      // Where to read, in 256ths, the offset truncated toward 0 as adl's fixed point has it.
      const px = sx * 256 + Math.trunc((channelOf(m, f.componentX) - 128) * f.scaleX);
      const py = sy * 256 + Math.trunc((channelOf(m, f.componentY) - 128) * f.scaleY);
      let x0 = px >> 8;
      let y0 = py >> 8;
      const fx = px & 255;
      const fy = py & 255;
      const left = rect.x;
      const top = rect.y;
      const right = rect.x + rect.width - 1;
      const bottom = rect.y + rect.height - 1;
      // Ignoring, a place past the rect takes the pixel's own, its fraction kept.
      if (f.mode === "ignore") {
        x0 = x0 < left || x0 > right ? sx : x0;
        y0 = y0 < top || y0 > bottom ? sy : y0;
      }

      const at = (cx: number, cy: number) => {
        let ix = cx - rect.x;
        let iy = cy - rect.y;
        if (ix >= 0 && iy >= 0 && ix < rect.width && iy < rect.height) {
          return own(cx, cy);
        }

        if (f.mode === "wrap") {
          ix = ((ix % rect.width) + rect.width) % rect.width;
          iy = ((iy % rect.height) + rect.height) % rect.height;
        } else if (f.mode === "color") {
          return colour;
        } else {
          ix = Math.max(0, Math.min(rect.width - 1, ix));
          iy = Math.max(0, Math.min(rect.height - 1, iy));
        }

        return own(rect.x + ix, rect.y + iy);
      };
      // The corners' weights in 256ths, each truncated, as adl's fixed point has them.
      const w00 = ((256 - fx) * (256 - fy)) >> 8;
      const w10 = (fx * (256 - fy)) >> 8;
      const w01 = ((256 - fx) * fy) >> 8;
      const w11 = (fx * fy) >> 8;
      const c00 = at(x0, y0);
      const c10 = at(x0 + 1, y0);
      const c01 = at(x0, y0 + 1);
      const c11 = at(x0 + 1, y0 + 1);
      let out = 0;
      for (const shift of [24, 16, 8, 0]) {
        const v =
          ((c00 >>> shift) & 0xff) * w00 +
          ((c10 >>> shift) & 0xff) * w10 +
          ((c01 >>> shift) & 0xff) * w01 +
          ((c11 >>> shift) & 0xff) * w11;
        out |= (v >> 8) << shift;
      }

      result[y * area.width + x] = out >>> 0;
    }
  }

  return result;
}

/** `part` of `pixels`, which cover `rect`, into `dest`, moved by (mx, my), clipped; an opaque store keeps its alpha. */
function write(
  dest: BitmapStore,
  pixels: Uint32Array,
  rect: PixelRect,
  part: PixelRect,
  mx: number,
  my: number,
): void {
  const target = dest.pixels;
  const to = intersect(
    { x: part.x + mx, y: part.y + my, width: part.width, height: part.height },
    { x: 0, y: 0, width: dest.width, height: dest.height },
  );
  if (to) {
    const opaque = dest.transparent ? 0 : 0xff000000;
    for (let ty = to.y; ty < to.y + to.height; ty++) {
      let i = (ty - my - rect.y) * rect.width + to.x - mx - rect.x;
      let t = ty * dest.width + to.x;
      for (let n = 0; n < to.width; n++) {
        target[t++] = (pixels[i++] | opaque) >>> 0;
      }
    }
  }

  dest.changed();
}
