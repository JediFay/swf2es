// The desktop app's network (apps/desktop/src/main/network.ts) in node,
// against servers of the test's own: what a remote SWF and a local one
// with networking may load and read, by Flash's rules and policy files,
// and what no SWF reaches however it asks: a more private address
// without that address's own word, through a redirect or a host whose
// DNS changes its answer, other schemes and ports, Flash's forbidden
// headers, and responses that are too large or never come.
//
// Each site listens on 127.0.0.2, which the test's network takes for the
// internet, and on 127.0.0.1 at the same port, which stays this machine:
// a name the test resolves to either reaches one or the other.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { addressClass } from "@swf2es/player-hosts/addresses";
import { GZIP_HEADER_MAX, GzipHeader } from "@swf2es/player-hosts/decompress";
import { Network } from "../../apps/desktop/src/main/network.ts";
import {
  policyIgnored,
  policyIgnoredHosts,
  refererFor,
  unverifiedHosts,
} from "../../apps/desktop/src/main/network-rules.ts";
import {
  type Limits,
  type NetworkOptions,
  type Purpose,
  Refused,
} from "../../apps/desktop/src/main/network-types.ts";
import { parseProxy } from "../../apps/desktop/src/main/proxy.ts";
import { testProxy } from "./proxy-server.ts";

const PUBLIC = "127.0.0.2";
const LOOPBACK = "127.0.0.1";

type Handler = (request: IncomingMessage, response: ServerResponse, inside: boolean) => void;

const servers: (Server | TcpServer)[] = [];
after(() => {
  for (const server of servers) {
    server.close();
    (server as Server).closeAllConnections?.();
  }
});

function listen(server: Server | TcpServer, host: string, port = 0): Promise<number | null> {
  return new Promise((done) => {
    server.once("error", () => done(null));
    server.listen(port, host, () => {
      servers.push(server);
      done((server.address() as { port: number }).port);
    });
  });
}

/** A site on PUBLIC and LOOPBACK at one port, `handle` told which was asked. */
async function site(handle: Handler, make = () => createHttpServer()): Promise<number> {
  for (;;) {
    const outside = make();
    outside.on("request", (q, r) => handle(q, r, false));
    const port = (await listen(outside, PUBLIC)) as number;
    const inside = make();
    inside.on("request", (q, r) => handle(q, r, true));
    if ((await listen(inside, LOOPBACK, port)) !== null) {
      return port;
    }

    outside.close();
  }
}

/** What each site's /crossdomain.xml says, and where the named policy files are; null for a 404. */
const policies = new Map<string, string | null>();
/** Headers a policy file of `policies` comes with beside its type, or in place of it. */
const policyHeaders = new Map<string, Record<string, string>>();
const xml = (body: string) =>
  `<?xml version="1.0"?><cross-domain-policy>${body}</cross-domain-policy>`;

function serve(name: string): Handler {
  return (request, response, inside) => {
    const url = new URL(request.url ?? "/", "http://x");
    const key = `${name}${inside ? "-inside" : ""}${url.pathname}`;
    if (url.pathname === "/drip" || policies.get(key) === "drip") {
      // A byte every 50 ms, without end.
      response.writeHead(200, { "content-type": "text/x-cross-domain-policy" });
      const timer = setInterval(() => response.write("<"), 50);
      response.on("close", () => clearInterval(timer));
      return;
    }

    if (url.pathname.endsWith(".xml")) {
      const body = policies.get(key);
      if (body === undefined || body === null) {
        response.writeHead(404).end();
      } else {
        response
          .writeHead(200, {
            "content-type": "text/x-cross-domain-policy",
            ...policyHeaders.get(key),
          })
          .end(body);
      }

      return;
    }

    switch (url.pathname) {
      case "/movie.swf":
        response.writeHead(200, { "content-type": "application/x-shockwave-flash" }).end("FWS");
        return;
      case "/echo": {
        const chunks: Buffer[] = [];
        request.on("data", (c: Buffer) => chunks.push(c));
        request.on("end", () =>
          response.writeHead(200, { "set-cookie": "a=b", "x-seen": "yes" }).end(
            JSON.stringify({
              method: request.method,
              headers: request.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          ),
        );
        return;
      }
      case "/big":
        response.writeHead(200).end("x".repeat(5000));
        return;
      case "/chunked-big":
        response.writeHead(200);
        for (let i = 0; i < 10; i++) {
          response.write("x".repeat(500));
        }

        response.end();
        return;
      case "/coded": {
        // Compressed though no one asked, as some servers do.
        const how = url.searchParams.get("how") ?? "gzip";
        const size = Number(url.searchParams.get("size") ?? "11");
        const plain = Buffer.from("x".repeat(size));
        let body =
          how === "br"
            ? brotliCompressSync(plain)
            : how === "deflate"
              ? deflateSync(plain)
              : how === "raw"
                ? deflateRawSync(plain)
                : how === "bad"
                  ? Buffer.from("not gzip at all")
                  : how === "twice"
                    ? gzipSync(gzipSync(plain))
                    : gzipSync(plain);
        if (how === "named") {
          // A gzip header with a file name and a comment, as zlib writes none.
          const plainGzip = gzipSync(plain);
          plainGzip[3] |= 8 | 16;
          body = Buffer.concat([
            plainGzip.subarray(0, 10),
            Buffer.from("name.txt\0a comment\0"),
            plainGzip.subarray(10),
          ]);
        }

        if (url.searchParams.has("trail")) {
          body = Buffer.concat([body, Buffer.from("garbage after the footer")]);
        }

        const encoding =
          how === "raw" ? "deflate" : how === "bad" || how === "named" ? "gzip" : how;
        response.writeHead(200, {
          "content-encoding": how === "twice" ? "gzip, gzip" : encoding,
          "content-length": body.length,
        });
        // A byte at a time, where asked: the first bytes alone tell the format.
        if (url.searchParams.has("split")) {
          let at = 0;
          const next = () => {
            if (at < body.length) {
              response.write(body.subarray(at, at + 1));
              at++;
              setTimeout(next, 1);
            } else {
              response.end();
            }
          };
          next();
        } else {
          response.end(body);
        }

        return;
      }
      case "/trickle": {
        // Four pieces of 1000 bytes, 30 ms apart, the length told unless asked not to.
        response.writeHead(
          200,
          url.searchParams.has("unsized") ? {} : { "content-length": String(4000) },
        );
        let sent = 0;
        const next = () => {
          response.write("x".repeat(1000));
          if (++sent < 4) {
            setTimeout(next, 30);
          } else {
            response.end();
          }
        };
        next();
        return;
      }
      case "/hold":
        // 4000 bytes now, the rest a moment later.
        response.writeHead(200);
        response.write("x".repeat(4000));
        setTimeout(() => response.end("x".repeat(1000)), 300);
        return;
      case "/slow":
        // Never answers.
        return;
      case "/broken":
        // Its connection gone with 93 of the 100 bytes it promised still to come.
        response.writeHead(200, { "content-length": "100" });
        response.write("partial");
        setTimeout(() => request.socket.destroy(), 50);
        return;
      case "/redirect": {
        response.writeHead(302, { location: url.searchParams.get("to") ?? "/" }).end();
        return;
      }
      case "/post-redirect":
        response.writeHead(302, { location: "/echo" }).end();
        return;
      case "/slow-redirect": {
        // A redirect every 150 ms, n of them.
        const n = Number(url.searchParams.get("n"));
        setTimeout(() => {
          response
            .writeHead(n > 0 ? 302 : 200, n > 0 ? { location: `/slow-redirect?n=${n - 1}` } : {})
            .end("arrived");
        }, 150);
        return;
      }
      case "/loop":
        response.writeHead(302, { location: "/loop" }).end();
        return;
      case "/missing":
        response.writeHead(404).end("gone");
        return;
      default:
        response.writeHead(200, { "content-type": "text/plain" }).end(`${key}`);
    }
  };
}

let swfPort = 0;
let otherPort = 0;
let insidePort = 0;
/** The names the test resolves, and how often "rebind.test" was asked. */
let rebinds = 0;
const resolve = async (host: string): Promise<string[]> => {
  switch (host) {
    case "swf.test":
    case "other.test":
    case "secure.test":
      return [PUBLIC];
    case "inside.test":
    case "localhost":
      return [LOOPBACK];
    case "hang.test":
      // A resolver that never answers.
      return new Promise<string[]>(() => {});
    case "rebind.test":
      // The first answer public, every later one this machine.
      return [rebinds++ === 0 ? PUBLIC : LOOPBACK];
    default:
      throw new Error("no such host");
  }
};
const classify = (address: string) => (address === PUBLIC ? "public" : addressClass(address));

before(async () => {
  swfPort = await site(serve("swf"));
  otherPort = await site(serve("other"));
  insidePort = await site(serve("inside"));
});

const swf = () => `http://swf.test:${swfPort}`;
const other = () => `http://other.test:${otherPort}`;
const inside = () => `http://inside.test:${insidePort}`;

function network(options: Partial<NetworkOptions> & { limits?: Partial<Limits> } = {}): Network {
  return new Network({ resolve, classify, ...options });
}

const never = new AbortController().signal;

function ask(
  net: Network,
  url: string,
  purpose: Purpose = "data",
  more: {
    method?: string;
    headers?: [string, string][];
    body?: Uint8Array | null;
    errorBody?: boolean;
  } = {},
  signal = never,
) {
  return net.fetch(
    {
      url,
      method: more.method ?? "GET",
      headers: more.headers ?? [],
      body: more.body ?? null,
      purpose,
      ...(more.errorBody ? { errorBody: true } : {}),
    },
    signal,
  );
}

const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);
/** A response's bytes and status, without its headers or how its connection came. */
const plain = ({ bytes, status }: { bytes: Uint8Array | null; status: number }) => ({
  bytes,
  status,
  headers: [],
});

/** Its text, or the reason it was refused, "refused: ...". */
async function outcome(promise: Promise<{ bytes: Uint8Array | null; status: number }>) {
  try {
    const { bytes, status } = await promise;
    return text(bytes) ?? `status ${status}`;
  } catch (error) {
    assert.ok(error instanceof Refused, String(error));
    return `refused: ${error.message}`;
  }
}

/** A network playing the remote SWF at `url`, which it has fetched. */
async function playing(url = `${swf()}/movie.swf`, options = {}): Promise<Network> {
  const net = network(options);
  net.play({ kind: "remote", url });
  const movie = await ask(net, url, "movie");
  assert.equal(text(movie.bytes), "FWS");
  return net;
}

test("a remote SWF loads itself, then reads its own origin", async () => {
  const net = network();
  net.play({ kind: "remote", url: `${swf()}/movie.swf` });
  // Nothing before the SWF has come, and no other URL as the movie.
  assert.match(await outcome(ask(net, `${swf()}/data.txt`)), /refused: the SWF has not loaded/);
  assert.match(
    await outcome(ask(net, `${swf()}/other.swf`, "movie")),
    /refused: not the SWF that was opened/,
  );
  assert.equal(text((await ask(net, `${swf()}/movie.swf`, "movie")).bytes), "FWS");
  assert.equal(net.origin, `${swf()}/movie.swf`);

  assert.equal(await outcome(ask(net, `${swf()}/data.txt`)), "swf/data.txt");
  const echo = JSON.parse((await outcome(ask(net, `${swf()}/echo`))) as string);
  assert.equal(echo.headers.referer, `${swf()}/movie.swf`);
  // Elsewhere, its origin alone.
  const away = JSON.parse((await outcome(ask(net, `${other()}/echo`, "content"))) as string);
  assert.equal(away.headers.referer, `${swf()}/`);
  assert.equal(echo.headers["x-flash-version"], "32,0,0,465");
  assert.equal(echo.headers.cookie, undefined);
  // No cookie for a jar there is none of; the other headers as they came.
  const response = await ask(net, `${swf()}/echo`);
  assert.ok(response.headers.some(([n, v]) => n.toLowerCase() === "x-seen" && v === "yes"));
  assert.ok(!response.headers.some(([n]) => n.toLowerCase() === "set-cookie"));
  // A failed load is its status and no bytes.
  assert.deepEqual(plain(await ask(net, `${swf()}/missing`)), {
    bytes: null,
    status: 404,
    headers: [],
  });
});

test("an error response's body is read for an AIR application that asks, and for no SWF", async () => {
  const gone = { bytes: null, status: 404, headers: [] };
  const application = network();
  application.play({ kind: "application" });
  // As its URLLoader asks, which completes with it in AIR.
  const answered = await ask(application, `${swf()}/missing`, "data", { errorBody: true });
  assert.deepEqual([text(answered.bytes), answered.status], ["gone", 404]);
  const posted = await ask(application, `${swf()}/missing`, "data", {
    method: "POST",
    body: new TextEncoder().encode("a=1"),
    errorBody: true,
  });
  assert.deepEqual([text(posted.bytes), posted.status], ["gone", 404]);
  // Unasked, as its Loader and its Sound, which fail in AIR too.
  assert.deepEqual(plain(await ask(application, `${swf()}/missing`, "content")), gone);

  // Flash Player's sandboxes fail such a load whatever the page asks.
  const remote = await playing();
  assert.deepEqual(plain(await ask(remote, `${swf()}/missing`, "data", { errorBody: true })), gone);
  const local = network();
  local.play({ kind: "local" });
  policies.set("swf/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
  try {
    assert.equal(await outcome(ask(local, `${swf()}/data.txt`)), "swf/data.txt");
    assert.deepEqual(
      plain(await ask(local, `${swf()}/missing`, "data", { errorBody: true })),
      gone,
    );
  } finally {
    policies.delete("swf/crossdomain.xml");
  }
});

test("another origin's data as its policy grants; content and sends need none", async () => {
  policies.clear();
  let net = await playing();
  assert.match(
    await outcome(ask(net, `${other()}/data.txt`)),
    /refused: no policy file on http:\/\/other\.test:\d+ grants swf\.test/,
  );
  assert.equal(await outcome(ask(net, `${other()}/image.png`, "content")), "other/image.png");
  // A send goes, and its answer is no one's to read.
  assert.equal(await outcome(ask(net, `${other()}/ping`, "send")), "status 200");

  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="someone.else"/>'));
  net = await playing();
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused: no policy file/);

  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="*.swf.test"/>'));
  net = await playing();
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");

  // A request aborted while its policy came leaves the policy to the next.
  net = await playing();
  const abort = new AbortController();
  const first = outcome(ask(net, `${other()}/data.txt`, "data", {}, abort.signal));
  abort.abort();
  assert.match(await first, /aborted/);
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");

  // Asked for once a movie: changed on the server, the movie keeps what it read.
  policies.set("other/crossdomain.xml", null);
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");
  net = await playing();
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused/);
});

