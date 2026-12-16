//! A fragment's colour transform and blend onto the pixel below it.
//! Keep each f32 operation in shader order, with no fused multiply-add.
//! A single pixel's channels are BGRA. Four pixels use one vector per channel.

const std = @import("std");
const math = @import("raster-math.zig");
const F4 = math.F4;
const I4 = math.I4;
const B4 = math.B4;
const U4 = math.U4;

/// The floats SwiftShader takes a normalized byte and a 16-bit channel by.
const inv_255: f32 = 1.0 / 255.0;
const inv_65535: f32 = 1.0 / 65535.0;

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

    pub fn transform(b: *const Blend) ?Transform {
        return if (b.row) |row| Transform.of(row) else null;
    }

    /// WebGL's composite paths: the program's formula, fixed blending
    /// (normal, add, screen or multiply), or the separate alpha mask program.
    pub const Gl = enum(u3) { off, over, add, screen, multiply, alpha_mask };
};

/// The blend modes as BLEND_FRONT takes them apart (render's scene.ts).
pub const MULTIPLY = 2;
pub const SCREEN = 3;
pub const LIGHTEN = 4;
pub const DARKEN = 5;
pub const DIFFERENCE = 6;
pub const ADD = 7;
pub const SUBTRACT = 8;
pub const INVERT = 9;
pub const ALPHA = 10;
pub const ERASE = 11;
pub const OVERLAY = 12;
pub const HARDLIGHT = 13;
/// How a pixel in a layer drawn for its blend mode alone reads what is below (scene.ts).
const BELOW_INVERTED = 1;
const BELOW_SUBTRACTED = 2;
const BELOW_CLEARED = 3;

/// Within 0 to 1, as the shader's clamp and the blend's: not a number is 0.
pub inline fn clamp01(v: F4) F4 {
    const zero: F4 = @splat(0.0);
    const one: F4 = @splat(1.0);
    const low = @select(f32, v > zero, v, zero);
    return @select(f32, low < one, low, one);
}

/// A premultiplied ARGB pixel's bytes as the floats the blend reads a destination by.
pub inline fn destination(d: u32) F4 {
    const bytes: B4 = @bitCast(d);
    const wide: I4 = bytes;
    return @as(F4, @floatFromInt(wide * @as(I4, @splat(257)))) * @as(F4, @splat(inv_65535));
}

/// A premultiplied source over a destination, as 255ths not yet rounded: `k` is one less the source's alpha.
pub inline fn over(s: F4, k: F4, d: u32) F4 {
    return clamp01(s + destination(d) * k) * @as(F4, @splat(255.0));
}

/// 255ths within 0 to 255 rounded, a half to even, into a pixel's bytes.
pub inline fn pack(t: F4) u32 {
    const whole: F4 = @splat(8388608.0);
    const rounded: @Vector(4, u32) = @intFromFloat((t + whole) - whole);
    const bytes: B4 = @intCast(rounded);
    return @bitCast(bytes);
}

/// Whether any of the 255ths lies within `window` of where its rounding turns.
pub inline fn nearTie(t: F4, window: f32) bool {
    const part = t - @floor(t);
    return @reduce(.Or, @abs(part - @as(F4, @splat(0.5))) <= @as(F4, @splat(window)));
}

/// A straight RGBA colour, red lowest, as floats in a pixel's byte order: blue, green, red, alpha.
pub inline fn straight(color: u32) F4 {
    const c = F4{
        @floatFromInt((color >> 16) & 0xff),
        @floatFromInt((color >> 8) & 0xff),
        @floatFromInt(color & 0xff),
        @floatFromInt(color >> 24),
    };
    return c * @as(F4, @splat(inv_255));
}

/// A row's colour transform in a pixel's byte order.
pub const Transform = struct {
    mul: F4,
    add: F4,

    pub fn of(row: *const [16]f32) Transform {
        return .{
            .mul = .{ row[10], row[9], row[8], row[11] },
            .add = .{ row[14], row[13], row[12], row[15] },
        };
    }

    pub fn plain(t: *const Transform) bool {
        return @reduce(.And, t.mul == @as(F4, @splat(1))) and
            @reduce(.And, t.add == @as(F4, @splat(0)));
    }

    /// The fragment shader on a straight colour: transformed, clamped, premultiplied.
    pub inline fn shade(t: *const Transform, color: F4) F4 {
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
    pub fn window(t: *const Transform, drift: f32) f32 {
        const mul = @reduce(.Max, @abs(t.mul));
        const add = @reduce(.Max, @abs(t.add));
        const channel = mul * drift + 2.0 * math.unit_round * (2.0 * mul + add);
        return 255.0 * (3.0 * channel + 12.0 * math.unit_round);
    }
};

/// A pixel's bytes as SwiftShader reads an RGBA8 texture's by texelFetch, a
/// layer's or the copy of what is below it: each byte the high one of 16
/// bits, times the float nearest 1/65280, as its sampler normalizes them.
pub inline fn fetch(p: u32) F4 {
    const bytes: B4 = @bitCast(p);
    const wide: I4 = bytes;
    return @as(F4, @floatFromInt(wide * @as(I4, @splat(256)))) * @as(F4, @splat(math.inv_ff00));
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

/// `front`, a premultiplied pixel, onto `d`, the pixel below: the pixel written. Its
/// layer's colour transform first, on its straight colour where it covers anything
/// (LAYER_COLOR); then GL's blending of it and the bytes below, read as the blend reads a
/// destination, or the program's formula of it and those bytes read as a texture's; the
/// result rounded once to bytes, a half to even.
pub inline fn apply(b: *const Blend, transform: ?Transform, front_in: F4, d: u32) u32 {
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

/// `over` of four premultiplied sources, a channel a vector, onto four pixels: 255ths not yet rounded.
pub inline fn over4(s: [4]F4, d: U4) [4]F4 {
    const k = @as(F4, @splat(1.0)) - s[3];
    var t: [4]F4 = undefined;
    inline for (0..4) |c| {
        const below = math.channel4(d, c) * @as(F4, @splat(257.0)) * @as(F4, @splat(inv_65535));
        t[c] = clamp01(s[c] + below * k) * @as(F4, @splat(255.0));
    }

    return t;
}

/// pack, lane for lane.
pub inline fn pack4(t: [4]F4) U4 {
    const whole: F4 = @splat(8388608.0);
    var pixel: U4 = @splat(0);
    inline for (0..4) |c| {
        const rounded: U4 = @intFromFloat((t[c] + whole) - whole);
        pixel |= rounded << @splat(c * 8);
    }

    return pixel;
}

test "four lanes of source over round like four single pixels" {
    const below = U4{ 0xff030201, 0x80404040, 0xfffefdfc, 0 };
    for (0..256) |i| {
        // Vary alpha across lanes, including the two endpoints, with
        // neighbouring bytes on opposite sides of a rounding boundary.
        var src: [4]F4 = undefined;
        var expected: U4 = undefined;
        inline for (0..4) |lane| {
            const alpha = @as(f32, @floatFromInt((i + 63 * lane) % 256)) * inv_255;
            const pixel = F4{ 0.125, 0.5, 0.875, 1 } * @as(F4, @splat(alpha));
            inline for (0..4) |c| src[c][lane] = pixel[c];
            expected[lane] = pack(over(pixel, @splat(1.0 - alpha), below[lane]));
        }
        try std.testing.expectEqual(expected, pack4(over4(src, below)));
    }
}
