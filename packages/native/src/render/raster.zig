//! Triangles rasterized on the CPU as the renderer's WebGL backend draws them
//! into a BitmapData (docs/cpu-raster.md): a draw's fills, each a geometry
//! under a row, covered at 1, 2 or 4 samples a side of a pixel, composited
//! source over in draw order, and halved to a sample a pixel. One call
//! sets a draw up, over what raster-kernel.ts copies into the input
//! (bitmap.zig's resetArena), and one a band draws it, each band's pixels
//! taken before the next is drawn. A small destination for source over
//! can lie beside the bands. A large target leaves the memory to the
//! draw's textures.
//!
//! The arithmetic is the GPU path's as measured on SwiftShader, Chrome's
//! software GL, which tests/player/raster-kernel.ts holds it to sample for
//! sample:
//!
//! - A vertex goes through the fill program's vertex shader in f32
//!   (fillVertex in render's webgl/programs.ts): the row's transform, the
//!   quarter-pixel snap, the view. Its place on the target is then rounded,
//!   ties to even, to a 16th of a sample (`bits`: SwiftShader keeps 4
//!   sub-pixel bits, most GPUs 8).
//! - A triangle that leaves the target is clipped to it first, in clip
//!   space and in f32, and the polygon left is what is filled: its new
//!   vertices are rounded as any, so its edges are not quite the
//!   triangle's, by up to a sub-pixel unit.
//! - A sample is covered by the top-left rule, decided in integers: one on
//!   a left or a top edge is inside, one on a right or a bottom edge is
//!   not, so triangles that share an edge cover each sample once. Not so
//!   by a side of the target that cut them: a sliver between two triangles
//!   may turn over as its cut is rounded, and a sample by it is then both
//!   triangles', as it is SwiftShader's twice.
//! - A colour is the vertices' interpolated in f32 by the triangle's plane
//!   equations, set up from the vertex least in clip y, through the row's
//!   colour transform, premultiplied, and blended source over in f32
//!   before it is rounded to a byte: not the rounded source over the
//!   destination. Three equal colours do not interpolate to exactly that
//!   colour, so a fill is drawn as one colour only where the difference
//!   cannot reach a rounding (Transform.window), and sample by sample
//!   elsewhere.
//! - A textured fill's texel is its vertices' interpolated as a colour is,
//!   divided by the texture's size, and the texture read there as
//!   SwiftShader reads an RGBA8 one (Sampler): unsmoothed, the coordinate
//!   kept as 16 bits of a turn of the texture, so a texel of a texture
//!   wider than 256 is found to a part of itself only; smoothed, the four
//!   texels about it mixed in f32 by weights that are floats too, no
//!   8-bit fractions. A texel that samples the stage's pixel is the one
//!   under the sample's centre (TARGET_TEXEL in render's geometry.ts).
//! - A gradient's fill reads its ramp, a texture of 256 texels, unsmoothed:
//!   on the row's line (Rows.line in render's rows.ts) whatever its texels'
//!   second, and a linear one's at its texels' first. A radial one's
//!   texels are places on its square, a unit its radius: each sample's is
//!   taken out from the row's focal point to the circle (Radial.place, the
//!   fill program's radialPlace operation for operation in f32, with no
//!   fused multiply-add), and the ramp read at 256 times that and a half,
//!   which the sampler cuts: the nearest entry, and no lower than the
//!   row's least. A maximum takes its second operand where either is no
//!   number, as SwiftShader's does, so a place that is none reads the
//!   least. A triangle with a vertex whose texel is not finite has texels
//!   that are no numbers throughout, the plane's constant being summed
//!   from all three.
//! - A mask is counted in a stencil, a byte a sample of the band, as the
//!   GPU path counts it in its target's (drawMask in render's
//!   webgl/draws.ts): a mask's fills raise by one the samples they cover
//!   that hold the count of the masks pushed before it, once however they
//!   overlap, and lower them again as it is popped; a fill within masks
//!   reaches the samples that hold their count. A mask covers the samples
//!   a fill of its triangles would, by the same top-left rule and the same
//!   clipping, whatever its colours and its texture.
//! - Bitmap draws halve to a pixel, each halving the mean of four bytes
//!   rounded to nearest, a half up, as the GPU path's does. A stage frame
//!   rounds the mean of all its samples once, as the test page does.
//!
//! The clipping (Clip), the planes' setup and reading (Setup, Exact) and
//! the texture's reading (Sampler) are translated from SwiftShader's
//! src/Device/Clipper.cpp, src/Pipeline/SetupRoutine.cpp,
//! src/Device/QuadRasterizer.cpp and src/Pipeline/SamplerCore.cpp,
//! operation for operation, as rounding as it does requires. Each of the
//! four carries this notice:
//!
//! Copyright 2016 The SwiftShader Authors. All Rights Reserved.
//!
//! Licensed under the Apache License, Version 2.0 (the "License");
//! you may not use this file except in compliance with the License.
//! You may obtain a copy of the License at
//!
//!    http://www.apache.org/licenses/LICENSE-2.0
//!
//! Unless required by applicable law or agreed to in writing, software
//! distributed under the License is distributed on an "AS IS" BASIS,
//! WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//! See the License for the specific language governing permissions and
//! limitations under the License.
const std = @import("std");
const composition = @import("draw.zig");
const builtin = @import("builtin");
const glyph = @import("glyph.zig");

/// The input the params and blocks must lie in, and the arena a draw allocates from; the
/// host's tests, which take none from memory, have neither.
const input = if (builtin.target.cpu.arch.isWasm()) @import("bitmap.zig") else struct {
    pub fn holds(_: usize, _: usize, _: usize) bool {
        return true;
    }
};
const arena = if (builtin.target.cpu.arch.isWasm()) @import("arena.zig") else struct {
    pub const allocator = std.testing.allocator;

    pub fn keeps(_: usize, _: u64) bool {
        return true;
    }
};

/// A fill's flag: its vertices placed on quarters of a pixel (scene.ts, SNAP).
pub const SNAP: u32 = 1;
/// A textured fill's flags, how its texture is read (scene.ts, SMOOTH, REPEAT and MIRROR):
/// the four texels about a place mixed, and past its edges repeated or mirrored, else its
/// edge's texels. Repeated where both are set, as the GPU path's sampler is.
pub const SMOOTH: u32 = 2;
pub const REPEAT: u32 = 4;
pub const MIRROR: u32 = 8;
/// A fill the radial fill program draws (scene.ts, RADIAL_FILL): where its row holds a focal
/// point (rows.ts, Rows.radial), its texels are a gradient square's places, and each sample
/// reads its texture's first row at the entry its own place comes to (Radial).
pub const RADIAL: u32 = 16;
/// A drawTriangles mesh, with a float depth in each vertex's colour word.
pub const MESH: u32 = 32;
/// A 3D object's bitmap, interpolated as MESH but sampled like an ordinary smoothed bitmap.
pub const PLANE: u32 = 64;
const fill_flags = SNAP | SMOOTH | REPEAT | MIRROR | RADIAL | MESH | PLANE;
/// A texel's u at or below which a vertex samples the stage's pixel (geometry.ts, TARGET_TEXEL, halved).
const stage_texel: f32 = -5e29;
/// Shade one sample at a time as a reference for constant fills, four rows
/// at once (fillRows) and nearest-neighbour strips (nearestFlat).
pub const EXACT: u32 = 1;
/// rasterDraw's flag: a draw this instance draws alone, no thread sharing its bands, which are
/// then taller (band_samples_alone).
pub const ALONE: u32 = 2;
/// A stage frame's samples averaged together, a single rounding per pixel.
pub const AVERAGE: u32 = 4;

/// The widest and tallest target in samples: a side of 8192 pixels at 4 samples.
const max_side = 32768;
/// The widest and tallest texture: its texels' places are found in 16-bit whole numbers.
const max_texture = 32767;
/// The sub-pixel units no vertex of a polygon on a target is past: a target's side is 2^23 of them at most.
const sane = 1 << 28;
/// Samples a band holds, about 256 KiB of them, so that a band's passes stay in cache.
const band_samples = 65536;
/// And a band of a draw no thread shares (ALONE). Each band a triangle reaches sets its edges and
/// planes up again, which a character's slivers, a few samples each, pay for many times: four
/// times the rows drew bench.ts --avatar 6% faster, --readback 10%, and a megabyte of samples
/// still stays in a core's cache. Shared draws keep the shorter bands, which share out evenly:
/// the avatar's six filtered layers, each a draw of its own, drew 10 to 20% slower in tall ones
/// on four threads.
const band_samples_alone = 262144;

const F4 = @Vector(4, f32);
const I4 = @Vector(4, i32);
const B4 = @Vector(4, u8);

/// Half a unit in the last place of 1: the most one f32 operation on values up to 1 rounds by.
const unit_round: f32 = 1.0 / 16777216.0;
/// The floats SwiftShader takes a normalized byte and a 16-bit channel by.
const inv_255: f32 = 1.0 / 255.0;
const inv_65535: f32 = 1.0 / 65535.0;
/// And a texel's byte, which it holds as a 16-bit channel's high byte.
const inv_ff00: f32 = 1.0 / 65280.0;
/// The float below 1, which SwiftShader keeps a texture's coordinate under.
const below_one: f32 = @bitCast(@as(u32, 0x3f7fffff));

const CLIP_RIGHT: u8 = 1;
const CLIP_TOP: u8 = 2;
const CLIP_LEFT: u8 = 4;
const CLIP_BOTTOM: u8 = 8;
const CLIP_FINITE: u8 = 16;

/// What a draw is drawn into, and how the stage lies on it.
pub const Target = struct {
    /// The bitmap's size in pixels.
    width: u32,
    height: u32,
    /// Samples a side of a pixel: 1, 2 or 4.
    samples: u32,
    /// Sub-pixel bits a vertex' place keeps: 4 or 8.
    bits: u32 = 4,
    /// The fill program's uView: clip space from stage pixels, a scale and an offset each way.
    view: [4]f32,
    /// Its uUnit: Flash's pixels a stage pixel, which SNAP rounds in.
    unit: f32 = 1,
    /// What the target is cleared to: premultiplied ARGB.
    clear: u32 = 0,
    flags: u32 = 0,
    /// The stage fill program's uStage: a sample's centre to the stage's pixels, its x and
    /// its y each moved by the first two, the y first scaled by the third, then both scaled
    /// by the fourth.
    stage: [4]f32 = .{ 0, 0, 1, 1 },
    /// uFrag.w, samples across a Flash pixel, unchanged on entering a layer.
    pixel: f32 = 1,
};

/// A texture: premultiplied RGBA bytes, red first, a row at a time from the top.
pub const Texture = struct {
    texels: []const u8,
    width: u32,
    height: u32,
};

/// What a fill is to the band's stencil, each sample's count of the masks
/// that cover it. A mask's fill draws no colour: pushed, it raises to
/// `depth + 1` the samples it covers that hold `depth`, the count of the
/// masks pushed before it; popped, it lowers to `depth - 1` those that hold
/// `depth`, the count with it. Any other fill is drawn where the samples
/// hold `depth`, the masks it lies within, and with none everywhere,
/// whatever they hold. A count stays within a byte: one raised at 255 or
/// lowered at 0 stays, as GL's.
pub const Stencil = struct {
    depth: u8 = 0,
    op: Op = .keep,

    pub const Op = enum(u2) { keep, push, pop };

    /// Whether the fill reads or writes the stencil at all.
    inline fn used(s: Stencil) bool {
        return s.op != .keep or s.depth != 0;
    }
};

/// A geometry drawn under a row: positions two floats a vertex, colours
/// straight RGBA with red lowest (float depths for MESH and PLANE), indices three a triangle, and the row's
/// 16 floats (rows.ts): the transform, then the colour transform. With a
/// texture, its texels' colours times the vertices', read where the
/// vertices' texels say, two floats a vertex in the texture's texels, or
/// at its first texel's corner with none. A mask's fill (Stencil) is its
/// triangles' coverage alone: its colours, which it may have none of, its
/// texels and its texture are not read.
pub const Fill = struct {
    /// Advanced text supplies its own corners and colours, four vertices per glyph.
    glyphs: []const glyph.Glyph = &.{},

    positions: []const f32,
    colors: []const u32,
    indices: []const u32,
    row: *const [16]f32,
    flags: u32 = 0,
    texels: []const f32 = &.{},
    texture: ?Texture = null,
    stencil: Stencil = .{},
    /// What it is to the draw's layers (LayerOp): drawn into the layer it lies in, or a layer begun or ended.
    op: LayerOp = .fill,
    /// A layer's rectangle of the target, in its samples, where it begins; a fill's scissor
    /// where it is drawn in a blend mode (`blend`), in the samples of the target or layer it
    /// lies in. Nothing of either is drawn outside it.
    rect: Rect = .{},
    /// How a layer is composited as it ends; or a fill drawn straight onto what is below in a
    /// blend mode (render's blendDirect), as its layer would be, its pixel left unrounded.
    blend: ?Blend = null,
    /// Where a layer ends: the samples a side it is halved to before it is composited, each
    /// block of them their mean, as a filtered layer of no filters is at a bitmap's pixels
    /// (render's planChain, HALVE_PASS and BACK_PASS); 1, as drawn. Where a layer with a
    /// `texture` begins: the samples a side each of its texels covers (Held).
    coarse: u8 = 1,

    fn vertexCount(f: *const Fill) usize {
        return if (f.glyphs.len == 0) f.positions.len / 2 else f.glyphs.len * 4;
    }
};

/// A layer begun with a texture (Fill.texture) is begun holding it, each texel over a block of
/// `coarse` samples a side from the layer's corner, and the texture is its rectangle's size in
/// blocks: a filtered layer's output, run at a bitmap's pixels and drawn back a texel a pixel
/// (render's planChain, BACK_PASS), its fills drawn into it after as into any layer. Its texels
/// are premultiplied RGBA bytes, as any texture's.
const Held = struct {
    texture: Texture,
    block: usize,
};

/// A fill, or a layer: begun over its rectangle of the target (`rect`), clear, or holding
/// its texture (Held), and of no masks, the fills after it drawn into it through a view of its own (the fill program's
/// uView and the stage fill program's uStage, the first eight of its `row`) up to the pop
/// that ends it, which composites it onto the target or layer below by its `blend`, through
/// the masks there (its `stencil.depth`), over its rectangle cut to that one's (render's
/// LAYER_PUSH and LAYER_POP). A layer pushed and never popped draws nothing.
pub const LayerOp = enum(u2) { fill, push, pop };

/// A rectangle of samples, from its top left corner.
pub const Rect = struct {
    x: i32 = 0,
    y: i32 = 0,
    width: i32 = 0,
    height: i32 = 0,

    /// Where `a` and `b` both lie; none, at the origin, where they do not meet, so that an
    /// empty cut's corner lies nowhere past either.
    fn cut(a: Rect, b: Rect) Rect {
        const x0 = @max(a.x, b.x);
        const y0 = @max(a.y, b.y);
        const x1 = @min(a.x + a.width, b.x + b.width);
        const y1 = @min(a.y + a.height, b.y + b.height);
        if (x0 >= x1 or y0 >= y1) return .{};
        return .{ .x = x0, .y = y0, .width = x1 - x0, .height = y1 - y0 };
    }
};

/// How a layer's pixel, or a fill's drawn straight in a blend mode, comes onto
/// what is below it, as the WebGL backend's composite program and blending do
/// it (render's webgl/composite.ts and programs.ts' BLEND_FRONT): through GL's
/// blending where it computes the mode, the pixel then alone; else the
/// program's formula of the pixel and what is below, read from a copy of it,
/// whose result replaces it. A layer's pixel is a byte's: its layer is a
/// texture of bytes, read as SwiftShader reads one (`fetch`).
pub const Blend = struct {
    gl: Gl = .over,
    /// BLEND_FRONT's uMode taken apart: the mode, where `gl` is off, and its flags.
    mode: u8 = 0,
    fresh: bool = false,
    solid: bool = false,
    below: u8 = 0,
    /// The row of the layer's colour transform (LAYER_COLOR), or none: a row, not the
    /// transform itself, whose vectors would make every Fill twice as large.
    row: ?*const [16]f32 = null,

    fn transform(b: *const Blend) ?Transform {
        return if (b.row) |row| Transform.of(row) else null;
    }

    /// WebGL's composite paths: the program's formula, fixed blending
    /// (normal, add, screen or multiply), or the separate alpha mask program.
    pub const Gl = enum(u3) { off, over, add, screen, multiply, alpha_mask };
};

/// The blend modes as BLEND_FRONT takes them apart (render's scene.ts).
const MULTIPLY = 2;
const SCREEN = 3;
const LIGHTEN = 4;
const DARKEN = 5;
const DIFFERENCE = 6;
const ADD = 7;
const SUBTRACT = 8;
const INVERT = 9;
const ALPHA = 10;
const ERASE = 11;
const OVERLAY = 12;
const HARDLIGHT = 13;
/// How a pixel in a layer drawn for its blend mode alone reads what is below (scene.ts).
const BELOW_INVERTED = 1;
const BELOW_SUBTRACTED = 2;
const BELOW_CLEARED = 3;
/// The deepest layers nest, within the target: what a draw nests deeper is refused.
const max_layers = 4096;
/// How far a layer's corner may lie from the target's, in samples.
const max_offset = 1 << 24;

/// The target in samples, and the numbers SwiftShader places a vertex on it by.
const Viewport = struct {
    w: i32,
    h: i32,
    bits: u5,
    /// Sub-pixel units a sample, and one less.
    f: i32,
    mask: i32,
    inv_f: f32,
    wxf: f32,
    hxf: f32,
    x0xf: f32,
    y0xf: f32,

    fn of(t: *const Target) Viewport {
        const w = t.width * t.samples;
        const h = t.height * t.samples;
        const f: f32 = @floatFromInt(@as(u32, 1) << @intCast(t.bits));
        // Half the viewport, and its middle less the half sample that puts a sample's centre on a whole number.
        const half_w = 0.5 * @as(f32, @floatFromInt(w));
        const half_h = 0.5 * @as(f32, @floatFromInt(h));
        return .{
            .w = @intCast(w),
            .h = @intCast(h),
            .bits = @intCast(t.bits),
            .f = @as(i32, 1) << @intCast(t.bits),
            .mask = (@as(i32, 1) << @intCast(t.bits)) - 1,
            .inv_f = 1.0 / f,
            .wxf = half_w * f,
            .hxf = half_h * f,
            .x0xf = half_w * f - f / 2,
            .y0xf = half_h * f - f / 2,
        };
    }

    /// A clip-space point on the target, in sub-pixel units from the first sample's centre.
    fn project(v: *const Viewport, x: f32, y: f32, w: f32) [2]i32 {
        const rhw: f32 = if (w != 0) 1.0 / w else 1.0;
        return .{
            roundClamped(v.x0xf + (x * rhw) * v.wxf),
            roundClamped(v.y0xf + (y * rhw) * v.hxf),
        };
    }
};

/// To the nearest whole number, a half to the even one, as GLSL's roundEven and SSE's conversion.
fn roundEven(x: f32) f32 {
    const whole: f32 = 8388608.0;
    const a = @abs(x);
    // Whole already, or not a number.
    if (!(a < whole)) return x;

    return std.math.copysign((a + whole) - whole, x);
}

/// roundEven as an int, the floats past an int's range kept within it as SwiftShader keeps them.
fn roundClamped(x: f32) i32 {
    if (!(x > -2147483648.0)) return std.math.minInt(i32);
    if (x >= 2147483520.0) return 2147483520;

    return @intFromFloat(roundEven(x));
}

/// Within 0 to 1, as the shader's clamp and the blend's: not a number is 0.
inline fn clamp01(v: F4) F4 {
    const zero: F4 = @splat(0.0);
    const one: F4 = @splat(1.0);
    const low = @select(f32, v > zero, v, zero);
    return @select(f32, low < one, low, one);
}

/// A premultiplied ARGB pixel's bytes as the floats the blend reads a destination by.
inline fn destination(d: u32) F4 {
    const bytes: B4 = @bitCast(d);
    const wide: I4 = bytes;
    return @as(F4, @floatFromInt(wide * @as(I4, @splat(257)))) * @as(F4, @splat(inv_65535));
}

/// A premultiplied source over a destination, as 255ths not yet rounded: `k` is one less the source's alpha.
inline fn over(s: F4, k: F4, d: u32) F4 {
    return clamp01(s + destination(d) * k) * @as(F4, @splat(255.0));
}

/// 255ths within 0 to 255 rounded, a half to even, into a pixel's bytes.
inline fn pack(t: F4) u32 {
    const whole: F4 = @splat(8388608.0);
    const rounded: @Vector(4, u32) = @intFromFloat((t + whole) - whole);
    const bytes: B4 = @intCast(rounded);
    return @bitCast(bytes);
}

/// Whether any of the 255ths lies within `window` of where its rounding turns.
inline fn nearTie(t: F4, window: f32) bool {
    const part = t - @floor(t);
    return @reduce(.Or, @abs(part - @as(F4, @splat(0.5))) <= @as(F4, @splat(window)));
}

/// A straight RGBA colour, red lowest, as floats in a pixel's byte order: blue, green, red, alpha.
inline fn straight(color: u32) F4 {
    const c = F4{
        @floatFromInt((color >> 16) & 0xff),
        @floatFromInt((color >> 8) & 0xff),
        @floatFromInt(color & 0xff),
        @floatFromInt(color >> 24),
    };
    return c * @as(F4, @splat(inv_255));
}

/// A row's colour transform in a pixel's byte order.
const Transform = struct {
    mul: F4,
    add: F4,

    fn of(row: *const [16]f32) Transform {
        return .{
            .mul = .{ row[10], row[9], row[8], row[11] },
            .add = .{ row[14], row[13], row[12], row[15] },
        };
    }

    fn plain(t: *const Transform) bool {
        return @reduce(.And, t.mul == @as(F4, @splat(1))) and
            @reduce(.And, t.add == @as(F4, @splat(0)));
    }

    /// The fragment shader on a straight colour: transformed, clamped, premultiplied.
    inline fn shade(t: *const Transform, color: F4) F4 {
        const c = clamp01(color * t.mul + t.add);
        const alpha = c[3];
        return c * F4{ alpha, alpha, alpha, 1.0 };
    }

    /// How far a blended channel's 255ths may lie from those of colours no
    /// further than `drift` from the ones shaded, each operation rounding by
    /// 2^-24 of a value that is 1 at most. Through the transform a channel
    /// is off by the drift scaled and three roundings; premultiplied and
    /// blended, by its own error, alpha's twice (in the product, and in what
    /// is left of the destination) and twelve roundings.
    fn window(t: *const Transform, drift: f32) f32 {
        const mul = @reduce(.Max, @abs(t.mul));
        const add = @reduce(.Max, @abs(t.add));
        const channel = mul * drift + 2.0 * unit_round * (2.0 * mul + add);
        return 255.0 * (3.0 * channel + 12.0 * unit_round);
    }
};

/// A pixel's bytes as SwiftShader reads an RGBA8 texture's by texelFetch, a
/// layer's or the copy of what is below it: each byte the high one of 16
/// bits, times the float nearest 1/65280, as its sampler normalizes them.
inline fn fetch(p: u32) F4 {
    const bytes: B4 = @bitCast(p);
    const wide: I4 = bytes;
    return @as(F4, @floatFromInt(wide * @as(I4, @splat(256)))) * @as(F4, @splat(inv_ff00));
}

/// GLSL's max and min as SwiftShader's: the second operand where the comparison fails.
inline fn maxOf(x: F4, y: F4) F4 {
    return @select(f32, x > y, x, y);
}

inline fn minOf(x: F4, y: F4) F4 {
    return @select(f32, x < y, x, y);
}

/// BLEND_FRONT's straight colour: divided by its alpha, or nothing where that is none.
inline fn unmultiplied(c: F4) F4 {
    return if (c[3] > 0.0) c / @as(F4, @splat(c[3])) else @splat(0.0);
}

/// BLEND_FRONT's hardlight: a multiply below a half of `cf`, a screen from it, chosen by
/// GLSL's mix of the two by step, which SwiftShader computes as `a * (y - x) + x`.
inline fn hardlight(cb: F4, cf: F4) F4 {
    const one: F4 = @splat(1.0);
    const two: F4 = @splat(2.0);
    const multiply = two * cb * cf;
    const screen = one - two * (one - cb) * (one - cf);
    const a = @select(f32, cf < @as(F4, @splat(0.5)), @as(F4, @splat(0.0)), one);
    return a * (screen - multiply) + multiply;
}

/// A pixel left clear by an erase or an alpha blend in a layer drawn for its blend mode alone:
/// clear but for a red no premultiplied colour has (BLEND_FRONT's DRAWN_CLEAR).
const drawn_clear = F4{ 0, 0, inv_255, 0 };
const drawn_below: f32 = 0.5 / 255.0;

/// BLEND_FRONT's `drawn`: a pixel so cleared marked as one, where the layer is fresh.
inline fn markDrawn(c: F4, fresh: bool) F4 {
    return if (fresh and c[3] < drawn_below) drawn_clear else c;
}

/// Blend's arithmetic, each operation an f32's in the shader's order, as
/// SwiftShader computes it, with no fused multiply-add.
const Blending = struct {
    /// `front`, a premultiplied pixel, onto `d`, the pixel below: the pixel written. Its
    /// layer's colour transform first, on its straight colour where it covers anything
    /// (LAYER_COLOR); then GL's blending of it and the bytes below, read as the blend reads a
    /// destination, or the program's formula of it and those bytes read as a texture's; the
    /// result rounded once to bytes, a half to even.
    inline fn apply(b: *const Blend, transform: ?Transform, front_in: F4, d: u32) u32 {
        var front = front_in;
        if (transform) |*t| {
            if (front[3] > 0.0) {
                var s = front / @as(F4, @splat(front[3]));
                s[3] = front[3];
                front = t.shade(s);
            }
        }

        const one: F4 = @splat(1.0);
        const scale: F4 = @splat(255.0);
        const k: F4 = @splat(1.0 - front[3]);
        return pack(scale * clamp01(switch (b.gl) {
            .over => front + destination(d) * k,
            .add => front + destination(d),
            .screen => front + destination(d) * (one - front),
            .multiply => blk: {
                // DST_COLOR for the colour, ONE for the alpha; ONE_MINUS_SRC_ALPHA below both.
                const dst = destination(d);
                var src = front * dst;
                src[3] = front[3];
                break :blk src + dst * k;
            },
            .alpha_mask => {
                // maskedCompositeFragment keeps d at full alpha and floors d * m / 256 otherwise.
                const m = pack(scale * clamp01(front)) >> 24;
                if (m == 255) return d;
                const bytes: B4 = @bitCast(d);
                const wide: U4 = bytes;
                const masked: B4 = @intCast((wide * @as(U4, @splat(m))) >> @splat(8));
                return @bitCast(masked);
            },
            .off => formula(b, front, fetch(d)),
        }));
    }

    /// BLEND_FRONT's formula of `front` and `back`, what is below as a texture's bytes read.
    fn formula(b: *const Blend, front: F4, below: F4) F4 {
        const zero: F4 = @splat(0.0);
        const one: F4 = @splat(1.0);
        // Normal's, layer's, screen's and add's pixel is the layer's alone: GL's blending computes those.
        if (b.below == 0 and (b.mode == 0 or b.mode == 1 or b.mode == SCREEN or b.mode == ADD)) return front;
        if (b.fresh and @reduce(.And, below == zero)) return front;
        if (b.below != 0 and front[3] == 0.0 and !b.solid) return below;

        var back = below;
        if (back[3] == 0.0 or b.below == BELOW_CLEARED) {
            back = zero;
        } else if (b.below == BELOW_INVERTED) {
            back = @splat(back[3]);
        } else if (b.below == BELOW_SUBTRACTED) {
            back = .{ 0, 0, 0, back[3] };
        }

        const fa: F4 = @splat(front[3]);
        const ba: F4 = @splat(back[3]);
        const cb = unmultiplied(back);
        const cf = unmultiplied(front);
        const mixed = switch (b.mode) {
            MULTIPLY => cb * cf,
            LIGHTEN => maxOf(cb, cf),
            DARKEN => minOf(cb, cf),
            DIFFERENCE => @abs(cb - cf),
            OVERLAY => hardlight(cf, cb),
            HARDLIGHT => hardlight(cb, cf),
            ADD => return minOf(front + back, one),
            SCREEN => return front + back * (one - front),
            SUBTRACT => {
                var c = maxOf(back - front, zero);
                c[3] = minOf(fa + ba, one)[3];
                return c;
            },
            INVERT => {
                var c = (one - back) * fa + back * (one - fa);
                c[3] = front[3] + back[3] * (1.0 - front[3]);
                return c;
            },
            ALPHA => return markDrawn(if (front[3] > 0.0 or b.solid) back * fa else back, b.fresh),
            ERASE => return markDrawn(back * (one - fa), b.fresh),
            else => return front + back * (one - fa),
        };

        var c = (front * (one - ba) + back * (one - fa)) + @as(F4, @splat(front[3] * back[3])) * mixed;
        c[3] = front[3] + back[3] * (1.0 - front[3]);
        return c;
    }
};

/// A triangle's setup as SwiftShader's: its vertices from the first, a
/// sample apart, and the matrix its plane equations are made with.
const Setup = struct {
    x0: f32,
    y0: f32,
    m: [3][2]f32,

    fn of(v: *const Viewport, p: *const [3][2]i32, first: u8) Setup {
        const a = p[first];
        const b = p[(first + 1) % 3];
        const c = p[(first + 2) % 3];
        const x1 = v.inv_f * @as(f32, @floatFromInt(b[0] -% a[0]));
        const y1 = v.inv_f * @as(f32, @floatFromInt(b[1] -% a[1]));
        const x2 = v.inv_f * @as(f32, @floatFromInt(c[0] -% a[0]));
        const y2 = v.inv_f * @as(f32, @floatFromInt(c[1] -% a[1]));
        var s: Setup = .{
            .x0 = @as(f32, @floatFromInt(a[0])) * v.inv_f,
            .y0 = @as(f32, @floatFromInt(a[1])) * v.inv_f,
            .m = @splat(@splat(0)),
        };
        const area = x1 * y2 - x2 * y1;
        if (area != 0) {
            const r = 1.0 / area;
            s.m[0] = .{ (y1 - y2) * r, (x2 - x1) * r };
            s.m[1] = .{ y2 * r, -x2 * r };
            s.m[2] = .{ -y1 * r, x1 * r };
        }

        return s;
    }

    /// How far three equal colours, 1 at most, may interpolate from that
    /// colour over samples no further than `ex` and `ey` from the first
    /// vertex. Each column of the matrix sums to nothing but for its
    /// entries' rounding, 2^-24 of each: a colour's plane then slopes by 9
    /// of those of the largest entry at most, and w's, which the colour is
    /// divided by, by 6; the sums and the division round 6 times more.
    fn drift(s: *const Setup, ex: f32, ey: f32) f32 {
        const mx = @max(@abs(s.m[0][0]), @max(@abs(s.m[1][0]), @abs(s.m[2][0])));
        const my = @max(@abs(s.m[0][1]), @max(@abs(s.m[1][1]), @abs(s.m[2][1])));
        return unit_round * (16.0 * (ex * mx + ey * my) + 8.0);
    }
};

