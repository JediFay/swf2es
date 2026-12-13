// The Flash runtimes' containers: AIR's adl and amxmlc, and Flash Player
// 32's and 11's projectors, each run in a podman or docker container of its
// own from an image built here, on first use, from oracle/containers/
// (README.md there: licences, GPU, SELinux). The images download their
// runtimes as they are built; nothing of Adobe's or HARMAN's is in swf2es,
// and the images are never pushed anywhere.
//
//   node oracle/containers.ts --build [adl|fp32|fp11|wine...]   build the images (adl by
//                                                                default) again, and stop
//   node oracle/containers.ts run <image> <tool> [args...]       a tool in a container: adl,
//                                                                amxmlc (adl); release, debug
//                                                                (fp32, fp11)
//   node oracle/containers.ts shell <image> [args...]            bash in one, on its display
//   node oracle/containers.ts --prune                            remove images of older sources
//
// A run mounts the current directory, and the directory of each absolute
// path its arguments name, at their own paths, runs on the host's network
// (a runtime reaches the oracle's server on the host's loopback), and exits
// with the tool's status, 125 if the container could not run. Killing it,
// even with SIGKILL, or killing its process group, ends the container: the
// container's entrypoint ends everything once its standard input, a pipe
// only this process and the engine's client hold, closes.
//
// Linux only: elsewhere the engine's host network is a VM's. Environment:
// SWF2ES_FLASH_ACCEPT_LICENSES=yes accepts the runtimes' licences without
// the terminal's prompt; SWF2ES_FLASH_GPU=/dev/dri/renderD<n> draws on that
// GPU rather than the CPU; SWF2ES_FLASH_SCREEN sets the virtual display, as
// Xvfb's -screen; SWF2ES_FLASH_TIMEOUT ends the tool after that many
// seconds, with status 124; SWF2ES_CONTAINER chooses the engine. The shell
// wrappers' FLASH_CONTAINERS_IMAGE, _RUN_ARGS and _BUILD_ARGS have no
// counterpart here.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import { constants } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { containerEngine } from "./engine.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** The images' sources, the build context of each. */
export const containersDir = join(here, "containers");

/** This file, which air-tools.ts runs as adl's and amxmlc's command. */
export const containersScript = fileURLToPath(import.meta.url);

export type FlashImage = "wine" | "adl" | "fp32" | "fp11";

const IMAGES: FlashImage[] = ["wine", "adl", "fp32", "fp11"];
const TAG_PREFIX = "localhost/swf2es-flash-";

/** The status of a run whose container could not start, as podman and docker give it. */
export const LAUNCH_FAILED = 125;

/** The image `image` builds FROM, if it is one of these: its Containerfile's `ARG BASE`. */
export function baseOf(image: string, dir = containersDir): FlashImage | null {
  const containerfile = readFileSync(join(dir, image, "Containerfile"), "utf8");
  const base = containerfile.match(/^ARG BASE=localhost\/swf2es-flash-([a-z0-9-]+)/m)?.[1];
  return base ? (base as FlashImage) : null;
}

function filesUnder(dir: string, root: string, into: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      filesUnder(path, root, into);
    } else if (entry.isFile()) {
      into.push(relative(root, path).split("\\").join("/"));
    }
  }
}

/**
 * `image`'s tag: a hash of its sources, its bases' and common/'s, so that a
 * change to them builds it again on the next run. The hash is sha256sum's
 * listing of the files, sorted by path, hashed again.
 */
export function imageRef(image: string, dir = containersDir): string {
  const dirs = [image, "common"];
  for (let base = baseOf(image, dir); base; base = baseOf(base, dir)) {
    dirs.push(base);
  }

  const files: string[] = [];
  for (const sub of dirs) {
    filesUnder(join(dir, sub), dir, files);
  }

  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const listing = files
    .map(
      (file) =>
        `${createHash("sha256")
          .update(readFileSync(join(dir, file)))
          .digest("hex")}  ${file}\n`,
    )
    .join("");
  const hash = createHash("sha256").update(listing).digest("hex").slice(0, 12);
  return `${TAG_PREFIX}${image}:${hash}`;
}

function imageExists(engine: string, ref: string): boolean {
  return spawnSync(engine, ["image", "inspect", ref], { stdio: "ignore" }).status === 0;
}