test("a policy loadPolicyFile named counts as the master allows, in its directory", async () => {
  policies.clear();
  policies.set("other/api/policy.xml", xml('<allow-access-from domain="swf.test"/>'));
  let net = await playing();
  net.addPolicyFile(`${other()}/api/policy.xml`);
  // No master: Flash Player 10's default, master-only.
  assert.match(await outcome(ask(net, `${other()}/api/data`)), /refused/);

  policies.set(
    "other/crossdomain.xml",
    xml('<site-control permitted-cross-domain-policies="all"/>'),
  );
  net = await playing();
  net.addPolicyFile(`${other()}/api/policy.xml`);
  assert.equal(await outcome(ask(net, `${other()}/api/data`)), "other/api/data");
  assert.match(await outcome(ask(net, `${other()}/data`)), /refused/);

  policies.set(
    "other/crossdomain.xml",
    xml('<site-control permitted-cross-domain-policies="none"/><allow-access-from domain="*"/>'),
  );
  net = await playing();
  net.addPolicyFile(`${other()}/api/policy.xml`);
  assert.match(await outcome(ask(net, `${other()}/api/data`)), /refused/);
  assert.match(await outcome(ask(net, `${other()}/data`)), /refused/);
});

test("loadPolicyFile takes no URL with credentials, and no more files than its bound", async () => {
  policies.clear();
  policies.set(
    "other/crossdomain.xml",
    xml('<site-control permitted-cross-domain-policies="all"/>'),
  );
  policies.set("other/api/policy.xml", xml('<allow-access-from domain="swf.test"/>'));
  const named = `${other()}/api/policy.xml`;
  let net = await playing();
  net.addPolicyFile(`http://me:pw@other.test:${otherPort}/api/policy.xml`);
  assert.match(await outcome(ask(net, `${other()}/api/data`)), /refused: no policy file/);

  // Socket policies and URL policies count against one bound; past it, a file is not taken.
  const bounded = { limits: { policyFiles: 2 } };
  net = await playing(`${swf()}/movie.swf`, bounded);
  net.addPolicyFile(`xmlsocket://other.test:${otherPort}`);
  net.addPolicyFile(`${other()}/elsewhere/policy.xml`);
  net.addPolicyFile(named);
  assert.match(await outcome(ask(net, `${other()}/api/data`)), /refused: no policy file/);
  net = await playing(`${swf()}/movie.swf`, bounded);
  net.addPolicyFile(named);
  assert.equal(await outcome(ask(net, `${other()}/api/data`)), "other/api/data");
});

test("a policy file not served as one, or refusing to be one, is none", async () => {
  const granting = xml('<allow-access-from domain="swf.test"/>');
  const refusal = `refused: no policy file on ${other()} grants swf.test`;
  try {
    for (const [headers, counts] of [
      [{}, true],
      [{ "content-type": "text/x-cross-domain-policy; charset=utf-8" }, true],
      [{ "content-type": "text/plain" }, true],
      [{ "content-type": "application/xml" }, true],
      [{ "content-type": "application/json" }, false],
      [{ "content-type": "application/octet-stream" }, false],
      [{ "x-permitted-cross-domain-policies": "all" }, true],
      [{ "x-permitted-cross-domain-policies": "none-this-response" }, false],
      [{ "x-permitted-cross-domain-policies": "all, None-This-Response" }, false],
    ] as const) {
      const what = JSON.stringify(headers);
      // The master policy file served so.
      policies.clear();
      policyHeaders.clear();
      policies.set("other/crossdomain.xml", granting);
      policyHeaders.set("other/crossdomain.xml", headers);
      let net = await playing();
      assert.equal(
        await outcome(ask(net, `${other()}/data.txt`)),
        counts ? "other/data.txt" : refusal,
        what,
      );

      // One loadPolicyFile named, under a master that permits all.
      policies.set(
        "other/crossdomain.xml",
        xml('<site-control permitted-cross-domain-policies="all"/>'),
      );
      policies.set("other/api/policy.xml", granting);
      policyHeaders.clear();
      policyHeaders.set("other/api/policy.xml", headers);
      net = await playing();
      net.addPolicyFile(`${other()}/api/policy.xml`);
      assert.equal(
        await outcome(ask(net, `${other()}/api/data`)),
        counts ? "other/api/data" : refusal,
        what,
      );
    }
  } finally {
    policyHeaders.clear();
  }
});

test("each redirect is judged as a request of its own", async () => {
  policies.clear();
  let net = await playing();
  const toOther = `${swf()}/redirect?to=${encodeURIComponent(`${other()}/data.txt`)}`;
  assert.match(await outcome(ask(net, toOther)), /refused: no policy file on http:\/\/other/);
  // Content may follow it, and is told where it went.
  const content = await ask(net, toOther, "content");
  assert.equal(content.url, `${other()}/data.txt`);

  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="swf.test"/>'));
  net = await playing();
  assert.equal(await outcome(ask(net, toOther)), "other/data.txt");

  // A redirect to another scheme, and one without end.
  assert.match(
    await outcome(ask(net, `${swf()}/redirect?to=${encodeURIComponent("file:///etc/passwd")}`)),
    /refused: a redirect to file:/,
  );
  assert.match(await outcome(ask(net, `${swf()}/loop`)), /refused: too many redirects/);

  // A POST redirected by a 302 goes on as a GET, without its body.
  const echo = JSON.parse(
    (await outcome(
      ask(net, `${swf()}/post-redirect`, "data", {
        method: "POST",
        body: new TextEncoder().encode("a=1"),
        headers: [["Content-Type", "application/x-www-form-urlencoded"]],
      }),
    )) as string,
  );
  assert.equal(echo.method, "GET");
  assert.equal(echo.body, "");
});

test("no redirect is followed to a URL with credentials, the movie's or a request's", async () => {
  policies.clear();
  const withCredentials = encodeURIComponent(`http://me:pw@other.test:${otherPort}/movie.swf`);
  const net = await playing();
  assert.equal(
    await outcome(ask(net, `${swf()}/redirect?to=${withCredentials}`, "content")),
    "refused: a redirect to a URL with credentials",
  );

  const movie = network();
  const url = `${swf()}/redirect?to=${withCredentials}`;
  movie.play({ kind: "remote", url });
  assert.equal(
    await outcome(ask(movie, url, "movie")),
    "refused: a redirect to a URL with credentials",
  );
});

