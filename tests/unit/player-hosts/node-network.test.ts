// What node's hosts let a SWF reach (NodeNetwork): by its sandbox, files by
// their real paths; places more private than the SWF's only as their policy
// files grant, read from the one address each host resolved to, which the
// request or socket then goes to, so a name that resolves elsewhere the
// next time reaches nothing more; redirects judged hop by hop; the policy
// files Security.loadPolicyFile names; a policy file past 1 MB refused as
// it streams; close() ending what is under way. And a socket policy read
// off a server, and the memory node and the browser report for
// flash.system.System.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { connect, createServer, type Server } from "node:net";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import {
  NodeNetwork,
  nodeMemory,
  nodeSocketHost,
  readSocketPolicy,
} from "@swf2es/player-hosts/node";
import { nodeFetchHost } from "@swf2es/player-hosts/node-play";
import {
  browserMemory,
  type SocketEvents,
  type SocketTransport,
} from "../../../packages/player/dist/hosts.js";

const servers: (Server | HttpServer)[] = [];
after(() => {
  for (const server of servers) {
    server.close();
    if ("closeAllConnections" in server) {
      server.closeAllConnections();
    }
  }
});

async function listen<T extends Server | HttpServer>(server: T): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

/**
 * A port that answers nothing: each connection dropped as it comes. Held
 * for the test's lifetime, so that no test running beside it can take the
 * port, as one could a port merely closed.
 */
function refusingPort(): Promise<number> {
  return listen(createServer((peer) => peer.destroy()));
}

function serve(answer: (request: string) => string | null): Promise<number> {
  return listen(
    createServer((peer) => {
      peer.on("data", (bytes) => {
        const reply = answer(bytes.toString());
        if (reply !== null) {
          peer.end(reply);
        }
      });
      peer.on("error", () => {});
    }),
  );
}

type Route = string | { status: number; location: string };

/** An HTTP server answering each path in `routes`: a body (a policy's as one), or a redirect. */
function site(routes: Record<string, Route>): Promise<number> {
  return listen(
    createHttpServer((request, response) => {
      const route = routes[request.url ?? ""];
      if (route === undefined) {
        response.writeHead(404);
        response.end();
      } else if (typeof route === "string") {
        const policy = request.url?.endsWith(".xml");
        response.writeHead(200, {
          "Content-Type": policy ? "text/x-cross-domain-policy" : "text/plain",
        });
        response.end(route);
      } else {
        response.writeHead(route.status, { Location: route.location });
        response.end();
      }
    }),
  );
}

const ANYONE = '<cross-domain-policy><allow-access-from domain="*"/></cross-domain-policy>';
const ANY_PORT =
  '<cross-domain-policy><allow-access-from domain="*" to-ports="*"/></cross-domain-policy>';

/** A resolver that gives `answers` in turn, the last over and over, and counts its lookups. */
function rebinding(...answers: string[]) {
  const resolver = {
    lookups: 0,
    resolve: async (_host: string) => [answers[Math.min(resolver.lookups++, answers.length - 1)]],
  };
  return resolver;
}

/** 127.0.0.1 as a server on the internet, the rest of 127/8 as this machine. */
function publicLoopback(address: string): "public" | "loopback" | null {
  if (address === "127.0.0.1") {
    return "public";
  }

  return address.startsWith("127.") ? "loopback" : null;
}

const text = (bytes: Uint8Array | null) => (bytes ? Buffer.from(bytes).toString() : null);

const request = (url: string, purpose: "data" | "content" | "send" = "data") => ({
  url,
  method: "GET",
  headers: [],
  body: null,
  purpose,
});

const signal = () => new AbortController().signal;

const refusal = (grant: { address: string } | { refused: string }) =>
  "refused" in grant ? grant.refused : "";

test("a socket policy is read up to its NUL, and none from a server that answers otherwise", async () => {
  const good = await serve((request) =>
    request === "<policy-file-request/>\0" ? `${ANY_PORT}\0trailing` : null,
  );
  const read = await readSocketPolicy(connect({ host: "127.0.0.1", port: good }), good);
  assert.equal(read?.port, good);
  assert.equal(read?.policy.access[0].domain, "*");

  const html = await serve(() => "<html></html>");
  assert.equal(await readSocketPolicy(connect({ host: "127.0.0.1", port: html }), html), null);

  const long = await serve(() => "x".repeat(4096));
  assert.equal(
    await readSocketPolicy(connect({ host: "127.0.0.1", port: long }), long, 1024),
    null,
  );
});

