//! BitmapData's pixel operations that are loops over its pixels, as the
//! player's JS made them before this replaced it: copyChannel, merge,
//! paletteMap and a colour matrix filter over rows a copy reads and writes,
//! colorTransform in place, noise and perlinNoise drawn. Each on
//! unmultiplied ARGB where Flash's results show it works, written back as
//! the store keeps it, premultiplied, and opaque where the store is. A row
//! is read as the pixels before it left it, so that where the source is the
//! destination a move down or right repeats what was written, as in Flash.
//! bitmap.zig wraps them for Wasm.
//!
//! perlinNoise's noise (Noise below) is the reference implementation of
//! SVG's feTurbulence, as the player's turbulence.ts ports it:
//! Derived from https://www.w3.org/TR/SVG11/filters.html#feTurbulenceElement,
//! Copyright © 2015 W3C® (MIT, ERCIM, Keio, Beihang), under the W3C software
//! license.
const std = @import("std");
const color = @import("color.zig");
const premultiply = color.premultiply;
const unmultiply = color.unmultiply;
const toInt32 = color.toInt32;

/// The destination's rows, `w` pixels of `h` rows `dst_stride` apart, and
/// the source's they read, `src_stride` apart, which may be the same block.
pub const Rows = extern struct {
    w: u32,
    h: u32,
    dst: u32,
    dst_stride: u32,
    src: u32,
    src_stride: u32,
    /// Whether the destination store is transparent: an opaque one keeps an alpha of 255.
    transparent: u32,
    /// Opaque bitmaps supply their stored colour even with a reduced alpha.
    source_opaque: u32 = 0,
};

/// copyChannel: the source's channel at `from` (-1 for none, which copies 0) into the destination's at `to`.
pub const ChannelParams = extern struct {
    rows: Rows,
    from: i32,
    to: u32,
};

/// merge's multipliers, red, green, blue and alpha, each a uint.
pub const MergeParams = extern struct {
    rows: Rows,
    muls: [4]u32,
};

/// threshold compares to the already masked target and writes the premultiplied fill.
pub const ThresholdParams = extern struct {
    rows: Rows,
    comparison: u32,
    mask: u32,
    target: u32,
    fill: u32,
    copy_source: u32,
};

/// paletteMap's tables, red's, green's, blue's and alpha's, 256 entries each, at `tables`.
pub const PaletteParams = extern struct {
    rows: Rows,
    tables: u32,
    unused: u32,
};

pub const MatrixSource = enum(u32) { stage, @"opaque", transparent, _ };

/// A colour matrix filter's map of the source rows into the destination's.
/// Only a stage layer uses (sx, sy) and `near`. BitmapData clips both
/// rectangles before the call and takes `empty` for pairs of clear pixels.
pub const MatrixParams = extern struct {
    rows: Rows,
    sx: i32,
    sy: i32,
    near_x: i32,
    near_y: i32,
    near_w: u32,
    near_h: u32,
    empty: u32,
    source_kind: MatrixSource,
    matrix: [20]f64,
};

/// colorTransform over w × h pixels at `pixels`, `stride` apart, in place:
/// each channel's multiplier in 256ths and its offset, red, green, blue,
/// alpha, as the JS computed them (doubles, truncated, so any of them).
pub const TransformParams = extern struct {
    w: u32,
    h: u32,
    pixels: u32,
    stride: u32,
    mul: [4]f64,
    add: [4]f64,
};

/// noise over `count` pixels at `pixels`: Park-Miller's generator at
/// `state`, which the call leaves where it got to, values lo + r % span.
pub const NoiseParams = extern struct {
    count: u32,
    pixels: u32,
    state: u32,
    lo: u32,
    span: i32,
    channels: u32,
    gray: u32,
    transparent: u32,
};

/// What `words` makes of each word.
pub const WordKind = enum(u32) {
    /// An unmultiplied value into an opaque store: alpha 255, which premultiplies to itself.
    solid,
    /// An unmultiplied value into a transparent store.
    premultiply,
    /// A transparent store's pixel as its value.
    unmultiply,
    /// An opaque store's pixel as its value, which it is.
    plain,
};

/// setPixels', setVector's, getPixels' and getVector's words, `count` at
/// `words`, each made in place the store's pixel of a value or the value
/// of a pixel (`kind`, a WordKind). `swap` where the values' bytes lie in
/// the other order than the store's words, as a big-endian ByteArray's
/// do: reversed before a value is taken, and after one is made.
pub const WordsParams = extern struct {
    count: u32,
    words: u32,
    kind: u32,
    swap: u32,
};

const B_SIZE = 0x100;
const PERLIN_N: f64 = 0x1000;
pub const LATTICE = B_SIZE + B_SIZE + 2;

/// perlinNoise's rows y0 to y0 + h of a w-wide bitmap at `pixels`: the
/// generator's lattice (LATTICE i32s) and four channels' gradients (LATTICE
/// × 2 f64s each) as turbulence.ts set them up from the seed, and `octaves`
/// offsets (x, y) at `offsets`.
pub const PerlinParams = extern struct {
    w: u32,
    h: u32,
    y0: u32,
    pixels: u32,
    lattice: u32,
    gradients: u32,
    offsets: u32,
    octaves: u32,
    channels: u32,
    gray: u32,
    fractal: u32,
    stitch: u32,
    transparent: u32,
    unused: u32,
    /// The frequencies, adjusted where stitching.
    fx: f64,
    fy: f64,
    /// Stitching's tile, in lattice cells, at the first octave.
    stitch_w: f64,
    stitch_h: f64,
};

/// `argb` as a store keeps it: premultiplied, and opaque where it is.
fn keep(transparent: bool, argb: u32) u32 {
    return premultiply(if (transparent) argb else argb | 0xff000000);
}

/// The bytes of `h` rows of `w` pixels `stride` apart, worked out in 64
/// bits: null for no rows, a stride under a row, or more than a 32-bit
/// memory holds, which a wrapped product would let through.
pub fn rowsBytes(w: u32, h: u32, stride: u32) ?usize {
    if (w == 0 or h == 0 or w > stride) return null;
    const n = ((@as(u64, h) - 1) * stride + w) * 4;
    return if (n > std.math.maxInt(u32)) null else @intCast(n);
}

/// The bytes of `count` things of `size` bytes, worked out in 64 bits: null past a 32-bit memory.
pub fn bytesOf(count: u64, size: u64) ?usize {
    const n = count * size;
    return if (count > std.math.maxInt(u32) or n > std.math.maxInt(u32)) null else @intCast(n);
}

/// Read in order. Only a move right by one to three words can make a
/// pixel depend on another in the same four. Later groups and rows see
/// preceding writes, as they do in the scalar loop.
fn copied(dst: [*]u32, src: [*]const u32, p: Rows, comptime reads_dest: bool, ctx: anytype) void {
    const transparent = p.transparent != 0;
    for (0..p.h) |row| {
        const d = dst + row * p.dst_stride;
        const s = src + row * p.src_stride;
        var i: usize = 0;
        if (@intFromPtr(d) <= @intFromPtr(s) or @intFromPtr(d) - @intFromPtr(s) >= @sizeOf(Four)) {
            while (i + 4 <= p.w) : (i += 4) {
                const input: Four = s[i..][0..4].*;
                const current: Four = if (reads_dest) d[i..][0..4].* else @splat(0);
                const a = if (p.source_opaque != 0) input else readFour(input);
                const b = if (reads_dest and transparent) readFour(current) else current;
                const out = ctx.four(a, b);
                d[i..][0..4].* = if (transparent) premultiplyFour(out) else out | @as(Four, @splat(0xff000000));
            }
        }

        while (i < p.w) : (i += 1) {
            const a = if (p.source_opaque != 0) s[i] else readColor(s[i]);
            const b = if (!reads_dest) 0 else if (transparent) readColor(d[i]) else d[i];
            d[i] = keep(transparent, ctx.one(a, b));
        }
    }
}

