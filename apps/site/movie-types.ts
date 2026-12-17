// The playground's declaration worker. The player has already linked the
// movie's ABCs. Read only their signatures, without asking the VM to
// initialize every class or decompressing the whole SWF a second time.
import { as3Declarations } from "../../packages/cli/src/as3-types.ts";
// Only the signature reader. The SWF reader also brings in the native decoders.
import {
  type Class as AbcClass,
  type Trait as AbcTrait,
  readSurface,
} from "../../packages/format/src/abc-surface.ts";
import { API_VERSION, isAirApiVersion } from "../../packages/format/src/api-versions.ts";
import { playerglobalLibrary } from "../../packages/player/src/playerglobal/playerglobal-library.ts";
import { builtinLibrary } from "../../packages/runtime/src/avm2/builtin-library.ts";

declare const self: {
  onmessage: (event: { data: { abcs: Uint8Array[]; root: string } }) => void;
  postMessage(source: string): void;
};

// As the linker does for the latest Flash Player API. A library declaration
// can carry several version marks, including ones only visible to AIR.
function inFlash({ name }: AbcTrait): boolean {
  if (!name.includes("@v")) {
    return true;
  }

  for (const mark of name.matchAll(/@v(\d+)(?=,|\}::)/g)) {
    const version = Number(mark[1]);
    if (version <= API_VERSION && !isAirApiVersion(version)) {
      return true;
    }
  }

  return false;
}

// An internal base has no public name to pass to create(), but its
// public methods and the public class it extends are still accessible.
function publicSurface(abcs: Uint8Array[]) {
  const libraries = [builtinLibrary, playerglobalLibrary].map(readSurface);
  const movie = abcs.map(readSurface);
  const internal = new Map<string, AbcClass>();
  const derived: AbcClass[] = [];
  for (const abc of libraries.concat(movie)) {
    const library = libraries.includes(abc);
    // Promise resolution and JSON serialization never reach AS3.
    const keep = (t: AbcTrait) => !/(^|::)(then|toJSON)$/.test(t.name) && (!library || inFlash(t));

    for (const script of abc.scripts) {
      if (library) {
        script.traits = script.traits.filter(inFlash);
      }

      for (const t of script.traits) {
        if (t.kind !== "class") {
          continue;
        }

        t.class.instance = t.class.instance.filter(keep);
        t.class.static = t.class.static.filter(keep);
        if (t.name.startsWith("{internal:")) {
          internal.set(t.name, t.class);
        } else if (t.class.super?.startsWith("{internal:")) {
          derived.push(t.class);
        }
      }
    }
  }

  for (const cls of derived) {
    const seen = new Set<AbcClass>();
    while (cls.super) {
      const parent = internal.get(cls.super);
      if (!parent || seen.has(parent)) {
        break;
      }

      seen.add(parent);
      cls.instance = parent.instance.concat(cls.instance);
      cls.super = parent.super;
    }
  }

  return { libraries, movie };
}

self.onmessage = ({ data: { abcs, root } }) => {
  // Keep the movie's classes at the top. The Flash library's interfaces
  // live in their own namespace so their aliases in the movie can't clash.
  const { libraries, movie } = publicSurface(abcs);
  const options = {
    name: "",
    ref: "Ref",
    value: "unknown",
  };
  const declarations = as3Declarations({
    ...options,
    abcs: movie,
    libraries: [{ abcs: libraries, classes: "Flash.Classes" }],
    header: ["Public AS3 members for swf2es scripting. Import Movie as a type."],
    // The scripting bridge exposes the object's members directly.
    imports: ['import type { ScriptedMovie } from "@swf2es/web";', "type Ref<T> = T;"],
  });
  const flash = as3Declarations({
    ...options,
    abcs: libraries,
    libraries: [],
    header: [
      "Includes the avmplus builtin API, under the Mozilla Public License 2.0.",
      "https://mozilla.org/MPL/2.0/",
    ],
    imports: [],
  });

  // ApplicationDomain accepts both forms. Keep the general overloads
  // after these for computed names, explicit generics and later loads.
  self.postMessage(
    declarations +
      `
type PublicNames<T> = Omit<T, \`__AS3__.vec::Vector$\${string}\`>;
type Names<T> = PublicNames<T> & {
  [K in keyof PublicNames<T> as K extends \`\${infer P}::\${infer C}\` ? \`\${P}.\${C}\` : never]: T[K]
};

type Primitives = { int: number; uint: number; Number: number; Boolean: boolean; String: string };
type Instances = Omit<Names<Classes & Flash.Classes>, keyof Primitives> & Primitives;
type ClassObjects = Names<Statics & Flash.Statics>;
type Root<N> = N extends keyof Instances ? Instances[N] : ScriptedMovie["root"];

export type Movie = {
  readonly root: Root<${JSON.stringify(root)}>;
  create<N extends keyof Instances>(name: N, ...args: unknown[]): Instances[N];
  getClass<N extends keyof ClassObjects>(name: N): ClassObjects[N];
} & ScriptedMovie;

export namespace Flash {
${flash.trimEnd().replace(/^(?=.)/gm, "  ")}
}
`,
  );
};
