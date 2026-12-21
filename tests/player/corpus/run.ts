// Plays Ruffle's corpus in the player and scores each test's standing
// against baseline.json: of the lines Flash traced, how many the player
// matched before the first difference, and what stopped it, if anything.
// A change may not lower a standing; one that raises it is recorded with
// --update-baseline. A test whose standing varies from run to run is set
// to null and not compared, as --relax does for each test that differs.
//
//   node tests/player/corpus/run.ts [--update-baseline | --relax] [--diff [--dump]] [--distance]
//                                   [path prefix...]
//
// --diff prints, for each test that does not pass, the lines where the
// player's trace and Flash's part, and what stopped the player; a
// regression shows them without it, below its standing before and after.
//
// --distance ranks the tests that do not pass by how far they are from
// passing, nearest first: the expected lines the player's trace differs
// on, position by position and as a line diff (which one missing or
// extra line does not throw off), the lines it traced past Flash's or
// left out, and the first line that differs. The standing is still only
// the matched prefix; this report shows where one early line hides a
// test that otherwise matches.
//
// The avm1/, avm2/, timeline/, import_assets/ and mixed_avm/ tests with an output.txt, less
// those the collector ignores (input, audio, video, fonts). Traces compare, and the .sol
// files of the SharedObjects a test names, after its run, byte for byte, a difference its
// error; the frames are the Flash oracle's business (check-references.ts). Each test's
// SharedObjects start empty, kept apart from every other test's; a test Ruffle plays
// twice is played twice, the second run finding what the first saved, its trace the
// two runs' one after the other.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type PlayerJob, type PlayerResult, runPlayer } from "../chrome.ts";
import { libraryAbcs } from "../libraries.ts";
import { collectRuffle, corpus, type RuffleTest, type SolCheck } from "./ruffle.ts";
import { passed, type Standing } from "./standing.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const baselineFile = `${here}baseline.json`;
const args = process.argv.slice(2);
const update = args.includes("--update-baseline");
const relax = args.includes("--relax");
const diff = args.includes("--diff");
const dump = args.includes("--dump");
const distanceReport = args.includes("--distance");
const prefixes = args.filter((a) => !a.startsWith("--"));
/** A test's scripts may run this long; frames beyond it are a timeout. */
const TIMEOUT = 20_000;
/** A test asking for more frames than this runs this many: a tick a frame, nothing waits for time. */
const MAX_FRAMES = 300;

const tests = collectRuffle(
  prefixes.length ? prefixes : ["avm1/", "avm2/", "timeline/", "import_assets/", "mixed_avm/"],
).filter((t) => t.output !== null && !t.ignore);
if (tests.length === 0) {
  console.error("no tests; is the corpus fetched (node tests/player/corpus/fetch-ruffle.ts)?");
  process.exit(2);
}

// The libraries the page serves the tests' code with, fetched if missing.
libraryAbcs();
console.log(`${tests.length} tests`);
const started = performance.now();
let done = 0;
// Each test's runs: one, or two for a test Ruffle plays twice, the second just after the first.
const jobs: PlayerJob[] = [];
const firstJob: number[] = [];
for (const t of tests) {
  firstJob.push(jobs.length);
  const job: PlayerJob = {
    swf: new Uint8Array(readFileSync(t.swf)),
    frames: Math.min(t.frames, MAX_FRAMES),
    capture: [],
    // Served from its directory, so that what a test loads by relative URL is there.
    url: `/corpus/${t.path}/test.swf`,
    input: t.input ? JSON.parse(readFileSync(t.input, "utf8")) : undefined,
    viewport: t.viewport ?? undefined,
    logFetch: t.logFetch,
    socket: t.socket ? JSON.parse(readFileSync(t.socket, "utf8")) : undefined,
    air: t.air,
    // Flash recorded each test as its own root, at its own SWF version's API version.
    apiVersion: "root",
    storage: {},
    // Flash's .sol files write a date's zone, and these were written in UTC.
    timezone: t.sharedObjects.length ? "UTC" : undefined,
    // Recorded from Flash Player's debug projector's log.
    debugLog: true,
  };
  jobs.push(job);
  if (t.output2 !== null) {
    jobs.push({ ...job, storage: "previous" });
  }
}

const played = await runPlayer(jobs, {
  timeout: TIMEOUT,
  mounts: [["/corpus/", `${corpus}/`]],
  onResult: () => {
    done++;
    if (done % 100 === 0) {
      console.log(
        `  ${done} of ${jobs.length}, ${Math.round((performance.now() - started) / 1000)} s`,
      );
    }
  },
});

// A test's result: its runs' traces one after the other, the first error, else the first
// SharedObject whose file is not Flash's.
const results: PlayerResult[] = tests.map((t, i) => {
  const first = played[firstJob[i]];
  const second = t.output2 !== null ? played[firstJob[i] + 1] : null;
  return {
    ...first,
    trace: second ? [...first.trace, ...second.trace] : first.trace,
    error: first.error ?? second?.error ?? solError(t.sharedObjects, first.storage ?? {}),
  };
});

