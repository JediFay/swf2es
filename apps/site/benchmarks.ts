// The home page's figures against Flash Player, and Ruffle's beside them, read from
// docs/benchmarks.md as the site builds, so they are the ones the repository last published:
// AS3's benchmarks by their totals, AVM1's sections, each as swf2es' median against Flash's,
// the AS3 sections still behind, and the lines that say how and when they were run and which
// of Ruffle's figures do not compare. Anything that does not read as expected fails the build
// rather than putting wrong figures on the page.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** One row: medians in ms, and Flash's over swf2es'. */
export interface Race {
  name: string;
  swf2es: number;
  flash: number;
  /** Null where the docs give none. */
  ruffle: number | null;
  /** Whether the docs bracket Ruffle's time, or a part of it, as not comparable. */
  bracketed: boolean;
  ratio: number;
}

/** How a set's runs were made, each a sentence or more without its last full stop. */
export interface Run {
  /** The runs' count, date, machine and players. */
  made: string;
  /** Ruffle's version and run where the docs give them apart from the others', else empty. */
  ruffle: string;
  /** Why Ruffle's bracketed figures do not compare, by the rows' names, else empty. */
  brackets: string;
}

export interface Benchmarks {
  avm2: Race[];
  avm1: Race[];
  /** How many of AS3's sections, within those totals, are still behind Flash. */
  behind: number;
  /** The AS3 benchmarks timed but not among its rows, and why, without its last full stop. */
  untold: string;
  run: { avm2: Run; avm1: Run };
}

const AVM2 = "## AVM2 against Flash";
const AVM1 = "## AVM1 against Flash";
/** The tables of a run against Flash, which are read by these names. */
const HEADER = "| Section | swf2es | Flash | Ruffle | Flash / swf2es |";

/** What each AS3 benchmark times, for its row, in the order the page shows them. */
const AVM2_NAMES: Record<string, string> = {
  primitives: "String and number methods",
  typed: "Typed calls and new",
  untyped: "Untyped names",
  "native-collections": "Array and Vector natives",
  enumeration: "for-in and for each",
  dictionary: "Dictionaries",
  vector: "Vector and Array indexing",
  pixels: "BitmapData pixels",
  display: "The display list",
  "display-frames": "10,000 Sprites a frame",
  as3pb: "Protobuf, AMF3 and JSON",
  lz4: "LZ4 by Crossbridge",
  "draw-path": "Path drawing",
};

/**
 * Ruffle and its version, a release's ("Ruffle 0.8.0") or a nightly's date ("Ruffle nightly
 * 2026-12-22", "Ruffle's nightly of 2026-12-22").
 */
const RUFFLE =
  /\bRuffle(?:'s)?,?(?: (?:web build|build|release|version|is|at|the))*,? \(?(?:v?\d+\.\d+\.\d+(?![.\d]*\d)|nightly(?: build| release)?(?: of| from)?[ -]\d{4}-\d{2}-\d{2}|\d{4}-\d{2}-\d{2} nightly)/;
/** How the sentence starts that says why figures of Ruffle's are in brackets. */
const BRACKETS = "Ruffle's bracketed figures are not comparable: ";
/** How the paragraph starts that says which AS3 benchmarks the tables leave out, and why. */
const UNTOLD = "Timed but not among these totals: ";
/** A figure of Ruffle's marked as not comparable. */
const bracketed = (cell: string) => /[([]/.test(cell);

const fail = (why: string): never => {
  throw new Error(`docs/benchmarks.md no longer reads as the home page expects: ${why}`);
};

/** The lines of the section headed `heading`, up to the next heading of its level. */
function section(text: string, heading: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) {
    fail(`it has no "${heading}"`);
  }

  const end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

const cellsOf = (line: string) =>
  line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());

/**
 * The rows of the run that `lines` dates first ("Medians of …"), each by its header's names:
 * the table that follows that paragraph, and those after it that a paragraph says are "In the
 * same run". A table of another run, or of anything else, ends them.
 */
function runRows(lines: string[]): Record<string, string>[] {
  const start = lines.findIndex((line) => line.startsWith("Medians of"));
  if (start < 0) {
    fail("a run against Flash has no paragraph that starts with Medians of");
  }

  const rows: Record<string, string>[] = [];
  let paragraph = lines[start];
  let tables = 0;

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("|")) {
      if (line.trim() !== "" && lines[i - 1].trim() === "") {
        paragraph = line;
      }
      continue;
    }

    // A table: the run's first, or one the paragraph before it puts in the same run.
    if (tables > 0 && !paragraph.startsWith("In the same run")) {
      break;
    }
    if (line !== HEADER) {
      fail(`a table's header is "${line}", not "${HEADER}"`);
    }

    tables++;
    const names = cellsOf(line);
    // Past the header and its rule, to the table's end.
    for (i += 2; i < lines.length && lines[i].startsWith("|"); i++) {
      const cells = cellsOf(lines[i]);
      if (cells.length !== names.length) {
        fail(`the row "${lines[i]}" has ${cells.length} cells, not ${names.length}`);
      }
      rows.push(Object.fromEntries(names.map((name, j) => [name, cells[j]])));
    }
    paragraph = "";
  }

  return rows;
}

