import { TARGET_TEXEL } from "../geometry.js";
import { RADIAL, RADIAL_LEAST_STEP, ROWS_A_LINE } from "../rows.js";
import {
  ADD,
  ALPHA,
  BELOW_CLEARED,
  BELOW_INVERTED,
  BELOW_SUBTRACTED,
  DARKEN,
  DIFFERENCE,
  ERASE,
  HARDLIGHT,
  INVERT,
  LAYER,
  LIGHTEN,
  MULTIPLY,
  NORMAL,
  OVERLAY,
  SCREEN,
  SUBTRACT,
} from "../scene.js";

/** Texels a row (ROW_FLOATS over four). */
export const ROW_TEXELS = 4;

/**
 * The vertex atlas' attributes, where both the fill and the mesh programs
 * read them: a mesh's depth is the four bytes of its colour, as a float.
 */
export const POSITION_AT = 0;
export const TEXEL_AT = 1;
export const COLOR_AT = 2;
export const DEPTH_AT = 3;
/** Advanced text's glyph quads' attributes past their position (GeometryData.glyphs), in theirs. */
export const ORIGIN_AT = 4;
export const GLYPH_AT = 5;
export const RUN_AT = 6;
export const TINT_AT = 7;
/** A merged fill's packed row, in the streaming vertex buffer. */
export const DRAW_AT = 8;

/** The most cutoff table entries a text's draw takes, as the player's text/saffron.ts builds them. */
export const TABLE_ENTRIES = 48;
/**
 * Texels a text's slot in the glyph tables' texture (GlyphTables): its mode,
 * then its table's entries; and texels a line of it. Powers of two, which
 * the vertex shader splits a slot's texel into column and line with.
 */
export const TABLE_SLOT = 64;
export const TABLE_LINE = 1024;
/** Segments a row of the outlines' texture, as the player's text/saffron.ts stores them. */
export const OUTLINE_ROW = 1024;

/**
 * The most draws a multi-draw of the fill program makes, their rows in its
 * integer texture, a line of it. A power of two: the vertex shader splits a
 * draw's place in the table into column and line with a mask and a shift.
 */
export const RUN_MOST = 256;

/** Textures the fill program samples in one draw call, each on a unit of its own. */
export const FILL_TEXTURES = 8;

/**
 * A fill draw's row and how it is drawn, in one int: the row in the bits
 * below FILL_SLOT, then which of the fill program's textures it samples, one
 * past its index or 0 for none, then SNAP_BIT where it snaps (SNAP). Rows
 * are fewer: ROWS_A_LINE to a line of a texture of at most 16384 lines.
 */
export const FILL_SLOT = 24;
export const SNAP_BIT = 1 << 28;

/** The texture unit a mesh's texture is bound to, and textures are uploaded on; the rows are on 0. */
export const TEXTURE_UNIT = 1;
/** The units a composite reads its layer and what is below from. */
export const LAYER_UNIT = 2;
export const BACK_UNIT = 3;
/** The unit advanced text's outlines are on (uploadOutlines); the filters take 4 to 6. */
export const OUTLINE_UNIT = 7;
/** The first of the units the fill program's textures are bound to (FILL_TEXTURES). */
export const FILL_UNIT = 8;
/** The multi-draw row table's unit, past the fill textures. */
export const RUN_UNIT = FILL_UNIT + FILL_TEXTURES;
/** The merged fills' rows' unit (FillBatches), past the run table. */
export const MERGED_UNIT = RUN_UNIT + 1;
/** The merged fills' rows a line of their integer texture: a power of two, as for RUN_MOST. */
export const MERGED_LINE = 1024;
/** The glyph tables' unit (GlyphTables), past the merged fills' rows. */
export const TABLE_UNIT = MERGED_UNIT + 1;

/**
 * The bit of a fill's vSlot past its texture's slot (FILL_TEXTURES of them,
 * in the bits below), in the stage fill program alone: its texel is the
 * stage's pixel (TARGET_TEXEL).
 */
const STAGE_TEXEL = 16;
if (FILL_TEXTURES >= STAGE_TEXEL) {
  throw new Error("the fill textures' slots run into vSlot's stage texel bit");
}

/**
 * Places a vertex by its row's transform, on a quarter of a pixel of
 * Flash's (uUnit of them a stage pixel, from the stage's origin) where it
 * snaps (SNAP), then on the target by uView (scale and offset into clip
 * space), and passes on its straight colour, the row's colour transform
 * and the texture it samples. uRow names the draw's row (FILL_SLOT); with
 * `multi` (WEBGL_multi_draw), uRunTable names each draw's of a multi-draw by
 * gl_DrawID, which is 0 in a draw of its own. With `merged`, as with
 * `multi`, a merged fill's vertices carry as aDraw where its packed row is
 * in uMergedRows, which the stream keeps for its copy, so that the row
 * changes from frame to frame where the vertices need not; the atlas leaves
 * that attribute disabled and negative. A row's line (Rows.line) puts the
 * texel on that line of its texture. With `radial`, a radial gradient's
 * row (Rows.radial) passes on its focal point and its ramp's line in
 * vRadial, the texel its square's place, which the fragment takes to the
 * ramp (radialFillFragment). With `stage`, the stage fill program's
 * (stageFillFragment), a texel of TARGET_TEXEL or below samples the
 * stage's pixel under the fragment instead.
 */