/** A line read from the terminal after `question`, or null without one. */
function askTerminal(question: string): string | null {
  let fd: number;
  try {
    fd = openSync("/dev/tty", "r+");
  } catch {
    return null;
  }

  try {
    writeSync(fd, question);
    const bytes: number[] = [];
    const byte = Buffer.alloc(1);
    while (readSync(fd, byte, 0, 1, null) === 1 && byte[0] !== 0x0a) {
      bytes.push(byte[0]);
    }

    return Buffer.from(bytes).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

let accepted = false;

function acceptLicences(image: string, env: NodeJS.ProcessEnv): void {
  if (accepted || /^(yes|1|true)$/i.test(env.SWF2ES_FLASH_ACCEPT_LICENSES ?? "")) {
    accepted = true;
    return;
  }

  const answer = askTerminal(
    `swf2es-flash: building the ${image} image downloads a runtime under its owner's\n` +
      'licence (see oracle/containers/README.md, "Licences"). Do you accept it? [y/N] ',
  );
  if (answer && /^y/i.test(answer.trim())) {
    accepted = true;
    return;
  }

  throw new Error(
    `the ${image} image downloads a runtime under its owner's licence: accept it at the ` +
      "terminal's prompt, or set SWF2ES_FLASH_ACCEPT_LICENSES=yes (see oracle/containers/README.md)",
  );
}

export interface BuildOptions {
  engine?: string;
  /** Build it again even if its tag exists (its base only if missing). */
  rebuild?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * `image`'s tag, built first, with its base, if missing: in the foreground,
 * the engine's output on stderr (stdout is a tool's), for as long as it
 * takes, after the licences are accepted.
 */
export function ensureImage(image: FlashImage, options: BuildOptions = {}): string {
  requireLinux();
  const engine = options.engine ?? containerEngine("The Flash runtimes' containers");
  const env = options.env ?? process.env;
  const ref = imageRef(image);
  if (!options.rebuild && imageExists(engine, ref)) {
    return ref;
  }

  acceptLicences(image, env);
  const extra: string[] = [];
  const base = baseOf(image);
  if (base) {
    extra.push("--build-arg", `BASE=${ensureImage(base, { engine, env })}`);
  }

  console.error(`swf2es-flash: building ${ref} (once; it downloads its runtime)`);
  const build = spawnSync(
    engine,
    [
      "build",
      "-t",
      ref,
      "--build-arg",
      "ACCEPT_LICENSE=yes",
      ...extra,
      "-f",
      join(containersDir, image, "Containerfile"),
      containersDir,
    ],
    { stdio: ["inherit", 2, 2] },
  );
  if (build.status !== 0) {
    throw new Error(`building ${ref} failed (${build.error?.message ?? `status ${build.status}`})`);
  }

  return ref;
}

function requireLinux(): void {
  if (process.platform !== "linux") {
    throw new Error(
      "the Flash runtimes' containers run on Linux only (they use the host's network, which " +
        "elsewhere is a VM's): name a desktop's adl and amxmlc in SWF2ES_ADL and SWF2ES_AMXMLC",
    );
  }
}

/**
 * Directories the container may not have the host's at the same path: its
 * own system, and /tmp, where its X display and wineserver keep their sockets.
 */
export function reservedPath(path: string): boolean {
  const system = ["/", "/tmp", "/var/tmp", "/bin", "/boot", "/dev", "/etc", "/lib", "/lib64"];
  if (
    [...system, "/opt", "/proc", "/root", "/run", "/sbin", "/sys", "/usr", "/var"].includes(path)
  ) {
    return true;
  }

  return ["/usr/", "/etc/", "/proc/", "/sys/", "/dev/", "/opt/", "/run/"].some((tree) =>
    path.startsWith(tree),
  );
}

/** The absolute paths `args` name: an argument that is one, or after `=` in one, a list split by commas. */
export function pathsIn(args: string[]): string[] {
  const paths: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("/")) {
      paths.push(arg);
    } else if (/^-[^=]*=/.test(arg)) {
      for (const part of arg.slice(arg.indexOf("=") + 1).split(",")) {
        if (part.startsWith("/")) {
          paths.push(part);
        }
      }
    }
  }

  return paths;
}

export interface FileProbe {
  isDirectory(path: string): boolean;
  exists(path: string): boolean;
}

const disk: FileProbe = {
  isDirectory: (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  },
  exists: existsSync,
};

export interface Mounts {
  /** The container's working directory: the current one, or /work where that is reserved. */
  work: string;
  /** `-v` arguments, host:container. */
  volumes: string[];
}

/** The directory a run mounts for `path`: the path's, or the nearest existing one above it. */
export function mountDirOf(path: string, probe: FileProbe = disk): string {
  let dir = path;
  while (!probe.isDirectory(dir) && dir !== "/") {
    dir = dirname(dir);
  }

  return dir;
}

