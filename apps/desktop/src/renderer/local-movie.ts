// A local SWF's URL as its scripts see it. The shell serves the SWF's files
// at swf2es://file/<token>/, the token standing for its directory
// (main/sandbox.ts); Flash gave a local SWF a file: URL, and a SWF locked to
// its own site plays from a local file only where its URL begins "file://".
// So the page plays it as file:///<token>/, and turns what it asks for there
// back. The path is the token's still, never the directory's own, which
// Flash told the SWF, and any SWF it loaded from the network.
import type { SharedObjectStorage } from "@swf2es/player";

const SERVED = "swf2es://file/";
const SHOWN = "file:///";

/** `url` as scripts see it: a file: URL for one of the SWF's own files, any other as it is. */
export function shownUrl(url: string): string {
  return url.startsWith(SERVED) ? SHOWN + url.slice(SERVED.length) : url;
}

/**
 * Where the shell serves the file a script's `url` names, in the directory
 * the SWF served at `movie` came from or below it; null for any other URL,
 * a file: one of a real path among them. The shell judges it as ever.
 */
export function servedUrl(url: URL, movie: string): string | null {
  if (url.protocol !== "file:" || url.host !== "") {
    return null;
  }

  const served = `${SERVED}${url.pathname.slice(1)}${url.search}`;
  return served.startsWith(new URL(".", movie).href) ? served : null;
}

/**
 * `storage`, with a local SWF's shared objects where swf2es 0.1.65 and
 * earlier kept them: a key begins with the URL's host, which was "file" and
 * is none in a file: URL.
 */
export function localSaves(storage: SharedObjectStorage): SharedObjectStorage {
  const kept = (key: string) => (key.startsWith("/") ? `file${key}` : key);
  return {
    get: (key) => storage.get(kept(key)),
    set: (key, bytes) => storage.set(kept(key), bytes),
    remove: (key) => storage.remove(kept(key)),
  };
}