export const fillVertex = (
  multi: boolean,
  merged = multi,
  stage = false,
  radial = false,
) => `#version 300 es
${multi ? "#extension GL_ANGLE_multi_draw : require" : ""}
precision highp float;
layout(location = ${POSITION_AT}) in vec2 aPosition;
layout(location = ${TEXEL_AT}) in vec2 aTexel;
layout(location = ${COLOR_AT}) in vec4 aColor;
uniform highp sampler2D uRows;
${merged ? `layout(location = ${DRAW_AT}) in int aDraw;\nuniform highp isampler2D uMergedRows;` : ""}
${multi ? "uniform highp isampler2D uRunTable;\nuniform int uRunBase;" : "uniform int uRow;"}
uniform vec4 uView;
uniform float uUnit;
out vec4 vColor;
out vec2 vTexel;
flat out vec4 vMul;
flat out vec4 vAdd;
flat out int vSlot;
${radial ? "flat out vec3 vRadial;" : ""}

void main(void) {
  int draw = ${merged ? `aDraw >= 0 ? texelFetch(uMergedRows, ivec2(aDraw & ${MERGED_LINE - 1}, aDraw >> ${Math.log2(MERGED_LINE)}), 0).r : ` : ""}${multi ? `texelFetch(uRunTable, ivec2((uRunBase + gl_DrawID) & ${RUN_MOST - 1}, (uRunBase + gl_DrawID) >> ${Math.log2(RUN_MOST)}), 0).r` : "uRow"};
  int row = draw & ${(1 << FILL_SLOT) - 1};
  vSlot = (draw >> ${FILL_SLOT}) & 15;
  ivec2 at = ivec2((row & ${ROWS_A_LINE - 1}) * ${ROW_TEXELS}, row >> ${Math.log2(ROWS_A_LINE)});
  vec4 m = texelFetch(uRows, at, 0);
  vec4 t = texelFetch(uRows, at + ivec2(1, 0), 0);
  vMul = texelFetch(uRows, at + ivec2(2, 0), 0);
  vAdd = texelFetch(uRows, at + ivec2(3, 0), 0);
  vec2 p = vec2(m.x * aPosition.x + m.z * aPosition.y + t.x, m.y * aPosition.x + m.w * aPosition.y + t.y);
  if ((draw & ${SNAP_BIT}) != 0) {
    p = roundEven(p * uUnit * 4.0) / (uUnit * 4.0);
  }

  gl_Position = vec4(p * uView.xy + uView.zw, 0.0, 1.0);
  vColor = aColor;
  // A ramp kept as a line of a texture of many (Rows.line) is read on that line's centre, a
  // texture of its own on its middle${radial ? "; a radial gradient's, at the place the fragment finds" : ""}.
${
  radial
    ? `  // Its x the least the place is read at, the middle of the row's least entry: above 0, which
  // tells the fragment to take its place to the ramp.
  bool radial = t.w > 0.0;
  float least = floor((t.w - ${(RADIAL - 1).toFixed(1)}) / ${RADIAL_LEAST_STEP.toFixed(1)});
  float focal = t.w - ${RADIAL.toFixed(1)} - least * ${RADIAL_LEAST_STEP.toFixed(1)};
  vRadial = radial ? vec3(least + 0.5, focal, t.z > 0.0 ? t.z : 0.5) : vec3(0.0);
  vec2 texel = !radial && t.z > 0.0 ? vec2(aTexel.x, t.z) : aTexel;`
    : "  vec2 texel = t.z > 0.0 ? vec2(aTexel.x, t.z) : aTexel;"
}
${
  stage
    ? `  // The fragment finds the stage's pixel from its place (STAGE_TEXEL in vSlot).
  bool onStage = aTexel.x <= ${TARGET_TEXEL / 2};
  vTexel = onStage ? p : texel;
  vSlot |= onStage ? ${STAGE_TEXEL} : 0;`
    : "  vTexel = texel;"
}
}
`;

/**
 * Texel `at` of the texture vSlot names, as only a constant may index the
 * samplers. At level 0: the textures have no mipmaps and sample alike up
 * close and far off, and so no derivatives are taken in the switch.
 */
// Each case sets the texel and breaks rather than returning from inside the
// switch: Direct3D's compiler, which ANGLE hands it to on Windows, cannot
// tell every path sets the result of such a function and warns (X4000).
const slotTexel = Array.from(
  { length: FILL_TEXTURES },
  (_, k) => `    case ${k + 1}:
      t = textureLod(uTextures[${k}], at / vec2(textureSize(uTextures[${k}], 0)), 0.0);
      break;`,
).join("\n");

/** Texels a gradient's ramp has across, its line's (Textures.addLine) or a texture's of its own. */
const RAMP_TEXELS = 256;

/**
 * Where p, in the gradient square's place (a unit its radius), lies out
 * from the focal point (f, 0) to the circle along the ray through it, as
 * display/gradients.ts's radialPlace finds it: 0 at the focus, 1 on the
 * circle; on a focus off the centre 1, the last stop, and on the centre of
 * one centred 0, which the row's least entry raises (Rows.radial: 8 for a
 * padded one). 1 / s where the ray f + s d meets the circle, in whichever
 * of its two forms subtracts nothing, as a float's few digits would lose a
 * focus near the circle's. A point so far out that its square overflows,
 * as a matrix all but collapsed puts one, is as far out as it is across.
 * @public tests/player/radial-place.ts imports it into Chrome by name.
 */
