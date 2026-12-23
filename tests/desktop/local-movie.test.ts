// How the desktop app's page names a local SWF to its scripts
// (apps/desktop/src/renderer/local-movie.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { localSaves, servedUrl, shownUrl } from "../../apps/desktop/src/renderer/local-movie.ts";

const movie = "swf2es://file/0123456789abcdef/a%20b.swf";

test("a local SWF's URL is a file's, and any other its own", () => {
  assert.equal(shownUrl(movie), "file:///0123456789abcdef/a%20b.swf");
  assert.equal(shownUrl("swf2es://file/0123456789abcdef/x/"), "file:///0123456789abcdef/x/");
  for (const url of ["https://example.com/a.swf", "app:/a.swf", "swf2es://app/"]) {
    assert.equal(shownUrl(url), url);
  }
});

test("a file: URL of the SWF's own directory is fetched where the shell serves it, no other", () => {
  const served = (url: string) => servedUrl(new URL(url), movie);
  assert.equal(served(shownUrl(movie)), movie);
  assert.equal(
    served("file:///0123456789abcdef/x/y%C3%A4.xml?v=1"),
    "swf2es://file/0123456789abcdef/x/y%C3%A4.xml?v=1",
  );
  for (const url of [
    "file:///etc/passwd",
    "file:///C:/Windows/win.ini",
    "file:///0123456789abcdef/../etc/passwd",
    "file:///0123456789abcde/data.txt",
    "file://host/0123456789abcdef/data.txt",
    "https://example.com/0123456789abcdef/data.txt",
    movie,
  ]) {
    assert.equal(served(url), null, url);
  }
});

test("a local SWF's shared objects stay under the host its URL had", () => {
  const kept = new Map<string, Uint8Array>();
  const storage = localSaves({
    get: (key) => kept.get(key) ?? null,
    set: (key, bytes) => {
      kept.set(key, bytes);
    },
    remove: (key) => {
      kept.delete(key);
    },
  });
  const bytes = new Uint8Array([1]);
  kept.set("file/0123456789abcdef/a.swf/game", bytes);
  assert.equal(storage.get("/0123456789abcdef/a.swf/game"), bytes);
  storage.set("/0123456789abcdef/a.swf/other", bytes);
  storage.set("#localWithNet/0123456789abcdef/a.swf/game", bytes);
  storage.remove("/0123456789abcdef/a.swf/game");
  assert.deepEqual(
    [...kept.keys()],
    ["file/0123456789abcdef/a.swf/other", "#localWithNet/0123456789abcdef/a.swf/game"],
  );
});