pub fn copyChannel(dst: [*]u32, src: [*]const u32, p: *const ChannelParams) void {
    const Ctx = struct {
        from: i32,
        to: u5,

        fn one(c: @This(), s: u32, d: u32) u32 {
            const v: u32 = if (c.from < 0) 0 else (s >> @intCast(c.from)) & 0xff;
            return (d & ~(@as(u32, 0xff) << c.to)) | (v << c.to);
        }

        fn four(c: @This(), s: Four, d: Four) Four {
            const v: Four = if (c.from < 0) @splat(0) else (s >> @splat(@intCast(c.from))) & @as(Four, @splat(255));
            return (d & @as(Four, @splat(~(@as(u32, 255) << c.to)))) | (v << @splat(c.to));
        }
    };
    copied(dst, src, p.rows, true, Ctx{ .from = p.from, .to = @intCast(p.to) });
}

pub fn merge(dst: [*]u32, src: [*]const u32, p: *const MergeParams) void {
    const Ctx = struct {
        muls: [4]u32,

        /// Only bits 8 to 15 of d × 256 + (s − d) × m survive, even
        /// for a multiplier outside [0, 256]. A wrapping product suffices.
        fn one(c: @This(), s: u32, d: u32) u32 {
            var out: u32 = 0;
            inline for (.{ 16, 8, 0, 24 }, 0..) |shift, k| {
                const a = (s >> shift) & 255;
                const b = (d >> shift) & 255;
                const v = (b << 8) +% ((a -% b) *% c.muls[k]);
                out |= ((v >> 8) & 255) << shift;
            }
            return out;
        }

        fn four(c: @This(), s: Four, d: Four) Four {
            const mask: Four = @splat(255);
            var out: Four = @splat(0);
            inline for (.{ 16, 8, 0, 24 }, 0..) |shift, k| {
                const a = (s >> @splat(shift)) & mask;
                const b = (d >> @splat(shift)) & mask;
                const v = (b << @splat(8)) +% ((a -% b) *% @as(Four, @splat(c.muls[k])));
                out |= ((v >> @splat(8)) & mask) << @splat(shift);
            }
            return out;
        }
    };
    copied(dst, src, p.rows, true, Ctx{ .muls = p.muls });
}

/// copyPixels' merge, a pixel premultiplied over another as Flash blends them: s + ((d * (256 -
/// sa)) >> 8) a channel, at most 255, and d where s is clear.
pub fn overOne(s: u32, d: u32) u32 {
    const sa = s >> 24;
    if (sa == 255) return s;
    if (sa == 0) return d;
    const k = 256 - sa;
    var out: u32 = 0;
    inline for (.{ 0, 8, 16, 24 }) |shift| {
        const c: u32 = @min(255, ((s >> shift) & 0xff) + ((((d >> shift) & 0xff) * k) >> 8));
        out |= c << shift;
    }

    return out;
}

const Pairs = @Vector(8, u16);
const Four = @Vector(4, u32);
const Channels = @Vector(16, u8);

/// Each pixel's alpha in both of its 16-bit lanes.
fn alphas(px: Four) Pairs {
    const a: @Vector(4, u16) = @intCast(px >> @splat(24));
    return @shuffle(u16, a, undefined, @Vector(8, i32){ 0, 0, 1, 1, 2, 2, 3, 3 });
}

/// A channel times k / 256, truncated. Even at k = 256 each product fits in
/// 16 bits. Keep the red and blue products separate from the green and alpha.
fn scaleFour(px: Four, k: Pairs) Four {
    const pairs: Pairs = @bitCast(px);
    const rb = (pairs & @as(Pairs, @splat(0xff))) * k;
    const ag = (pairs >> @splat(8)) * k;
    return @bitCast((rb >> @splat(8)) | (ag & @as(Pairs, @splat(0xff00))));
}

/// A clear source leaves the destination even if its colour is nonzero.
/// Any colour above its alpha can overflow a byte, so add with saturation.
pub fn overFour(s: Four, d: Four) Four {
    const k = @as(Pairs, @splat(256)) - alphas(s);
    const under: Channels = @bitCast(scaleFour(d, k));
    const top: Channels = @bitCast(@select(u32, s < @as(Four, @splat(0x01000000)), @as(Four, @splat(0)), s));
    return @bitCast(under +| top);
}

/// An alpha bitmap scales every source channel, including alpha, by a / 256
/// except that a fully opaque mask leaves the pixel intact.
fn maskedFour(s: Four, mask: Four) Four {
    const a = alphas(mask);
    const k = a + ((a + @as(Pairs, @splat(1))) >> @splat(8));
    return scaleFour(s, k);
}

fn maskedOne(s: u32, mask: u32) u32 {
    const a = mask >> 24;
    if (a == 255) return s;
    var out: u32 = 0;
    inline for (.{ 0, 8, 16, 24 }) |shift| {
        out |= ((((s >> shift) & 0xff) * a) >> 8) << shift;
    }
    return out;
}

/// Blend the source or, for a masked copy without mergeAlpha onto a
/// transparent bitmap, replace the destination with the scaled pixels.
/// In-place copies stay in the player for Flash's read-after-write order.
pub inline fn over(dst: [*]u32, src: [*]const u32, p: Rows, mask: ?[*]const u32, comptime replace: bool) void {
    const solid: u32 = if (p.transparent != 0) 0 else 0xff000000;
    const solids: Four = @splat(solid);
    for (0..p.h) |row| {
        const d = dst + row * p.dst_stride;
        const s = src + row * p.src_stride;
        var i: usize = 0;
        while (i + 4 <= p.w) : (i += 4) {
            const px: Four = s[i..][0..4].*;
            const top = if (mask) |a| maskedFour(px, a[row * p.w + i ..][0..4].*) else px;
            d[i..][0..4].* = if (replace) top else overFour(top, d[i..][0..4].*) | solids;
        }

        while (i < p.w) : (i += 1) {
            const px = if (mask) |a| maskedOne(s[i], a[row * p.w + i]) else s[i];
            d[i] = if (replace) px else overOne(px, d[i]) | solid;
        }
    }
}

