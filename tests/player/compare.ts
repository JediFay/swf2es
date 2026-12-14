// Two images compared as Ruffle's image tests compare them, so that its
// tests' tolerances mean the same here: each channel of each pixel that
// differs by more than the tolerance is an outlier. Apart from image.ts,
// which reads and writes PNGs with node's zlib, so that the test page
// compares draws by the same rule in the browser (check-drawer.ts).

export interface Image {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel, rows top to bottom. */
  data: Uint8Array;
}

export interface Comparison {
  /** Channels that differ by more than the tolerance. */
  outliers: number;
  /** The largest difference of any channel. */
  maxDifference: number;
  /** Whether the sizes differ, in which case nothing else was compared. */
  sizeDiffers: boolean;
}

/** `actual` against `expected`, channel by channel, as Ruffle's calculate_outliers. */
export function compareImages(actual: Image, expected: Image, tolerance: number): Comparison {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return { outliers: Number.POSITIVE_INFINITY, maxDifference: 255, sizeDiffers: true };
  }

  let outliers = 0;
  let maxDifference = 0;
  for (let i = 0; i < actual.data.length; i++) {
    const d = Math.abs(actual.data[i] - expected.data[i]);
    if (d > tolerance) {
      outliers++;
    }

    if (d > maxDifference) {
      maxDifference = d;
    }
  }

  return { outliers, maxDifference, sizeDiffers: false };
}