test("a SWF from the internet reaches this machine only as its own policy grants", async () => {
  policies.clear();
  // An attacker's own policy grants everything, which says nothing for this machine.
  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
  let net = await playing();
  for (const purpose of ["data", "content", "send"] as const) {
    assert.match(
      await outcome(ask(net, `${inside()}/secret`, purpose)),
      new RegExp(
        "refused: inside\\.test:\\d+ is at 127\\.0\\.0\\.1, more private than the SWF, " +
          "and no policy file there grants swf\\.test",
      ),
    );
  }

  // Nor by address, a name for it, or a redirect.
  for (const url of [
    `http://127.0.0.1:${insidePort}/secret`,
    `http://localhost:${insidePort}/secret`,
    `http://[::1]:${insidePort}/secret`,
    `${swf()}/redirect?to=${encodeURIComponent(`${inside()}/secret`)}`,
    `${other()}/redirect?to=${encodeURIComponent(`http://127.0.0.1:${insidePort}/secret`)}`,
  ]) {
    assert.match(await outcome(ask(net, url, "content")), /refused: .*more private/, url);
  }

  // Addresses no request reaches at all, and a cloud's metadata service, which is private.
  for (const url of [
    `http://0.0.0.0:${insidePort}/`,
    `http://[::]:${insidePort}/`,
    "http://224.0.0.1/",
  ]) {
    assert.match(await outcome(ask(net, url, "content")), /which no request reaches/, url);
  }

  net = await playing(`${swf()}/movie.swf`, { limits: { policyTimeout: 300 } });
  assert.match(
    await outcome(ask(net, "http://169.254.169.254/latest/meta-data/", "content")),
    /refused: 169\.254\.169\.254 is at 169\.254\.169\.254, more private than the SWF/,
  );

  // Its own policy, served from this machine, grants it.
  policies.set("inside-inside/crossdomain.xml", xml('<allow-access-from domain="swf.test"/>'));
  net = await playing();
  assert.equal(await outcome(ask(net, `${inside()}/secret`)), "inside-inside/secret");
});

test("a host whose DNS turns to this machine is judged by where each request goes", async () => {
  policies.clear();
  rebinds = 0;
  const host = `http://rebind.test:${swfPort}`;
  let net = await playing(`${host}/movie.swf`);
  // Same origin, by name; but now at 127.0.0.1, more private than where the SWF came from.
  assert.match(
    await outcome(ask(net, `${host}/data.txt`)),
    /refused: rebind\.test:\d+ is at 127\.0\.0\.1, more private than the SWF/,
  );

  // Only the policy at that address grants it, not the one where the SWF came from.
  policies.set("swf/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
  rebinds = 0;
  net = await playing(`${host}/movie.swf`);
  assert.match(await outcome(ask(net, `${host}/data.txt`)), /refused/);
  policies.set("swf-inside/crossdomain.xml", xml('<allow-access-from domain="rebind.test"/>'));
  rebinds = 0;
  net = await playing(`${host}/movie.swf`);
  assert.equal(await outcome(ask(net, `${host}/data.txt`)), "swf-inside/data.txt");

  // A SWF opened at this machine reads it, as the user asked.
  policies.clear();
  net = await playing(`${inside()}/movie.swf`);
  assert.equal(await outcome(ask(net, `${inside()}/data.txt`)), "inside-inside/data.txt");
  // But no redirect takes the movie itself somewhere more private.
  net = network();
  const sneaky = `${swf()}/redirect?to=${encodeURIComponent(`${inside()}/movie.swf`)}`;
  net.play({ kind: "remote", url: sneaky });
  assert.match(await outcome(ask(net, sneaky, "movie")), /refused: a redirect to .* more private/);
});

test("a local SWF with networking reads data only where a policy grants every domain", async () => {
  policies.clear();
  const net = network();
  const play = () => net.play({ kind: "local" });
  play();
  assert.match(
    await outcome(ask(net, `${other()}/data.txt`)),
    /refused: no policy file .* a local SWF/,
  );
  assert.equal(await outcome(ask(net, `${other()}/image.png`, "content")), "other/image.png");
  // This machine is more private than a local SWF stands for.
  assert.match(await outcome(ask(net, `${inside()}/image.png`, "content")), /more private/);
  assert.match(
    await outcome(ask(net, `${swf()}/movie.swf`, "movie")),
    /not the SWF that was opened/,
  );

  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="swf.test"/>'));
  play();
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused/);
  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
  play();
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");
});

test("requests are what Flash let a SWF send, and no more", async () => {
  policies.clear();
  const net = await playing();
  const url = `${swf()}/echo`;
  for (const [what, request, reason] of [
    ["PUT", { method: "PUT" }, /no PUT request/],
    ["Cookie", { method: "POST", headers: [["Cookie", "a=b"]] }, /may not send the header Cookie/],
    ["Host", { method: "POST", headers: [["host", "evil"]] }, /may not send the header host/],
    ["Referer_", { method: "POST", headers: [["Referer", "x"]] }, /may not send/],
    ["CRLF", { method: "POST", headers: [["X-A", "1\r\nX-B: 2"]] }, /no header may hold/],
    ["NUL", { method: "POST", headers: [["X-A", "a\0b"]] }, /no header may hold/],
    ["DEL", { method: "POST", headers: [["X-A", "a\x7fb"]] }, /no header may hold/],
    ["escape", { method: "POST", headers: [["X-A", "a\x1bb"]] }, /no header may hold/],
    ["wide", { method: "POST", headers: [["X-A", "\u2028"]] }, /no header may hold/],
    ["name", { method: "POST", headers: [["X A", "1"]] }, /not a header/],
    ["count", { method: "POST", headers: Array(40).fill(["X-A", "1"]) }, /too many headers/],
  ] as const) {
    assert.match(await outcome(ask(net, url, "data", request as { method: string })), reason, what);
  }

  for (const target of [
    "file:///etc/passwd",
    "swf2es://app/index.html",
    "swf2es://file/x/y",
    "ftp://other.test/x",
    "data:,x",
    "http://user:pass@swf.test/x",
    "not a url",
    `http://swf.test:25/`,
    `http://swf.test:6667/`,
  ]) {
    assert.match(await outcome(ask(net, target)), /refused/, target);
  }

  assert.match(
    await outcome(net.fetch({ url: url, method: "GET", headers: [], body: null }, never)),
    /refused: no purpose/,
  );

  // A POST's own headers reach its own origin.
  const echo = JSON.parse(
    (await outcome(
      ask(net, url, "data", {
        method: "POST",
        headers: [
          ["X-Custom", "yes"],
          ["Content-Type", "text/plain"],
        ],
        body: new TextEncoder().encode("hi"),
      }),
    )) as string,
  );
  assert.deepEqual([echo.method, echo.headers["x-custom"], echo.body], ["POST", "yes", "hi"]);

  // Another's only as its policy lists them.
  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
  let cross = await playing();
  const post = {
    method: "POST",
    headers: [["X-Custom", "yes"]] as [string, string][],
    body: new TextEncoder().encode("hi"),
  };
  assert.match(
    await outcome(ask(cross, `${other()}/echo`, "data", post)),
    /refused: no policy file on http:\/\/other\.test:\d+ lets it send X-Custom/,
  );
  assert.match(await outcome(ask(cross, `${other()}/echo`, "send", post)), /lets it send/);
  policies.set(
    "other/crossdomain.xml",
    xml(
      '<allow-access-from domain="*"/>' +
        '<allow-http-request-headers-from domain="swf.test" headers="X-*"/>',
    ),
  );
  cross = await playing();
  assert.match(await outcome(ask(cross, `${other()}/echo`, "data", post)), /"x-custom":"yes"/);
});

test("responses are bounded in size and in time, and requests in number", async () => {
  policies.clear();
  let net = await playing(`${swf()}/movie.swf`, {
    limits: { response: 1000, timeout: 300, concurrent: 1, queue: 1 },
  });
  assert.match(await outcome(ask(net, `${swf()}/big`)), /larger than 1000 bytes/);
  assert.match(await outcome(ask(net, `${swf()}/chunked-big`)), /larger than 1000 bytes/);
  assert.match(await outcome(ask(net, `${swf()}/slow`)), /timed out/);

  // A server that trickles forever holds a request no longer than its deadline.
  const dripping = await playing(`${swf()}/movie.swf`, {
    limits: { timeout: 1000, deadline: 400, policyTimeout: 300 },
  });
  let started = performance.now();
  assert.match(await outcome(ask(dripping, `${swf()}/drip`)), /took too long/);
  assert.ok(performance.now() - started < 1000);
  // Nor its policy file, which counts as none.
  policies.set("other/crossdomain.xml", "drip");
  started = performance.now();
  assert.match(await outcome(ask(dripping, `${other()}/data.txt`)), /no policy file/);
  assert.ok(performance.now() - started < 1000);
  policies.clear();

  // The deadline is the whole request's: its redirects, each quick, and the
  // policy file it waits on, which may take longer, all count.
  const quick = await playing(`${swf()}/movie.swf`, {
    limits: { timeout: 1000, deadline: 400, policyTimeout: 5000 },
  });
  assert.equal(await outcome(ask(quick, `${swf()}/slow-redirect?n=1`)), "arrived");
  started = performance.now();
  assert.match(await outcome(ask(quick, `${swf()}/slow-redirect?n=5`)), /took too long/);
  assert.ok(performance.now() - started < 700);
  policies.set("other/crossdomain.xml", "drip");
  started = performance.now();
  assert.match(await outcome(ask(quick, `${other()}/data.txt`)), /took too long/);
  assert.ok(performance.now() - started < 700);
  policies.clear();

  // One at a time, one waiting, and a third refused.
  const first = outcome(ask(net, `${swf()}/slow`));
  const second = outcome(ask(net, `${swf()}/data.txt`));
  assert.match(await outcome(ask(net, `${swf()}/data.txt`)), /too many requests at once/);
  assert.match(await first, /timed out/);
  assert.equal(await second, "swf/data.txt");

  // Aborted by its signal, and by the next movie.
  net = await playing(`${swf()}/movie.swf`);
  const abort = new AbortController();
  const aborted = outcome(ask(net, `${swf()}/slow`, "data", {}, abort.signal));
  abort.abort();
  assert.match(await aborted, /aborted/);
  const left = outcome(ask(net, `${swf()}/slow`));
  net.play({ kind: "local" });
  assert.match(await left, /aborted/);
  net.play(null);
  assert.match(await outcome(ask(net, `${swf()}/data.txt`)), /no SWF plays/);
});