/// Compare unsigned words after masking. Return the number of matches.
/// The player keeps self-copies in scan order, so this path can process
/// independent groups of four. Keep four running counts until the end.
pub fn threshold(dst: [*]u32, src: [*]const u32, p: *const ThresholdParams) u32 {
    const mask: Four = @splat(p.mask);
    const target: Four = @splat(p.target);
    const fill: Four = @splat(p.fill);
    var counts: Four = @splat(0);
    var count: u32 = 0;
    for (0..p.rows.h) |y| {
        const d = dst + y * p.rows.dst_stride;
        const s = src + y * p.rows.src_stride;
        var i: usize = 0;
        while (i + 4 <= p.rows.w) : (i += 4) {
            const raw: Four = s[i..][0..4].*;
            const hit = testThreshold(raw & mask, target, p.comparison);
            const other: Four = if (p.copy_source != 0) raw else d[i..][0..4].*;
            d[i..][0..4].* = @select(u32, hit, fill, other);
            counts += @select(u32, hit, @as(Four, @splat(1)), @as(Four, @splat(0)));
        }
        while (i < p.rows.w) : (i += 1) {
            const raw = s[i];
            if (testThreshold(raw & p.mask, p.target, p.comparison)) {
                d[i] = p.fill;
                count += 1;
            } else if (p.copy_source != 0) {
                d[i] = raw;
            }
        }
    }

    return @reduce(.Add, counts) + count;
}

// OPERATIONS in packages/player/src/bitmap/ops.ts.
fn testThreshold(v: anytype, target: @TypeOf(v), comparison: u32) @TypeOf(v < target) {
    return switch (comparison) {
        0 => v < target,
        1 => v <= target,
        2 => v > target,
        3 => v >= target,
        4 => v == target,
        else => v != target,
    };
}

/// `premultiply` four pixels at a time: a channel times alpha over 255, to the nearest, is
/// (t + (t >> 8)) >> 8 of t = c * a + 128, with no division; red and blue at once in the two
/// halves of a word, each product at most 65,153.
fn premultiplyFour(v: @Vector(4, u32)) @Vector(4, u32) {
    const V = @Vector(4, u32);
    const halves: V = @splat(0x00ff00ff);
    const a = v >> @splat(24);
    const rb = (v & halves) * a + @as(V, @splat(0x00800080));
    const g = ((v >> @splat(8)) & @as(V, @splat(0xff))) * a + @as(V, @splat(0x80));
    return (v & @as(V, @splat(0xff000000))) |
        (((rb + ((rb >> @splat(8)) & halves)) >> @splat(8)) & halves) |
        ((g + (g >> @splat(8))) & @as(V, @splat(0xff00)));
}

/// BitmapData reads pack the channels even when one exceeds 255, as with
/// a short setPixels. The matrix filters use color.unmultiply instead.
fn readColor(pixel: u32) u32 {
    const a = pixel >> 24;
    if (a == 255) return pixel;
    const k = color.reciprocal[a];
    var out = pixel & 0xff000000;
    inline for (.{ 0, 8, 16 }) |shift| {
        const c = (pixel >> shift) & 255;
        out |= ((c * k + 127) >> 8) << shift;
    }
    return out;
}

/// `readColor` four pixels at a time.
fn readFour(v: @Vector(4, u32)) @Vector(4, u32) {
    // Solid pixels, as most of an image's are, are their values.
    if (@reduce(.And, v >= @as(@Vector(4, u32), @splat(0xff000000)))) return v;
    const a: [4]u32 = v >> @splat(24);
    const k = @Vector(4, u32){ color.reciprocal[a[0]], color.reciprocal[a[1]], color.reciprocal[a[2]], color.reciprocal[a[3]] };
    var out = v & @as(@Vector(4, u32), @splat(0xff000000));
    inline for (.{ 0, 8, 16 }) |shift| {
        const c = (v >> @splat(shift)) & @as(@Vector(4, u32), @splat(0xff));
        const channel = (c * k + @as(@Vector(4, u32), @splat(127))) >> @splat(8);
        out |= channel << @splat(shift);
    }

    return out;
}

inline fn countPixel(bins: *[1024]u32, p: u32) void {
    bins[(p >> 16) & 255] += 1;
    bins[256 + ((p >> 8) & 255)] += 1;
    bins[512 + (p & 255)] += 1;
    bins[768 + (p >> 24)] += 1;
}

/// Add a band to the four channel histograms. An opaque store reports
/// its stored bytes even where a threshold left a smaller alpha.
pub fn histogram(bins: *[1024]u32, pixels: []const u32, comptime transparent: bool) void {
    var i: usize = 0;
    while (i + 4 <= pixels.len) : (i += 4) {
        const input: Four = pixels[i..][0..4].*;
        const values = if (transparent) readFour(input) else input;
        inline for (0..4) |j| countPixel(bins, values[j]);
    }

    for (pixels[i..]) |p| countPixel(bins, if (transparent) readColor(p) else p);
}

/// What `words` makes of one word.
fn wordOne(w: u32, comptime kind: WordKind, comptime swap: bool) u32 {
    const value = if (swap and kind != .unmultiply and kind != .plain) @byteSwap(w) else w;
    const made = switch (kind) {
        .solid => value | 0xff000000,
        .premultiply => premultiply(value),
        .unmultiply => readColor(value),
        .plain => value,
    };
    return if (swap and (kind == .unmultiply or kind == .plain)) @byteSwap(made) else made;
}

/// `wordOne` of four words.
fn wordFour(v: @Vector(4, u32), comptime kind: WordKind, comptime swap: bool) @Vector(4, u32) {
    const value = if (swap and kind != .unmultiply and kind != .plain) @byteSwap(v) else v;
    const made = switch (kind) {
        .solid => value | @as(@Vector(4, u32), @splat(0xff000000)),
        .premultiply => premultiplyFour(value),
        .unmultiply => readFour(value),
        .plain => value,
    };
    return if (swap and (kind == .unmultiply or kind == .plain)) @byteSwap(made) else made;
}

/// One kind's loop, with nothing to decide inside it.
fn wordsOf(px: []u32, comptime kind: WordKind, comptime swap: bool) void {
    var i: usize = 0;
    while (i + 4 <= px.len) : (i += 4) {
        px[i..][0..4].* = wordFour(px[i..][0..4].*, kind, swap);
    }

    while (i < px.len) : (i += 1) {
        px[i] = wordOne(px[i], kind, swap);
    }
}

/// A bitmap's pixels set from values or read as them, whole runs at once: see WordsParams.
pub fn words(px: []u32, kind: WordKind, swap: bool) void {
    switch (kind) {
        inline else => |k| if (swap) wordsOf(px, k, true) else wordsOf(px, k, false),
    }
}

pub fn paletteMap(dst: [*]u32, src: [*]const u32, p: *const PaletteParams, tables: *const [1024]u32) void {
    const Ctx = struct {
        t: *const [1024]u32,
        fn one(c: @This(), s: u32, _: u32) u32 {
            return c.t[(s >> 16) & 0xff] +% c.t[256 + ((s >> 8) & 0xff)] +% c.t[512 + (s & 0xff)] +% c.t[768 + (s >> 24)];
        }

        fn four(c: @This(), s: Four, _: Four) Four {
            var out: Four = undefined;
            inline for (0..4) |i| out[i] = c.one(s[i], 0);
            return out;
        }
    };
    copied(dst, src, p.rows, false, Ctx{ .t = tables });
}

const V4 = @Vector(4, f64);

/// The matrix's columns across its four rows, red's, green's, blue's and alpha's, for one product each.
const Columns = struct {
    c: [5]V4,

    fn of(m: *const [20]f64) Columns {
        var out: Columns = undefined;
        inline for (0..5) |k| out.c[k] = .{ m[k], m[5 + k], m[10 + k], m[15 + k] };
        return out;
    }

    /// Each row of straight (r, g, b, a), summed in the JS's order.
    fn map(self: *const Columns, r: f64, g: f64, b: f64, a: f64) V4 {
        return self.c[0] * @as(V4, @splat(r)) + self.c[1] * @as(V4, @splat(g)) + self.c[2] * @as(V4, @splat(b)) + self.c[3] * @as(V4, @splat(a)) + self.c[4];
    }
};