/// A triangle's plane equations, and a sample shaded by them.
const Exact = struct {
    a: F4,
    b: F4,
    c: F4,
    wa: f32,
    wb: f32,
    x0: f32,
    y0: f32,
    transform: Transform,
    /// The row's part of each plane, set for a row of samples.
    dv: F4 = undefined,
    dw: f32 = undefined,

    fn of(v: *const Viewport, p: *const [3][2]i32, first: u8, colors: [3]u32, transform: Transform) Exact {
        return from(&Setup.of(v, p, first), first, colors, transform);
    }

    fn from(s: *const Setup, first: u8, colors: [3]u32, transform: Transform) Exact {
        const c0 = straight(colors[first]);
        const c1 = straight(colors[(first + 1) % 3]);
        const c2 = straight(colors[(first + 2) % 3]);
        return varying(s, c0, c1, c2, transform);
    }

    fn varying(s: *const Setup, c0: F4, c1: F4, c2: F4, transform: Transform) Exact {
        return .{
            .a = (c0 * @as(F4, @splat(s.m[0][0])) + c1 * @as(F4, @splat(s.m[1][0]))) + c2 * @as(F4, @splat(s.m[2][0])),
            .b = (c0 * @as(F4, @splat(s.m[0][1])) + c1 * @as(F4, @splat(s.m[1][1]))) + c2 * @as(F4, @splat(s.m[2][1])),
            .c = c0,
            .wa = (s.m[0][0] + s.m[1][0]) + s.m[2][0],
            .wb = (s.m[0][1] + s.m[1][1]) + s.m[2][1],
            .x0 = s.x0,
            .y0 = s.y0,
            .transform = transform,
        };
    }

    fn row(e: *Exact, y: i32) void {
        const yf = @as(f32, @floatFromInt(y)) - e.y0;
        e.dw = 1.0 + yf * e.wb;
        e.dv = e.c + @as(F4, @splat(yf)) * e.b;
    }

    /// Sample x of the row over `d`: the colour interpolated in perspective, w a plane of its own.
    inline fn sample(e: *const Exact, x: i32, d: u32) u32 {
        const s = e.source(x);
        return pack(over(s, @splat(1.0 - s[3]), d));
    }

    /// Sample x of the row's premultiplied colour, not yet blended.
    inline fn source(e: *const Exact, x: i32) F4 {
        return e.transform.shade(e.at(x));
    }

    inline fn at(e: *const Exact, x: i32) F4 {
        const xf = @as(f32, @floatFromInt(x)) - e.x0;
        const w = xf * e.wa + e.dw;
        const rhw = 1.0 / w;
        return (@as(F4, @splat(xf)) * e.a + e.dv) * @as(F4, @splat(rhw));
    }
};

/// A float as an int, towards zero, as SSE converts one: the least int for what is none or past an int.
fn truncated(x: f32) i32 {
    if (!(x >= -2147483648.0 and x < 2147483648.0)) return std.math.minInt(i32);

    return @intFromFloat(x);
}

const Wrap = enum { clamp, repeat, mirror };

/// A texture read as SwiftShader reads an RGBA8 one through textureLod, at
/// a coordinate of 0 to 1 across it.
///
/// Unsmoothed, by its 16-bit path: the coordinate times 65536 cut to a
/// whole number, its low 16 bits a place across the texture (flipped on
/// every other turn where it mirrors, held within one turn where it
/// clamps), and the texel that place times the size, over 65536, cut again.
/// A coordinate below nothing by less than a 65536th is so the first
/// texel's, not the last's, and a texture wider than 65536 texels' worth of
/// places, as none is, would skip texels.
///
/// Smoothed, in floats (ANGLE asks SwiftShader for its precise filtering):
/// the coordinate taken into one turn, times the size, less a half, its
/// whole part the first texel and what is left the second's weight, each
/// pair of texels mixed as `a + f * (b - a)`, across and then down.
///
/// A texel's byte is a 16-bit channel's high byte, so a channel is
/// `byte * 256` times the float nearest 1 / 65280.
const Sampler = struct {
    texels: [*]const u8,
    width: i32,
    height: i32,
    fw: f32,
    fh: f32,
    wrap: Wrap,
    smooth: bool,

    fn of(texture: *const Texture, flags: u32) Sampler {
        return .{
            .texels = texture.texels.ptr,
            .width = @intCast(texture.width),
            .height = @intCast(texture.height),
            .fw = @floatFromInt(texture.width),
            .fh = @floatFromInt(texture.height),
            .wrap = if (flags & REPEAT != 0) .repeat else if (flags & MIRROR != 0) .mirror else .clamp,
            .smooth = flags & SMOOTH != 0,
        };
    }

    /// Coordinate `u`'s place across the texture, 0 to 65535.
    fn turn(u: f32, wrap: Wrap) u32 {
        switch (wrap) {
            .clamp => {
                // Not a number is 0: SSE's maximum gives its second operand.
                const low: f32 = if (u > 0.0) u else 0.0;
                const within: f32 = if (low < 65535.0 / 65536.0) low else 65535.0 / 65536.0;
                return @as(u32, @bitCast(truncated(within * 65536.0))) & 0xffff;
            },
            .mirror => {
                const whole: u32 = @bitCast(truncated(u * 65536.0));
                // The bit that counts turns, spread over the word: an odd turn runs back.
                const flip: u32 = @bitCast(@as(i32, @bitCast(whole << 15)) >> 31);
                return (whole ^ flip) & 0xffff;
            },
            .repeat => return @as(u32, @bitCast(truncated(u * 65536.0))) & 0xffff,
        }
    }

    inline fn nearest(u: f32, size: i32, wrap: Wrap) u32 {
        return (turn(u, wrap) * @as(u32, @intCast(size))) >> 16;
    }

    /// The two texels about coordinate `u` of `size`, and the second's weight.
    fn about(u: f32, size: i32, wrap: Wrap) struct { i32, i32, f32 } {
        var c = u;
        switch (wrap) {
            .clamp => {
                c = if (c > 0.0) c else 0.0;
                c = if (c < below_one) c else below_one;
            },
            .mirror => {
                c = c * 0.5;
                c = 2.0 * @abs(c - roundEven(c));
                c = if (c < below_one) c else below_one;
            },
            .repeat => {
                c = c - @floor(c);
                c = if (c < below_one) c else below_one;
            },
        }

        c = c * @as(f32, @floatFromInt(size));
        c -= 0.5;
        const whole = @floor(c);
        var first = truncated(whole);
        var second = first +% 1;
        if (wrap == .repeat) {
            if (first < 0) first = size - 1;
            if (second >= size) second = 0;
        } else {
            first = @max(first, 0);
            second = @min(second, size - 1);
        }

        // Within the texture whatever the coordinate was, as SwiftShader's are for any that is a number.
        return .{ std.math.clamp(first, 0, size - 1), std.math.clamp(second, 0, size - 1), c - whole };
    }

    /// Texel (x, y)'s bytes as the 16-bit channels SwiftShader widens them to, in a pixel's byte order.
    inline fn texel(s: *const Sampler, x: i32, y: i32) F4 {
        const at = (@as(usize, @intCast(y)) * @as(usize, @intCast(s.width)) + @as(usize, @intCast(x))) * 4;
        const wide = I4{ s.texels[at + 2], s.texels[at + 1], s.texels[at], s.texels[at + 3] } * @as(I4, @splat(256));
        return @floatFromInt(wide);
    }

    /// The texture at (tx, ty) in its texels, which the shader divides by its size: its
    /// premultiplied colour, 0 to 1 a channel, in a pixel's byte order.
    fn read(s: *const Sampler, tx: f32, ty: f32) F4 {
        const u = tx / s.fw;
        const v = ty / s.fh;
        if (!s.smooth) {
            const x = nearest(u, s.width, s.wrap);
            const y = nearest(v, s.height, s.wrap);
            return s.texel(@intCast(x), @intCast(y)) * @as(F4, @splat(inv_ff00));
        }

        const x0, const x1, const fu = about(u, s.width, s.wrap);
        const y0, const y1, const fv = about(v, s.height, s.wrap);
        const c00 = s.texel(x0, y0);
        const c10 = s.texel(x1, y0);
        const c01 = s.texel(x0, y1);
        const c11 = s.texel(x1, y1);
        const upper = c00 + @as(F4, @splat(fu)) * (c10 - c00);
        const lower = c01 + @as(F4, @splat(fu)) * (c11 - c01);
        return (upper + @as(F4, @splat(fv)) * (lower - upper)) * @as(F4, @splat(inv_ff00));
    }
};

/// A radial gradient's row as the radial fill program's vertex shader reads
/// it (fillVertex's vRadial): the focal point, and the least place its ramp
/// is read at, the middle of the row's least entry.
const Radial = struct {
    focal: f32,
    least: f32,

    /// The row's, where the fill is the radial program's and the row holds a focal point.
    fn of(fill: *const Fill) ?Radial {
        const w = fill.row[7];
        if (fill.flags & RADIAL == 0 or !(w > 0.0)) return null;

        const entry = @floor((w - 1.0) / 4.0);
        return .{ .focal = (w - 2.0) - entry * 4.0, .least = entry + 0.5 };
    }

    /// Where p, in the gradient square's place (a unit its radius), lies out
    /// from the focal point (f, 0) to the circle along the ray through it:
    /// radialPlace of render's webgl/programs.ts, each operation an f32's in
    /// the shader's order, a maximum its second operand where either is no
    /// number, as SwiftShader's is.
    fn place(px: f32, py: f32, f: f32) f32 {
        const dx = px - f;
        const ax = @abs(dx);
        const ay = @abs(py);
        const across = if (ax > ay) ax else ay;
        if (across > 1e18) return across;

        const dd = dx * dx + py * py;
        if (dd < 1e-12) return if (f != 0.0) 1.0 else 0.0;

        const fd = f * dx;
        const k = 1.0 - f * f;
        const inner = fd * fd + dd * k;
        const root = @sqrt(if (inner > 0.0) inner else 0.0);
        if (fd <= 0.0) {
            const den = root - fd;
            return if (den > 0.0) dd / den else 1.0;
        }

        return if (k > 0.0) (root + fd) / k else 1.0;
    }
};

/// A fill's vertex's texel as the vertex shader passes it on: its own; on
/// its row's line (rows.ts, Rows.line) where the row names one, unless the
/// row is a radial gradient's; or where it samples the stage's pixel its
/// place on the stage, which only a triangle whose last vertex does not
/// sample it reads.
fn texelOf(t: *const Target, fill: *const Fill, vertex: u32) [2]f32 {
    const own: [2]f32 = if (fill.texels.len == 0) .{ 0, 0 } else .{ fill.texels[vertex * 2], fill.texels[vertex * 2 + 1] };
    if (!(own[0] <= stage_texel)) {
        const line = fill.row[6];
        const lined = line > 0.0 and !(fill.flags & RADIAL != 0 and fill.row[7] > 0.0);
        return .{ own[0], if (lined) line else own[1] };
    }

    const m = fill.row;
    const ax = fill.positions[vertex * 2];
    const ay = fill.positions[vertex * 2 + 1];
    var px = (m[0] * ax + m[2] * ay) + m[4];
    var py = (m[1] * ax + m[3] * ay) + m[5];
    if (fill.flags & SNAP != 0) {
        const quarter = t.unit * 4.0;
        px = roundEven(px * t.unit * 4.0) / quarter;
        py = roundEven(py * t.unit * 4.0) / quarter;
    }

    return .{ px, py };
}

/// Whether a textured triangle whose last vertex is `last` samples the stage's pixel: the last
/// vertex, GL's provoking one, says.
fn samplesStage(fill: *const Fill, last: u32) bool {
    return fill.texels.len != 0 and fill.texels[last * 2] <= stage_texel;
}

/// A textured triangle's planes, its colours' and its texels', and a sample
/// shaded by them as the fill program's fragment shader shades it: the
/// texel's colour made straight, times the vertices', through the row's
/// colour transform; a clear texel draws nothing.
const Textured = struct {
    planes: Exact,
    ta: [2]f32,
    tb: [2]f32,
    tc: [2]f32,
    /// The row's part of the texels' planes, and its sample row's centre.
    td: [2]f32 = undefined,
    fy: f32 = undefined,
    sampler: Sampler,
    /// Whether the texel is the stage's pixel under the sample, and the target's uStage.
    on_stage: bool,
    stage: [4]f32,
    /// Whether the texels are a radial gradient's places, which `sample` takes to its ramp:
    /// its focal point, the least place it reads, and the line it reads it on.
    radial: bool,
    focal: f32,
    least: f32,
    line: f32,

    fn of(v: *const Viewport, t: *const Target, fill: *const Fill, poly: *const Poly, colors: [3]u32, transform: Transform, texture: *const Texture) Textured {
        const s = Setup.of(v, &poly.p0, poly.first);
        const corners = [3]u32{ fill.indices[poly.tri], fill.indices[poly.tri + 1], fill.indices[poly.tri + 2] };
        const on_stage = samplesStage(fill, corners[2]);
        const t0 = texelOf(t, fill, corners[poly.first]);
        const t1 = texelOf(t, fill, corners[(poly.first + 1) % 3]);
        const t2 = texelOf(t, fill, corners[(poly.first + 2) % 3]);
        // The fragment shader takes a place to the ramp where the least it reads is above 0
        // (radialAt), on the row's line or, with none, the middle of a texture of its own.
        const radial = Radial.of(fill);
        const line = fill.row[6];
        return .{
            .planes = Exact.from(&s, poly.first, colors, transform),
            .ta = .{
                (t0[0] * s.m[0][0] + t1[0] * s.m[1][0]) + t2[0] * s.m[2][0],
                (t0[1] * s.m[0][0] + t1[1] * s.m[1][0]) + t2[1] * s.m[2][0],
            },
            .tb = .{
                (t0[0] * s.m[0][1] + t1[0] * s.m[1][1]) + t2[0] * s.m[2][1],
                (t0[1] * s.m[0][1] + t1[1] * s.m[1][1]) + t2[1] * s.m[2][1],
            },
            // The first vertex' own but for a vertex whose texel is no finite number, which
            // SwiftShader's sum takes in, times nothing: no number then, across the triangle.
            .tc = .{
                (t0[0] * 1.0 + t1[0] * 0.0) + t2[0] * 0.0,
                (t0[1] * 1.0 + t1[1] * 0.0) + t2[1] * 0.0,
            },
            .sampler = Sampler.of(texture, fill.flags),
            .on_stage = on_stage,
            .stage = t.stage,
            .radial = !on_stage and radial != null and radial.?.least > 0.0,
            .focal = if (radial) |r| r.focal else 0,
            .least = if (radial) |r| r.least else 0,
            .line = if (line > 0.0) line else 0.5,
        };
    }

    fn row(e: *Textured, y: i32) void {
        e.planes.row(y);
        const yf = @as(f32, @floatFromInt(y)) - e.planes.y0;
        e.td = .{ e.tc[0] + yf * e.tb[0], e.tc[1] + yf * e.tb[1] };
        e.fy = @as(f32, @floatFromInt(y)) + 0.5;
    }

    /// Sample x of the row over `d`.
    inline fn sample(e: *const Textured, x: i32, d: u32) u32 {
        const s = e.source(x, true) orelse return d;
        return pack(over(s, @splat(1.0 - s[3]), d));
    }

    /// Sample x of the row's premultiplied colour, not yet blended; none where its texel is clear.
    /// `hot` in a fill's samples' loop, which keeps the texture's read inlined there: with a
    /// second caller, a blend's fill drawn straight, it went out of line, and a bitmap's sample
    /// cost 24.2 ns for 23.3.
    inline fn source(e: *const Textured, x: i32, comptime hot: bool) ?F4 {
        const xf = @as(f32, @floatFromInt(x)) - e.planes.x0;
        const w = xf * e.planes.wa + e.planes.dw;
        const rhw = 1.0 / w;
        const color = (@as(F4, @splat(xf)) * e.planes.a + e.planes.dv) * @as(F4, @splat(rhw));
        var tx: f32 = undefined;
        var ty: f32 = undefined;
        if (e.on_stage) {
            // The stage's pixel under the sample's centre, a sixty-fourth on (stageFillFragment).
            const fx = ((@as(f32, @floatFromInt(x)) + 0.5) + e.stage[0]) * e.stage[3];
            const fy = (e.stage[1] + e.stage[2] * e.fy) * e.stage[3];
            tx = @floor(fx + 1.0 / 64.0) + 0.5;
            ty = @floor(fy + 1.0 / 64.0) + 0.5;
        } else {
            tx = (xf * e.ta[0] + e.td[0]) * rhw;
            ty = (xf * e.ta[1] + e.td[1]) * rhw;
        }

        if (e.radial) {
            // A radial gradient's place out from the focal point, taken to the ramp's entry,
            // rounded to the nearest by the half added (radialAt), and no lower than the row's
            // least: the least too where the place is no number, as SwiftShader's maximum gives
            // its second operand. Here, not in a loop of its own, so that the texture is read
            // from one place alone, which the compiler then keeps in the samples' loop.
            const entry = Radial.place(tx, ty, e.focal) * 256.0 + 0.5;
            tx = if (entry > e.least) entry else e.least;
            ty = e.line;
        }

        const texel = @call(if (hot) .always_inline else .never_inline, Sampler.read, .{ &e.sampler, tx, ty });
        const alpha = texel[3];
        if (alpha == 0.0) return null;

        var straight_color = texel / @as(F4, @splat(alpha)) * color;
        straight_color[3] = alpha * color[3];
        return e.planes.transform.shade(straight_color);
    }
};

/// What is left of a triangle to fill: a polygon on the target, in sub-pixel units.
const Poly = struct {
    /// The triangle's own vertices, unclipped, which its colours' planes are set up from.
    p0: [3][2]i32,
    /// The sample rows it reaches, within the target.
    y_min: i32,
    y_max: i32,
    /// Where its vertices are among the clipped ones, where it was clipped.
    verts: u32,
    fill: u32,
    /// Its first index among its fill's.
    tri: u32,
    /// How far its colour may drift where its vertices' are one (Setup.drift).
    drift: f32,
    /// Its vertices' count: 3, the triangle's own, unless clipped.
    n: u8,
    clipped: bool,
    /// Whether its vertices run so that edges going down are its left ones.
    forward: bool,
    /// The vertex SwiftShader sets its planes up from: the least in clip y, but for ties.
    first: u8,
    flat: bool,
    /// A textured fill outside masks that doesn't sample the stage. Its
    /// samples can be shaded four rows at a time or in nearest strips.
    lanes: bool = false,
    /// What it is: a fill's, one's within masks, or a mask's (Stencil); or where a layer is
    /// pushed or popped (LayerOp), of no triangle, its rows the layer's.
    kind: enum(u8) { none, tested, mask, glyphs, push, pop },
};

const Error = error{ OutOfMemory, InvalidParams };

/// The triangles' polygons, as the first pass leaves them for the bands.
const Scene = struct {
    gpa: std.mem.Allocator,
    polys: []Poly,
    count: usize = 0,
    clipped: [][2]i32 = &.{},
    clipped_count: usize = 0,

    fn vertices(s: *const Scene, p: *const Poly) []const [2]i32 {
        return if (p.clipped) s.clipped[p.verts..][0..p.n] else &p.p0;
    }

    fn keep(s: *Scene, points: []const [2]i32) Error!u32 {
        if (s.clipped_count + points.len > s.clipped.len) {
            const size = @max(64, s.clipped.len * 2);
            s.clipped = if (s.clipped.len == 0) try s.gpa.alloc([2]i32, size) else try s.gpa.realloc(s.clipped, size);
        }

        const at = s.clipped_count;
        @memcpy(s.clipped[at..][0..points.len], points);
        s.clipped_count += points.len;
        return @intCast(at);
    }
};

/// A fill's vertices through the vertex shader, onto the target.
const Vertices = struct {
    x: []f32,
    y: []f32,
    at: [][2]i32,
    flags: []u8,
};

fn place(v: *const Viewport, t: *const Target, fill: *const Fill, out: *const Vertices) void {
    const m = fill.row;
    const snap = fill.flags & SNAP != 0;
    const quarter = t.unit * 4.0;
    if (fill.glyphs.len != 0) {
        for (fill.glyphs, 0..) |*g, k| {
            for (g.corners, 0..) |p, j| {
                const x = (p[0] / t.unit) * t.view[0] + t.view[2];
                const y = (p[1] / t.unit) * t.view[1] + t.view[3];
                projectCorner(v, out, k * 4 + j, x, y);
            }
        }
        return;
    }
    for (0..fill.positions.len / 2) |i| {
        const ax = fill.positions[i * 2];
        const ay = fill.positions[i * 2 + 1];
        var px = (m[0] * ax + m[2] * ay) + m[4];
        var py = (m[1] * ax + m[3] * ay) + m[5];
        if (snap) {
            px = roundEven(px * t.unit * 4.0) / quarter;
            py = roundEven(py * t.unit * 4.0) / quarter;
        }

        const x = px * t.view[0] + t.view[2];
        const y = py * t.view[1] + t.view[3];
        projectCorner(v, out, i, x, y);
    }
}

inline fn projectCorner(v: *const Viewport, out: *const Vertices, i: usize, x: f32, y: f32) void {
    const most = std.math.floatMax(f32);
    var flags: u8 = 0;
    if (1.0 < x) flags |= CLIP_RIGHT;
    if (1.0 < y) flags |= CLIP_TOP;
    if (!(-1.0 <= x)) flags |= CLIP_LEFT;
    if (!(-1.0 <= y)) flags |= CLIP_BOTTOM;
    if (@abs(x) <= most and @abs(y) <= most) flags |= CLIP_FINITE;
    out.x[i] = x;
    out.y[i] = y;
    out.flags[i] = flags;
    out.at[i] = v.project(x, y, 1.0);
}

/// The most vertices a triangle cut by four sides has. A cut keeps the
/// vertices inside and adds two where the polygon leaves, each time past a
/// vertex of its own, so one vertex at most for every two it had: 3, then
/// 4, 6, 9 and 13. A convex polygon leaves once and ends at 7, but one cut
/// in f32 is not held to be convex.
const clip_points = 16;

/// A polygon in clip space, cut by the target's four sides in turn.
const Clip = struct {
    points: [2][clip_points][3]f32 = undefined,
    n: usize = 0,
    side: usize = 0,

    /// What lies where `distance` is not negative: a vertex where an edge
    /// leaves, found from its end inside to its end outside either way
    /// round, so that two triangles sharing the edge find the same one.
    fn cut(c: *Clip, comptime axis: usize, comptime sign: f32) void {
        const from = &c.points[c.side];
        const to = &c.points[1 - c.side];
        var t: usize = 0;
        for (0..c.n) |i| {
            const j = if (i == c.n - 1) 0 else i + 1;
            const di = from[i][2] + sign * from[i][axis];
            const dj = from[j][2] + sign * from[j][axis];
            if (di >= 0) {
                to[t] = from[i];
                t += 1;
                if (dj < 0) {
                    to[t] = crossing(&from[i], &from[j], di, dj);
                    t += 1;
                }
            } else if (dj > 0) {
                to[t] = crossing(&from[j], &from[i], dj, di);
                t += 1;
            }
        }

        c.n = t;
        c.side = 1 - c.side;
    }

    fn crossing(in: *const [3]f32, out: *const [3]f32, di: f32, dj: f32) [3]f32 {
        const r = 1.0 / (dj - di);
        return .{
            (dj * in[0] - di * out[0]) * r,
            (dj * in[1] - di * out[1]) * r,
            (dj * in[2] - di * out[2]) * r,
        };
    }
};

/// A fill's triangles set up: rejected, clipped, and their polygons kept.
fn setup(v: *const Viewport, scene: *Scene, fill: *const Fill, index: u32, verts: *const Vertices) Error!void {
    const count = fill.vertexCount();
    const masking = fill.stencil.op != .keep;
    var i: usize = 0;
    while (i + 3 <= fill.indices.len) : (i += 3) {
        const ia = fill.indices[i];
        const ib = fill.indices[i + 1];
        const ic = fill.indices[i + 2];
        if (ia >= count or ib >= count or ic >= count) continue;

        const all = verts.flags[ia] & verts.flags[ib] & verts.flags[ic];
        const any = verts.flags[ia] | verts.flags[ib] | verts.flags[ic];
        // Past one side with all three, or not finite.
        if (all != CLIP_FINITE) continue;

        var poly: Poly = .{
            .p0 = .{ verts.at[ia], verts.at[ib], verts.at[ic] },
            .y_min = 0,
            .y_max = 0,
            .verts = 0,
            .fill = index,
            .tri = @intCast(i),
            .drift = 0,
            .n = 3,
            .clipped = false,
            .forward = false,
            .first = 0,
            // A textured one's colour is each sample's own; a mask's fill has none.
            .flat = !masking and fill.glyphs.len == 0 and fill.texture == null and fill.colors[ia] == fill.colors[ib] and fill.colors[ia] == fill.colors[ic],
            .kind = if (fill.glyphs.len != 0) .glyphs else if (masking) .mask else if (fill.stencil.depth != 0) .tested else .none,
        };

        // Which way round, from the triangle's own vertices, in f32 as SwiftShader finds it:
        // it holds them from the last, GL's provoking vertex, on.
        const x0: f32 = @floatFromInt(poly.p0[2][0]);
        const y0: f32 = @floatFromInt(poly.p0[2][1]);
        const x1: f32 = @floatFromInt(poly.p0[0][0]);
        const y1: f32 = @floatFromInt(poly.p0[0][1]);
        const x2: f32 = @floatFromInt(poly.p0[1][0]);
        const y2: f32 = @floatFromInt(poly.p0[1][1]);
        poly.forward = ((y0 - y2) * x1 + (y2 - y1) * x0) + (y1 - y0) * x2 > 0;

        var points: [clip_points][2]i32 = undefined;
        var n: usize = 3;
        if (any != CLIP_FINITE) {
            var clip: Clip = .{ .n = 3 };
            clip.points[0][0] = .{ verts.x[ia], verts.y[ia], 1.0 };
            clip.points[0][1] = .{ verts.x[ib], verts.y[ib], 1.0 };
            clip.points[0][2] = .{ verts.x[ic], verts.y[ic], 1.0 };
            if (any & CLIP_LEFT != 0) clip.cut(0, 1.0);
            if (clip.n >= 3 and any & CLIP_RIGHT != 0) clip.cut(0, -1.0);
            if (clip.n >= 3 and any & CLIP_TOP != 0) clip.cut(1, -1.0);
            if (clip.n >= 3 and any & CLIP_BOTTOM != 0) clip.cut(1, 1.0);
            if (clip.n < 3) continue;

            n = clip.n;
            for (0..n) |k| {
                const p = &clip.points[clip.side][k];
                points[k] = v.project(p[0], p[1], p[2]);
            }

            poly.clipped = true;
            poly.n = @intCast(n);
        } else {
            points[0..3].* = poly.p0;
        }

        var y_min = points[0][1];
        var y_max = points[0][1];
        var x_min = points[0][0];
        var x_max = points[0][0];
        for (points[1..n]) |p| {
            y_min = @min(y_min, p[1]);
            y_max = @max(y_max, p[1]);
            x_min = @min(x_min, p[0]);
            x_max = @max(x_max, p[0]);
        }

        poly.y_min = @max((y_min +% v.mask) >> v.bits, 0);
        poly.y_max = @min((y_max +% v.mask) >> v.bits, v.h);
        if (poly.y_min >= poly.y_max) continue;

        // The planes are set up from the vertex least in clip y. SwiftShader, holding the
        // vertices from the last on, turns them once for each of the other two that is the
        // least, one way and the other: where both are, it stays at the last.
        const least = @min(verts.y[ia], @min(verts.y[ib], verts.y[ic]));
        const one = least == verts.y[ia];
        const two = least == verts.y[ib];
        poly.first = if (one == two) 2 else if (one) 0 else 1;

        if (poly.flat) {
            const s = Setup.of(v, &poly.p0, poly.first);
            const left: f32 = @floatFromInt(x_min >> v.bits);
            const right: f32 = @floatFromInt((x_max +% v.mask) >> v.bits);
            const top: f32 = @floatFromInt(poly.y_min);
            const bottom: f32 = @floatFromInt(poly.y_max);
            const ex = @max(@abs(left - s.x0), @abs(right - s.x0)) + 1.0;
            const ey = @max(@abs(top - s.y0), @abs(bottom - s.y0)) + 1.0;
            // Vertices at the ends of an int's range bound nothing: no window is one of any width.
            const far = x_min < -sane or x_max > sane or y_min < -sane or y_max > sane;
            poly.drift = if (far) std.math.inf(f32) else s.drift(ex, ey);
        }

        // A fill of one colour stays with fillPoly: four rows of it at a time drew bench.ts
        // --pen's translucent dots 6% slower and --avatar's fills no faster, as its sample costs
        // too little for the lanes to win back what walking four spans at once costs.
        if (poly.kind == .none and fill.blend == null and fill.texture != null) {
            poly.lanes = !samplesStage(fill, ic);
        }

        if (poly.clipped) poly.verts = try scene.keep(points[0..n]);
        scene.polys[scene.count] = poly;
        scene.count += 1;
    }
}

/// A band of the target, or of a layer on it: its sample rows, and each row's span of the
/// polygon being filled. A layer's rows and columns are its own, from its corner, which lies
/// at `x` of the target's columns and `top` rows above the band's first; it keeps the
/// target's samples' places, `width` a row, so that it lies on what it is composited onto.
const Band = struct {
    samples: []u32,
    /// Each sample's count of the masks that cover it, in a draw with masks; else none.
    stencil: []u8,
    left: []i32,
    right: []i32,
    /// Its first sample row, and the one past its last.
    top: i32,
    bottom: i32,
    width: usize,
    /// Where its first column lies among the target's, and the columns of its own a span is
    /// kept within: the target's.
    x: i32 = 0,
    lo: i32 = 0,
    hi: i32 = 0,

    fn row(b: *const Band, y: i32) []u32 {
        return b.samples[@as(usize, @intCast(y - b.top)) * b.width ..][0..b.width];
    }

    fn counts(b: *const Band, y: i32) []u8 {
        return b.stencil[@as(usize, @intCast(y - b.top)) * b.width ..][0..b.width];
    }
};

/// An edge's rows within [from, to) of the band given where it crosses
/// each sample row's centres: the first sample at or past it, as an edge on
/// a centre takes it for a left edge and leaves it for a right one.
fn edge(v: *const Viewport, band: *Band, from: i32, to: i32, a: [2]i32, b: [2]i32) void {
    if (a[1] == b[1]) return;

    const down = a[1] < b[1];
    const p = if (down) a else b;
    const q = if (down) b else a;
    const low = @max((p[1] +% v.mask) >> v.bits, from);
    const high = @min((q[1] +% v.mask) >> v.bits, to);
    if (low >= high) return;

    // The sample at or past the crossing is ceil((p.x * dy + dx *
    // (y * f - p.y)) / (dy * f)). Add dy * f - 1 to take the floor.
    // The numerator grows by dx * f per row, so we can shift both it
    // and the divisor right by bits once, even for a negative slope.
    const dx: i64 = @as(i64, q[0]) - p[0];
    const dy: i64 = @as(i64, q[1]) - p[1];

    // Keep the wrapping arithmetic for vertices clamped to the ends of an int.
    const start = (@as(i64, p[0]) *% dy +% dx *% (@as(i64, low) * v.f - p[1])) +% (dy * v.f - 1);
    const num = start >> v.bits;
    const into = if (down) band.left else band.right;
    const top = band.top;

    // The half unit leaves room for converting to fixed point without
    // changing any floor. See docs/cpu-raster.md for the error bound.
    if (@abs(p[0]) < 1 << 23 and @abs(q[0]) < 1 << 23 and dy < 1 << 24 and high - low <= 2048) {
        const scale = 0x1p38 / @as(f64, @floatFromInt(dy));
        var pos: i64 = @intFromFloat((@as(f64, @floatFromInt(num)) + 0.5) * scale);
        const delta: i64 = @intFromFloat(@as(f64, @floatFromInt(dx)) * scale);
        const lo = band.lo;
        const hi = band.hi;

        var y = low;
        while (y < high) : (y += 1) {
            into[@intCast(y - top)] = std.math.clamp(@as(i32, @intCast(pos >> 38)), lo, hi);
            pos += delta;
        }
    } else {
        rationalEdge(into[@intCast(low - top)..@intCast(high - top)], band.lo, band.hi, num, dx, dy);
    }
}