test("each sandbox reaches the files and network Flash let it, files by their real paths", async () => {
  const root = fileURLToPath(new URL("../out/node-network/", import.meta.url));
  rmSync(root, { recursive: true, force: true });
  mkdirSync(`${root}game/levels`, { recursive: true });
  writeFileSync(`${root}game/main.swf`, "");
  writeFileSync(`${root}game/levels/1.xml`, "");
  writeFileSync(`${root}outside.xml`, "");
  // A link beside the SWF to a file outside its directory, and one to the SWF itself.
  symlinkSync(`${root}outside.xml`, `${root}game/link.xml`);
  symlinkSync(`${root}game/main.swf`, `${root}alias.swf`);
  const swf = pathToFileURL(`${root}game/main.swf`).href;
  const file = (path: string) => pathToFileURL(`${root}${path}`).href;
  const internet = { resolve: async () => ["93.184.216.34"] };
  const judge = (network: NodeNetwork, url: string, purpose = "data") =>
    network.allowRequest(new URL(url), purpose, []);

  const files = new NodeNetwork({ swf, sandboxType: "localWithFile", ...internet });
  assert.deepEqual(await judge(files, file("game/levels/1.xml")), {
    address: `${root}game/levels/1.xml`,
  });
  assert.match(refusal(await judge(files, file("outside.xml"))), /beside it and below/);
  assert.match(refusal(await judge(files, file("game/link.xml"))), /beside it and below/);
  assert.match(refusal(await judge(files, file("game/missing.xml"))), /beside it and below/);
  assert.match(refusal(await judge(files, "http://example.test/a")), /no network/);
  assert.match(refusal(await files.allowSocket("127.0.0.1", 1)), /no network/);

  const network = new NodeNetwork({ swf, ...internet });
  assert.equal(network.sandboxType, "localWithNetwork");
  assert.deepEqual(await judge(network, swf), { address: `${root}game/main.swf` });
  // The SWF through a link is the SWF.
  assert.deepEqual(await judge(network, file("alias.swf")), { address: `${root}game/main.swf` });
  assert.match(refusal(await judge(network, file("game/levels/1.xml"))), /but itself/);
  // Content and sends from the internet; data only as a policy grants.
  assert.deepEqual(await judge(network, "http://cdn.test/image.png", "content"), {
    address: "93.184.216.34",
  });
  assert.deepEqual(await judge(network, "http://cdn.test/a", "send"), {
    address: "93.184.216.34",
  });

  const remote = new NodeNetwork({ swf: "http://swf.test/main.swf", ...internet });
  assert.equal(remote.sandboxType, "remote");
  assert.deepEqual(remote.requester, { host: "swf.test", scheme: "http" });
  assert.deepEqual(await judge(remote, "http://swf.test/data.xml"), {
    address: "93.184.216.34",
  });
  assert.match(refusal(await judge(remote, "file:///etc/hosts")), /reads no local file/);
  assert.match(refusal(await judge(remote, "ftp://swf.test/a")), /no ftp: URL/);
  assert.match(
    refusal(await judge(remote, "http://swf.test:25/a", "content")),
    /port 25 is not for HTTP/,
  );

  const trusted = new NodeNetwork({ swf, sandboxType: "localTrusted" });
  assert.deepEqual(await judge(trusted, "file:///etc/hosts"), { address: "/etc/hosts" });
  assert.deepEqual(await judge(trusted, "http://127.0.0.1:2/a"), { address: "127.0.0.1" });
  assert.equal(trusted.socketAtOnce("anywhere.test"), "anywhere.test");
});