/// 255 / a for each alpha, 0 for none: what a pixel's channels are scaled by to straight colour.
const UNPREMULTIPLY: [256]f64 = blk: {
    var t: [256]f64 = undefined;
    t[0] = 0;
    for (1..256) |a| t[a] = 255.0 / @as(f64, @floatFromInt(a));
    break :blk t;
};

/// Each lane rounded as JS's Math.round does, a half up, and clamped to a byte; NaN 0.
fn bytes(v: V4) @Vector(4, u32) {
    const f = @floor(v);
    const half: V4 = @splat(0.5);
    const rounded = @select(f64, v - f >= half, f + @as(V4, @splat(1)), f);
    const zero: V4 = @splat(0);
    const clamped = @select(f64, rounded > zero, @select(f64, rounded < @as(V4, @splat(255)), rounded, @as(V4, @splat(255))), zero);
    // NaN fails both comparisons and is 0.
    return @intFromFloat(clamped);
}

/// A colour matrix's pixel `px`: its straight colour mapped, premultiplied
/// by the new alpha and truncated.
fn matrixOf(columns: *const Columns, px: u32) u32 {
    const a = px >> 24;
    const s = UNPREMULTIPLY[a];
    const v = bytes(columns.map(
        @as(f64, @floatFromInt((px >> 16) & 0xff)) * s,
        @as(f64, @floatFromInt((px >> 8) & 0xff)) * s,
        @as(f64, @floatFromInt(px & 0xff)) * s,
        @floatFromInt(a),
    ));
    const na = v[3];
    return (na << 24) | ((v[0] * na / 255) << 16) | ((v[1] * na / 255) << 8) | (v[2] * na / 255);
}

/// A display layer maps straight floating-point colour. Outside the
/// content and its one-pixel ring, use the premultiplied clear colour.
fn stageMatrix(dst: [*]u32, src: [*]const u32, p: *const MatrixParams) void {
    const columns = Columns.of(&p.matrix);
    // An opaque destination's alpha whole.
    const opaque_alpha: u32 = if (p.rows.transparent != 0) 0 else 0xff000000;
    var last: u32 = 0;
    var last_map = matrixOf(&columns, 0);
    var four: [4]u32 = undefined;
    for (0..p.rows.h) |row| {
        const d = dst + row * p.rows.dst_stride;
        const s = src + row * p.rows.src_stride;
        const y = @as(i64, p.sy) + @as(i64, @intCast(row));
        const in_rows = p.near_w != 0 and y >= p.near_y and y < @as(i64, p.near_y) + p.near_h;
        var col: usize = 0;
        while (col < p.rows.w) {
            const n: usize = if (p.rows.w - col >= 4) 4 else 1;
            for (0..n) |k| {
                const x = @as(i64, p.sx) + @as(i64, @intCast(col + k));
                if (!in_rows or x < p.near_x or x >= @as(i64, p.near_x) + p.near_w) {
                    four[k] = p.empty;
                    continue;
                }

                const px = s[col + k];
                if (px != last) {
                    last = px;
                    last_map = matrixOf(&columns, px);
                }

                four[k] = last_map;
            }

            for (0..n) |k| d[col + k] = four[k] | opaque_alpha;
            col += n;
        }
    }
}

/// The conversion in AIR's colour matrix filter rounds a tie to the even
/// integer. An invalid conversion yields the most negative signed word.
fn nearestInt(v: f64) i32 {
    if (!(v >= -2147483648.0 and v < 2147483647.5)) return std.math.minInt(i32);
    const base = @floor(v);
    const whole: i32 = @intFromFloat(base);
    const part = v - base;
    return whole + @as(i32, @intFromBool(part > 0.5 or (part == 0.5 and whole & 1 != 0)));
}

const Matrix = struct {
    const Lane = @Vector(4, i32);

    coeff: [20]i32,
    identity: bool,

    /// Coefficients in 2048ths, the offset in quarters. Each multiply
    /// keeps its signed high word. The two added to the offset round the
    /// sum to the nearest byte, a half up.
    fn init(m: *const [20]f64) ?Matrix {
        var t = Matrix{ .coeff = undefined, .identity = true };
        for (0..4) |i| {
            const row = i * 5;
            // adl tests the positive and negative sums separately. The
            // limits also apply when no individual coefficient is large.
            var high: f32 = 0;
            var low: f32 = 0;
            for (0..5) |k| {
                const v = m[row + k];
                const value: f32 = @floatCast(v * @as(f64, if (k == 4) 4 else 2048));
                high += @max(0, value);
                low += @min(0, value);
                if (v != @as(f64, if (i == k) 1 else 0)) t.identity = false;
                t.coeff[row + k] = nearestInt(value);
            }
            if (high > 32000 or low < -32000) return null;
            t.coeff[row + 4] += 2;
        }
        return t;
    }

    fn component(t: *const Matrix, channels: [4]Lane, comptime k: usize) Lane {
        var c: Lane = @splat(t.coeff[k + 4]);
        inline for (0..4) |i| {
            const mul: Lane = @splat(t.coeff[k + i]);
            c += (channels[i] *% mul) >> @splat(16);
        }
        c >>= @splat(2);
        const lo: Lane = @splat(0);
        const hi: Lane = @splat(255);
        c = @select(i32, c > lo, c, lo);
        return @select(i32, c < hi, c, hi);
    }

    /// Truncate the product divided by 255, for a product at most 255².
    fn premul(c: Lane, a: Lane) Four {
        const v: Four = @bitCast(c *% a + @as(Lane, @splat(1)));
        return (v + (v >> @splat(8))) >> @splat(8);
    }

    fn apply(t: *const Matrix, channels: [4]Lane, transparent: bool) Four {
        const a: Lane = if (transparent) t.component(channels, 15) else @splat(255);
        const r = premul(t.component(channels, 0), a);
        const g = premul(t.component(channels, 5), a);
        const b = premul(t.component(channels, 10), a);
        return (@as(Four, @bitCast(a)) << @splat(24)) | (r << @splat(16)) | (g << @splat(8)) | b;
    }

    /// AIR chooses the precision for two neighbouring pixels at a time.
    /// A pair with any partial coverage keeps seven fractional bits of
    /// each straight channel. Two clear pixels take the constant fill.
    fn four(t: *const Matrix, raw: Four, p: *const MatrixParams) Four {
        if (t.identity) return raw;
        const alpha = raw >> @splat(24);
        const mask: Four = @splat(255);
        var channels = [4]Lane{
            @bitCast((raw >> @splat(16)) & mask),
            @bitCast((raw >> @splat(8)) & mask),
            @bitCast(raw & mask),
            @bitCast(alpha),
        };
        if (p.source_kind == .@"opaque" or @reduce(.And, alpha) == 255) {
            inline for (&channels) |*c| c.* <<= @splat(7);
            return t.apply(channels, p.rows.transparent != 0);
        }

        const other = @shuffle(u32, alpha, undefined, @Vector(4, i32){ 1, 0, 3, 2 });
        const bias = @select(i32, (alpha & other) == mask, @as(Lane, @splat(0)), @as(Lane, @splat(127)));
        var scale: Lane = undefined;
        inline for (0..4) |j| scale[j] = @intCast(color.reciprocal[alpha[j]]);
        inline for (0..3) |j| channels[j] = (channels[j] * scale + bias) >> @splat(1);
        channels[3] = (channels[3] << @splat(7)) + (bias >> @splat(1));
        const mapped = t.apply(channels, p.rows.transparent != 0);
        return @select(u32, (alpha | other) == @as(Four, @splat(0)), @as(Four, @splat(p.empty)), mapped);
    }

    /// A row's tail divides alpha out to whole bytes before the matrix.
    fn single(t: *const Matrix, raw: u32, p: *const MatrixParams) u32 {
        if (t.identity) return raw;
        if (p.source_kind == .transparent and raw >> 24 == 0) return p.empty;
        const px = if (p.source_kind == .transparent) unmultiply(raw) else raw;
        var channels: [4]Lane = undefined;
        inline for (.{ 16, 8, 0, 24 }, 0..) |shift, k| {
            channels[k] = @splat(@intCast(((px >> shift) & 255) << 7));
        }
        return t.apply(channels, p.rows.transparent != 0)[0];
    }
};

