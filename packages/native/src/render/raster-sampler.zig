//! RGBA8 texture sampling, wrapping and radial gradient coordinates, one
//! sample at a time or four lanes at once. The sampler is translated from
//! SwiftShader's src/Pipeline/SamplerCore.cpp, which carries this notice:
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
const math = @import("raster-math.zig");
const F4 = math.F4;
const I4 = math.I4;
const U4 = math.U4;

/// A textured fill's flags, how its texture is read (scene.ts, SMOOTH, REPEAT and MIRROR):
/// the four texels about a place mixed, and past its edges repeated or mirrored, else its
/// edge's texels. Repeated where both are set, as the GPU path's sampler is.
pub const SMOOTH: u32 = 2;
pub const REPEAT: u32 = 4;
pub const MIRROR: u32 = 8;

/// A texture: premultiplied RGBA bytes, red first, a row at a time from the top.
pub const Texture = struct {
    texels: []const u8,
    width: u32,
    height: u32,
};

/// A float as an int, towards zero, as SSE converts one: the least int for what is none or past an int.
fn truncated(x: f32) i32 {
    if (!(x >= -2147483648.0 and x < 2147483648.0)) return std.math.minInt(i32);

    return @intFromFloat(x);
}

pub const Wrap = enum { clamp, repeat, mirror };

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
pub const Sampler = struct {
    texels: [*]const u8,
    width: i32,
    height: i32,
    fw: f32,
    fh: f32,
    wrap: Wrap,
    smooth: bool,

    pub fn of(texture: *const Texture, flags: u32) Sampler {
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

    pub inline fn nearest(u: f32, size: i32, wrap: Wrap) u32 {
        return (turn(u, wrap) * @as(u32, @intCast(size))) >> 16;
    }

    /// The two texels about coordinate `u` of `size`, and the second's weight.
    fn about(u: f32, size: i32, wrap: Wrap) struct { i32, i32, f32 } {
        var c = u;
        switch (wrap) {
            .clamp => {
                c = if (c > 0.0) c else 0.0;
                c = if (c < math.below_one) c else math.below_one;
            },
            .mirror => {
                c = c * 0.5;
                c = 2.0 * @abs(c - math.roundEven(c));
                c = if (c < math.below_one) c else math.below_one;
            },
            .repeat => {
                c = c - @floor(c);
                c = if (c < math.below_one) c else math.below_one;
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
    pub inline fn texel(s: *const Sampler, x: i32, y: i32) F4 {
        const at = (@as(usize, @intCast(y)) * @as(usize, @intCast(s.width)) + @as(usize, @intCast(x))) * 4;
        const wide = I4{ s.texels[at + 2], s.texels[at + 1], s.texels[at], s.texels[at + 3] } * @as(I4, @splat(256));
        return @floatFromInt(wide);
    }

    /// The texture at (tx, ty) in its texels, which the shader divides by its size: its
    /// premultiplied colour, 0 to 1 a channel, in a pixel's byte order.
    pub fn read(s: *const Sampler, tx: f32, ty: f32) F4 {
        const u = tx / s.fw;
        const v = ty / s.fh;
        if (!s.smooth) {
            const x = nearest(u, s.width, s.wrap);
            const y = nearest(v, s.height, s.wrap);
            return s.texel(@intCast(x), @intCast(y)) * @as(F4, @splat(math.inv_ff00));
        }

        const x0, const x1, const fu = about(u, s.width, s.wrap);
        const y0, const y1, const fv = about(v, s.height, s.wrap);
        const c00 = s.texel(x0, y0);
        const c10 = s.texel(x1, y0);
        const c01 = s.texel(x0, y1);
        const c11 = s.texel(x1, y1);
        const upper = c00 + @as(F4, @splat(fu)) * (c10 - c00);
        const lower = c01 + @as(F4, @splat(fu)) * (c11 - c01);
        return (upper + @as(F4, @splat(fv)) * (lower - upper)) * @as(F4, @splat(math.inv_ff00));
    }
};

/// A radial gradient's row as the radial fill program's vertex shader reads
/// it (fillVertex's vRadial): the focal point, and the least place its ramp
/// is read at, the middle of the row's least entry.
pub const Radial = struct {
    focal: f32,
    least: f32,

    /// Where p, in the gradient square's place (a unit its radius), lies out
    /// from the focal point (f, 0) to the circle along the ray through it:
    /// radialPlace of render's webgl/programs.ts, each operation an f32's in
    /// the shader's order, a maximum its second operand where either is no
    /// number, as SwiftShader's is.
    pub fn place(px: f32, py: f32, f: f32) f32 {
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
        const below: F4 = @splat(math.below_one);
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
pub inline fn read4(s: *const Sampler, texels: []const u8, comptime smooth: bool, tx: F4, ty: F4) [4]F4 {
    const u = tx / @as(F4, @splat(s.fw));
    const v = ty / @as(F4, @splat(s.fh));
    const width: U4 = @splat(@intCast(s.width));
    const scale: F4 = @splat(256.0);
    const norm: F4 = @splat(math.inv_ff00);
    // A texel's bytes are R, G, B and A; a pixel's B, G, R and A.
    const order = [4]u5{ 2, 1, 0, 3 };
    var out: [4]F4 = undefined;
    if (!smooth) {
        const height: U4 = @splat(@intCast(s.height));
        const x = (turn4(u, s.wrap) * width) >> @splat(16);
        const y = (turn4(v, s.wrap) * height) >> @splat(16);
        const words = texels4(texels, y * width + x);
        inline for (0..4) |c| out[c] = math.channel4(words, order[c]) * scale * norm;
        return out;
    }

    const across = About4.of(u, s.width, s.wrap);
    const down = About4.of(v, s.height, s.wrap);
    const w00 = texels4(texels, down.first * width + across.first);
    const w10 = texels4(texels, down.first * width + across.second);
    const w01 = texels4(texels, down.second * width + across.first);
    const w11 = texels4(texels, down.second * width + across.second);
    inline for (0..4) |c| {
        const c00 = math.channel4(w00, order[c]) * scale;
        const c10 = math.channel4(w10, order[c]) * scale;
        const c01 = math.channel4(w01, order[c]) * scale;
        const c11 = math.channel4(w11, order[c]) * scale;
        const upper = c00 + across.weight * (c10 - c00);
        const lower = c01 + across.weight * (c11 - c01);
        out[c] = (upper + down.weight * (lower - upper)) * norm;
    }

    return out;
}

/// Radial.place, lane for lane: each of its answers found, and the one its branches take kept.
pub inline fn place4(px: F4, py: F4, f: f32) F4 {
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

const testing = std.testing;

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
    const short = math.below_one * 4.0 - 0.5 - 3.0;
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
