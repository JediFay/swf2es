import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { blockOf, invalidateLines } from "./ContentElement.js";

export function graphicElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class GraphicElementNatives {
    declare $holder: avm2.Value;
    declare $elementWidth: number;
    declare $elementHeight: number;

    get graphic(): avm2.Value {
      return this.$holder?.$graphic ?? null;
    }

    set graphic(value: avm2.Value) {
      const graphic = coerceArgument(s, value, "flash.display::DisplayObject");
      if (graphic === (this.$holder?.$graphic ?? null)) {
        return;
      }

      // AIR parents the graphic on assignment. Recomposition moves the
      // wrapper, leaving the graphic's transform and listeners alone.
      this.$holder ??= s.rt.construct(s.rt.classNamed("flash.display::Sprite"));
      const holder = this.$holder;
      const old = holder.$graphic;
      if (old && old.$display.parent === holder.$display) {
        s.lifecycle.remove(old.$display);
      }

      holder.$graphic = graphic;
      // AIR keeps the assignment even when the holder cannot parent itself.
      if (graphic === holder) {
        throw s.rt.error("ArgumentError", 2024);
      }

      if (graphic) {
        s.rt.callProperty(holder, s.rt.publicName("addChild"), graphic);
      }
    }

    get elementWidth(): number {
      return this.$elementWidth ?? 15;
    }

    set elementWidth(value: number) {
      this.$elementWidth = value;
      invalidateLines(blockOf(this));
    }

    get elementHeight(): number {
      return this.$elementHeight ?? 15;
    }

    set elementHeight(value: number) {
      this.$elementHeight = value;
      invalidateLines(blockOf(this));
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::GraphicElement", GraphicElementNatives);
  return natives;
}