/// Outside the fixed point range AIR maps whole straight channels one
/// pixel at a time, rounding both the mapping and the premultiplication.
fn floatMatrix(raw: u32, p: *const MatrixParams) u32 {
    if (p.source_kind == .transparent and raw >> 24 == 0) return p.empty;
    const px = if (p.source_kind == .transparent) unmultiply(raw) else raw;
    const r: f64 = @floatFromInt((px >> 16) & 255);
    const g: f64 = @floatFromInt((px >> 8) & 255);
    const b: f64 = @floatFromInt(px & 255);
    const a: f64 = @floatFromInt(px >> 24);
    var out: u32 = 0;
    inline for (.{ 16, 8, 0, 24 }, 0..) |shift, k| {
        const row = p.matrix[k * 5 ..][0..5];
        const v = r * row[0] + g * row[1] + b * row[2] + a * row[3] + row[4];
        const c: u32 = @intCast(std.math.clamp(nearestInt(v), 0, 255));
        out |= c << shift;
    }
    return keep(p.rows.transparent != 0, out);
}

/// Read a four before writing it. In place, later fours and rows must
/// see earlier writes. The scalar path sees each earlier pixel instead.
pub fn colorMatrix(dst: [*]u32, src: [*]const u32, p: *const MatrixParams) void {
    if (p.source_kind == .stage) return stageMatrix(dst, src, p);

    const fixed = Matrix.init(&p.matrix);
    for (0..p.rows.h) |row| {
        const d = dst + row * p.rows.dst_stride;
        const s = src + row * p.rows.src_stride;
        var x: usize = 0;
        if (fixed) |*t| {
            while (x + 4 <= p.rows.w) : (x += 4) {
                d[x..][0..4].* = t.four(s[x..][0..4].*, p);
            }
        }

        while (x < p.rows.w) : (x += 1) {
            d[x] = if (fixed) |*t| t.single(s[x], p) else floatMatrix(s[x], p);
        }
    }
}

/// colorTransform's channel: v × mul / 256 floored, the offset added, clamped; NaN 0.
fn transformed(v: u32, mul: f64, add: f64) u32 {
    const t = @floor(@as(f64, @floatFromInt(v)) * mul / 256) + add;
    if (!(t > 0)) return 0;
    return if (t >= 255) 255 else @intFromFloat(t);
}

/// The x64 AIR vector path approximates 255 / alpha. These are the
/// single-precision reciprocals rcpps((a + 1/256) / 255) on the reference
/// CPU. Its approximation is visible even at alpha 255. Store it here so
/// the result stays the same on hosts with a different reciprocal.
const transform_reciprocal: [256]f32 = .{
    0,              253.96875,      127.234375,     84.875,         63.6796875,     50.9609375,
    42.4765625,     36.40625,       31.85546875,    28.3203125,     25.48828125,    23.171875,
    21.24609375,    19.609375,      18.2109375,     16.9921875,     15.9296875,     14.994140625,
    14.162109375,   13.41796875,    12.74609375,    12.140625,      11.587890625,   11.0859375,
    10.623046875,   10.197265625,   9.806640625,    9.443359375,    9.10546875,     8.79296875,
    8.498046875,    8.224609375,    7.966796875,    7.7255859375,   7.4990234375,   7.2841796875,
    7.08203125,     6.890625,       6.7099609375,   6.537109375,    6.375,          6.21875,
    6.0712890625,   5.9296875,      5.794921875,    5.666015625,    5.5439453125,   5.4248046875,
    5.3125,         5.203125,       5.099609375,    4.9990234375,   4.904296875,    4.810546875,
    4.72265625,     4.6357421875,   4.5537109375,   4.47265625,     4.396484375,    4.3212890625,
    4.25,           4.1796875,      4.1123046875,   4.046875,       3.9833984375,   3.9228515625,
    3.86376953125,  3.8056640625,   3.74951171875,  3.69580078125,  3.64306640625,  3.59130859375,
    3.541015625,    3.49267578125,  3.44580078125,  3.39990234375,  3.35498046875,  3.3115234375,
    3.26904296875,  3.2275390625,   3.1875,         3.1484375,      3.1103515625,   3.07177734375,
    3.03564453125,  3,              2.96533203125,  2.9306640625,   2.8974609375,   2.865234375,
    2.83349609375,  2.80224609375,  2.77197265625,  2.7421875,      2.712890625,    2.68408203125,
    2.65625,        2.62890625,     2.60205078125,  2.5751953125,   2.5498046875,   2.52490234375,
    2.5,            2.4755859375,   2.4521484375,   2.4287109375,   2.40576171875,  2.3828125,
    2.361328125,    2.33984375,     2.318359375,    2.29736328125,  2.27685546875,  2.2568359375,
    2.23681640625,  2.21728515625,  2.1982421875,   2.17919921875,  2.16064453125,  2.142578125,
    2.125,          2.107421875,    2.09033203125,  2.07275390625,  2.05615234375,  2.0400390625,
    2.02392578125,  2.0078125,      1.99169921875,  1.976318359375, 1.96142578125,  1.946533203125,
    1.931884765625, 1.91748046875,  1.9033203125,   1.888671875,    1.874755859375, 1.861328125,
    1.847900390625, 1.834716796875, 1.821533203125, 1.808837890625, 1.796142578125, 1.783203125,
    1.7705078125,   1.75830078125,  1.746337890625, 1.734619140625, 1.722900390625, 1.71142578125,
    1.7001953125,   1.688720703125, 1.677490234375, 1.66650390625,  1.65576171875,  1.64501953125,
    1.634521484375, 1.624267578125, 1.614013671875, 1.603759765625, 1.59375,        1.583984375,
    1.57421875,     1.564697265625, 1.55517578125,  1.545654296875, 1.536376953125, 1.52685546875,
    1.517822265625, 1.5087890625,   1.5,            1.4912109375,   1.482666015625, 1.47412109375,
    1.465576171875, 1.45703125,     1.44873046875,  1.440673828125, 1.4326171875,   1.424560546875,
    1.416748046875, 1.408935546875, 1.4013671875,   1.393310546875, 1.385986328125, 1.37841796875,
    1.37109375,     1.36376953125,  1.3564453125,   1.349365234375, 1.34228515625,  1.3349609375,
    1.328125,       1.321044921875, 1.314453125,    1.3076171875,   1.301025390625, 1.29443359375,
    1.287841796875, 1.28125,        1.27490234375,  1.2685546875,   1.262451171875, 1.256103515625,
    1.25,           1.243896484375, 1.238037109375, 1.231689453125, 1.22607421875,  1.22021484375,
    1.21435546875,  1.208740234375, 1.202880859375, 1.197265625,    1.191650390625, 1.18603515625,
    1.1806640625,   1.17529296875,  1.169921875,    1.16455078125,  1.1591796875,   1.154052734375,
    1.14892578125,  1.143310546875, 1.138427734375, 1.13330078125,  1.12841796875,  1.12353515625,
    1.118408203125, 1.113525390625, 1.10888671875,  1.103759765625, 1.09912109375,  1.09423828125,
    1.089599609375, 1.0849609375,   1.080322265625, 1.075927734375, 1.0712890625,   1.06689453125,
    1.0625,         1.05810546875,  1.0537109375,   1.049560546875, 1.045166015625, 1.041015625,
    1.03662109375,  1.0322265625,   1.028076171875, 1.02392578125,  1.02001953125,  1.015869140625,
    1.011962890625, 1.0078125,      1.00390625,     0.999755859375,
};