/// Outside the fixed-point bounds, carry the remainder of each step.
noinline fn rationalEdge(rows: []i32, lo: i32, hi: i32, num: i64, dx: i64, dy: i64) void {
    var x = @divFloor(num, dy);
    var rest = num - x * dy;
    const step = @divFloor(dx, dy);
    const step_rest = dx - step * dy;
    for (rows) |*column| {
        column.* = @intCast(std.math.clamp(x, lo, hi));
        x += step;
        rest += step_rest;
        if (rest >= dy) {
            rest -= dy;
            x += 1;
        }
    }
}

/// A fill of one colour, where its triangle's own drift cannot turn a rounding.
const Flat = struct {
    /// The premultiplied source, and one less its alpha.
    s: F4,
    k: F4,
    /// How near a rounding's turn a 255th must lie for the drift to reach it.
    window: f32,
    solid: bool,
    /// The pixel a solid one writes, where no channel is near a turn.
    pixel: u32,
    constant: bool,

    fn of(transform: *const Transform, color: u32, drift: f32) Flat {
        const s = transform.shade(straight(color));
        const window = transform.window(drift);
        const solid = s[3] == 1.0;
        const t = s * @as(F4, @splat(255.0));
        return .{
            .s = s,
            .k = @splat(1.0 - s[3]),
            .window = window,
            .solid = solid,
            .pixel = pack(t),
            // A window not below a quarter is no window: also where it is not a number.
            .constant = solid and window < 0.25 and !nearTie(t, window),
        };
    }
};

/// The polygon's span of each sample row of the band from `from` to before
/// `to`, into the band's left and right: the first sample its left edges
/// leave it, and the one past the last its right edges do.
noinline fn spans(v: *const Viewport, scene: *const Scene, band: *Band, poly: *const Poly, from: i32, to: i32) void {
    // Every row in [from, to) separates the lowest and highest vertices.
    // Walking the closed polygon crosses it in both directions. The same
    // half-open edge rule at shared vertices leaves neither side unwritten.
    const first: usize = @intCast(from - band.top);
    const rows: usize = @intCast(to - from);
    const unset = std.math.minInt(i32);
    if (builtin.is_test) {
        @memset(band.left[first..][0..rows], unset);
        @memset(band.right[first..][0..rows], unset);
    }

    const points = scene.vertices(poly);
    const n = points.len;
    for (0..n) |i| {
        const next = if (i + 1 == n) 0 else i + 1;
        const a = if (poly.forward) points[i] else points[next];
        const b = if (poly.forward) points[next] else points[i];
        edge(v, band, from, to, a, b);
    }

    if (builtin.is_test) {
        for (first..first + rows) |row| {
            std.debug.assert(band.left[row] != unset and band.right[row] != unset);
        }
    }
}

/// How many of `counts` from its first on hold `depth`, or with `held` false do not.
fn stretch(counts: []const u8, depth: u8, comptime held: bool) usize {
    const V = @Vector(16, u8);
    const all: V = @splat(depth);
    var i: usize = 0;
    while (i + 16 <= counts.len) : (i += 16) {
        const same: u16 = @bitCast(@as(V, counts[i..][0..16].*) == all);
        const stop = if (held) ~same else same;
        if (stop != 0) return i + @ctz(stop);
    }

    while (i < counts.len and (counts[i] == depth) == held) i += 1;

    return i;
}

/// Each of `counts` that holds `depth` set to `next`, sixteen at a time: left to the compiler,
/// the loop came out a byte at a time.
fn recount(counts: []u8, depth: u8, next: u8) void {
    const V = @Vector(16, u8);
    const from: V = @splat(depth);
    const to: V = @splat(next);
    var i: usize = 0;
    while (i + 16 <= counts.len) : (i += 16) {
        const held: V = counts[i..][0..16].*;
        counts[i..][0..16].* = @select(u8, held == from, to, held);
    }

    while (i < counts.len) : (i += 1) {
        if (counts[i] == depth) counts[i] = next;
    }
}

/// The next stretch of a sample row's samples from `x.*` up to `r` that
/// hold `depth` in their counts, the row's: its first and the one past its
/// last, `x.*` moved there; null with none left.
inline fn nextRun(counts: []const u8, depth: u8, x: *i32, r: i32) ?[2]i32 {
    const from: usize = @intCast(x.*);
    const end: usize = @intCast(r);
    const a = from + stretch(counts[from..end], depth, false);
    if (a == end) return null;

    const b = a + stretch(counts[a..end], depth, true);
    x.* = @intCast(b);
    return .{ @intCast(a), @intCast(b) };
}

/// A nonempty span. The stores overlap for short lengths and at
/// the end, but never reach a sample outside the polygon.
inline fn solidSpan(span: []u32, pixel: u32) void {
    if (span.len < 4) {
        span[0] = pixel;
        span[span.len / 2] = pixel;
        span[span.len - 1] = pixel;
        return;
    }

    const four: U4 = @splat(pixel);
    var i: usize = 0;
    while (i + 4 < span.len) : (i += 4) span[i..][0..4].* = four;
    span[span.len - 4 ..][0..4].* = four;
}

// Flat.constant accounts for the colour transform and interpolation
// drift. Without a mask every span can overwrite its destination.
noinline fn solidRows(band: *const Band, from: i32, to: i32, pixel: u32) void {
    const first: usize = @intCast(from - band.top);
    const end: usize = @intCast(to - band.top);
    for (band.left[first..end], band.right[first..end], first..) |left, right, i| {
        if (left >= right) continue;

        const row = band.samples[i * band.width ..][0..band.width];
        solidSpan(row[@intCast(left + band.x)..@intCast(right + band.x)], pixel);
    }
}

/// Reuse a blend only for whole groups with the same destination.
/// The caller resumes at the first sample of any unmatched group.
noinline fn paintSame(span: []u32, pixel: u32, result: u32) usize {
    const V = @Vector(16, u32);
    const expected: V = @splat(pixel);
    const write: V = @splat(result);
    var i: usize = 0;
    while (i + 16 <= span.len) : (i += 16) {
        const v: V = span[i..][0..16].*;
        if (@reduce(.Or, v ^ expected) != 0) return i;
        span[i..][0..16].* = write;
    }

    return i;
}

/// The polygon's part within the band filled, source over what is there:
/// all of it, or for a fill within masks the samples that hold their count
/// (Stencil), a stretch of them at a time. Except for solidRows, one
/// loop draws both so the compiler keeps the shading in that loop.
fn fillPoly(v: *const Viewport, into: *const Target, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly, exact_only: bool) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    // Spans are found in the band's own columns and walked in the target's.
    const ox = band.x;
    const fill = &fills[poly.fill];
    const masked = poly.kind == .tested;
    const depth = fill.stencil.depth;
    const transform = Transform.of(fill.row);
    const colors = [3]u32{
        fill.colors[fill.indices[poly.tri]],
        fill.colors[fill.indices[poly.tri + 1]],
        fill.colors[fill.indices[poly.tri + 2]],
    };
    if (fill.texture) |*texture| {
        // Set up out of line: inlined here, the samples' loop below came out a tenth slower
        // unsmoothed and a third slower smoothed (27.5 and 52.6 ns a sample for 23.8 and 39.9).
        var textured = @call(.never_inline, Textured.of, .{ v, into, fill, poly, colors, transform, texture });
        var y = from;
        while (y < to) : (y += 1) {
            const at: usize = @intCast(y - band.top);
            const l = band.left[at] + ox;
            const r = band.right[at] + ox;
            if (l >= r) continue;

            textured.row(y);
            var a = l;
            var b = r;
            var x = l;
            while (true) {
                if (masked) {
                    const run = nextRun(band.counts(y), depth, &x, r) orelse break;
                    a = run[0];
                    b = run[1];
                }

                const sx = a - ox;
                for (band.row(y)[@intCast(a)..@intCast(b)], 0..) |*d, k| d.* = textured.sample(sx + @as(i32, @intCast(k)), d.*);
                if (!masked) break;
            }
        }

        return;
    }

    const flat: ?Flat = if (poly.flat and !exact_only) Flat.of(&transform, colors[0], poly.drift) else null;
    if (flat) |f| {
        if (f.constant and !masked) return solidRows(band, from, to, f.pixel);
    }

    // A flat triangle has one transform and one error bound. Any
    // blend clear of a rounding tie holds across its spans and rows.
    var last: u32 = 0;
    var last_out: u32 = 0;
    var have = false;
    var exact: ?Exact = null;
    var y = from;
    while (y < to) : (y += 1) {
        const at: usize = @intCast(y - band.top);
        const l = band.left[at] + ox;
        const r = band.right[at] + ox;
        if (l >= r) continue;

        var a = l;
        var b = r;
        var x = l;
        while (true) {
            if (masked) {
                const run = nextRun(band.counts(y), depth, &x, r) orelse break;
                a = run[0];
                b = run[1];
            }

            const span = band.row(y)[@intCast(a)..@intCast(b)];
            const sx = a - ox;
            shade: {
                if (flat) |f| {
                    if (f.constant) {
                        @memset(span, f.pixel);
                        break :shade;
                    }

                    if (f.window < 0.25 and !f.solid) {
                        const offset = if (span.len >= 32 and have and span[0] == last)
                            paintSame(span, last, last_out)
                        else
                            0;
                        var rowed = false;
                        for (span[offset..], offset..) |*d, k| {
                            if (have and d.* == last) {
                                d.* = last_out;
                                continue;
                            }

                            const t = over(f.s, f.k, d.*);
                            if (nearTie(t, f.window)) {
                                if (exact == null) exact = Exact.of(v, &poly.p0, poly.first, colors, transform);
                                if (!rowed) {
                                    exact.?.row(y);
                                    rowed = true;
                                }

                                d.* = exact.?.sample(sx + @as(i32, @intCast(k)), d.*);
                                continue;
                            }

                            last = d.*;
                            last_out = pack(t);
                            have = true;
                            d.* = last_out;
                        }

                        break :shade;
                    }
                }

                if (exact == null) exact = Exact.of(v, &poly.p0, poly.first, colors, transform);
                exact.?.row(y);
                for (span, 0..) |*d, k| d.* = exact.?.sample(sx + @as(i32, @intCast(k)), d.*);
            }

            if (!masked) break;
        }
    }
}

// Four sample rows at a time. A fill's triangles are mostly slivers, a character's curves
// tessellated: in bench.ts --avatar a span is 1 to 15 samples, three in four of them under 4,
// so lanes along a row would run mostly empty, and the samples' arithmetic, a chain of four
// divisions, waits on itself one sample at a time. Rows next to each other of a sliver have
// spans of much the same length, so each lane takes a sample row and the four walk their spans
// together: every operation is the one-sample path's, in its order, lane for lane, plain SIMD
// with no fused multiply-add, so each sample comes out as that path's to the bit. A lane past
// its span reads and writes a word of scratch, not the band.

const U4 = @Vector(4, u32);
const L4 = @Vector(4, bool);

/// truncated, lane for lane.
inline fn truncated4(x: F4) I4 {
    const inside = (x >= @as(F4, @splat(-2147483648.0))) & (x < @as(F4, @splat(2147483648.0)));
    // Converted only where it lies within an int, as the conversion of any other is undefined.
    const whole: I4 = @intFromFloat(@select(f32, inside, x, @as(F4, @splat(0.0))));
    return @select(i32, inside, whole, @as(I4, @splat(std.math.minInt(i32))));
}

/// roundEven, lane for lane.
inline fn roundEven4(x: F4) F4 {
    const whole: F4 = @splat(8388608.0);
    const a = @abs(x);
    const rounded: U4 = @bitCast((a + whole) - whole);
    const sign = @as(U4, @bitCast(x)) & @as(U4, @splat(0x80000000));
    return @select(f32, a < whole, @as(F4, @bitCast(rounded | sign)), x);
}

/// Each lane's channel `c` of four pixels or texels, a byte of each word, as a float.
inline fn channel4(words: U4, comptime c: u5) F4 {
    return @floatFromInt((words >> @splat(c * 8)) & @as(U4, @splat(0xff)));
}

/// Sampler.turn, lane for lane.
inline fn turn4(u: F4, wrap: Wrap) U4 {
    const turn: F4 = @splat(65536.0);
    const low: U4 = @splat(0xffff);
    switch (wrap) {
        .clamp => {
            const zero: F4 = @splat(0.0);
            const top: F4 = @splat(65535.0 / 65536.0);
            const above = @select(f32, u > zero, u, zero);
            const within = @select(f32, above < top, above, top);
            return @as(U4, @bitCast(truncated4(within * turn))) & low;
        },
        .mirror => {
            const whole: U4 = @bitCast(truncated4(u * turn));
            const flip: U4 = @bitCast(@as(I4, @bitCast(whole << @splat(15))) >> @splat(31));
            return (whole ^ flip) & low;
        },
        .repeat => return @as(U4, @bitCast(truncated4(u * turn))) & low,
    }
}

/// Sampler.about, lane for lane: the two texels about each coordinate, and the second's weight.
const About4 = struct {
    first: U4,
    second: U4,
    weight: F4,

    inline fn of(u: F4, size: i32, wrap: Wrap) About4 {
        const zero: F4 = @splat(0.0);
        const below: F4 = @splat(below_one);
        var c = u;
        switch (wrap) {
            .clamp => {
                c = @select(f32, c > zero, c, zero);
                c = @select(f32, c < below, c, below);
            },
            .mirror => {
                c = c * @as(F4, @splat(0.5));
                c = @as(F4, @splat(2.0)) * @abs(c - roundEven4(c));
                c = @select(f32, c < below, c, below);
            },
            .repeat => {
                c = c - @floor(c);
                c = @select(f32, c < below, c, below);
            },
        }

        c = c * @as(F4, @splat(@floatFromInt(size)));
        c -= @as(F4, @splat(0.5));
        const whole = @floor(c);
        var first = truncated4(whole);
        var second = first +% @as(I4, @splat(1));
        const none: I4 = @splat(0);
        const last: I4 = @splat(size - 1);
        if (wrap == .repeat) {
            first = @select(i32, first < none, last, first);
            second = @select(i32, second >= @as(I4, @splat(size)), none, second);
        } else {
            first = @max(first, none);
            second = @min(second, last);
        }

        // Within the texture whatever the coordinate was, as Sampler.about's.
        const first_in: I4 = @max(none, @min(first, last));
        const second_in: I4 = @max(none, @min(second, last));
        return .{ .first = @bitCast(first_in), .second = @bitCast(second_in), .weight = c - whole };
    }
};

/// Four texels' words, each lane's at its index among the texture's texels: all within the
/// texture, as turn4 and About4 find them.
inline fn texels4(texels: []const u8, index: U4) U4 {
    var words: U4 = undefined;
    inline for (0..4) |k| {
        const at = @as(usize, index[k]) * 4;
        words[k] = std.mem.readInt(u32, texels[at..][0..4], .little);
    }

    return words;
}

/// Sampler.read, lane for lane, with the texture's bytes: B, G, R and A, each four lanes.
inline fn read4(s: *const Sampler, texels: []const u8, comptime smooth: bool, tx: F4, ty: F4) [4]F4 {
    const u = tx / @as(F4, @splat(s.fw));
    const v = ty / @as(F4, @splat(s.fh));
    const width: U4 = @splat(@intCast(s.width));
    const scale: F4 = @splat(256.0);
    const norm: F4 = @splat(inv_ff00);
    // A texel's bytes are R, G, B and A; a pixel's B, G, R and A.
    const order = [4]u5{ 2, 1, 0, 3 };
    var out: [4]F4 = undefined;
    if (!smooth) {
        const height: U4 = @splat(@intCast(s.height));
        const x = (turn4(u, s.wrap) * width) >> @splat(16);
        const y = (turn4(v, s.wrap) * height) >> @splat(16);
        const words = texels4(texels, y * width + x);
        inline for (0..4) |c| out[c] = channel4(words, order[c]) * scale * norm;
        return out;
    }

    const across = About4.of(u, s.width, s.wrap);
    const down = About4.of(v, s.height, s.wrap);
    const w00 = texels4(texels, down.first * width + across.first);
    const w10 = texels4(texels, down.first * width + across.second);
    const w01 = texels4(texels, down.second * width + across.first);
    const w11 = texels4(texels, down.second * width + across.second);
    inline for (0..4) |c| {
        const c00 = channel4(w00, order[c]) * scale;
        const c10 = channel4(w10, order[c]) * scale;
        const c01 = channel4(w01, order[c]) * scale;
        const c11 = channel4(w11, order[c]) * scale;
        const upper = c00 + across.weight * (c10 - c00);
        const lower = c01 + across.weight * (c11 - c01);
        out[c] = (upper + down.weight * (lower - upper)) * norm;
    }

    return out;
}

/// Radial.place, lane for lane: each of its answers found, and the one its branches take kept.
inline fn place4(px: F4, py: F4, f: f32) F4 {
    const zero: F4 = @splat(0.0);
    const one: F4 = @splat(1.0);
    const focal: F4 = @splat(f);
    const dx = px - focal;
    const ax = @abs(dx);
    const ay = @abs(py);
    const across = @select(f32, ax > ay, ax, ay);
    const dd = dx * dx + py * py;
    const fd = focal * dx;
    const k = 1.0 - f * f;
    const inner = fd * fd + dd * @as(F4, @splat(k));
    const root = @sqrt(@select(f32, inner > zero, inner, zero));
    const den = root - fd;
    const inside = @select(f32, den > zero, dd / den, one);
    const outside = if (k > 0.0) (root + fd) / @as(F4, @splat(k)) else one;
    const far = @select(f32, fd <= zero, inside, outside);
    const near = @select(f32, dd < @as(F4, @splat(1e-12)), @as(F4, @splat(if (f != 0.0) 1.0 else 0.0)), far);
    return @select(f32, across > @as(F4, @splat(1e18)), across, near);
}

/// `over` of four premultiplied sources, a channel a vector, onto four pixels: 255ths not yet rounded.
inline fn over4(s: [4]F4, d: U4) [4]F4 {
    const k = @as(F4, @splat(1.0)) - s[3];
    var t: [4]F4 = undefined;
    inline for (0..4) |c| {
        const below = channel4(d, c) * @as(F4, @splat(257.0)) * @as(F4, @splat(inv_65535));
        t[c] = clamp01(s[c] + below * k) * @as(F4, @splat(255.0));
    }

    return t;
}

/// pack, lane for lane.
inline fn pack4(t: [4]F4) U4 {
    const whole: F4 = @splat(8388608.0);
    var pixel: U4 = @splat(0);
    inline for (0..4) |c| {
        const rounded: U4 = @intFromFloat((t[c] + whole) - whole);
        pixel |= rounded << @splat(c * 8);
    }

    return pixel;
}

/// Four sample rows of a band from `y`, those before `to`: where each lane's span starts and
/// ends, in the band's columns, and the longest. A lane past `to` has an empty span.
const Quad = struct {
    left: I4,
    right: I4,
    longest: i32,

    inline fn of(band: *const Band, y: i32, to: i32) Quad {
        var q: Quad = .{ .left = @splat(0), .right = @splat(0), .longest = 0 };
        inline for (0..4) |k| {
            const row = y + @as(i32, k);
            if (row < to) {
                const at: usize = @intCast(row - band.top);
                q.left[k] = band.left[at];
                q.right[k] = band.right[at];
                q.longest = @max(q.longest, q.right[k] - q.left[k]);
            }
        }

        return q;
    }

    /// The words lanes `live` draw at column `x` of their rows, the band's; a lane that is not,
    /// one of `scratch`.
    inline fn words(band: *Band, y: i32, x: I4, live: L4, scratch: *[4]u32) [4]*u32 {
        var at: [4]*u32 = undefined;
        inline for (0..4) |k| {
            at[k] = if (live[k]) &band.row(y + @as(i32, k))[@intCast(x[k] + band.x)] else &scratch[k];
        }

        return at;
    }
};

/// A textured triangle's part within the band, four sample rows at a time: the samples
/// Textured.sample shades one at a time, but the stage's pixel's, which are left to it.
fn texturedRows(comptime smooth: bool, comptime radial: bool, e: *const Textured, texels: []const u8, band: *Band, from: i32, to: i32) void {
    const p = &e.planes;
    const t = &p.transform;
    var y = from;
    while (y < to) : (y += 4) {
        const q = Quad.of(band, y, to);
        if (q.longest <= 0) continue;

        // Each lane's row's part of the planes, as Textured.row finds a row's.
        var yf: F4 = undefined;
        inline for (0..4) |k| yf[k] = @as(f32, @floatFromInt(y + @as(i32, k))) - p.y0;
        const dw = @as(F4, @splat(1.0)) + yf * @as(F4, @splat(p.wb));
        var dv: [4]F4 = undefined;
        inline for (0..4) |c| dv[c] = @as(F4, @splat(p.c[c])) + yf * @as(F4, @splat(p.b[c]));
        const td0 = @as(F4, @splat(e.tc[0])) + yf * @as(F4, @splat(e.tb[0]));
        const td1 = @as(F4, @splat(e.tc[1])) + yf * @as(F4, @splat(e.tb[1]));
        var i: i32 = 0;
        while (i < q.longest) : (i += 1) {
            const x = q.left + @as(I4, @splat(i));
            const live = x < q.right;
            // Textured.source.
            const xf = @as(F4, @floatFromInt(x)) - @as(F4, @splat(p.x0));
            const rhw = @as(F4, @splat(1.0)) / (xf * @as(F4, @splat(p.wa)) + dw);
            var color: [4]F4 = undefined;
            inline for (0..4) |c| color[c] = (xf * @as(F4, @splat(p.a[c])) + dv[c]) * rhw;
            var tx = (xf * @as(F4, @splat(e.ta[0])) + td0) * rhw;
            var ty = (xf * @as(F4, @splat(e.ta[1])) + td1) * rhw;
            if (radial) {
                const entry = place4(tx, ty, e.focal) * @as(F4, @splat(256.0)) + @as(F4, @splat(0.5));
                const least: F4 = @splat(e.least);
                tx = @select(f32, entry > least, entry, least);
                ty = @splat(e.line);
            }

            const texel = read4(&e.sampler, texels, smooth, tx, ty);
            const alpha = texel[3];
            // A clear texel draws nothing.
            const drawn = live & (alpha != @as(F4, @splat(0.0)));
            if (!@reduce(.Or, drawn)) continue;

            var shaded: [4]F4 = undefined;
            inline for (0..3) |c| shaded[c] = clamp01(texel[c] / alpha * color[c] * @as(F4, @splat(t.mul[c])) + @as(F4, @splat(t.add[c])));
            shaded[3] = clamp01(alpha * color[3] * @as(F4, @splat(t.mul[3])) + @as(F4, @splat(t.add[3])));
            inline for (0..3) |c| shaded[c] = shaded[c] * shaded[3];

            var scratch: [4]u32 = @splat(0);
            const at = Quad.words(band, y, x, drawn, &scratch);
            var d: U4 = undefined;
            inline for (0..4) |k| d[k] = at[k].*;
            const out = pack4(over4(shaded, d));
            inline for (0..4) |k| at[k].* = out[k];
        }
    }
}

/// Two channels times k / 255, rounded. Each product plus its rounding
/// bias and high byte fits in 16 bits, so the two lanes stay separate.
inline fn scalePair(d: u32, k: u32) u32 {
    const mask = 0x00ff00ff;
    const p = (d & mask) * k + 0x00800080;
    return ((p + ((p >> 8) & mask)) >> 8) & mask;
}

/// True for a fully opaque span. Only then can another row use its result
/// over a different background. Texels are RGBA, the band holds ARGB words.
fn nearestSpan(src_row: [*]const u8, dest: []u32, columns: []const u16) bool {
    var common: u32 = 0xffffffff;
    for (dest, columns) |*d, x| {
        const word = std.mem.readInt(u32, src_row[@as(usize, x) * 4 ..][0..4], .little);
        const a = word >> 24;
        common &= word;
        if (a == 255) {
            d.* = (word & 0xff00ff00) | ((word & 0xff) << 16) | ((word >> 16) & 0xff);
        } else if (a != 0) {
            // Straightening and clamping then premultiplying gives min(c, a).
            // d * (255 - a) / 255 is at least 1/510 away from a half,
            // more than the shader's f32 roundoff.
            const red = @min(word & 255, a);
            const green = @min((word >> 8) & 255, a);
            const blue = @min((word >> 16) & 255, a);
            const src = (a << 24) | (red << 16) | (green << 8) | blue;
            const inv = 255 - a;
            d.* = src + (scalePair(d.*, inv) | (scalePair(d.* >> 8, inv) << 8));
        }
    }
    return common >> 24 == 255;
}

inline fn nearestColumns(e: *const Textured, x: i32, columns: []u16) void {
    const s = &e.sampler;
    for (columns, 0..) |*column, k| {
        const xf = @as(f32, @floatFromInt(x + @as(i32, @intCast(k)))) - e.planes.x0;
        const tx = xf * e.ta[0] + e.tc[0];
        column.* = @intCast(Sampler.nearest(tx / s.fw, s.width, s.wrap));
    }
}

inline fn nearestRow(e: *const Textured, y: i32) [*]const u8 {
    const s = &e.sampler;
    const yf = @as(f32, @floatFromInt(y)) - e.planes.y0;
    const ty = e.tc[1] + yf * e.tb[1];
    const tile_y = Sampler.nearest(ty / s.fh, s.height, s.wrap);
    return s.texels[tile_y * @as(u32, @intCast(s.width)) * 4 ..];
}

/// For independent axes compute the source x once per column of a dense
/// triangle and y once per row of a strip. The table takes 2 KiB of stack.
fn nearestFlat(e: *const Textured, band: *Band, from: i32, to: i32) void {
    const strip_width = 1024;
    var columns: [strip_width]u16 = undefined;
    const top: usize = @intCast(from - band.top);
    const bottom: usize = @intCast(to - band.top);
    var min_x: i32 = band.hi;
    var max_x: i32 = band.lo;
    var covered: i32 = 0;
    for (band.left[top..bottom], band.right[top..bottom]) |left, right| {
        if (right <= left) continue;
        min_x = @min(min_x, left);
        max_x = @max(max_x, right);
        covered += right - left;
    }
    // A diagonal sliver can cover only a few samples thousands of columns
    // apart. Map just the columns of each span in that case.
    if (covered < max_x - min_x) {
        var y = from;
        while (y < to) : (y += 1) {
            const at: usize = @intCast(y - band.top);
            var x = band.left[at];
            const right = band.right[at];
            if (x >= right) continue;
            const row = nearestRow(e, y);
            while (x < right) : (x += strip_width) {
                const end = @min(x + strip_width, right);
                const cols = columns[0..@intCast(end - x)];
                nearestColumns(e, x, cols);
                _ = nearestSpan(row, band.row(y)[@intCast(x + band.x)..@intCast(end + band.x)], cols);
            }
        }
        return;
    }
    while (min_x < max_x) : (min_x += strip_width) {
        const end_x = @min(max_x, min_x + strip_width);
        const coords = columns[0..@intCast(end_x - min_x)];
        nearestColumns(e, min_x, coords);
        var previous: ?[*]const u8 = null;
        var left: i32 = 0;
        var right: i32 = 0;
        var y = from;
        while (y < to) : (y += 1) {
            const at: usize = @intCast(y - band.top);
            const l = @max(min_x, band.left[at]);
            const r = @min(end_x, band.right[at]);
            if (l >= r) {
                previous = null;
                continue;
            }
            const row = nearestRow(e, y);
            const cols = coords[@intCast(l - min_x)..@intCast(r - min_x)];
            const dest = band.row(y)[@intCast(l + band.x)..@intCast(r + band.x)];
            const a = @max(l, left);
            const b = @min(r, right);
            const all_opaque = if (previous == row and a < b) overlap: {
                const first: usize = @intCast(a - l);
                const end: usize = @intCast(b - l);
                @memcpy(dest[first..end], band.row(y - 1)[@intCast(a + band.x)..@intCast(b + band.x)]);
                // A widening triangle can add samples on both sides.
                const before = first == 0 or nearestSpan(row, dest[0..first], cols[0..first]);
                const after = end == dest.len or nearestSpan(row, dest[end..], cols[end..]);
                break :overlap before and after;
            } else nearestSpan(row, dest, cols);
            left = l;
            right = r;
            previous = if (all_opaque) row else null;
        }
    }
}

fn tryNearest(v: *const Viewport, t: *const Target, scene: *const Scene, band: *Band, poly: *const Poly, fill: *const Fill) bool {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return true;

    const colors: [3]u32 = @splat(0xffffffff);
    inline for (0..3) |c| {
        if (fill.colors[fill.indices[poly.tri + c]] != 0xffffffff) return false;
    }
    const transform = Transform.of(fill.row);
    if (!transform.plain()) return false;
    // Test the actual interpolants. A tiny cross term can change the
    // nearest texel. White vertices give the colour planes w's slopes.
    const texture = &fill.texture.?;
    const e = @call(.never_inline, Textured.of, .{ v, t, fill, poly, colors, transform, texture });
    if (e.ta[1] != 0 or e.tb[0] != 0 or e.planes.wa != 0 or e.planes.wb != 0) return false;
    spans(v, scene, band, poly, from, to);
    @call(.never_inline, nearestFlat, .{ &e, band, from, to });
    return true;
}

/// A textured fill's polygon within the band, its samples shaded four rows at a time (Poly.lanes).
fn fillRows(v: *const Viewport, into: *const Target, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    const fill = &fills[poly.fill];
    const transform = Transform.of(fill.row);
    const colors = [3]u32{
        fill.colors[fill.indices[poly.tri]],
        fill.colors[fill.indices[poly.tri + 1]],
        fill.colors[fill.indices[poly.tri + 2]],
    };
    const texture = &fill.texture.?;
    // Out of line, as fillPoly's.
    const textured = @call(.never_inline, Textured.of, .{ v, into, fill, poly, colors, transform, texture });
    switch (@as(u2, @intFromBool(textured.sampler.smooth)) | @as(u2, @intFromBool(textured.radial)) << 1) {
        0 => texturedRows(false, false, &textured, texture.texels, band, from, to),
        1 => texturedRows(true, false, &textured, texture.texels, band, from, to),
        2 => texturedRows(false, true, &textured, texture.texels, band, from, to),
        3 => texturedRows(true, true, &textured, texture.texels, band, from, to),
    }
}

