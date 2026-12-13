// flash.utils.Dictionary.
import type { AsObject, Value } from "../descriptors.js";
import { DictionaryKeys } from "../dictionary-keys.js";
import type { ClassHook } from "../hooks.js";
import { type Natives, plain } from "./define.js";

export const dictionaryNatives: Natives = {
  // As DictionaryObject: keyed by an object itself, in a Map of its own that
  // property access looks in first, and by any other key as a name. Weak keys
  // keep no key alive, as Flash's do not (dictionary-keys.ts): a registry
  // of objects keyed weakly kept every one it had seen.
  "flash.utils::Dictionary#flash.utils:Dictionary::init": plain(function (
    this: AsObject,
    weakKeys: Value,
  ) {
    this.$keys = new DictionaryKeys(!!weakKeys);
    this.$weakKeys = !!weakKeys;
  }),
};

export const dictionaryHooks: Record<string, ClassHook> = {
  "flash.utils::Dictionary": {
    created: (rt, cls) => rt.noteDictionaryClass(cls),
  },
};
