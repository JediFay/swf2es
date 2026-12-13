// Shader constants set from a ByteArray before each few draws, as an
// engine sets a draw's matrix and material (ConstantsBench.as): the time
// of setProgramConstantsFromByteArray's calls in Chrome, each section's
// median of `runs` and what its last constants drew. To compare two
// checkouts, run it in each, in turns.
//
//   node tests/context3d/constants-bench.ts [runs, 5] [--gpu]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${here}out/`;
const runs = Number(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? 5);
mkdirSync(out, { recursive: true });
libraryAbcs();
const abc = compileScripts(
  [{ name: "ConstantsBench", source: readFileSync(`${here}ConstantsBench.as`, "utf8") }],
  out,
).get("ConstantsBench");
assert.ok(abc);
const swf = bare(abc, 1, "ConstantsBench", 64, 64);
// A SWF 51, as AIR builds one: Stage3D's profiles are its.
swf[3] = 51;
writeFileSync(`${out}ConstantsBench.swf`, swf);

const times = new Map<string, number[]>();
const traced = new Set<string>();
await withPage(
  "runSwf",
  async (evaluate) => {
    for (let run = 0; run < runs; run++) {
      const result = await evaluate<string[]>(
        'import("/repo/tests/context3d/constants-bench-page.ts").then(m => m.constantsBench())',
      );
      assert.equal(result.exception, null, JSON.stringify(result));
      const lines = result.value ?? [];
      assert.equal(lines.at(-1), "constantsbench complete", lines.join("\n"));
      for (const line of lines) {
        const m = /^time: ([\w-]+) (\d+)$/.exec(line);
        if (m) {
          times.set(m[1], [...(times.get(m[1]) ?? []), Number(m[2])]);
        } else {
          traced.add(line);
        }
      }
    }
  },
  process.argv.includes("--gpu"),
  {
    mounts: [
      ["/repo/", root],
      ["/context3d/", out],
    ],
  },
);

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
for (const line of traced) {
  console.log(line);
}

for (const [section, ms] of times) {
  console.log(`time: ${section} ${median(ms)}`);
}