/// The mesh program (webgl/programs.ts). For drawTriangles the texture runs
/// from the first texel's centre to the last's, with a bias towards
/// zero at ties and whole turns. Even smoothed, the four texels mixed
/// are those within this turn.
const Mesh = struct {
    fn coordinate(uv: f32, size: f32, wrap: Wrap, comptime plane: bool) f32 {
        // A projected bitmap's coordinates are already in texels, with
        // the first texel centred at 0.5. Clamp even a non-finite quotient.
        if (plane) return if (uv > 0.5) @min(uv - 0.5, size - 1) else 0;

        const biased = if (uv == 0) 0 else uv - std.math.copysign(@as(f32, 1.0 / 16384.0), uv);
        // SwiftShader's fract keeps its result below 1. A non-finite
        // varying thus reads the last texel repeated, the first clamped.
        if (wrap == .repeat) {
            const part = biased - @floor(biased);
            return (if (part < below_one) part else below_one) * (size - 1);
        }

        return (if (biased > 0) @min(biased, 1.0) else 0) * (size - 1);
    }

    fn texel(s: *const Sampler, x: i32, y: i32) F4 {
        return s.texel(x, y) * @as(F4, @splat(inv_ff00));
    }

    fn mix(a: F4, b: F4, f: f32) F4 {
        return a + (b - a) * @as(F4, @splat(f));
    }

    inline fn blend(dest: *u32, shown: F4, transform: Transform, plain: bool) void {
        // With no colour transform an opaque texel replaces the destination
        // outright. It needs neither division by alpha nor a destination read.
        if (plain and shown[3] == 1) {
            dest.* = pack(shown * @as(F4, @splat(255.0)));
            return;
        }

        if (shown[3] == 0) return;

        var color = shown / @as(F4, @splat(shown[3]));
        color[3] = shown[3];
        const src = transform.shade(color);
        dest.* = pack(over(src, @splat(1 - src[3]), dest.*));
    }

    fn read(s: *const Sampler, uvt: F4, comptime plane: bool) F4 {
        // Flash shows just the first texel of a bitmap one texel high.
        if ((!plane and s.height == 1) or uvt[2] == 0) return texel(s, 0, 0);
        const x = coordinate(uvt[0] / uvt[2], s.fw, s.wrap, plane);
        const y = coordinate(uvt[1] / uvt[2], s.fh, s.wrap, plane);
        if (!s.smooth) return texel(s, @intFromFloat(x + 0.5), @intFromFloat(y + 0.5));

        const x0: i32 = @intFromFloat(x);
        const y0: i32 = @intFromFloat(y);
        const x1 = @min(x0 + 1, s.width - 1);
        const y1 = @min(y0 + 1, s.height - 1);
        const fx = x - @floor(x);
        const upper = mix(texel(s, x0, y0), texel(s, x1, y0), fx);
        const lower = mix(texel(s, x0, y1), texel(s, x1, y1), fx);
        return mix(upper, lower, y - @floor(y));
    }
};

/// Interpolate (u*t, v*t, t) at the fragment, then move to the Flash pixel's
/// corner (centre for a plane) by the shader's derivatives. SwiftShader takes both from the
/// top left of each 2 by 2 quad, even at a clipped edge or under a mask.
fn meshPoly(v: *const Viewport, t: *const Target, scene: *const Scene, band: *Band, poly: *const Poly, fill: *const Fill) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    const s = Setup.of(v, &poly.p0, poly.first);
    const indices = fill.indices[poly.tri..][0..3];
    var p: [3]F4 = undefined;
    inline for (0..3) |i| {
        const k = indices[(poly.first + i) % 3];
        const depth: f32 = @bitCast(fill.colors[k]);
        p[i] = .{ fill.texels[k * 2] * depth, fill.texels[k * 2 + 1] * depth, depth, 0 };
    }

    const first = Exact.varying(&s, p[0], p[1], p[2], Transform.of(fill.row));
    if (fill.flags & PLANE != 0) {
        meshRows(true, first, t, band, fill, from, to);
    } else {
        meshRows(false, first, t, band, fill, from, to);
    }
}

/// Specialize the addressing mode once per polygon. Testing it per
/// coordinate also slows draws that never use a projected bitmap.
fn meshRows(comptime plane: bool, first: Exact, t: *const Target, band: *Band, fill: *const Fill, from: i32, to: i32) void {
    const bias: f32 = if (plane) 0.5 else 0;
    const sampler = Sampler.of(&fill.texture.?, if (plane) SMOOTH else fill.flags);
    // Multiplication by the reciprocal is exact on the usual sample grids.
    const inverse_pixel = if (t.pixel == 4 or t.pixel == 2 or t.pixel == 1) 1 / t.pixel else 0;
    const plain = first.transform.plain();
    const centred = plane and t.pixel == 1 and t.stage[0] == @floor(t.stage[0]) and t.stage[1] == @floor(t.stage[1]);
    var top = first;
    var bottom = top;
    var y = from;
    while (y < to) : (y += 1) {
        const offset: usize = @intCast(y - band.top);
        const row = band.row(y);
        const counts: []const u8 = if (fill.stencil.used()) band.counts(y) else &.{};
        top.row(y & ~@as(i32, 1));
        bottom.row(y | 1);
        const fy = t.stage[1] + t.stage[2] * (@as(f32, @floatFromInt(y)) + 0.5);
        const dy = ((@floor(fy / t.pixel) + bias) * t.pixel - fy) * t.stage[2];
        var x = band.left[offset];
        while (x < band.right[offset]) {
            // Share the derivatives across two columns. At an odd left edge
            // the first column contributes to the slopes but draws nothing.
            const left = x & ~@as(i32, 1);
            const origin = top.at(left);
            const right = top.at(left + 1);
            const lower = bottom.at(left);
            const ddx = right - origin;
            const y_step = (lower - origin) * @as(F4, @splat(dy));
            const pair = if (y & 1 == 0) [2]F4{ origin, right } else [2]F4{ lower, bottom.at(left + 1) };
            const end = @min(band.right[offset], left + 2);
            while (x < end) : (x += 1) {
                const i: usize = @intCast(x + band.x);
                if (fill.stencil.used() and counts[i] != fill.stencil.depth) continue;

                const fx = (@as(f32, @floatFromInt(x)) + 0.5) + t.stage[0];
                const dx = (@floor(if (inverse_pixel != 0) fx * inverse_pixel else fx / t.pixel) + bias) * t.pixel - fx;
                const at = pair[@intCast(x - left)];
                const uvt = if (centred) at else at + ddx * @as(F4, @splat(dx)) + y_step;
                const shown = Mesh.read(&sampler, uvt, plane);
                Mesh.blend(&row[i], shown, top.transform, plain);
            }
        }
    }
}

/// A glyph's vPixel interpolated as the fill program's texels, with w's
/// rounding too. The outline only needs walking again at a new pixel.
fn glyphPoly(v: *const Viewport, scene: *const Scene, band: *Band, poly: *const Poly, fill: *const Fill) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    const stencil = fill.stencil;
    const depth = stencil.depth;
    const next = if (stencil.op == .push) depth +| 1 else depth -| 1;
    const indices = fill.indices[poly.tri..][0..3];
    const g = &fill.glyphs[indices[2] / 4];
    const F2 = @Vector(2, f32);
    const s = Setup.of(v, &poly.p0, poly.first);
    var p: [3]F2 = undefined;
    inline for (0..3) |i| {
        const index = indices[(poly.first + i) % 3];
        p[i] = fill.glyphs[index / 4].corners[index % 4];
    }
    const a = p[0] * @as(F2, @splat(s.m[0][0])) + p[1] * @as(F2, @splat(s.m[1][0])) + p[2] * @as(F2, @splat(s.m[2][0]));
    const b = p[0] * @as(F2, @splat(s.m[0][1])) + p[1] * @as(F2, @splat(s.m[1][1])) + p[2] * @as(F2, @splat(s.m[2][1]));
    const wa = s.m[0][0] + s.m[1][0] + s.m[2][0];
    const wb = s.m[0][1] + s.m[1][1] + s.m[2][1];
    var last: F2 = @splat(std.math.nan(f32));
    var coverage: f32 = 0;
    var y = from;
    while (y < to) : (y += 1) {
        const offset: usize = @intCast(y - band.top);
        const row = band.row(y);
        const counts: []u8 = if (stencil.used()) band.counts(y) else &.{};
        const yf = @as(f32, @floatFromInt(y)) - s.y0;
        const dv = p[0] + @as(F2, @splat(yf)) * b;
        const dw = 1.0 + yf * wb;
        var x = band.left[offset];
        while (x < band.right[offset]) : (x += 1) {
            const i: usize = @intCast(x + band.x);
            if (stencil.used() and counts[i] != depth) continue;
            const xf = @as(f32, @floatFromInt(x)) - s.x0;
            const pos = (a * @as(F2, @splat(xf)) + dv) * @as(F2, @splat(1.0 / (xf * wa + dw)));
            const pixel = @floor(pos);
            if (@reduce(.Or, pixel != last)) {
                last = pixel;
                coverage = g.coverage(pixel + @as(F2, @splat(0.5)));
            }
            if (!(coverage > 0)) continue;
            if (stencil.op != .keep) {
                counts[i] = next;
            } else {
                const color = g.color * @as(F4, @splat(coverage));
                row[i] = pack(over(color, @splat(1 - color[3]), row[i]));
            }
        }
    }
}

/// A mask's polygon's part within the band counted into the samples'
/// counts, up as the mask is pushed and down as it is popped, where they
/// hold the count of the masks before it (Stencil): so once a sample
/// however the mask's triangles overlap.
fn maskPoly(v: *const Viewport, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    const stencil = fills[poly.fill].stencil;
    const depth = stencil.depth;
    const next = if (stencil.op == .push) depth +| 1 else depth -| 1;
    const ox = band.x;
    var y = from;
    while (y < to) : (y += 1) {
        const at: usize = @intCast(y - band.top);
        const l = band.left[at];
        const r = band.right[at];
        if (l >= r) continue;

        recount(band.counts(y)[@intCast(l + ox)..@intCast(r + ox)], depth, next);
    }
}

/// A fill drawn straight onto what is below it in a blend mode (Fill.blend),
/// within its scissor: each sample it covers, within the masks it lies in,
/// blended as its layer's pixel would be, but of its colour not rounded to a
/// byte, as the WebGL backend's blend program draws it (blendFillFragment),
/// a texel that is clear blended as a pixel of nothing.
fn blendPoly(v: *const Viewport, into: *const Target, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly) void {
    const fill = &fills[poly.fill];
    const cut = fill.rect;
    const from = @max(@max(poly.y_min, band.top), cut.y);
    const to = @min(@min(poly.y_max, band.bottom), cut.y +| cut.height);
    if (from >= to) return;

    spans(v, scene, band, poly, from, to);
    const blend = &fill.blend.?;
    const layer_transform = blend.transform();
    const ox = band.x;
    const masked = poly.kind == .tested;
    const depth = fill.stencil.depth;
    const transform = Transform.of(fill.row);
    const colors = [3]u32{
        fill.colors[fill.indices[poly.tri]],
        fill.colors[fill.indices[poly.tri + 1]],
        fill.colors[fill.indices[poly.tri + 2]],
    };
    var textured: ?Textured = if (fill.texture) |*texture| Textured.of(v, into, fill, poly, colors, transform, texture) else null;
    var exact = if (textured) |t| t.planes else Exact.of(v, &poly.p0, poly.first, colors, transform);
    var y = from;
    while (y < to) : (y += 1) {
        const at: usize = @intCast(y - band.top);
        const l = @max(band.left[at], cut.x) + ox;
        const r = @min(band.right[at], cut.x +| cut.width) + ox;
        if (l >= r) continue;

        if (textured) |*t| t.row(y) else exact.row(y);
        var a = l;
        var b = r;
        var x = l;
        while (true) {
            if (masked) {
                const run = nextRun(band.counts(y), depth, &x, r) orelse break;
                a = run[0];
                b = run[1];
            }

            const sx = a - ox;
            for (band.row(y)[@intCast(a)..@intCast(b)], 0..) |*d, k| {
                const at_x = sx + @as(i32, @intCast(k));
                const front: F4 = if (textured) |*t| t.source(at_x, false) orelse @splat(0.0) else exact.source(at_x);
                d.* = Blending.apply(blend, layer_transform, front, d.*);
            }

            if (!masked) break;
        }
    }
}

/// The rows of `rect`, of the target, within the band whose first row is `top` and whose
/// last is before `bottom`.
fn bandRows(rect: Rect, top: i32, bottom: i32) [2]i32 {
    return .{ @max(rect.y, top), @min(rect.y + rect.height, bottom) };
}

/// A layer begun: its samples within `rect`, of the target, and the band, clear, and their
/// counts of masks none.
fn clearLayer(samples: []u32, counts: []u8, width: usize, top: i32, bottom: i32, rect: Rect) void {
    const rows = bandRows(rect, top, bottom);
    const x0: usize = @intCast(rect.x);
    const x1: usize = @intCast(rect.x + rect.width);
    var y = rows[0];
    while (y < rows[1]) : (y += 1) {
        const at = @as(usize, @intCast(y - top)) * width;
        @memset(samples[at + x0 .. at + x1], 0);
        if (counts.len != 0) @memset(counts[at + x0 .. at + x1], 0);
    }
}

inline fn heldPixel(texels: []const u8, at: usize) u32 {
    return (@as(u32, texels[at + 3]) << 24) | (@as(u32, texels[at]) << 16) | (@as(u32, texels[at + 1]) << 8) | texels[at + 2];
}

/// One clipped row of a filtered layer. The texture begins at the
/// layer's corner, even when the target cuts through a block.
inline fn heldRow(row: []u32, texels: []const u8, left: usize, block: usize) void {
    var x: usize = 0;
    if (block == 1) {
        // RGBA bytes to the band's ARGB words, four at a time.
        const order = [_]i32{ 2, 1, 0, 3, 6, 5, 4, 7, 10, 9, 8, 11, 14, 13, 12, 15 };
        while (x + 4 <= row.len) : (x += 4) {
            const v: @Vector(16, u8) = texels[(left + x) * 4 ..][0..16].*;
            const pixels: U4 = @bitCast(@shuffle(u8, v, undefined, order));
            row[x..][0..4].* = pixels;
        }
        while (x < row.len) : (x += 1) row[x] = heldPixel(texels, (left + x) * 4);
        return;
    }

    var col = left / block;
    while (x < row.len) : (col += 1) {
        const end = @min(row.len, (col + 1) * block - left);
        @memset(row[x..end], heldPixel(texels, col * 4));
        x = end;
    }
}

/// A layer begun holding `held`: its samples within `on`, of the target, and the band, its
/// texels', each texel's from the layer's corner at `rect` a block of them, and their counts of
/// masks none.
fn fillLayer(samples: []u32, counts: []u8, width: usize, top: i32, bottom: i32, on: Rect, rect: Rect, held: Held) void {
    const rows = bandRows(on, top, bottom);
    const x0: usize = @intCast(on.x);
    const x1: usize = @intCast(on.x + on.width);
    if (x0 >= x1) return;

    const left: usize = @intCast(on.x - rect.x);
    const stride = @as(usize, held.texture.width) * 4;
    var y = rows[0];
    while (y < rows[1]) : (y += 1) {
        const at = @as(usize, @intCast(y - top)) * width;
        const row = samples[at + x0 .. at + x1];
        const local: usize = @intCast(y - rect.y);
        // No earlier row belongs to this layer at the top of a band.
        if (y > rows[0] and local % held.block != 0) {
            @memcpy(row, samples[at - width + x0 .. at - width + x1]);
        } else {
            const start = local / held.block * stride;
            heldRow(row, held.texture.texels[start..], left, held.block);
        }

        if (counts.len != 0) @memset(counts[at + x0 .. at + x1], 0);
    }
}

/// Four pixels' mean, a channel at a time, a half up: a halving's (HALVE_PASS, `halve`).
inline fn mean4(a: u32, b: u32, c: u32, d: u32) u32 {
    var pixel: u32 = 0;
    inline for (.{ 0, 8, 16, 24 }) |shift| {
        const sum = ((a >> shift) & 0xff) + ((b >> shift) & 0xff) + ((c >> shift) & 0xff) + ((d >> shift) & 0xff);
        pixel |= ((sum + 2) >> 2) << shift;
    }

    return pixel;
}

/// A layer's samples within `rect`, of the target, and the band, halved to blocks of
/// `coarse` a side and drawn back over them, each sample its block's mean: a halving at 2,
/// two at 4, each rounding, as a filtered layer of no filters is halved to a bitmap's pixels
/// and drawn back (planChain). `rect` and the band lie on whole blocks.
fn coarsen(samples: []u32, width: usize, top: i32, bottom: i32, rect: Rect, coarse: u8) void {
    const rows = bandRows(rect, top, bottom);
    const c: usize = coarse;
    const x0: usize = @intCast(rect.x);
    const x1: usize = @intCast(rect.x + rect.width);
    var y = rows[0];
    while (y < rows[1]) : (y += @intCast(coarse)) {
        const at = @as(usize, @intCast(y - top)) * width;
        var x = x0;
        while (x < x1) : (x += c) {
            const p = samples[at + x ..];
            const mean = if (c == 2) mean4(p[0], p[1], p[width], p[width + 1]) else mean4(
                mean4(p[0], p[1], p[width], p[width + 1]),
                mean4(p[2], p[3], p[width + 2], p[width + 3]),
                mean4(p[2 * width], p[2 * width + 1], p[3 * width], p[3 * width + 1]),
                mean4(p[2 * width + 2], p[2 * width + 3], p[3 * width + 2], p[3 * width + 3]),
            );
            for (0..c) |dy| @memset(samples[at + dy * width + x ..][0..c], mean);
        }
    }
}

/// A layer, its samples `upper`, composited by `blend` onto what is below
/// it, `lower`, over `rect`, of the target, within the band: every sample
/// there, where the masks below it pass (`depth` of them, the counts
/// `counts`), whatever the layer holds, as the composite program covers its
/// rectangle (render's Compositor.compositeLayer). A clear pixel of the
/// layer leaves what is below as it is wherever the formula would.
fn compositeLayer(lower: []u32, counts: []const u8, upper: []const u32, width: usize, top: i32, bottom: i32, rect: Rect, blend: *const Blend, depth: u8) void {
    const rows = bandRows(rect, top, bottom);
    // GL's blending of nothing onto a pixel gives it back, but an alpha mask's, which clears it.
    const keeps = blend.gl != .off and blend.gl != .alpha_mask;
    const layer_transform = blend.transform();
    // Adjacent samples often hold the same pair of pixels. The blend
    // and colour transform stay fixed for this composite alone.
    var previous: u64 = 0;
    var have_previous = false;
    var result: u32 = undefined;
    const r: i32 = rect.x + rect.width;
    var y = rows[0];
    while (y < rows[1]) : (y += 1) {
        const at = @as(usize, @intCast(y - top)) * width;
        var a = rect.x;
        var b = r;
        var x = rect.x;
        while (true) {
            if (depth != 0) {
                const run = nextRun(counts[at..][0..width], depth, &x, r) orelse break;
                a = run[0];
                b = run[1];
            }

            for (@intCast(a)..@intCast(b)) |i| {
                const f = upper[at + i];
                if (f == 0 and keeps) continue;

                const d = lower[at + i];
                const key = (@as(u64, f) << 32) | d;
                if (!have_previous or key != previous) {
                    var front = fetch(f);
                    // A pixel of no alpha is none, whatever else it holds (compositeFragment).
                    if (front[3] == 0.0) front = @splat(0.0);
                    result = Blending.apply(blend, layer_transform, front, d);
                    previous = key;
                    have_previous = true;
                }
                lower[at + i] = result;
            }

            if (depth == 0) break;
        }
    }
}

const W8 = @Vector(8, u16);

/// Two 2 by 2 blocks' channel sums, side by side.
inline fn sumPair(upper: U4, lower: U4) W8 {
    const a: @Vector(16, u8) = @bitCast(upper);
    const b: @Vector(16, u8) = @bitCast(lower);
    const sums = @as(@Vector(16, u16), a) + @as(@Vector(16, u16), b);
    const even: W8 = @shuffle(u16, sums, undefined, [8]i32{ 0, 1, 2, 3, 8, 9, 10, 11 });
    const odd: W8 = @shuffle(u16, sums, undefined, [8]i32{ 4, 5, 6, 7, 12, 13, 14, 15 });
    return even + odd;
}

/// Four samples of each of two rows, halved to two pixels, a half up.
inline fn halvePair(upper: U4, lower: U4) W8 {
    return (sumPair(upper, lower) + @as(W8, @splat(2))) >> @as(@Vector(8, u4), @splat(2));
}

/// Resolve 4 by 4 samples straight into each output pixel. A uniform
/// pixel needs no arithmetic. Each write lies behind the next block of
/// samples, even on the first row.
fn resolve4(comptime average: bool, samples: []u32, stride: usize, width: usize, rows: usize) void {
    for (0..rows) |y| {
        const first = 4 * y * stride;
        const out = samples[y * width ..][0..width];
        for (0..width) |x| {
            const p = first + 4 * x;
            const a: U4 = samples[p..][0..4].*;
            const b: U4 = samples[p + stride ..][0..4].*;
            const c: U4 = samples[p + 2 * stride ..][0..4].*;
            const d: U4 = samples[p + 3 * stride ..][0..4].*;
            const different = (a ^ @as(U4, @splat(a[0]))) | (a ^ b) | (c ^ d) | (a ^ c);
            if (@reduce(.And, different == @as(U4, @splat(0)))) {
                out[x] = a[0];
            } else {
                const sums = if (average) sumPair(a, b) + sumPair(c, d) else halvePair(a, b) + halvePair(c, d);
                const left: @Vector(4, u16) = @shuffle(u16, sums, undefined, [4]i32{ 0, 1, 2, 3 });
                const right: @Vector(4, u16) = @shuffle(u16, sums, undefined, [4]i32{ 4, 5, 6, 7 });
                const bias: @Vector(4, u16) = @splat(if (average) 8 else 2);
                const shift: @Vector(4, u4) = @splat(if (average) 4 else 2);
                const mean: B4 = @intCast((left + right + bias) >> shift);
                out[x] = @bitCast(mean);
            }
        }
    }
}

/// `rows` rows of `width` samples halved in place: each 2 by 2 the mean of
/// its four, a channel at a time, a half up; the rows keep their stride.
fn halve(samples: []u32, stride: usize, width: usize, rows: usize) void {
    const half = width / 2;
    for (0..rows / 2) |y| {
        const upper = samples[2 * y * stride ..][0..width];
        const lower = samples[(2 * y + 1) * stride ..][0..width];
        const out = samples[y * stride ..][0..half];
        var x: usize = 0;
        // Four samples of each row, two pixels, at a time.
        while (x + 2 <= half) : (x += 2) {
            const mean: @Vector(8, u8) = @intCast(halvePair(upper[2 * x ..][0..4].*, lower[2 * x ..][0..4].*));
            out[x..][0..2].* = @bitCast(mean);
        }

        while (x < half) : (x += 1) {
            var pixel: u32 = 0;
            inline for (.{ 0, 8, 16, 24 }) |shift| {
                const sum = ((upper[2 * x] >> shift) & 0xff) + ((upper[2 * x + 1] >> shift) & 0xff) +
                    ((lower[2 * x] >> shift) & 0xff) + ((lower[2 * x + 1] >> shift) & 0xff);
                pixel |= ((sum + 2) >> 2) << shift;
            }

            out[x] = pixel;
        }
    }
}

/// A band's pixels: whole rows of the target, from row `first` down.
const Rows = struct {
    first: usize,
    pixels: []const u32,
};

/// The target, or a layer of the draw (LayerOp): where it lies on the target, in
/// samples, and where its composite reaches, cut to what it is composited
/// onto and to the target; the target its fills are drawn into, and how deep
/// it lies among the layers.
const Level = struct {
    rect: Rect,
    /// Its rectangle within the target's, where its samples are kept.
    on: Rect,
    cover: Rect,
    t: Target,
    v: Viewport,
    depth: u32,
};

