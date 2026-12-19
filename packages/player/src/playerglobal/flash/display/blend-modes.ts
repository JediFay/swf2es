// The blend-mode names display objects and BitmapData draws take.
import type { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;

/** The blend modes Flash accepts; another is ArgumentError #2008. */
const BLEND_MODES = new Set([
  "normal",
  "layer",
  "multiply",
  "screen",
  "lighten",
  "darken",
  "difference",
  "add",
  "subtract",
  "invert",
  "alpha",
  "erase",
  "overlay",
  "hardlight",
  "shader",
]);

/** The same blend-mode names on display objects and BitmapData draws. */
export function blendModeOf(s: Scripting, v: Value): string {
  const mode = s.rt.toString(v);
  if (!BLEND_MODES.has(mode)) {
    throw s.rt.error("ArgumentError", 2008, "blendMode");
  }

  return mode;
}
