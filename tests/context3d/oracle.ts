// Optional AIR reference, separate from the CPU display-list oracle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describeAdl, readyAirTool } from "../../oracle/air-tools.ts";
import { fixtureSource } from "./fixtures.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const adl = readyAirTool("adl");
const amxmlc = readyAirTool("amxmlc");
console.error(`context3d oracle: ${describeAdl(adl)}`);
// On the CPU some probes differ from the references, which a GPU drew.
if (adl.image && !process.env.SWF2ES_FLASH_GPU) {
  console.error(
    "context3d oracle: Stage3D on the CPU; SWF2ES_FLASH_GPU=/dev/dri/renderD<n> draws on a GPU",
  );
}

const fixture =
  [
    "ContextRequests",
    "ContextStartup",
    "Profiles",
    "AGALProfiles",
    "AGALStandard",
    "BranchTextures",
    "TextureFormats",
    "MultipleTargets",
    "AGALValidation",
    "ByteBudgets",
    "ResourceObjects",
    "ResourceLimits",
    "IgnoreResourceLimits",
    "FrameValidation",
    "FrameValidationFlat",
    "Reconfigure",
    "BackBuffer",
    "BackBufferLegacy",
    "BestResolution",
    "ContextArguments",
    "Comparisons",
    "RenderTargets",
    "CubeTargets",
    "CubeBitmapUploads",
    "CubeTextures",
    "TemporaryMatrices",
    "IndirectConstants",
    "Multisampling",
    "TargetMultisampling",
    "Mipmaps",
    "BitmapUploads",
    "SamplerStates",
    "LodBias",
    "RectangleTextures",
    "Scissor",
    "ShaderMath",
    "ScalarMath",
    "PowerSigns",
    "Blending",
    "ColorMask",
    "Stencil",
    "BufferBytes",
    "TextureBytes",
    "AtfTextures",
    "AtfLegacy",
    "VertexFormats",
    "Depth",
    "Texturing",
    "Arithmetic",
    "Readback",
    "Lifecycle",
  ].find((name) =>
    process.argv.includes(`--${name === "ShaderMath" ? "shader-math" : name.toLowerCase()}`),
  ) ?? "Triangle";
const triangle = fixture === "Triangle";
const prefix = fixture === "Lifecycle" ? "life" : fixture.toLowerCase();
const out = `${here}out/oracle-${fixture}/`;
mkdirSync(out, { recursive: true });
// SWF2ES_ORACLE_VERBOSE=1 has fixtures that know it trace AIR's messages too, into trace.log.
writeFileSync(
  `${out}${fixture}.as`,
  process.env.SWF2ES_ORACLE_VERBOSE === "1"
    ? fixtureSource(fixture).replace("VERBOSE:Boolean = false", "VERBOSE:Boolean = true")
    : fixtureSource(fixture),
);
writeFileSync(
  `${out}Reference.as`,
  `package {
  import flash.desktop.NativeApplication;
  import flash.utils.setTimeout;
  public class Reference extends ${fixture} {
    public function Reference() {
      super();
      stage.nativeWindow.activate();
      setTimeout(function():void {
        try {
          ${!triangle ? 'if (!complete) { throw new Error("Fixture did not complete"); }' : "closeContext();"}
          NativeApplication.nativeApplication.exit(0);
        } catch (error:Error) {
          trace("reference-error", error);
          NativeApplication.nativeApplication.exit(1);
        }
      }, ${
        // A context each profile, made a frame or more apart under Wine.
        fixture === "Profiles" || fixture === "AGALProfiles"
          ? 90000
          : fixture.startsWith("BackBuffer")
            ? 20000
            : ["AGALStandard", "BranchTextures", "TextureFormats", "MultipleTargets"].includes(
                  fixture,
                )
              ? 6000
              : 2000
      });
    }
  }
}`,
);
const compiled = spawnSync(
  amxmlc.command,
  [
    ...amxmlc.args,
    "-compiler.float=false",
    "-omit-trace-statements=false",
    // AtfLegacy is old content, which AIR serves as Flash Player 11.0 did.
    ...(fixture === "AtfLegacy" ? ["-swf-version=13"] : []),
    // The user's content of Flash Player 11.2, whose size errors are #3669.
    ...(fixture === "BackBufferLegacy" ? ["-swf-version=15"] : []),
    `-source-path=${out},${here}`,
    "-output",
    `${out}Reference.swf`,
    `${out}Reference.as`,
  ],
  { encoding: "utf8", timeout: 60_000 },
);
assert.equal(compiled.status, 0, compiled.error?.message ?? compiled.stdout + compiled.stderr);
writeFileSync(
  `${out}app.xml`,
  `<application xmlns="http://ns.adobe.com/air/application/51.3">
  <id>swf2es.context3d.reference</id><versionNumber>1.0.0</versionNumber><filename>Reference</filename>
  <initialWindow><content>Reference.swf</content><visible>true</visible>
    <width>96</width><height>96</height><renderMode>direct</renderMode>${
      // AIR on Windows draws at the screen's pixels with it: run under Wine at 192 DPI (README).
      fixture === "BestResolution"
        ? "<requestedDisplayResolution>high</requestedDisplayResolution>"
        : ""
    }<depthAndStencil>${fixture === "Stencil" || fixture === "ContextArguments" || fixture === "AGALStandard" || fixture === "MultipleTargets" || fixture === "ColorMask" || fixture === "Depth" || fixture === "Multisampling" || fixture === "TargetMultisampling" || fixture === "RenderTargets" || fixture === "CubeTargets" || fixture === "Reconfigure" || fixture === "FrameValidation" || fixture.startsWith("BackBuffer")}</depthAndStencil>
  </initialWindow>
  <supportedProfiles>extendedDesktop</supportedProfiles>
  <diagnostics><traceToConsole>true</traceToConsole></diagnostics>
</application>`,
);
const run = spawnSync(adl.command, [...adl.args, "app.xml", "."], {
  cwd: out,
  encoding: "utf8",
  // AIR draws large back buffers on the CPU under Wine, slowly.
  timeout:
    fixture.startsWith("BackBuffer") || fixture === "Profiles" || fixture === "AGALProfiles"
      ? 150_000
      : 30_000,
});
writeFileSync(`${out}trace.log`, run.stdout + run.stderr);
assert.equal(run.status, 0, run.error?.message ?? run.stdout + run.stderr);
const lines = (run.stdout + run.stderr)
  .replaceAll("\r", "")
  .split("\n")
  .filter((line) =>
    triangle
      ? /^(request|request-returned|created|clear|triangle|outside|upper-left|lower-left|presented|next-clear|complete|disposed|context-error|reference-error)( |$)/.test(
          line,
        )
      : line.startsWith(`${prefix} `),
  );
if (triangle) {
  assert.equal(lines.length, 12, JSON.stringify(lines));
  assert.equal(lines.at(-1), "disposed");
} else {
  assert.equal(
    lines.at(-1),
    fixture === "Lifecycle" ? "life complete 3" : `${prefix} complete`,
    JSON.stringify(lines),
  );
}
const path = `${here}${triangle ? "" : `${fixture.toLowerCase()}-`}reference.json`;
if (fixture === "Comparisons") {
  // Self-checking: do not bless a driver's incorrect shader results as a reference.
  assert.deepEqual(lines, ["comparisons checks 1452", "comparisons complete"]);
} else if (process.argv.includes("--update")) {
  writeFileSync(path, `${JSON.stringify(lines, null, 2)}\n`);
} else {
  assert.deepEqual(lines, JSON.parse(readFileSync(path, "utf8")));
}
console.log("context3d: AIR direct-mode reference verified");