const Transform = struct {
    const F4 = @Vector(4, f32);

    mul: [4]F4,
    add: [4]F4,

    fn from(p: *const TransformParams) ?Transform {
        var t: Transform = undefined;
        inline for (0..4) |k| {
            const m = p.mul[k];
            const b = p.add[k];
            // Keep the double calculation for coefficients out of range.
            if (!(@abs(m) <= 32768 and @abs(b) <= 32768)) return null;
            t.mul[k] = @splat(@floatCast(m / 256));
            t.add[k] = @splat(@floatCast(b));
        }
        return t;
    }

    fn component(t: *const Transform, v: F4, comptime k: usize) F4 {
        const c = v * t.mul[k] + t.add[k];
        // All lanes are finite. Selecting the bounds keeps this in
        // SIMD, where floating @min and @max split into scalar calls.
        const lo: F4 = @splat(0);
        const hi: F4 = @splat(255);
        const positive = @select(f32, c > lo, c, lo);
        return @select(f32, positive < hi, positive, hi);
    }

    fn truncate(c: F4) Four {
        // A clamped channel fits a signed int. Its Wasm conversion is
        // cheaper than the unsigned one in V8.
        const lanes: @Vector(4, i32) = @intFromFloat(c);
        return @bitCast(lanes);
    }

    /// Keep the fractional parts of alpha and colour until the last product.
    fn apply(t: *const Transform, px: Four, comptime straight: bool) Four {
        const alpha = px >> @splat(24);
        const a = t.component(@floatFromInt(alpha), 3);
        const opacity = a * @as(F4, @splat(1.0 / 255.0));
        const s = &transform_reciprocal;
        const inv: F4 = if (straight) @splat(1) else .{ s[alpha[0]], s[alpha[1]], s[alpha[2]], s[alpha[3]] };
        var out = truncate(a) << @splat(24);
        inline for (.{ 16, 8, 0 }, 0..) |shift, k| {
            const v: F4 = @floatFromInt((px >> @splat(shift)) & @as(Four, @splat(0xff)));
            const c = t.component(v * inv, k);
            out |= truncate(if (straight) c else c * opacity) << @splat(shift);
        }
        if (straight) return out;
        return @select(u32, alpha == @as(Four, @splat(0)), @as(Four, @splat(0)), out);
    }
};

/// When only alpha is scaled, adl scales the stored bytes directly.
fn alphaScale(p: *const TransformParams) ?u32 {
    inline for (0..3) |c| {
        if (p.mul[c] != 256 or p.add[c] != 0) return null;
    }
    if (p.add[3] != 0 or !std.math.isFinite(p.mul[3])) return null;
    return @intFromFloat(@max(0, @min(256, p.mul[3])));
}

fn scaleBitmap(pixels: [*]u32, p: *const TransformParams, k: u32) void {
    if (k == 256) return;
    for (0..p.h) |row| {
        const line = pixels + row * p.stride;
        var i: usize = 0;
        while (i + 4 <= p.w) : (i += 4) {
            line[i..][0..4].* = scaleFour(line[i..][0..4].*, @splat(@intCast(k)));
        }
        while (i < p.w) : (i += 1) {
            const v = line[i];
            const rb = (v & 0x00ff00ff) * k;
            const ag = ((v >> 8) & 0x00ff00ff) * k;
            line[i] = ((rb >> 8) & 0x00ff00ff) | (ag & 0xff00ff00);
        }
    }
}

/// At 16 pixels across, Flash starts treating complete groups of four
/// differently. A short row or the last one to three pixels in a row use
/// fixed-point arithmetic and truncate before applying the new alpha.
pub fn colorTransform(pixels: [*]u32, p: *const TransformParams, is_opaque: bool) void {
    if (alphaScale(p)) |k| return scaleBitmap(pixels, p, k);

    // When neither coefficient can decrease alpha, adl treats an opaque
    // store's RGB as straight. This holds even after an earlier operation
    // left some alpha bytes below 255.
    if (is_opaque and p.mul[3] >= 256 and p.add[3] >= 0) {
        transformRows(pixels, p, true);
    } else {
        transformRows(pixels, p, false);
    }
}

fn transformRows(pixels: [*]u32, p: *const TransformParams, comptime straight: bool) void {
    const simd = if (p.w >= 16) Transform.from(p) else null;
    for (0..p.h) |row| {
        const line = pixels + row * p.stride;
        var i: usize = 0;
        if (simd) |t| {
            while (i + 4 <= p.w) : (i += 4) {
                line[i..][0..4].* = t.apply(line[i..][0..4].*, straight);
            }
        }

        while (i < p.w) : (i += 1) {
            const px = line[i];
            const a0 = px >> 24;
            // The scalar path keeps zero alpha even with an offset.
            if (!straight and a0 == 0) {
                line[i] = 0;
                continue;
            }

            const a: u32 = if (a0 == 0) 0 else transformed(a0, p.mul[3], p.add[3]);
            const inv = if (straight) 256 else color.reciprocal[a0];
            var out = a << 24;
            inline for (.{ 16, 8, 0 }, 0..) |shift, c| {
                // After a previous transform a stored colour may exceed
                // its alpha. The scalar path narrows to a byte here.
                const channel: u32 = ((((px >> shift) & 0xff) * inv) >> 8) & 255;
                const v = transformed(channel, p.mul[c], p.add[c]);
                out |= (if (straight) v else (v * (a + 1)) >> 8) << shift;
            }
            line[i] = out;
        }
    }
}

const M: u64 = 2147483647;

