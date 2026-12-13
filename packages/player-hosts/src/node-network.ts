// What a SWF played in node may reach, judged as Flash Player judged it: by
// its sandbox, and by the sites' cross-domain policy files (policy.ts)
// rather than CORS, socket policies included. The desktop's network
// (apps/desktop) judges a SWF so too, with the same policy code and the
// same places for addresses (addresses.ts): a request or socket to a place
// more private than the SWF's own (this machine, a private network, a
// cloud's metadata service) needs that place's policy file, whatever it is
// for. Each host is resolved once a request, and the policy files and the
// request itself go to that one address, so a name that resolves elsewhere
// the next time reaches nothing a policy did not speak for. What this one
// leaves out is the desktop's own: no user to ask, no proxy, no cache.
import { lookup } from "node:dns/promises";
import { realpath } from "node:fs/promises";
import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { connect, isIP } from "node:net";
import { basename, dirname, join, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { type AddressClass, addressClass, badPort, RANK } from "./addresses.js";
import { DECODED, Decompressor, MAX_RESPONSE } from "./decompress.js";
import {
  allowsAccess,
  allowsHeaders,
  type NamedPolicyFile,
  namedPolicyFile,
  parsePolicy,
  type Requester,
  type SocketPolicy,
  sitePolicies,
  socketPoliciesAllow,
  type UrlPolicy,
  urlPolicyOf,
} from "./policy.js";

/**
 * Flash's sandboxes for a SWF played outside AIR: "remote" for one from
 * http or https; "localWithNetwork" or "localWithFile" for a local one, as
 * its FileAttributes' UseNetwork bit chose; "localTrusted" for a local one
 * the user trusted, which reaches files and the network with no policy.
 */
export type NodeSandboxType = "remote" | "localWithNetwork" | "localWithFile" | "localTrusted";

export interface NodeNetworkOptions {
  /** The URL of the SWF whose requests these are: an http(s) one, or a local file's file: URL. */
  swf?: string;
  /** Its sandbox: by default "remote" for an http(s) SWF, else "localWithNetwork". */
  sandboxType?: NodeSandboxType;
  /**
   * Policy files not asked for, but taken to grant whatever one could, as
   * the desktop's --ignore-policy-files: true for those of every host on
   * the internet, or those of the hosts named, wherever they are. A host
   * on this machine or a private network is reached unasked only by name.
   */
  ignorePolicyFiles?: boolean | readonly string[];
  /** The port of a socket server's master policy: 843. */
  socketPolicyPort?: number;
  /** How long a policy file may take, in ms: 10 s, and 3 s for the master socket policy. */
  policyTimeout?: number;
  masterSocketTimeout?: number;
  /** Told why each request or socket it refuses was refused, until it is closed. */
  onRefused?: (message: string) => void;
  /**
   * The most bytes of a response held, the SWF's and what it loads,
   * counted after decompressing: 128 MB by default, as the desktop app's.
   * A larger one fails, as a load that failed (an IOErrorEvent).
   */
  maxResponseBytes?: number;
  /** A host's addresses: node's resolver by default. */
  resolve?: (host: string) => Promise<string[]>;
  /** Where an address is: addresses.ts's by default; null for one never reached. */
  classify?: (address: string) => AddressClass | null;
}

/** What a request or socket may do: go to `address` (a file's path), or nowhere, and why. */
export type NodeGrant = { address: string } | { refused: string };

/** An exchange's response: its body where it was read, else null. */
export interface NodeResponse {
  status: number;
  headers: [name: string, value: string][];
  bytes: Uint8Array | null;
}

export interface NodeExchange {
  method: string;
  headers: readonly (readonly [name: string, value: string])[];
  body: Uint8Array | null;
  signal?: AbortSignal;
  /** Whether a response of this status has its body read. */
  read: (status: number) => boolean;
  /** The most bytes of a body read, counted after decompressing; past it, the exchange fails. */
  max?: number;
  /**
   * Told of the head of a response whose body is read, with the length its headers tell (0 for a
   * decoded one).
   */
  head?: (status: number, headers: [string, string][], total: number) => void;
  /** Told of each piece of a body as it comes. */
  data?: (chunk: Uint8Array) => void;
}

/** The largest policy file read, URL or socket. */
const MAX_POLICY = 1024 * 1024;
/** Security.loadPolicyFile's files kept at most. */
const MAX_NAMED = 64;
const MAX_REDIRECTS = 10;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Ask a socket server for its socket policy over `socket`, connected or
 * connecting to its `port`: <policy-file-request/> and its NUL, the answer
 * read up to its NUL or its end, `max` bytes at most. Null where none
 * came: no policy, too long an answer, or the socket failed or was
 * destroyed. The socket is destroyed once it is answered.
 */
export function readSocketPolicy(
  socket: Duplex,
  port: number,
  max = MAX_POLICY,
): Promise<SocketPolicy | null> {
  return new Promise((answer) => {
    const chunks: Uint8Array[] = [];
    let length = 0;
    let done = false;
    const finish = (policy: SocketPolicy | null) => {
      if (!done) {
        done = true;
        answer(policy);
        socket.destroy();
      }
    };
    const read = () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const policy = parsePolicy(text.split("\0")[0]);
      finish(policy && { policy, port });
    };

    socket.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length > max) {
        finish(null);
        return;
      }

      chunks.push(chunk);
      if (chunk.includes(0)) {
        read();
      }
    });
    socket.on("end", read);
    socket.on("error", () => finish(null));
    socket.on("close", () => finish(null));
    socket.write("<policy-file-request/>\0");
  });
}

