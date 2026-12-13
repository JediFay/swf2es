import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, test } from "node:test";
import { nodeSocketHost, validCertificate } from "@swf2es/player-hosts/node";
import { webSocketSecureSocketHost, webSocketSocketHost } from "@swf2es/player-hosts/websocket";
import type {
  SecureSocketEvents,
  SecureSocketOptions,
  SocketEndpoints,
} from "../../../packages/player/dist/hosts.js";
import { noDelayOf, socketsOpenedBy } from "../../tcp-nodelay.ts";
import { tlsCertificates } from "../../tls-certificates.ts";
import { startEchoServer } from "../player/playerglobal/air/net/echo-server.ts";

const certificates = tlsCertificates();
after(certificates.dispose);

test("the Node host exchanges bytes with a TCP socket and reports its close", async () => {
  const server = createServer((peer) => {
    const request: number[] = [];
    peer.on("data", (bytes) => {
      request.push(...bytes);
      if (request.length >= 3) {
        assert.deepEqual(request, [1, 2, 3]);
        peer.write(Uint8Array.from([4, 5]));
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  let connected!: (endpoints?: SocketEndpoints) => void;
  let received!: () => void;
  let closed!: () => void;
  const opened = new Promise<SocketEndpoints | undefined>((resolve) => {
    connected = resolve;
  });
  const data = new Promise<void>((resolve) => {
    received = resolve;
  });
  const ended = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const messages: number[] = [];
  const errors: string[] = [];
  const transport = nodeSocketHost({ sandboxType: "localTrusted" }).connect(
    "127.0.0.1",
    address.port,
    {
      open: (endpoints) => connected(endpoints),
      data: (bytes) => {
        messages.push(...bytes);
        if (messages.length >= 2) {
          received();
        }
      },
      close: () => closed(),
      error: (message) => errors.push(message),
    },
  );

  try {
    const endpoints = await opened;
    assert.equal(endpoints?.localAddress, "127.0.0.1");
    assert.ok(endpoints && endpoints.localPort > 0);
    assert.equal(endpoints?.remoteAddress, "127.0.0.1");
    assert.equal(endpoints?.remotePort, address.port);
    transport.send(Uint8Array.from([1, 2, 3]));
    await data;
    assert.deepEqual(messages, [4, 5]);
    assert.deepEqual(errors, []);
    transport.close();
    await ended;
  } finally {
    transport.close();
    server.close();
  }
});

test("the Node host sends at once unless the script set tcpNoDelay to false", () => {
  const events = { open() {}, data() {}, close() {}, error() {} };
  for (const [options, expected] of [
    [undefined, true],
    [{}, true],
    [{ noDelay: true }, true],
    [{ noDelay: false }, false],
  ] as const) {
    let transport: { close(): void } | undefined;
    const opened = socketsOpenedBy(() => {
      // Port 9 on loopback: nothing need answer, only the socket is looked at.
      transport = nodeSocketHost({ sandboxType: "localTrusted" }).connect(
        "127.0.0.1",
        9,
        events,
        options,
      );
    });
    assert.equal(opened.length, 1);
    assert.equal(noDelayOf(opened[0]), expected);
    transport?.close();
  }
});

test("the WebSocket host uses binary frames and leaves the proxy URL to its caller", () => {
  const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();
  const emit = (type: string, event: { data?: unknown } = {}) => {
    for (const listener of listeners.get(type) ?? []) {
      listener(event);
    }
  };
  const sent: number[][] = [];
  let closeCalls = 0;
  const socket = {
    binaryType: "blob",
    addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    send(bytes: Uint8Array) {
      sent.push([...bytes]);
    },
    close() {
      closeCalls++;
      emit("close");
    },
  };
  const urls: string[] = [];
  const events: string[] = [];
  const host = webSocketSocketHost(
    (name, port) => `wss://proxy.test/tcp/${name}/${port}`,
    (url) => {
      urls.push(url);
      return socket as never;
    },
  );
  const transport = host.connect("example.test", 8080, {
    open: () => events.push("open"),
    data: (bytes) => events.push(`data:${[...bytes]}`),
    close: () => events.push("close"),
    error: (message) => events.push(`error:${message}`),
  });

  assert.deepEqual(urls, ["wss://proxy.test/tcp/example.test/8080"]);
  assert.equal(socket.binaryType, "arraybuffer");
  emit("open");
  transport.send(Uint8Array.from([1, 2]));
  assert.deepEqual(sent, [[1, 2]]);
  emit("message", { data: Uint8Array.from([3]).buffer });
  emit("message", { data: Uint8Array.from([4, 5]).buffer });
  assert.deepEqual(events, ["open", "data:3", "data:4,5"]);

  emit("message", { data: "not binary" });
  assert.deepEqual(events, [
    "open",
    "data:3",
    "data:4,5",
    "error:Socket bridge sent a non-binary WebSocket message.",
    "close",
  ]);
  assert.equal(closeCalls, 1);
});

/** A secure socket's events as text, in the order they came, and a promise for each. */
function secureEvents() {
  const seen: string[] = [];
  const waiting: [string, () => void][] = [];
  const push = (event: string) => {
    seen.push(event);
    for (const [prefix, done] of waiting.splice(0)) {
      if (event.startsWith(prefix)) {
        done();
      } else {
        waiting.push([prefix, done]);
      }
    }
  };
  const events: SecureSocketEvents = {
    certificate: (status, certificate) => push(`certificate:${status}:${certificate}`),
    open: (endpoints) => push(endpoints ? "open with endpoints" : "open"),
    data: (bytes) => push(`data:${[...bytes]}`),
    close: () => push("close"),
    error: (message) => push(`error:${message}`),
  };
  const next = (prefix: string) =>
    seen.some((event) => event.startsWith(prefix))
      ? Promise.resolve()
      : new Promise<void>((done) => waiting.push([prefix, done]));
  return { seen, events, next };
}

const secureOptions: SecureSocketOptions = { certificates: [], timeout: 20_000 };

test("the secure WebSocket host opens trusted, without a certificate, and relays bytes", async () => {
  const echo = await startEchoServer();
  const host = webSocketSecureSocketHost(
    (name, port) => `ws://127.0.0.1:${echo.port}/tls/${name}/${port}`,
  );
  const { seen, events, next } = secureEvents();
  const transport = host.connect("server.example", 443, events, secureOptions);
  try {
    await next("open");
    transport.send(Uint8Array.from([1, 2, 3]));
    await next("data");
    assert.deepEqual(seen, ["certificate:trusted:null", "open", "data:1,2,3"]);
    assert.equal(echo.clients[0].path, "/tls/server.example/443");
    assert.deepEqual(
      echo.clients[0].messages.map(([opcode, payload]) => [opcode, [...payload]]),
      [[2, [1, 2, 3]]],
    );

    transport.close();
    await next("close");
    assert.deepEqual(seen.slice(3), ["close"]);
  } finally {
    transport.close();
    await echo.stop();
  }
});

test("a relay's refusal fails a secure socket as node's failed handshake does", async () => {
  const echo = await startEchoServer();
  const host = webSocketSecureSocketHost(() => `ws://localhost:${echo.port}/refuse`);
  const { seen, events, next } = secureEvents();
  host.connect("server.example", 443, events, secureOptions);
  try {
    await next("close");
    // No certificate: the relay cannot say whether TCP, the handshake or the certificate failed.
    assert.deepEqual(seen, ["error:Error #2031: Socket Error. URL: server.example", "close"]);
  } finally {
    await echo.stop();
  }
});

/** A WebSocket that never opens by itself, whose close the host's listeners hear. */
function quietSocket() {
  const listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();
  const socket = {
    binaryType: "blob",
    closed: 0,
    addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    ended: false,
    emit(type: string, event: { data?: unknown } = {}) {
      if (type === "close") {
        socket.ended = true;
      }

      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
    send() {},
    close() {
      socket.closed++;
      // As a WebSocket's close, heard once however often it is called.
      if (!socket.ended) {
        socket.emit("close");
      }
    },
  };
  return socket;
}

test("a secure relay must be wss://, or ws:// on the loopback, and mapped", async () => {
  const opened: string[] = [];
  const connect = async (url: string | null | undefined) => {
    const host = webSocketSecureSocketHost(
      () => url,
      (relay) => {
        opened.push(relay);
        return quietSocket() as never;
      },
    );
    const { seen, events } = secureEvents();
    const transport = host.connect("server.example", 443, events, secureOptions);
    await Promise.resolve();
    transport.close();
    return seen;
  };

  for (const url of [
    null,
    undefined,
    "",
    "ws://relay.example/",
    "ws://127.0.0.2/",
    "ws://localhost.example/",
    "ws://localhost./",
    "ws://localhost@relay.example/",
    "http://relay.example/",
    // No page to resolve against in node: not a URL a WebSocket could take.
    "/relay",
    "ftp://relay.example/",
    "not a url",
  ]) {
    assert.deepEqual(
      await connect(url),
      ["error:Error #2031: Socket Error. URL: server.example", "close"],
      String(url),
    );
  }
  assert.deepEqual(opened, []);

  const allowed = [
    "wss://relay.example/tls",
    "https://relay.example/tls",
    "ws://localhost:8080/",
    "ws://127.0.0.1:8080/",
    "ws://[::1]:8080/",
    "http://localhost:8080/",
  ];
  for (const url of allowed) {
    // Closed by the player before it opened: a close, and no error of the host's own.
    assert.deepEqual(await connect(url), ["close"], url);
  }
  assert.deepEqual(opened, allowed);
});

test("a relative secure relay resolves against the document's base, and opens as checked", async (t) => {
  const page = globalThis as { document?: { baseURI: string }; location?: { href: string } };
  t.after(() => {
    delete page.document;
    delete page.location;
  });
  const opened: string[] = [];
  const connect = async (url: string) => {
    const host = webSocketSecureSocketHost(
      () => url,
      (relay) => {
        opened.push(relay);
        return quietSocket() as never;
      },
    );
    const { seen, events } = secureEvents();
    host.connect("server.example", 443, events, secureOptions).close();
    await Promise.resolve();
    return seen;
  };
  const refused = ["error:Error #2031: Socket Error. URL: server.example", "close"];

  // A <base> elsewhere than the page: the WebSocket would go to the base, so the base is checked.
  page.location = { href: "http://localhost:8000/game/" };
  page.document = { baseURI: "http://relay-base.invalid/dir/" };
  assert.deepEqual(await connect("/relay"), refused);
  assert.deepEqual(opened, []);

  page.document = { baseURI: "https://relay.example/dir/" };
  assert.deepEqual(await connect("relay"), ["close"]);
  page.document = { baseURI: "http://localhost:8000/game/" };
  assert.deepEqual(await connect("/relay"), ["close"]);
  // Without a document, a worker's location.
  delete page.document;
  page.location = { href: "https://worker.example/a/" };
  assert.deepEqual(await connect("../relay"), ["close"]);
  assert.deepEqual(opened, [
    "https://relay.example/dir/relay",
    "http://localhost:8000/relay",
    "https://worker.example/relay",
  ]);
});

test("a WebSocket the browser refuses to make fails a secure socket as a refused relay", async () => {
  for (const error of [new SyntaxError("bad URL"), new DOMException("blocked", "SecurityError")]) {
    const { seen, events } = secureEvents();
    webSocketSecureSocketHost(
      () => "wss://relay.example/",
      () => {
        throw error;
      },
    ).connect("server.example", 443, events, secureOptions);
    await Promise.resolve();
    assert.deepEqual(seen, ["error:Error #2031: Socket Error. URL: server.example", "close"]);
  }
});

test("a secure relay's events come in order, and stop once it fails or times out", async () => {
  const socket = quietSocket();
  const host = webSocketSecureSocketHost(
    () => "wss://relay.example/",
    () => socket as never,
  );
  const opened = secureEvents();
  host.connect("server.example", 443, opened.events, secureOptions);
  assert.equal(socket.binaryType, "arraybuffer");
  socket.emit("message", { data: Uint8Array.of(9).buffer });
  socket.emit("open");
  socket.emit("message", { data: Uint8Array.of(1, 2).buffer });
  socket.emit("message", { data: "text" });
  socket.emit("message", { data: Uint8Array.of(3).buffer });
  socket.emit("error");
  assert.deepEqual(opened.seen, [
    "certificate:trusted:null",
    "open",
    "data:1,2",
    "error:Socket bridge sent a non-binary WebSocket message.",
    "close",
  ]);
  assert.equal(socket.closed, 1);

  // A close before an open, with no error before it, is a refusal all the same.
  const early = quietSocket();
  const closing = secureEvents();
  webSocketSecureSocketHost(
    () => "wss://relay.example/",
    () => early as never,
  ).connect("server.example", 443, closing.events, secureOptions);
  early.emit("close");
  early.emit("open");
  assert.deepEqual(closing.seen, ["error:Error #2031: Socket Error. URL: server.example", "close"]);

  // Socket.timeout, as node's TLS host keeps it.
  const slow = quietSocket();
  const waited = secureEvents();
  webSocketSecureSocketHost(
    () => "wss://relay.example/",
    () => slow as never,
  ).connect("server.example", 443, waited.events, { certificates: [], timeout: 5 });
  await waited.next("close");
  slow.emit("open");
  assert.deepEqual(waited.seen, ["error:Error #2031: Socket Error. URL: server.example", "close"]);
  assert.equal(slow.closed, 1);
});

test("the secure WebSocket host checks a certificate's DER shape, more loosely than OpenSSL", () => {
  const isCertificate = webSocketSecureSocketHost(() => null).isCertificate;
  const samples = [
    certificates.ca,
    certificates.intermediate,
    certificates.leafDer,
    certificates.selfDer,
    certificates.leaf,
    new Uint8Array(),
    Buffer.concat([certificates.ca, Buffer.from([0])]),
    Uint8Array.of(48, 128, 0, 0),
    Uint8Array.of(48, 132, 255, 255, 255, 255),
  ];
  for (let length = 1; length < certificates.leafDer.length; length += 7) {
    samples.push(certificates.leafDer.subarray(0, length));
  }

  for (const bytes of samples) {
    assert.equal(isCertificate(bytes), validCertificate(bytes), `${bytes.length} bytes`);
  }
  assert.equal(isCertificate(certificates.leafDer), true);

  // The gap: the RSA signature's BIT STRING (03 82 01 01, then 257 bytes) with an unused-bits
  // count past 7, which OpenSSL refuses and the shape leaves unread.
  const unsigned = new Uint8Array(certificates.ca);
  const at = unsigned.length - 257;
  assert.deepEqual([...unsigned.subarray(at - 4, at)], [3, 0x82, 1, 1]);
  unsigned[at] = 9;
  assert.equal(validCertificate(unsigned), false);
  assert.equal(isCertificate(unsigned), true);
});
