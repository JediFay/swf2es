// Flash Player's Windows projectors, 32.0.0.465 and 11.9.900.170, release
// and debug, each run on a SWF in a container of its own (oracle/containers.ts,
// whose first run builds the image).
//
//   node oracle/projector.ts <fp32|fp32-debug|fp11|fp11-debug> <file.swf | URL>
//       [--timeout <seconds>] [--capture <seconds>:<file.png>]... [--vnc <port>] [--dialogs]
//       [-- more of the projector's arguments]
//
// A debug projector's traces (its flashlog.txt) come on stdout as it writes
// them, among lines of the projector's own, such as "Warning: valueOf is
// not a function". A run ends when the projector does, its window closed or
// the SWF's fscommand("quit"), with its status, or at --timeout with 124.
// --capture saves the projector's window, its menu bar included, as a PNG
// that many seconds after it opens; --vnc serves the display on that port
// of the host's loopback, to watch; --dialogs shows the debug projector's
// dialogs for uncaught errors, which are off so that they go to the log.
import { fileURLToPath } from "node:url";
import {
  type FileProbe,
  type FlashImage,
  LAUNCH_FAILED,
  mountDirOf,
  reservedPath,
  runInContainer,
} from "./containers.ts";

const PROJECTORS: Record<string, [FlashImage, string]> = {
  fp32: ["fp32", "release"],
  "fp32-debug": ["fp32", "debug"],
  fp11: ["fp11", "release"],
  "fp11-debug": ["fp11", "debug"],
};

export interface ProjectorRun {
  image: FlashImage;
  /** The image's entrypoint tool: release or debug. */
  tool: string;
  /** The projector's arguments, the SWF first. */
  args: string[];
  /** The entrypoint's variables. */
  env: Record<string, string>;
  /** Absolute paths of captures, which the container mounts. */
  paths: string[];
}

const USAGE =
  "usage: node oracle/projector.ts <fp32|fp32-debug|fp11|fp11-debug> <file.swf | URL> " +
  "[--timeout <seconds>] [--capture <seconds>:<file.png>]... [--vnc <port>] [--dialogs] [-- args]";

/**
 * The run a command line asks for; a wrong one throws the usage. A capture
 * whose directory the container keeps for itself (/tmp, say) throws: it
 * would be written there, not on the host.
 */
export function parseProjectorArgs(argv: string[], probe?: FileProbe): ProjectorRun {
  const projector = PROJECTORS[argv[0] ?? ""];
  if (!projector) {
    throw new Error(USAGE);
  }

  const args: string[] = [];
  const captures: string[] = [];
  const env: Record<string, string> = {};
  const paths: string[] = [];
  const value = (i: number, pattern: RegExp): string => {
    const given = argv[i];
    if (given === undefined || !pattern.test(given)) {
      throw new Error(`${argv[i - 1]} takes a value like ${pattern.source}\n${USAGE}`);
    }

    return given;
  };

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--timeout":
        env.SWF2ES_FLASH_TIMEOUT = value(++i, /^\d+(\.\d+)?$/);
        break;
      case "--capture": {
        const capture = value(++i, /^\d+(\.\d+)?:[^,]+$/);
        captures.push(capture);
        const file = capture.slice(capture.indexOf(":") + 1);
        if (file.startsWith("/")) {
          const dir = mountDirOf(file, probe);
          if (reservedPath(dir)) {
            throw new Error(
              `--capture ${file}: ${dir} is the container's own, not the host's: write it elsewhere`,
            );
          }

          paths.push(file);
        }

        break;
      }
      case "--vnc":
        env.SWF2ES_FLASH_VNC = value(++i, /^\d+$/);
        break;
      case "--dialogs":
        env.SWF2ES_FLASH_DIALOGS = "1";
        break;
      case "--":
        args.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        args.push(arg);
    }
  }

  if (!args.length) {
    throw new Error(USAGE);
  }

  if (captures.length) {
    env.SWF2ES_FLASH_CAPTURE = captures.join(",");
  }

  return { image: projector[0], tool: projector[1], args, env, paths };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const run = parseProjectorArgs(process.argv.slice(2));
    process.exit(
      await runInContainer(run.image, run.tool, run.args, { env: run.env, paths: run.paths }),
    );
  } catch (e) {
    const message = (e as Error).message;
    console.error(message.startsWith("usage") ? message : `projector: ${message}`);
    process.exit(message.includes(USAGE) ? 2 : LAUNCH_FAILED);
  }
}