test("a movie's responses hold no more than their budget, given back as each is done", async () => {
  policies.clear();
  // The held one's array doubles from 4000 to 8000 bytes as its rest comes.
  const net = await playing(`${swf()}/movie.swf`, { limits: { buffered: 8500 } });
  const held = ask(net, `${swf()}/hold`);
  // Its first 4000 bytes in, a 5000-byte one does not fit beside them.
  await new Promise((done) => setTimeout(done, 100));
  assert.match(await outcome(ask(net, `${swf()}/big`)), /hold too much at once/);
  assert.equal(text((await held).bytes)?.length, 5000);
  // Counted until its caller has copied it away.
  const seen: number[] = [];
  await net.fetch(
    { url: `${swf()}/big`, method: "GET", headers: [], body: null, purpose: "data" },
    never,
    () => seen.push((net as unknown as { session: { buffered: number } }).session.buffered),
  );
  assert.deepEqual(seen, [5000]);
  assert.equal(text((await ask(net, `${swf()}/big`)).bytes)?.length, 5000);
  // A response is bytes of its own, not a view of a larger buffer.
  const { bytes } = await ask(net, `${swf()}/data.txt`);
  assert.equal(bytes?.byteLength, bytes?.buffer.byteLength);
});

test("a response whose connection goes before its body has come is refused, not cut short", async () => {
  policies.clear();
  const net = await playing();
  assert.equal(await outcome(ask(net, `${swf()}/broken`)), "refused: the response broke off");
  // What it held of the movie's budget is given back.
  assert.equal((net as unknown as { session: { buffered: number } }).session.buffered, 0);
  assert.equal(await outcome(ask(net, `${swf()}/data.txt`)), "swf/data.txt");
});

test("a body sent a byte at a time takes memory for its bytes, not its chunks", async (t) => {
  // The server in a process of its own, whose 1M writes would take this one's memory.
  const server = spawn(
    process.execPath,
    [
      "-e",
      `require("node:http").createServer((q, r) => {
        const n = Number(new URL(q.url, "http://x").searchParams.get("n"));
        r.writeHead(200);
        let sent = 0;
        const pump = () => {
          while (sent < n) { sent++; if (!r.write("x")) { r.once("drain", pump); return; } }
          r.end();
        };
        pump();
      }).listen(0, "${PUBLIC}", function () { console.log(this.address().port); });`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => server.kill());
  const port = await new Promise<number>((done) =>
    server.stdout.once("data", (line: Buffer) => done(Number(line.toString()))),
  );
  const tiny = `http://swf.test:${port}/tiny`;
  const net = await playing();
  const n = 1024 * 1024;
  // A run first, so that what Node itself takes is taken.
  await ask(net, `${tiny}?n=1000`, "content");
  // What is live, sampled after a collection while the bytes come: kept
  // chunks would be some 500 MB of it, an array of their bytes 1 to 2 MB.
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const live = () => {
    gc();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    return heapUsed + arrayBuffers;
  };
  const before = live();
  let peak = before;
  const sample = setInterval(() => {
    peak = Math.max(peak, live());
  }, 50);
  const { bytes } = await ask(net, `${tiny}?n=${n}`, "content");
  clearInterval(sample);
  assert.equal(bytes?.length, n);
  const grown = (peak - before) / (1024 * 1024);
  assert.ok(grown < 32, `${grown.toFixed(0)} MB`);
});

test("the Referer: the URL at home, the origin elsewhere, nothing from https to http", () => {
  const swfAt = new URL("https://swf.test/games/movie.swf?token=1");
  assert.equal(refererFor(swfAt, new URL("https://swf.test/data")), swfAt.href);
  assert.equal(refererFor(swfAt, new URL("https://other.test/data")), "https://swf.test/");
  assert.equal(refererFor(swfAt, new URL("http://swf.test/data")), null);
  assert.equal(refererFor(swfAt, new URL("http://other.test/data")), null);
  const plain = new URL("http://swf.test/movie.swf");
  assert.equal(refererFor(plain, new URL("https://other.test/")), "http://swf.test/");
  assert.equal(refererFor(null, new URL("https://other.test/")), null);
  // This machine is potentially trustworthy over http too.
  for (const local of [
    "http://127.0.0.1:8080/x",
    "http://[::1]/x",
    "http://localhost/x",
    "http://a.localhost/x",
  ]) {
    assert.equal(refererFor(swfAt, new URL(local)), "https://swf.test/", local);
  }

  assert.equal(refererFor(swfAt, new URL("http://127.example.test/")), null);
  for (const local of ["http://localhost./x", "http://foo.localhost./x"]) {
    assert.equal(refererFor(swfAt, new URL(local)), "https://swf.test/", local);
  }

  // Of IPv6 addresses, ::1 alone, not an IPv4 loopback address inside one.
  assert.equal(refererFor(swfAt, new URL("http://[::ffff:127.0.0.1]/x")), null);
  // Past 4096 characters, the origin alone.
  const long = new URL(`https://swf.test/movie.swf?${"a".repeat(5000)}`);
  assert.equal(refererFor(long, new URL("https://swf.test/data")), "https://swf.test/");
});

test("a body compressed unasked is decompressed, within the limits", async () => {
  policies.clear();
  const net = await playing(`${swf()}/movie.swf`, { limits: { response: 100_000 } });
  for (const how of ["gzip", "deflate", "raw", "br"]) {
    const response = await ask(net, `${swf()}/coded?how=${how}`);
    assert.equal(text(response.bytes), "x".repeat(11), how);
    assert.ok(
      !response.headers.some(([n]) => /^content-(encoding|length)$/i.test(n)),
      `${how} keeps its encoding's headers`,
    );
  }

  // A bomb: 50 MB of x's in a few kilobytes, stopped at the limit.
  for (const how of ["gzip", "br"]) {
    assert.match(
      await outcome(ask(net, `${swf()}/coded?how=${how}&size=50000000`)),
      /larger than 100000 bytes/,
      how,
    );
  }

  assert.match(await outcome(ask(net, `${swf()}/coded?how=bad`)), /does not decompress/);
  // Its first bytes one by one, its header's name and comment, and what a
  // server put after its footer, which Chromium ignores too.
  for (const query of [
    "how=deflate&split",
    "how=raw&split",
    "how=gzip&split",
    "how=br&split",
    "how=named",
    "how=named&split",
    "how=gzip&trail",
    "how=deflate&trail",
  ]) {
    assert.equal(text((await ask(net, `${swf()}/coded?${query}`)).bytes), "x".repeat(11), query);
  }

  // Two codings, which no server needs, refused rather than half undone.
  assert.match(await outcome(ask(net, `${swf()}/coded?how=twice`)), /encoded 2 times/);
  // No Accept-Encoding goes out.
  const echo = JSON.parse((await outcome(ask(net, `${swf()}/echo`))) as string);
  assert.equal(echo.headers["accept-encoding"], undefined);
});

test("a response's head and the pieces of its body are told as they come, after any redirect", async () => {
  policies.clear();
  const net = await playing();
  const told = async (url: string) => {
    const heard: string[] = [];
    let joined = "";
    const response = await net.fetch(
      { url, method: "GET", headers: [], body: null, purpose: "content" },
      never,
      undefined,
      {
        open: (head, total) => heard.push(`open ${head.status} ${total} ${head.url ?? "-"}`),
        data: (chunk) => {
          joined += text(chunk);
          heard.push(`data ${joined.length}`);
        },
      },
    );
    assert.equal(joined, text(response.bytes) ?? "");
    return heard;
  };

  // A piece of the body at a time, as it came, its length told by its headers.
  assert.deepEqual(await told(`${swf()}/trickle`), [
    "open 200 4000 -",
    "data 1000",
    "data 2000",
    "data 3000",
    "data 4000",
  ]);
  // Without a length the total is 0; a redirect tells nothing, its target's URL is the head's.
  assert.deepEqual(await told(`${swf()}/redirect?to=/trickle?unsized`), [
    `open 200 0 ${swf()}/trickle?unsized`,
    "data 1000",
    "data 2000",
    "data 3000",
    "data 4000",
  ]);
  // A body decoded from another length has none to tell; a failure tells nothing.
  const coded = await told(`${swf()}/coded?how=gzip`);
  assert.equal(coded[0], "open 200 0 -");
  assert.equal(coded.at(-1), "data 11");
  assert.deepEqual(await told(`${swf()}/missing`), []);
});

test("HTTPS: verified, and its policies' secure flag kept", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "swf2es-network-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const made = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=secure.test",
      "-addext",
      "subjectAltName=DNS:secure.test",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
    ],
    { encoding: "utf8" },
  );
  if (made.status !== 0) {
    t.skip(`no openssl to make a certificate: ${made.stderr ?? made.error}`);
    return;
  }

  const key = readFileSync(join(dir, "key.pem"));
  const cert = readFileSync(join(dir, "cert.pem"));
  const securePort = await site(serve("secure"), () => createHttpsServer({ key, cert }));
  const secure = `https://secure.test:${securePort}`;
  policies.clear();
  policies.set("secure/crossdomain.xml", xml('<allow-access-from domain="swf.test"/>'));

  // Not trusted without its authority.
  let net = await playing();
  assert.match(await outcome(ask(net, `${secure}/data.txt`, "content")), /refused: .*certificate/);

  // An HTTP SWF may not read it: secure is true by default.
  net = await playing(`${swf()}/movie.swf`, { ca: cert.toString() });
  assert.equal(await outcome(ask(net, `${secure}/image.png`, "content")), "secure/image.png");
  assert.match(await outcome(ask(net, `${secure}/data.txt`)), /refused: no policy file/);
  policies.set(
    "secure/crossdomain.xml",
    xml('<allow-access-from domain="swf.test" secure="false"/>'),
  );
  net = await playing(`${swf()}/movie.swf`, { ca: cert.toString() });
  assert.equal(await outcome(ask(net, `${secure}/data.txt`)), "secure/data.txt");

  // An HTTPS SWF reads its own, and another HTTPS site's under the default.
  net = await playing(`${secure}/movie.swf`, { ca: cert.toString() });
  assert.equal(await outcome(ask(net, `${secure}/data.txt`)), "secure/data.txt");

  // --ignore-certificate-errors: a host named goes unverified, with no authority given, and
  // no other does.
  net = await playing(`${swf()}/movie.swf`, {
    unverified: (host: string) => host === "secure.test",
  });
  assert.equal(await outcome(ask(net, `${secure}/image.png`, "content")), "secure/image.png");
  net = await playing(`${swf()}/movie.swf`, {
    unverified: (host: string) => host === "other.test",
  });
  assert.match(await outcome(ask(net, `${secure}/image.png`, "content")), /refused: .*certificate/);

  // Through a proxy, TLS over its tunnel, by the name: verified as without one.
  const tunnel = await testProxy("http");
  const proxy = parseProxy(tunnel.url());
  try {
    net = await playing(`${swf()}/movie.swf`, { proxy });
    assert.match(
      await outcome(ask(net, `${secure}/image.png`, "content")),
      /refused: .*certificate/,
    );
    net = await playing(`${swf()}/movie.swf`, { proxy, ca: cert.toString() });
    assert.equal(await outcome(ask(net, `${secure}/data.txt`)), "secure/data.txt");
    net = await playing(`${swf()}/movie.swf`, {
      proxy,
      unverified: (host: string) => host === "secure.test",
    });
    assert.equal(await outcome(ask(net, `${secure}/image.png`, "content")), "secure/image.png");
    assert.ok(tunnel.targets.includes(`${PUBLIC}:${securePort}`), tunnel.targets.join());
  } finally {
    await tunnel.close();
  }
});