/// A draw set up: its triangles' polygons by the bands they reach, and the
/// one band's samples that each band is drawn in, in turn, with a band of
/// samples for each layer as deep as they nest.
const Drawing = struct {
    gpa: std.mem.Allocator,
    t: Target,
    v: Viewport,
    fills: []const Fill,
    scene: Scene,
    /// The target, then each layer, in the order they are pushed; and the one each fill lies
    /// in, or the layer it pushes or pops.
    levels: []Level,
    level_of: []u32,
    /// A band's samples, and their counts of masks, for each depth of layers but the target's.
    layer_samples: [][]u32,
    layer_counts: [][]u8,
    /// Where each band's polygons start among `refs`, in draw order.
    starts: []u32,
    refs: []u32,
    band: Band,
    /// A band's rows of pixels, and how many bands the target is.
    band_px: usize,
    bands: usize,
    /// The band `step` draws next.
    next: usize = 0,

    /// `fills` set up to be drawn into `t`, a band of at most `budget`
    /// samples at a time. They are read by every step, and `t` is copied.
    fn begin(gpa: std.mem.Allocator, t: *const Target, fills: []const Fill, budget: usize) Error!Drawing {
        if (t.width == 0 or t.height == 0) return error.InvalidParams;
        if (t.samples != 1 and t.samples != 2 and t.samples != 4) return error.InvalidParams;
        if (t.bits != 4 and t.bits != 8) return error.InvalidParams;
        if (t.width > max_side / t.samples or t.height > max_side / t.samples) return error.InvalidParams;
        if (t.flags & ~(EXACT | AVERAGE) != 0) return error.InvalidParams;

        var triangles: usize = 0;
        var most: usize = 0;
        var stencilled = false;
        var pushes: usize = 0;
        for (fills) |*fill| {
            // A mask's fill is its positions alone: its colours are not read, and it need hold none.
            const colored = fill.op == .fill and fill.stencil.op == .keep;
            if (fill.positions.len % 2 != 0 or (colored and fill.positions.len != fill.colors.len * 2)) return error.InvalidParams;
            if (fill.flags & ~fill_flags != 0) return error.InvalidParams;
            if (fill.flags & (MESH | PLANE) != 0) {
                if (!colored or fill.blend != null or fill.texture == null or fill.texels.len != fill.positions.len) return error.InvalidParams;
                if (fill.flags != PLANE and fill.flags & ~(MESH | SMOOTH | REPEAT) != 0) return error.InvalidParams;
                if (!(t.pixel > 0) or !std.math.isFinite(t.pixel)) return error.InvalidParams;
            }
            if (fill.texels.len != 0 and fill.texels.len != fill.positions.len) return error.InvalidParams;
            if (fill.texture) |texture| {
                if (texture.width == 0 or texture.height == 0 or texture.width > max_texture or texture.height > max_texture) return error.InvalidParams;
                if (texture.texels.len != @as(u64, texture.width) * texture.height * 4) return error.InvalidParams;
            }

            if (fill.blend) |*b| {
                if (b.mode >= 64 or (fill.op == .fill and fill.stencil.op != .keep)) return error.InvalidParams;
                // A fill drawn straight is kept to its scissor, which spans are cut to and moved
                // by a layer's corner: within a layer's limits, so that no sum overflows.
                const r = fill.rect;
                if (fill.op == .fill and (r.width < 0 or r.height < 0 or r.width > max_side or r.height > max_side or @abs(r.x) > max_offset or @abs(r.y) > max_offset)) return error.InvalidParams;
            }

            switch (fill.op) {
                .fill => triangles += fill.indices.len / 3,
                // A layer's ops are a polygon each, its rows the layer's.
                .push, .pop => {
                    triangles += 1;
                    if (fill.stencil.op != .keep) return error.InvalidParams;
                },
            }

            pushes += @intFromBool(fill.op == .push);
            most = @max(most, fill.vertexCount());
            stencilled = stencilled or fill.stencil.used();
        }

        const v = Viewport.of(t);
        const n: usize = t.samples;
        const width: usize = @intCast(v.w);
        const whole: Rect = .{ .width = v.w, .height = v.h };

        // The layers, the target first, and the one each fill lies in: the target, or the layer
        // pushed last and not yet popped; with no layer, none, every fill the target's (levelOf),
        // as a lookup for each polygon costs a small draw's time.
        const levels = try gpa.alloc(Level, pushes + 1);
        errdefer gpa.free(levels);
        const level_of: []u32 = if (pushes == 0) &.{} else try gpa.alloc(u32, fills.len);
        errdefer if (pushes != 0) gpa.free(level_of);
        var deepest: u32 = 0;
        // The most samples a side a layer is halved to, which the bands' rows lie on whole blocks of.
        var coarsest: u32 = 1;
        levels[0] = .{ .rect = whole, .on = whole, .cover = whole, .t = t.*, .v = v, .depth = 0 };
        if (pushes == 0) {
            // A pop of no layer is refused.
            for (fills) |*fill| {
                if (fill.op == .pop) return error.InvalidParams;
            }
        } else {
            const open = try gpa.alloc(u32, pushes + 1);
            defer gpa.free(open);
            open[0] = 0;
            var top: usize = 0;
            var count: u32 = 1;
            for (fills, 0..) |*fill, index| {
                switch (fill.op) {
                    .fill => level_of[index] = open[top],
                    .push => {
                        const r = fill.rect;
                        if (r.width < 1 or r.height < 1 or r.width > max_side or r.height > max_side) return error.InvalidParams;
                        // Held, the texture is the rectangle's size in blocks.
                        if (fill.texture) |texture| {
                            const c = fill.coarse;
                            if (c != 1 and c != 2 and c != 4) return error.InvalidParams;
                            if (@as(i64, texture.width) * c != r.width or @as(i64, texture.height) * c != r.height) return error.InvalidParams;
                        }

                        if (@abs(r.x) > max_offset or @abs(r.y) > max_offset or top + 1 >= max_layers) return error.InvalidParams;
                        const below = &levels[open[top]];
                        var lt = t.*;
                        lt.width = @intCast(r.width);
                        lt.height = @intCast(r.height);
                        lt.samples = 1;
                        lt.clear = 0;
                        lt.view = fill.row[0..4].*;
                        lt.stage = fill.row[4..8].*;
                        levels[count] = .{
                            .rect = r,
                            .on = r.cut(whole),
                            .cover = r.cut(below.rect).cut(whole),
                            .t = lt,
                            .v = Viewport.of(&lt),
                            .depth = @intCast(top + 1),
                        };
                        top += 1;
                        open[top] = count;
                        level_of[index] = count;
                        deepest = @max(deepest, @as(u32, @intCast(top)));
                        count += 1;
                    },
                    .pop => {
                        if (top == 0 or fill.blend == null) return error.InvalidParams;
                        // Halved within the layer's own blocks, which lie on the band's.
                        const c = fill.coarse;
                        const r = levels[open[top]].rect;
                        if (c != 1 and c != 2 and c != 4) return error.InvalidParams;
                        if (c > 1 and (@mod(v.w, c) != 0 or @mod(v.h, c) != 0 or @mod(r.x, c) != 0 or @mod(r.y, c) != 0 or @mod(r.width, c) != 0 or @mod(r.height, c) != 0)) return error.InvalidParams;
                        coarsest = @max(coarsest, c);
                        level_of[index] = open[top];
                        top -= 1;
                    },
                }
            }
        }

        var scene: Scene = .{ .gpa = gpa, .polys = try gpa.alloc(Poly, triangles) };
        errdefer gpa.free(scene.polys);
        errdefer if (scene.clipped.len != 0) gpa.free(scene.clipped);
        {
            // Each freed as the next fails: a host's allocator holds what a failed draw took.
            const xs = try gpa.alloc(f32, most);
            defer gpa.free(xs);
            const ys = try gpa.alloc(f32, most);
            defer gpa.free(ys);
            const at = try gpa.alloc([2]i32, most);
            defer gpa.free(at);
            const flags = try gpa.alloc(u8, most);
            defer gpa.free(flags);
            const verts: Vertices = .{ .x = xs, .y = ys, .at = at, .flags = flags };
            for (fills, 0..) |*fill, index| {
                const level = &levels[levelOf(level_of, index)];
                if (fill.op != .fill) {
                    scene.polys[scene.count] = .{
                        .p0 = @splat(@splat(0)),
                        .y_min = 0,
                        .y_max = level.rect.height,
                        .verts = 0,
                        .fill = @intCast(index),
                        .tri = 0,
                        .drift = 0,
                        .n = 0,
                        .clipped = false,
                        .forward = false,
                        .first = 0,
                        .flat = false,
                        .kind = if (fill.op == .push) .push else .pop,
                    };
                    scene.count += 1;
                    continue;
                }

                place(&level.v, &level.t, fill, &verts);
                try setup(&level.v, &scene, fill, @intCast(index), &verts);
            }
        }

        // Each band's polygons, in draw order: counted, then placed. Counted as changes, one more
        // from a polygon's first band and one fewer past its last, so that many polygons over many
        // bands are counted before any of them is placed; what a band starts at is a u32, and a draw
        // of more places than that holds is refused before any is allocated. A layer's polygons'
        // rows are its own, which lie from its corner's on the target; those past the target's
        // rows reach no band.
        // Of whole blocks of the coarsest layer's, which may be more than a pixel's samples.
        const block: usize = @max(1, coarsest / n);
        const band_px: usize = @max(block, @min(t.height, budget / (width * n)) / block * block);
        const band_rows = band_px * n;
        const bands = (t.height + band_px - 1) / band_px;
        const starts = try gpa.alloc(u32, bands + 2);
        errdefer gpa.free(starts);
        @memset(starts, 0);
        const polys = scene.polys[0..scene.count];
        for (polys) |*p| {
            const reach = bandsOf(p, levels[levelOf(level_of, p.fill)].rect.y, v.h, band_rows) orelse continue;
            starts[reach[0] + 1] +%= 1;
            starts[reach[1] + 2] -%= 1;
        }

        var within: u32 = 0;
        var total: u64 = 0;
        for (0..bands) |b| {
            within +%= starts[b + 1];
            total += within;
            starts[b + 1] = @truncate(total);
        }

        if (total > std.math.maxInt(u32)) return error.OutOfMemory;
        const refs = try gpa.alloc(u32, starts[bands]);
        errdefer gpa.free(refs);
        {
            const next = try gpa.alloc(u32, bands);
            defer gpa.free(next);
            @memcpy(next, starts[0..bands]);
            for (polys, 0..) |*p, index| {
                const reach = bandsOf(p, levels[levelOf(level_of, p.fill)].rect.y, v.h, band_rows) orelse continue;
                for (reach[0]..reach[1] + 1) |b| {
                    refs[next[b]] = @intCast(index);
                    next[b] += 1;
                }
            }
        }

        const samples = try gpa.alloc(u32, band_rows * width);
        errdefer gpa.free(samples);
        // The samples' counts of masks, only where a fill counts or reads them.
        const stencil: []u8 = if (stencilled) try gpa.alloc(u8, band_rows * width) else &.{};
        errdefer if (stencil.len != 0) gpa.free(stencil);
        // A band of samples, and of counts, for each depth of layers.
        // None allocated for a draw of no layers, as each allocation costs a small draw's time.
        const layer_samples: [][]u32 = if (deepest == 0) &.{} else try gpa.alloc([]u32, deepest);
        errdefer if (deepest != 0) gpa.free(layer_samples);
        const layer_counts: [][]u8 = if (deepest == 0) &.{} else try gpa.alloc([]u8, deepest);
        errdefer if (deepest != 0) gpa.free(layer_counts);
        var made: usize = 0;
        errdefer for (0..made) |k| {
            gpa.free(layer_samples[k]);
            if (stencilled) gpa.free(layer_counts[k]);
        };
        while (made < deepest) : (made += 1) {
            layer_samples[made] = try gpa.alloc(u32, band_rows * width);
            layer_counts[made] = if (stencilled) gpa.alloc(u8, band_rows * width) catch |err| {
                gpa.free(layer_samples[made]);
                return err;
            } else &.{};
        }

        const left = try gpa.alloc(i32, band_rows);
        errdefer gpa.free(left);
        const right = try gpa.alloc(i32, band_rows);
        return .{
            .gpa = gpa,
            .t = t.*,
            .v = v,
            .fills = fills,
            .scene = scene,
            .levels = levels,
            .level_of = level_of,
            .layer_samples = layer_samples,
            .layer_counts = layer_counts,
            .starts = starts,
            .refs = refs,
            .band = .{ .samples = samples, .stencil = stencil, .left = left, .right = right, .top = 0, .bottom = 0, .width = width, .hi = v.w },
            .band_px = band_px,
            .bands = bands,
        };
    }

    fn end(d: *Drawing) void {
        d.gpa.free(d.band.right);
        d.gpa.free(d.band.left);
        for (d.layer_samples, d.layer_counts) |s, c| {
            d.gpa.free(s);
            if (c.len != 0) d.gpa.free(c);
        }
        if (d.layer_counts.len != 0) d.gpa.free(d.layer_counts);
        if (d.layer_samples.len != 0) d.gpa.free(d.layer_samples);
        if (d.band.stencil.len != 0) d.gpa.free(d.band.stencil);
        d.gpa.free(d.band.samples);
        d.gpa.free(d.refs);
        d.gpa.free(d.starts);
        if (d.scene.clipped.len != 0) d.gpa.free(d.scene.clipped);
        d.gpa.free(d.scene.polys);
        if (d.level_of.len != 0) d.gpa.free(d.level_of);
        d.gpa.free(d.levels);
    }

    /// The band's samples, and their counts, of a layer `depth` deep: the target's at none.
    fn samplesAt(d: *const Drawing, band: *const Band, depth: u32) []u32 {
        return if (depth == 0) band.samples else d.layer_samples[depth - 1];
    }

    fn countsAt(d: *const Drawing, band: *const Band, depth: u32) []u8 {
        return if (depth == 0) band.stencil else d.layer_counts[depth - 1];
    }

    /// The next band drawn, and its pixels, which the band after it draws
    /// over; null with none left. Nothing is allocated, so no band fails.
    fn step(d: *Drawing) ?Rows {
        if (d.next == d.bands) return null;

        // The draw's parts copied to this call's own, and the fill kept out of line: read through
        // `d`, which outlives the call, or with the fill inlined here (some 700 bytes more), small
        // fills measured a twentieth slower (15.5 µs for 14.8, 64 by 64 pixels at 2 samples a side).
        const t = d.t;
        const v = d.v;
        const scene = d.scene;
        var band = d.band;
        const n: usize = t.samples;
        const width = band.width;
        const first = d.next * d.band_px;
        const count = @min(d.band_px, t.height - first);
        band.top = @intCast(first * n);
        band.bottom = @intCast((first + count) * n);
        const samples = band.samples[0 .. count * n * width];
        const exact_only = t.flags & EXACT != 0;
        const refs = d.refs[d.starts[d.next]..d.starts[d.next + 1]];
        // Nothing reaches this band. Every halving of the clear colour
        // is the colour itself, so write just one sample a pixel.
        if (refs.len == 0 and !exact_only) {
            const pixels = samples[0 .. count * t.width];
            @memset(pixels, t.clear);
            d.next += 1;
            return .{ .first = first, .pixels = pixels };
        }

        @memset(samples, t.clear);
        // No mask covers a sample yet: a band's counts are its own, as each sample's are.
        if (band.stencil.len != 0) @memset(band.stencil[0..samples.len], 0);
        const polys = scene.polys[0..scene.count];
        for (refs) |index| {
            const poly = &polys[index];
            const fill = &d.fills[poly.fill];
            const level = &d.levels[levelOf(d.level_of, poly.fill)];
            switch (poly.kind) {
                .push => if (fill.texture) |texture|
                    fillLayer(d.samplesAt(&band, level.depth), d.countsAt(&band, level.depth), width, band.top, band.bottom, level.on, level.rect, .{ .texture = texture, .block = fill.coarse })
                else
                    clearLayer(d.samplesAt(&band, level.depth), d.countsAt(&band, level.depth), width, band.top, band.bottom, level.on),
                .pop => {
                    const upper = d.samplesAt(&band, level.depth);
                    if (fill.coarse > 1) coarsen(upper, width, band.top, band.bottom, level.on, fill.coarse);
                    compositeLayer(d.samplesAt(&band, level.depth - 1), d.countsAt(&band, level.depth - 1), upper, width, band.top, band.bottom, level.cover, &fill.blend.?, fill.stencil.depth);
                },
                else => {
                    if (level.depth == 0) {
                        drawPoly(&v, &t, &scene, d.fills, &band, poly, fill, exact_only);
                        continue;
                    }

                    // The band of the layer it lies in: its rows and columns from the layer's
                    // corner, its samples where they lie on the target. Its viewport and target
                    // copied to the call's own, as the target's are.
                    var on = band;
                    on.samples = d.samplesAt(&band, level.depth);
                    on.stencil = d.countsAt(&band, level.depth);
                    on.top = band.top - level.rect.y;
                    on.bottom = band.bottom - level.rect.y;
                    on.x = level.rect.x;
                    on.lo = level.on.x - level.rect.x;
                    on.hi = level.on.x + level.on.width - level.rect.x;
                    const lv = level.v;
                    const lt = level.t;
                    drawPoly(&lv, &lt, &scene, d.fills, &on, poly, fill, exact_only);
                },
            }
        }
        d.next += 1;

        // The exact path keeps both passes as a check on the packed resolve.
        // On that path bring the rows together after all the halvings.
        if (n == 4 and t.flags & AVERAGE != 0) {
            @call(.never_inline, resolve4, .{ true, samples, width, t.width, count });
        } else if (n == 4 and !exact_only) {
            @call(.never_inline, resolve4, .{ false, samples, width, t.width, count });
        } else {
            var side = n;
            while (side > 1) : (side /= 2) halve(samples, width, width * side / n, count * side);
            if (width != t.width) {
                for (1..count) |y| @memcpy(samples[y * t.width ..][0..t.width], samples[y * width ..][0..t.width]);
            }
        }

        return .{ .first = first, .pixels = samples[0 .. count * t.width] };
    }
};

/// Polygon `poly` of `fill` drawn into `band`: a mask's, a fill blended straight, or a fill.
inline fn drawPoly(v: *const Viewport, t: *const Target, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly, fill: *const Fill, exact_only: bool) void {
    if (poly.kind == .glyphs) {
        @call(.never_inline, glyphPoly, .{ v, scene, band, poly, fill });
    } else if (poly.kind == .mask) {
        @call(.never_inline, maskPoly, .{ v, scene, fills, band, poly });
    } else if (fill.flags & (MESH | PLANE) != 0) {
        @call(.never_inline, meshPoly, .{ v, t, scene, band, poly, fill });
    } else if (fill.blend != null) {
        @call(.never_inline, blendPoly, .{ v, t, scene, fills, band, poly });
    } else if (poly.lanes and !exact_only) {
        // Keep this case out of fillRows so its smoothed loops compile as before.
        if (fill.flags & (SMOOTH | RADIAL) == 0 and fill.row[1] == 0 and fill.row[2] == 0 and
            @call(.never_inline, tryNearest, .{ v, t, scene, band, poly, fill })) return;
        // Apart from fillPoly, whose loops of one colour then compile as they did alone: beside
        // the lanes, bench.ts --readback's opaque fills drew 6% slower.
        @call(.never_inline, fillRows, .{ v, t, scene, fills, band, poly });
    } else {
        @call(.never_inline, fillPoly, .{ v, t, scene, fills, band, poly, exact_only });
    }
}

/// The level fill `index` lies in, of a draw's `level_of`: the target's in a draw of no layers.
inline fn levelOf(level_of: []const u32, index: usize) u32 {
    return if (level_of.len == 0) 0 else level_of[index];
}

/// The bands from the first to the last that polygon `p` reaches, its rows its layer's from
/// `top`, the layer's corner's row on the target; none where it lies past the target's `rows`.
fn bandsOf(p: *const Poly, top: i32, rows: i32, band_rows: usize) ?[2]usize {
    const from = @max(p.y_min +| top, 0);
    const to = @min(p.y_max +| top, rows);
    if (from >= to) return null;

    return .{ @as(usize, @intCast(from)) / band_rows, @as(usize, @intCast(to - 1)) / band_rows };
}

/// The fills drawn into `out`, the target's pixels as premultiplied ARGB,
/// a band of at most `budget` samples at a time.
pub fn draw(gpa: std.mem.Allocator, t: *const Target, fills: []const Fill, out: []u32, budget: usize) Error!void {
    var drawing = try Drawing.begin(gpa, t, fills, budget);
    defer drawing.end();
    if (out.len != @as(usize, t.width) * t.height) return error.InvalidParams;

    while (drawing.step()) |rows| @memcpy(out[rows.first * t.width ..][0..rows.pixels.len], rows.pixels);
}

/// A draw, as raster-kernel.ts writes it.
const Params = extern struct {
    width: u32,
    height: u32,
    samples: u32,
    bits: u32,
    view: [4]f32,
    unit: f32,
    clear: u32,
    flags: u32,
    /// Its FillParams, `fill_count` of them.
    fills: u32,
    fill_count: u32,
    stage: [4]f32,
    pixel: f32,
};

/// A fill's blocks: positions, colours, indices and the row's 16 floats;
/// and, each 0 for none, its texels, in the input as those are, and its
/// texture's bytes, among what the instance keeps (rasterKeep). Then what
/// it is to the stencil (Stencil): the count of masks in the low byte, and
/// above it 0 for a fill that draws, 1 for a mask's pushed and 2 for one's
/// popped, whose colours are not read, and need be nowhere. Then what it is
/// to the layers (LayerOp) in the low four bits of `op`, and above them how
/// coarse a layer popped is, or how many samples a side a texel of a layer
/// pushed with a texture covers (Fill.coarse); its rectangle (Fill.rect); its
/// blend (Fill.blend) in `blend`, none where that is 0: GL's blending, one
/// more, in its low four bits, then the mode above them, fresh at bit 12,
/// solid at 13 and the below at 14; and its colour transform's row, 0 for
/// none. A pushed layer's row holds its view, then its stage.
/// Op 3 is a glyph run. Its positions are quads, its colours the mode and
/// tables, its texels the segments (texture_width of them). All three
/// blocks travel with the draw, including when a worker draws its bands.
const FillParams = extern struct {
    positions: u32,
    colors: u32,
    indices: u32,
    row: u32,
    vertex_count: u32,
    index_count: u32,
    flags: u32,
    texels: u32,
    texture: u32,
    texture_width: u32,
    texture_height: u32,
    stencil: u32,
    op: u32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    blend: u32,
    blend_row: u32,
};

/// rasterDraw's answers but for a draw set up.
const answer_refused: usize = 0;
const answer_no_memory: usize = 1;
const answer_ready: usize = 2;

/// The draw rasterDraw set up, and the arena's generation it is good in.
var set_up: Drawing = undefined;
var set_up_generation: u32 = 0;
var set_up_live = false;
/// A small destination reserved after setup, separate from the input and bands.
var over_pixels: []u32 = &.{};
/// rasterBand's answer: the band's pixels' address, its first row and its rows.
var band_answer: [3]u32 = .{ 0, 0, 0 };

/// Only immutable vertex and index blocks may lie with the instance's
/// textures. Rows and commands belong to this draw alone.
fn geometryBlock(at: usize, bytes: usize) bool {
    return input.holds(at, bytes, 4) or (at % 4 == 0 and arena.keeps(at, bytes));
}

/// The draw the Params at `address` in the input describe, set up for
/// rasterBand to draw, in taller bands where its flags say ALONE: 2, or 0
/// where the params or the blocks they name are invalid, or 1 where memory
/// runs out.
fn rasterDraw(address: usize) callconv(.c) usize {
    set_up_live = false;
    if (!input.holds(address, @sizeOf(Params), @alignOf(Params))) return answer_refused;
    const p = @as(*const Params, @ptrFromInt(address)).*;
    // Checked before anything is allocated by them: the drawing checks them again, with the rest.
    if (p.width == 0 or p.height == 0 or p.width > max_side or p.height > max_side) return answer_refused;
    if (p.fill_count > std.math.maxInt(u32) / @sizeOf(FillParams)) return answer_refused;
    if (!input.holds(p.fills, p.fill_count * @sizeOf(FillParams), @alignOf(FillParams))) return answer_refused;

    const fills = arena.allocator.alloc(Fill, p.fill_count) catch return answer_no_memory;
    for (fills, 0..) |*fill, k| {
        const r = @as(*const FillParams, @ptrFromInt(p.fills + k * @sizeOf(FillParams))).*;
        if (r.vertex_count > std.math.maxInt(u32) / 8 or r.index_count > std.math.maxInt(u32) / 4) return answer_refused;
        const stencil: Stencil = .{ .depth = @truncate(r.stencil), .op = switch (r.stencil >> 8) {
            0 => .keep,
            1 => .push,
            2 => .pop,
            else => return answer_refused,
        } };
        if (r.op == 3) {
            if (r.vertex_count == 0 or r.vertex_count % 4 != 0 or r.texture_width == 0 or r.texture_width > (1 << 20)) return answer_refused;
            const n = r.vertex_count / 4;
            if (n > std.math.maxInt(u32) / @sizeOf(glyph.Quad) or !input.holds(r.positions, n * @sizeOf(glyph.Quad), 4)) return answer_refused;
            if (!input.holds(r.colors, @sizeOf(glyph.Tables), 4) or !input.holds(r.texels, r.texture_width * 16, 4)) return answer_refused;
            if (r.index_count == 0 or !input.holds(r.indices, r.index_count * 4, 4) or !input.holds(r.row, 64, 4)) return answer_refused;
            if (r.texture != 0 or r.flags != 0 or r.blend != 0) return answer_refused;

            const row: *const [16]f32 = @ptrFromInt(r.row);
            const segments = @as([*]const [4]f32, @ptrFromInt(r.texels))[0..r.texture_width];
            const quads = @as([*]const glyph.Quad, @ptrFromInt(r.positions))[0..n];
            const glyphs = arena.allocator.alloc(glyph.Glyph, n) catch return answer_no_memory;
            for (glyphs, quads) |*g, *vertices| {
                g.* = glyph.Glyph.init(vertices, @ptrFromInt(r.colors), segments, row, p.unit, roundEven) orelse return answer_refused;
            }
            fill.* = .{
                .positions = &.{},
                .colors = &.{},
                .indices = @as([*]const u32, @ptrFromInt(r.indices))[0..r.index_count],
                .row = row,
                .stencil = stencil,
                .glyphs = glyphs,
            };
            continue;
        }
        const op: LayerOp = switch (r.op & 0xf) {
            0 => .fill,
            1 => .push,
            2 => .pop,
            else => return answer_refused,
        };
        if (r.op >> 12 != 0 or r.blend >> 16 != 0) return answer_refused;
        var blend: ?Blend = null;
        if (r.blend != 0) {
            if (r.blend_row != 0 and !input.holds(r.blend_row, 64, 4)) return answer_refused;
            blend = .{
                .gl = switch (r.blend & 0xf) {
                    1 => .off,
                    2 => .over,
                    3 => .add,
                    4 => .screen,
                    5 => .multiply,
                    6 => .alpha_mask,
                    else => return answer_refused,
                },
                .mode = @truncate(r.blend >> 4),
                .fresh = (r.blend >> 12) & 1 != 0,
                .solid = (r.blend >> 13) & 1 != 0,
                .below = @truncate(r.blend >> 14),
                .row = if (r.blend_row == 0) null else @ptrFromInt(r.blend_row),
            };
        }

        const colored = op == .fill and stencil.op == .keep;
        if (!geometryBlock(r.positions, r.vertex_count * 8) or (colored and !geometryBlock(r.colors, r.vertex_count * 4))) return answer_refused;
        if (!geometryBlock(r.indices, r.index_count * 4) or !input.holds(r.row, 64, 4)) return answer_refused;
        if (r.texels != 0 and !geometryBlock(r.texels, r.vertex_count * 8)) return answer_refused;
        // The sides first: the product of two words that are none would not fit a u64.
        var texture_bytes: u64 = 0;
        if (r.texture != 0) {
            if (r.texture_width == 0 or r.texture_height == 0 or r.texture_width > max_texture or r.texture_height > max_texture) return answer_refused;
            texture_bytes = @as(u64, r.texture_width) * r.texture_height * 4;
            if (!arena.keeps(r.texture, texture_bytes)) return answer_refused;
        }

        // No pointer is made of an address that may be 0, as an empty block's may.
        fill.* = .{
            .positions = if (r.vertex_count == 0) &.{} else @as([*]const f32, @ptrFromInt(r.positions))[0 .. r.vertex_count * 2],
            .colors = if (!colored or r.vertex_count == 0) &.{} else @as([*]const u32, @ptrFromInt(r.colors))[0..r.vertex_count],
            .indices = if (r.index_count == 0) &.{} else @as([*]const u32, @ptrFromInt(r.indices))[0..r.index_count],
            .row = @ptrFromInt(r.row),
            .flags = r.flags,
            .texels = if (r.texels == 0 or r.vertex_count == 0) &.{} else @as([*]const f32, @ptrFromInt(r.texels))[0 .. r.vertex_count * 2],
            .texture = if (r.texture == 0) null else .{
                .texels = @as([*]const u8, @ptrFromInt(r.texture))[0..@intCast(texture_bytes)],
                .width = r.texture_width,
                .height = r.texture_height,
            },
            .stencil = stencil,
            .op = op,
            .rect = .{ .x = r.x, .y = r.y, .width = r.width, .height = r.height },
            .blend = blend,
            .coarse = @truncate(r.op >> 4),
        };
    }

    const t: Target = .{
        .width = p.width,
        .height = p.height,
        .samples = p.samples,
        .bits = p.bits,
        .view = p.view,
        .unit = p.unit,
        .clear = p.clear,
        // The draw's own flags; ALONE is the instance's, not its target's.
        .flags = p.flags & ~ALONE,
        .stage = p.stage,
        .pixel = p.pixel,
    };
    const budget: usize = if (p.flags & ALONE != 0) band_samples_alone else band_samples;
    set_up = Drawing.begin(arena.allocator, &t, fills, budget) catch |err| return switch (err) {
        error.OutOfMemory => answer_no_memory,
        error.InvalidParams => answer_refused,
    };
    set_up_generation = arena.generation;
    over_pixels = &.{};
    set_up_live = true;
    return answer_ready;
}

/// Reserve the pixels to draw over. A draw past 4 MiB or short of room
/// can still be taken a band at a time by rasterBand.
fn rasterDestination() callconv(.c) usize {
    if (!set_up_live or set_up_generation != arena.generation or set_up.next != 0) return 0;
    const pixels = set_up.t.width * set_up.t.height;
    if (pixels > 1024 * 1024) return 0;
    if (over_pixels.len == 0) over_pixels = arena.allocator.alloc(u32, pixels) catch return 0;
    return @intFromPtr(over_pixels.ptr);
}

/// Composite the draw over the destination with BitmapData's own source
/// over. The caller takes the block back only once the whole draw succeeded.
fn rasterOver(force_opaque: u32) callconv(.c) usize {
    if (!set_up_live or set_up_generation != arena.generation or set_up.next != 0 or over_pixels.len == 0) return composition.INVALID;
    const bits: u32 = if (force_opaque == 0) 0 else 0xff000000;
    var wrote = false;
    while (set_up.step()) |rows| {
        const first = rows.first * set_up.t.width;
        const dst = over_pixels[first..][0..rows.pixels.len];
        wrote = composition.overRow(dst, rows.pixels, bits) or wrote;
    }
    set_up_live = false;
    return if (wrote) composition.WRITTEN else composition.UNTOUCHED;
}

/// The next band of the draw rasterDraw set up, drawn: the address of
/// three words, its pixels' address, its first row of the target and its
/// rows, whole ones of premultiplied ARGB words, good till the next call;
/// or 0 with no band left, or with no draw set up since the arena was
/// last reset, which lets go of what one was set up over.
fn rasterBand() callconv(.c) usize {
    if (!set_up_live or set_up_generation != arena.generation) return 0;

    const rows = set_up.step() orelse {
        set_up_live = false;
        return 0;
    };
    band_answer = .{ @intCast(@intFromPtr(rows.pixels.ptr)), @intCast(rows.first), @intCast(rows.pixels.len / set_up.t.width) };
    return @intFromPtr(&band_answer);
}

/// How many bands the draw rasterDraw set up is drawn in: 0 with none set
/// up. Instances on several threads, each set up with the same draw, share
/// its bands out among them by index (rasterBandAt), as no band reads
/// another's samples.
fn rasterBands() callconv(.c) usize {
    if (!set_up_live or set_up_generation != arena.generation) return 0;
    return set_up.bands;
}

/// Band `index` of the draw rasterDraw set up, drawn, whatever bands were
/// drawn before it: what rasterBand answers, or 0 where there is no such
/// band or no draw set up.
fn rasterBandAt(index: usize) callconv(.c) usize {
    if (!set_up_live or set_up_generation != arena.generation or index >= set_up.bands) return 0;
    set_up.next = index;
    return rasterBand();
}

/// The instance's first `bytes` kept from draw to draw, for the textures
/// and geometry raster-kernel.ts writes there, more or fewer than before, those kept
/// before staying where they are: their address, or 0 where memory runs
/// out. What a draw's input and output were is let go of.
fn rasterKeep(bytes: usize) callconv(.c) usize {
    return arena.keep(bytes);
}

comptime {
    if (builtin.target.cpu.arch.isWasm()) {
        @export(&rasterDraw, .{ .name = "rasterDraw" });
        @export(&rasterBand, .{ .name = "rasterBand" });
        @export(&rasterDestination, .{ .name = "rasterDestination" });
        @export(&rasterOver, .{ .name = "rasterOver" });
        @export(&rasterBands, .{ .name = "rasterBands" });
        @export(&rasterBandAt, .{ .name = "rasterBandAt" });
        @export(&rasterKeep, .{ .name = "rasterKeep" });
    }
}

const testing = std.testing;
const identity = [16]f32{ 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0 };
const white: u32 = 0xffffffff;

/// The view of a `width` by `height` bitmap's draw, as the WebGL backend sets it for a layer.
fn viewOf(width: u32, height: u32) [4]f32 {
    return .{ 2.0 / @as(f32, @floatFromInt(width)), 2.0 / @as(f32, @floatFromInt(height)), -1, -1 };
}

fn target(width: u32, height: u32, samples: u32) Target {
    return .{ .width = width, .height = height, .samples = samples, .view = viewOf(width, height) };
}

/// A rectangle's two triangles, which share its diagonal.
fn rectangle(x0: f32, y0: f32, x1: f32, y1: f32) [8]f32 {
    return .{ x0, y0, x1, y0, x1, y1, x0, y1 };
}

const quad = [6]u32{ 0, 1, 2, 0, 2, 3 };

fn drawOne(t: *const Target, positions: []const f32, colors: []const u32, indices: []const u32, row: *const [16]f32, flags: u32, out: []u32) !void {
    const fill: Fill = .{ .positions = positions, .colors = colors, .indices = indices, .row = row, .flags = flags };
    try draw(testing.allocator, t, &.{fill}, out, band_samples);
}

test "an edge walks the exact ceilings in either direction and in clipped bands" {
    const Case = struct { a: [2]i32, b: [2]i32 };
    const far = (1 << 23) - 1;
    const cases = [_]Case{
        // At 4 bits the first edge passes just to the right of sample
        // 13 on row 28. Truncating the fixed-point step alone loses it.
        .{ .a = .{ 0, -1 }, .b = .{ 1601, 3455 } },
        .{ .a = .{ 768, -1 }, .b = .{ 769, 48 } },
        .{ .a = .{ 256, 0 }, .b = .{ 256, 500000 } },
        .{ .a = .{ 3999, 17 }, .b = .{ -1300, 71001 } },
        .{ .a = .{ -far, 0 }, .b = .{ far, 1 } },
        .{ .a = .{ far, -8000000 }, .b = .{ -far, 8777215 } },
        .{ .a = .{ far, -8000000 }, .b = .{ -far, 8777216 } },
        .{ .a = .{ -far - 1, -8000000 }, .b = .{ far, 8777215 } },
    };
    var left: [2049]i32 = undefined;
    var right: [2049]i32 = undefined;
    for ([_]u32{ 4, 8 }) |bits| {
        var t = target(32768, 4096, 1);
        t.bits = bits;
        const v = Viewport.of(&t);
        for ([_]i32{ 0, 17 }) |top| {
            const bottom = top + 2049;
            var band: Band = .{ .samples = &.{}, .stencil = &.{}, .left = &left, .right = &right, .top = top, .bottom = bottom, .width = t.width, .lo = 1, .hi = 30000 };
            for (cases) |c| {
                const a = c.a;
                const b = c.b;
                const dx = @as(i64, b[0]) - a[0];
                const dy = @as(i64, b[1]) - a[1];
                for ([_]i32{ bottom - 1, bottom }) |end| {
                    @memset(&left, -1);
                    @memset(&right, -1);
                    edge(&v, &band, top, end, a, b);
                    edge(&v, &band, top, end, b, a);

                    for (left, right, 0..) |l, r, i| {
                        const y = top + @as(i32, @intCast(i));
                        const sy = y * v.f;
                        var expected: i32 = -1;
                        if (y < end and sy >= a[1] and sy < b[1]) {
                            const num = a[0] * dy + dx * (sy - a[1]);
                            const ceil = -@divFloor(-num, dy * v.f);
                            expected = @intCast(std.math.clamp(ceil, band.lo, band.hi));
                        }

                        try testing.expectEqual(expected, l);
                        try testing.expectEqual(expected, r);
                    }
                }
            }
        }
    }
}

test "a sample on a left or top edge is covered, on a right or bottom edge not" {
    // Edges through the samples' centres: the left and top ones take theirs.
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    const positions = rectangle(0.5, 0.5, 2.5, 2.5);
    try drawOne(&t, &positions, &@as([4]u32, @splat(white)), &quad, &identity, 0, &out);
    const o: u32 = 0xffffffff;
    try testing.expectEqualSlices(u32, &.{ o, o, 0, 0, o, o, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }, &out);
}

test "triangles that share an edge cover each sample once" {
    // Translucent, so that a sample covered twice would show: every sample of the square is one pixel.
    var out: [64]u32 = undefined;
    const t = target(8, 8, 1);
    const positions = [_]f32{ 0.3, 0.2, 7.6, 0.9, 6.8, 7.7, 0.7, 6.4, 3.9, 3.1 };
    const indices = [_]u32{ 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4 };
    try drawOne(&t, &positions, &@as([5]u32, @splat(0x80ffffff)), &indices, &identity, 0, &out);
    var covered: usize = 0;
    for (out) |p| {
        try testing.expect(p == 0 or p == 0x80808080);
        if (p != 0) covered += 1;
    }

    try testing.expect(covered > 30);
}

test "samples lie at (i + 0.5) / n of a pixel, and are halved a half up" {
    // A pixel's left 0.3: none of 1 sample, the first of 2 a side, the first of 4.
    const positions = rectangle(0, 0, 0.3, 1);
    const colors: [4]u32 = @splat(white);
    var out: [1]u32 = undefined;
    try drawOne(&target(1, 1, 1), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0), out[0]);
    // Two of four at 255: 127.5, up.
    try drawOne(&target(1, 1, 2), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0x80808080), out[0]);
    // Four of sixteen: 128 in the two left halves, then 64.
    try drawOne(&target(1, 1, 4), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0x40404040), out[0]);
}

