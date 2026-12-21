// Where the element and its SWFs write what they have to say: a SWF's
// trace() and print, warnings, and errors its code threw and nothing
// caught. Every line goes through log(), which the page's configuration
// filters by level and sends to its logger, the console by default.
import { configuration } from "./config.js";

/**
 * How much is written, each level taking in those before it: "off", nothing;
 * "error", what a SWF threw and nothing caught; "warn", also what the player
 * could not do; "info", also the SWFs' trace() (the default); "debug", also
 * each load's steps.
 */
export type LogLevel = "off" | "error" | "warn" | "info" | "debug";

/** A level the player writes a line at: every LogLevel but "off". */
export type LineLevel = Exclude<LogLevel, "off">;

/** A sink for the player's lines, one method a level: `console` is one. */
export interface Logger {
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
}

const LEVELS: readonly LogLevel[] = ["off", "error", "warn", "info", "debug"];

/** The console, a SWF's trace() on its log as ever, where a page's tools look for it. */
const CONSOLE: Logger = {
  error: (message) => console.error(message),
  warn: (message) => console.warn(message),
  info: (message) => console.log(message),
  debug: (message) => console.debug(message),
};

function isLogLevel(value: unknown): value is LogLevel {
  return LEVELS.includes(value as LogLevel);
}

/**
 * Whether `level`'s lines are written now, by the configuration in force:
 * a list writes the levels it names alone, a single level those up to it.
 */
function logs(level: LineLevel): boolean {
  const set = configuration().logLevel;
  if (Array.isArray(set)) {
    return set.includes(level);
  }

  const at = isLogLevel(set) ? set : "info";
  return LEVELS.indexOf(level) <= LEVELS.indexOf(at);
}

/** `message` written at `level`, where the configuration lets it through. */
export function log(level: LineLevel, message: string): void {
  if (!logs(level)) {
    return;
  }

  const logger = configuration().logger ?? CONSOLE;
  // A page's logger that throws must not stop the SWF that wrote the line.
  try {
    logger[level](message);
  } catch (error) {
    reportLater(error);
  }
}

/** An error of the page's own, reported as an uncaught one without unwinding the player. */
function reportLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}