test("a remote SWF reaches no more private place without its policy, whatever the request is for", async () => {
  const refused: string[] = [];
  const network = new NodeNetwork({
    swf: "http://swf.test/main.swf",
    resolve: async () => ["93.184.216.34"],
    onRefused: (message) => refused.push(message),
    // Nothing answers at most of these: their policy files time out.
    policyTimeout: 300,
  });
  const targets = [
    "http://169.254.169.254/latest/meta-data/",
    "http://169.254.10.1/",
    "http://127.0.0.1:2/",
    "http://[::1]:2/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]:2/",
  ];
  const purposes = ["data", "content", "send"];
  const grants = await Promise.all(
    targets.flatMap((target) =>
      purposes.map((purpose) => network.allowRequest(new URL(target), purpose, [])),
    ),
  );
  for (const [i, grant] of grants.entries()) {
    assert.match(
      refusal(grant),
      /more private than the SWF, and no policy file there grants swf\.test/,
      `${targets[Math.floor(i / 3)]} ${purposes[i % 3]}`,
    );
  }

  assert.equal(refused.length, grants.length);

  // A name that resolves there is as private as the address; one no request reaches is refused.
  const named = new NodeNetwork({
    swf: "http://swf.test/main.swf",
    resolve: async (host) => [host === "metadata.test" ? "169.254.169.254" : "0.0.0.0"],
    policyTimeout: 300,
    masterSocketTimeout: 300,
  });
  assert.match(
    refusal(await named.allowRequest(new URL("http://metadata.test/"), "content", [])),
    /metadata\.test is at 169\.254\.169\.254, more private/,
  );
  assert.match(
    refusal(await named.allowRequest(new URL("http://zero.test/"), "content", [])),
    /which no request reaches/,
  );

  // Its socket needs a policy too, read at the address the name resolved to, which has none.
  assert.match(
    refusal(await named.allowSocket("metadata.test", 80)),
    /no socket policy on metadata\.test \(169\.254\.169\.254\)/,
  );
});

test("a policy file grants a more private place only at the address the request goes to", async () => {
  const port = await site({ "/crossdomain.xml": ANYONE, "/secret": "secret" });
  const fetch = (resolve: (host: string) => Promise<string[]>) =>
    nodeFetchHost(
      new NodeNetwork({
        swf: "http://swf.test/main.swf",
        resolve,
        classify: (address) => (address === "127.0.0.1" ? "private" : publicLoopback(address)),
        policyTimeout: 500,
      }),
    );

  // Its policy grants anyone, read where the request then goes.
  const granted = await fetch(async () => ["127.0.0.1"])(
    request(`http://inside.test:${port}/secret`, "content"),
    signal(),
  );
  assert.equal(text(granted.bytes), "secret");

  // Judged at an address where no policy is, the name's other address's policy grants nothing.
  const dns = rebinding("127.0.0.2", "127.0.0.1");
  await assert.rejects(
    fetch(dns.resolve)(request(`http://inside.test:${port}/secret`, "content"), signal()),
    /inside\.test:\d+ is at 127\.0\.0\.2, more private than the SWF/,
  );
  assert.equal(dns.lookups, 1);
});

test("a name that resolves elsewhere the next time is fetched and connected where it was judged", async () => {
  // The judged address, 127.0.0.1, stands for a server on the internet; 127.0.0.2, which each
  // lookup after the first answers, for this machine, where nothing listens.
  const http = await site({ "/data": "public data" });
  const dns = rebinding("127.0.0.1", "127.0.0.2");
  const network = new NodeNetwork({
    swf: "http://swf.test/main.swf",
    resolve: dns.resolve,
    classify: publicLoopback,
  });
  const fetched = await nodeFetchHost(network)(
    request(`http://rebind.test:${http}/data`, "content"),
    signal(),
  );
  assert.equal(text(fetched.bytes), "public data");
  assert.equal(dns.lookups, 1);
  network.close();

  // A socket: its policy read at the judged address, and the socket made there.
  const echo = await listen(
    createServer((peer) => {
      peer.on("data", (bytes) => {
        if (bytes.toString() === "ping") {
          peer.write("pong");
        }
      });
      peer.on("error", () => {});
    }),
  );
  const policy = await serve(() => `${ANY_PORT}\0`);
  const sockets = rebinding("127.0.0.1", "127.0.0.2");
  const host = nodeSocketHost({
    resolve: sockets.resolve,
    classify: publicLoopback,
    socketPolicyPort: policy,
  });
  const received = await new Promise<string>((done, failed) => {
    let transport: SocketTransport | null = null;
    const events: SocketEvents = {
      open: () => transport?.send(new TextEncoder().encode("ping")),
      data: (bytes) => {
        done(Buffer.from(bytes).toString());
        transport?.close();
      },
      close: () => {},
      error: failed,
    };
    transport = host.connect("rebind.test", echo, events, {});
  });
  assert.equal(received, "pong");
  assert.equal(sockets.lookups, 1);
});