test "a vertex is placed on a 16th of a sample, or a 256th" {
    // 0.53 is a 16th's 8.48: on the sample's centre, which a left edge takes. At 256ths it is past it.
    const positions = rectangle(0.53, 0, 2, 1);
    const colors: [4]u32 = @splat(white);
    var out: [2]u32 = undefined;
    var t = target(2, 1, 1);
    try drawOne(&t, &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    t.bits = 8;
    try drawOne(&t, &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
}

test "a snapped vertex lies on a quarter of a pixel, a half to the even one" {
    // 0.625 is two and a half quarters: 0.5 snapped, the sample's centre; 0.875, three and a half, is 1.
    var out: [2]u32 = undefined;
    const t = target(2, 1, 1);
    const colors: [4]u32 = @splat(white);
    try drawOne(&t, &rectangle(0.625, 0, 2, 1), &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
    try drawOne(&t, &rectangle(0.625, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    try drawOne(&t, &rectangle(0.375, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    try drawOne(&t, &rectangle(0.875, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
}

test "a row transforms and colours its fill" {
    // Twice as large and moved; red doubled past 1, alpha halved, blue's offset below 0.
    var row = identity;
    row[0] = 2;
    row[3] = 2;
    row[4] = 1;
    row[8] = 2;
    row[11] = 0.25;
    row[14] = -1;
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    // Straight red 200, green 100, blue 50, opaque.
    try drawOne(&t, &rectangle(0, 0, 1, 1), &@as([4]u32, @splat(0xff3264c8)), &quad, &row, 0, &out);
    // Alpha 63.75 is 64, and so red, 1 times it; green 100 of 255 times it is 25.
    try testing.expectEqualSlices(u32, &.{ 0, 0x40401900, 0x40401900, 0 }, &out);
}

test "source over blends the unrounded source" {
    // Red 78 at alpha 128 over opaque red 1: 78 * 128 / 255 + 1 * 127 / 255 is 39.15 + 0.50,
    // 40 together, where the rounded source, 39, over it would stay 39.
    var out: [1]u32 = undefined;
    const t = target(1, 1, 1);
    const positions = rectangle(0, 0, 1, 1) ++ rectangle(0, 0, 1, 1);
    const colors = @as([4]u32, @splat(0xff000001)) ++ @as([4]u32, @splat(0x8000004e));
    const indices = [_]u32{ 0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7 };
    try drawOne(&t, &positions, &colors, &indices, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0xff280000), out[0]);
}

test "a triangle past the target is clipped to it, and one wholly past a side is not drawn" {
    var out: [12]u32 = undefined;
    const t = target(4, 3, 1);
    const colors: [3]u32 = @splat(white);
    try drawOne(&t, &.{ -100, -100, 300, -100, -100, 300 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    for (out) |p| try testing.expectEqual(white, p);
    try drawOne(&t, &.{ 4.5, 0, 9, 0, 9, 3 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    for (out) |p| try testing.expectEqual(@as(u32, 0), p);
}

test "vertices that are no numbers, indices past the vertices and invalid targets draw nothing" {
    var out: [4]u32 = undefined;
    var t = target(2, 2, 1);
    const colors: [3]u32 = @splat(white);
    const nan = std.math.nan(f32);
    const inf = std.math.inf(f32);
    try drawOne(&t, &.{ 0, 0, nan, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);
    try drawOne(&t, &.{ 0, 0, inf, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);
    try drawOne(&t, &.{ -3e38, -3e38, 3e38, -3e38, 0, 3e38 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 7, 0, 1 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);

    t.samples = 3;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.samples = 1;
    t.bits = 5;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.bits = 4;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.width = 0;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
}

test "colours interpolate between a triangle's vertices" {
    // Red from 0 on the left to 255 on the right: rising along a row, the same down a column.
    var out: [64]u32 = undefined;
    const t = target(8, 8, 1);
    const colors = [4]u32{ 0xff000000, 0xff0000ff, 0xff0000ff, 0xff000000 };
    try drawOne(&t, &rectangle(0, 0, 8, 8), &colors, &quad, &identity, 0, &out);
    for (0..8) |y| {
        for (0..8) |x| {
            const red = (out[y * 8 + x] >> 16) & 0xff;
            // The sample's centre, (x + 0.5) / 8 of the way: within a level of it.
            const expected: f32 = (@as(f32, @floatFromInt(x)) + 0.5) / 8.0 * 255.0;
            try testing.expect(@abs(@as(f32, @floatFromInt(red)) - expected) <= 1.0);
            try testing.expectEqual(@as(u32, 0xff), out[y * 8 + x] >> 24);
        }
    }
}

/// Random fills over a target: triangles inside and across it, slivers, on and off the
/// sub-pixel grid; opaque, translucent and of three colours; plain rows and coloured ones.
fn randomFills(random: std.Random, w: f32, h: f32, positions: []f32, colors: []u32, row: *[16]f32) void {
    const sliver = random.uintLessThan(u32, 4) == 0;
    const spread: f32 = if (random.boolean()) 1.0 else 3.0;
    for (0..positions.len / 2) |i| {
        positions[i * 2] = (random.float(f32) * spread - (spread - 1) / 2) * w;
        positions[i * 2 + 1] = (random.float(f32) * spread - (spread - 1) / 2) * h;
        if (random.uintLessThan(u32, 4) == 0) {
            positions[i * 2] = @round(positions[i * 2] * 4) / 4;
            positions[i * 2 + 1] = @round(positions[i * 2 + 1] * 4) / 4;
        }

        if (sliver and i % 3 == 2) {
            const k = random.float(f32);
            positions[i * 2] = positions[i * 2 - 4] + (positions[i * 2 - 2] - positions[i * 2 - 4]) * k + random.float(f32) * 0.2;
            positions[i * 2 + 1] = positions[i * 2 - 3] + (positions[i * 2 - 1] - positions[i * 2 - 3]) * k + random.float(f32) * 0.2;
        }
    }

    const kind = random.uintLessThan(u32, 4);
    var i: usize = 0;
    while (i < colors.len) : (i += 3) {
        const alpha: u32 = switch (kind) {
            0 => 255,
            1 => 128,
            else => random.uintLessThan(u32, 256),
        };
        const color = (alpha << 24) | random.uintLessThan(u32, 0x1000000);
        colors[i] = color;
        colors[i + 1] = if (kind == 3) random.int(u32) else color;
        colors[i + 2] = if (kind == 3) random.int(u32) else color;
    }

    row.* = identity;
    switch (random.uintLessThan(u32, 4)) {
        0 => {},
        // Half alpha, where a blend's 255ths lie on a rounding's turn again and again.
        1 => row[11] = 0.5,
        else => {
            for (8..12) |k| row[k] = random.float(f32) * 2;
            for (12..16) |k| row[k] = (random.float(f32) - 0.5) * 0.6;
        },
    }
}

test "a fill of one colour is drawn as its samples would be one by one" {
    var prng: std.Random.DefaultPrng = .init(41);
    const random = prng.random();
    var plain: [48 * 40]u32 = undefined;
    var exact: [48 * 40]u32 = undefined;
    var differing: usize = 0;
    for (0..600) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        const width: u32 = 4 + random.uintLessThan(u32, 44 / samples);
        const height: u32 = 4 + random.uintLessThan(u32, 36 / samples);
        var t = target(width, height, samples);
        t.clear = if (random.boolean()) 0 else 0xff336699;
        t.bits = if (round % 5 == 0) 8 else 4;
        var positions: [36]f32 = undefined;
        var colors: [18]u32 = undefined;
        var row: [16]f32 = undefined;
        randomFills(random, @floatFromInt(width), @floatFromInt(height), &positions, &colors, &row);
        var indices: [18]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const count = width * height;
        try drawOne(&t, &positions, &colors, &indices, &row, 0, plain[0..count]);
        t.flags = EXACT;
        try drawOne(&t, &positions, &colors, &indices, &row, 0, exact[0..count]);
        try testing.expectEqualSlices(u32, exact[0..count], plain[0..count]);
        for (plain[0..count]) |p| differing += @intFromBool(p != t.clear);
    }

    try testing.expect(differing > 20_000);
}

test "bands of any height draw the same" {
    var prng: std.Random.DefaultPrng = .init(43);
    const random = prng.random();
    var whole: [40 * 40]u32 = undefined;
    var banded: [40 * 40]u32 = undefined;
    for (0..60) |_| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        const t = target(40, 40, samples);
        var positions: [36]f32 = undefined;
        var colors: [18]u32 = undefined;
        var row: [16]f32 = undefined;
        randomFills(random, 40, 40, &positions, &colors, &row);
        var indices: [18]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const fill: Fill = .{ .positions = &positions, .colors = &colors, .indices = &indices, .row = &row };
        try draw(testing.allocator, &t, &.{fill}, &whole, 1 << 24);
        // A row of pixels a band, then three.
        try draw(testing.allocator, &t, &.{fill}, &banded, 1);
        try testing.expectEqualSlices(u32, &whole, &banded);
        try draw(testing.allocator, &t, &.{fill}, &banded, 3 * 40 * samples * samples);
        try testing.expectEqualSlices(u32, &whole, &banded);
    }
}

test "a mesh's triangles cover its samples once each, wherever it lies" {
    // A fan about a point, its rim wherever: translucent, so that a sample covered twice, or one
    // within the rim left out, would show. Its triangles are wide: a sliver that a side of the
    // target cuts may turn over and leave a sample to its neighbours both, which the fuzz meets.
    var prng: std.Random.DefaultPrng = .init(47);
    const random = prng.random();
    var out: [32 * 32]u32 = undefined;
    for (0..300) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        var t = target(32 / samples, 32 / samples, samples);
        // Unresolved: the samples themselves, as a target that many times the size.
        t.width *= samples;
        t.height *= samples;
        t.samples = 1;
        t.bits = if (round % 3 == 0) 8 else 4;
        // Four at least, a quarter turn and a half between two at most, so that the hub lies within.
        const rim = 4 + random.uintLessThan(usize, 9);
        const colors: [13]u32 = @splat(0x55ffffff);
        var positions: [26]f32 = undefined;
        const far: f32 = if (round % 2 == 0) 1 else 4;
        const size: f32 = @floatFromInt(t.width);
        const scale = @as(f32, @floatFromInt(samples));
        positions[0] = (random.float(f32) * 0.4 + 0.3) * size / scale;
        positions[1] = (random.float(f32) * 0.4 + 0.3) * size / scale;
        for (0..rim) |k| {
            const turn = (@as(f32, @floatFromInt(k)) + random.float(f32) * 0.5) * 2 * std.math.pi / @as(f32, @floatFromInt(rim));
            const reach = (0.15 + random.float(f32) * 0.3) * far * size / scale;
            positions[2 + k * 2] = positions[0] + @cos(turn) * reach;
            positions[3 + k * 2] = positions[1] + @sin(turn) * reach;
        }

        var indices: [36]u32 = undefined;
        for (0..rim) |k| {
            indices[k * 3] = 0;
            indices[k * 3 + 1] = @intCast(1 + k);
            indices[k * 3 + 2] = @intCast(1 + (k + 1) % rim);
        }

        const count = t.width * t.height;
        try drawOne(&t, positions[0 .. 2 + rim * 2], colors[0 .. 1 + rim], indices[0 .. rim * 3], &identity, 0, out[0..count]);
        var covered: usize = 0;
        for (out[0..count]) |p| {
            try testing.expect(p == 0 or p == 0x55555555);
            covered += @intFromBool(p != 0);
        }

        // The hub's sample, well within every rim, is covered.
        const hub = @as(usize, @intFromFloat(positions[1] * scale)) * t.width + @as(usize, @intFromFloat(positions[0] * scale));
        try testing.expectEqual(@as(u32, 0x55555555), out[hub]);
        try testing.expect(covered > 0);
    }
}

test "a draw of more places in its bands than a u32 counts is refused" {
    // 131,073 triangles down the whole of a target of 32,768 rows, a row a band: 2^32 and
    // 32,768 places, which wrapped would be 32,768.
    const triangles = 131073;
    const indices = try testing.allocator.alloc(u32, triangles * 3);
    defer testing.allocator.free(indices);
    for (indices, 0..) |*index, i| index.* = @intCast(i % 3);
    const t = target(2, max_side, 1);
    const out = try testing.allocator.alloc(u32, 2 * max_side);
    defer testing.allocator.free(out);
    const positions = [6]f32{ 0, 0, 2, 0, 0, max_side };
    const colors: [3]u32 = @splat(0xffffffff);
    const fill: Fill = .{ .positions = &positions, .colors = &colors, .indices = indices, .row = &identity, .flags = 0 };
    try testing.expectError(error.OutOfMemory, draw(testing.allocator, &t, &.{fill}, out, 1));
    // One alone is drawn.
    const one: Fill = .{ .positions = &positions, .colors = &colors, .indices = indices[0..3], .row = &identity, .flags = 0 };
    try draw(testing.allocator, &t, &.{one}, out, 1);
    try testing.expectEqual(@as(u32, 0xffffffff), out[0]);
}

test "the halving rounds each channel's mean to nearest, a half up" {
    var samples = [_]u32{
        0x01020304, 0x01020304, 0xff000001, 0x00000000,
        0x01020304, 0x01020305, 0x00000001, 0x00000001,
    };
    halve(&samples, 4, 4, 2);
    // 4, 4, 4, 5 is 4.25: 4. 255 of four is 63.75: 64. 1, 0, 1, 1 is 0.75: 1.
    try testing.expectEqual(@as(u32, 0x01020304), samples[0]);
    try testing.expectEqual(@as(u32, 0x40000001), samples[1]);
    var two = [_]u32{ 0x00000003, 0x00000004, 0x00000003, 0x00000004 };
    halve(&two, 2, 2, 2);
    // 3.5: 4.
    try testing.expectEqual(@as(u32, 4), two[0]);
}

test "the packed 4 by 4 resolve rounds twice and only skips uniform pixels" {
    // All possible positions of a lone different sample, a uniform
    // pixel and two half-way means that round up twice. Odd row width.
    const width = 19;
    const stride = 4 * width;
    var samples: [stride * 12]u32 = @splat(0x10203040);
    for (0..16) |i| samples[(i / 4) * stride + i * 4 + i % 4] = 0xffffffff;
    samples[17 * 4] += 2;
    samples[17 * 4 + 2] += 2;
    var prng: std.Random.DefaultPrng = .init(752);
    prng.random().bytes(std.mem.sliceAsBytes(samples[4 * stride ..]));
    var halves = samples;
    halve(&halves, stride, stride, 12);
    halve(&halves, stride, stride / 2, 6);
    resolve4(false, &samples, stride, width, 3);
    try testing.expectEqual(@as(u32, 0x10203041), samples[17]);
    for (0..3) |y| try testing.expectEqualSlices(u32, halves[y * stride ..][0..width], samples[y * width ..][0..width]);
}

test "a stage pixel rounds the sum of all sixteen samples only once" {
    const width = 17;
    const stride = 4 * width;
    var samples: [stride * 12]u32 = undefined;
    var prng: std.Random.DefaultPrng = .init(755);
    prng.random().bytes(std.mem.sliceAsBytes(&samples));
    @memset(samples[0 .. 4 * stride], 0);
    for (0..width) |n| {
        for (0..n) |i| samples[(i / 4) * stride + n * 4 + i % 4] = 0xff804001;
    }

    const original = samples;
    resolve4(true, &samples, stride, width, 3);
    for (samples[0 .. 3 * width], 0..) |pixel, index| {
        const first = (index / width) * 4 * stride + index % width * 4;
        var sums: [4]u16 = @splat(8);
        for (0..16) |i| {
            const bytes: [4]u8 = @bitCast(original[first + i / 4 * stride + i % 4]);
            for (&sums, bytes) |*sum, value| sum.* += value;
        }

        const bytes: [4]u8 = @bitCast(pixel);
        for (sums, bytes) |sum, value| try testing.expectEqual(sum / 16, value);
    }
}

test "empty bands before and after a fill keep the target's clear colour" {
    const positions = rectangle(0, 3, 5, 6);
    const colors: [4]u32 = @splat(0xffffffff);
    const fill: Fill = .{ .positions = &positions, .colors = &colors, .indices = &quad, .row = &identity, .flags = 0 };
    for ([_]u32{ 1, 2, 4 }) |n| {
        var t = target(5, 11, n);
        t.clear = 0x88776655;
        var out: [55]u32 = undefined;
        try draw(testing.allocator, &t, &.{fill}, &out, 2 * t.width * n * n);
        for (out, 0..) |pixel, i| try testing.expectEqual(if (i / 5 >= 3 and i / 5 < 6) @as(u32, 0xffffffff) else t.clear, pixel);
    }
}

/// One textured fill drawn, as drawOne draws an untextured one.
fn drawTextured(t: *const Target, positions: []const f32, colors: []const u32, texels: []const f32, row: *const [16]f32, flags: u32, texture: Texture, out: []u32) !void {
    const fill: Fill = .{ .positions = positions, .colors = colors, .indices = &quad, .row = row, .flags = flags, .texels = texels, .texture = texture };
    try draw(testing.allocator, t, &.{fill}, out, band_samples);
}

const white4: [4]u32 = @splat(white);
/// Two texels, red then blue, and what they are drawn as.
const red_blue = [8]u8{ 255, 0, 0, 255, 0, 0, 255, 255 };
const opaque_red: u32 = 0xffff0000;
const opaque_blue: u32 = 0xff0000ff;

test "a textured fill is its texture's texels, made straight, times its vertices' colours" {
    // Opaque red, green at half alpha, a clear texel, and an opaque dark one.
    const bytes = [16]u8{ 255, 0, 0, 255, 0, 128, 0, 128, 0, 0, 0, 0, 10, 20, 30, 255 };
    const texture: Texture = .{ .texels = &bytes, .width = 2, .height = 2 };
    var out: [4]u32 = undefined;
    var t = target(2, 2, 1);
    const where = rectangle(0, 0, 2, 2);
    try drawTextured(&t, &where, &white4, &where, &identity, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_red, 0x80008000, 0, 0xff0a141e }, &out);

    // A clear texel leaves what is under it, whatever the row's colour transform adds.
    t.clear = 0xff112233;
    var row = identity;
    row[15] = 0.5;
    try drawTextured(&t, &where, &white4, &where, &row, 0, texture, &out);
    try testing.expectEqual(@as(u32, 0xff112233), out[2]);

    // Vertices at half alpha: alpha 128 of the opaque texel, and its red times it.
    t.clear = 0;
    const half: [4]u32 = @splat(0x80ffffff);
    try drawTextured(&t, &where, &half, &where, &identity, 0, texture, &out);
    try testing.expectEqual(@as(u32, 0x80800000), out[0]);
    // And through a row that keeps a quarter of the red.
    row = identity;
    row[8] = 0.25;
    try drawTextured(&t, &where, &white4, &where, &row, 0, texture, &out);
    try testing.expectEqual(@as(u32, 0xff400000), out[0]);

    // With no texels a fill reads its texture's first corner.
    try drawTextured(&t, &where, &white4, &.{}, &identity, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_red, opaque_red, opaque_red }, &out);
}

test "past its edges a texture is clamped, repeated or mirrored" {
    // Six samples over texels -2 to 4 of a texture of two.
    const texture: Texture = .{ .texels = &red_blue, .width = 2, .height = 1 };
    var out: [6]u32 = undefined;
    const t = target(6, 1, 1);
    const where = rectangle(0, 0, 6, 1);
    const texels = [8]f32{ -2, 0, 4, 0, 4, 1, -2, 1 };
    inline for (.{ 0, SMOOTH }) |smooth| {
        try drawTextured(&t, &where, &white4, &texels, &identity, smooth, texture, &out);
        try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_red, opaque_red, opaque_blue, opaque_blue, opaque_blue }, &out);
        try drawTextured(&t, &where, &white4, &texels, &identity, smooth | REPEAT, texture, &out);
        try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_blue, opaque_red, opaque_blue, opaque_red, opaque_blue }, &out);
        try drawTextured(&t, &where, &white4, &texels, &identity, smooth | MIRROR, texture, &out);
        try testing.expectEqualSlices(u32, &.{ opaque_blue, opaque_red, opaque_red, opaque_blue, opaque_blue, opaque_red }, &out);
        // Repeated where both are asked for, as the GPU path's sampler is.
        try drawTextured(&t, &where, &white4, &texels, &identity, smooth | REPEAT | MIRROR, texture, &out);
        try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_blue, opaque_red, opaque_blue, opaque_red, opaque_blue }, &out);
    }
}

test "a smoothed texture mixes the texels about a place, past an edge as it wraps" {
    const texture: Texture = .{ .texels = &red_blue, .width = 2, .height = 1 };
    var out: [1]u32 = undefined;
    const t = target(1, 1, 1);
    const where = rectangle(0, 0, 1, 1);
    // The one sample at texel 0.75 across: a quarter of the way from the first's centre.
    const between = [8]f32{ 0.25, 0, 1.25, 0, 1.25, 1, 0.25, 1 };
    try drawTextured(&t, &where, &white4, &between, &identity, SMOOTH, texture, &out);
    try testing.expectEqual(@as(u32, 0xffbf0040), out[0]);
    try drawTextured(&t, &where, &white4, &between, &identity, 0, texture, &out);
    try testing.expectEqual(opaque_red, out[0]);

    // At 0.25, a quarter before the first's centre: the last texel's quarter where it repeats,
    // the first alone where it is clamped or mirrored.
    const before = [8]f32{ -0.25, 0, 0.75, 0, 0.75, 1, -0.25, 1 };
    try drawTextured(&t, &where, &white4, &before, &identity, SMOOTH | REPEAT, texture, &out);
    try testing.expectEqual(@as(u32, 0xffbf0040), out[0]);
    try drawTextured(&t, &where, &white4, &before, &identity, SMOOTH, texture, &out);
    try testing.expectEqual(opaque_red, out[0]);
    try drawTextured(&t, &where, &white4, &before, &identity, SMOOTH | MIRROR, texture, &out);
    try testing.expectEqual(opaque_red, out[0]);

    // At 1.75, a quarter past the last's centre: the first texel's quarter where it repeats,
    // the last alone else.
    const after = [8]f32{ 1.25, 0, 2.25, 0, 2.25, 1, 1.25, 1 };
    try drawTextured(&t, &where, &white4, &after, &identity, SMOOTH | REPEAT, texture, &out);
    try testing.expectEqual(@as(u32, 0xff4000bf), out[0]);
    try drawTextured(&t, &where, &white4, &after, &identity, SMOOTH, texture, &out);
    try testing.expectEqual(opaque_blue, out[0]);
    try drawTextured(&t, &where, &white4, &after, &identity, SMOOTH | MIRROR, texture, &out);
    try testing.expectEqual(opaque_blue, out[0]);
}

test "a smoothed texel's weight is a float's, not a fraction of 256" {
    // A 512th past the first texel's centre of two: the second's weight is that.
    const first, const second, const weight = Sampler.about((0.5 + 1.0 / 512.0) / 2.0, 2, .clamp);
    try testing.expectEqual(@as(i32, 0), first);
    try testing.expectEqual(@as(i32, 1), second);
    try testing.expectEqual(@as(f32, 1.0 / 512.0), weight);

    // The edges' texels twice where it is clamped or mirrored, the other edge's where it repeats.
    try testing.expectEqual(.{ @as(i32, 0), @as(i32, 0), @as(f32, 0.5) }, Sampler.about(0, 4, .clamp));
    try testing.expectEqual(.{ @as(i32, 3), @as(i32, 0), @as(f32, 0.5) }, Sampler.about(0, 4, .repeat));
    try testing.expectEqual(.{ @as(i32, 0), @as(i32, 0), @as(f32, 0.5) }, Sampler.about(0, 4, .mirror));
    // The far edge is the float below 1, so its weight is short of a half by the size's rounding.
    const short = below_one * 4.0 - 0.5 - 3.0;
    try testing.expectEqual(.{ @as(i32, 3), @as(i32, 3), short }, Sampler.about(2, 4, .clamp));
    try testing.expectEqual(.{ @as(i32, 3), @as(i32, 3), short }, Sampler.about(1, 4, .mirror));
    // No number is the first texel's clamped, and within the texture whatever wraps it.
    const nan = std.math.nan(f32);
    try testing.expectEqual(@as(i32, 0), Sampler.about(nan, 4, .clamp)[0]);
    inline for (.{ Wrap.repeat, Wrap.mirror }) |wrap| {
        const a, const b, _ = Sampler.about(nan, 4, wrap);
        try testing.expect(a >= 0 and a < 4 and b >= 0 and b < 4);
    }
}

test "an unsmoothed texel is found from 16 bits of a turn of the texture, cut towards zero" {
    // Every texel's centre is its own, at any width.
    for ([_]u32{ 1, 2, 3, 255, 256, 257, 1000, 4096, 32767 }) |width| {
        var x: u32 = 0;
        while (x < width) : (x += @max(1, width / 97)) {
            const u = (@as(f32, @floatFromInt(x)) + 0.5) / @as(f32, @floatFromInt(width));
            inline for (.{ Wrap.clamp, Wrap.repeat, Wrap.mirror }) |wrap| {
                try testing.expectEqual(x, (Sampler.turn(u, wrap) * width) >> 16);
            }
        }
    }

    // A third of a turn is 21845 of 65536 places, which times three is short of the second
    // texel: a place on a texel's edge may be the texel's before it.
    try testing.expectEqual(@as(u32, 0), (Sampler.turn(1.0 / 3.0, .repeat) * 3) >> 16);
    // Less than a place below nothing is the first place, not the last, where it repeats;
    // and a whole place below it the last.
    try testing.expectEqual(@as(u32, 0), Sampler.turn(-0.5 / 65536.0, .repeat));
    try testing.expectEqual(@as(u32, 65535), Sampler.turn(-1.0 / 65536.0, .repeat));
    // Clamped, the last place is the most; mirrored, an odd turn runs back.
    try testing.expectEqual(@as(u32, 65535), Sampler.turn(7, .clamp));
    try testing.expectEqual(@as(u32, 0), Sampler.turn(-7, .clamp));
    try testing.expectEqual(@as(u32, 0), Sampler.turn(std.math.nan(f32), .clamp));
    try testing.expectEqual(@as(u32, 65535 - 16384), Sampler.turn(1.25, .mirror));
    try testing.expectEqual(@as(u32, 16384), Sampler.turn(2.25, .mirror));
    try testing.expectEqual(@as(u32, 16383), Sampler.turn(-0.25, .mirror));
}

test "a triangle whose last vertex samples the stage reads the stage's pixel under each sample" {
    // Sixteen texels, each its own: opaque_red its column, green its row.
    var bytes: [64]u8 = undefined;
    for (0..16) |i| bytes[i * 4 ..][0..4].* = .{ @intCast((i % 4) * 16), @intCast((i / 4) * 16), 0, 255 };
    const texture: Texture = .{ .texels = &bytes, .width = 4, .height = 4 };
    var out: [64]u32 = undefined;
    var t = target(8, 8, 1);
    const where = rectangle(0, 0, 8, 8);
    const on_stage: [8]f32 = @splat(-1e30);
    try drawTextured(&t, &where, &white4, &on_stage, &identity, REPEAT, texture, &out);
    for (0..8) |y| {
        for (0..8) |x| try testing.expectEqual(0xff000000 | @as(u32, @intCast(((x % 4) * 16) << 16 | ((y % 4) * 16) << 8)), out[y * 8 + x]);
    }

    // A stage shown twice as large, and moved by two samples: a stage's pixel is two samples
    // a side, the first of them the target's third.
    t.stage = .{ -2, -2, 1, 0.5 };
    try drawTextured(&t, &where, &white4, &on_stage, &identity, REPEAT, texture, &out);
    for (0..8) |y| {
        for (0..8) |x| {
            const sx = ((x + 6) / 2) % 4;
            const sy = ((y + 6) / 2) % 4;
            try testing.expectEqual(0xff000000 | @as(u32, @intCast((sx * 16) << 16 | (sy * 16) << 8)), out[y * 8 + x]);
        }
    }

    // The last vertex, GL's provoking one, says which a triangle is. With texel (0, 0) there
    // and the others on the stage, their texels are their places, so a sample's is its x part
    // way along the first edge alone: the first row's texel of its column.
    t.stage = .{ 0, 0, 1, 1 };
    const colors: [3]u32 = @splat(white);
    const corner = [6]f32{ 0, 0, 4, 0, 0, 4 };
    var mixed: Fill = .{ .positions = &corner, .colors = &colors, .indices = &.{ 0, 1, 2 }, .row = &identity, .flags = 0, .texels = &.{ -1e30, 0, -1e30, 0, 0, 0 }, .texture = texture };
    try draw(testing.allocator, &t, &.{mixed}, &out, band_samples);
    try testing.expectEqual(@as(u32, 0xff000000), out[0]);
    try testing.expectEqual(@as(u32, 0xff100000), out[1]);
    try testing.expectEqual(@as(u32, 0xff000000), out[8]);
    try testing.expectEqual(@as(u32, 0xff100000), out[9]);
    // The other way about, the stage's pixel whatever the others' texels are.
    mixed.texels = &.{ 0, 0, 0, 0, -1e30, 0 };
    try draw(testing.allocator, &t, &.{mixed}, &out, band_samples);
    try testing.expectEqual(@as(u32, 0xff101000), out[9]);
}

test "a texture of one colour reads as one texel of it does, however it is read" {
    // What raster-kernel.ts leans on to hold such a texture as its one texel: the texels a
    // read finds are that colour wherever it looks, and a smoothed read's mix of four equal
    // texels is theirs, a + f * (a - a), whatever the weight.
    const texel = [4]u8{ 96, 48, 24, 128 };
    var many: [7 * 5 * 4]u8 = undefined;
    for (0..7 * 5) |i| many[i * 4 ..][0..4].* = texel;
    const whole: Texture = .{ .texels = &many, .width = 7, .height = 5 };
    const one: Texture = .{ .texels = &texel, .width = 1, .height = 1 };
    const colors = [4]u32{ 0xffffffff, 0x80ff8040, 0xff102030, 0xc0ffffff };
    const where = rectangle(0, 0, 9, 6);
    var prng = std.Random.DefaultPrng.init(7);
    const random = prng.random();
    var a: [9 * 6]u32 = undefined;
    var b: [9 * 6]u32 = undefined;
    for (0..200) |round| {
        var texels: [8]f32 = undefined;
        for (&texels) |*at| {
            at.* = switch (random.uintLessThan(u32, 8)) {
                0 => (random.float(f32) - 0.5) * 1e30,
                1 => @floatFromInt(random.intRangeAtMost(i32, -9, 16)),
                else => (random.float(f32) - 0.5) * 40,
            };
        }

        // A place that is no number, or none that is finite, reads the same of either too.
        if (round % 50 == 49) texels[random.uintLessThan(u32, 8)] = if (round % 100 == 99) std.math.nan(f32) else std.math.inf(f32);
        const flags = random.uintLessThan(u32, 8) << 1;
        const t = target(9, 6, if (round % 2 == 0) 1 else 2);
        try drawTextured(&t, &where, &colors, &texels, &identity, flags, whole, &a);
        try drawTextured(&t, &where, &colors, &texels, &identity, flags, one, &b);
        try testing.expectEqualSlices(u32, &a, &b);
    }
}

test "a texture of no size, of bytes that are not its size's or past the limit, and texels not its vertices' draw nothing" {
    var out: [4]u32 = undefined;
    const t = target(2, 2, 1);
    const where = rectangle(0, 0, 2, 2);
    const bytes = [8]u8{ 255, 0, 0, 255, 0, 0, 255, 255 };
    const refused = [_]Texture{
        .{ .texels = &bytes, .width = 0, .height = 1 },
        .{ .texels = &bytes, .width = 2, .height = 0 },
        .{ .texels = &bytes, .width = 1, .height = 1 },
        .{ .texels = &bytes, .width = 2, .height = 2 },
        .{ .texels = &bytes, .width = max_texture + 1, .height = 1 },
    };
    for (refused) |texture| {
        try testing.expectError(error.InvalidParams, drawTextured(&t, &where, &white4, &where, &identity, 0, texture, &out));
    }

    const texture: Texture = .{ .texels = &bytes, .width = 2, .height = 1 };
    try testing.expectError(error.InvalidParams, drawTextured(&t, &where, &white4, where[0..6], &identity, 0, texture, &out));
    try testing.expectError(error.InvalidParams, drawTextured(&t, &where, &white4, &where, &identity, 1 << 31, texture, &out));
    try drawTextured(&t, &where, &white4, &where, &identity, SMOOTH | MIRROR | SNAP | RADIAL, texture, &out);
}

/// A ramp whose texels name their entries: entry i opaque, its red i.
const entries: [1024]u8 = blk: {
    var bytes: [1024]u8 = undefined;
    for (0..256) |i| bytes[i * 4 ..][0..4].* = .{ i, 0, 0, 255 };
    break :blk bytes;
};
const entries_ramp: Texture = .{ .texels = &entries, .width = 256, .height = 1 };

/// A row that is a radial gradient's (rows.ts, Rows.radial): the identity, a focal point and a least entry.
fn radialRow(focal: f32, least: f32) [16]f32 {
    var row = identity;
    row[7] = focal + 2.0 + least * 4.0;
    return row;
}

/// The entries the pixels `out` read of `entries_ramp`, drawn opaque over nothing.
fn entriesOf(comptime n: usize, out: *const [n]u32) [n]u32 {
    var read: [n]u32 = undefined;
    for (out, &read) |pixel, *entry| entry.* = if (pixel >> 24 == 0xff) (pixel >> 16) & 0xff else 999;
    return read;
}

test "a pair of channels scales independently to the nearest 255th" {
    for (0..256) |i| {
        const x: u32 = @intCast(i);
        const y = 255 - x;
        for (0..256) |j| {
            const k: u32 = @intCast(j);
            const lo = (x * k + 127) / 255;
            const hi = (y * k + 127) / 255;
            try testing.expectEqual(lo | (hi << 16), scalePair(x | (y << 16), k));
        }
    }
}

test "nearest strips reuse only opaque samples as a triangle widens over a changing background" {
    const w = 2051;
    const h = 16;
    const actual = try testing.allocator.alloc(u32, w * h);
    defer testing.allocator.free(actual);
    const expected = try testing.allocator.alloc(u32, w * h);
    defer testing.allocator.free(expected);
    const rect = rectangle(0, 0, w, h);
    const background: Fill = .{
        .positions = &rect,
        .colors = &.{ 0xff1562af, 0xff1562af, 0x40376118, 0x40376118 },
        .indices = &quad,
        .row = &identity,
    };
    // The apex lies inside the second strip at one sample a side. Both
    // edges grow together there, the left reaching transparency first.
    const bytes = [_]u8{
        19, 88, 17, 0,   78, 4, 97, 254, 1,   120, 63, 128, 22, 234, 99, 255,
        61, 93, 1,  255, 0,  3, 5,  1,   255, 2,   10, 64,  87, 0,   23, 255,
    };
    for ([_]u32{ 1, 4 }) |n| {
        for ([_]u32{ 0, REPEAT, MIRROR }) |wrap| {
            const triangle: Fill = .{
                .positions = &.{ 0, 16, 1280, 0, 2048, 16 },
                .colors = white4[0..3],
                .indices = &.{ 0, 1, 2 },
                .row = &identity,
                .flags = wrap,
                .texels = &.{ 14, 1, 4, 0, -2, 1 },
                .texture = .{ .texels = &bytes, .width = 8, .height = 1 },
            };
            const fills = [_]Fill{ background, triangle };
            var t = target(w, h, n);
            try draw(testing.allocator, &t, &fills, actual, band_samples_alone);
            t.flags = EXACT;
            try draw(testing.allocator, &t, &fills, expected, band_samples);
            try testing.expectEqualSlices(u32, expected, actual);
        }
    }
}

test "a sparse nearest triangle reads across a strip boundary and skips the gap between spans" {
    const xy = [_]f32{ 0, 0, 2048, 0, 8192, 2 };
    const fill: Fill = .{
        .positions = &xy,
        .colors = white4[0..3],
        .indices = &.{ 0, 1, 2 },
        .row = &identity,
        .flags = REPEAT,
        .texels = &xy,
        .texture = .{ .texels = &red_blue, .width = 2, .height = 1 },
    };
    const out = try testing.allocator.alloc(u32, 8192 * 2);
    defer testing.allocator.free(out);
    const t = target(8192, 2, 1);
    try draw(testing.allocator, &t, &.{fill}, out, band_samples);
    // The sample rows cut the edges at a quarter and three quarters.
    for (out, 0..) |pixel, i| {
        const inside = (i >= 2048 and i < 3584) or (i >= 8192 + 6144 and i < 8192 + 6656);
        const texel = if (i % 2 == 0) opaque_red else opaque_blue;
        try testing.expectEqual(if (inside) texel else 0, pixel);
    }
}

test "textured fills draw four rows at a time as one sample at a time" {
    // Over bands of any height (a triangle taken up again at each band's top), within layers
    // (whose rows begin at their own column) and with texel maps turned, scaled and moved far
    // off, so that every lane's own place, column and wrap is held to the samples one by one.
    var prng: std.Random.DefaultPrng = .init(97);
    const random = prng.random();
    const most_w = 90;
    const most_h = 70;
    const rows = try testing.allocator.alloc(u32, most_w * most_h);
    defer testing.allocator.free(rows);
    const banded = try testing.allocator.alloc(u32, most_w * most_h);
    defer testing.allocator.free(banded);
    const one = try testing.allocator.alloc(u32, most_w * most_h);
    defer testing.allocator.free(one);
    var bytes: [64 * 64 * 4]u8 = undefined;
    const budgets = [_]usize{ 64, 333, 4096, band_samples, band_samples_alone };
    var drawn: usize = 0;
    var layered: usize = 0;
    for (0..300) |_| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        const width: u32 = 1 + random.uintLessThan(u32, most_w);
        const height: u32 = 1 + random.uintLessThan(u32, most_h);
        var t = target(width, height, samples);
        t.clear = switch (random.uintLessThan(u32, 3)) {
            0 => 0,
            1 => 0xff336699,
            else => 0x80402010,
        };
        t.bits = if (random.boolean()) 8 else 4;
        const tw = 1 + random.uintLessThan(u32, 64);
        const th = 1 + random.uintLessThan(u32, 64);
        random.bytes(bytes[0 .. tw * th * 4]);
        for (0..tw * th) |k| {
            switch (random.uintLessThan(u32, 6)) {
                0 => bytes[k * 4 + 3] = 0,
                1 => bytes[k * 4 + 3] = 255,
                else => {},
            }
        }

        const texture: Texture = .{ .texels = bytes[0 .. tw * th * 4], .width = tw, .height = th };
        var positions: [3][24]f32 = undefined;
        var colors: [3][12]u32 = undefined;
        var row: [3][16]f32 = undefined;
        var texels: [3][24]f32 = undefined;
        var layer_rows: [3][16]f32 = undefined;
        var fills: [9]Fill = undefined;
        var indices: [12]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const wf: f32 = @floatFromInt(width);
        const hf: f32 = @floatFromInt(height);
        var count: usize = 0;
        const pushes = random.uintLessThan(u32, 4);
        for (0..pushes) |l| {
            const sw: i32 = @intCast(width * samples);
            const sh: i32 = @intCast(height * samples);
            const rect: Rect = .{
                .x = random.intRangeLessThan(i32, -8, sw),
                .y = random.intRangeLessThan(i32, -8, sh),
                .width = 1 + random.intRangeLessThan(i32, 0, sw + 8),
                .height = 1 + random.intRangeLessThan(i32, 0, sh + 8),
            };
            layer_rows[l] = layerRow(samples, rect);
            fills[count] = pushOf(&layer_rows[l], rect);
            count += 1;
        }

        layered += @intFromBool(pushes > 0);
        for (0..3) |k| {
            randomFills(random, wf, hf, &positions[k], &colors[k], &row[k]);
            const kind = random.uintLessThan(u32, 4);
            if (kind == 3) {
                fills[count] = .{ .positions = &positions[k], .colors = &colors[k], .indices = &indices, .row = &row[k] };
                count += 1;
                continue;
            }

            // Its texels its places turned and scaled to the texture or, for a radial
            // gradient, its square; some moved far off, where a texel's place loses bits.
            const radial = kind == 2;
            const angle = random.float(f32) * 6.2831853;
            const scale: f32 = if (radial) 6.0 / @max(wf, hf) else (0.05 + random.float(f32) * 4.0) * @as(f32, @floatFromInt(tw)) / wf;
            const far: f32 = switch (random.uintLessThan(u32, 4)) {
                0 => 1e4,
                1 => -3e5,
                else => 0,
            };
            const off: f32 = if (radial) -3 else far;
            const ca = @cos(angle) * scale;
            const sa = @sin(angle) * scale;
            for (0..12) |v| {
                const px = positions[k][v * 2];
                const py = positions[k][v * 2 + 1];
                texels[k][v * 2] = px * ca - py * sa + off;
                texels[k][v * 2 + 1] = px * sa + py * ca + off;
            }

            if (radial) {
                row[k] = radialRow(random.float(f32) * 1.98 - 0.99, @floatFromInt(random.uintLessThan(u32, 60)));
            }

            // A gradient's ramp, or a bitmap's one row, read at a row of the texture.
            if (radial or kind == 1) {
                if (random.boolean()) row[k][6] = @as(f32, @floatFromInt(random.uintLessThan(u32, th))) + 0.5;
            }

            const wrap: u32 = switch (random.uintLessThan(u32, 3)) {
                0 => 0,
                1 => REPEAT,
                else => MIRROR,
            };
            const smooth: u32 = if (random.boolean()) SMOOTH else 0;
            const snap: u32 = if (random.uintLessThan(u32, 4) == 0) SNAP else 0;
            fills[count] = .{
                .positions = &positions[k],
                .colors = &colors[k],
                .indices = &indices,
                .row = &row[k],
                .texels = &texels[k],
                .texture = texture,
                .flags = wrap | smooth | snap | (if (radial) RADIAL else 0),
            };
            count += 1;
        }

        for (0..pushes) |_| {
            fills[count] = popOf(.{ .gl = .over }, 0, 1);
            count += 1;
        }

        const n = width * height;
        const budget = budgets[random.uintLessThan(usize, budgets.len)];
        const other = budgets[random.uintLessThan(usize, budgets.len)];
        try draw(testing.allocator, &t, fills[0..count], rows[0..n], budget);
        try draw(testing.allocator, &t, fills[0..count], banded[0..n], other);
        t.flags = EXACT;
        try draw(testing.allocator, &t, fills[0..count], one[0..n], other);
        try testing.expectEqualSlices(u32, one[0..n], rows[0..n]);
        try testing.expectEqualSlices(u32, rows[0..n], banded[0..n]);
        for (rows[0..n]) |p| drawn += @intFromBool(p != t.clear);
    }

    try testing.expect(drawn > 60_000 and layered > 150);
}

test "a radial gradient's place runs from 0 at its focal point to 1 on the circle" {
    // Centred: the distance out.
    try testing.expectEqual(@as(f32, 0.5), Radial.place(0.5, 0, 0));
    try testing.expectEqual(@as(f32, 0.5), Radial.place(0.3, -0.4, 0));
    try testing.expectEqual(@as(f32, 2), Radial.place(0, 2, 0));
    // About a focal point a half along: halfway from it to the circle either way, and the
    // circle's own points 1 whichever of the two forms finds them.
    try testing.expectEqual(@as(f32, 0.5), Radial.place(0.75, 0, 0.5));
    try testing.expectEqual(@as(f32, 0.5), Radial.place(-0.25, 0, 0.5));
    try testing.expectEqual(@as(f32, 1), Radial.place(1, 0, 0.5));
    try testing.expectEqual(@as(f32, 1), Radial.place(-1, 0, 0.5));
    // The focal point itself: the first entry of one centred, the last of one off the centre.
    try testing.expectEqual(@as(f32, 0), Radial.place(0, 0, 0));
    try testing.expectEqual(@as(f32, 0), Radial.place(5e-7, -5e-7, 0));
    try testing.expectEqual(@as(f32, 1), Radial.place(0.5, 0, 0.5));
    // A focal point on the circle: the ray back across it reaches the far side, any other no further.
    try testing.expectEqual(@as(f32, 0.25), Radial.place(0.5, 0, 1));
    try testing.expectEqual(@as(f32, 1), Radial.place(1.5, 0, 1));
    // So far out that its square overflows a float: as far out as it is across.
    try testing.expectEqual(@as(f32, 4e19), Radial.place(-4e19, 1e19, 0.25));
    try testing.expectEqual(std.math.inf(f32), Radial.place(1, std.math.inf(f32), 0));
    // No number across is a place by what is left, as SwiftShader's maximum takes its second
    // operand: none toward the focal point's own side, the place along the axis on the other.
    const nan = std.math.nan(f32);
    try testing.expect(std.math.isNan(Radial.place(nan, 0.5, 0.5)));
    try testing.expect(std.math.isNan(Radial.place(0.25, nan, 0.5)));
    try testing.expectEqual(@as(f32, 0.5 * 0.25 / 0.75), Radial.place(0.75, nan, 0.5));
    try testing.expectEqual(@as(f32, 1), Radial.place(0.75, nan, 0));
}

test "a radial fill reads its ramp at each sample's place, rounded to the nearest entry" {
    // Places a 32nd to fifteen 32nds along x: entry 256 times each and a half, cut: 8, 24, 40.
    var out: [8]u32 = undefined;
    const t = target(8, 1, 1);
    const where = rectangle(0, 0, 8, 1);
    const places = [8]f32{ 0, 0, 0.5, 0, 0.5, 0, 0, 0 };
    try drawTextured(&t, &where, &white4, &places, &radialRow(0, 0), RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 8, 24, 40, 56, 72, 88, 104, 120 }, &entriesOf(8, &out));
    // No lower than the row's least entry: its middle is the least place read.
    try drawTextured(&t, &where, &white4, &places, &radialRow(0, 30), RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 30, 30, 40, 56, 72, 88, 104, 120 }, &entriesOf(8, &out));
    // Rounded, where a linear gradient's texel is cut: a place of 20 and a half 256ths is entry 21.
    const on_edge = [8]f32{ 20.5 / 256.0, 0, 20.5 / 256.0, 0, 20.5 / 256.0, 0, 20.5 / 256.0, 0 };
    try drawTextured(&t, &where, &white4, &on_edge, &radialRow(0, 0), RADIAL, entries_ramp, &out);
    try testing.expectEqual(@as(u32, 21), entriesOf(8, &out)[3]);

    // Past the circle the ramp is padded, reflected or repeated, as a texture past its edges.
    const past = [8]f32{ 0.75, 0, 2.75, 0, 2.75, 0, 0.75, 0 };
    try drawTextured(&t, &where, &white4, &past, &radialRow(0, 0), RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 224, 255, 255, 255, 255, 255, 255, 255 }, &entriesOf(8, &out));
    try drawTextured(&t, &where, &white4, &past, &radialRow(0, 0), RADIAL | MIRROR, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 224, 223, 159, 95, 31, 32, 96, 160 }, &entriesOf(8, &out));
    try drawTextured(&t, &where, &white4, &past, &radialRow(0, 0), RADIAL | REPEAT, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 224, 32, 96, 160, 224, 32, 96, 160 }, &entriesOf(8, &out));

    // About a focal point: from it, entry 0, out to the circle either way, nearer on its own side.
    const across = [8]f32{ -1, 0, 1, 0, 1, 0, -1, 0 };
    try drawTextured(&t, &where, &white4, &across, &radialRow(0.5, 0), RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 235, 192, 149, 107, 64, 21, 64, 192 }, &entriesOf(8, &out));
}