/**
 * How the first SharedObject of `checks` whose file is not Flash's differs, or null for none.
 * Ruffle's keys have localhost where a local SWF's are kept, the player's none, or
 * #localWithNet for one in that sandbox, as Flash keeps them; an AMF3 file's key ends in
 * #amf3.
 */
function solError(checks: SolCheck[], files: Record<string, Uint8Array>): string | null {
  const local = (key: string) => key.replace(/^(localhost|#localWithNet)(?=\/)/, "");
  for (const check of checks) {
    if (!existsSync(check.expected)) {
      return `SharedObject ${check.key}: no ${check.expected}`;
    }

    const expected = new Uint8Array(readFileSync(check.expected));
    const key = Object.keys(files).find((k) => local(k.replace(/#amf3$/, "")) === local(check.key));
    const actual = key === undefined ? null : files[key];
    if (actual === null) {
      return `SharedObject ${check.key}: not written`;
    }

    let at = 0;
    while (at < actual.length && at < expected.length && actual[at] === expected[at]) {
      at++;
    }

    if (at < actual.length || at < expected.length) {
      return `SharedObject ${check.key}: ${actual.length} bytes where Flash's has ${expected.length}, the first differing at ${at}`;
    }
  }

  return null;
}

const standings: Record<string, Standing> = {};
for (const [i, t] of tests.entries()) {
  standings[t.path] = standing(t, results[i]);
  if (diff && !passed(standings[t.path])) {
    showDiff(t, results[i], standings[t.path]);
  }
}

/**
 * Where the traces part, three lines of each side from there (every line
 * from the start with --dump), after a line naming the test and its error
 * unless the caller has.
 */
function showDiff(t: RuffleTest, r: PlayerResult, s: Standing, named = false): void {
  const expected = expectedLines(t);
  if (!named) {
    console.log(`\n${t.path}: ${s.matched} of ${s.lines} lines${s.error ? `, ${s.error}` : ""}`);
  }

  const last = Math.max(expected.length, r.trace.length);
  for (let i = dump ? 0 : s.matched; i < (dump ? last : Math.min(s.matched + 3, last)); i++) {
    if (i < expected.length) {
      console.log(`  flash  | ${expected[i]}`);
    }

    if (i < r.trace.length) {
      console.log(`  player | ${r.trace[i]}`);
    }
  }
}

/** What Flash traced, its second run's after its first's for a test played twice. */
function expectedLines(t: RuffleTest): string[] {
  const lines = (output: string) => {
    const text = output.replace(/\r\n/g, "\n").replace(/\n$/, "");
    return text === "" ? [] : text.split("\n");
  };

  return [...lines(t.output as string), ...(t.output2 === null ? [] : lines(t.output2))];
}

function standing(t: RuffleTest, r: PlayerResult): Standing {
  const expected = expectedLines(t);
  const lines = expected.length;
  let matched = 0;
  while (matched < lines && matched < r.trace.length && r.trace[matched] === expected[matched]) {
    matched++;
  }

  return { matched, lines, traced: r.trace.length, error: r.error };
}

if (distanceReport) {
  showDistances();
}

/** How far a failing test's trace is from Flash's. */
interface Distance {
  path: string;
  /** The test's index in `tests` and `results`. */
  index: number;
  lines: number;
  /** Positions below both lengths where the lines differ. */
  positional: number;
  /** Lines traced past Flash's last (positive) or left out (negative). */
  extra: number;
  /** Lines a line diff removes or adds to turn the trace into Flash's. */
  edits: number;
  /** Index of the first line that differs, or -1 when only an error stops the test. */
  first: number;
  error: string | null;
}

function showDistances(): void {
  const distances: Distance[] = [];
  for (const [i, t] of tests.entries()) {
    if (!passed(standings[t.path])) {
      distances.push(distance(t, i));
    }
  }

  // Nearest first; an error counts as a line to fix.
  const cost = (d: Distance) => d.edits + (d.error ? 1 : 0);
  distances.sort((a, b) => cost(a) - cost(b) || b.lines - a.lines || (a.path < b.path ? -1 : 1));
  console.log(`\n${distances.length} tests that do not pass, nearest first:`);
  console.log("  edits  positional  extra  lines  test");
  for (const d of distances) {
    const extra = d.extra > 0 ? `+${d.extra}` : String(d.extra);
    console.log(
      `  ${String(d.edits).padStart(5)}  ${String(d.positional).padStart(10)}  ${extra.padStart(5)}  ${String(d.lines).padStart(5)}  ${d.path}${d.error ? `  [${d.error.split("\n")[0].slice(0, 100)}]` : ""}`,
    );
    if (d.first >= 0) {
      const expected = expectedLines(tests[d.index]);
      const trace = results[d.index].trace;
      console.log(`         line ${d.first + 1}`);
      console.log(`           flash  | ${clip(expected[d.first])}`);
      console.log(`           player | ${clip(trace[d.first])}`);
    }
  }
}

function clip(line: string | undefined): string {
  if (line === undefined) {
    return "(none)";
  }

  return line.length > 160 ? `${line.slice(0, 160)}...` : line;
}

function distance(t: RuffleTest, index: number): Distance {
  const r = results[index];
  const expected = expectedLines(t);
  const trace = r.trace;
  const shorter = Math.min(expected.length, trace.length);
  let positional = 0;
  let first = -1;
  for (let i = 0; i < shorter; i++) {
    if (expected[i] !== trace[i]) {
      positional++;
      if (first < 0) {
        first = i;
      }
    }
  }

  if (first < 0 && expected.length !== trace.length) {
    first = shorter;
  }

  return {
    path: t.path,
    index,
    lines: expected.length,
    positional,
    extra: trace.length - expected.length,
    edits: lineEdits(expected, trace),
    first,
    error: r.error,
  };
}

/**
 * Lines removed plus lines added by a longest-common-subsequence diff, after
 * the common head and tail. A diff too big to tabulate counts every line of
 * the middles.
 */
function lineEdits(a: string[], b: string[]): number {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    head++;
  }

  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }

  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (n === 0 || m === 0 || n * m > 25_000_000) {
    return n + m;
  }

  // One row of the LCS table at a time.
  let previous = new Uint32Array(m + 1);
  let row = new Uint32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    const line = a[head + i - 1];
    for (let j = 1; j <= m; j++) {
      row[j] = line === b[head + j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], row[j - 1]);
    }

    [previous, row] = [row, previous];
  }

  return n + m - 2 * previous[m];
}

const passes = Object.values(standings).filter(passed).length;
console.log(
  `${passes} of ${tests.length} match Flash's trace, ${Math.round((performance.now() - started) / 1000)} s`,
);

// What stopped the player, by what the error names, most common first.
const stops = new Map<string, number>();
for (const s of Object.values(standings)) {
  if (s.error) {
    // Numbers vary (error ids, counts); the words are the kind.
    const key = s.error.replace(/\b\d+\b/g, "#").slice(0, 80);
    stops.set(key, (stops.get(key) ?? 0) + 1);
  }
}
for (const [key, n] of [...stops].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${String(n).padStart(4)}  ${key}`);
}

// Against the baseline: a lower standing is a regression, a higher one shows.
const baseline = readBaseline();
if (update) {
  for (const path of Object.keys(standings)) {
    if (baseline[path] === null) {
      standings[path] = null as unknown as Standing;
    }
  }

  writeBaseline(prefixes.length ? { ...baseline, ...standings } : standings);
} else {
  const regressions: { path: string; was: Standing | undefined }[] = [];
  const improved: string[] = [];
  for (const [path, s] of Object.entries(standings)) {
    if (!(path in baseline)) {
      regressions.push({ path, was: undefined });
      continue;
    }

    const before = baseline[path];
    if (before === null) {
      continue;
    }
    if (
      (passed(before) && !passed(s)) ||
      s.matched < before.matched ||
      (s.error && !before.error)
    ) {
      regressions.push({ path, was: before });
    } else if (s.matched > before.matched || (passed(s) && !passed(before))) {
      improved.push(`${path}: ${describe(s)}, was ${describe(before)}`);
    }
  }

  if (improved.length) {
    console.log(
      `  ${improved.length} tests stand higher than baseline.json (record with --update-baseline):`,
    );
    for (const line of improved.slice(0, 50)) {
      console.log(`    ${line}`);
    }
  }

  if (relax) {
    for (const r of regressions) {
      baseline[r.path] = null;
    }

    writeBaseline(baseline);
    console.log(`  baseline: relaxed ${regressions.length} tests`);
  } else if (regressions.length) {
    console.log(`\n${regressions.length} regressions:`);
    const index = new Map(tests.map((t, i) => [t.path, i]));
    for (const { path, was } of regressions.slice(0, 50)) {
      const line = was
        ? `${path}: ${describe(standings[path])}, was ${describe(was)}`
        : `${path}: ${describe(standings[path])}, not in baseline.json (run with --update-baseline)`;
      // As an annotation, CI shows it on the run's summary too; escaped, an error's
      // lines stay one annotation.
      const escaped = line.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
      console.log(
        process.env.GITHUB_ACTIONS ? `::error title=corpus regression::${escaped}` : `\n${line}`,
      );

      // --diff has shown it already.
      const i = index.get(path) as number;
      if (!diff && !passed(standings[path])) {
        showDiff(tests[i], results[i], standings[path], true);
      }
    }

    process.exitCode = 1;
  }
}

/** A standing in words: "3 of 5 lines, 4 traced, timeout". */
function describe(s: Standing): string {
  const traced = s.traced === s.lines ? "" : `, ${s.traced} traced`;
  return `${s.matched} of ${s.lines} lines${traced}${s.error ? `, ${s.error}` : ""}`;
}

function readBaseline(): Record<string, Standing | null> {
  try {
    return JSON.parse(readFileSync(baselineFile, "utf8"));
  } catch {
    return {};
  }
}

function writeBaseline(b: Record<string, Standing | null>): void {
  const sorted = Object.keys(b).sort();
  const lines = sorted.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(b[k])}`);
  writeFileSync(baselineFile, `{\n${lines.join(",\n")}\n}\n`);
  console.log(`  baseline: wrote ${sorted.length} tests`);
}
