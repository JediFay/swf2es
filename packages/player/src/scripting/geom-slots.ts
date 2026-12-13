import { avm2 } from "@swf2es/runtime";
import type { GeomSlots, Scripting } from "../scripting.js";

/** `s`'s GeomSlots, found once playerglobal is loaded. */
export function geomSlots(s: Scripting): GeomSlots {
  if (s.geomSlots) {
    return s.geomSlots;
  }

  const rect = s.rt.classNamed("flash.geom::Rectangle");
  const point = s.rt.classNamed("flash.geom::Point");
  const field = (cls: avm2.AsObject, name: string) =>
    avm2.instanceVarField(cls, name) ?? "$swf2esNoSlot";
  s.geomSlots = {
    x: field(rect, "x"),
    y: field(rect, "y"),
    width: field(rect, "width"),
    height: field(rect, "height"),
    pointX: field(point, "x"),
    pointY: field(point, "y"),
  };
  return s.geomSlots;
}