test "a fill is a radial gradient's only with the flag and a focal point in its row" {
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    const where = rectangle(0, 0, 4, 1);
    // Texels 10.5 to 13.5 across: the ramp's own entries where the fill is no radial gradient's.
    const texels = [8]f32{ 10, 0, 14, 0, 14, 0, 10, 0 };
    const plain = [4]u32{ 10, 11, 12, 13 };
    try drawTextured(&t, &where, &white4, &texels, &identity, RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &plain, &entriesOf(4, &out));
    try drawTextured(&t, &where, &white4, &texels, &radialRow(0, 0), 0, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &plain, &entriesOf(4, &out));
    // A focal point below a least entry of none, as no row has it: its texels the ramp's own.
    var row = identity;
    row[7] = 0.5;
    try drawTextured(&t, &where, &white4, &texels, &row, RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &plain, &entriesOf(4, &out));
    // And one that is: places of 10 radii and more, past the ramp's end.
    try drawTextured(&t, &where, &white4, &texels, &radialRow(0, 0), RADIAL, entries_ramp, &out);
    try testing.expectEqualSlices(u32, &.{ 255, 255, 255, 255 }, &entriesOf(4, &out));
}

test "a row's line reads its texture on that line, whatever the texels' second" {
    // Two rows of two texels: red and blue over blue and red.
    const bytes = red_blue ++ [8]u8{ 0, 0, 255, 255, 255, 0, 0, 255 };
    const texture: Texture = .{ .texels = &bytes, .width = 2, .height = 2 };
    var out: [4]u32 = undefined;
    const t = target(2, 2, 1);
    const where = rectangle(0, 0, 2, 2);
    try drawTextured(&t, &where, &white4, &where, &identity, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_blue, opaque_blue, opaque_red }, &out);
    var row = identity;
    row[6] = 1.5;
    try drawTextured(&t, &where, &white4, &where, &row, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_blue, opaque_red, opaque_blue, opaque_red }, &out);
    row[6] = 0.5;
    try drawTextured(&t, &where, &white4, &where, &row, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_blue, opaque_red, opaque_blue }, &out);
    // With no texels, the line's first texel.
    row[6] = 1.5;
    try drawTextured(&t, &where, &white4, &.{}, &row, 0, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_blue, opaque_blue, opaque_blue, opaque_blue }, &out);

    // A radial gradient's row reads its places' entries on the line, a texture of its own on its middle.
    const places = [8]f32{ 0, 0, 0, 0, 0, 0, 0, 0 };
    row = radialRow(0, 0);
    try drawTextured(&t, &where, &white4, &places, &row, RADIAL, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_red, opaque_red, opaque_red, opaque_red }, &out);
    row[6] = 1.5;
    try drawTextured(&t, &where, &white4, &places, &row, RADIAL, texture, &out);
    try testing.expectEqualSlices(u32, &.{ opaque_blue, opaque_blue, opaque_blue, opaque_blue }, &out);
}

test "a vertex whose texel is no finite number leaves its triangle's texels no numbers" {
    // SwiftShader sums each vertex' texel into the plane's constant, the others' times nothing:
    // an infinite one makes it no number, and every sample reads the first texel, clamped.
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    const where = rectangle(0, 0, 4, 1);
    const inf = std.math.inf(f32);
    inline for (.{ inf, std.math.nan(f32) }) |none| {
        const texels = [8]f32{ 100, 0, 104, 0, none, 0, none, 0 };
        try drawTextured(&t, &where, &white4, &texels, &identity, 0, entries_ramp, &out);
        try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &entriesOf(4, &out));
        // A radial gradient's place that is no number is read at the row's least entry.
        try drawTextured(&t, &where, &white4, &texels, &radialRow(0, 8), RADIAL, entries_ramp, &out);
        try testing.expectEqualSlices(u32, &.{ 8, 8, 8, 8 }, &entriesOf(4, &out));
    }

    // Rows of no numbers and of numbers past any ramp draw, and trap nowhere.
    const texels = [8]f32{ 0, 0, 1, 0, 1, 1, 0, 1 };
    for ([_]f32{ inf, -inf, std.math.nan(f32), 3e38, -3e38, 1e-40 }) |w| {
        var row = identity;
        row[7] = w;
        row[6] = w;
        try drawTextured(&t, &where, &white4, &texels, &row, RADIAL | MIRROR, entries_ramp, &out);
        try drawTextured(&t, &where, &white4, &texels, &row, SMOOTH, entries_ramp, &out);
    }
}

/// A mask's fill of `positions`, a rectangle's, pushed or popped at `depth`: no colours.
fn maskOf(positions: *const [8]f32, depth: u8, op: Stencil.Op) Fill {
    return .{ .positions = positions, .colors = &.{}, .indices = &quad, .row = &identity, .stencil = .{ .depth = depth, .op = op } };
}

/// A rectangle's fill of one colour within `depth` masks.
fn fillOf(positions: *const [8]f32, colors: *const [4]u32, depth: u8) Fill {
    return .{ .positions = positions, .colors = colors, .indices = &quad, .row = &identity, .stencil = .{ .depth = depth } };
}

test "a fill within a mask is drawn on the samples the mask covers, by the top-left rule" {
    // The mask's edges through the samples' centres: its left and top take theirs, as a fill's.
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    const mask = rectangle(0.5, 0.5, 2.5, 2.5);
    const whole = rectangle(0, 0, 4, 4);
    try draw(testing.allocator, &t, &.{ maskOf(&mask, 0, .push), fillOf(&whole, &white4, 1), maskOf(&mask, 1, .pop) }, &out, band_samples);
    const o: u32 = 0xffffffff;
    try testing.expectEqualSlices(u32, &.{ o, o, 0, 0, o, o, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }, &out);
    // A mask draws no colour itself, and one of no triangles covers nothing.
    try draw(testing.allocator, &t, &.{maskOf(&whole, 0, .push)}, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([16]u32, @splat(0)), &out);
    const none: Fill = .{ .positions = &whole, .colors = &.{}, .indices = &.{}, .row = &identity, .stencil = .{ .op = .push } };
    try draw(testing.allocator, &t, &.{ none, fillOf(&whole, &white4, 1) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([16]u32, @splat(0)), &out);
}

test "a mask's fills cover a sample once however they overlap" {
    // Two rectangles that share the middle column: counted twice there, the samples would hold
    // 2, which a fill within the one mask does not reach, and popped once would be left at 1.
    var out: [3]u32 = undefined;
    const t = target(3, 1, 1);
    const left = rectangle(0, 0, 2, 1);
    const right = rectangle(1, 0, 3, 1);
    const whole = rectangle(0, 0, 3, 1);
    const half: [4]u32 = @splat(0x80ffffff);
    try draw(testing.allocator, &t, &.{
        maskOf(&left, 0, .push),
        maskOf(&right, 0, .push),
        fillOf(&whole, &half, 1),
        maskOf(&left, 1, .pop),
        maskOf(&right, 1, .pop),
        // Another mask after it finds every sample at none again.
        maskOf(&right, 0, .push),
        fillOf(&whole, &half, 1),
    }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ 0x80808080, 0xc0c0c0c0, 0xc0c0c0c0 }, &out);
}

test "a mask within a mask covers where both do, and popped leaves the one before it" {
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    const outer = rectangle(0, 0, 3, 1);
    const inner = rectangle(2, 0, 4, 1);
    const whole = rectangle(0, 0, 4, 1);
    const red: [4]u32 = @splat(0xff0000ff);
    const green: [4]u32 = @splat(0xff00ff00);
    const blue: [4]u32 = @splat(0x80ff0000);
    try draw(testing.allocator, &t, &.{
        maskOf(&outer, 0, .push),
        // Before the inner one: the outer's three samples.
        fillOf(&whole, &red, 1),
        maskOf(&inner, 1, .push),
        // Within both: the third sample alone, not the fourth, which the outer leaves out.
        fillOf(&whole, &green, 2),
        maskOf(&inner, 2, .pop),
        // The outer's again, the third among them.
        fillOf(&whole, &blue, 1),
        maskOf(&outer, 1, .pop),
    }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ 0xff7f0080, 0xff7f0080, 0xff007f80, 0 }, &out);
    // A fill within no mask is drawn everywhere, whatever the samples hold: here the outer
    // mask's count, never popped.
    try draw(testing.allocator, &t, &.{ maskOf(&outer, 0, .push), fillOf(&whole, &red, 0) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([4]u32, @splat(0xffff0000)), &out);
    // And a fill within more masks than cover a sample nowhere.
    try draw(testing.allocator, &t, &.{ maskOf(&outer, 0, .push), fillOf(&whole, &red, 2) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([4]u32, @splat(0)), &out);
    // Nor where a sample counts more masks than the fill lies within: a count is compared for
    // equality, as the GPU's stencil is, so a fill within the outer mask alone leaves the third
    // sample while the inner one is pushed.
    try draw(testing.allocator, &t, &.{ maskOf(&outer, 0, .push), maskOf(&inner, 1, .push), fillOf(&whole, &red, 1) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ 0xffff0000, 0xffff0000, 0, 0 }, &out);

    // The same along a row longer than the sixteen counts compared at a time, a textured fill's too.
    var wide: [40]u32 = undefined;
    const row = target(40, 1, 1);
    const all = rectangle(0, 0, 40, 1);
    const right = rectangle(21, 0, 40, 1);
    const texel = [4]u8{ 255, 0, 0, 255 };
    var textured = fillOf(&all, &white4, 1);
    textured.texels = &all;
    textured.texture = .{ .texels = &texel, .width = 1, .height = 1 };
    for ([_]Fill{ fillOf(&all, &red, 1), textured }) |fill| {
        try draw(testing.allocator, &row, &.{ maskOf(&all, 0, .push), maskOf(&right, 1, .push), fill }, &wide, band_samples);
        for (wide, 0..) |pixel, x| try testing.expectEqual(@as(u32, if (x < 21) 0xffff0000 else 0), pixel);
    }
}

test "a sample counts 255 masks, and no further either way" {
    var out: [2]u32 = undefined;
    const t = target(2, 1, 1);
    const whole = rectangle(0, 0, 2, 1);
    const left = rectangle(0, 0, 1, 1);
    var fills: [260]Fill = undefined;
    for (0..255) |k| fills[k] = maskOf(&whole, @intCast(k), .push);
    fills[255] = fillOf(&whole, &white4, 255);
    try draw(testing.allocator, &t, fills[0..256], &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    // One more pushed leaves the count where it is: what lay within 255 still does.
    fills[255] = maskOf(&left, 255, .push);
    fills[256] = fillOf(&whole, &white4, 255);
    try draw(testing.allocator, &t, fills[0..257], &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    // Popped from none, a count stays none: a mask pushed after it is the first.
    try draw(testing.allocator, &t, &.{ maskOf(&whole, 0, .pop), maskOf(&left, 0, .push), fillOf(&whole, &white4, 1) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ white, 0 }, &out);
}

test "masks draw the same in bands of any height, and sample by sample" {
    var prng: std.Random.DefaultPrng = .init(59);
    const random = prng.random();
    var whole: [40 * 40]u32 = undefined;
    var other: [40 * 40]u32 = undefined;
    var masked: usize = 0;
    for (0..80) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        var t = target(40, 40, samples);
        t.clear = if (random.boolean()) 0 else 0xff336699;
        // Two masks, the second within the first, and a fill before, within and after each.
        var positions: [5][18]f32 = undefined;
        var colors: [5][9]u32 = undefined;
        var rows: [5][16]f32 = undefined;
        for (0..5) |k| randomFills(random, 40, 40, &positions[k], &colors[k], &rows[k]);
        var mask_at: [2][18]f32 = undefined;
        for (&mask_at) |*at| {
            var unused: [9]u32 = undefined;
            var row: [16]f32 = undefined;
            randomFills(random, 40, 40, at, &unused, &row);
            // Wide enough to cover something: its first triangle over a good part of the target.
            at[0..6].* = .{ random.float(f32) * 10 - 5, random.float(f32) * 10 - 5, 30 + random.float(f32) * 20, random.float(f32) * 12, random.float(f32) * 12, 30 + random.float(f32) * 20 };
        }

        var indices: [9]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const texels = [4]u8{ 255, 128, 0, 255 } ++ [4]u8{ 0, 64, 128, 128 };
        const texture: Texture = .{ .texels = &texels, .width = 2, .height = 1 };
        var fills: [9]Fill = undefined;
        const order = [9]struct { u8, u8, Stencil.Op }{
            .{ 0, 0, .keep }, .{ 5, 0, .push }, .{ 1, 1, .keep }, .{ 6, 1, .push }, .{ 2, 2, .keep },
            .{ 6, 2, .pop },  .{ 3, 1, .keep }, .{ 5, 1, .pop },  .{ 4, 0, .keep },
        };
        for (order, &fills) |o, *fill| {
            // Every other round the masks are never popped: their counts are a band's own, and
            // the next band's begin at none whatever the last one's rows were left holding.
            const popped = o[2] != .pop or round % 2 == 0;
            fill.* = if (o[0] >= 5) .{
                .positions = &mask_at[o[0] - 5],
                .colors = &.{},
                .indices = if (popped) &indices else indices[0..0],
                .row = &identity,
                .flags = if (round % 3 == 0) SNAP else 0,
                .stencil = .{ .depth = o[1], .op = o[2] },
            } else .{
                .positions = &positions[o[0]],
                .colors = &colors[o[0]],
                .indices = &indices,
                .row = &rows[o[0]],
                // One in three of the fills within masks reads a texture, at its positions.
                .texels = if (o[0] == round % 3 + 1) &positions[o[0]] else &.{},
                .texture = if (o[0] == round % 3 + 1) texture else null,
                .flags = if (o[0] == round % 3 + 1) REPEAT | SMOOTH else 0,
                .stencil = .{ .depth = o[1] },
            };
        }

        try draw(testing.allocator, &t, &fills, &whole, 1 << 24);
        // A row of pixels a band, then three.
        try draw(testing.allocator, &t, &fills, &other, 1);
        try testing.expectEqualSlices(u32, &whole, &other);
        try draw(testing.allocator, &t, &fills, &other, 3 * 40 * samples * samples);
        try testing.expectEqualSlices(u32, &whole, &other);
        t.flags = EXACT;
        try draw(testing.allocator, &t, &fills, &other, band_samples);
        try testing.expectEqualSlices(u32, &whole, &other);
        // Without the masks, more is drawn: they left something out.
        t.flags = 0;
        for (&fills) |*fill| fill.stencil = if (fill.stencil.op == .keep) .{} else .{ .depth = 200, .op = .pop };
        try draw(testing.allocator, &t, &fills, &other, band_samples);
        masked += @intFromBool(!std.mem.eql(u32, &whole, &other));
    }

    try testing.expect(masked > 60);
}

test "a stretch of samples within a mask is found from any sample of a row" {
    // Counts of 16 at a time and one by one: 40 samples, their stretches wherever.
    var prng: std.Random.DefaultPrng = .init(61);
    const random = prng.random();
    var counts: [40]u8 = undefined;
    for (0..400) |_| {
        const density = random.uintLessThan(u8, 8);
        for (&counts) |*count| count.* = if (random.uintLessThan(u8, 8) < density) 3 else random.uintLessThan(u8, 3);
        const l = random.uintLessThan(usize, 40);
        const r = l + random.uintLessThan(usize, 41 - l);
        var seen: [40]bool = @splat(false);
        var x: i32 = @intCast(l);
        while (nextRun(&counts, 3, &x, @intCast(r))) |run| {
            try testing.expect(run[0] < run[1] and run[0] >= @as(i32, @intCast(l)) and run[1] <= @as(i32, @intCast(r)));
            for (@intCast(run[0])..@intCast(run[1])) |i| seen[i] = true;
        }

        for (seen, 0..) |was, i| try testing.expectEqual(i >= l and i < r and counts[i] == 3, was);
    }
}

test "a mask's fill of positions that are no pairs, and a fill's of no colours, draw nothing" {
    var out: [4]u32 = undefined;
    const t = target(2, 2, 1);
    const whole = rectangle(0, 0, 2, 2);
    const odd: Fill = .{ .positions = whole[0..7], .colors = &.{}, .indices = &quad, .row = &identity, .stencil = .{ .op = .push } };
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{odd}, &out, band_samples));
    // A fill that draws needs its colours, within masks too.
    const bare: Fill = .{ .positions = &whole, .colors = &.{}, .indices = &quad, .row = &identity, .stencil = .{ .depth = 1 } };
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{bare}, &out, band_samples));
    // A mask's may hold some, unread, its vertices' or not.
    const colored: Fill = .{ .positions = &whole, .colors = white4[0..3], .indices = &quad, .row = &identity, .stencil = .{ .op = .push } };
    try draw(testing.allocator, &t, &.{ colored, fillOf(&whole, &white4, 1) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([4]u32, @splat(white)), &out);
}

