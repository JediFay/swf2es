/**
 * swf2es on any web page: the `<swf2es-player>` element, defined as this
 * module loads where there is a DOM, `replaceFlash` for a page's Flash
 * tags and `installFlashPlugin` for its scripts that look for Flash,
 * `openAirApp` for an AIR application the element plays, and the page's
 * one configuration.
 */
import { defineElement } from "./element.js";

// Whether a page's own file inputs should go without a type filter, which iOS's pickers grey
// SWFs out for.
export { filtersGreyOutFiles } from "@swf2es/player";
export { AirApp, type AirAppFile, openAirApp } from "./air.js";
export { parseColor, parseFlashVars, type RelativeUrls, scriptAccess } from "./attributes.js";
export type {
  Avm1Call,
  Avm1Clip,
  Avm1Global,
  Avm1Movie,
  Avm1Object,
  Avm1Type,
} from "./avm1-scripting.js";
export {
  type Configuration,
  configuration,
  configure,
  type SocketProxy,
  type WindowFullScreen,
} from "./config.js";
export { defineElement, Swf2esPlayerElement, type SwfSource, scripting, TAG } from "./element.js";
export { ExternalInterfaceError, type PageValue } from "./external.js";
export { type Placement, place, type ScaleMode, scaleMode } from "./layout.js";
export type { LoadingScreen, LoadingScreenFactory } from "./loading-screen.js";
export type { Logger, LogLevel, LogLineLevel } from "./logging.js";
export type { MeterCorner } from "./meter.js";
export type { FrameListener, FrameStats } from "./playback.js";
export { installFlashPlugin } from "./plugin.js";
export {
  flashAttributes,
  isFlash,
  type ReplaceOptions,
  replaceFlash,
  watchFlash,
} from "./replace.js";
export type {
  MethodCall,
  MovieEvent,
  MovieObject,
  MovieType,
  QualifiedMember,
  ScriptedMovie,
} from "./scripting.js";
export type { Stage3DSurfaceFactory, Stage3DSurfaceLoader } from "./stage3d.js";

defineElement();