/** Ruffle's median, bracketed or not, but none where the cell is empty or a dash. */
function ruffle(row: Record<string, string>): number | null {
  if (/^[-–—]?$/.test(row.Ruffle)) {
    return null;
  }

  const figure = Number(row.Ruffle.replace(/^\((.+)\)$|^\[(.+)\]$/, "$1$2").replaceAll(",", ""));
  return figure > 0 ? figure : fail(`"${row.Section}" has "${row.Ruffle}" for Ruffle`);
}

/**
 * A row's medians and ratio, its ratio checked against the medians to its printed places,
 * rounded down, never in swf2es' favour.
 */
function race(name: string, row: Record<string, string>): Race {
  const figure = (cell: string) => Number(cell.replace(/[,×]/g, ""));
  const result = {
    name,
    swf2es: figure(row.swf2es),
    flash: figure(row.Flash),
    ruffle: ruffle(row),
    bracketed: bracketed(row.Ruffle),
    ratio: figure(row["Flash / swf2es"]),
  };
  if (!(result.swf2es > 0 && result.flash > 0 && result.ratio > 0)) {
    fail(`"${row.Section}" has no figures to read`);
  }

  const places = row["Flash / swf2es"].replace("×", "").split(".")[1]?.length ?? 0;
  const scale = 10 ** places;
  if (Math.floor((result.flash * scale) / result.swf2es) !== Math.round(result.ratio * scale)) {
    fail(`"${row.Section}" says ${row["Flash / swf2es"]}, not Flash over swf2es, rounded down`);
  }

  return result;
}

/** A total's row, by itself under its benchmark's bold heading, or named for the benchmark. */
const TOTAL = /^(?:(\S+?),? )?total$/;

/**
 * AS3's benchmarks by their totals: a group's "total" under its bold heading, or a row
 * named for the benchmark and "total"; and its sections behind Flash, which every other
 * row is. A total with a section in brackets for Ruffle is no more comparable than it.
 */
function avm2(rows: Record<string, string>[]): { races: Race[]; behind: number } {
  const totals = new Map<string, Race>();
  const partly = new Set<string>();
  let behind = 0;
  let group = "";

  for (const row of rows) {
    const heading = /^\*\*(.+)\*\*$/.exec(row.Section);
    const total = TOTAL.exec(row.Section);
    if (heading) {
      group = heading[1];
    } else if (total) {
      const name = total[1] ?? group;
      if (!(name in AVM2_NAMES)) {
        fail(`its AS3 total "${row.Section}" is of a benchmark the home page does not name`);
      }
      if (totals.has(name)) {
        fail(`it has two totals of ${name}`);
      }
      totals.set(name, race(AVM2_NAMES[name], row));
    } else {
      if (race(row.Section, row).ratio < 1) {
        behind++;
      }
      if (bracketed(row.Ruffle)) {
        // "enumeration holey-in" names its benchmark; a section under a heading does not.
        const [first, ...rest] = row.Section.split(" ");
        partly.add(rest.length > 0 ? first : group);
      }
    }
  }

  const missing = Object.keys(AVM2_NAMES).filter((name) => !totals.has(name));
  if (missing.length > 0) {
    fail(`it has no total of ${missing.join(", ")}`);
  }

  for (const name of partly) {
    const total = totals.get(name) ?? fail(`Ruffle's brackets are in "${name}", without a total`);
    total.bracketed = true;
  }

  return { races: Object.keys(AVM2_NAMES).map((name) => totals.get(name) as Race), behind };
}