test "counts are raised sixteen at a time as one at a time" {
    var prng = std.Random.DefaultPrng.init(5);
    const random = prng.random();
    for (0..200) |_| {
        var counts: [53]u8 = undefined;
        for (&counts) |*count| count.* = random.uintLessThan(u8, 4);
        var expected = counts;
        const from = random.uintLessThan(usize, 20);
        const to = from + random.uintLessThan(usize, counts.len - from + 1);
        const depth = random.uintLessThan(u8, 4);
        for (expected[from..to]) |*count| {
            if (count.* == depth) count.* = depth + 1;
        }

        recount(counts[from..to], depth, depth + 1);
        try testing.expectEqualSlices(u8, &expected, &counts);
    }
}

/// A layer pushed over `rect`, of samples, on a target of `samples` a pixel, its view and stage
/// as the WebGL backend's drawInto sets them for it.
fn layerRow(samples: u32, rect: Rect) [16]f32 {
    const n: f32 = @floatFromInt(samples);
    const x: f32 = @floatFromInt(rect.x);
    const y: f32 = @floatFromInt(rect.y);
    const w: f32 = @floatFromInt(rect.width);
    const h: f32 = @floatFromInt(rect.height);
    return .{ 2 * n / w, 2 * n / h, -1 + 2 * (0 - x) / w, -(1 - 2 * (0 - y) / h), x, y, 1, 1 / n, 0, 0, 0, 0, 0, 0, 0, 0 };
}

fn pushOf(row: *const [16]f32, rect: Rect) Fill {
    return .{ .positions = &.{}, .colors = &.{}, .indices = &.{}, .row = row, .op = .push, .rect = rect };
}

fn popOf(blend: Blend, depth: u8, coarse: u8) Fill {
    return .{ .positions = &.{}, .colors = &.{}, .indices = &.{}, .row = &identity, .op = .pop, .blend = blend, .stencil = .{ .depth = depth }, .coarse = coarse };
}

test "a layer in the normal blend onto a clear target is its fills" {
    var direct: [16]u32 = undefined;
    var layered: [16]u32 = undefined;
    for ([_]u32{ 1, 2, 4 }) |samples| {
        const t = target(4, 4, samples);
        const where = rectangle(0.3, 0.6, 3.1, 2.9);
        const colors = [4]u32{ 0x80ff8040, 0x40ffffff, 0xc0102030, 0xff00ff00 };
        const fill: Fill = .{ .positions = &where, .colors = &colors, .indices = &quad, .row = &identity };
        try draw(testing.allocator, &t, &.{fill}, &direct, band_samples);
        const rect: Rect = .{ .width = @intCast(4 * samples), .height = @intCast(4 * samples) };
        const row = layerRow(samples, rect);
        try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fill, popOf(.{ .gl = .over }, 0, 1) }, &layered, band_samples);
        try testing.expectEqualSlices(u32, &direct, &layered);
    }
}

test "a layer is drawn within its rectangle, through its own view, and composited where it lies on the target" {
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    // Past the target's left and top: its fills lie where they would on the target.
    const rect: Rect = .{ .x = -1, .y = 1, .width = 3, .height = 2 };
    const row = layerRow(1, rect);
    const whole = rectangle(-4, -4, 8, 8);
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&whole, &white4, 0), popOf(.{ .gl = .over }, 0, 1) }, &out, band_samples);
    const o: u32 = white;
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0, o, o, 0, 0, o, o, 0, 0, 0, 0, 0, 0 }, &out);
    // A fill's sample on the layer's right edge is outside it, as at the target's.
    const right = rectangle(1.5, 0, 2, 4);
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&right, &white4, 0), popOf(.{ .gl = .over }, 0, 1) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0, 0, o, 0, 0, 0, o, 0, 0, 0, 0, 0, 0 }, &out);
}

test "solid spans fill every length without touching their neighbours" {
    const pixel = 0xff012345;
    var row: [279]u32 = undefined;
    for (1..5) |left| {
        for (1..274) |len| {
            @memset(&row, 0xabcdefab);
            solidSpan(row[left..][0..len], pixel);
            for (row, 0..) |got, i| {
                const expected: u32 = if (i >= left and i < left + len) pixel else 0xabcdefab;
                try testing.expectEqual(expected, got);
            }
        }
    }
}

test "a repeated blend stops at the first differing group and respects the span" {
    const before = 0x81234567;
    const after = 0xcc000022;
    var row: [136]u32 = undefined;
    for (32..132) |length| {
        for (0..length + 1) |changed| {
            @memset(&row, before);
            const left = 1 + length % 4;
            const span = row[left..][0..length];
            if (changed < length) span[changed] ^= 0x01000000;
            const done = paintSame(span, before, after);
            try testing.expectEqual(changed / 16 * 16, done);
            for (span, 0..) |got, i| {
                const expected: u32 = if (i < done) after else if (i == changed) before ^ 0x01000000 else before;
                try testing.expectEqual(expected, got);
            }
            try testing.expectEqual(before, row[left - 1]);
            try testing.expectEqual(before, row[left + length]);
        }
    }
}

test "translucent spans over a stripe keep exact coordinates at rounding ties" {
    const width = 151;
    const height = 11;
    const triangle = [_]f32{ 5.5, 0.875, 150.25, 3.625, 141, 10.75 };
    const mask = rectangle(1, 1, width - 1, height - 1);
    const stripe = rectangle(91, 0, 114, height);
    const black: [3]u32 = @splat(0x80000000);
    const blue: [4]u32 = @splat(0xffff0000);
    var row = identity;
    // Near half opacity over blue, the interpolated alpha can put
    // blue on either side of 127.5 after a long run over black.
    row[11] = 127.5 / 128.0;
    const top: Fill = .{
        .positions = &triangle,
        .colors = &black,
        .indices = &.{ 0, 1, 2 },
        .row = &row,
        .stencil = .{ .depth = 1 },
    };
    const fills = [_]Fill{
        fillOf(&stripe, &blue, 0),
        maskOf(&mask, 0, .push),
        top,
        maskOf(&mask, 1, .pop),
    };
    for ([_]u32{ 1, 2, 4 }) |n| {
        var t = target(width, height, n);
        t.clear = 0xff000000;
        var banded: [width * height]u32 = undefined;
        var exact: [width * height]u32 = undefined;
        try draw(testing.allocator, &t, &fills, &banded, width * n * n * 3);
        t.flags = EXACT;
        try draw(testing.allocator, &t, &fills, &exact, band_samples);
        try testing.expectEqualSlices(u32, &exact, &banded);
    }
}

test "solid spans are clipped to an offset layer across bands and respect masks" {
    const rect: Rect = .{ .x = -3, .y = 3, .width = 14, .height = 13 };
    const row = layerRow(2, rect);
    // The thin end leaves empty spans, the wide end extends past the layer.
    const wedge = [_]f32{ 2.5, 1, -6, 9, 8, 8 };
    const red: [3]u32 = @splat(0xff0000ff);
    const mask = rectangle(2, 4, 4, 7);
    const whole = rectangle(-8, -8, 10, 10);
    const fills = [_]Fill{
        pushOf(&row, rect),
        .{ .positions = &wedge, .colors = &red, .indices = &.{ 0, 1, 2 }, .row = &identity },
        maskOf(&mask, 0, .push),
        fillOf(&whole, &white4, 1),
        maskOf(&mask, 1, .pop),
        popOf(.{ .gl = .over }, 0, 1),
    };
    var t = target(7, 9, 2);
    var banded: [7 * 9]u32 = undefined;
    var exact: [7 * 9]u32 = undefined;
    try draw(testing.allocator, &t, &fills, &banded, 7 * 2 * 2 * 2);
    t.flags = EXACT;
    try draw(testing.allocator, &t, &fills, &exact, band_samples);
    try testing.expectEqualSlices(u32, &exact, &banded);
    try testing.expectEqual(white, banded[5 * 7 + 3]);
    try testing.expectEqual(0xffff0000, banded[5 * 7 + 1]);
    try testing.expectEqual(0, banded[5 * 7 + 6]);
}

test "a composite reads what is below as its blend mode does" {
    var out: [1]u32 = undefined;
    var t = target(1, 1, 1);
    t.clear = 0xff336699;
    const rect: Rect = .{ .width = 1, .height = 1 };
    const row = layerRow(1, rect);
    const whole = rectangle(0, 0, 1, 1);
    const grey: [4]u32 = @splat(0xff808080);
    const cases = [_]struct { Blend, u32 }{
        // 0x33 × 128 / 255 = 25.6, 0x66 × 128 / 255 = 51.2, 0x99 × 128 / 255 = 76.8.
        .{ .{ .gl = .off, .mode = MULTIPLY }, 0xff1a334d },
        .{ .{ .gl = .multiply }, 0xff1a334d },
        .{ .{ .gl = .off, .mode = DIFFERENCE }, 0xff4d1a19 },
        .{ .{ .gl = .off, .mode = LIGHTEN }, 0xff808099 },
        .{ .{ .gl = .off, .mode = DARKEN }, 0xff336680 },
        .{ .{ .gl = .add }, 0xffb3e6ff },
        .{ .{ .gl = .off, .mode = SUBTRACT }, 0xff000019 },
        .{ .{ .gl = .off, .mode = INVERT }, 0xffcc9966 },
        // An alpha mask keeps what is below by the layer's alpha: all of it.
        .{ .{ .gl = .alpha_mask }, 0xff336699 },
        .{ .{ .gl = .off, .mode = ERASE }, 0 },
    };
    for (cases) |c| {
        try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&whole, &grey, 0), popOf(c[0], 0, 1) }, &out, band_samples);
        try testing.expectEqual(c[1], out[0]);
    }

    // The layer's colour transform on its straight colour: half its alpha, then normal.
    var halved = identity;
    halved[11] = 0.5;
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&whole, &grey, 0), popOf(.{ .gl = .over, .row = &halved }, 0, 1) }, &out, band_samples);
    try testing.expectEqual(@as(u32, 0xff5a738d), out[0]);

    // At half alpha a mask truncates each channel, including the alpha.
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&whole, &grey, 0), popOf(.{ .gl = .alpha_mask, .row = &halved }, 0, 1) }, &out, band_samples);
    try testing.expectEqual(@as(u32, 0x7f19334c), out[0]);
}

test "a composite is drawn where the masks below it pass, and a layer's masks count from none" {
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    const rect: Rect = .{ .width = 4, .height = 1 };
    const row = layerRow(1, rect);
    const left = rectangle(0, 0, 3, 1);
    const right = rectangle(1, 0, 4, 1);
    const whole = rectangle(0, 0, 4, 1);
    try draw(testing.allocator, &t, &.{
        maskOf(&left, 0, .push),
        pushOf(&row, rect),
        // Within the layer, one mask, whatever the target holds.
        maskOf(&right, 0, .push),
        fillOf(&whole, &white4, 1),
        maskOf(&right, 1, .pop),
        popOf(.{ .gl = .over }, 1, 1),
        maskOf(&left, 1, .pop),
    }, &out, band_samples);
    try testing.expectEqualSlices(u32, &.{ 0, white, white, 0 }, &out);
}

test "a coarse layer is halved to its blocks' means before it is composited" {
    var out: [1]u32 = undefined;
    var t = target(1, 1, 2);
    t.clear = white;
    const rect: Rect = .{ .width = 2, .height = 2 };
    const row = layerRow(2, rect);
    const half = rectangle(0, 0, 0.5, 1);
    // Sample by sample: two of black, two of white; halved, 127.5 up.
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&half, &white4, 0), popOf(.{ .gl = .off, .mode = DIFFERENCE }, 0, 1) }, &out, band_samples);
    try testing.expectEqual(@as(u32, 0xff808080), out[0]);
    // Halved first, a white of half its alpha: 1 - 128/255 of the white below, 127.
    try draw(testing.allocator, &t, &.{ pushOf(&row, rect), fillOf(&half, &white4, 0), popOf(.{ .gl = .off, .mode = DIFFERENCE }, 0, 2) }, &out, band_samples);
    try testing.expectEqual(@as(u32, 0xff7f7f7f), out[0]);
    // A layer off its blocks, or on a target not of whole blocks, is refused.
    const odd: Rect = .{ .x = 1, .width = 2, .height = 2 };
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{ pushOf(&row, odd), popOf(.{}, 0, 2) }, &out, band_samples));
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{ pushOf(&row, rect), popOf(.{}, 0, 4) }, &out, band_samples));
}

test "a fill drawn straight in a blend mode is cut to its scissor and blended unrounded" {
    var out: [4]u32 = undefined;
    var t = target(4, 1, 1);
    t.clear = 0xff204060;
    const whole = rectangle(0, 0, 4, 1);
    const colors: [4]u32 = @splat(0x80ff8040);
    var fill = fillOf(&whole, &colors, 0);
    fill.blend = .{ .gl = .add };
    fill.rect = .{ .x = 1, .width = 2, .height = 1 };
    try draw(testing.allocator, &t, &.{fill}, &out, band_samples);
    // 0x60 + 128 × 255 / 255 … each channel the shade's own, not its byte's.
    const s = Transform.of(&identity).shade(straight(0x80ff8040));
    const added = pack(clamp01(s + destination(0xff204060)) * @as(F4, @splat(255.0)));
    try testing.expectEqualSlices(u32, &.{ 0xff204060, added, added, 0xff204060 }, &out);
}

test "layers wholly off the target, right of, below and left of it, draw nothing, with masks or none" {
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    const whole = rectangle(0, 0, 4, 4);
    const red: [4]u32 = @splat(0xff0000ff);
    const off = [_]Rect{
        // Right of it, beside its rows and past them; below it; left of it, beside its rows.
        .{ .x = 100000, .y = 0, .width = 16, .height = 4 },
        .{ .x = 100000, .y = 100000, .width = 16, .height = 16 },
        .{ .x = 4, .y = -2, .width = 2, .height = 8 },
        .{ .x = 0, .y = 100000, .width = 4, .height = 4 },
        .{ .x = -2, .y = 4, .width = 8, .height = 2 },
        .{ .x = -100, .y = 0, .width = 16, .height = 4 },
        .{ .x = -2, .y = 0, .width = 2, .height = 4 },
    };
    for (off) |rect| {
        const row = layerRow(1, rect);
        const inside = rectangle(0, 0, @floatFromInt(rect.width), @floatFromInt(rect.height));
        for ([_]Blend{ .{ .gl = .over }, .{ .gl = .alpha_mask }, .{ .gl = .off, .mode = DIFFERENCE } }) |blend| {
            for ([_]u8{ 1, 2 }) |coarse| {
                try draw(testing.allocator, &t, &.{
                    fillOf(&whole, &white4, 0),
                    pushOf(&row, rect),
                    fillOf(&inside, &red, 0),
                    popOf(blend, 0, coarse),
                }, &out, band_samples);
                try testing.expectEqualSlices(u32, &@as([16]u32, @splat(white)), &out);

                // Within masks below it, and masks of its own.
                try draw(testing.allocator, &t, &.{
                    fillOf(&whole, &white4, 0),
                    maskOf(&whole, 0, .push),
                    pushOf(&row, rect),
                    maskOf(&inside, 0, .push),
                    fillOf(&inside, &red, 1),
                    maskOf(&inside, 1, .pop),
                    popOf(blend, 1, coarse),
                    maskOf(&whole, 1, .pop),
                }, &out, band_samples);
                try testing.expectEqualSlices(u32, &@as([16]u32, @splat(white)), &out);
            }
        }
    }
}

test "a fill drawn straight whose scissor lies past a layer's limits is refused" {
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    const rect: Rect = .{ .x = -5, .width = 16, .height = 4 };
    const row = layerRow(1, rect);
    const whole = rectangle(0, 0, 16, 4);
    for ([_]Rect{
        .{ .x = std.math.minInt(i32), .width = 4, .height = 4 },
        .{ .x = std.math.maxInt(i32), .width = 4, .height = 4 },
        .{ .y = std.math.minInt(i32), .width = 4, .height = 4 },
        .{ .width = std.math.maxInt(i32), .height = 4 },
        .{ .width = 4, .height = -1 },
    }) |scissor| {
        var fill = fillOf(&whole, &white4, 0);
        fill.blend = .{ .gl = .add };
        fill.rect = scissor;
        try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{ pushOf(&row, rect), fill, popOf(.{ .gl = .over }, 0, 1) }, &out, band_samples));
        try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{fill}, &out, band_samples));
    }
}

test "a pop with no push, and layers nested past the most, are refused; a push never popped draws nothing" {
    var out: [4]u32 = undefined;
    const t = target(2, 2, 1);
    const rect: Rect = .{ .width = 2, .height = 2 };
    const row = layerRow(1, rect);
    const whole = rectangle(0, 0, 2, 2);
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{popOf(.{}, 0, 1)}, &out, band_samples));
    // Nor is a pop of no blend, a mask's blend, or a layer of no size.
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{ pushOf(&row, rect), .{ .positions = &.{}, .colors = &.{}, .indices = &.{}, .row = &identity, .op = .pop } }, &out, band_samples));
    var blended = maskOf(&whole, 0, .push);
    blended.blend = .{};
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{blended}, &out, band_samples));
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &.{pushOf(&row, .{ .width = 0, .height = 2 })}, &out, band_samples));
    try draw(testing.allocator, &t, &.{ fillOf(&whole, &white4, 0), pushOf(&row, rect), fillOf(&whole, &@as([4]u32, @splat(0xff0000ff)), 0) }, &out, band_samples);
    try testing.expectEqualSlices(u32, &@as([4]u32, @splat(white)), &out);

    var deep: [max_layers + 1]Fill = undefined;
    for (&deep) |*fill| fill.* = pushOf(&row, rect);
    try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &deep, &out, band_samples));
    try draw(testing.allocator, &t, deep[0 .. max_layers - 1], &out, band_samples);
}

test "a layer begun with a texture holds a texel a block, in bands of any height" {
    // Four texels by three, premultiplied RGBA, red first.
    const texels = [_]u8{
        255, 0, 0,   255, 0,  128, 0,  128, 0,  0,  0,  0,   10,  20,  30,  40,
        1,   2, 3,   4,   50, 60,  70, 80,  90, 90, 90, 255, 200, 100, 50,  255,
        0,   0, 255, 255, 7,  7,   7,  7,   0,  0,  0,  0,   255, 255, 255, 255,
    };
    const texture: Texture = .{ .texels = &texels, .width = 4, .height = 3 };
    for ([_]u32{ 1, 2, 4 }) |samples| {
        const n: i32 = @intCast(samples);
        // The layer one pixel in and one down, on the target's whole pixels; its last column past it.
        const t = target(4, 4, samples);
        const rect: Rect = .{ .x = n, .y = n, .width = 4 * n, .height = 3 * n };
        const row = layerRow(samples, rect);
        var push = pushOf(&row, rect);
        push.texture = texture;
        push.coarse = @intCast(samples);
        const fills = [_]Fill{ push, popOf(.{ .gl = .over }, 0, 1) };
        for ([_]usize{ 1, 64, band_samples }) |budget| {
            var out: [16]u32 = undefined;
            try draw(testing.allocator, &t, &fills, &out, budget);
            for (0..4) |y| {
                for (0..4) |x| {
                    const want: u32 = if (x == 0 or y == 0) 0 else blk: {
                        const k = ((y - 1) * 4 + x - 1) * 4;
                        break :blk (@as(u32, texels[k + 3]) << 24) | (@as(u32, texels[k]) << 16) | (@as(u32, texels[k + 1]) << 8) | texels[k + 2];
                    };
                    try testing.expectEqual(want, out[y * 4 + x]);
                }
            }
        }
    }
}

test "held rows start inside clipped blocks and never borrow from outside the band" {
    const stride = 11;
    const h = 5;
    var texels: [stride * h * 4]u8 = undefined;
    for (&texels, 0..) |*v, i| v.* = @intCast(i + 1);
    const texture: Texture = .{ .width = stride, .height = h, .texels = &texels };
    const width = 12;
    const whole: Rect = .{ .width = width, .height = 8 };
    for ([_]usize{ 1, 2, 4 }) |n| {
        const block: i32 = @intCast(n);
        const rect: Rect = .{ .x = -1, .y = -1, .width = stride * block, .height = h * block };
        const on = rect.cut(whole);
        const held: Held = .{ .texture = texture, .block = n };
        for (0..8) |top| {
            var samples: [width * 3]u32 = @splat(0xffffffff);
            var counts: [samples.len]u8 = @splat(7);
            fillLayer(&samples, &counts, width, @intCast(top), @intCast(top + 3), on, rect, held);
            for (samples, counts, 0..) |pixel, depth, i| {
                const x = i % width;
                const y = top + i / width;
                if (x >= on.width or y >= on.height) {
                    try testing.expectEqual(@as(u32, 0xffffffff), pixel);
                    try testing.expectEqual(7, depth);
                    continue;
                }

                const k: u32 = @intCast(((y + 1) / n * stride + (x + 1) / n) * 4);
                const expected = ((k + 4) << 24) | ((k + 1) << 16) | ((k + 2) << 8) | (k + 3);
                try testing.expectEqual(expected, pixel);
                try testing.expectEqual(0, depth);
            }
        }
    }
}

test "layer composites reuse only equal pairs within the same blend and transform" {
    const p = 0x80302010;
    const d = 0xff404040;
    const upper = [_]u32{ 0, p, p, p, p, 0x00ffffff, p, p, p, 0 };
    const below = [_]u32{ 0, d, d, 0, 0, d, 0, 0, 0, d };
    const counts = [_]u8{ 1, 1, 1, 1, 1, 1, 1, 0, 1, 1 };
    const rect: Rect = .{ .width = 5, .height = 2 };
    var halved = identity;
    halved[11] = 0.5;
    for ([_]Blend{ .{}, .{ .row = &halved }, .{ .gl = .alpha_mask }, .{ .gl = .off, .mode = DIFFERENCE } }) |blend| {
        var lower = below;
        compositeLayer(&lower, &counts, &upper, 5, 0, 2, rect, &blend, 1);
        for (lower, upper, below, counts) |pixel, f, b, count| {
            const front: F4 = if (f >> 24 == 0) @splat(0.0) else fetch(f);
            const want = if (count == 0) b else Blending.apply(&blend, blend.transform(), front, b);
            try testing.expectEqual(want, pixel);
        }
    }
}

test "a layer begun with a texture not its rectangle's size in blocks is refused" {
    const texels: [96]u8 = @splat(0);
    var out: [16]u32 = undefined;
    const t = target(4, 4, 2);
    const rect: Rect = .{ .x = 0, .y = 0, .width = 6, .height = 4 };
    const row = layerRow(2, rect);
    for ([_][3]u32{ .{ 3, 2, 1 }, .{ 2, 3, 2 }, .{ 3, 2, 3 }, .{ 3, 2, 0 }, .{ 6, 4, 2 } }) |c| {
        var push = pushOf(&row, rect);
        push.texture = .{ .texels = texels[0 .. c[0] * c[1] * 4], .width = c[0], .height = c[1] };
        push.coarse = @intCast(c[2]);
        const fills = [_]Fill{ push, popOf(.{ .gl = .over }, 0, 1) };
        try testing.expectError(error.InvalidParams, draw(testing.allocator, &t, &fills, &out, band_samples));
    }
}

fn drawLayered(gpa: std.mem.Allocator, t: *const Target, fills: []const Fill, out: []u32) !void {
    try draw(gpa, t, fills, out, 64);
}

test "a layered draw that runs out of memory is refused whole, holding nothing" {
    var out: [16]u32 = undefined;
    const t = target(4, 4, 2);
    const outer: Rect = .{ .x = -2, .y = 2, .width = 8, .height = 6 };
    const inner: Rect = .{ .x = 2, .y = 0, .width = 4, .height = 8 };
    const outer_row = layerRow(2, outer);
    const inner_row = layerRow(2, inner);
    const whole = rectangle(0, 0, 4, 4);
    const fills = [_]Fill{
        maskOf(&whole, 0, .push),
        pushOf(&outer_row, outer),
        fillOf(&whole, &white4, 0),
        pushOf(&inner_row, inner),
        fillOf(&whole, &white4, 0),
        popOf(.{ .gl = .off, .mode = DIFFERENCE }, 0, 1),
        popOf(.{ .gl = .over }, 1, 1),
    };
    try testing.checkAllAllocationFailures(testing.allocator, drawLayered, .{ &t, &fills, &out });
}

/// The fills drawn into `out` as `draw` draws them, but their bands in a random order, as
/// instances on several threads that share them out draw them (rasterBandAt).
fn drawOutOfOrder(gpa: std.mem.Allocator, random: std.Random, t: *const Target, fills: []const Fill, out: []u32, budget: usize) Error!void {
    var drawing = try Drawing.begin(gpa, t, fills, budget);
    defer drawing.end();
    const order = try gpa.alloc(usize, drawing.bands);
    defer gpa.free(order);
    for (order, 0..) |*b, k| b.* = k;
    random.shuffle(usize, order);
    for (order) |b| {
        drawing.next = b;
        const rows = drawing.step() orelse return error.InvalidParams;
        @memcpy(out[rows.first * t.width ..][0..rows.pixels.len], rows.pixels);
    }
}

test "layers draw the same in bands of any height, and sample by sample" {
    var prng: std.Random.DefaultPrng = .init(83);
    const random = prng.random();
    var whole: [24 * 24]u32 = undefined;
    var other: [24 * 24]u32 = undefined;
    var differs: usize = 0;
    for (0..120) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        var t = target(24, 24, samples);
        t.clear = if (random.boolean()) 0 else 0xff336699;
        const side: i32 = @intCast(24 * samples);
        var positions: [6][18]f32 = undefined;
        var colors: [6][9]u32 = undefined;
        var rows: [6][16]f32 = undefined;
        for (0..6) |k| randomFills(random, 24, 24, &positions[k], &colors[k], &rows[k]);
        var indices: [9]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        // Two layers, the second within the first, each anywhere about the target, on whole blocks
        // where coarse, whatever the target's samples; a mask on the target, and one within the
        // inner layer.
        var rects: [2]Rect = undefined;
        var layer_rows: [2][16]f32 = undefined;
        var coarse: [2]u8 = undefined;
        for (&rects, &layer_rows, &coarse) |*rect, *row, *c| {
            c.* = if (random.uintLessThan(u32, 3) == 0) @intCast(2 * random.uintLessThan(u32, 2) + 2) else 1;
            const cs: i32 = c.*;
            rect.* = .{
                .x = @divFloor(random.intRangeAtMost(i32, -side, side), cs) * cs,
                .y = @divFloor(random.intRangeAtMost(i32, -side, side), cs) * cs,
                .width = (random.intRangeAtMost(i32, 1, side) + cs - 1) & -cs,
                .height = (random.intRangeAtMost(i32, 1, side) + cs - 1) & -cs,
            };
            row.* = layerRow(samples, rect.*);
        }

        const gls = [_]Blend.Gl{ .off, .over, .add, .screen, .multiply, .alpha_mask };
        var blends: [3]Blend = undefined;
        for (&blends) |*b| {
            b.* = .{
                .gl = gls[random.uintLessThan(usize, gls.len)],
                .mode = random.uintLessThan(u8, 14),
                .fresh = random.boolean(),
                .solid = random.boolean(),
                .below = random.uintLessThan(u8, 4),
                .row = if (random.boolean()) &rows[5] else null,
            };
        }

        var fills: [13]Fill = undefined;
        var n: usize = 0;
        const fill = struct {
            fn of(p: *const [18]f32, c: *const [9]u32, i: *const [9]u32, r: *const [16]f32, depth: u8) Fill {
                return .{ .positions = p, .colors = c, .indices = i, .row = r, .stencil = .{ .depth = depth } };
            }
        }.of;
        fills[n] = fill(&positions[0], &colors[0], &indices, &rows[0], 0);
        n += 1;
        fills[n] = .{ .positions = &positions[1], .colors = &.{}, .indices = indices[0..3], .row = &identity, .stencil = .{ .op = .push } };
        n += 1;
        fills[n] = pushOf(&layer_rows[0], rects[0]);
        n += 1;
        fills[n] = fill(&positions[2], &colors[2], &indices, &rows[2], 0);
        n += 1;
        fills[n] = pushOf(&layer_rows[1], rects[1]);
        n += 1;
        fills[n] = .{ .positions = &positions[4], .colors = &.{}, .indices = indices[0..3], .row = &identity, .stencil = .{ .op = .push } };
        n += 1;
        fills[n] = fill(&positions[3], &colors[3], &indices, &rows[3], 1);
        n += 1;
        fills[n] = popOf(blends[0], 0, coarse[1]);
        n += 1;
        // One drawn straight onto the outer layer, cut to a scissor of its own.
        fills[n] = fill(&positions[4], &colors[4], &indices, &rows[4], 0);
        fills[n].blend = blends[2];
        fills[n].rect = .{ .x = random.intRangeAtMost(i32, -4, side), .y = random.intRangeAtMost(i32, -4, side), .width = random.intRangeAtMost(i32, 0, side), .height = random.intRangeAtMost(i32, 0, side) };
        n += 1;
        fills[n] = popOf(blends[1], 1, coarse[0]);
        n += 1;
        fills[n] = fill(&positions[5], &colors[5], &indices, &rows[5], 1);
        n += 1;

        try draw(testing.allocator, &t, fills[0..n], &whole, 1 << 24);
        try draw(testing.allocator, &t, fills[0..n], &other, 1);
        try testing.expectEqualSlices(u32, &whole, &other);
        try draw(testing.allocator, &t, fills[0..n], &other, 3 * 24 * samples * samples);
        try testing.expectEqualSlices(u32, &whole, &other);
        @memset(&other, 0);
        try drawOutOfOrder(testing.allocator, random, &t, fills[0..n], &other, 24 * samples * samples);
        try testing.expectEqualSlices(u32, &whole, &other);
        t.flags = EXACT;
        try draw(testing.allocator, &t, fills[0..n], &other, band_samples);
        try testing.expectEqualSlices(u32, &whole, &other);
        t.flags = 0;
        // Without its layers it draws otherwise: they did something.
        try draw(testing.allocator, &t, &.{ fills[0], fills[3], fills[10] }, &other, band_samples);
        differs += @intFromBool(!std.mem.eql(u32, &whole, &other));
        _ = round;
    }

    try testing.expect(differs > 90);
}
