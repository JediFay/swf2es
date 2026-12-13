import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  baseOf,
  type FileProbe,
  imageRef,
  mountsFor,
  pathsIn,
  type RunSpec,
  runArgs,
} from "../../../oracle/containers.ts";

test("an image's tag follows its sources, its base's and common/'s, and nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "swf2es-containers-"));
  const write = (file: string, text: string) => {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  try {
    write("wine/Containerfile", "FROM debian\n");
    write("adl/Containerfile", "ARG BASE=localhost/swf2es-flash-wine\nFROM base\n");
    write("adl/warmup/Warmup.as", "package {}\n");
    write("fp32/Containerfile", "ARG BASE=localhost/swf2es-flash-wine\nFROM base\n");
    write("common/entrypoint.sh", "echo\n");
    assert.equal(baseOf("adl", dir), "wine");
    assert.equal(baseOf("wine", dir), null);

    const adl = imageRef("adl", dir);
    assert.match(adl, /^localhost\/swf2es-flash-adl:[0-9a-f]{12}$/);
    // sha256sum's listing of the sorted files, hashed again, as the shell wrappers had it.
    assert.equal(imageRef("wine", dir), "localhost/swf2es-flash-wine:b46e7f6aaef1");

    write("fp32/Containerfile", "ARG BASE=localhost/swf2es-flash-wine\nFROM base\nRUN true\n");
    assert.equal(imageRef("adl", dir), adl);
    for (const file of ["adl/warmup/Warmup.as", "wine/Containerfile", "common/entrypoint.sh"]) {
      const before = imageRef("adl", dir);
      write(file, "changed\n");
      assert.notEqual(imageRef("adl", dir), before, file);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("absolute paths are found in arguments, and after = in a comma-separated list", () => {
  assert.deepEqual(
    pathsIn(["-output", "/a/App.swf", "rel.as", "-source-path=/b,c,/d", "x=/e", "--", "/f"]),
    ["/a/App.swf", "/b", "/d", "/f"],
  );
});

test("a run mounts the current directory and each path's nearest directory, once", () => {
  const dirs = new Set(["/", "/home", "/home/u", "/home/u/work", "/home/u/out", "/srv", "/tmp"]);
  const files = new Set(["/etc/hosts", "/home/u/work/a.as"]);
  const probe: FileProbe = {
    isDirectory: (path) => dirs.has(path),
    exists: (path) => dirs.has(path) || files.has(path),
  };
  assert.deepEqual(
    mountsFor(
      "/home/u/work",
      [
        "/home/u/work/a.as",
        "/home/u/out/new/App.swf",
        "/home/u/out/b.swf",
        "/srv",
        "/etc/hosts",
        "/usr/share/x",
        "/dev/null",
      ],
      probe,
    ),
    {
      work: "/home/u/work",
      volumes: [
        "/home/u/work:/home/u/work",
        "/home/u/out:/home/u/out",
        "/srv:/srv",
        "/etc/hosts:/etc/hosts",
      ],
    },
  );
  // A current directory the container keeps for itself is mounted at /work.
  assert.deepEqual(mountsFor("/tmp", [], probe), { work: "/work", volumes: ["/tmp:/work"] });
});

test("a run's engine arguments", () => {
  const spec: RunSpec = {
    ref: "localhost/swf2es-flash-adl:0123456789ab",
    tool: "adl",
    args: ["app.xml", "."],
    mounts: { work: "/w", volumes: ["/w:/w"] },
    env: { SWF2ES_FLASH_TIMEOUT: "5" },
    timezone: "Europe/Helsinki",
    selinux: true,
    hostUser: null,
    gpu: null,
    watchStdin: true,
    tty: false,
  };
  assert.deepEqual(runArgs(spec), [
    "run",
    "--rm",
    "--network",
    "host",
    "-e",
    "TZ=Europe/Helsinki",
    "-v",
    "/w:/w",
    "-w",
    "/w",
    "--security-opt",
    "label=disable",
    "-e",
    "SWF2ES_FLASH_TIMEOUT=5",
    "-i",
    "-e",
    "SWF2ES_FLASH_STDIN_WATCH=1",
    "localhost/swf2es-flash-adl:0123456789ab",
    "adl",
    "app.xml",
    ".",
  ]);
  const rootful = runArgs({
    ...spec,
    selinux: false,
    env: {},
    hostUser: { uid: 1000, gid: 1001 },
    gpu: "/dev/dri/renderD129",
  });
  assert.ok(!rootful.includes("label=disable"));
  assert.ok(rootful.join(" ").includes("-e HOST_UID=1000 -e HOST_GID=1001"));
  assert.ok(
    rootful
      .join(" ")
      .includes("--device /dev/dri/renderD129 -e SWF2ES_FLASH_GPU=/dev/dri/renderD129"),
  );
});