export const radialPlace = `float radialPlace(vec2 p, float f) {
  vec2 d = vec2(p.x - f, p.y);
  float across = max(abs(d.x), abs(d.y));
  if (across > 1e18) {
    return across;
  }

  float dd = dot(d, d);
  if (dd < 1e-12) {
    return f != 0.0 ? 1.0 : 0.0;
  }

  float fd = f * d.x;
  float k = 1.0 - f * f;
  float root = sqrt(max(fd * fd + dd * k, 0.0));
  if (fd <= 0.0) {
    float den = root - fd;
    return den > 0.0 ? dd / den : 1.0;
  }

  return k > 0.0 ? (root + fd) / k : 1.0;
}`;

/** A radial gradient's texel moved to its ramp's entry at the fragment's place (radialPlace). */
const radialAt = `    if (vRadial.x > 0.0) {
      // Rounded to the nearest entry, as Flash reads a radial's ramp (radialIndex).
      float entry = radialPlace(vTexel, vRadial.y) * ${RAMP_TEXELS.toFixed(1)} + 0.5;
      at = vec2(max(entry, vRadial.x), vRadial.z);
    }
`;

/**
 * Flash's colour transform on the straight colour, clamped, then
 * premultiplied for blending: the vertex' colour, or with a texture the
 * texel's (premultiplied in the texture) times it, as the colour batcher
 * did, a clear texel staying clear. With `radial`, a radial gradient's
 * texel is its ramp's at the fragment's place (radialPlace), each pixel's
 * own as Flash finds it (radialFillFragment). With `stage`, the stage fill
 * program's (stageFillFragment).
 */