/// noise: each pixel's channels drawn in R, G, B order, then alpha, which
/// only a transparent bitmap draws; gray draws one for all three colours.
/// A colour left out is 0, an alpha left out 255. Returns the generator's state.
pub fn noise(pixels: []u32, p: *const NoiseParams) u32 {
    var x: u64 = p.state;
    const span = p.span;
    const lo = p.lo;
    const alpha = (p.channels & 8) != 0 and p.transparent != 0;
    const transparent = p.transparent != 0;
    for (pixels) |*px| {
        var c: [4]u32 = .{ 0, 0, 0, 255 };
        if (p.gray != 0) {
            c[0] = draw(&x, lo, span);
            c[1] = c[0];
            c[2] = c[0];
        } else {
            inline for (0..3) |k| {
                if (p.channels & (1 << k) != 0) c[k] = draw(&x, lo, span);
            }
        }

        if (alpha) c[3] = draw(&x, lo, span);
        px.* = keep(transparent, (c[3] << 24) | (c[0] << 16) | (c[1] << 8) | c[2]);
    }

    return @intCast(x);
}

fn draw(x: *u64, lo: u32, span: i32) u32 {
    if (span <= 0) return lo;
    x.* = (x.* * 16807) % M;
    return lo + @as(u32, @intCast(x.* % @as(u64, @intCast(span))));
}

/// A double to int as x86's conversion makes it: out of range, or NaN, -2^31.
fn x86Int(v: f64) f64 {
    return if (v > -2147483649.0 and v < 2147483648.0) @trunc(v) else -2147483648.0;
}

const Stitch = struct { width: f64, height: f64, wrap_x: f64, wrap_y: f64 };

const Noise = struct {
    lattice: []const i32,
    gradients: []const f64,

    fn noise2(n: Noise, channel: usize, x: f64, y: f64, stitch: ?*const Stitch) f64 {
        const tx = x + PERLIN_N;
        var bx0 = x86Int(tx);
        var bx1 = bx0 + 1;
        const rx0 = tx - x86Int(tx);
        const rx1 = rx0 - 1;
        const ty = y + PERLIN_N;
        var by0 = x86Int(ty);
        var by1 = by0 + 1;
        const ry0 = ty - x86Int(ty);
        const ry1 = ry0 - 1;
        if (stitch) |s| {
            if (bx0 >= s.wrap_x) bx0 -= s.width;
            if (bx1 >= s.wrap_x) bx1 -= s.width;
            if (by0 >= s.wrap_y) by0 -= s.height;
            if (by1 >= s.wrap_y) by1 -= s.height;
        }

        const ix0: usize = @intCast(toInt32(bx0) & 0xff);
        const ix1: usize = @intCast(toInt32(bx1) & 0xff);
        const iy0: usize = @intCast(toInt32(by0) & 0xff);
        const iy1: usize = @intCast(toInt32(by1) & 0xff);
        const i: usize = @intCast(n.lattice[ix0]);
        const j: usize = @intCast(n.lattice[ix1]);
        const b00: usize = @intCast(n.lattice[i + iy0]);
        const b10: usize = @intCast(n.lattice[j + iy0]);
        const b01: usize = @intCast(n.lattice[i + iy1]);
        const b11: usize = @intCast(n.lattice[j + iy1]);
        const sx = rx0 * rx0 * (3 - 2 * rx0);
        const sy = ry0 * ry0 * (3 - 2 * ry0);
        const g = n.gradients[channel * LATTICE * 2 ..];
        const p00 = rx0 * g[b00 * 2] + ry0 * g[b00 * 2 + 1];
        const p10 = rx1 * g[b10 * 2] + ry0 * g[b10 * 2 + 1];
        const a = p00 + sx * (p10 - p00);
        const p01 = rx0 * g[b01 * 2] + ry1 * g[b01 * 2 + 1];
        const p11 = rx1 * g[b11 * 2] + ry1 * g[b11 * 2 + 1];
        const b = p01 + sx * (p11 - p01);
        return a + sy * (b - a);
    }

    fn turbulence(n: Noise, channel: usize, x: f64, y: f64, p: *const PerlinParams, offsets: []const f64) f64 {
        var stitch: Stitch = .{
            .width = p.stitch_w,
            .height = p.stitch_h,
            .wrap_x = PERLIN_N + p.stitch_w,
            .wrap_y = PERLIN_N + p.stitch_h,
        };
        const stitching = p.stitch != 0;
        var sum: f64 = 0;
        var ratio: f64 = 1;
        for (0..p.octaves) |o| {
            const v = n.noise2(channel, (x + offsets[o * 2]) * p.fx * ratio, (y + offsets[o * 2 + 1]) * p.fy * ratio, if (stitching) &stitch else null);
            sum += (if (p.fractal != 0) v else @abs(v)) / ratio;
            ratio *= 2;
            if (stitching) {
                stitch.width *= 2;
                stitch.wrap_x = 2 * stitch.wrap_x - PERLIN_N;
                stitch.height *= 2;
                stitch.wrap_y = 2 * stitch.wrap_y - PERLIN_N;
            }
        }

        return sum;
    }
};

/// A byte as Flash makes it of a noise: saturating, the half added before
/// the halving; past an int, as wild noise goes, 0.
fn noiseByte(fractal: bool, n: f64) u32 {
    const v = if (fractal) (n * 255 + 255 + 0.5) / 2 else n * 255 + 0.5;
    if (!(v < 2147483648.0)) return 0;
    if (v >= 255) return 255;
    return if (v > 0) @intFromFloat(@trunc(v)) else 0;
}

/// perlinNoise's rows: each pixel's channels a turbulence, one of the
/// generator's four for each channel asked for in turn, a channel left out
/// its least and alpha opaque. Cap each colour at alpha. getPixel32
/// hides the difference from an uncapped channel, but threshold sees it.
pub fn perlin(pixels: []u32, p: *const PerlinParams, lattice: []const i32, gradients: []const f64, offsets: []const f64) void {
    const n: Noise = .{ .lattice = lattice, .gradients = gradients };
    const fractal = p.fractal != 0;
    for (0..p.h) |row| {
        const y: f64 = @floatFromInt(p.y0 + row);
        for (0..p.w) |col| {
            const x: f64 = @floatFromInt(col);
            var v: [4]f64 = undefined;
            if (p.gray != 0) {
                v[0] = n.turbulence(0, x, y, p, offsets);
                v[1] = v[0];
                v[2] = v[0];
                v[3] = if (p.channels & 8 != 0) n.turbulence(1, x, y, p, offsets) else 1;
            } else {
                var channel: usize = 0;
                inline for (0..4) |c| {
                    v[c] = if (c == 3) 1 else -1;
                    if (p.channels & (1 << c) != 0) {
                        v[c] = n.turbulence(channel, x, y, p, offsets);
                        channel += 1;
                    }
                }
            }

            const a: u32 = if (p.transparent != 0) noiseByte(fractal, v[3]) else 255;
            const r = @min(a, noiseByte(fractal, v[0]));
            const g = @min(a, noiseByte(fractal, v[1]));
            const b = @min(a, noiseByte(fractal, v[2]));
            pixels[row * p.w + col] = (a << 24) | (r << 16) | (g << 8) | b;
        }
    }
}

test "merge mixes each channel by its multiplier, unclamped and wrapped" {
    var dst = [_]u32{0xff000000};
    const src = [_]u32{0xffffffff};
    const p: MergeParams = .{ .rows = .{ .w = 1, .h = 1, .dst = 0, .dst_stride = 1, .src = 0, .src_stride = 1, .transparent = 1 }, .muls = .{ 128, 0, 256, 256 } };
    merge(&dst, &src, &p);
    try std.testing.expectEqual(@as(u32, 0xff7f00ff), dst[0]);
}