/**
 * What a run mounts: the current directory, at its own path, and for each
 * absolute path in `paths` its directory, or the nearest existing one above
 * it (an output not written yet), unless one mounted already holds it. A
 * file in a reserved directory is mounted alone.
 */
export function mountsFor(cwd: string, paths: string[], probe: FileProbe = disk): Mounts {
  const work = reservedPath(cwd) ? "/work" : cwd;
  const volumes = [`${cwd}:${work}`];
  const mounted = work === cwd ? [cwd] : [];
  for (const path of paths) {
    const dir = mountDirOf(path, probe);
    if (reservedPath(dir)) {
      const special = ["/proc/", "/sys/", "/dev/"].some((tree) => path.startsWith(tree));
      if (probe.exists(path) && !probe.isDirectory(path) && !special) {
        volumes.push(`${path}:${path}`);
      }

      continue;
    }

    if (!mounted.some((m) => dir === m || dir.startsWith(`${m}/`))) {
      mounted.push(dir);
      volumes.push(`${dir}:${dir}`);
    }
  }

  return { work, volumes };
}

export interface RunSpec {
  ref: string;
  /** The entrypoint's tool, as `adl`, `amxmlc`, `release`, `debug` or `shell`. */
  tool: string;
  args: string[];
  mounts: Mounts;
  /** Variables for the container, besides TZ. */
  env: Record<string, string>;
  timezone: string;
  /** Label confinement off, rather than relabelling mounts on the host (:z). */
  selinux: boolean;
  /** Rootful docker: the entrypoint runs the tool as this user. */
  hostUser: { uid: number; gid: number } | null;
  /** A render node, for the GPU mode. */
  gpu: string | null;
  /** End the container when its standard input closes. */
  watchStdin: boolean;
  /** A terminal, for a shell. */
  tty: boolean;
}

/** The engine's arguments for a run. */
export function runArgs(spec: RunSpec): string[] {
  const args = ["run", "--rm", "--network", "host", "-e", `TZ=${spec.timezone}`];
  for (const volume of spec.mounts.volumes) {
    args.push("-v", volume);
  }

  args.push("-w", spec.mounts.work);
  if (spec.selinux) {
    args.push("--security-opt", "label=disable");
  }

  if (spec.hostUser) {
    args.push("-e", `HOST_UID=${spec.hostUser.uid}`, "-e", `HOST_GID=${spec.hostUser.gid}`);
  }

  for (const [name, value] of Object.entries(spec.env)) {
    args.push("-e", `${name}=${value}`);
  }

  if (spec.gpu) {
    args.push("--device", spec.gpu, "-e", `SWF2ES_FLASH_GPU=${spec.gpu}`);
  }

  if (spec.watchStdin) {
    args.push("-i", "-e", "SWF2ES_FLASH_STDIN_WATCH=1");
  } else if (spec.tty) {
    args.push("-it");
  }

  args.push(spec.ref, spec.tool, ...spec.args);
  return args;
}

