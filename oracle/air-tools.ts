// Which adl and amxmlc the Flash oracles run. In order: the SWF2ES_ADL and
// SWF2ES_AMXMLC environment variables, a desktop's or an SDK's; else, on Linux with podman
// or docker, the AIR SDK's in swf2es's own container (oracle/containers.ts),
// which runs it under Wine and gives the same on every machine; else an AIR
// SDK's adl and amxmlc on PATH.
//
// A container's window is on a display of its own, so an oracle that
// captures adl's window from the host's X display (hostDisplay) takes no
// container. In a container Stage3D draws on the CPU unless SWF2ES_FLASH_GPU
// names a GPU's render node, which the context3d references need; it
// reaches the container through the environment.
import { resolve, sep } from "node:path";
import { containersScript, ensureImage, imageRef } from "./containers.ts";
import { findContainerEngine } from "./engine.ts";

export type AirToolName = "adl" | "amxmlc";

export interface AirTool {
  /** What to spawn: a bare name, found on PATH, or an absolute path. */
  command: string;
  /** The arguments before the tool's own. */
  args: string[];
  /** The container's image, if it runs in one. */
  image: string | null;
  /** Where it was found: "SWF2ES_ADL", "SWF2ES_AMXMLC", "container" or "SDK on PATH". */
  from: string;
}

export interface AirToolOptions {
  /** The oracle captures adl's window from the host's display, which a container's is not. */
  hostDisplay?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The container engine, null for none: podman or docker, if either is installed, by default. */
  engine?: string | null;
  /** What relative paths are resolved against: the current directory by default. */
  cwd?: string;
}

let foundEngine: string | null | undefined;

function engineOf(options: AirToolOptions, env: NodeJS.ProcessEnv): string | null {
  if (options.engine !== undefined) {
    return options.engine;
  }

  if (foundEngine === undefined) {
    foundEngine = findContainerEngine(env);
  }

  return foundEngine;
}

/**
 * `name`'s adl or amxmlc, as the oracles run it (see the top of this file),
 * its path absolute where it is one, as the oracles spawn adl in another
 * directory. Spawn `command` with `args` before the tool's own arguments.
 */
export function airTool(name: AirToolName, options: AirToolOptions = {}): AirTool {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const variable = `SWF2ES_${name.toUpperCase()}`;
  const named = env[variable];
  if (named) {
    const command = named.includes("/") || named.includes(sep) ? resolve(cwd, named) : named;
    return { command, args: [], image: null, from: variable };
  }

  const linux = (options.platform ?? process.platform) === "linux";
  if (!options.hostDisplay && linux && engineOf(options, env)) {
    return {
      command: process.execPath,
      args: [containersScript, "run", "adl", name],
      image: imageRef("adl"),
      from: "container",
    };
  }

  return { command: name, args: [], image: null, from: "SDK on PATH" };
}

/** One line on the adl an oracle runs, so that a reference drawn by another is easy to spot. */
export function describeAdl(tool: AirTool, env: NodeJS.ProcessEnv = process.env): string {
  if (!tool.image) {
    return `adl: ${tool.command} (host; from ${tool.from})`;
  }

  const gpu = env.SWF2ES_FLASH_GPU;
  return `adl: ${tool.image} (container, ${gpu ? `GPU ${gpu}` : "CPU"})`;
}

const ready = new Set<string>();

/**
 * Build a container's image, if it is missing, in the foreground before the
 * oracle spawns the tool detached, with no terminal, under a timeout: a
 * build takes minutes, and asks on the terminal whether the licences are
 * accepted, which a detached run cannot, and a timeout would kill it. A
 * failure throws. A tool not in a container needs none.
 */
function prepareAirTool(tool: AirTool): void {
  if (!tool.image || ready.has(tool.image)) {
    return;
  }

  ensureImage("adl");
  ready.add(tool.image);
}

/** `airTool`'s tool, prepared to be spawned. */
export function readyAirTool(name: AirToolName, options: AirToolOptions = {}): AirTool {
  const tool = airTool(name, options);
  prepareAirTool(tool);
  return tool;
}
