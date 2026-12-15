// The player's cases made ready to play, as run.ts plays them in Chrome
// and node.ts in node: their scripts compiled by ASC in the oracle's
// container, the libraries the player links them against fetched, each
// case's SWF built, and the API version each runs at. And what their
// traces are checked against: references/<case>/trace.txt, Flash's.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HARNESS_SWF_VERSION, rootJobProblem } from "../../oracle/flash.ts";
import { cases, type PlayerCase } from "./cases.ts";
import { libraryAbcs } from "./libraries.ts";
import { compiler, compileScripts } from "./scripts.ts";

const here = fileURLToPath(new URL(".", import.meta.url));

/** A case ready to play: its SWF built, the API version it runs at and the URL it is served at. */
export type CaseJob = Omit<PlayerCase, "swf"> & {
  swf: Uint8Array;
  apiVersion: "root" | number;
  url: string | undefined;
};

/** Whether a case's trace is checked against Flash's: a scripted case's, or a traced AVM1 one's. */
export const traced = (c: PlayerCase): boolean => Boolean(c.script || c.build || c.traced);

/** Where Flash's trace of a case is kept. */
export const traceReference = (name: string): string => `${here}references/${name}/trace.txt`;

/**
 * The chosen cases' jobs, and the scripts compiled for them by name, for
 * what Flash draws in a case's place (PlayerCase.flash). The gaps' SWFs
 * are built and dropped, so that a gap case that no longer builds is
 * noticed.
 */
export function buildJobs(
  chosen: PlayerCase[],
  gaps: PlayerCase[] = [],
): { jobs: CaseJob[]; scripts: Map<string, Uint8Array> } {
  // The scripted cases' ABCs, compiled in the oracle's container, and each case's SWF;
  // the libraries the page serves them with, fetched if missing.
  const scripts = compileScripts([
    ...new Set([...chosen, ...gaps].flatMap((c) => (c.script ? [c.script] : []))),
  ]);
  if (scripts.size || chosen.some((c) => c.build)) {
    libraryAbcs();
  }

  const compile = compiler();
  const swfOf = (c: PlayerCase): Uint8Array => {
    if (c.build) {
      return c.build(compile);
    }

    return typeof c.swf === "function"
      ? c.swf(scripts.get(c.script ?? "") as Uint8Array)
      : (c.swf as Uint8Array);
  };

  for (const c of cases) {
    if (c.root && (c.capture.length || !traced(c))) {
      throw new Error(`${c.name}: a case run as the root is traced and captures no frames`);
    }
  }

  // A case's files are served beside it, its SWF at a URL there.
  const jobs = chosen.map((c): CaseJob => {
    const swf = swfOf(c);
    // As Flash would refuse it: an AS3 SWF of two frames at least.
    const problem = c.root ? rootJobProblem({ swf, frames: c.frames, capture: c.capture }) : null;
    if (problem) {
      throw new Error(`${c.name}: ${problem}`);
    }

    // A root case's from its own SWF, as the player derives it.
    const apiVersion: "root" | number = c.root ? "root" : HARNESS_SWF_VERSION;
    const url = c.files ? `/files/${c.name}/${c.name}.swf` : undefined;
    return { ...c, swf, apiVersion, url };
  });
  for (const c of gaps) {
    swfOf(c);
  }

  return { jobs, scripts };
}

/** Flash's trace of a case, a line each: its log breaks lines at "\r" as at "\n". */
export function traceLines(name: string): string[] {
  return readFileSync(traceReference(name), "utf8").replace(/\n$/, "").split(/\r|\n/);
}

/** Where a trace first parts from Flash's, `expected`, as a line to report; null when they are the same. */
export function traceMismatch(expected: string[], got: string[]): string | null {
  const at = got.findIndex((line, i) => line !== expected[i]);
  if (at < 0 && got.length === expected.length) {
    return null;
  }

  const i = at < 0 ? Math.min(got.length, expected.length) : at;
  return `trace line ${i + 1}: ${JSON.stringify(got[i] ?? "(end)")}, Flash ${JSON.stringify(expected[i] ?? "(end)")}`;
}