test("--ignore-certificate-errors names every host, or those it lists, up to an application's own arguments", () => {
  assert.equal(unverifiedHosts(["movie.swf", "--trace"]), null);
  assert.deepEqual(unverifiedHosts(["--ignore-certificate-errors", "movie.swf"]), {
    all: true,
    hosts: [],
  });
  assert.deepEqual(
    unverifiedHosts(["--ignore-certificate-errors=Dev.Test, localhost", "movie.swf"]),
    { all: false, hosts: ["dev.test", "localhost"] },
  );
  // Named twice, both lists; named with nothing, no host rather than every one.
  assert.deepEqual(
    unverifiedHosts(["--ignore-certificate-errors=a.test", "--ignore-certificate-errors=b.test"]),
    { all: false, hosts: ["a.test", "b.test"] },
  );
  assert.deepEqual(unverifiedHosts(["--ignore-certificate-errors="]), { all: false, hosts: [] });
  // An AIR application's own arguments are not the app's.
  assert.equal(unverifiedHosts(["app.xml", "--", "--ignore-certificate-errors"]), null);
});

/** A socket server on PUBLIC that answers a policy request with `policy`, if any, then closes. */
async function socketServer(policy: () => string | null): Promise<number> {
  const server = createTcpServer((connection) => {
    connection.on("error", () => {});
    connection.once("data", (bytes) => {
      const answer = policy();
      if (bytes.toString() === "<policy-file-request/>\0" && answer) {
        connection.end(`${answer}\0`);
      } else {
        connection.end();
      }
    });
  });
  return (await listen(server, PUBLIC)) as number;
}

test("a remote SWF's socket needs a policy: port 843's, the port's own, or one named", async () => {
  let masterPolicy: string | null = null;
  let targetPolicy: string | null = null;
  let namedPolicy: string | null = null;
  const masterPort = await socketServer(() => masterPolicy);
  const targetPort = await socketServer(() => targetPolicy);
  const namedPort = await socketServer(() => namedPolicy);
  const net = async () => {
    const n = await playing(`${swf()}/movie.swf`, { socketPolicyPort: masterPort });
    n.addPolicyFile(`xmlsocket://SWF.test:${namedPort}`);
    return n;
  };
  const connect = async (n: Network, port = targetPort) => {
    try {
      return await n.socketAddress("swf.test", port);
    } catch (error) {
      assert.ok(error instanceof Refused);
      return `refused: ${error.message}`;
    }
  };

  // Its own server's too, as Flash Player 9.0.124 and later asked.
  assert.match(
    await connect(await net()),
    /refused: no socket policy on swf\.test grants swf\.test/,
  );

  targetPolicy = xml(`<allow-access-from domain="swf.test" to-ports="${targetPort}"/>`);
  assert.equal(await connect(await net()), PUBLIC);
  // The port's policy grants that port, not another.
  assert.match(await connect(await net(), namedPort), /refused/);

  // One the SWF named grants it too.
  targetPolicy = null;
  namedPolicy = xml('<allow-access-from domain="*" to-ports="*"/>');
  assert.equal(await connect(await net()), PUBLIC);

  // The master's meta-policy shuts out the others; its own rules count.
  masterPolicy = xml('<site-control permitted-cross-domain-policies="master-only"/>');
  assert.match(await connect(await net()), /refused/);
  masterPolicy = xml(
    '<site-control permitted-cross-domain-policies="master-only"/>' +
      `<allow-access-from domain="swf.test" to-ports="${targetPort}"/>`,
  );
  assert.equal(await connect(await net()), PUBLIC);

  // The deadline bounds the whole search: a server that takes the policy
  // request and never answers, and a name whose DNS never answers.
  masterPolicy = null;
  const silent = createTcpServer((connection) => connection.on("error", () => {}));
  const silentPort = (await listen(silent, PUBLIC)) as number;
  const hurried = await playing(`${swf()}/movie.swf`, {
    socketPolicyPort: masterPort,
    limits: { deadline: 300, policyTimeout: 5000 },
  });
  for (const [where, at] of [
    ["swf.test", silentPort],
    ["hang.test", targetPort],
  ] as const) {
    const started = performance.now();
    await assert.rejects(hurried.socketAddress(where, at), /took too long/, where);
    assert.ok(performance.now() - started < 1000, where);
  }

  // Nothing before the SWF has come, and nowhere no request reaches.
  const fresh = network();
  fresh.play({ kind: "remote", url: `${swf()}/movie.swf` });
  await assert.rejects(fresh.socketAddress("swf.test", targetPort), /has not loaded/);
  await assert.rejects((await net()).socketAddress("0.0.0.0", targetPort), /no request reaches/);
});

test("a socket policy longer than the largest policy file is none", async () => {
  // Granting, but padded past 300 bytes before its NUL.
  const answer = xml(`${" ".repeat(400)}<allow-access-from domain="swf.test" to-ports="*"/>`);
  const masterPort = await socketServer(() => answer);
  const targetPort = await socketServer(() => null);
  const roomy = await playing(`${swf()}/movie.swf`, { socketPolicyPort: masterPort });
  assert.equal(await roomy.socketAddress("swf.test", targetPort), PUBLIC);
  const tight = await playing(`${swf()}/movie.swf`, {
    socketPolicyPort: masterPort,
    limits: { policy: 300 },
  });
  await assert.rejects(
    tight.socketAddress("swf.test", targetPort),
    (error: Error) =>
      error instanceof Refused && error.message === "no socket policy on swf.test grants swf.test",
  );
});

test("through a proxy, a socket policy's port it does not reach has none; a proxy that fails is said", async () => {
  const masterPort = await socketServer(() =>
    xml('<allow-access-from domain="swf.test" to-ports="*"/>'),
  );
  let targetPort = 0;
  targetPort = await socketServer(() =>
    xml(`<allow-access-from domain="swf.test" to-ports="${targetPort}"/>`),
  );
  // 403: the target refused, no fault of the proxy's; 407: the proxy's own failure.
  let status = 403;
  const proxy = await testProxy("http", {
    refuse: (_host, port) => (port === masterPort ? status : null),
  });
  try {
    const options = { proxy: parseProxy(proxy.url()), socketPolicyPort: masterPort };
    // Port 843's policy, which grants it, never comes; the port's own does.
    let net = await playing(`${swf()}/movie.swf`, options);
    assert.equal(await net.socketAddress("swf.test", targetPort), PUBLIC);
    assert.ok(proxy.targets.includes(`${PUBLIC}:${masterPort}`), proxy.targets.join());
    assert.ok(proxy.targets.includes(`${PUBLIC}:${targetPort}`), proxy.targets.join());

    status = 407;
    net = await playing(`${swf()}/movie.swf`, options);
    await assert.rejects(
      net.socketAddress("swf.test", targetPort),
      (error: Error) =>
        error instanceof Refused &&
        /^the proxy \S+ asks for a username and password \(HTTP 407\)/.test(error.message),
    );
  } finally {
    await proxy.close();
  }
});

/** A gzip header with what `flags` asks for: FHCRC 2, FEXTRA 4, FNAME 8, FCOMMENT 16. */
function gzipHead(flags: number, name = "name.txt", extra = 3): Uint8Array {
  const parts = [Buffer.from([0x1f, 0x8b, 8, flags, 0, 0, 0, 0, 0, 3])];
  if (flags & 4) {
    parts.push(Buffer.from([extra & 0xff, extra >> 8]), Buffer.alloc(extra, 7));
  }

  if (flags & 8) {
    parts.push(Buffer.from(`${name}\0`));
  }

  if (flags & 16) {
    parts.push(Buffer.from("a comment\0"));
  }

  if (flags & 2) {
    parts.push(Buffer.from([1, 2]));
  }

  return Buffer.concat(parts);
}

/** What GzipHeader says of `bytes` given whole, and given a byte at a time. */
function headerEnds(bytes: Uint8Array): [whole: number, bytewise: number] {
  const whole = new GzipHeader().add(bytes);
  const header = new GzipHeader();
  let bytewise = 0;
  for (let i = 0; i < bytes.length && bytewise === 0; i++) {
    bytewise = header.add(bytes.subarray(i, i + 1));
  }

  return [whole, bytewise];
}

/**
 * `f`'s result and the bytes it copied with Uint8Array's set or searched
 * with its indexOf, the two ways GzipHeader touches its bytes in bulk: a
 * count that does not change with how busy the machine is, as its time does.
 */
function bytesTouched<T>(f: () => T): [T, number] {
  const proto = Uint8Array.prototype;
  const { set, indexOf } = proto;
  let touched = 0;
  proto.set = function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    touched += source.length;
    set.call(this, source, offset);
  };
  proto.indexOf = function (this: Uint8Array, value: number, from = 0) {
    const at = indexOf.call(this, value, from);
    touched += (at < 0 ? this.length : at + 1) - Math.max(from, 0);
    return at;
  };

  try {
    return [f(), touched];
  } finally {
    proto.set = set;
    proto.indexOf = indexOf;
  }
}

test("a gzip header is read the same whole or a byte at a time, in time linear in it", () => {
  for (const flags of [0, 2, 4, 8, 16, 2 | 4 | 8 | 16]) {
    const head = gzipHead(flags);
    // What follows the header is not part of it.
    const withData = Buffer.concat([head, Buffer.from([1, 2, 3])]);
    assert.deepEqual(headerEnds(withData), [head.length, head.length], String(flags));
  }

  assert.deepEqual(headerEnds(Buffer.from("not gzip at all")), [-1, -1]);
  assert.deepEqual(headerEnds(Buffer.from([0x1f, 0x8b, 9])), [-1, -1]);

  // Its limit, the same however it comes: a header ending at it is read, one past it is not.
  const at = gzipHead(8, "n".repeat(GZIP_HEADER_MAX - 11));
  assert.equal(at.length, GZIP_HEADER_MAX);
  assert.deepEqual(headerEnds(at), [GZIP_HEADER_MAX, GZIP_HEADER_MAX]);
  const past = gzipHead(8, "n".repeat(GZIP_HEADER_MAX - 10));
  assert.deepEqual(headerEnds(past), [-1, -1]);
  // An extra field running past it, its length alone told.
  assert.deepEqual(headerEnds(gzipHead(4, "", GZIP_HEADER_MAX - 10)), [-1, -1]);

  // A name that never ends, a byte at a time: refused once past the limit, and soon.
  const endless = Buffer.concat([
    gzipHead(8, "").subarray(0, 10),
    Buffer.alloc(GZIP_HEADER_MAX * 2, 0x6e),
  ]);
  const [ends, touched] = bytesTouched(() => headerEnds(endless));
  assert.deepEqual(ends, [-1, -1]);
  // Linear: each byte copied in, copied again as the array doubles, and
  // searched, a few times over; were the bytes so far copied or searched
  // again for each one, it would be some 2^31.
  assert.ok(touched < 8 * endless.length, `${touched} bytes touched`);

  // A header ending at the limit, its name a byte at a time, the same.
  const [atEnds, atTouched] = bytesTouched(() => headerEnds(at));
  assert.deepEqual(atEnds, [GZIP_HEADER_MAX, GZIP_HEADER_MAX]);
  assert.ok(atTouched < 8 * at.length, `${atTouched} bytes touched`);
});

