import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileProbe } from "../../../oracle/containers.ts";
import { parseProjectorArgs } from "../../../oracle/projector.ts";

const dirs = new Set(["/", "/out", "/tmp", "/var", "/var/tmp"]);
const probe: FileProbe = {
  isDirectory: (path) => dirs.has(path),
  exists: (path) => dirs.has(path),
};

test("a projector's command line", () => {
  assert.deepEqual(
    parseProjectorArgs(
      [
        "fp32-debug",
        "movie.swf",
        "--timeout",
        "10",
        "--capture",
        "2:a.png",
        "--capture",
        "5.5:/out/b.png",
        "--vnc",
        "5901",
        "--",
        "--odd",
      ],
      probe,
    ),
    {
      image: "fp32",
      tool: "debug",
      args: ["movie.swf", "--odd"],
      env: {
        SWF2ES_FLASH_TIMEOUT: "10",
        SWF2ES_FLASH_CAPTURE: "2:a.png,5.5:/out/b.png",
        SWF2ES_FLASH_VNC: "5901",
      },
      paths: ["/out/b.png"],
    },
  );
  assert.equal(parseProjectorArgs(["fp11", "m.swf"]).tool, "release");
  assert.throws(() => parseProjectorArgs(["fp10", "m.swf"]), /usage/);
  assert.throws(() => parseProjectorArgs(["fp32"]), /usage/);
  assert.throws(() => parseProjectorArgs(["fp32", "m.swf", "--timeout", "soon"]), /--timeout/);
});

test("a capture the container would keep in its own directories is refused", () => {
  for (const file of ["/tmp/x.png", "/var/tmp/new/x.png", "/usr/x.png"]) {
    assert.throws(
      () => parseProjectorArgs(["fp32", "m.swf", "--capture", `1:${file}`], probe),
      /the container's own/,
      file,
    );
  }
  // Relative to the current directory, which is mounted wherever it is.
  assert.equal(
    parseProjectorArgs(["fp32", "m.swf", "--capture", "1:x.png"], probe).paths.length,
    0,
  );
});
