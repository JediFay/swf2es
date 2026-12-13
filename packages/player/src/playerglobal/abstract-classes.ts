// The playerglobal classes a script may not construct, as Flash's natives
// declare them construct="abstract" (or "abstract-restricted"): `new` of
// one throws #2012, though the player's factories make them
// (Runtime.constructNative). What adl throws for each is the
// abstract-classes player case's reference. The display classes refuse in
// SymbolLibrary.displayFor, where the display object of a script's `new`
// is made.
import type { avm2 } from "@swf2es/runtime";

const ABSTRACT = [
  "flash.accessibility::Accessibility",
  "flash.display::Graphics",
  "flash.display::LoaderInfo",
  "flash.display::Stage3D",
  "flash.display3D::Context3D",
  "flash.display3D::IndexBuffer3D",
  "flash.display3D::Program3D",
  "flash.display3D.textures::CubeTexture",
  "flash.display3D.textures::RectangleTexture",
  "flash.display3D.textures::Texture",
  "flash.external::ExternalInterface",
  "flash.geom::Utils3D",
  "flash.media::StageVideo",
  "flash.net::SharedObject",
  "flash.net.drm::DRMManager",
  "flash.net.drm::DRMPlaybackTimeWindow",
  "flash.net.drm::DRMVoucher",
  "flash.system::Capabilities",
  "flash.system::IME",
  "flash.system::MessageChannel",
  "flash.system::Security",
  "flash.system::System",
  "flash.system::Worker",
  "flash.system::WorkerDomain",
  "flash.text.engine::TextLineMirrorRegion",
  "flash.ui::GameInputDevice",
  "flash.ui::Keyboard",
  "flash.ui::Mouse",
  "flash.ui::Multitouch",
];

/** Also restricted: a script's subclass is refused too, naming itself. */
const RESTRICTED = [
  "flash.display3D::VertexBuffer3D",
  "flash.text::TextSnapshot",
  "flash.ui::GameInputControl",
];

/**
 * Restricted display classes, whose own `new` displayFor refuses: a script's
 * subclass is refused even where SymbolClass binds it to a character, and
 * so is what the timeline places of that character, leaving its slot a
 * null child (the bound-abstract-display player case, from adl).
 */
const RESTRICTED_DISPLAY = [
  "flash.display::AVM1Movie",
  "flash.display::DisplayObject",
  "flash.display::DisplayObjectContainer",
  "flash.display::InteractiveObject",
  "flash.display::Stage",
];

/** `hooks` with the abstract classes' construct hooks added to whatever else each has. */
export function withAbstractClasses(
  hooks: Record<string, avm2.ClassHook>,
): Record<string, avm2.ClassHook> {
  const refuse: avm2.ClassHook["construct"] = (rt, cls) => {
    throw rt.cantInstantiate(cls.$it.name);
  };
  for (const name of ABSTRACT) {
    hooks[name] = { ...hooks[name], construct: refuse };
  }

  for (const name of RESTRICTED) {
    hooks[name] = { ...hooks[name], construct: refuse, restricted: true };
  }

  for (const name of RESTRICTED_DISPLAY) {
    hooks[name] = { ...hooks[name], restricted: true };
  }

  // A script's subclass of SecurityDomain is refused before its constructor runs, named
  // as SecurityDomain itself is, without the "$" (adl); the player's own currentDomain is
  // made of the class itself.
  hooks["flash.system::SecurityDomain"] = {
    ...hooks["flash.system::SecurityDomain"],
    construct: (rt) => {
      throw rt.error("ArgumentError", 2012, "SecurityDomain");
    },
    create: (traits, rt) => {
      if (traits.name !== "flash.system::SecurityDomain") {
        throw rt.error("ArgumentError", 2012, traits.name.slice(traits.name.lastIndexOf("::") + 2));
      }

      return Object.create(traits.proto);
    },
  };
  return hooks;
}