test("through a proxy, each request and socket policy goes to the address judged", async () => {
  const masterPolicy = await socketServer(() =>
    xml('<allow-access-from domain="swf.test" to-ports="*"/>'),
  );
  for (const kind of ["socks5", "http"] as const) {
    policies.clear();
    policies.set("other/crossdomain.xml", xml('<allow-access-from domain="swf.test"/>'));
    let blocked = 0;
    const proxy = await testProxy(kind, {
      credentials: { username: "me", password: "pw" },
      // The proxy of a network that keeps a site from it, once `blocked` names its port.
      refuse: (_host, port) => (port === blocked ? (kind === "socks5" ? 2 : 403) : null),
    });
    const options = { proxy: parseProxy(proxy.url("me:pw")), socketPolicyPort: masterPolicy };
    try {
      const net = await playing(`${swf()}/movie.swf`, options);
      assert.equal(await outcome(ask(net, `${swf()}/data.txt`)), "swf/data.txt");
      assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");
      // Not by name: the proxy is asked for the address this machine's DNS gave, which
      // the request was judged by, its policy file fetched from the same.
      assert.deepEqual(
        [...new Set(proxy.targets)].sort(),
        [`${PUBLIC}:${otherPort}`, `${PUBLIC}:${swfPort}`].sort(),
      );
      assert.equal(await net.socketAddress("swf.test", swfPort), PUBLIC);
      assert.ok(proxy.targets.includes(`${PUBLIC}:${masterPolicy}`), kind);

      // A target the proxy refuses is a refusal saying so, as one no server took: asked of
      // a page that has no tunnel to it kept from before.
      blocked = otherPort;
      const refusing = await playing(`${swf()}/movie.swf`, options);
      assert.match(
        await outcome(ask(refusing, `${other()}/image.png`, "content")),
        kind === "socks5"
          ? /^refused: the proxy socks5:\/\/127\.0\.0\.1:\d+ refused: not allowed by its rules/
          : /^refused: the proxy http:\/\/127\.0\.0\.1:\d+ refused: HTTP 403/,
      );

      // The rules hold as without one: another origin's data needs its policy, and this
      // machine, more private, its own, whatever the proxy would reach.
      blocked = 0;
      policies.clear();
      const fresh = await playing(`${swf()}/movie.swf`, options);
      assert.match(await outcome(ask(fresh, `${other()}/data.txt`)), /refused: no policy file/);
      rebinds = 0;
      const rebound = await playing(`http://rebind.test:${swfPort}/movie.swf`, options);
      assert.match(
        await outcome(ask(rebound, `http://rebind.test:${swfPort}/data.txt`)),
        /refused: rebind\.test:\d+ is at 127\.0\.0\.1, more private than the SWF/,
      );

      // The wrong password: the proxy's failure, said, its password not.
      const wrong = network({ proxy: parseProxy(proxy.url("me:secret-word")) });
      wrong.play({ kind: "remote", url: `${swf()}/movie.swf` });
      const refused = await outcome(ask(wrong, `${swf()}/movie.swf`, "movie"));
      assert.match(refused, /^refused: the proxy \S+ refused the username and password/);
      assert.ok(!refused.includes("secret-word"), refused);
    } finally {
      await proxy.close();
    }
  }

  // A policy the proxy failed to fetch is the proxy's failure, not a site without a policy.
  policies.clear();
  const picky = await testProxy("http", {
    refuse: (_h, port) => (port === otherPort ? 407 : null),
  });
  try {
    const net = await playing(`${swf()}/movie.swf`, { proxy: parseProxy(picky.url()) });
    assert.match(
      await outcome(ask(net, `${other()}/data.txt`)),
      /^refused: the proxy \S+ asks for a username and password \(HTTP 407\)/,
    );
    // Content needs no policy: the same failure, from the request itself.
    assert.match(
      await outcome(ask(net, `${other()}/image.png`, "content")),
      /asks for a username and password/,
    );
  } finally {
    await picky.close();
  }
});

test("through a proxy, a name only the proxy resolves goes to it by name", async () => {
  const masterPolicy = await socketServer(() =>
    xml('<allow-access-from domain="*" to-ports="*"/>'),
  );
  // An onion service, whose name no one rebinds, and a host of the network behind the proxy,
  // neither of which this machine's DNS knows.
  const onion = (port: number) => `http://behind.onion:${port}`;
  const behind = (port: number) => `http://behind.test:${port}`;
  for (const kind of ["socks5", "http"] as const) {
    policies.clear();
    const proxy = await testProxy(kind, {
      hosts: { "behind.onion": PUBLIC, "behind.test": PUBLIC, "intranet.test": PUBLIC },
    });
    const options = { proxy: parseProxy(proxy.url()), socketPolicyPort: masterPolicy };
    try {
      // Played from the onion, it reads its own host and opens a socket, each tunnel by the name.
      const net = await playing(`${onion(swfPort)}/movie.swf`, options);
      assert.equal(await outcome(ask(net, `${onion(swfPort)}/data.txt`)), "swf/data.txt");
      // Its root's dot or its case makes it no other host.
      assert.equal(
        await outcome(ask(net, `http://Behind.Onion.:${swfPort}/x`, "content")),
        "swf/x",
      );
      assert.equal(await net.socketAddress("behind.onion", swfPort), "behind.onion");
      assert.deepEqual(
        [...new Set(proxy.targets)].sort(),
        [`behind.onion:${masterPolicy}`, `behind.onion:${swfPort}`].sort(),
      );
      if (kind === "socks5") {
        assert.deepEqual([...new Set(proxy.types)], ["domain"]);
      }

      // A redirect within the host the user opened is followed; one to another name the proxy
      // resolves, from a host this machine placed, goes somewhere more private.
      const redirected = network(options);
      const within = `${onion(swfPort)}/redirect?to=/movie.swf`;
      redirected.play({ kind: "remote", url: within });
      assert.equal(await outcome(ask(redirected, within, "movie")), "FWS");
      const away = `${swf()}/redirect?to=${encodeURIComponent(`${onion(otherPort)}/movie.swf`)}`;
      redirected.play({ kind: "remote", url: away });
      assert.match(
        await outcome(ask(redirected, away, "movie")),
        /^refused: a redirect to http:\/\/behind\.onion:\d+\/movie\.swf, somewhere more private$/,
      );

      // The proxy placed it, not this machine: its SWF stands for the internet, and needs the
      // word of this machine, a private network or any other name the proxy resolves.
      const placed = new RegExp(
        `^refused: 127\\.0\\.0\\.1:${otherPort} is at 127\\.0\\.0\\.1, more private`,
      );
      assert.match(
        await outcome(ask(net, `http://${LOOPBACK}:${otherPort}/x.png`, "content")),
        placed,
      );
      assert.match(
        await outcome(ask(net, `http://${LOOPBACK}:${otherPort}/x`, "send", { method: "POST" })),
        placed,
      );
      assert.match(
        await outcome(ask(net, `${inside()}/x.png`, "content")),
        /is at 127\.0\.0\.1, more private than the SWF/,
      );
      assert.match(
        await outcome(ask(net, `http://intranet.test:${otherPort}/x.png`, "content")),
        /^refused: intranet\.test:\d+ is the proxy's to resolve, .* only --ignore-policy-files=intranet\.test reaches it$/,
      );

      // Any other name the proxy resolves, the SWF's own among them, may answer otherwise for
      // each connection: reached only by naming it, never by a policy file nor the switch alone.
      proxy.targets.length = 0;
      const own = await playing(`${behind(swfPort)}/movie.swf`, options);
      assert.match(
        await outcome(ask(own, `${behind(swfPort)}/data.txt`)),
        /^refused: behind\.test:\d+ is the proxy's to resolve, anew for each connection, so no policy file vouches for it; only --ignore-policy-files=behind\.test reaches it$/,
      );
      await assert.rejects(
        own.socketAddress("behind.test", swfPort),
        /only --ignore-policy-files=behind\.test reaches it/,
      );
      policies.set("other/crossdomain.xml", xml('<allow-access-from domain="*"/>'));
      const outside = await playing(`${swf()}/movie.swf`, options);
      assert.match(
        await outcome(ask(outside, `${behind(otherPort)}/image.png`, "content")),
        /only --ignore-policy-files=behind\.test reaches it/,
      );
      const every = await playing(`${swf()}/movie.swf`, {
        ...options,
        ignorePolicy: { all: true, hosts: [] },
      });
      assert.match(
        await outcome(ask(every, `${behind(otherPort)}/image.png`, "content")),
        /only --ignore-policy-files=behind\.test reaches it/,
      );
      // Only the SWF itself went to it.
      assert.deepEqual(
        [...new Set(proxy.targets)].filter((t) => t.startsWith("behind.test:")),
        [`behind.test:${swfPort}`],
      );

      // Named, written in another case and with its root's dot, it is reached, the SWF's own
      // data and socket and another SWF's load alike.
      const ignorePolicy = policyIgnoredHosts(["--ignore-policy-files=Behind.Test."]);
      const ownNamed = await playing(`${behind(swfPort)}/movie.swf`, { ...options, ignorePolicy });
      assert.equal(await outcome(ask(ownNamed, `${behind(swfPort)}/data.txt`)), "swf/data.txt");
      assert.equal(await ownNamed.socketAddress("behind.test", swfPort), "behind.test");
      const named = await playing(`${swf()}/movie.swf`, { ...options, ignorePolicy });
      assert.equal(
        await outcome(ask(named, `${behind(otherPort)}/image.png`, "content")),
        "other/image.png",
      );
    } finally {
      await proxy.close();
    }
  }

  // Without a proxy, nothing resolves it.
  const direct = network();
  direct.play({ kind: "remote", url: `${behind(swfPort)}/movie.swf` });
  assert.match(
    await outcome(ask(direct, `${behind(swfPort)}/movie.swf`, "movie")),
    /^refused: behind\.test has no address$/,
  );
});

