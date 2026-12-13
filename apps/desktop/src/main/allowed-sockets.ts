// --allow-socket=host:port[,host:port...]: the servers the SWF the command
// line opens may connect a socket to without the prompt that asks the user,
// for a run with no one to answer it, a server's or a test's. Each names a
// host and a port, or `*` for every port of that host; never every host.
// The grant is that SWF's alone, for this run, and never kept in the
// settings; it stands only for the user's answer: the SWF still needs the
// network, and a remote one its socket policy, unless --ignore-policy-files
// stands in for it.
//
// Without Electron, so that node tests it (tests/desktop/allowed-sockets.test.ts).
import { isIPv6 } from "node:net";
import { hostOf } from "./network-rules.ts";

/**
 * A server --allow-socket names: its host as a URL's hostname has it, without its root's dot,
 * and its port.
 */
export interface AllowedSocket {
  host: string;
  /** Null for every port of the host. */
  port: number | null;
}

const SWITCH = "--allow-socket";

/** The server `entry` names, or why it names none. */
function allowedSocket(entry: string): AllowedSocket | string {
  const match = /^(\[[^\]]*\]|[^:]*):(\d{1,5}|\*)$/.exec(entry);
  if (!match) {
    return `${entry} is not host:port`;
  }

  if (match[1].includes("*")) {
    return `${entry} names no host: a host is named exactly, never by a wildcard`;
  }

  const host = hostOf(match[1]);
  if (host === null) {
    return `${entry} names no host name or address`;
  }

  const port = match[2] === "*" ? null : Number(match[2]);
  if (port !== null && (port < 1 || port > 65535)) {
    return `${entry} names no TCP port`;
  }

  return { host, port };
}

/**
 * The servers --allow-socket names among the app's arguments, those before
 * an AIR application's own after "--": null without the switch; every one
 * it names, however often it is given. One that names nothing, or a server
 * it does not read, is an error, not a run that would stop at the prompt.
 */
export function allowedSocketsArgument(
  argv: string[],
): { sockets: AllowedSocket[] } | { error: string } | null {
  const end = argv.indexOf("--");
  const own = end < 0 ? argv : argv.slice(0, end);
  let sockets: AllowedSocket[] | null = null;
  for (const arg of own) {
    if (arg === SWITCH) {
      return { error: `${SWITCH} takes its servers after an equals sign: ${SWITCH}=host:port` };
    }

    if (!arg.startsWith(`${SWITCH}=`)) {
      continue;
    }

    sockets ??= [];
    const entries = arg
      .slice(SWITCH.length + 1)
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    if (entries.length === 0) {
      return { error: `${SWITCH} names no server: ${SWITCH}=host:port` };
    }

    for (const entry of entries) {
      const allowed = allowedSocket(entry);
      if (typeof allowed === "string") {
        return { error: `${SWITCH}: ${allowed}` };
      }

      sockets.push(allowed);
    }
  }

  return sockets && { sockets };
}

/** Whether `sockets` names the server a SWF asks for, `host` as the SWF gave it. */
export function socketAllowedBy(
  sockets: readonly AllowedSocket[],
  host: string,
  port: number,
): boolean {
  const name = hostOf(host);
  return (
    name !== null && sockets.some((s) => s.host === name && (s.port === null || s.port === port))
  );
}

/** The servers as the app says them on stderr: host:port, an IPv6 host in its brackets. */
export function describeAllowedSockets(sockets: readonly AllowedSocket[]): string {
  return sockets
    .map(({ host, port }) => `${isIPv6(host) ? `[${host}]` : host}:${port ?? "*"}`)
    .join(", ");
}
