// The focus's yellow rectangle (Player.focusHighlight) as the view draws it,
// last in the frame, over everything the walk drew.
import { NORMAL } from "@swf2es/render";
import type { FocusHighlight } from "../input/focus-highlight.js";
import type { RenderView } from "./view.js";

/** The focus's rectangle's width in screen pixels, inside its object's bounds, and its colour. */
const HIGHLIGHT_WIDTH = 3;
const HIGHLIGHT_COLOR = { rMul: 1, gMul: 1, bMul: 0, aMul: 1, rAdd: 0, gAdd: 0, bAdd: 0, aAdd: 0 };

/**
 * The focus's rectangle, last, over all: four yellow bars inside the
 * frame, each three screen pixels wide, as a hairline is one (Flash's
 * stays that wide on a stage shown larger), on the walk's top level.
 */
export function drawHighlight(view: RenderView, frame: FocusHighlight): void {
  const pixel = 1 / (view.screenScale ?? view.scale * view.resolution);
  const across = Math.min(HIGHLIGHT_WIDTH * pixel, (frame.xMax - frame.xMin) / 2);
  const down = Math.min(HIGHLIGHT_WIDTH * pixel, (frame.yMax - frame.yMin) / 2);
  const top = frame.yMin + down;
  const bottom = frame.yMax - down;
  highlightBar(view, frame.xMin, frame.yMin, frame.xMax, top);
  highlightBar(view, frame.xMin, bottom, frame.xMax, frame.yMax);
  highlightBar(view, frame.xMin, top, frame.xMin + across, bottom);
  highlightBar(view, frame.xMax - across, top, frame.xMax, bottom);
}

function highlightBar(
  view: RenderView,
  left: number,
  top: number,
  right: number,
  bottom: number,
): void {
  if (right <= left || bottom <= top) {
    return;
  }

  const quad = view.parts.unitQuad();
  view.geometries.use(quad.id);
  const row = view.rows.add(
    right - left,
    0,
    0,
    bottom - top,
    left - view.viewX,
    top - view.viewY,
    HIGHLIGHT_COLOR,
  );
  view.scene.draw(quad.id, row, NORMAL);
}