test("through a proxy, a name that rebinds at the proxy reaches nothing a policy granted", async () => {
  const anyone = xml('<allow-access-from domain="*" to-ports="*"/>');
  const masterPolicy = await socketServer(() => anyone);
  for (const kind of ["socks5", "http"] as const) {
    // The proxy's DNS answers the internet for the first lookups, then this machine.
    let lookups = 0;
    let rebound = false;
    const hosts = new Proxy({} as Record<string, string>, {
      get: (_hosts, name) => {
        switch (name) {
          case "rebind.proxy":
            return [PUBLIC, LOOPBACK][Math.min(lookups++, 1)];
          case "own.proxy":
            return rebound ? LOOPBACK : PUBLIC;
          default:
            return undefined;
        }
      },
    });
    policies.clear();
    policies.set("other/crossdomain.xml", anyone);
    const proxy = await testProxy(kind, { hosts });
    const options = {
      proxy: parseProxy(proxy.url()),
      socketPolicyPort: masterPolicy,
      pool: { idle: 50 },
    };
    try {
      // Another host's name, whose policy file the first lookup would serve.
      const net = await playing(`${swf()}/movie.swf`, options);
      for (let i = 0; i < 2; i++) {
        assert.match(
          await outcome(ask(net, `http://rebind.proxy:${otherPort}/data.txt`)),
          /^refused: rebind\.proxy:\d+ is the proxy's to resolve/,
        );
        await new Promise((done) => setTimeout(done, 100));
      }

      await assert.rejects(
        net.socketAddress("rebind.proxy", otherPort),
        /^Error: rebind\.proxy is the proxy's to resolve/,
      );
      // Neither the policy files nor the target were asked of the proxy.
      assert.equal(lookups, 0);
      assert.ok(!proxy.targets.some((t) => t.startsWith("rebind.proxy:")), proxy.targets.join());

      // The SWF's own host, bound to this machine once its keep-alive has gone: its own data
      // and its socket, whose policy came before, reach nothing there.
      const own = await playing(`http://own.proxy:${otherPort}/movie.swf`, options);
      rebound = true;
      await new Promise((done) => setTimeout(done, 100));
      for (const url of [
        `http://own.proxy:${otherPort}/data.txt`,
        `http://OWN.proxy.:${otherPort}/x`,
      ]) {
        assert.match(
          await outcome(ask(own, url)),
          /only --ignore-policy-files=own\.proxy reaches it/,
        );
      }

      await assert.rejects(
        own.socketAddress("own.proxy", otherPort),
        /only --ignore-policy-files=own\.proxy reaches it/,
      );
      assert.deepEqual(
        [...new Set(proxy.targets)].filter((t) => t.startsWith("own.proxy:")),
        [`own.proxy:${otherPort}`],
      );
    } finally {
      await proxy.close();
    }
  }
});

test("--ignore-policy-files names every host, or those it lists, up to an application's own arguments", () => {
  assert.equal(policyIgnoredHosts(["movie.swf", "--ignore-certificate-errors"]), null);
  assert.deepEqual(policyIgnoredHosts(["--ignore-policy-files", "movie.swf"]), {
    all: true,
    hosts: [],
  });
  // Both forms, both counted; named with nothing, no host rather than every one.
  assert.deepEqual(
    policyIgnoredHosts(["--ignore-policy-files", "--ignore-policy-files=localhost"]),
    { all: true, hosts: ["localhost"] },
  );
  assert.deepEqual(policyIgnoredHosts(["--ignore-policy-files="]), { all: false, hosts: [] });
  // An AIR application's own arguments are not the app's.
  assert.equal(policyIgnoredHosts(["app.xml", "--", "--ignore-policy-files"]), null);
  assert.equal(policyIgnoredHosts(["app.xml", "--", "--ignore-policy-files=a.test"]), null);

  // The one decision: by name wherever it is; alone, public addresses only.
  const all = { all: true, hosts: ["localhost"] };
  assert.equal(policyIgnored(all, "Other.Test", "public"), true);
  assert.equal(policyIgnored(all, "inside.test", "loopback"), false);
  assert.equal(policyIgnored(all, "router.test", "private"), false);
  assert.equal(policyIgnored(all, "LOCALHOST", "loopback"), true);
  const named = { all: false, hosts: ["::1", "192.168.1.5", "data.example"] };
  assert.equal(policyIgnored(named, "[0::1]", "loopback"), true);
  assert.equal(policyIgnored(named, "192.168.1.5", "private"), true);
  assert.equal(policyIgnored(named, "other.test", "public"), false);
  assert.equal(policyIgnored(null, "other.test", "public"), false);
  // A name's case and its root's dot change nothing, written either way round.
  assert.equal(policyIgnored(named, "Data.Example.", "private"), true);
  const dotted = policyIgnoredHosts(["--ignore-policy-files=A.Evil."]);
  assert.deepEqual(dotted, { all: false, hosts: ["a.evil"] });
  assert.equal(policyIgnored(dotted, "a.evil", "private"), true);
  assert.equal(policyIgnored(dotted, "A.EVIL.", "private"), true);
  // A host alone, or nothing: what a URL's parser would drop matches no listed host.
  for (const raw of [
    "data.example/.evil.test",
    "data.example?.evil.test",
    "data.example#.evil.test",
    "data.example\\.evil.test",
    "u@data.example",
    "data.example:80",
    "data%2eexample",
    "data.example ",
    "http://data.example",
  ]) {
    assert.equal(policyIgnored(named, raw, "loopback"), false, raw);
  }
});

test("both host switches read their entries as a URL's host, and say what they do not mean as written", () => {
  for (const [name, parse] of [
    ["--ignore-policy-files", policyIgnoredHosts],
    ["--ignore-certificate-errors", unverifiedHosts],
  ] as const) {
    const said: string[] = [];
    const list = parse(
      [
        `${name}=Data.Example, localhost,[::1],0:0:0:0:0:0:0:2,localhost.,dev.test:8443,` +
          "[::1]:8080,bücher.example,2130706433,0x7f.1,0177.0.0.2,192.168.010.5,127.1," +
          "::ffff:127.0.0.1,https://a.test,u@b.test,c.test/x,d.test?e,*,*.e.test",
        "movie.swf",
      ],
      (line) => said.push(line),
    );
    assert.deepEqual(
      list,
      {
        all: false,
        hosts: [
          "data.example",
          "localhost",
          "::1",
          "::2",
          "localhost",
          "dev.test",
          "::1",
          "xn--bcher-kva.example",
          "127.0.0.1",
          "127.0.0.1",
          "127.0.0.2",
          "192.168.8.5",
          "127.0.0.1",
          "::ffff:7f00:1",
        ],
      },
      name,
    );
    const prefix = `swf2es: ${name}: `;
    assert.deepEqual(
      said,
      [
        "0:0:0:0:0:0:0:2 is taken as ::2",
        "dev.test:8443 names a port: every port of dev.test is taken",
        "[::1]:8080 names a port: every port of ::1 is taken",
        "bücher.example is taken as xn--bcher-kva.example",
        "2130706433 is taken as 127.0.0.1",
        "0x7f.1 is taken as 127.0.0.1",
        "0177.0.0.2 is taken as 127.0.0.2",
        "192.168.010.5 is taken as 192.168.8.5",
        "127.1 is taken as 127.0.0.1",
        "::ffff:127.0.0.1 is taken as ::ffff:7f00:1",
        "https://a.test is not a host name or address, and is left out",
        "u@b.test is not a host name or address, and is left out",
        "c.test/x is not a host name or address, and is left out",
        "d.test?e is not a host name or address, and is left out",
        "* matches no host: hosts are matched exactly, without wildcards",
        "*.e.test matches no host: hosts are matched exactly, without wildcards",
      ].map((message) => prefix + message),
      name,
    );
  }
});

