// Manual controller check. After pnpm build, run node tests/player/game-input.ts
// and open the printed URL. The SWF also runs on its own in the desktop app.
import { copyFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "./cases.ts";
import { compiler } from "./scripts.ts";
import { serve } from "./serve.ts";

const out = fileURLToPath(new URL("out/game-input/", import.meta.url));
const dist = fileURLToPath(new URL("../../packages/swf2es/dist/", import.meta.url));
const abc = compiler(out)("GameInputTest");
const file = `${out}controller.swf`;
writeFileSync(file, bare(abc, 1, "GameInputTest", 940, 640, 32));
copyFileSync(new URL("game-input.html", import.meta.url), `${out}index.html`);

const { url } = await serve([
  ["/dist/", dist],
  ["/", out],
]);
console.log(`Controller test at ${url}\nSWF at ${file}\nPress Ctrl+C to stop.`);
