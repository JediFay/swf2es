import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { airTool, describeAdl } from "../../../oracle/air-tools.ts";
import { containersScript, imageRef } from "../../../oracle/containers.ts";

const root = resolve("/air-tools-test");
const cwd = join(root, "work");
const linux = { platform: "linux" as const, cwd, engine: "podman" };

test("SWF2ES_ADL and SWF2ES_AMXMLC win over the container and the SDK", () => {
  const sdk = join(root, "sdk", "bin", "adl");
  assert.deepEqual(airTool("adl", { ...linux, env: { SWF2ES_ADL: sdk } }), {
    command: sdk,
    args: [],
    image: null,
    from: "SWF2ES_ADL",
  });
  assert.equal(airTool("amxmlc", { ...linux, env: { SWF2ES_AMXMLC: sdk } }).from, "SWF2ES_AMXMLC");
});

test("a relative path is made absolute, as adl is spawned in another directory", () => {
  assert.equal(
    airTool("adl", { ...linux, env: { SWF2ES_ADL: join("sdk", "adl") } }).command,
    join(cwd, "sdk", "adl"),
  );
  // A bare name stays one, for PATH to find.
  assert.equal(airTool("adl", { ...linux, env: { SWF2ES_ADL: "adl" } }).command, "adl");
});

test("on Linux with an engine, the built-in container runs the tool", () => {
  assert.deepEqual(airTool("amxmlc", { ...linux, env: {} }), {
    command: process.execPath,
    args: [containersScript, "run", "adl", "amxmlc"],
    image: imageRef("adl"),
    from: "container",
  });
});

test("without a container, the SDK's adl on PATH", () => {
  const sdk = { command: "adl", args: [], image: null, from: "SDK on PATH" };
  assert.deepEqual(airTool("adl", { ...linux, env: {}, engine: null }), sdk);
  // An oracle that captures the host's display, and systems but Linux, never take one.
  assert.deepEqual(airTool("adl", { ...linux, env: {}, hostDisplay: true }), sdk);
  for (const platform of ["win32", "darwin"] as const) {
    assert.deepEqual(airTool("adl", { ...linux, platform, env: {} }), sdk);
  }
});

test("the adl's line says where it runs", () => {
  const container = airTool("adl", { ...linux, env: {} });
  assert.equal(describeAdl(container, {}), `adl: ${imageRef("adl")} (container, CPU)`);
  assert.equal(
    describeAdl(container, { SWF2ES_FLASH_GPU: "/dev/dri/renderD129" }),
    `adl: ${imageRef("adl")} (container, GPU /dev/dri/renderD129)`,
  );
  assert.equal(
    describeAdl({ command: "adl", args: [], image: null, from: "SDK on PATH" }, {}),
    "adl: adl (host; from SDK on PATH)",
  );
});
