//! Reduce samples to pixels. Bitmap draws round each halving up at a tie.
//! Stage frames round only once, after adding every sample in the pixel.

const std = @import("std");
const math = @import("raster-math.zig");
const B4 = math.B4;
const U4 = math.U4;

/// Four pixels' mean, a channel at a time, a half up: a halving's (HALVE_PASS, `halve`).
pub inline fn mean4(a: u32, b: u32, c: u32, d: u32) u32 {
    var pixel: u32 = 0;
    inline for (.{ 0, 8, 16, 24 }) |shift| {
        const sum = ((a >> shift) & 0xff) + ((b >> shift) & 0xff) + ((c >> shift) & 0xff) + ((d >> shift) & 0xff);
        pixel |= ((sum + 2) >> 2) << shift;
    }

    return pixel;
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
pub fn resolve4(comptime average: bool, samples: []u32, stride: usize, width: usize, rows: usize) void {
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
pub fn halve(samples: []u32, stride: usize, width: usize, rows: usize) void {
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

const testing = std.testing;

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
