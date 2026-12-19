// A BitmapData object's store, as its natives and the classes that take a
// BitmapData read it: ArgumentError 2015 where it was disposed.
import type { avm2 } from "@swf2es/runtime";
import type { BitmapStore } from "../../../bitmap/bitmap.js";
import type { Scripting } from "../../../scripting.js";

type AsObject = avm2.AsObject;

/** The store of a BitmapData object, or ArgumentError 2015 where it was disposed or never made. */
export function storeOf(s: Scripting, o: AsObject): BitmapStore {
  const store = sizeOf(s, o);
  // A bitmap of 0 by 0 is one Flash could not read from the SWF: it has a size and nothing else.
  if (store.width === 0) {
    throw s.rt.error("ArgumentError", 2015);
  }

  return store;
}

/** The store for reading its size: one Flash could not read has it, a disposed one not. */
export function sizeOf(s: Scripting, o: AsObject): BitmapStore {
  const store: BitmapStore | null | undefined = o.$store;
  if (!store || store.disposed) {
    throw s.rt.error("ArgumentError", 2015);
  }

  return store;
}