test("redirects are judged hop by hop, and none leads to a file", async () => {
  const other = await site({ "/data": "other data" });
  const own = await site({
    "/same": { status: 302, location: "/data" },
    "/data": "own data",
    "/away": { status: 307, location: `http://127.0.0.1:${other}/data` },
    "/file": { status: 302, location: "file:///etc/hosts" },
  });
  const network = new NodeNetwork({
    swf: `http://127.0.0.1:${own}/main.swf`,
    classify: () => "public",
    policyTimeout: 500,
  });
  const fetch = nodeFetchHost(network);

  const same = await fetch(request(`http://127.0.0.1:${own}/same`), signal());
  assert.equal(text(same.bytes), "own data");
  assert.equal(same.url, `http://127.0.0.1:${own}/data`);

  // To another origin, whose data the SWF reads only as its policy grants: it has none.
  await assert.rejects(
    fetch(request(`http://127.0.0.1:${own}/away`), signal()),
    /no policy file on http:\/\/127\.0\.0\.1:\d+ grants 127\.0\.0\.1/,
  );
  // Content may come from there all the same.
  const content = await fetch(request(`http://127.0.0.1:${own}/away`, "content"), signal());
  assert.equal(text(content.bytes), "other data");
  assert.equal(content.url, `http://127.0.0.1:${other}/data`);

  await assert.rejects(
    fetch(request(`http://127.0.0.1:${own}/file`, "content"), signal()),
    /a redirect to file: is not followed/,
  );
});

test("Security.loadPolicyFile's files are asked as the master policy allows", async () => {
  const master =
    '<cross-domain-policy><site-control permitted-cross-domain-policies="all"/></cross-domain-policy>';
  const port = await site({
    "/crossdomain.xml": master,
    "/api/policy.xml": ANYONE,
    "/api/data": "api data",
  });
  const network = new NodeNetwork({
    swf: "http://swf.test/main.swf",
    resolve: async () => ["93.184.216.34"],
    classify: () => "public",
  });
  const fetch = () =>
    nodeFetchHost(network)(request(`http://127.0.0.1:${port}/api/data`), signal());

  await assert.rejects(fetch(), /no policy file on http:\/\/127\.0\.0\.1:\d+ grants swf\.test/);
  network.loadPolicyFile(`http://127.0.0.1:${port}/api/policy.xml`);
  assert.equal(text((await fetch()).bytes), "api data");

  // A socket policy on a port of its own, named by an xmlsocket: URL, where no master answers.
  const policy = await serve(() => `${ANY_PORT}\0`);
  const sockets = new NodeNetwork({
    socketPolicyPort: await refusingPort(),
    masterSocketTimeout: 300,
    policyTimeout: 300,
    classify: () => "public",
  });
  const target = await refusingPort();
  assert.match(refusal(await sockets.allowSocket("127.0.0.1", target)), /no socket policy/);
  sockets.loadPolicyFile(`xmlsocket://127.0.0.1:${policy}`);
  assert.deepEqual(await sockets.allowSocket("127.0.0.1", target), { address: "127.0.0.1" });
});