const fillFragmentOf = (stage: boolean, radial: boolean) => `#version 300 es
precision highp float;
in vec4 vColor;
in vec2 vTexel;
flat in vec4 vMul;
flat in vec4 vAdd;
flat in int vSlot;
${radial ? "flat in vec3 vRadial;" : ""}
uniform sampler2D uTextures[${FILL_TEXTURES}];
${stage ? "uniform vec4 uStage;\n" : ""}out vec4 finalColor;

vec4 texel(vec2 at) {
  vec4 t = vec4(0.0);
${
  stage
    ? `  if (vSlot >= ${STAGE_TEXEL}) {
    // The stage's pixel under the pixel's centre, from the fragment's place, not the position
    // interpolated across the triangle: at a scale of a half, a quarter or a tenth that centre
    // falls on a whole stage pixel, which interpolation leaves a hair either side of, a texel or
    // its neighbour as each triangle rounds. A sixty-fourth on keeps it off that edge.
    vec2 f = vec2(gl_FragCoord.x + uStage.x, uStage.y + uStage.z * gl_FragCoord.y) * uStage.w;
    at = floor(f + 1.0 / 64.0) + 0.5;
  }

  switch (vSlot & ${STAGE_TEXEL - 1}) {`
    : "  switch (vSlot) {"
}
${slotTexel}
  }

  return t;
}

${radial ? radialPlace : ""}

void main(void) {
  vec4 straight = vColor;
  if (${stage ? `(vSlot & ${STAGE_TEXEL - 1})` : "vSlot"} != 0) {
    vec2 at = vTexel;
${radial ? radialAt : ""}
    vec4 t = texel(at);
    if (t.a == 0.0) {
      finalColor = vec4(0.0);
      return;
    }

    straight = vec4(t.rgb / t.a * vColor.rgb, t.a * vColor.a);
  }

  vec4 c = clamp(straight * vMul + vAdd, 0.0, 1.0);
  finalColor = vec4(c.rgb * c.a, c.a);
}
`;

/**
 * The fill program's fragment shader, which every fill draws with but a
 * radial gradient's (radialFillFragment) and those of stageFillFragment.
 * A program of its own: in it, the radial gradient's path, though no fill
 * took it, made a frame of plain fills take Intel's GPUs some tenth as long
 * again (bench.ts --shapes 2000, Iris Xe).
 */
export const fillFragment = fillFragmentOf(false, false);

/**
 * The radial fill program's, for runs of fills one of which is a radial
 * gradient's (RADIAL_FILL): every fill as fillFragment draws it, and a radial
 * gradient's texel at the fragment's place.
 */
export const radialFillFragment = fillFragmentOf(false, true);

/**
 * The stage fill program's, for a fill some of whose texels are the
 * stage's pixel (TARGET_TEXEL, Place.stage), drawn alone: the stage's
 * pixel found from gl_FragCoord through uStage, which takes a fragment to
 * the target's pixels from the stage's origin, down (x + uStage.x,
 * uStage.y + uStage.z * y), then to stage pixels (times w). A program of
 * its own: in the fill program, that path, though no fill took it, made a
 * frame of plain fills take Intel's GPUs over half as long again.
 */
export const stageFillFragment = fillFragmentOf(true, true);

/**
 * drawTriangles' textured triangles (MESH), placed as fills are, their u
 * and v carried times their depth t, and t, which the GPU interpolates
 * straight across the screen for each pixel to divide.
 */
export const meshVertex = `#version 300 es
precision highp float;
layout(location = ${POSITION_AT}) in vec2 aPosition;
layout(location = ${TEXEL_AT}) in vec2 aTexel;
layout(location = ${DEPTH_AT}) in float aDepth;
uniform highp sampler2D uRows;
uniform int uRow;
uniform vec4 uView;
out vec3 vUVT;
flat out vec4 vMul;
flat out vec4 vAdd;

void main(void) {
  ivec2 at = ivec2((uRow & ${ROWS_A_LINE - 1}) * ${ROW_TEXELS}, uRow >> ${Math.log2(ROWS_A_LINE)});
  vec4 m = texelFetch(uRows, at, 0);
  vec4 t = texelFetch(uRows, at + ivec2(1, 0), 0);
  vMul = texelFetch(uRows, at + ivec2(2, 0), 0);
  vAdd = texelFetch(uRows, at + ivec2(3, 0), 0);
  vec2 p = vec2(m.x * aPosition.x + m.z * aPosition.y + t.x, m.y * aPosition.x + m.w * aPosition.y + t.y);
  gl_Position = vec4(p * uView.xy + uView.zw, 0.0, 1.0);
  vUVT = vec3(aTexel * aDepth, aDepth);
}
`;

/**
 * drawTriangles' bitmap as adl samples it: u and v from 0 to 1 onto the first
 * texel's centre to the last's, wrapped into that or clamped to it, read
 * once a pixel of Flash's, at its top left corner; not smoothed, the nearer
 * texel, the lower of two as near; smoothed, the four around, weighed.
 * uFrag takes a fragment to the target's pixels from the stage's origin,
 * down (x + uFrag.x, uFrag.y + uFrag.z * y), and is a pixel of Flash's
 * that many of them (w). uMode.xy gives a mesh's repeat and smoothing
 * bits, or, for a 3D object (uMode.z), its bitmap's size in texels.
 */
export const meshFragment = `#version 300 es
precision highp float;
in vec3 vUVT;
flat in vec4 vMul;
flat in vec4 vAdd;
uniform sampler2D uTexture;
uniform vec4 uFrag;
uniform ivec3 uMode;
out vec4 finalColor;

vec4 texel(ivec2 at) {
  return texelFetch(uTexture, at, 0);
}

void main(void) {
  float pixel = uFrag.w;
  vec2 f = vec2(gl_FragCoord.x + uFrag.x, uFrag.y + uFrag.z * gl_FragCoord.y);
  bool plane = uMode.z != 0;
  // A 3D object's bitmap is read at the Flash pixel's centre, a mesh at its corner.
  // On the stage's own grid the fragment is already at that centre.
  vec3 uvt = vUVT;
  if (!plane || pixel != 1.0 || any(notEqual(floor(uFrag.xy), uFrag.xy))) {
    vec2 point = (floor(f / pixel) + (plane ? 0.5 : 0.0)) * pixel;
    uvt = vUVT + dFdx(vUVT) * (point.x - f.x) + dFdy(vUVT) * ((point.y - f.y) * uFrag.z);
  }
  vec2 uv = uvt.z != 0.0 ? uvt.xy / uvt.z : vec2(0.0);
  vec2 size;
  vec2 p;
  if (plane) {
    // Stay in texel space. Normalizing to a pooled texture rounds differently
    // with its size, and smoothing past the bitmap can read its previous contents.
    size = vec2(uMode.xy);
    p = clamp(uv - 0.5, vec2(0.0), size - 1.0);
  } else {
    size = vec2(textureSize(uTexture, 0));
    // As adl draws one, a bitmap a texel high shows its first texel throughout.
    if (size.y == 1.0) {
      uv = vec2(0.0);
    }

    // A hair nearer 0, as adl's come out, stepped across the triangle in fixed point: 1 wraps to
    // the last texel, not the first, and a corner halfway between texels takes the one nearer 0.
    uv -= sign(uv) / 16384.0;
    uv = uMode.x != 0 ? fract(uv) : clamp(uv, 0.0, 1.0);
    p = uv * (size - 1.0);
  }

  vec4 color;
  if (uMode.y != 0) {
    vec2 below = floor(p);
    vec2 w = p - below;
    ivec2 a = ivec2(below);
    ivec2 b = min(a + 1, ivec2(size) - 1);
    color = mix(
      mix(texel(a), texel(ivec2(b.x, a.y)), w.x),
      mix(texel(ivec2(a.x, b.y)), texel(b), w.x),
      w.y
    );
  } else {
    color = texel(ivec2(floor(p + 0.5)));
  }

  if (color.a == 0.0) {
    finalColor = vec4(0.0);
    return;
  }

  vec4 c = clamp(vec4(color.rgb / color.a, color.a) * vMul + vAdd, 0.0, 1.0);
  finalColor = vec4(c.rgb * c.a, c.a);
}
`;

/**
 * Advanced text's glyph quads (player's text/saffron.ts), placed by the
 * row's transform: the text's
 * pixels to Flash's, uUnit of them a stage pixel, on their grid from the
 * stage's origin, a BitmapData's in a draw. A glyph's pen stands where its
 * text's origin, at a whole pixel, puts it, snapped as its grid fits it
 * (its mode: gridFitType 0 none, 1 pixel, 2 subpixel, thickness,
 * sharpness), and its quad reaches out past its outline by the furthest
 * cutoff. Its colour is drawn under the row's colour transform, light or
 * dark as adl chooses its table. The text's mode and tables are in its slot
 * of uTables (uTable; GlyphTables), read by texelFetch: not a uniform array
 * indexed by each glyph's table start, the access that hung Intel's GPUs
 * in the fill program's run table. aOrigin: the pen, and its light and dark tables,
 * each its first entry plus 64 times its entries; aGlyph: a corner of its
 * outline's bounds and the way out from it; aRun: its segments, first and
 * count, the pixels of a unit of its outline, and its size.
 */
export const glyphsVertex = `#version 300 es
precision highp float;
layout(location = ${POSITION_AT}) in vec2 aPosition;
layout(location = ${ORIGIN_AT}) in vec4 aOrigin;
layout(location = ${GLYPH_AT}) in vec4 aGlyph;
layout(location = ${RUN_AT}) in vec4 aRun;
layout(location = ${TINT_AT}) in vec4 aColor;
uniform highp sampler2D uRows;
uniform int uRow;
uniform vec4 uView;
uniform float uUnit;
uniform highp sampler2D uTables;
uniform int uTable;
out vec2 vPixel;
flat out vec2 vPen;
flat out vec4 vToGlyph;
flat out vec4 vToPixel;
flat out vec4 vCut;
flat out vec4 vShown;

// Texel i of the text's slot: its mode, then its tables' entries.
vec4 slot(int i) {
  int at = uTable * ${TABLE_SLOT} + i;
  return texelFetch(uTables, ivec2(at & ${TABLE_LINE - 1}, at >> ${Math.log2(TABLE_LINE)}), 0);
}

// The cutoffs at ppem by the table of entries start to start + count, as text/csm.ts' cutoffs.
vec2 cutoffs(vec4 mode, int start, int count, float ppem) {
  vec4 first = slot(1 + start);
  vec4 last = slot(start + count);
  vec2 c = first.yz;
  if (ppem >= last.x) {
    c = last.yz;
  } else if (ppem > first.x) {
    for (int i = 1; i < ${TABLE_ENTRIES}; i++) {
      if (i >= count) {
        break;
      }

      vec4 b = slot(1 + start + i);
      if (ppem <= b.x) {
        vec4 a = slot(start + i);
        c = mix(a.yz, b.yz, (ppem - a.x) / (b.x - a.x));
        break;
      }
    }
  }

  float unit = 0.0001 * ppem;
  float t = clamp(mode.y, -200.0, 200.0);
  float s = clamp(mode.z, -400.0, 400.0);
  c -= unit * vec2(t + s * 0.5, t - s * 0.5);
  if (c.x < c.y) {
    c = vec2((c.x + c.y) * 0.5);
  }

  return c;
}

void main(void) {
  ivec2 at = ivec2((uRow & ${ROWS_A_LINE - 1}) * ${ROW_TEXELS}, uRow >> ${Math.log2(ROWS_A_LINE)});
  vec4 m = texelFetch(uRows, at, 0);
  vec4 t = texelFetch(uRows, at + ivec2(1, 0), 0);
  vec4 mul = texelFetch(uRows, at + ivec2(2, 0), 0);
  vec4 add = texelFetch(uRows, at + ivec2(3, 0), 0);
  vec4 mode = slot(0);
  // The text's pixels to Flash's.
  mat2 linear = mat2(m.xy, m.zw) * uUnit;
  vec2 origin = t.xy * uUnit;
  vec2 pen = linear * aOrigin.xy + roundEven(origin);
  float across = max(abs(linear[0][1]), abs(linear[1][0]));
  if (across > max(abs(linear[0][0]), abs(linear[1][1])) / 65536.0) {
    // Turned or skewed: no grid.
  } else if (mode.x == 1.0) {
    pen = vec2(roundEven(pen.x * 8.0) / 8.0 + 0.5, roundEven(pen.y));
  } else if (mode.x == 2.0) {
    pen = vec2(roundEven(pen.x * 4.0) / 4.0 + 0.5, roundEven(pen.y));
  } else {
    pen = roundEven(pen * 4.0) / 4.0 + vec2(0.5, 0.0);
  }

  float ppem = aRun.w * sqrt(abs(determinant(linear)));
  // The colour as drawn, straight: light or dark by it, as adl chooses.
  vec4 shown = clamp(aColor * mul + add, 0.0, 1.0);
  bool light = dot(floor(shown.rgb * 255.0 + 0.5), vec3(30.0, 59.0, 11.0)) > 20000.0;
  int table = int(light ? aOrigin.z : aOrigin.w);
  vec2 cut = cutoffs(mode, table & 63, table >> 6, ppem);
  mat2 toPixel = linear * aRun.z;
  float margin = max(abs(cut.x), abs(cut.y)) + 1.0;
  float det = determinant(toPixel);
  mat2 inverse = det != 0.0
    ? mat2(toPixel[1][1], -toPixel[0][1], -toPixel[1][0], toPixel[0][0]) / det
    : mat2(0.0);
  // Out in the glyph's space, so that the margin stays outside under reflections and turns: each
  // row of the inverse gives the glyph's units a pixel across that edge takes.
  vec2 reach = vec2(length(vec2(inverse[0][0], inverse[1][0])),
                    length(vec2(inverse[0][1], inverse[1][1]))) * margin;
  vec2 p = pen + toPixel * (aGlyph.xy + aGlyph.zw * reach);
  vPixel = p;
  vPen = pen;
  vToGlyph = vec4(inverse[0], inverse[1]);
  vToPixel = vec4(toPixel[0], toPixel[1]);
  vCut = vec4(cut, aRun.xy);
  vShown = shown;
  gl_Position = vec4((p / uUnit) * uView.xy + uView.zw, 0.0, 1.0);
}
`;

/**
 * Each pixel of Flash's a glyph's quad covers, by its signed distance to
 * the glyph's outline (the segments of its run in uSegments, the nearest
 * and, by parity, whether it is inside), between the cutoffs, as Saffron
 * covers it. Nothing outside: in a mask, which
 * writes the stencil wherever it draws, a glyph is its shape.
 */
export const glyphsFragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 vPixel;
flat in vec2 vPen;
flat in vec4 vToGlyph;
flat in vec4 vToPixel;
flat in vec4 vCut;
flat in vec4 vShown;
out vec4 finalColor;
uniform highp sampler2D uSegments;

void main(void) {
  vec2 centre = floor(vPixel) + 0.5;
  mat2 toGlyph = mat2(vToGlyph.xy, vToGlyph.zw);
  mat2 toPixel = mat2(vToPixel.xy, vToPixel.zw);
  vec2 g = toGlyph * (centre - vPen);
  int start = int(vCut.z);
  int count = int(vCut.w);
  float nearest = 3.4e38;
  vec2 along = vec2(1.0, 0.0);
  bool inside = false;
  for (int i = 0; i < count; i++) {
    int k = start + i;
    vec4 s = texelFetch(uSegments, ivec2(k & ${OUTLINE_ROW - 1}, k >> ${Math.log2(OUTLINE_ROW)}), 0);
    vec2 a = s.xy;
    vec2 e = s.zw - a;
    vec2 w = g - a;
    float t = clamp(dot(w, e) / max(dot(e, e), 1e-20), 0.0, 1.0);
    vec2 off = w - e * t;
    float d = dot(off, off);
    if (d < nearest) {
      nearest = d;
      along = e;
    }

    if ((a.y > g.y) != (s.w > g.y) && a.x + (g.y - a.y) * e.x / e.y > g.x) {
      inside = !inside;
    }
  }

  // In Flash's pixels, across the nearest edge as the transform stretches it.
  float stretch = length(toPixel * along);
  float d = stretch > 0.0
    ? sqrt(nearest) * abs(determinant(toPixel)) * length(along) / stretch
    : 0.0;
  d = inside ? d : -d;
  float coverage = vCut.x > vCut.y
    ? clamp((d - vCut.y) / (vCut.x - vCut.y), 0.0, 1.0)
    : step(vCut.x, d);
  if (coverage <= 0.0) {
    discard;
  }

  finalColor = vec4(vShown.rgb * vShown.a, vShown.a) * coverage;
}
`;

/**
 * Two triangles over a layer's rectangle of the target, uRect its corners
 * in clip space: a rasteriser then steps over those pixels alone, as a
 * software one does not for a triangle over the whole target cut by the
 * scissor.
 */
export const compositeVertex = `#version 300 es
uniform vec4 uRect;
void main(void) {
  int k = gl_VertexID;
  vec2 p = vec2(k == 1 || k == 2 || k == 4 ? 1.0 : 0.0, k == 2 || k == 4 || k == 5 ? 1.0 : 0.0);
  gl_Position = vec4(mix(uRect.xy, uRect.zw, p), 0.0, 1.0);
}
`;

/**
 * A composited layer's pixel, `front`, coloured by its row's colour
 * transform where it has one (`row` not -1).
 */
const layerColor = (row: string) => `  if (${row} >= 0 && front.a > 0.0) {
    ivec2 row = ivec2((${row} & ${ROWS_A_LINE - 1}) * ${ROW_TEXELS}, ${row} >> ${Math.log2(ROWS_A_LINE)});
    vec4 mul = texelFetch(uRows, row + ivec2(2, 0), 0);
    vec4 add = texelFetch(uRows, row + ivec2(3, 0), 0);
    vec4 c = clamp(vec4(front.rgb / front.a, front.a) * mul + add, 0.0, 1.0);
    front = vec4(c.rgb * c.a, c.a);
  }
`;

/**
 * Added to a blend program's uMode where its target is a layer drawn for
 * its blend mode alone (SceneList.fresh), which BLEND_FRONT takes apart.
 */
export const FRESH = 64;

/**
 * Added to a composite's uMode where the layer is the bitmap of its
 * filters (SceneList.solids), whose clear pixels BLEND_FRONT draws as it
 * draws the rest.
 */
export const SOLID_FRONT = 128;

/**
 * What a blend program's uMode has, times this, for how it reads what is
 * below it in a layer drawn for its blend mode alone (SceneList.below).
 */
export const BELOW_STEP = 256;

/** A composited layer's pixel, `front`, coloured by its row's colour transform where it has one (uRow not -1). */
export const LAYER_COLOR = layerColor("uRow");

/**
 * `front`, premultiplied, blended in mode uMode onto what is below it
 * (uBack, a copy of it, whose texel at the fragment is uBackOffset short of
 * it) into finalColor: normal, layer, add and screen as `front` alone, GL's
 * blending computing them; the separable modes blend straight colours and
 * composite source over, the others have formulas of their own: invert
 * ignores the source's colour, inverting the clear part of what is below
 * to white, and subtract adds alphas, as BitmapData.draw's do.
 *
 * In a layer drawn for its blend mode alone (FRESH added to uMode,
 * SceneList.fresh), adl draws `front` as it is, in any mode, over a pixel
 * nothing in the layer has drawn, where subtract, invert, alpha and erase
 * would leave black or nothing: an inverted shape in an inverted clip
 * shows. A pixel drawn and then cleared, by erase or alpha, blends by the
 * formulas, so they mark it DRAWN_CLEAR, clear but for a red no
 * premultiplied colour has, which the formulas read as clear and
 * compositeFragment drops, as Flash's premultiplied pixels of no alpha
 * have no colour. What is drawn over a pixel so drawn as it is reads it as
 * the mode would have left it over nothing, which the planner works out
 * where it can (uMode / BELOW_STEP, SceneList.below): an invert's as white,
 * a subtract's as black, an erase's or alpha's as clear, at its alpha, in
 * any mode, normal too, for which GL's blending cannot read it. Where
 * `front` is clear the pixel keeps what it holds, and alpha leaves it be,
 * as Flash draws a shape, but not where `front` is the bitmap of a display
 * object's filters (SOLID_FRONT added to uMode): adl draws that bitmap's
 * clear pixels as it does the rest.
 */
const BLEND_FRONT = `  int mode = uMode & ${FRESH - 1};
  bool fresh = (uMode & ${FRESH}) != 0;
  bool solid = (uMode & ${SOLID_FRONT}) != 0;
  int below = uMode / ${BELOW_STEP};
  if (below == 0 && (mode == ${NORMAL} || mode == ${LAYER} || mode == ${SCREEN} || mode == ${ADD})) {
    finalColor = front;
    return;
  }

  vec4 back = texelFetch(uBack, ivec2(gl_FragCoord.xy) - uBackOffset, 0);
  if (fresh && back == vec4(0.0)) {
    finalColor = front;
    return;
  }

  if (below != 0 && front.a == 0.0 && !solid) {
    finalColor = back;
    return;
  }

  if (back.a == 0.0 || below == ${BELOW_CLEARED}) {
    back = vec4(0.0);
  } else if (below == ${BELOW_INVERTED}) {
    back = vec4(back.a);
  } else if (below == ${BELOW_SUBTRACTED}) {
    back = vec4(0.0, 0.0, 0.0, back.a);
  }

  vec3 cb = straight(back);
  vec3 cf = straight(front);
  vec3 b;
  switch (mode) {
    case ${MULTIPLY}: b = cb * cf; break;
    case ${LIGHTEN}: b = max(cb, cf); break;
    case ${DARKEN}: b = min(cb, cf); break;
    case ${DIFFERENCE}: b = abs(cb - cf); break;
    case ${OVERLAY}: b = hardlight(cf, cb); break;
    case ${HARDLIGHT}: b = hardlight(cb, cf); break;
    case ${ADD}:
      finalColor = min(front + back, 1.0);
      return;
    case ${SCREEN}:
      finalColor = front + back * (1.0 - front);
      return;
    case ${SUBTRACT}:
      finalColor = vec4(max(back.rgb - front.rgb, 0.0), min(front.a + back.a, 1.0));
      return;
    case ${INVERT}:
      finalColor = vec4(
        (1.0 - back.rgb) * front.a + back.rgb * (1.0 - front.a),
        front.a + back.a * (1.0 - front.a)
      );
      return;
    case ${ALPHA}:
      finalColor = drawn(front.a > 0.0 || solid ? back * front.a : back, fresh);
      return;
    case ${ERASE}:
      finalColor = drawn(back * (1.0 - front.a), fresh);
      return;
    default:
      finalColor = front + back * (1.0 - front.a);
      return;
  }

  vec3 co = front.rgb * (1.0 - back.a) + back.rgb * (1.0 - front.a) + front.a * back.a * b;
  finalColor = vec4(co, front.a + back.a * (1.0 - front.a));
`;

/** BLEND_FRONT's helpers. */
const BLEND_HELPERS = `const vec4 DRAWN_CLEAR = vec4(1.0 / 255.0, 0.0, 0.0, 0.0);
vec3 straight(vec4 c) { return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }
vec4 drawn(vec4 c, bool fresh) { return fresh && c.a < 0.5 / 255.0 ? DRAWN_CLEAR : c; }
vec3 hardlight(vec3 cb, vec3 cf) {
  vec3 multiply = 2.0 * cb * cf;
  vec3 screen = 1.0 - 2.0 * (1.0 - cb) * (1.0 - cf);
  return mix(multiply, screen, step(0.5, cf));
}
`;

/** A composite program's uniforms, but uMode, which compositeFragment adds. */
const COMPOSITE_UNIFORMS = `uniform sampler2D uLayer;
uniform sampler2D uBack;
uniform highp sampler2D uRows;
uniform int uRow;
uniform ivec2 uOffset;
uniform bool uFlip;
uniform ivec2 uBackOffset;
out vec4 finalColor;
`;

/**
 * A composite's layer pixel at the fragment, `front`, clear where it covers
 * nothing, coloured by its row's colour transform (LAYER_COLOR).
 */
const COMPOSITE_FRONT = `  ivec2 frag = ivec2(gl_FragCoord.xy);
  ivec2 at = ivec2(frag.x - uOffset.x, uFlip ? uOffset.y - frag.y : frag.y - uOffset.y);
  vec4 front = texelFetch(uLayer, at, 0);
  if (front.a == 0.0) {
    front = vec4(0.0);
  }

${LAYER_COLOR}`;

/**
 * A layer composited onto what is below over its rectangle, pixel for
 * pixel: its rows run down, as the filters read them, and the target's up
 * where it is the canvas (uFlip), from uOffset in its framebuffer. Coloured
 * by its row's colour transform where it has one (uRow not -1), on its
 * straight colour where it covers anything; then blended by its mode
 * (BLEND_FRONT).
 */
export const compositeFragment = `#version 300 es
precision highp float;
precision highp int;
${COMPOSITE_UNIFORMS}uniform int uMode;

${BLEND_HELPERS}
void main(void) {
${COMPOSITE_FRONT}
${BLEND_FRONT}}
`;

/**
 * A layer composited as compositeFragment composites one whose blend GL's
 * blending computes from its pixel alone (readsBelow false): that pixel,
 * the one branch of BLEND_FRONT such a composite takes. A program of its
 * own, as SwiftShader runs a shader's branches not taken too, and most
 * layers composited, filters' outputs among them, are these.
 */
export const plainCompositeFragment = `#version 300 es
precision highp float;
precision highp int;
${COMPOSITE_UNIFORMS}
void main(void) {
${COMPOSITE_FRONT}
  finalColor = front;
}
`;

/**
 * An alpha mask's layer (ALPHA_MASK) composited as compositeFragment
 * composites a layer, keeping of what is below it what Flash keeps of a
 * masked pixel: each premultiplied byte d times the mask's alpha m as
 * (d × m) >> 8, d itself where m is 255 (adl's, the
 * `alpha-mask-arithmetic` case). GL's blending rounds d × m / 255 instead,
 * a level over Flash's at nearly every byte, which a glow then magnifies.
 * A program of its own, not a mode of compositeFragment's, so that no other
 * composite runs its read of what is below in SwiftShader.
 */
export const maskedCompositeFragment = `#version 300 es
precision highp float;
precision highp int;
${COMPOSITE_UNIFORMS}
void main(void) {
${COMPOSITE_FRONT}
  ivec4 d = ivec4(round(texelFetch(uBack, frag - uBackOffset, 0) * 255.0));
  int m = int(round(front.a * 255.0));
  finalColor = vec4(m == 255 ? d : (d * m) >> 8) / 255.0;
}
`;

/**
 * A fill drawn straight onto what is below it in a blend mode, where its
 * layer would hold it alone (a flat fill, GeometryData.flat): its pixel as
 * fillFragment, or with `radial` radialFillFragment, has it, then as
 * compositeFragment composites its layer's, coloured by the layer's row
 * (uLayerRow, -1 for none) and blended by uMode.
 */
const blendFillFragmentOf = (radial: boolean) => `#version 300 es
precision highp float;
in vec4 vColor;
in vec2 vTexel;
flat in vec4 vMul;
flat in vec4 vAdd;
flat in int vSlot;
${radial ? "flat in vec3 vRadial;" : ""}
uniform sampler2D uTextures[${FILL_TEXTURES}];
uniform sampler2D uBack;
uniform highp sampler2D uRows;
uniform int uLayerRow;
uniform int uMode;
uniform ivec2 uBackOffset;
out vec4 finalColor;

${BLEND_HELPERS}
vec4 texel(vec2 at) {
  vec4 t = vec4(0.0);
  switch (vSlot) {
${slotTexel}
  }

  return t;
}

${radial ? radialPlace : ""}

void main(void) {
  vec4 front = vec4(0.0);
  vec4 fill = vColor;
  bool clear = false;
  if (vSlot != 0) {
    vec2 at = vTexel;
${radial ? radialAt : ""}
    vec4 t = texel(at);
    clear = t.a == 0.0;
    fill = clear ? fill : vec4(t.rgb / t.a * vColor.rgb, t.a * vColor.a);
  }

  if (!clear) {
    vec4 c = clamp(fill * vMul + vAdd, 0.0, 1.0);
    front = vec4(c.rgb * c.a, c.a);
  }

${layerColor("uLayerRow")}
${BLEND_FRONT}}
`;

/**
 * The blend program's fragment shader, for every fill drawn straight in a
 * blend mode but a radial gradient's (radialBlendFillFragment). A program of
 * its own, as fillFragment is: the radial path in it, though no fill took
 * it, made SwiftShader's frames of 500 shapes in blend modes 3 % longer
 * (bench.ts --blends 500).
 */
export const blendFillFragment = blendFillFragmentOf(false);

/** The radial blend program's, for a radial gradient's fill drawn straight in a blend mode. */
export const radialBlendFillFragment = blendFillFragmentOf(true);
