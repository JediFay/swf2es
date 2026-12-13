// The memories of the modules' live instances, for a host that shows what
// the page holds (the demo site's performance meter). Never referenced
// here, not even by a WeakRef: V8 keeps a WeakRef's target alive until the
// job that made it ends, and a job that makes many instances, such as an MP3
// decoder for each of hundreds of sounds, then runs out of the wasm memories
// a process may reserve (some 128 in Chrome) before any of them can be
// collected. Each memory's size is kept apart from it instead, measured
// again by its owner after a call that may grow it, and taken out of the
// total once a FinalizationRegistry, which keeps nothing alive, sees the
// memory collected.

interface Size {
  bytes: number;
}

const sizes = new WeakMap<WebAssembly.Memory, Size>();
const collected = new FinalizationRegistry<Size>((size) => {
  total -= size.bytes;
});
let total = 0;

/** Count `memory` in nativeMemory until it is collected. */
export function track(memory: WebAssembly.Memory): void {
  if (sizes.has(memory)) {
    return;
  }

  const size = { bytes: memory.buffer.byteLength };
  sizes.set(memory, size);
  collected.register(memory, size);
  total += size.bytes;
}

/**
 * Measure a tracked `memory` again, after a call into its instance that may
 * have grown it: its owner calls this, as nothing here can reach it.
 */
export function measured(memory: WebAssembly.Memory): void {
  const size = sizes.get(memory);
  if (size) {
    const bytes = memory.buffer.byteLength;
    total += bytes - size.bytes;
    size.bytes = bytes;
  }
}

/**
 * The bytes the native modules' instances hold in their memories now:
 * bitmap kernels, tessellators, lines, decoders, zlib and LZMA, every
 * player's on the page together, but only this realm's: a worker's
 * instances (a Flash Worker's thread) are counted in that worker alone. A
 * memory grows and never shrinks; one whose instance was let go of counts
 * until it is collected and its finalizer has run, a task after.
 */
export function nativeMemory(): number {
  return total;
}