test("a body a server compressed comes decoded, as a browser takes it", async () => {
  const plain = "decoded text";
  const bodies: Record<string, [number, string | null, Buffer]> = {
    "/gzip": [200, "gzip", gzipSync(plain)],
    "/x-gzip": [200, "x-gzip", gzipSync(plain)],
    "/deflate": [200, "deflate", deflateSync(plain)],
    // Old IIS sent deflate without zlib's wrapper.
    "/raw-deflate": [200, "deflate", deflateRawSync(plain)],
    "/br": [200, "br", brotliCompressSync(plain)],
    "/identity": [200, null, Buffer.from(plain)],
    "/empty-gzip": [200, "gzip", Buffer.alloc(0)],
    "/no-content": [204, "gzip", Buffer.alloc(0)],
    "/broken": [200, "gzip", Buffer.from("not gzip at all")],
  };
  const port = await listen(
    createHttpServer((request, response) => {
      if (request.url === "/stall") {
        response.writeHead(200);
        response.write("part");
        return;
      }

      if (request.url === "/reset") {
        response.writeHead(200, { "Content-Length": "100" });
        response.write("x");
        setTimeout(() => request.socket.destroy(), 20);
        return;
      }

      const [status, coding, body] = bodies[request.url ?? ""];
      response.writeHead(status, {
        ...(coding ? { "Content-Encoding": coding } : {}),
        ...(status === 204 ? {} : { "Content-Length": String(body.length) }),
      });
      response.end(request.method === "HEAD" ? undefined : body);
    }),
  );
  const network = new NodeNetwork();
  const exchange = (path: string, method = "GET", abort?: AbortSignal) =>
    network.exchange(new URL(`http://site.test:${port}${path}`), "127.0.0.1", {
      method,
      headers: [],
      body: null,
      read: () => true,
      signal: abort,
    });

  for (const path of ["/gzip", "/x-gzip", "/deflate", "/raw-deflate", "/br", "/identity"]) {
    const response = await exchange(path);
    assert.equal(text(response.bytes), plain, path);
    const names = response.headers.map(([name]) => name);
    assert.ok(!names.includes("content-encoding"), path);
  }

  // No body to decode: none is tried.
  assert.equal((await exchange("/empty-gzip")).bytes?.length, 0);
  assert.equal((await exchange("/no-content")).status, 204);
  assert.equal((await exchange("/gzip", "HEAD")).bytes?.length, 0);

  await assert.rejects(exchange("/broken"), /does not decompress/);
  await assert.rejects(exchange("/reset"));
  await assert.rejects(exchange("/stall", "GET", AbortSignal.timeout(100)));

  // close() mid-body ends it too.
  const stalled = exchange("/stall");
  setTimeout(() => network.close(), 50);
  await assert.rejects(stalled);
});

test("a response past maxResponseBytes, counted decoded, fails the load", async () => {
  // 8 MB of zeros in a few kilobytes of gzip.
  const bomb = gzipSync(Buffer.alloc(8 * 1024 * 1024));
  const port = await listen(
    createHttpServer((request, response) => {
      response.writeHead(200, request.url === "/bomb" ? { "Content-Encoding": "gzip" } : {});
      response.end(request.url === "/bomb" ? bomb : "small");
    }),
  );
  const network = new NodeNetwork({
    swf: `http://127.0.0.1:${port}/main.swf`,
    classify: () => "public",
    maxResponseBytes: 1024 * 1024,
  });
  assert.equal(network.maxResponseBytes, 1024 * 1024);
  assert.equal(new NodeNetwork().maxResponseBytes, 128 * 1024 * 1024);
  const fetch = nodeFetchHost(network);

  await assert.rejects(
    fetch(request(`http://127.0.0.1:${port}/bomb`), signal()),
    /its response is larger than 1048576 bytes/,
  );
  assert.equal(
    text((await fetch(request(`http://127.0.0.1:${port}/small`), signal())).bytes),
    "small",
  );
});

test("a URL policy file is read up to 1 MB as it comes, and refused past it", async () => {
  const total = 32 * 1024 * 1024;
  let sent = 0;
  const port = await listen(
    createHttpServer((_request, response) => {
      // No length told: a policy padded far past 1 MB, sent in pieces.
      response.writeHead(200, { "Content-Type": "text/x-cross-domain-policy" });
      response.write(ANYONE);
      const piece = " ".repeat(64 * 1024);
      const more = () => {
        while (sent < total && !response.destroyed) {
          sent += piece.length;
          if (!response.write(piece)) {
            response.once("drain", more);
            return;
          }
        }

        response.end();
      };
      response.on("error", () => {});
      more();
    }),
  );
  const network = new NodeNetwork({
    swf: "http://swf.test/main.swf",
    resolve: async () => ["93.184.216.34"],
    classify: () => "public",
  });
  const grant = await network.allowRequest(new URL(`http://127.0.0.1:${port}/data`), "data", []);
  assert.match(refusal(grant), /no policy file/);
  // It stopped reading long before the server had sent it all.
  assert.ok(sent < total, `${sent} bytes sent`);
});

