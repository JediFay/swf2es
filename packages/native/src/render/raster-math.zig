//! Vector lanes and rounding shared by the CPU rasterizer's scalar and SIMD paths.
//! The order of the f32 operations has to agree with SwiftShader at ties.

const std = @import("std");

pub const F4 = @Vector(4, f32);
pub const I4 = @Vector(4, i32);
pub const B4 = @Vector(4, u8);
pub const U4 = @Vector(4, u32);

/// Half a unit in the last place of 1: the most one f32 operation on values up to 1 rounds by.
pub const unit_round: f32 = 1.0 / 16777216.0;
/// Normalize a texel byte held in the high byte of a 16-bit channel.
pub const inv_ff00: f32 = 1.0 / 65280.0;
/// The float below 1, which SwiftShader keeps a texture's coordinate under.
pub const below_one: f32 = @bitCast(@as(u32, 0x3f7fffff));

/// To the nearest whole number, a half to the even one, as GLSL's roundEven and SSE's conversion.
pub fn roundEven(x: f32) f32 {
    const whole: f32 = 8388608.0;
    const a = @abs(x);
    // Whole already, or not a number.
    if (!(a < whole)) return x;

    return std.math.copysign((a + whole) - whole, x);
}

/// Each lane's channel `c` of four pixels or texels, a byte of each word, as a float.
pub inline fn channel4(words: U4, comptime c: u5) F4 {
    return @floatFromInt((words >> @splat(c * 8)) & @as(U4, @splat(0xff)));
}
