// The API version a Scripting's runtime and compiler run at, from the
// apiVersion option, the root's SWF version and whether it is AIR's.

import { AIR_API_VERSION, API_VERSION } from "@swf2es/codegen";
import { apiVersionOf, isAirApiVersion } from "@swf2es/format";
import type { AirApplication } from "../hosts.js";
import type { ParentLink } from "./workers.js";

/**
 * The API version a player's SWFs run at, of the series `air` picks.
 * Flash runs the root SWF and everything it loads at the root's
 * (apiVersionOf), which hides what the root's version predates.
 * - "latest", the default: the series' latest, whatever the root.
 * - "root": the root's, from its SWF version, Scripting's `swfVersion`. An
 *   AIR application (one given `application`) stays at the latest until
 *   adl has shown whether its descriptor's namespace gates the API.
 * - a SWF version: a root of that version's, for content whose real root
 *   was another, as a wrapper of another version.
 * A background worker runs at the latest whatever its primordial's, as adl
 * runs one, its root's version or its own SWF's notwithstanding.
 */
export type ApiVersionOption = "latest" | "root" | number;

/** The API version a Scripting's runtime and compiler run at. */
export function runtimeApiVersion(
  options: {
    apiVersion?: ApiVersionOption;
    swfVersion?: number;
    application?: AirApplication | null;
    workerParent?: ParentLink | null;
  },
  air: boolean,
): number {
  const option = options.apiVersion ?? "latest";
  let version: number;
  if (
    options.workerParent ||
    option === "latest" ||
    (option === "root" && air && options.application)
  ) {
    version = air ? AIR_API_VERSION : API_VERSION;
  } else if (option === "root") {
    if (options.swfVersion === undefined) {
      throw new TypeError('swf2es: apiVersion "root" needs the root\'s swfVersion');
    }

    version = apiVersionOf(options.swfVersion, air);
  } else {
    version = apiVersionOf(option, air);
  }

  // A version of the other series would name other names: for AIR, 0 is
  // Flash Player's VM_ALLVERSIONS in the compiler and the module cache.
  if (isAirApiVersion(version) !== air) {
    throw new RangeError(
      `swf2es: API version ${version} is not of ${air ? "AIR" : "Flash Player"}'s series`,
    );
  }

  return version;
}