test("close() ends the policy files under way and tells no more refusals", async () => {
  // A socket policy server that never answers.
  const silent = await listen(createServer((peer) => peer.on("error", () => {})));
  const refused: string[] = [];
  const network = new NodeNetwork({
    socketPolicyPort: silent,
    classify: () => "public",
    onRefused: (message) => refused.push(message),
  });
  const started = performance.now();
  const pending = network.allowSocket("127.0.0.1", await refusingPort());
  await new Promise((wait) => setTimeout(wait, 100));
  network.close();

  assert.ok("refused" in (await pending));
  // Not the 3 s the master policy would have waited, nor the port's own 10 s after it.
  assert.ok(performance.now() - started < 2000);
  assert.deepEqual(refused, []);
  assert.equal(network.closed, true);
  assert.equal(network.socketAtOnce("127.0.0.1"), null);
  assert.deepEqual(await network.allowRequest(new URL("http://127.0.0.1:2/"), "content", []), {
    refused: "the player has stopped",
  });
  assert.deepEqual(refused, []);
});

test("ignored policy files grant every public host's, or the named hosts' wherever they are", async () => {
  const all = new NodeNetwork({ ignorePolicyFiles: true, policyTimeout: 300 });
  assert.equal(all.socketAtOnce("93.184.216.34"), "93.184.216.34");
  // A name may resolve anywhere: judged once resolved, not at once.
  assert.equal(all.socketAtOnce("example.test"), null);
  // This machine is not the internet: the switch alone does not reach it.
  assert.equal(all.socketAtOnce("127.0.0.1"), null);
  assert.match(
    refusal(await all.allowRequest(new URL("http://127.0.0.1:2/a"), "data", ["X-Custom"])),
    /more private than the SWF/,
  );
  const internet = new NodeNetwork({
    ignorePolicyFiles: true,
    resolve: async () => ["93.184.216.34"],
  });
  assert.deepEqual(
    await internet.allowRequest(new URL("http://example.test/a"), "data", ["X-Custom"]),
    { address: "93.184.216.34" },
  );

  const refused: string[] = [];
  const named = new NodeNetwork({
    ignorePolicyFiles: ["Example.test", "[::1]", "127.0.0.1"],
    onRefused: (message) => refused.push(message),
    resolve: async () => ["127.0.0.1"],
    policyTimeout: 500,
  });
  assert.equal(named.socketAtOnce("::1"), "::1");
  assert.equal(named.socketAtOnce("127.0.0.1"), "127.0.0.1");
  assert.equal(named.socketAtOnce("10.0.0.1"), null);
  assert.deepEqual(await named.allowSocket("example.TEST", 1), { address: "127.0.0.1" });
  assert.deepEqual(await named.allowRequest(new URL("http://127.0.0.1:2/a"), "data", []), {
    address: "127.0.0.1",
  });
  assert.match(
    refusal(await named.allowRequest(new URL("http://other.test:2/a"), "data", [])),
    /other\.test:2 is at 127\.0\.0\.1, more private/,
  );
  assert.equal(refused.length, 1);

  // Ignored or not, a local-with-filesystem SWF has no network.
  const files = new NodeNetwork({ sandboxType: "localWithFile", ignorePolicyFiles: true });
  assert.equal(files.socketAtOnce("93.184.216.34"), null);
});

test("node reports its heap and resident set; a browser its heap where it tells it", () => {
  const usage = nodeMemory();
  assert.ok(usage.total > 0 && usage.free >= 0 && usage.private > 0);

  const performance = globalThis.performance as typeof globalThis.performance & {
    memory?: unknown;
  };
  assert.equal(browserMemory(), null);
  Object.defineProperty(performance, "memory", {
    configurable: true,
    value: { usedJSHeapSize: 30, totalJSHeapSize: 50, jsHeapSizeLimit: 100 },
  });
  try {
    assert.deepEqual(browserMemory()?.(), { total: 30, free: 20, private: 50 });
  } finally {
    delete performance.memory;
  }
});
