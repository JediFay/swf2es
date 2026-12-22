/**
 * Parsers for the SWF container and its tags: shapes, fonts, text, bitmaps,
 * sounds, buttons and filters, a DoABC's bytes, which codegen parses, and
 * the AVM1 action blocks, which it compiles; an ABC's declarations without
 * its code; and Pixel Bender's bytecode, which a script hands
 * flash.display.Shader. Also an AIR application's descriptor, and the ZIP
 * archives AIR packages are.
 * The compiler and the player both use this package, so it must stay free of
 * DOM and node APIs.
 */

export { abcReferences } from "./abc-names.js";
export {
  type Class as AbcClass,
  type Meta as AbcMeta,
  type Method as AbcMethod,
  type Param as AbcParam,
  readSurface as readAbcSurface,
  type Script as AbcScript,
  type Surface as AbcSurface,
  type Trait as AbcTrait,
  type Value as AbcValue,
} from "./abc-surface.js";
export {
  type ActionBlock,
  type ActionList,
  type ActionOwner,
  ButtonCondition,
  ClipEvent,
  readActions,
} from "./actions.js";
export { type AirDescriptor, readAirDescriptor } from "./air-descriptor.js";
export {
  AIR_API_VERSION,
  API_VERSION,
  apiVersionOf,
  checkApiVersion,
  isAirApiVersion,
} from "./api-versions.js";
export {
  type Bitmap,
  type BitmapPixelData,
  decodeLossless,
  isBitmapTag,
  readBitmap,
} from "./bitmap.js";
export {
  BUTTON_DOWN,
  BUTTON_HIT_TEST,
  BUTTON_OVER,
  BUTTON_UP,
  type Button,
  type ButtonRecord,
  readButton,
} from "./button.js";
export {
  CompressedDataError,
  CompressedDataTooLargeError,
  decompressSwf,
  decompressSwfPrefix,
  deflateCompress,
  LZMA_HEADER,
  lzmaByteArrayCompress,
  lzmaByteArrayUncompress,
  type ZlibLevel,
  zlibCompress,
  zlibUncompress,
} from "./compression.js";
export {
  type Place,
  readBinaryData,
  readDefinedId,
  readDoAbc,
  readExports,
  readFrameLabel,
  readImports,
  readPlace,
  readRemove,
  readScalingGrid,
  readSceneData,
  readSprite,
  readString,
  readSymbolClass,
  readVideoStream,
  type SceneData,
  type VideoStream,
} from "./display.js";
export { type FilterColor, readFilters, type SwfFilter } from "./filters.js";
export {
  type Font,
  type Font4,
  type FontInfo,
  type Glyph,
  glyphOf,
  readFont,
  readFont4,
  readFontAlignZones,
  readFontInfo,
} from "./font.js";
export {
  PBJ_RULES,
  PBJ_STRING,
  PBJ_TYPE_SIZES,
  PBJ_TYPES,
  type PbjCompute,
  PbjError,
  type PbjIf,
  type PbjInput,
  type PbjKernel,
  type PbjLoad,
  type PbjMetadata,
  PbjOp,
  type PbjOperation,
  type PbjParameter,
  type PbjRegister,
  type PbjRule,
  type PbjSample,
  type PbjSelect,
  pbjFloatType,
  readPbj,
} from "./pbj.js";
export {
  type ColorTransform,
  type Fill,
  type Gradient,
  type GradientStop,
  IDENTITY,
  type Line,
  type Matrix,
  type MorphShape,
  readColorTransform,
  readMatrix,
  readMorphShape,
  readShape,
  type Shape,
  type ShapeRecord,
  type ShapeSummary,
  scanShape,
} from "./shape.js";
export {
  type ButtonSounds,
  readButtonSound,
  readSound,
  readSoundInfo,
  readSoundStreamBlock,
  readSoundStreamHead,
  readStartSound,
  type Sound,
  type SoundEnvelopePoint,
  type SoundInfo,
  type SoundStreamBlock,
  type SoundStreamHead,
  type StartSound,
} from "./sound.js";
export {
  backgroundColor,
  definesImports,
  definesInput,
  definesSound,
  fileAttributes,
  isAs3,
  type Rect,
  readSwf,
  readSwfHeader,
  readTags,
  type Swf,
  type SwfCompression,
  type SwfHeader,
  SwfReader,
  type Tag,
} from "./swf.js";
export * as tags from "./tags.js";
export {
  type CsmTextSettings,
  type EditText,
  type FontName,
  readCsmTextSettings,
  readEditText,
  readFontName,
  readStaticText,
  type StaticText,
  type TextRecord,
} from "./text.js";
export { readZip, type ZipEntry, ZipError } from "./zip.js";