/** The host's time zone by name, which Wine takes the local time from as the host's own Wine does. */
function hostZone(): string {
  try {
    const zone = realpathSync("/etc/localtime").split("/zoneinfo/")[1];
    if (zone) {
      return zone;
    }
  } catch {
    // No /etc/localtime.
  }

  try {
    return readFileSync("/etc/timezone", "utf8").trim() || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Rootless podman and docker map the container's root to the caller, so
 * that what a runtime writes to a mount is the caller's; rootful docker's is
 * the host's root, and the entrypoint runs the tool as the caller.
 */
function hostUser(engine: string): { uid: number; gid: number } | null {
  const uid = process.getuid?.() ?? 0;
  if (uid === 0 || basename(engine) === "podman") {
    return null;
  }

  const version = spawnSync(engine, ["--version"], { encoding: "utf8" });
  if (/podman/i.test(version.stdout ?? "")) {
    return null;
  }

  const info = spawnSync(engine, ["info", "--format", "{{json .SecurityOptions}}"], {
    encoding: "utf8",
  });
  if ((info.stdout ?? "").includes("name=rootless")) {
    return null;
  }

  return { uid, gid: process.getgid?.() ?? uid };
}

/** SWF2ES_FLASH_GPU's render node, checked, or null. */
function gpuNode(env: NodeJS.ProcessEnv): string | null {
  const gpu = env.SWF2ES_FLASH_GPU;
  if (!gpu) {
    return null;
  }

  let device = false;
  try {
    device = statSync(gpu).isCharacterDevice();
  } catch {
    // Missing.
  }

  if (!device) {
    throw new Error(
      `SWF2ES_FLASH_GPU names ${gpu}, which is not a device: name /dev/dri/renderD<n>`,
    );
  }

  return gpu;
}

export interface RunOptions {
  /** Variables for the container's entrypoint, as SWF2ES_FLASH_TIMEOUT. */
  env?: Record<string, string>;
  /** Absolute paths to mount besides those in the arguments. */
  paths?: string[];
  /** bash in place of a tool, on a terminal if there is one. */
  shell?: boolean;
}

/**
 * Run `tool` of `image` in a container of its own, its output on this
 * process's, and resolve to its status. The image is built first if missing.
 */
export async function runInContainer(
  image: FlashImage,
  tool: string,
  args: string[],
  options: RunOptions = {},
): Promise<number> {
  const engine = containerEngine("The Flash runtimes' containers");
  const ref = ensureImage(image, { engine });
  const env: Record<string, string> = { ...options.env };
  for (const name of ["SWF2ES_FLASH_SCREEN", "SWF2ES_FLASH_TIMEOUT"]) {
    const value = process.env[name];
    if (value && env[name] === undefined) {
      env[name] = value;
    }
  }

  const spec: RunSpec = {
    ref,
    tool: options.shell ? "shell" : tool,
    args,
    mounts: mountsFor(process.cwd(), [...pathsIn(args), ...(options.paths ?? [])]),
    env,
    timezone: process.env.TZ || hostZone(),
    selinux: existsSync("/sys/fs/selinux"),
    hostUser: hostUser(engine),
    gpu: gpuNode(process.env),
    watchStdin: !options.shell,
    tty: Boolean(options.shell && process.stdin.isTTY && process.stdout.isTTY),
  };

  // The pipe on the client's standard input is never written to nor
  // closed: it closes as this process ends, however it ends.
  const child = spawn(engine, runArgs(spec), {
    stdio: [options.shell ? "inherit" : "pipe", "inherit", "inherit"],
  });
  child.stdin?.on("error", () => {});
  const forward = () => child.kill("SIGTERM");
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, forward);
  }

  return new Promise((done) => {
    child.once("error", (e) => {
      console.error(`swf2es-flash: ${engine} did not run: ${e.message}`);
      done(LAUNCH_FAILED);
    });
    child.once("exit", (code, signal) => {
      done(code ?? 128 + (signal ? constants.signals[signal] : 0));
    });
  });
}

function usage(): never {
  console.error(
    [
      "usage: node oracle/containers.ts --build [adl|fp32|fp11|wine...]",
      "       node oracle/containers.ts run <adl|fp32|fp11> <tool> [args...]",
      "       node oracle/containers.ts shell <adl|fp32|fp11> [args...]",
      "       node oracle/containers.ts --prune",
    ].join("\n"),
  );
  process.exit(2);
}

/** The images a tool runs in: wine, their base, has no entrypoint. */
const RUNNABLE: FlashImage[] = ["adl", "fp32", "fp11"];

function imageArg(name: string | undefined, images = IMAGES): FlashImage {
  if (!name || !images.includes(name as FlashImage)) {
    usage();
  }

  return name as FlashImage;
}

/** Remove the images built from sources other than today's. */
function prune(): void {
  const engine = containerEngine("The Flash runtimes' containers");
  const current = new Set(IMAGES.map((image) => imageRef(image)));
  const listed = spawnSync(engine, ["images", "--format", "{{.Repository}}:{{.Tag}}"], {
    encoding: "utf8",
  });
  for (const ref of (listed.stdout ?? "").split("\n")) {
    if (ref.startsWith(TAG_PREFIX) && !current.has(ref)) {
      console.error(`swf2es-flash: removing ${ref}`);
      spawnSync(engine, ["rmi", ref], { stdio: "inherit" });
    }
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  requireLinux();
  switch (command) {
    case "--build": {
      const images = rest.length ? rest.map((name) => imageArg(name)) : (["adl"] as FlashImage[]);
      for (const image of images) {
        console.error(ensureImage(image, { rebuild: true }));
      }

      return 0;
    }

    case "--prune":
      prune();
      return 0;

    case "run": {
      const [image, tool, ...args] = rest;
      if (!tool) {
        usage();
      }

      return runInContainer(imageArg(image, RUNNABLE), tool, args);
    }

    case "shell": {
      const [image, ...args] = rest;
      return runInContainer(imageArg(image, RUNNABLE), "shell", args, { shell: true });
    }

    default:
      usage();
  }
}

if (process.argv[1] === containersScript) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (e) {
    console.error(`swf2es-flash: ${(e as Error).message}`);
    process.exit(LAUNCH_FAILED);
  }
}
