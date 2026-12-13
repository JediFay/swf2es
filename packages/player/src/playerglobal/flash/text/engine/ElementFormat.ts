import { avm2 } from "@swf2es/runtime";
import type { PlayerglobalClasses } from "../../../../as3/types.js";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { lockFontDescription } from "./FontDescription.js";
import { faceMetrics } from "./metrics.js";
import { baselines, engineString, rotations } from "./values.js";

type ElementFormat = PlayerglobalClasses["flash.text.engine::ElementFormat"];
type Format = Pick<ElementFormat, avm2.WritableName<ElementFormat>>;

// AMF0 can allocate a typed object without calling its AS3 constructor.
function data(o: avm2.AsObject): Format {
  o.$elementFormat ??= {
    locked: false,
    fontDescription: null,
    fontSize: 12,
    color: 0,
    alpha: 1,
    textRotation: "auto",
    dominantBaseline: "roman",
    alignmentBaseline: "useDominantBaseline",
    baselineShift: 0,
    kerning: "on",
    trackingRight: 0,
    trackingLeft: 0,
    locale: "en",
    breakOpportunity: "auto",
    digitCase: "default",
    digitWidth: "default",
    ligatureLevel: "common",
    typographicCase: "default",
  } satisfies Format;

  return o.$elementFormat;
}

/** Several content elements may share a format, even after the first locks it. */
export function lockElementFormat(format: avm2.AsObject): void {
  data(format).locked = true;
}

function zeroIfNaN(value: number): number {
  return Number.isNaN(value) ? 0 : value;
}

export function elementFormatNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  const fontClass = "flash.text.engine::FontDescription";

  function writable(o: avm2.AsObject): Format {
    const state = data(o);
    if (state.locked) {
      throw s.rt.error("Error", 2184);
    }

    return state;
  }

  function property<K extends keyof Format>(
    name: K,
    convert?: (value: avm2.Value) => Format[K],
  ): void {
    natives[`flash.text.engine::ElementFormat#get:${name}`] = avm2.plain(function (
      this: avm2.AsObject,
    ) {
      return data(this)[name];
    });
    natives[`flash.text.engine::ElementFormat#set:${name}`] = avm2.plain(function (
      this: avm2.AsObject,
      value: avm2.Value,
    ) {
      const state = writable(this);
      state[name] = convert ? convert(value) : value;
    });
  }

  function string(name: keyof Format, accepted?: readonly string[]): void {
    property(name, (value) => engineString(s, name, value, accepted));
  }

  class ElementFormatNatives {
    getFontMetrics(): avm2.Value {
      const state = data(this);
      const description: avm2.AsObject | null = state.fontDescription;
      const size = state.fontSize;
      const m = faceMetrics(description?.$fontDescription, false);
      const height = size * (m.ascent + m.descent);
      const box = s.rt.construct(
        s.rt.classNamed("flash.geom::Rectangle"),
        0,
        -size * m.ascent,
        height,
        height,
      );
      return s.rt.construct(
        s.rt.classNamed("flash.text.engine::FontMetrics"),
        box,
        size * m.strike,
        size * m.weight,
        size * m.underline,
        size * m.thickness,
        m.sub,
        m.scale,
        m.sup,
        m.scale,
        size * m.gap,
      );
    }

    get fontDescription(): avm2.Value {
      const state = data(this);
      if (state.fontDescription === null) {
        state.fontDescription = s.rt.construct(s.rt.classNamed(fontClass));
        lockFontDescription(state.fontDescription);
      }

      return state.fontDescription;
    }

    set fontDescription(value: avm2.Value) {
      const font = coerceArgument(s, value, fontClass);
      const state = writable(this);
      if (font === null) {
        throw s.rt.error("TypeError", 2007, "fontDescription");
      }

      lockFontDescription(font);
      state.fontDescription = font;
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::ElementFormat", ElementFormatNatives);
  property("fontSize", (value) => {
    if (value < 0) {
      throw s.rt.error("ArgumentError", 2004);
    }

    return zeroIfNaN(value);
  });
  property("color");
  property("alpha", (value) => {
    if (value < 0 || Number.isNaN(value)) {
      return 0;
    }

    return Math.min(1, value);
  });
  string("textRotation", ["auto", ...rotations]);
  string("dominantBaseline", baselines);
  string("alignmentBaseline", [...baselines, "useDominantBaseline"]);
  property("baselineShift");
  string("kerning", ["auto", "on", "off"]);
  property("trackingRight", zeroIfNaN);
  property("trackingLeft", zeroIfNaN);
  string("locale");
  string("breakOpportunity", ["auto", "any", "all", "none"]);
  string("digitCase", ["default", "lining", "oldStyle"]);
  string("digitWidth", ["default", "proportional", "tabular"]);
  string("ligatureLevel", ["none", "minimum", "common", "uncommon", "exotic"]);
  string("typographicCase", [
    "default",
    "caps",
    "capsAndSmallCaps",
    "lowercase",
    "smallCaps",
    "title",
    "uppercase",
  ]);
  property("locked");

  return natives;
}
