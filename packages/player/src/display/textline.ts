import type { DeviceItem } from "../text/fonts.js";
import { Container } from "./container.js";
import type { Rect } from "./geometry.js";

/** A TextLine is a container. Its text belongs to the line itself. Only
 * graphics and children added by a script appear in the display list. */
export interface LineDrawing {
  runs: DeviceItem[];
  bounds: Rect;
}

export class TextLineObject extends Container {
  line: LineDrawing;

  constructor(line: LineDrawing) {
    super();
    this.line = line;
  }
}
