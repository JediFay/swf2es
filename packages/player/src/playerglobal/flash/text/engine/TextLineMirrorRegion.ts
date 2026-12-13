import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import type { ComposedLine } from "./compose.js";

type Value = avm2.Value;
const regionName = "flash.text.engine::TextLineMirrorRegion";

// Graphic regions take the edges of the holder in whole twips.
function graphicEdge(px: number): number {
  return Math.trunc((Math.round(px * 1024) * 20) / 1024) / 20;
}

/** Regions stay linked when the lines are released. Recomposition
 * replaces the preceding region's forward link, leaving the old ones
 * readable through any retained region. */
export function makeRegions(s: Scripting, line: Value, data: ComposedLine): void {
  const spans = data.mirrors;
  if (!spans) {
    return;
  }

  const cls = s.rt.classNamed(regionName);
  const rect = s.rt.classNamed("flash.geom::Rectangle");
  const vector = s.rt.applyType(s.rt.classNamed("__AS3__.vec::Vector"), [cls]).$it.instance();
  const regions: Value[] = [];
  vector.$a = regions;
  vector.$fixed = false;
  line.$mirrorRegions = vector;
  // A mirror can gain listeners after layout. Mark the line for heard()
  // without allocating a listener map until the line itself needs one.
  line.$listeners ??= null;

  // Two elements may share a dispatcher. Only an element's own
  // regions join, including a group's regions on the same line.
  const last = new Map<Value, Value>();
  const before = line.$previous?.$mirrorRegions?.$a;
  if (before) {
    for (let i = 0; i < before.length; i++) {
      const region = before[i];
      if (region && region.$textLine === line.$previous) {
        last.set(region.$element, region);
      }
    }
  }

  for (let i = 0; i < spans.length; i++) {
    const { element, first, end } = spans[i];
    const region = s.rt.constructNative(cls);
    region.$textLine = line;
    region.$element = element;
    region.$mirror = element.$eventMirror;

    let left = data.edges[first];
    let right = data.bidi ? data.edges[end] : Math.min(data.width, data.edges[end]);
    let ascent = data.ascent;
    let descent = data.descent;
    const graphic = data.graphics?.get(data.logical(first));
    if (graphic) {
      left = graphicEdge(left);
      right = graphicEdge(right);
      ascent = graphicEdge(Math.max(ascent, graphic.height));
      descent = graphicEdge(descent);
    }

    region.$bounds = s.rt.construct(rect, left, -ascent, right - left, ascent + descent);
    const previous = last.get(element);
    if (previous) {
      previous.$nextRegion = region;
      region.$previousRegion = previous;
    }

    last.set(element, region);
    regions.push(region);
  }

  data.mirrors = undefined;
}

export function textLineMirrorRegionNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class TextLineMirrorRegionNatives {
    declare $textLine: Value;
    declare $element: Value;
    declare $mirror: Value;
    declare $bounds: Value;
    declare $previousRegion: Value;
    declare $nextRegion: Value;

    get textLine(): Value {
      return this.$textLine;
    }

    get element(): Value {
      if (this.$textLine?.$validity !== "valid") {
        throw s.rt.error("Error", 2160);
      }

      return this.$element;
    }

    get mirror(): Value {
      return this.$mirror;
    }

    get bounds(): Value {
      return this.$bounds;
    }

    get previousRegion(): Value {
      return this.$previousRegion ?? null;
    }

    get nextRegion(): Value {
      return this.$nextRegion ?? null;
    }
  }

  avm2.registerNativeClass(natives, regionName, TextLineMirrorRegionNatives);
  return natives;
}
