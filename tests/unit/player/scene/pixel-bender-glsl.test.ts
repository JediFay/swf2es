import assert from "node:assert/strict";
import { test } from "node:test";
import { type PbjKernel, PbjOp } from "@swf2es/format";
import { kernelGlsl } from "../../../../packages/player/dist/scene/pixel-bender-glsl.js";

test("kernelGlsl caps if nesting and source length while emitting flat GLSL", () => {
  const cond = { int: true, index: 0, channels: [0], size: 1, matrix: 0 };
  const nested = (depth: number): PbjKernel => {
    const operations: PbjKernel["operations"] = [];
    for (let i = 0; i < depth; i++) {
      operations.push({ op: PbjOp.if, src: cond });
    }

    for (let i = 0; i < depth; i++) {
      operations.push({ op: PbjOp.endIf });
    }

    return {
      name: "nested",
      metadata: [],
      inputs: [],
      parameters: [
        {
          name: "_OutCoord",
          type: 2,
          output: false,
          register: { int: false, index: 0, channels: [0, 1], size: 2, matrix: 0 },
          metadata: [],
        },
        {
          name: "dst",
          type: 4,
          output: true,
          register: { int: false, index: 1, channels: [0, 1, 2, 3], size: 4, matrix: 0 },
          metadata: [],
        },
      ],
      operations,
    };
  };

  const atLimit = kernelGlsl(nested(64));
  assert.ok(atLimit);
  const body = atLimit.source.slice(atLimit.source.indexOf("vec4 pbKernel(vec2 outCoord) {"));
  for (const line of body.split("\n")) {
    assert.equal(line.startsWith(" "), false, `unexpected indentation in: ${line}`);
  }

  assert.equal(kernelGlsl(nested(65)), null);

  const dst = { int: false, index: 0, channels: [0, 1, 2, 3], size: 4, matrix: 0 };
  const huge: PbjKernel = {
    name: "huge",
    metadata: [],
    inputs: [],
    parameters: [],
    operations: Array.from({ length: 6000 }, () => ({ op: PbjOp.load, dst, value: 1 })),
  };
  assert.equal(kernelGlsl(huge), null);
});

test("kernelGlsl allows unrolled kernels with many samples and registers", () => {
  const coord = { int: false, index: 0, channels: [0, 1, 0, 0], size: 2, matrix: 0 };
  const operations: PbjKernel["operations"] = [];
  for (let i = 0; i < 81; i++) {
    const sampleDst = { int: false, index: 1 + i, channels: [0, 1, 2, 3], size: 4, matrix: 0 };
    operations.push({ op: PbjOp.sampleNearest, dst: sampleDst, src: coord, texture: 0 });
  }

  for (let i = 0; i < 300; i++) {
    const reg = { int: false, index: 100 + i, channels: [0], size: 1, matrix: 0 };
    operations.push({ op: PbjOp.load, dst: reg, value: 1 });
  }

  const kernel: PbjKernel = {
    name: "conv9x9",
    metadata: [],
    inputs: [{ name: "src", index: 0, channels: 4 }],
    parameters: [
      {
        name: "dst",
        type: 4,
        output: true,
        register: { int: false, index: 1, channels: [0, 1, 2, 3], size: 4, matrix: 0 },
        metadata: [],
      },
    ],
    operations,
  };
  const glsl = kernelGlsl(kernel);
  assert.ok(glsl);
  assert.deepEqual(glsl.textures, [0]);
});
