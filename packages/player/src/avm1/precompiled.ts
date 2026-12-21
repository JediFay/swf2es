// AVM1 modules from a host's module cache, as the swf2es command compiles
// them ahead of time: a SWF's whole module, its blocks, the bodies of the
// functions they define and its units, found by codegen's actionsKey. One
// with a URL is imported, so that a page whose Content-Security-Policy
// refuses 'unsafe-eval' plays the SWF; one without is evaluated. Where
// there is none, the blocks compile as they first run (compile.ts). No
// module goes into the cache: the JIT compiles a block at a time, never the
// whole SWF's (docs/avm1.md, "Compiling").
import { actionsKey, type Codegen } from "@swf2es/codegen";
import type { ActionList } from "@swf2es/format";
import type { avm1 } from "@swf2es/runtime";
import type { CachedModule, ModuleCache } from "../hosts.js";
import { sha256 } from "../scripting/sha256.js";

/**
 * The factory of each SWF's module that was found, by the compiler whose
 * identity its key named and the SWF's bytes: looked up where its load
 * may wait, used where its scripts start, which may not, as a movie an AS3
 * Loader holds starts in its frame.
 */
const found = new WeakMap<
  Codegen,
  WeakMap<Uint8Array, { factory: avm1.Factory; blocks: number }>
>();

const textEncoder = new TextEncoder();
let modules = 0;

/**
 * Look up the module of the SWF of `bytes` (its decompressed bytes, as the
 * command hashes them) in `cache`, and keep its factory for
 * precompiledBlocks. Null, at once, where there is nothing to ask: no
 * cache, or one that holds no AVM1 module (ModuleCache.holdsAvm1), as an
 * IndexedDB cache, which a SWF need not be hashed for; a compiler without
 * an identity, which keys name; a SWF without blocks, or one found
 * already. A miss, an entry that is not whole or does not load, and any
 * error of the cache's leave the blocks to compile as they run.
 */
export function findActions(
  codegen: Codegen,
  cache: ModuleCache | null,
  bytes: Uint8Array,
  actions: ActionList | null,
): Promise<void> | null {
  if (
    cache === null ||
    cache.holdsAvm1 !== true ||
    codegen.identity === null ||
    actions === null ||
    actions.blocks.length === 0 ||
    found.get(codegen)?.has(bytes)
  ) {
    return null;
  }

  return find(codegen, cache, bytes, actions);
}

async function find(
  codegen: Codegen,
  cache: ModuleCache,
  bytes: Uint8Array,
  actions: ActionList,
): Promise<void> {
  try {
    const key = await sha256(textEncoder.encode(actionsKey(codegen, await sha256(bytes), actions)));
    const factory = await read(cache, key);
    if (factory !== null) {
      let byBytes = found.get(codegen);
      if (byBytes === undefined) {
        byBytes = new WeakMap();
        found.set(codegen, byBytes);
      }

      byBytes.set(bytes, { factory, blocks: actions.blocks.length });
    }
  } catch {
    // A miss.
  }
}

/**
 * The blocks of the SWF of `bytes` from its module, if findActions found
 * one, made for `rt`: each call gives arrays of its own, which identify
 * the code as its SWF's. Null where none was found, or where the module
 * does not give `actions`' blocks, which then compile as they run.
 */
export function precompiledBlocks(
  codegen: Codegen,
  bytes: Uint8Array,
  actions: ActionList,
  rt: avm1.Runtime,
): avm1.Blocks | null {
  const module = found.get(codegen)?.get(bytes);
  if (module === undefined || module.blocks !== actions.blocks.length) {
    return null;
  }

  try {
    const blocks = module.factory(rt);
    return Array.isArray(blocks) && blocks.length === actions.blocks.length ? blocks : null;
  } catch {
    return null;
  }
}

/**
 * The factory of what `cache` holds under `key`, imported from its URL or
 * evaluated. An entry that is not whole or does not load is deleted and
 * asked for again once, as Code's read does: a chain of caches then
 * answers from the next that holds it.
 */
async function read(cache: ModuleCache, key: string): Promise<avm1.Factory | null> {
  for (let tries = 0; tries < 2; tries++) {
    const entry = await cache.get(key);
    if (entry === undefined) {
      return null;
    }

    if (whole(entry)) {
      try {
        const factory =
          entry.url === undefined
            ? evaluated(entry.module)
            : (await import(/* @vite-ignore */ /* webpackIgnore: true */ entry.url)).default;
        if (typeof factory === "function") {
          return factory as avm1.Factory;
        }
      } catch {
        // Deleted, as one cut short is.
      }
    }

    try {
      await cache.delete(key, entry);
    } catch {
      return null;
    }
  }

  return null;
}

/** Whether `entry` is a module of the length stored with it, and no log: AVM1 fixes nothing in a domain. */
function whole(entry: CachedModule): boolean {
  return (
    entry.log === "" &&
    Array.isArray(entry.lengths) &&
    entry.lengths[1] === 0 &&
    (entry.url === undefined
      ? typeof entry.module === "string" && entry.lengths[0] === entry.module.length
      : typeof entry.url === "string")
  );
}

const EXPORT = "export default ";
/**
 * The units' export, on a line of its own, as no string literal holds a
 * line break, and the module's last (codegen's emit/module.zig; the
 * player's avm1/precompiled test holds the emitter to it).
 */
const UNITS = "\nexport function units(";

/**
 * A module's factory, its text evaluated by a strict Function, as the JIT
 * evaluates a block's: the units' export a declaration of the function
 * the default export calls.
 */
function evaluated(module: string): avm1.Factory {
  if (!module.startsWith(EXPORT)) {
    throw new Error("swf2es: not an AVM1 module");
  }

  const units = module.lastIndexOf(UNITS);
  const body =
    units < 0
      ? module.slice(EXPORT.length)
      : `${module.slice(EXPORT.length, units)}\nfunction units(${module.slice(units + UNITS.length)}`;
  const name = `swf2es-avm1-module-${++modules}.js`;
  return new Function(`"use strict"; return ${body}//# sourceURL=${name}\n`)();
}
