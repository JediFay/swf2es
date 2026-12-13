// A print job in the browser. Snapshot at addPage: a SWF may reuse the same
// Sprite for every page, changing its contents between calls.
import type { DisplayObject } from "./display/display.js";
import { MovieClip } from "./display/movieclip.js";
import type { Library } from "./display/timeline.js";
import type { Drawer } from "./hosts.js";

// Keep the spooled canvases bounded even if a script never sends the job.
export const MAX_PIXELS = 32 * 1024 * 1024;
export const MAX_PAGES = 256;
export const MAX_PPI = 144;
export const A4 = { width: 595, height: 842 };

export interface Sheet {
  width: number;
  height: number;
}

interface Page extends Sheet {
  canvas: HTMLCanvasElement;
}

// Imported clips resolve their own character IDs. Keep their libraries,
// including cycles, without carrying over any live script or audio hooks.
function printLibrary(source: Library, seen?: Map<Library, Library>): Library {
  const { characters, root, classes, fonts, version } = source;
  const library: Library = {
    characters,
    root,
    classes,
    fonts,
    version,
    construct: null,
    constructLater: null,
    constructPlaced: null,
    uncaught: null,
    removing: null,
  };

  if (!source.origins) {
    seen?.set(source, library);
    return library;
  }

  seen ??= new Map();
  seen.set(source, library);
  library.origins = new Map();
  for (const [character, origin] of source.origins) {
    library.origins.set(character, seen.get(origin) ?? printLibrary(origin, seen));
  }

  return library;
}

// A dialog may stay open after print() returns. A second request must
// not accumulate more hidden frames while waiting for the first.
let dialogOpen = false;

export function canPrint(): boolean {
  return typeof window !== "undefined" && typeof window.print === "function" && !!document.body;
}

export class PrintDocument {
  static get busy(): boolean {
    return dialogOpen;
  }

  private readonly pages: Page[] = [];
  private pixels = 0;

  // A legacy job can visit all the frames twice. Share only the script-free
  // library, never the display list or the live playhead.
  private source?: Library;
  private copy?: Library;

  constructor(private readonly copies: number) {}

  /** A different frame is a timeline image. Neither seek the live clip nor run its scripts. */
  frameOf(d: DisplayObject, frame: number): DisplayObject {
    if (!(d instanceof MovieClip) || frame <= 0 || frame === d.currentFrame) {
      return d;
    }

    if (!this.copy || this.source !== d.library) {
      this.source = d.library;
      this.copy = printLibrary(d.library);
    }

    const clip = new MovieClip(d.timeline, this.copy);
    clip.gotoFrame(frame);
    return clip;
  }

  add(
    drawer: Drawer,
    sheet: Sheet,
    sprite: DisplayObject,
    area: (Sheet & { x: number; y: number }) | null,
    frame: number,
    ppi: number,
    bitmap: boolean,
    // AS3 crops in local coordinates. AS2 crops after scaling, and the
    // older print actions fit each selected box at a uniform scale.
    placement: "local" | "screen" | number = "local",
  ): boolean {
    const scale = Math.max(1, ppi) / 72;
    const a = scale * (typeof placement === "number" ? placement : sprite.scaleX);
    const d = scale * (typeof placement === "number" ? placement : sprite.scaleY);
    const cropX = placement === "screen" ? scale : a;
    const cropY = placement === "screen" ? scale : d;

    if (area && !(area.width > 0 && area.height > 0)) {
      area = null;
    }

    // One point per unscaled pixel. Align the selected rectangle to the
    // top left and crop to the sheet, without stretching it to fit.
    const width = Math.ceil(
      Math.min(sheet.width * scale, area ? area.width * Math.abs(cropX) : Infinity),
    );
    const height = Math.ceil(
      Math.min(sheet.height * scale, area ? area.height * Math.abs(cropY) : Infinity),
    );
    if (
      !(width > 0 && height > 0) ||
      (this.pixels + width * height) * this.copies > MAX_PIXELS ||
      (this.pages.length + 1) * this.copies > MAX_PAGES
    ) {
      return false;
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.style.width = `${width / scale}pt`;
    canvas.style.height = `${height / scale}pt`;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      return false;
    }

    const tx = (cropX < 0 ? width : 0) - (area?.x ?? 0) * cropX;
    const ty = (cropY < 0 ? height : 0) - (area?.y ?? 0) * cropY;
    const pixels = drawer.snapshot(
      this.frameOf(sprite, frame),
      { a, b: 0, c: 0, d, tx, ty },
      width,
      height,
      bitmap ? 1 : 2,
    );
    // Composite the renderer's premultiplied ARGB over white paper.
    const image = ctx.createImageData(width, height);
    const out = image.data;
    for (let i = 0; i < pixels.length; i++) {
      const p = pixels[i];
      const white = 255 - (p >>> 24);
      out[4 * i] = ((p >>> 16) & 255) + white;
      out[4 * i + 1] = ((p >>> 8) & 255) + white;
      out[4 * i + 2] = (p & 255) + white;
      out[4 * i + 3] = 255;
    }

    ctx.putImageData(image, 0, 0);
    this.pages.push({ ...sheet, canvas });
    this.pixels += width * height;
    return true;
  }

  send(name: string | null): void {
    if (!this.pages.length || dialogOpen) {
      return;
    }

    // Print only the SWF's pages, never the embedding page. Keep the
    // frame alive for browsers whose print dialog returns asynchronously.
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;border:0";
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    document.body.append(frame);
    dialogOpen = true;
    const remove = () => {
      dialogOpen = false;
      clearTimeout(timer);
      frame.remove();
    };
    const timer = setTimeout(remove, 120000);
    try {
      const doc = frame.contentDocument;
      const view = frame.contentWindow;
      if (!doc || !view) {
        remove();
        return;
      }

      doc.title = name || document.title;
      // An absolutely positioned canvas takes no space. Chrome drops
      // page breaks between empty blocks, so give each sheet some height.
      const style = doc.createElement("style");
      style.textContent = `
        body { margin: 0 }
        section { position: relative; height: 1pt; break-after: page }
        section:last-child { break-after: auto }
        canvas { position: absolute; top: 0; left: 0 }
      `;
      const sizes = new Set<string>();
      for (const { width, height } of this.pages) {
        sizes.add(`@page p${width}x${height} {size:${width}pt ${height}pt;margin:0}`);
      }

      style.textContent += [...sizes].join("\n");
      doc.head.append(style);
      for (let i = 0; i < this.copies; i++) {
        for (const { width, height, canvas } of this.pages) {
          const page = doc.createElement("section");
          page.style.page = `p${width}x${height}`;
          if (i === 0) {
            page.append(canvas);
          } else {
            const copy = canvas.cloneNode() as HTMLCanvasElement;
            copy.getContext("2d")?.drawImage(canvas, 0, 0);
            page.append(copy);
          }

          doc.body.append(page);
        }
      }

      view.addEventListener("afterprint", remove, { once: true });
      view.print();
    } catch (error) {
      remove();
      throw error;
    }
  }
}