test("--ignore-policy-files: what it says on stderr as the app starts, from the app's own arguments", () => {
  const switches = join(import.meta.dirname, "../../apps/desktop/src/main/switches.ts");
  // As the first start says it, and a second start, which hands its SWF over, does not.
  const scratch = mkdtempSync(join(tmpdir(), "swf2es-switches-"));
  const first = join(scratch, "first.mjs");
  writeFileSync(
    first,
    `import { announcePolicySwitch } from ${JSON.stringify(pathToFileURL(switches).href)};\n` +
      "announcePolicySwitch();\n",
  );
  const run = (script: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stderr
      .split("\n")
      .filter((line) => line.includes("--ignore-policy-files"))
      .join("\n");
  };

  try {
    assert.equal(
      run(first, "--ignore-policy-files", "movie.swf"),
      "swf2es: --ignore-policy-files: every public host taken to grant the SWF what a policy " +
        "file could; an address on this machine or a private network still needs its own " +
        "policy file unless named",
    );
    assert.equal(
      run(first, "--ignore-policy-files=Data.Example,192.168.1.5", "movie.swf"),
      "swf2es: --ignore-policy-files: data.example, 192.168.1.5 taken to grant the SWF what a " +
        "policy file could; any other host still needs its own policy file",
    );
    assert.equal(
      run(first, "--ignore-policy-files", "--ignore-policy-files=localhost,*,127.1"),
      "swf2es: --ignore-policy-files: * matches no host: hosts are matched exactly, without " +
        "wildcards\n" +
        "swf2es: --ignore-policy-files: 127.1 is taken as 127.0.0.1\n" +
        "swf2es: --ignore-policy-files: every public host and localhost, 127.0.0.1 taken to " +
        "grant the SWF what a policy file could; an address on this machine or a private " +
        "network still needs its own policy file unless named",
    );
    assert.equal(run(first, "movie.swf"), "");
    assert.equal(run(first, "app.xml", "--", "--ignore-policy-files"), "");
    assert.equal(run(switches, "--ignore-policy-files=localhost,*", "movie.swf"), "");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("--ignore-policy-files: another public origin's data and headers without its policy", async () => {
  policies.clear();
  const post = {
    method: "POST",
    headers: [["X-Custom", "yes"]] as [string, string][],
    body: new TextEncoder().encode("hi"),
  };

  // Without it, refused, as before.
  let net = await playing();
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused: no policy file/);

  // With it alone: read, and said so for --log-network; a policy that names someone else
  // changes nothing, and content and sends, which ask none, are not marked.
  policies.set("other/crossdomain.xml", xml('<allow-access-from domain="someone.else"/>'));
  const everyHost = { ignorePolicy: { all: true, hosts: [] } };
  net = await playing(`${swf()}/movie.swf`, everyHost);
  const data = await ask(net, `${other()}/data.txt`);
  assert.deepEqual([text(data.bytes), data.policyIgnored], ["other/data.txt", true]);
  const content = await ask(net, `${other()}/image.png`, "content");
  assert.deepEqual([text(content.bytes), content.policyIgnored], ["other/image.png", undefined]);
  const own = await ask(net, `${swf()}/data.txt`);
  assert.deepEqual([text(own.bytes), own.policyIgnored], ["swf/data.txt", undefined]);

  // Headers no policy lists, to a data load and a send; Flash's forbidden ones still not.
  const echo = JSON.parse((await outcome(ask(net, `${other()}/echo`, "data", post))) as string);
  assert.deepEqual([echo.method, echo.headers["x-custom"], echo.body], ["POST", "yes", "hi"]);
  assert.equal(await outcome(ask(net, `${other()}/echo`, "send", post)), "status 200");
  assert.match(
    await outcome(ask(net, `${other()}/echo`, "data", { headers: [["Cookie", "a=b"]] })),
    /may not send the header Cookie/,
  );
  // Without it, the same headers are refused.
  net = await playing();
  assert.match(await outcome(ask(net, `${other()}/echo`, "send", post)), /lets it send X-Custom/);

  // A list: the hosts it names, exactly, and no other; the same site by its address is another.
  const listed = { ignorePolicy: { all: false, hosts: ["other.test"] } };
  net = await playing(`${swf()}/movie.swf`, listed);
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");
  assert.match(
    await outcome(ask(net, `http://${PUBLIC}:${otherPort}/data.txt`)),
    /refused: no policy file on http:\/\/127\.0\.0\.2:\d+ grants swf\.test/,
  );
  net = await playing(`${swf()}/movie.swf`, { ignorePolicy: { all: false, hosts: ["x.test"] } });
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused: no policy file/);

  // A local SWF with networking, which no policy but domain="*" grants, is granted too.
  net = network(everyHost);
  net.play({ kind: "local" });
  assert.equal(await outcome(ask(net, `${other()}/data.txt`)), "other/data.txt");
  net = network();
  net.play({ kind: "local" });
  assert.match(await outcome(ask(net, `${other()}/data.txt`)), /refused: .* a local SWF/);
  policies.clear();
});

test("--ignore-policy-files alone reaches no address more private than the SWF; named, it does", async () => {
  policies.clear();
  const everyHost = { ignorePolicy: { all: true, hosts: [] } };
  let net = await playing(`${swf()}/movie.swf`, everyHost);
  for (const url of [
    `${inside()}/secret`,
    `http://127.0.0.1:${insidePort}/secret`,
    `http://localhost:${insidePort}/secret`,
    `${other()}/redirect?to=${encodeURIComponent(`${inside()}/secret`)}`,
  ]) {
    assert.match(
      await outcome(ask(net, url, "content")),
      /refused: .*more private than the SWF, and no policy file there grants swf\.test \(--ignore-policy-files reaches it only by name\)/,
      url,
    );
  }

  // A local SWF stands for the internet: the same.
  net = network(everyHost);
  net.play({ kind: "local" });
  assert.match(await outcome(ask(net, `${inside()}/image.png`, "content")), /more private/);

  // Named: that host, by the name it is named by, and no other name for it.
  net = await playing(`${swf()}/movie.swf`, {
    ignorePolicy: { all: true, hosts: ["inside.test"] },
  });
  const named = await ask(net, `${inside()}/secret`);
  assert.deepEqual([text(named.bytes), named.policyIgnored], ["inside-inside/secret", true]);
  assert.match(await outcome(ask(net, `http://localhost:${insidePort}/x`)), /more private/);
  net = await playing(`${swf()}/movie.swf`, {
    ignorePolicy: { all: false, hosts: ["127.0.0.1"] },
  });
  assert.equal(
    await outcome(ask(net, `http://127.0.0.1:${insidePort}/secret`)),
    "inside-inside/secret",
  );
  assert.match(await outcome(ask(net, `${inside()}/secret`)), /more private/);
});

test("--ignore-policy-files stands in for a socket policy, public hosts alone unless named", async () => {
  const masterPort = await socketServer(() => null);
  const targetPort = await socketServer(() => null);
  const silent = createTcpServer((connection) => connection.on("error", () => {}).end());
  const loopbackPort = (await listen(silent, LOOPBACK)) as number;
  const grant = async (options: Partial<NetworkOptions>, host: string, port: number) => {
    const net = await playing(`${swf()}/movie.swf`, { socketPolicyPort: masterPort, ...options });
    try {
      return await net.socketGrant(host, port);
    } catch (error) {
      assert.ok(error instanceof Refused);
      return `refused: ${error.message}`;
    }
  };

  // No policy anywhere: refused without it, connected with it.
  assert.match(String(await grant({}, "swf.test", targetPort)), /refused: no socket policy/);
  assert.deepEqual(
    await grant({ ignorePolicy: { all: true, hosts: [] } }, "swf.test", targetPort),
    {
      address: PUBLIC,
      policyIgnored: true,
    },
  );
  assert.deepEqual(
    await grant({ ignorePolicy: { all: false, hosts: ["swf.test"] } }, "swf.test", targetPort),
    { address: PUBLIC, policyIgnored: true },
  );
  assert.match(
    String(
      await grant({ ignorePolicy: { all: false, hosts: ["other.test"] } }, "swf.test", targetPort),
    ),
    /refused: no socket policy/,
  );

  // This machine: its own policy still, unless named.
  assert.match(
    String(await grant({ ignorePolicy: { all: true, hosts: [] } }, "inside.test", loopbackPort)),
    /refused: no socket policy on inside\.test/,
  );
  assert.deepEqual(
    await grant(
      { ignorePolicy: { all: true, hosts: ["inside.test"] } },
      "inside.test",
      loopbackPort,
    ),
    { address: LOOPBACK, policyIgnored: true },
  );

  // A policy that grants it is still the policy's, not the switch's.
  const granting = await socketServer(() =>
    xml('<allow-access-from domain="swf.test" to-ports="*"/>'),
  );
  assert.deepEqual(
    await grant(
      { socketPolicyPort: granting, ignorePolicy: { all: false, hosts: [] } },
      "swf.test",
      targetPort,
    ),
    { address: PUBLIC, policyIgnored: false },
  );
});

test("--ignore-policy-files judges a socket's host as resolved, never a host it would read otherwise", async () => {
  const masterPort = await socketServer(() => null);
  const silent = createTcpServer((connection) => connection.on("error", () => {}).end());
  const loopbackPort = (await listen(silent, LOOPBACK)) as number;
  const asked: string[] = [];
  // A resolver that answers whatever it is asked: the listed name is public, anything that
  // merely contains it this machine, as a wildcard zone could make it.
  const lenient = async (host: string) => {
    asked.push(host);
    if (host === "data.example") {
      return [PUBLIC];
    }

    return host.includes("data.example") ? [LOOPBACK] : resolve(host);
  };
  const grant = async (ignorePolicy: { all: boolean; hosts: string[] }, host: string) => {
    const net = await playing(`${swf()}/movie.swf`, {
      socketPolicyPort: masterPort,
      resolve: lenient,
      ignorePolicy,
    });
    asked.length = 0;
    try {
      return await net.socketGrant(host, loopbackPort);
    } catch (error) {
      assert.ok(error instanceof Refused);
      return `refused: ${error.message}`;
    }
  };

  const listed = { all: false, hosts: ["data.example", "localhost", "127.0.0.1"] };
  for (const raw of [
    "data.example/.evil.test",
    "data.example?.evil.test",
    "data.example#.evil.test",
    "data.example\\.evil.test",
    "u@data.example",
  ]) {
    assert.match(String(await grant(listed, raw)), /refused: no socket policy/, raw);
    // Resolved as given, as before: the switch only declines to stand in for its policy.
    assert.deepEqual(asked, [raw], raw);
  }

  // A host in another form is resolved as the form a URL has, which the switch judges.
  for (const [raw, resolved] of [
    ["LOCALHOST", ["localhost"]],
    ["127.1", []],
    ["0x7f.0.0.1", []],
  ] as const) {
    assert.deepEqual(await grant(listed, raw), { address: LOOPBACK, policyIgnored: true }, raw);
    assert.deepEqual(asked, resolved, raw);
  }

  // Other spellings of the listed name are resolved as that name, never as typed: a resolver
  // that answered the typed form could send it elsewhere.
  for (const raw of [
    "data\u3002example",
    "data\uff0eexample",
    "\uff44ata.example",
    "da\u00adta.example",
    "[data.example]",
    "DATA.EXAMPLE",
  ]) {
    assert.deepEqual(await grant(listed, raw), { address: PUBLIC, policyIgnored: true }, raw);
    assert.deepEqual(asked, ["data.example"], raw);
  }

  // Alone, the switch reaches none of this machine's spellings.
  const everyHost = { all: true, hosts: [] };
  for (const raw of ["LOCALHOST", "127.1", "::ffff:127.0.0.1", "[::ffff:7f00:1]"]) {
    assert.match(String(await grant(everyHost, raw)), /refused: no socket policy/, raw);
  }
});

test("--ignore-policy-files alone follows a name whose DNS turns to this machine, request by request", async () => {
  policies.clear();
  const masterPort = await socketServer(() => null);
  const targetPort = await socketServer(() => null);
  const everyHost = { ignorePolicy: { all: true, hosts: [] }, socketPolicyPort: masterPort };
  const host = `http://rebind.test:${otherPort}`;

  // Public at first: granted. Then this machine: its own policy, which there is none of.
  rebinds = 0;
  let net = await playing(`${swf()}/movie.swf`, everyHost);
  assert.equal(await outcome(ask(net, `${host}/data.txt`)), "other/data.txt");
  assert.match(
    await outcome(ask(net, `${host}/data.txt`)),
    /refused: rebind\.test:\d+ is at 127\.0\.0\.1, more private than the SWF/,
  );
  // Nor by a redirect from a host the switch grants.
  assert.match(
    await outcome(ask(net, `${other()}/redirect?to=${encodeURIComponent(`${host}/data.txt`)}`)),
    /more private than the SWF/,
  );

  // A socket the same.
  rebinds = 0;
  net = await playing(`${swf()}/movie.swf`, everyHost);
  assert.deepEqual(await net.socketGrant("rebind.test", targetPort), {
    address: PUBLIC,
    policyIgnored: true,
  });
  await assert.rejects(net.socketGrant("rebind.test", targetPort), /no socket policy/);
});
