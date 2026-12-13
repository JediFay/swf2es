import type { Scripting } from "../../../../scripting.js";

export const rotations = ["rotate0", "rotate90", "rotate180", "rotate270"];
export const baselines = [
  "ascent",
  "descent",
  "ideographicBottom",
  "ideographicCenter",
  "ideographicTop",
  "roman",
];

export function engineString(
  s: Scripting,
  name: string,
  value: string | null,
  accepted?: readonly string[],
): string {
  if (value == null) {
    throw s.rt.error("TypeError", 2007, name);
  }

  if (accepted && !accepted.includes(value)) {
    throw s.rt.error("ArgumentError", 2008, name);
  }

  return value;
}