test "over four pixels at a time is over one at a time, for every alpha and odd colours" {
    var prng = std.Random.DefaultPrng.init(17);
    const random = prng.random();
    var src: [4 * 67]u32 = undefined;
    var dst: [4 * 67]u32 = undefined;
    var expected: [4 * 67]u32 = undefined;
    for (0..2000) |round| {
        for (&src, &dst) |*s, *d| {
            // Every source alpha, its colour premultiplied or not, as a store may hold it.
            const a: u32 = if (round % 3 == 0) random.uintAtMost(u32, 255) else switch (random.uintLessThan(u32, 3)) {
                0 => 0,
                1 => 255,
                else => random.uintAtMost(u32, 255),
            };
            const rgb = random.int(u32) & 0xffffff;
            s.* = if (round % 2 == 0) premultiply((a << 24) | rgb) else (a << 24) | rgb;
            d.* = random.int(u32);
        }

        const transparent: u32 = @intCast(round % 2);
        for (&expected, src, dst) |*e, s, d| {
            e.* = overOne(s, d) | @as(u32, if (transparent != 0) 0 else 0xff000000);
        }

        // 67 pixels a row: sixteen of four and three left over.
        over(&dst, &src, .{ .w = 67, .h = 4, .dst = 0, .dst_stride = 67, .src = 0, .src_stride = 67, .transparent = transparent }, null, false);
        try std.testing.expectEqualSlices(u32, &expected, &dst);
    }

    try std.testing.expectEqual(@as(u32, 0x80402010), overOne(0x00ffffff, 0x80402010));
    try std.testing.expectEqual(@as(u32, 0xffffffff), overOne(0xffffffff, 0x80402010));
    // Half a red over white: 128 + 255 * 128 / 256 = 255, and 0 + 127 for green and blue.
    try std.testing.expectEqual(@as(u32, 0xffff7f7f), overOne(0x80800000, 0xffffffff));
}

test "an alpha mask scales all four channels at each opacity" {
    for (0..256) |opacity| {
        const mask: u32 = @intCast(opacity << 24);
        for (0..256) |c| {
            const px: u32 = @intCast((c << 24) | ((c ^ 128) << 16) | ((255 - c) << 8) | c);
            const four = maskedFour(@splat(px), @splat(mask));
            try std.testing.expectEqual(maskedOne(px, mask), four[0]);
        }
    }

    const src = [_]u32{ 0xffffffff, 0x00ffffff, 0xf0f0f0f0, 0x8700ff00, 0x80f00000, 0xffff0000, 0xff0000ff, 0x01010101, 0x22334455, 0x55667788 };
    const mask = [_]u32{ 0x80000000, 0x7f000000, 0x01000000, 0xffffffff, 0xfe000000, 0, 0x45000000, 0x02000000, 0xff000000, 0xaa000000 };
    var out: [12]u32 = @splat(0x81716151);
    var want = out;
    for (src, mask, 0..) |s, m, i| {
        const at = i + i / 5;
        want[at] = overOne(maskedOne(s, m), want[at]);
    }

    over(&out, &src, .{ .w = 5, .h = 2, .dst = 0, .dst_stride = 6, .src = 0, .src_stride = 5, .transparent = 1 }, &mask, false);
    try std.testing.expectEqualSlices(u32, &want, &out);
}

test "premultiplying without a division rounds as the division does, for every alpha and channel" {
    for (0..256) |a| {
        for (0..256) |c| {
            const argb: u32 = @intCast((a << 24) | (c << 16) | ((255 - c) << 8) | (c ^ 0x5a));
            const four = premultiplyFour(@splat(argb));
            try std.testing.expectEqual(premultiply(argb), four[0]);
            try std.testing.expectEqual(premultiply(argb), four[3]);
            // Whatever a store holds, premultiplied or not.
            const back = readFour(@splat(argb));
            try std.testing.expectEqual(readColor(argb), back[0]);
            try std.testing.expectEqual(readColor(argb), back[2]);
        }
    }
}

test "words four at a time are words one at a time, of every kind and in either byte order" {
    var prng = std.Random.DefaultPrng.init(23);
    const random = prng.random();
    // 67 words: sixteen of four and three left over.
    var px: [67]u32 = undefined;
    var expected: [67]u32 = undefined;
    for (0..400) |round| {
        for (&px) |*p| {
            p.* = switch (random.uintLessThan(u32, 4)) {
                0 => random.int(u32) & 0xffffff,
                1 => random.int(u32) | 0xff000000,
                else => random.int(u32),
            };
        }

        const swap = round % 2 == 0;
        const kind: WordKind = @fromBackingInt(@intCast((round / 2) % 4));
        for (&expected, px) |*e, p| {
            const value = if (swap) @byteSwap(p) else p;
            e.* = switch (kind) {
                .solid => value | 0xff000000,
                .premultiply => premultiply(value),
                .unmultiply => if (swap) @byteSwap(readColor(p)) else readColor(p),
                .plain => value,
            };
        }

        words(&px, kind, swap);
        try std.testing.expectEqualSlices(u32, &expected, &px);
    }

    var value = [_]u32{0x4020ff80};
    words(&value, .premultiply, true);
    try std.testing.expectEqual(premultiply(0x80ff2040), value[0]);
}

test "a copy in place reads what the pixels before it wrote" {
    // copyChannel red to blue along a row moved right by one: the second pixel reads the first's new value.
    var px = [_]u32{ 0xff120000, 0xff340000, 0xff560000 };
    const p: ChannelParams = .{ .rows = .{ .w = 2, .h = 1, .dst = 0, .dst_stride = 3, .src = 0, .src_stride = 3, .transparent = 1 }, .from = 16, .to = 0 };
    copyChannel(px[1..].ptr, px[0..].ptr, &p);
    try std.testing.expectEqual(@as(u32, 0xff340012), px[1]);
    try std.testing.expectEqual(@as(u32, 0xff560034), px[2]);
}

test "noise draws the same sequence however it is split" {
    var whole: [64]u32 = undefined;
    var parts: [64]u32 = undefined;
    const p: NoiseParams = .{ .count = 64, .pixels = 0, .state = 7, .lo = 10, .span = 200, .channels = 15, .gray = 0, .transparent = 1 };
    _ = noise(&whole, &p);
    var half = p;
    half.state = noise(parts[0..32], &p);
    _ = noise(parts[32..], &half);
    try std.testing.expectEqualSlices(u32, &whole, &parts);
}

test "extents that a 32-bit product would wrap are refused" {
    try std.testing.expectEqual(@as(?usize, null), rowsBytes(1, 65537, 65536));
    try std.testing.expectEqual(@as(?usize, null), rowsBytes(0x40000001, 1, 0x40000001));
    try std.testing.expectEqual(@as(?usize, null), rowsBytes(4, 2, 3));
    try std.testing.expectEqual(@as(?usize, null), bytesOf(0x40000001, 4));
    try std.testing.expectEqual(@as(?usize, null), bytesOf(65536 * 65536, 4));
    try std.testing.expectEqual(@as(?usize, 16 * 4 + 8 * 4), rowsBytes(8, 2, 16));
}
