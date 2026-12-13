// --allow-socket (apps/desktop/src/main/allowed-sockets.ts): the servers it
// names read from the command line, every one exactly, and the sockets a
// SWF asks for that they cover; anything it does not read stops the app.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allowedSocketsArgument,
  describeAllowedSockets,
  socketAllowedBy,
} from "../../apps/desktop/src/main/allowed-sockets.ts";

const sockets = (argv: string[]) => {
  const read = allowedSocketsArgument(argv);
  assert.ok(read && "sockets" in read, JSON.stringify(read));
  return read.sockets;
};

const error = (argv: string[]) => {
  const read = allowedSocketsArgument(argv);
  assert.ok(read && "error" in read, JSON.stringify(read));
  return read.error;
};

test("--allow-socket's servers: each host and port, every one given, a host's every port by *", () => {
  assert.equal(allowedSocketsArgument(["movie.swf", "--trace"]), null);
  assert.deepEqual(
    sockets([
      "--allow-socket=Game.Example:9000, 127.0.0.1:843",
      "movie.swf",
      "--allow-socket=[::1]:*,",
    ]),
    [
      { host: "game.example", port: 9000 },
      { host: "127.0.0.1", port: 843 },
      { host: "::1", port: null },
    ],
  );
  // Hosts as a URL has them: an address's other spelling, an international name in ASCII, and
  // without the root's dot.
  assert.deepEqual(sockets(["--allow-socket=127.1:1,bücher.example:2,dot.example.:3"]), [
    { host: "127.0.0.1", port: 1 },
    { host: "xn--bcher-kva.example", port: 2 },
    { host: "dot.example", port: 3 },
  ]);
  // An AIR application's own arguments are not the app's.
  assert.equal(allowedSocketsArgument(["app.xml", "--", "--allow-socket=h:1"]), null);
  assert.equal(
    describeAllowedSockets(sockets(["--allow-socket=a.test:1,[::1]:*"])),
    "a.test:1, [::1]:*",
  );
});

test("--allow-socket that does not read stops the app: never a blanket grant", () => {
  assert.match(error(["--allow-socket", "h:1"]), /after an equals sign/);
  assert.match(error(["--allow-socket="]), /names no server/);
  assert.match(error(["--allow-socket=,"]), /names no server/);
  for (const [entry, message] of [
    ["host", /host is not host:port/],
    ["host:", /is not host:port/],
    [":843", /names no host name or address/],
    ["*:843", /never by a wildcard/],
    ["*.example:843", /never by a wildcard/],
    ["*:*", /never by a wildcard/],
    ["::1:843", /is not host:port/],
    ["host:0", /names no TCP port/],
    ["host:65536", /names no TCP port/],
    ["host:123456", /is not host:port/],
    ["user@host:1", /names no host name or address/],
    ["host/x:1", /names no host name or address/],
    [".:1", /names no host name or address/],
  ] as const) {
    assert.match(error([`--allow-socket=${entry}`]), message, entry);
    // One bad server spoils the switch, rather than leaving the rest to a prompt.
    assert.match(error([`--allow-socket=ok.test:1,${entry}`]), /^--allow-socket: /, entry);
  }
});

test("a socket --allow-socket covers: its host however written, its port or every port", () => {
  const allowed = sockets(["--allow-socket=game.example:9000,127.0.0.1:*,[::1]:843"]);
  assert.ok(socketAllowedBy(allowed, "game.example", 9000));
  assert.ok(socketAllowedBy(allowed, "GAME.example", 9000));
  assert.ok(!socketAllowedBy(allowed, "game.example", 9001));
  assert.ok(!socketAllowedBy(allowed, "other.example", 9000));
  assert.ok(!socketAllowedBy(allowed, "sub.game.example", 9000));
  assert.ok(socketAllowedBy(allowed, "game.example.", 9000));
  assert.ok(socketAllowedBy(sockets(["--allow-socket=game.example.:1"]), "game.example", 1));
  assert.ok(socketAllowedBy(allowed, "127.0.0.1", 1));
  assert.ok(socketAllowedBy(allowed, "127.1", 65535));
  assert.ok(!socketAllowedBy(allowed, "127.0.0.2", 1));
  assert.ok(socketAllowedBy(allowed, "::1", 843));
  assert.ok(socketAllowedBy(allowed, "[::1]", 843));
  assert.ok(!socketAllowedBy(allowed, "::1", 844));
  // What is no host alone never matches the host it starts with.
  assert.ok(!socketAllowedBy(allowed, "game.example/.elsewhere", 9000));
  assert.ok(!socketAllowedBy(allowed, "game.example:9000", 9000));
  assert.ok(!socketAllowedBy([], "game.example", 9000));
});
