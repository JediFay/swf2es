// The container engine the oracles run their images with: podman or docker,
// or $SWF2ES_CONTAINER if set.
import { spawnSync } from "node:child_process";

/** podman or docker, or $SWF2ES_CONTAINER if set; null if there is neither. */
export function findContainerEngine(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.SWF2ES_CONTAINER) {
    return env.SWF2ES_CONTAINER;
  }

  for (const engine of ["podman", "docker"]) {
    if (spawnSync(engine, ["--version"], { stdio: "ignore" }).status === 0) {
      return engine;
    }
  }

  return null;
}

/** `findContainerEngine`'s engine, or an error that says what needs one. */
export function containerEngine(what = "The avmshell oracle"): string {
  const engine = findContainerEngine();
  if (!engine) {
    throw new Error(`${what} needs podman or docker`);
  }

  return engine;
}
