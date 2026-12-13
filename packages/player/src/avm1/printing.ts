// The print actions predate PrintJob. One action prints a timeline,
// fitting a common box or each frame's own box to the sheet.
import { bounds } from "../display/bounds.js";
import { type Rect, union } from "../display/geometry.js";
import type { MovieClip } from "../display/movieclip.js";
import type { Drawer } from "../hosts.js";
import { A4, MAX_PAGES, MAX_PIXELS, MAX_PPI, PrintDocument } from "../printing.js";
import type { Avm1 } from "./avm1.js";

function area(r: Rect | null, unit = 1) {
  if (!r || r.xMin >= r.xMax || r.yMin >= r.yMax) {
    return null;
  }

  return {
    x: r.xMin / unit,
    y: r.yMin / unit,
    width: (r.xMax - r.xMin) / unit,
    height: (r.yMax - r.yMin) / unit,
  };
}

export function stageArea(movie: Avm1, clip: MovieClip) {
  return area(movie.swfOf(clip).frameSize ?? null, 20);
}

export function printFrames(
  movie: Avm1,
  drawer: Drawer,
  clip: MovieClip,
  box: string,
  bitmap: boolean,
): void {
  const pages: number[] = [];
  let boundary = 0;
  // A frame can have several names. A print label may be an alias,
  // and repeated #p labels on a frame still select only one page.
  for (const { frame, name } of clip.timeline.gotoLabels) {
    if (frame < 1 || frame > clip.totalFrames) {
      continue;
    }

    if (name === "#p" && pages.at(-1) !== frame) {
      pages.push(frame);
      if (pages.length > MAX_PAGES) {
        return;
      }
    } else if (name === "#b") {
      boundary = frame;
    }
  }

  if (!pages.length) {
    if (clip.totalFrames > MAX_PAGES) {
      return;
    }

    for (let i = 1; i <= clip.totalFrames; i++) {
      pages.push(i);
    }
  }

  const doc = new PrintDocument(1);
  let common: Rect | null = null;
  if (box === "bmax") {
    for (const n of pages) {
      common = union(common, bounds(doc.frameOf(clip, n), true));
    }
  } else if (boundary && box !== "bframe") {
    common = bounds(doc.frameOf(clip, boundary), true);
  }

  const ppi = timelinePpi(pages.length);
  const fallback = stageArea(movie, clip);
  const fixed = area(common) ?? fallback;
  for (const n of pages) {
    const page = doc.frameOf(clip, n);
    const crop = box === "bframe" ? (area(bounds(page, true)) ?? fallback) : fixed;
    if (!crop) {
      return;
    }

    const fit = Math.min(A4.width / crop.width, A4.height / crop.height);
    if (!doc.add(drawer, A4, page, crop, 0, ppi, bitmap, fit)) {
      return;
    }
  }

  doc.send(null);
}

// Budget for the whole timeline. Each canvas dimension rounds up separately.
export function timelinePpi(count: number): number {
  let ppi = Math.min(
    MAX_PPI,
    Math.floor(72 * Math.sqrt(MAX_PIXELS / (count * A4.width * A4.height))),
  );
  while (
    Math.ceil(A4.width * (ppi / 72)) * Math.ceil(A4.height * (ppi / 72)) * count >
    MAX_PIXELS
  ) {
    ppi--;
  }

  return ppi;
}