/** AVM1's sections, each a bar of its own; a total, if one came, is not one of them. */
function avm1(rows: Record<string, string>[]): Race[] {
  const races = rows.filter((row) => !TOTAL.test(row.Section)).map((row) => race(row.Section, row));
  if (races.length === 0) {
    fail("its run of AVM1 has no sections");
  }

  return races;
}

/** The text of the paragraph that starts at `start`, on one line, without its last mark. */
function paragraph(lines: string[], start: number): string {
  const end = lines.findIndex((line, i) => i > start && line.trim() === "");
  return lines
    .slice(start, end < 0 ? undefined : end)
    .join(" ")
    .replace(/\s+/g, " ")
    .replaceAll("`", "")
    .replace(/[:.]$/, "");
}

/**
 * Why the bracketed rows do not compare, from the sentence that starts as BRACKETS does: for
 * each benchmark or section, "in <name> and <name> it does this", or "its results differ",
 * split by semicolons, each name put as its row on the page has it.
 */
function brackets(lines: string[], races: Race[], names: Record<string, string>): string {
  const marked = races.filter((race) => race.bracketed).map((race) => race.name);
  const start = lines.findIndex((line) => line.startsWith(BRACKETS.trim()));
  if (start < 0) {
    return marked.length === 0 ? "" : fail(`no line starts with "${BRACKETS.trim()}"`);
  }

  const explained: string[] = [];
  const reasons = paragraph(lines, start)
    .slice(BRACKETS.length)
    .split(/\. /)[0]
    .split("; ")
    .map((reason) => {
      const read = /^in (.+?),? (its? .+)$/.exec(reason);
      if (!read) {
        return fail(`"${reason}" does not say in what and why Ruffle's figure is bracketed`);
      }

      const rows = read[1].split(/, | and /).map((name) => names[name] ?? name);
      explained.push(...rows);
      return `in ${rows.join(" and ")}, ${read[2]}`;
    });

  const wrong = [
    ...marked.filter((name) => !explained.includes(name)),
    ...explained.filter((name) => !marked.includes(name)),
  ];
  if (wrong.length > 0) {
    fail(`Ruffle's brackets and the reasons for them differ on ${wrong.join(", ")}`);
  }

  return reasons.join("; ");
}

/**
 * How the runs were made, from the paragraph that starts "Medians of": its first sentence, and
 * from the sentence that names Ruffle's version on, where that is a later one.
 */
function run(lines: string[], races: Race[], names: Record<string, string> = {}): Run {
  const [first, ...rest] = paragraph(
    lines,
    lines.findIndex((line) => line.startsWith("Medians of")),
  ).split(/\. /);
  const made = first.replace(/, in ms$/, "");
  // A nightly's date is not the run's.
  if (!/\d{4}-\d{2}-\d{2}/.test(made.replace(RUFFLE, ""))) {
    fail(`its run "${made}" has no date`);
  }

  const later = rest.findIndex((sentence) => RUFFLE.test(sentence));
  if (!RUFFLE.test(made) && later < 0 && races.some((race) => race.ruffle !== null)) {
    fail(`its run "${made}" has Ruffle's figures without its version`);
  }

  return {
    made,
    ruffle: RUFFLE.test(made) || later < 0 ? "" : rest.slice(later).join(". "),
    brackets: brackets(lines, races, names),
  };
}

/** Which AS3 benchmarks are timed but have no row, and why, from their paragraph. */
function untold(lines: string[]): string {
  const start = lines.findIndex((line) => line.startsWith(UNTOLD.trim()));
  if (start < 0) {
    return fail(`no line starts with "${UNTOLD.trim()}"`);
  }

  return paragraph(lines, start).slice(UNTOLD.length);
}

/** The figures in `text`, docs/benchmarks.md's. */
export function readBenchmarks(text: string): Benchmarks {
  const avm2Lines = section(text, AVM2);
  const avm1Lines = section(text, AVM1);
  const { races, behind } = avm2(runRows(avm2Lines));
  const sections = avm1(runRows(avm1Lines));

  return {
    avm2: races,
    avm1: sections,
    behind,
    untold: untold(avm2Lines),
    run: { avm2: run(avm2Lines, races, AVM2_NAMES), avm1: run(avm1Lines, sections) },
  };
}

export const benchmarks = (root: string): Benchmarks =>
  readBenchmarks(readFileSync(join(root, "docs/benchmarks.md"), "utf8"));
