// Each VM's one ByteArray for each shared memory (shared-memory.ts), as
// avmplus interns one for its Buffer.
//
// Translated from avmplus' core/ByteArrayGlue.cpp, this file is subject to
// the Mozilla Public License, v. 2.0: http://mozilla.org/MPL/2.0/.
import type { AsObject } from "../descriptors.js";
import type { Runtime } from "../runtime.js";
import { bytesOf } from "./bytes.js";
import { type SharedBytesMemory, sharedObjectsOf } from "./shared-memory.js";

/**
 * A shareable ByteArray's memory, shared from now on, as it crosses to
 * another worker; where memory cannot be shared, the error that names
 * cross-origin isolation.
 */
export function shareBytes(rt: Runtime, o: AsObject): SharedBytesMemory {
  return bytesOf(rt, o).share();
}

/** This VM's one ByteArray for a shared memory, as avmplus interns one for its Buffer: shareable, at position 0. */
export function sharedByteArray(rt: Runtime, memory: SharedBytesMemory): AsObject {
  const objects = sharedObjectsOf(rt);
  const known = objects.get(memory.id)?.deref();
  if (known) {
    return known;
  }

  const o = rt.construct(rt.classNamed("flash.utils::ByteArray")) as AsObject;
  bytesOf(rt, o).adopt(memory);
  objects.set(memory.id, new WeakRef(o));
  return o;
}

/** This VM's ByteArray for the shared memory `id`, if it has one. */
export function knownSharedByteArray(rt: Runtime, id: number): AsObject | undefined {
  return sharedObjectsOf(rt).get(id)?.deref();
}
