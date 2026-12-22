// Where the element and its SWFs write what they have to say: a SWF's
// trace() and print, warnings, and errors its code threw and nothing
// caught. Every line goes through log(), which the page's configuration
// filters by level and sends to its logger, the console by default.
import { type Configuration, configuration } from "./config.js";

/**
 * How much is written, each level taking in those before it: "off", nothing;
 * "error", what a SWF threw and nothing caught; "warn", also what the player
 * could not do; "info", also the SWFs' trace() (the default); "debug", also
 * each load's steps.
 */
export type LogLevel = "off" | "error" | "warn" | "info" | "debug";

/** A level the player writes a line at: every LogLevel but "off". */
export type LogLineLevel = Exclude<LogLevel, "off">;

/**
 * A sink for the player's lines, one method a level: `console` is one. A
 * level it has no method for is not written.
 */
export type Logger = Partial<Record<LogLineLevel, (message: string) => void>>;

const LINE_LEVELS: readonly LogLineLevel[] = ["error", "warn", "info", "debug"];

/** The console, a SWF's trace() on its log as ever, where a page's tools look for it. */
const CONSOLE: Logger = {
  error: (message) => console.error(message),
  warn: (message) => console.warn(message),
  info: (message) => console.log(message),
  debug: (message) => console.debug(message),
};

/** A level's bit in a mask of the levels written. */
const BIT: Record<LogLineLevel, number> = { error: 1, warn: 2, info: 4, debug: 8 };

/** What a configuration writes, worked out once for each one configure() makes. */
let settled: { config: Readonly<Configuration>; mask: number; logger: Logger } | null = null;

/**
 * The warnings given for values of `logLevel` that are no level, each once a
 * page: every configure() makes a new configuration, which a page may call
 * again and again with the same `logLevel`.
 */
const warned = new Set<string>();

function warnOnce(message: string): void {
  if (!warned.has(message)) {
    warned.add(message);
    console.warn(message);
  }
}

/** The levels `logLevel` writes, as a mask; a value it does not know warned of once a page. */
function mask(logLevel: Configuration["logLevel"]): number {
  if (logLevel === undefined) {
    return BIT.error | BIT.warn | BIT.info;
  }

  if (Array.isArray(logLevel)) {
    let bits = 0;
    for (const level of logLevel as readonly unknown[]) {
      if (LINE_LEVELS.includes(level as LogLineLevel)) {
        bits |= BIT[level as LogLineLevel];
      } else {
        warnOnce(`swf2es: logLevel has no level ${JSON.stringify(level)}`);
      }
    }

    return bits;
  }

  if (logLevel === "off") {
    return 0;
  }

  const at = LINE_LEVELS.indexOf(logLevel as LogLineLevel);
  if (at < 0) {
    warnOnce(`swf2es: logLevel ${JSON.stringify(logLevel)} is no level, "info" used`);
    return BIT.error | BIT.warn | BIT.info;
  }

  return (BIT[LINE_LEVELS[at]] << 1) - 1;
}

/** `message` written at `level`, where the configuration lets it through and the logger has the level. */
export function log(level: LogLineLevel, message: string): void {
  const config = configuration();
  if (settled?.config !== config) {
    settled = { config, mask: mask(config.logLevel), logger: config.logger ?? CONSOLE };
  }

  if ((settled.mask & BIT[level]) === 0) {
    return;
  }

  const logger = settled.logger;
  const write = logger[level];
  if (typeof write === "function") {
    // A page's logger that throws must not stop the SWF that wrote the line.
    guarded(() => write.call(logger, message));
  }
}

/** What the page's code gives back, an error it throws reported as uncaught without unwinding the player. */
export function guarded<T>(call: () => T): T | undefined {
  try {
    return call();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
    return undefined;
  }
}
