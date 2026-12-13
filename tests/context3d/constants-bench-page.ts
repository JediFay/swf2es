// The page's half of constants-bench.ts: ConstantsBench.swf played with a
// Context3D on the page's WebGL, its trace given back.
import { installContext3D as install } from "@swf2es/player/context3d";
import { createCodegen } from "../../packages/codegen/dist/index.js";
import { Player } from "../../packages/player/dist/player.js";
import { Scripting } from "../../packages/player/dist/scripting.js";
import { create } from "./page.ts";

export async function constantsBench(): Promise<string[]> {
  const codegen = await createCodegen(
    await WebAssembly.compile(await (await fetch("/codegen/codegen.wasm")).arrayBuffer()),
  );
  const trace: string[] = [];
  const scripting = new Scripting(codegen, { print: (line) => trace.push(line), audio: null });
  const owned: ReturnType<typeof create>[] = [];
  const close = install(scripting, {
    create: () => {
      const entry = create();
      owned.push(entry);
      return entry.backend;
    },
    place: () => {},
    remove: () => {},
  });
  let player: Player | null = null;
  try {
    await scripting.loadLibraries(
      await Promise.all(
        ["builtin", "playerglobal-swf2es"].map(
          async (name) =>
            new Uint8Array(await (await fetch(`/libraries/${name}.abc`)).arrayBuffer()),
        ),
      ),
    );
    player = new Player(
      new Uint8Array(await (await fetch("/context3d/ConstantsBench.swf")).arrayBuffer()),
      scripting,
    );
    await player.start();
    for (let i = 0; i < 40 && trace.at(-1) !== "constantsbench complete"; i++) {
      await scripting.settled();
      player.tick();
    }

    return trace;
  } finally {
    close();
    player?.destroy();
    scripting.destroy();
    for (const entry of owned) {
      entry.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}