/** A host as the policy files and the opt-out compare it: lower case, without brackets. */
function bare(host: string): string {
  return host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

/** Whether `path` lies under `directory`. */
function under(directory: string, path: string): boolean {
  return path.startsWith(directory.endsWith(sep) ? directory : directory + sep);
}

/** The real path of a file, links followed; null where there is none. */
async function real(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

/**
 * The SWF's real path: its directory's, links followed, where it is no file, as one given as bytes.
 */
async function realSwf(path: string): Promise<string> {
  return (await real(path)) ?? join((await real(dirname(path))) ?? dirname(path), basename(path));
}

class Refused extends Error {}

/**
 * The judge of one SWF's requests and sockets in node, what its policy
 * files said, each asked once, and its exchanges with the network.
 * nodeSocketHost and nodeFetchHost consult it; Security.loadPolicyFile's
 * files go to loadPolicyFile. close() ends whatever it has under way.
 */
export class NodeNetwork {
  readonly sandboxType: NodeSandboxType;
  /** Who asks: a remote SWF by its host and scheme, a local one as nobody's. */
  requester: Requester;
  /** The SWF's own URL, or null where none was given. */
  swf: URL | null;
  /**
   * How private the SWF's own place is: its address's, once loadSwf has
   * fetched it; the internet's for a local SWF, and for a remote one whose
   * fetch was not judged here, never more private than that.
   */
  private originRank: number = RANK.public;
  private readonly ignore: boolean | ReadonlySet<string>;
  private readonly socketPolicyPort: number;
  private readonly policyTimeout: number;
  private readonly masterSocketTimeout: number;
  private readonly onRefused: (message: string) => void;
  private readonly resolveHost: (host: string) => Promise<string[]>;
  private readonly classify: (address: string) => AddressClass | null;
  private readonly urlPolicies = new Map<string, Promise<UrlPolicy | null>>();
  private readonly socketPolicies = new Map<string, Promise<SocketPolicy | null>>();
  private readonly named: NamedPolicyFile[] = [];
  private readonly lifetime = new AbortController();
  /** The most bytes of a response held (maxResponseBytes). */
  readonly maxResponseBytes: number;
  /**
   * Kept-alive connections, an agent for each address and scheme, so that a
   * request never goes over a connection made to another address of its name.
   */
  private readonly agents = new Map<string, HttpAgent>();

  constructor(options: NodeNetworkOptions = {}) {
    this.swf = options.swf ? new URL(options.swf) : null;
    const remote = this.swf?.protocol === "http:" || this.swf?.protocol === "https:";
    this.sandboxType = options.sandboxType ?? (remote ? "remote" : "localWithNetwork");
    this.requester = this.requesterOf(this.swf);
    const ignore = options.ignorePolicyFiles ?? false;
    this.ignore = typeof ignore === "boolean" ? ignore : new Set(ignore.map(bare));
    this.socketPolicyPort = options.socketPolicyPort ?? 843;
    this.policyTimeout = options.policyTimeout ?? 10_000;
    this.masterSocketTimeout = options.masterSocketTimeout ?? 3_000;
    this.onRefused = options.onRefused ?? (() => {});
    this.resolveHost =
      options.resolve ??
      (async (host) =>
        (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address));
    this.classify = options.classify ?? addressClass;
    this.maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE;
  }

  /** Whether close() was called. */
  get closed(): boolean {
    return this.lifetime.signal.aborted;
  }

  /** End what it has under way, policy files and exchanges, and tell no more refusals. */
  close(): void {
    this.lifetime.abort();
    for (const agent of this.agents.values()) {
      agent.destroy();
    }

    this.agents.clear();
  }

  /**
   * A policy file Security.loadPolicyFile named, resolved: asked for only when a request needs it.
   */
  loadPolicyFile(text: string): void {
    const named = namedPolicyFile(text);
    if (named && this.named.length < MAX_NAMED) {
      this.named.push(named);
    }
  }

  /**
   * The remote SWF at `url`, fetched with its redirects, none to a place
   * more private than the first; from then on its URL, after them, is the
   * SWF's, and its address's place the SWF's own.
   */
  async loadSwf(url: URL): Promise<{ bytes: Uint8Array; url: URL }> {
    let first: number | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (badPort(port)) {
        throw new Error(`swf2es: port ${port} is not for HTTP`);
      }

      let pinned: Awaited<ReturnType<NodeNetwork["pin"]>>;
      try {
        pinned = await this.pin(url.hostname);
      } catch (error) {
        throw new Error(`swf2es: ${(error as Error).message}`);
      }

      first ??= pinned.rank;
      if (pinned.rank > first) {
        throw new Error(`swf2es: a redirect to ${url.href}, somewhere more private`);
      }

      const response = await this.exchange(url, pinned.address, {
        method: "GET",
        headers: [],
        body: null,
        read: (status) => status >= 200 && status < 300,
        max: this.maxResponseBytes,
      });
      const next = redirectOf(url, response);
      if (next) {
        url = next;
        continue;
      }

      if (!response.bytes) {
        throw new Error(`swf2es: ${response.status} from ${url.href}`);
      }

      this.swf = url;
      this.requester = this.requesterOf(url);
      this.originRank = pinned.rank;
      return { bytes: response.bytes, url };
    }

    throw new Error("swf2es: too many redirects");
  }

  /** Whether `host`'s policy files are taken as granting, unasked, at a place of `place`. */
  private policyIgnored(host: string, place: AddressClass): boolean {
    return typeof this.ignore === "boolean"
      ? this.ignore && place === "public"
      : this.ignore.has(bare(host));
  }

  /**
   * Where a socket to `host` goes with nothing to ask, at once: anywhere
   * from local-trusted, by its name; an address whose policy files are
   * ignored, as given; null where it must be judged (allowSocket).
   */
  socketAtOnce(host: string): string | null {
    if (this.closed) {
      return null;
    }

    if (this.sandboxType === "localTrusted") {
      return host;
    }

    const name = bare(host);
    const place = isIP(name) ? this.classify(name) : null;
    return this.sandboxType !== "localWithFile" && place && this.policyIgnored(name, place)
      ? name
      : null;
  }

  /**
   * Where the SWF's socket to `host`:`port` connects, or why it may not:
   * never from local-with-filesystem; anywhere, by name, from
   * local-trusted; else to the one address `host` resolved to, once the
   * socket policy there grants it, as since Flash Player 9.0.124, the
   * SWF's own server's included.
   */
  allowSocket(host: string, port: number): Promise<NodeGrant> {
    return this.told(`no socket to ${host}:${port}`, () => this.judgeSocket(host, port));
  }

  private async judgeSocket(host: string, port: number): Promise<string> {
    switch (this.sandboxType) {
      case "localWithFile":
        throw new Refused("a local-with-filesystem SWF has no network");
      case "localTrusted":
        return host;
    }

    const target = await this.pin(host);
    if (this.policyIgnored(host, target.place)) {
      return target.address;
    }

    const name = bare(host);
    const named = this.named.flatMap((n) => (n.kind === "socket" && n.host === name ? n.port : []));
    const allowed = await socketPoliciesAllow(
      this.requester,
      port,
      [...named, port],
      this.socketPolicyPort,
      (at, master) => this.socketPolicy(target.address, at, master),
    );
    if (!allowed) {
      const at = isIP(bare(host)) ? "" : ` (${target.address})`;
      throw new Refused(`no socket policy on ${host}${at} grants ${this.describe()}`);
    }

    return target.address;
  }

  /**
   * Where the SWF's request to `url` for `purpose`, with headers named
   * `headers`, goes, or why it may not; a file's grant is its real path. A
   * local-with-filesystem SWF reads the files in its own directory and
   * below, links followed, and reaches no network; a local-with-network one
   * reaches the network and no file but itself; a remote one no file at
   * all; a local-trusted one anything. On the network, a place more private
   * than the SWF's needs its policy files to grant the SWF whatever the
   * request is for, and reading another origin's data, or sending it
   * headers of the SWF's own, needs that origin's.
   */
  allowRequest(url: URL, purpose: string, headers: readonly string[]): Promise<NodeGrant> {
    return this.told(`no load of ${url.href.slice(0, 2048)}`, () =>
      this.judgeRequest(url, purpose, headers),
    );
  }

  private async judgeRequest(
    url: URL,
    purpose: string,
    headers: readonly string[],
  ): Promise<string> {
    if (url.protocol === "file:") {
      return this.judgeFile(url);
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Refused(`no ${url.protocol} URL is loaded`);
    }

    if (this.sandboxType === "localWithFile") {
      throw new Refused("a local-with-filesystem SWF has no network");
    }

    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (badPort(port)) {
      throw new Refused(`port ${port} is not for HTTP`);
    }

    const target = await this.pin(url.hostname);
    if (this.sandboxType === "localTrusted") {
      return target.address;
    }

    const same = this.sandboxType === "remote" && this.swf?.origin === url.origin;
    const morePrivate = target.rank > this.originRank;
    const custom = headers.filter((n) => n.toLowerCase() !== "content-type");
    const needsAccess = morePrivate || (!same && purpose === "data");
    const needsHeaders = !same && custom.length > 0;
    if ((!needsAccess && !needsHeaders) || this.policyIgnored(url.hostname, target.place)) {
      return target.address;
    }

    const named = this.named.flatMap((n) => (n.kind === "url" ? n.url : []));
    const policies = await sitePolicies(url, named, (policyUrl) =>
      this.urlPolicy(policyUrl, target.address),
    );
    if (needsAccess && !allowsAccess(policies, this.requester, url)) {
      throw new Refused(
        morePrivate
          ? `${url.host} is at ${target.address}, more private than the SWF, and no policy ` +
              `file there grants ${this.describe()}`
          : `no policy file on ${url.origin} grants ${this.describe()}`,
      );
    }

    if (needsHeaders && !allowsHeaders(policies, this.requester, url, custom)) {
      throw new Refused(`no policy file on ${url.origin} lets it send ${custom.join(", ")}`);
    }

    return target.address;
  }

  private async judgeFile(url: URL): Promise<string> {
    const path = fileURLToPath(url);
    switch (this.sandboxType) {
      case "localTrusted":
        return path;
      case "remote":
        throw new Refused("a remote SWF reads no local file");
    }

    // By their real paths, as the desktop's sandbox: a link beside the SWF reaches no further.
    const swf = this.swf?.protocol === "file:" ? await realSwf(fileURLToPath(this.swf)) : null;
    const target = await real(path);
    if (target !== null && target === swf) {
      return target;
    }

    if (this.sandboxType === "localWithNetwork") {
      throw new Refused("a local-with-network SWF reads no local file but itself");
    }

    if (target === null || swf === null || !under(dirname(swf), target)) {
      throw new Refused("a local-with-filesystem SWF reads only the files beside it and below");
    }

    return target;
  }

  /** `judge`'s grant, or its refusal, told to onRefused prefixed with `what` until closed. */
  private async told(what: string, judge: () => Promise<string>): Promise<NodeGrant> {
    try {
      if (this.closed) {
        throw new Refused("the player has stopped");
      }

      return { address: await judge() };
    } catch (error) {
      const refused = error instanceof Error ? error.message : String(error);
      if (!this.closed) {
        this.onRefused(`${what}: ${refused}`);
      }

      return { refused };
    }
  }

  private describe(): string {
    return this.requester.host === null ? 'a local SWF (domain="*")' : this.requester.host;
  }

  private requesterOf(url: URL | null): Requester {
    return this.sandboxType === "remote" && url
      ? { host: bare(url.hostname), scheme: url.protocol.slice(0, -1) }
      : { host: null, scheme: null };
  }

  /** `host` resolved once, to the first address it has, and that address's place. */
  private async pin(host: string): Promise<{ address: string; place: AddressClass; rank: number }> {
    const name = bare(host);
    let address = name;
    if (!isIP(name)) {
      let addresses: string[];
      try {
        addresses = await this.resolveHost(name);
      } catch {
        throw new Refused(`${name} has no address`);
      }

      if (addresses.length === 0) {
        throw new Refused(`${name} has no address`);
      }

      address = addresses[0];
    }

    const place = this.classify(address);
    if (place === null) {
      throw new Refused(`${name} is at ${address}, which no request reaches`);
    }

    return { address, place, rank: RANK[place] };
  }

  /**
   * A URL policy file fetched from `address`, asked for once; null where there is none, or it
   * failed.
   */
  private urlPolicy(url: URL, address: string): Promise<UrlPolicy | null> {
    const key = `${url.href}|${address}`;
    let policy = this.urlPolicies.get(key);
    if (!policy) {
      policy = this.exchange(url, address, {
        method: "GET",
        headers: [],
        body: null,
        read: (status) => status === 200,
        max: MAX_POLICY,
        signal: AbortSignal.timeout(this.policyTimeout),
      }).then(
        // Redirects are not followed: a policy file is where it was asked for.
        (response) => urlPolicyOf(url, response.status, response.headers, response.bytes),
        () => null,
      );
      this.urlPolicies.set(key, policy);
    }

    return policy;
  }

  /** The socket policy on `address`:`port`, asked for once; null where none came in time. */
  private socketPolicy(
    address: string,
    port: number,
    master: boolean,
  ): Promise<SocketPolicy | null> {
    if (this.closed) {
      return Promise.resolve(null);
    }

    const key = `${address}|${port}`;
    let policy = this.socketPolicies.get(key);
    if (!policy) {
      const socket = connect({ host: address, port });
      const end = () => socket.destroy();
      const timer = setTimeout(end, master ? this.masterSocketTimeout : this.policyTimeout);
      // Nothing waits on it once the player has stopped: it keeps no process alive.
      timer.unref();
      this.lifetime.signal.addEventListener("abort", end, { once: true });
      policy = readSocketPolicy(socket, port).finally(() => {
        clearTimeout(timer);
        this.lifetime.signal.removeEventListener("abort", end);
      });
      this.socketPolicies.set(key, policy);
    }

    return policy;
  }

  /**
   * One HTTP exchange with `url`'s server at `address`, the address the
   * request was judged at: the name goes in the Host header and TLS's SNI,
   * and is what the certificate is checked against. A building block below
   * the judging: it judges nothing itself, so call it only with an address
   * allowRequest granted (or loadSwf's). Redirects are the caller's; a body
   * a server compressed comes decoded, as a browser takes it, without its
   * Content-Encoding and Content-Length. Aborted by `init.signal` or by
   * close().
   */
  exchange(url: URL, address: string, init: NodeExchange): Promise<NodeResponse> {
    const signal = init.signal
      ? AbortSignal.any([init.signal, this.lifetime.signal])
      : this.lifetime.signal;
    return new Promise<NodeResponse>((resolve, reject) => {
      const https = url.protocol === "https:";
      const family = isIP(address);
      const headers: Record<string, string> = {
        Accept: "*/*",
        "Accept-Encoding": "gzip, deflate, br",
      };
      for (const [name, value] of init.headers) {
        headers[name] = value;
      }

      const key = `${url.protocol}${address}`;
      let agent = this.agents.get(key);
      if (!agent) {
        agent = https ? new HttpsAgent({ keepAlive: true }) : new HttpAgent({ keepAlive: true });
        this.agents.set(key, agent);
      }

      const request = (https ? httpsRequest : httpRequest)({
        agent,
        protocol: url.protocol,
        hostname: bare(url.hostname),
        port: url.port || (https ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: init.method,
        headers,
        signal,
        // The judged address, whatever the name resolves to now.
        lookup: (_host, options, done) => {
          if ((options as { all?: boolean }).all) {
            (done as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
              { address, family },
            ]);
          } else {
            done(null, address, family);
          }
        },
      });
      request.on("error", reject);
      request.on("response", (response: IncomingMessage) => {
        const status = response.statusCode ?? 0;
        const raw = response.rawHeaders;
        const pairs: [string, string][] = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
          pairs.push([raw[i].toLowerCase(), raw[i + 1]]);
        }

        if (REDIRECTS.has(status) || !init.read(status)) {
          response.resume();
          resolve({ status, headers: pairs, bytes: null });
          return;
        }

        // No body to decode in these, whatever their headers say.
        const coding = String(response.headers["content-encoding"] ?? "")
          .trim()
          .toLowerCase();
        const coded =
          DECODED.has(coding) && init.method !== "HEAD" && status !== 204 && status !== 304;
        const headers = coded
          ? pairs.filter(([name]) => name !== "content-encoding" && name !== "content-length")
          : pairs;
        const told = coded ? 0 : Number(response.headers["content-length"] ?? 0) || 0;
        init.head?.(status, headers, told);

        const chunks: Buffer[] = [];
        let length = 0;
        let settled = false;
        let decompressor: Decompressor | null = null;
        const fail = (error: Error) => {
          if (!settled) {
            settled = true;
            decompressor?.destroy();
            response.destroy();
            reject(error);
          }
        };
        const take = (chunk: Buffer) => {
          if (settled) {
            return;
          }

          length += chunk.length;
          if (init.max !== undefined && length > init.max) {
            fail(new Error(`its response is larger than ${init.max} bytes`));
            return;
          }

          chunks.push(chunk);
          init.data?.(chunk);
        };
        const finish = () => {
          if (settled) {
            return;
          }

          settled = true;
          const bytes = Buffer.concat(chunks);
          resolve({
            status,
            headers,
            bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          });
        };

        if (coded) {
          const inflate = new Decompressor(coding, take, finish, () =>
            fail(new Error("its response does not decompress")),
          );
          decompressor = inflate;
          inflate.onDrain = () => response.resume();
          response.on("data", (chunk: Buffer) => {
            if (!inflate.write(chunk)) {
              response.pause();
            }
          });
          response.on("end", () => inflate.end());
        } else {
          response.on("data", take);
          response.on("end", finish);
        }

        response.on("error", fail);
        // A connection that closes before the body's end, without an error of its own.
        response.on("close", () => {
          if (!response.complete) {
            fail(new Error("its response ended early"));
          }
        });
      });
      request.end(init.body ?? undefined);
    });
  }
}

/**
 * Where a redirect goes, if `response` is one; a redirect elsewhere than http or https is refused.
 */
export function redirectOf(url: URL, response: NodeResponse): URL | null {
  if (!REDIRECTS.has(response.status)) {
    return null;
  }

  const location = response.headers.find(([name]) => name === "location")?.[1];
  if (location === undefined) {
    return null;
  }

  const next = new URL(location, url);
  if (next.protocol !== "http:" && next.protocol !== "https:") {
    throw new Error(`swf2es: a redirect to ${next.protocol} is not followed`);
  }

  return next;
}
