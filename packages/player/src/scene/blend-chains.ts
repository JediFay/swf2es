// A blend's chain of only children, as the walk (walk.ts) reads it: Flash
// keeps one bitmap of what a cached chain holds and blends it as one
// picture, and a blend over one child's fills may be drawn without its
// layer, as if the blend were the child's own.
import { Container } from "../display/container.js";
import type { DisplayObject } from "../display/displayobject.js";
import { cached, ShapeObject } from "../display/shapeobject.js";
import { TextLineObject } from "../display/textline.js";

/**
 * The object at the end of `o`'s chain of only children, those between
 * drawing nothing of their own, if it has no children itself; else null.
 */
export function soleChild(o: Container): DisplayObject | null {
  let c: DisplayObject = o;
  while (
    c instanceof Container &&
    c.children.length === 1 &&
    !(c instanceof TextLineObject) &&
    (c === o || !c.drawing?.layers.length)
  ) {
    c = c.children[0];
  }

  return c === o || (c instanceof Container && c.children.length > 0) ? null : c;
}

/** Whether Flash keeps a bitmap of `o` or of one in its chain of only children (cached). */
export function cachedChain(o: DisplayObject): boolean {
  let c = o;
  while (!cached(c)) {
    if (!(c instanceof Container) || c.children.length !== 1) {
      return false;
    }

    c = c.children[0];
  }

  return true;
}

/**
 * Whether what `o` holds alone, at the end of its chain of only children,
 * draws a layer of several fills, which drawing straight onto what is
 * below blends otherwise than Flash's kept bitmap of them.
 */
export function severalFills(o: DisplayObject): boolean {
  const leaf = o instanceof Container && o.children.length > 0 ? soleChild(o) : o;
  const layers = leaf?.drawing?.layers ?? (leaf instanceof ShapeObject ? leaf.shape?.layers : null);
  return !!layers?.some((layer) => layer.fills.length > 1);
}
