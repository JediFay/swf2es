/** Bounds from the left pen and the alphabetic baseline, in pixels, as on a 2D canvas. */
export interface DeviceFontMetrics {
  readonly width: number;
  readonly actualBoundingBoxLeft: number;
  readonly actualBoundingBoxRight: number;
  readonly actualBoundingBoxAscent: number;
  readonly actualBoundingBoxDescent: number;
  readonly fontBoundingBoxAscent?: number;
  readonly fontBoundingBoxDescent?: number;
}

/** A run or glyph's image in pixels. The pen at (x, y) may lie between pixels. */
export interface DeviceFontBox {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly letterSpacing: number;
  readonly rtl?: boolean;
}

/**
 * A host's device fonts, used for both layout and rendering. The font is
 * CSS shorthand, spacing in pixels. The same provider should keep the same
 * faces throughout playback as the player caches measurements and glyphs.
 */
export interface DeviceFontProvider {
  measureText(
    font: string,
    text: string,
    letterSpacing: number,
    rtl?: boolean,
  ): DeviceFontMetrics | null;
  /**
   * Draw white on transparent, from the left pen even for right-to-left
   * text. Return width × height straight RGBA pixels in row order, valid
   * until the next call. Null means the host could not draw the text.
   */
  rasterize(font: string, text: string, box: DeviceFontBox): Uint8ClampedArray | Uint8Array | null;
}

/** The part of a 2D canvas the font adapter uses, also available outside the DOM. */
export interface DeviceFontCanvas {
  width: number;
  height: number;
  getContext(
    type: "2d",
    options?: { willReadFrequently: boolean },
  ): {
    font: string;
    fillStyle: string | object;
    textBaseline: string;
    textAlign: string;
    direction: string;
    letterSpacing: string;
    measureText(text: string): DeviceFontMetrics;
    clearRect(x: number, y: number, width: number, height: number): void;
    fillText(text: string, x: number, y: number): void;
    getImageData(
      x: number,
      y: number,
      width: number,
      height: number,
    ): {
      data: Uint8ClampedArray | Uint8Array;
    };
  } | null;
}

/**
 * Adapt a canvas factory such as @napi-rs/canvas's createCanvas. Only one
 * scratch canvas is needed, made on first use and reused across glyphs.
 */
export function canvasFonts(
  createCanvas: (width: number, height: number) => DeviceFontCanvas,
): DeviceFontProvider {
  let canvas: DeviceFontCanvas | undefined;
  let context: ReturnType<DeviceFontCanvas["getContext"]>;
  let lastFont = "";
  let lastSpacing = 0;
  let lastRtl: boolean | undefined;

  function prepare(font: string, spacing: number, rtl?: boolean, width = 0, height = 0) {
    if (!canvas) {
      canvas = createCanvas(1, 1);
      context = canvas.getContext("2d", { willReadFrequently: true });
    }

    if (!context) {
      return null;
    }

    if (canvas.width < width || canvas.height < height) {
      // Grow small requests together. A long line followed by a tall one
      // should never require a canvas as large as both dimensions' maxima.
      const w = Math.max(256, width);
      const h = Math.max(256, height);
      // Each assignment can allocate a new surface. Shrink before growing.
      if (canvas.height > h) {
        canvas.height = h;
      }
      if (canvas.width !== w) {
        canvas.width = w;
      }
      if (canvas.height < h) {
        canvas.height = h;
      }

      lastFont = "";
    } else if (width > 0) {
      context.clearRect(0, 0, width, height);
    }

    if (!lastFont || lastRtl !== rtl) {
      context.direction = rtl === undefined ? "inherit" : rtl ? "rtl" : "ltr";
      context.textAlign = rtl === undefined ? "start" : "left";
      lastRtl = rtl;
    }
    if (!lastFont || lastSpacing !== spacing) {
      context.letterSpacing = `${spacing}px`;
      lastSpacing = spacing;
    }
    if (lastFont !== font) {
      context.font = font;
      lastFont = font;
    }

    return context;
  }

  return {
    measureText(font, text, spacing, rtl) {
      return prepare(font, spacing, rtl)?.measureText(text) ?? null;
    },
    rasterize(font, text, box) {
      const { width, height, x, y, letterSpacing, rtl } = box;
      const c = prepare(font, letterSpacing, rtl, width, height);
      if (!c) {
        return null;
      }

      c.fillStyle = "#ffffff";
      c.textBaseline = "alphabetic";
      c.fillText(text, x, y);
      return c.getImageData(0, 0, width, height).data;
    },
  };
}
