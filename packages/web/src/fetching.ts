// The fetches of an element's load: the SWF itself, and what its SWFs load,
// through an AIR application's files, the embedder's fetch or the browser's.
import {
  type FetchHost,
  type FetchProgress,
  type FetchRequest,
  type FetchResult,
  responseBytes,
} from "@swf2es/player";
import { configuration } from "./config.js";
import type { Session } from "./element.js";

/**
 * The SWF at `url`, by the embedder's fetch where it gave one, and the URL a
 * redirect took it to; `progress` hears its bytes so far against their
 * total, 0 where the server gave none or more came than it said.
 */
export async function fetchMovie(
  url: string,
  signal: AbortSignal,
  progress: (loaded: number, total: number) => void,
): Promise<{ bytes: Uint8Array; url: string }> {
  let total = 0;
  let loaded = 0;
  const told: FetchProgress = {
    open(_head, declared) {
      total = declared > 0 ? declared : 0;
      progress(0, total);
    },
    data(chunk) {
      loaded += chunk.length;
      // A compressed body's length, where the browser hides its encoding, is not what comes.
      if (loaded > total) {
        total = 0;
      }

      progress(loaded, total);
    },
  };
  const fetchOf = configuration().fetch;
  if (fetchOf) {
    const result = await fetchOf(
      { url, method: "GET", headers: [], body: null, purpose: "movie" },
      signal,
      told,
    );
    if (!result.bytes) {
      throw new Error(`swf2es: ${result.status} for ${url}`);
    }

    return { bytes: result.bytes, url: result.url ?? url };
  }

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`swf2es: ${response.status} for ${url}`);
  }

  const bytes = await responseBytes(response, { status: response.status, headers: [] }, told);
  return { bytes, url: response.url || url };
}

/**
 * What a session's SWFs load by: its AIR application's files, then the
 * embedder's fetch or the browser's; `offline` (allowNetworking "none"),
 * nothing past the application's own files, which are no network.
 */
export function fetchFor(session: Session, offline: boolean): FetchHost {
  const fetchOf: FetchHost = offline
    ? () => Promise.reject(new Error("allowNetworking is none"))
    : (configuration().fetch ?? browserFetch);
  const app = session.air?.app;
  if (!app) {
    return fetchOf;
  }

  return (request, signal, progress) => {
    const local = app.fetch(request, session.air?.files);
    if (!local) {
      return fetchOf(request, signal, progress);
    }

    // A file the application does not hold, from the directory it came from: one the server
    // has none of is a file that is not there, not its error's body.
    const remote = local.bytes ? null : app.remote(request.url);
    return remote
      ? fetchOf({ ...request, url: remote, errorBody: false }, signal, progress)
      : Promise.resolve(local);
  };
}

/**
 * The host's fetch for what a SWF loads: the browser's, its status and
 * headers as they come, and its body told as it comes.
 */
async function browserFetch(
  request: FetchRequest,
  signal: AbortSignal,
  progress?: FetchProgress,
): Promise<FetchResult> {
  const response = await fetch(request.url, {
    signal,
    method: request.method,
    headers: request.headers.map(([name, value]) => [name, value]),
    body: request.body ? new Uint8Array(request.body).buffer : null,
  });
  const headers: [string, string][] = [];
  response.headers.forEach((value, name) => {
    headers.push([name, value]);
  });

  // An error's body only where it is asked for, as an AIR application's URLLoader reads it.
  const read = response.ok || (!!request.errorBody && response.status >= 400);
  const head = {
    status: response.status,
    headers,
    // Where a redirect took it: the SWF is judged and named by that.
    ...(response.redirected ? { url: response.url } : {}),
  };
  return { ...head, bytes: read ? await responseBytes(response, head, progress) : null };
}
