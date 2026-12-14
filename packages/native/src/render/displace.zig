//! BitmapData's displacement map filter, as adl computes it and the
//! player's JS did before this replaced it (bitmap/filters.ts's displace):
//! each pixel reads the source at itself moved by its map's channels there,
//! (c - 128) × scale in 256ths, truncated toward 0 as adl's fixed point has
//! it, between pixels linearly with weights in 256ths, each truncated; past
//! the source rect as the mode says. The arithmetic is the JS's, in the same
//! order in f64: where the read lands is `sx * 256 + trunc((c - 128) *
//! scale)` converted by toInt32, so a scale of NaN or Infinity, or a place
//! past an int, reads where the JS read. bitmap.zig wraps it for Wasm.
//!
//! The source comes as a block of what a tile reads, each axis of it one of
//! two kinds (Axis): the bitmap's own places along it, a read past the rect
//! taken there by the mode; or a window of the places the tile reads, each
//! holding the pixel the place reads, the mode already taken, so that the
//! window is the tile and its reach wherever the tile lies. A block too
//! large for the memory comes a chunk at a time, the tile's sums kept
//! between them (`acc`), each corner counted in the one chunk that holds it.
const std = @import("std");
const color = @import("color.zig");

/// Past the source rect: wrapped, clamped to its edge, the pixel's own (ignore, its fraction
/// kept, then clamped), or the filter's colour; any other mode the JS clamped.
pub const Mode = enum(u32) { wrap, clamp, ignore, color, _ };

/// The map's channel each way: none reads 128, which moves nothing (but NaN and Infinity).
pub const Channel = enum(u32) { none, red, green, blue, alpha, _ };

/// One axis of the block: where `absolute`, the bitmap's places from `lo1`,
/// `n1` of them; else the window's places from `lo1` (`n1`) and then from
/// `lo2` (`n2`), each holding the pixel the place reads.
pub const Axis = extern struct {
    absolute: u32,
    lo1: i32,
    n1: u32,
    lo2: i32,
    n2: u32,
};

/// One call's inputs, written by bitmap-kernel.ts at the start of the input
/// region; coordinates are the source bitmap's pixels.
pub const Params = extern struct {
    scale_x: f64,
    scale_y: f64,
    /// The tile: w × h pixels of output from (x, y), in row order at `out`,
    /// within the rect.
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    /// The source rect, of some size, which may reach far past the bitmap.
    rx: i32,
    ry: i32,
    rw: u32,
    rh: u32,
    /// The source bitmap's width and height.
    sw: u32,
    sh: u32,
    /// The block's axes, and the chunk of it at `pixels`: cw × ch from (cx, cy) of the block.
    ax: Axis,
    ay: Axis,
    cx: u32,
    cy: u32,
    cw: u32,
    ch: u32,
    pixels: u32,
    /// The map's width and height, 0 for none; where its corner lies (ox,
    /// oy); and the block of it copied to `map`: every pixel the tile reads.
    mw: u32,
    mh: u32,
    ox: i32,
    oy: i32,
    mbx: u32,
    mby: u32,
    mbw: u32,
    mbh: u32,
    map: u32,
    component_x: Channel,
    component_y: Channel,
    mode: Mode,
    /// The colour mode's colour, straight ARGB, premultiplied here as the JS did.
    color: u32,
    out: u32,
    /// The tile's sums, four words a pixel, between chunks: where `pass` is not first and last.
    acc: u32,
    /// 1: the first chunk, 2: the last, both: a block whole, neither: a chunk between.
    pass: u32,
    unused: u32,
};

comptime {
    // The offsets bitmap-kernel.ts writes the fields at.
    std.debug.assert(@offsetOf(Params, "x") == 16);
    std.debug.assert(@offsetOf(Params, "ax") == 56);
    std.debug.assert(@offsetOf(Params, "cx") == 96);
    std.debug.assert(@offsetOf(Params, "component_x") == 152);
    std.debug.assert(@sizeOf(Params) == 184);
}

/// What the kernel takes: sides as long as a BitmapData's (2^27 past the
/// 107,374,182 Flash allows), and a tile's, a chunk's or a map block's
/// pixels as many as the memory could hold.
const most_side = 1 << 27;
const most_pixels: u64 = 1 << 28;

fn sized(w: u32, h: u32) bool {
    return w > 0 and h > 0 and w <= most_side and h <= most_side and @as(u64, w) * h <= most_pixels;
}

/// Whether `[at, at + size)` lies within `[0, length)`, a block's place within its bitmap.
fn within(at: u32, size: u32, length: u32) bool {
    return @as(u64, at) + size <= length;
}

fn validAxis(a: Axis, length: u32) bool {
    return switch (a.absolute) {
        1 => a.n2 == 0 and a.lo2 == 0 and a.lo1 >= 0 and within(@intCast(a.lo1), a.n1, length),
        0 => @as(u64, a.n1) + a.n2 <= most_side,
        else => false,
    };
}

fn extent(a: Axis) u32 {
    return a.n1 + a.n2;
}

/// Whether Params are as the wrapper gives them: else the kernel refuses them.
pub fn valid(p: *const Params) bool {
    if (!sized(p.w, p.h)) return false;
    if (p.rw == 0 or p.rh == 0 or p.rw > std.math.maxInt(i32) or p.rh > std.math.maxInt(i32)) return false;
    if (p.sw == 0 or p.sh == 0 or p.sw > most_side or p.sh > most_side) return false;
    if (!validAxis(p.ax, p.sw) or !validAxis(p.ay, p.sh)) return false;
    if (!within(p.cx, p.cw, extent(p.ax)) or !within(p.cy, p.ch, extent(p.ay))) return false;
    if (@as(u64, p.cw) * p.ch > most_pixels) return false;
    if ((p.mw == 0) != (p.mh == 0) or p.mw > most_side or p.mh > most_side) return false;
    if (!within(p.mbx, p.mbw, p.mw) or !within(p.mby, p.mbh, p.mh)) return false;
    if (@as(u64, p.mbw) * p.mbh > most_pixels) return false;
    if (@backingInt(p.component_x) > @backingInt(Channel.alpha) or @backingInt(p.component_y) > @backingInt(Channel.alpha)) return false;
    if (p.pass > 3) return false;
    return @backingInt(p.mode) <= @backingInt(Mode.color) and p.unused == 0;
}

/// The bytes the chunk, the map's block, the output and the sums take, of params `valid` passed.
pub fn bytes(p: *const Params) struct { pixels: u64, map: u64, out: u64, acc: u64 } {
    const n = @as(u64, p.w) * p.h;
    return .{
        .pixels = @as(u64, p.cw) * p.ch * 4,
        .map = @as(u64, p.mbw) * p.mbh * 4,
        .out = n * 4,
        .acc = if (p.pass == 3) 0 else n * 16,
    };
}

/// A corner that reads nothing (past the bitmap) or the filter's colour (past the rect).
const nothing: i64 = -1;
const paint: i64 = -2;

/// An axis of the block, with the rect's span and the bitmap's length along it.
const Line = struct {
    absolute: bool,
    lo1: i64,
    n1: i64,
    lo2: i64,
    n2: i64,
    rlo: i64,
    rlen: i64,
    length: i64,
    mode: Mode,

    fn of(a: Axis, rlo: i32, rlen: u32, length: u32, mode: Mode) Line {
        return .{ .absolute = a.absolute == 1, .lo1 = a.lo1, .n1 = a.n1, .lo2 = a.lo2, .n2 = a.n2, .rlo = rlo, .rlen = rlen, .length = length, .mode = mode };
    }

    /// Where along the block place `c` reads: its index, nothing, or the colour.
    inline fn index(l: Line, c: i64) i64 {
        const ic = c - l.rlo;
        const past = ic < 0 or ic >= l.rlen;
        if (past and l.mode == .color) return paint;
        if (!l.absolute) {
            const i = c - l.lo1;
            if (i >= 0 and i < l.n1) return i;
            const k = c - l.lo2;
            // The wrapper's window holds every place the tile reads.
            return if (k >= 0 and k < l.n2) l.n1 + k else nothing;
        }

        var s = c;
        if (past) s = l.rlo + if (l.mode == .wrap) @mod(ic, l.rlen) else @max(0, @min(l.rlen - 1, ic));
        if (s < 0 or s >= l.length) return nothing;
        const i = s - l.lo1;
        return if (i >= 0 and i < l.n1) i else nothing;
    }
};

/// The channel `channel` reads of a premultiplied pixel unmultiplied, as
/// color.unmultiply would give it, or 128 for none: the one channel alone.
inline fn channelOf(pixel: u32, channel: Channel) u32 {
    const a = pixel >> 24;
    const shift: u5 = switch (channel) {
        .red => 16,
        .green => 8,
        .blue => 0,
        .alpha => return a,
        else => return 128,
    };
    const c = (pixel >> shift) & 0xff;
    if (a == 255) return c;
    return @min(255, (c * color.reciprocal[a] + 127) >> 8);
}

/// A channel's moves as ints, where the places of a tile's pixels moved by them stay within one.
const Moves = struct {
    fn of(moves: *const [256]f64, at: i32, size: u32) ?[256]i32 {
        @setFloatMode(.strict);
        const far = @max(@abs(@as(i64, at)), @abs(@as(i64, at) + size)) * 256;
        var ints: [256]i32 = undefined;
        for (moves, &ints) |m, *i| {
            if (!(@abs(m) < 1 << 30)) return null;
            i.* = @intFromFloat(m);
            if (far + @abs(@as(i64, i.*)) >= 1 << 31) return null;
        }

        return ints;
    }
};

const V = @Vector(4, u32);

inline fn lanes(c: u32) V {
    return @as(@Vector(4, u8), @bitCast(c));
}

/// Four pixels weighed in 256ths, each channel's sum: a channel a lane.
inline fn sum(c00: u32, c10: u32, c01: u32, c11: u32, w00: u32, w10: u32, w01: u32, w11: u32) V {
    return lanes(c00) * @as(V, @splat(w00)) + lanes(c10) * @as(V, @splat(w10)) +
        lanes(c01) * @as(V, @splat(w01)) + lanes(c11) * @as(V, @splat(w11));
}

/// Sums truncated: weights that sum to 256 at most keep each under 256 × 256.
inline fn pixelOf(v: V) u32 {
    return @bitCast(@as(@Vector(4, u8), @truncate(v >> @splat(8))));
}

/// The chunk, and what a corner of the block reads in this pass: the
/// colour in the first alone, nothing past the bitmap or the chunk.
const Chunk = struct {
    pixels: []const u32,
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    colour: u32,
    first: bool,

    inline fn at(c: Chunk, i: i64, j: i64) u32 {
        if (i == paint or j == paint) return if (c.first) c.colour else 0;
        const ci = i - c.x;
        const cj = j - c.y;
        if (i < 0 or j < 0 or ci < 0 or cj < 0 or ci >= c.w or cj >= c.h) return 0;
        return c.pixels[@intCast(cj * c.w + ci)];
    }
};

/// The tile of the displaced source into `out` (or its sums into `acc`),
/// from the chunk of the source's block and the map's block the params name.
pub fn displace(p: *const Params, pixels: []const u32, map: []const u32, out: []u32, acc: []V) void {
    @setFloatMode(.strict);
    // The offset each channel's value makes, in 256ths, as the JS truncated
    // (c - 128) × scale: the same product for every pixel, none's at 128.
    var moves_x: [256]f64 = undefined;
    var moves_y: [256]f64 = undefined;
    for (0..256) |c| {
        const v: f64 = @floatFromInt(@as(i32, @intCast(c)) - 128);
        moves_x[c] = @trunc(v * p.scale_x);
        moves_y[c] = @trunc(v * p.scale_y);
    }

    // Where every place the tile reads lies within an int, the f64's sum is
    // the ints' exactly, and the conversion leaves it be: summed as ints.
    const ints_x = Moves.of(&moves_x, p.x, p.w);
    const ints_y = Moves.of(&moves_y, p.y, p.h);

    const lx = Line.of(p.ax, p.rx, p.rw, p.sw, p.mode);
    const ly = Line.of(p.ay, p.ry, p.rh, p.sh, p.mode);
    const first = p.pass & 1 != 0;
    const last = p.pass & 2 != 0;
    const left: i64 = p.rx;
    const top: i64 = p.ry;
    const right = left + p.rw - 1;
    const bottom = top + p.rh - 1;
    // A block whole, which holds a place within the rect as it is.
    const direct = first and last and p.cx == 0 and p.cy == 0 and p.cw == extent(p.ax) and p.ch == extent(p.ay);
    const chunk: Chunk = .{ .pixels = pixels, .x = p.cx, .y = p.cy, .w = p.cw, .h = p.ch, .colour = color.premultiply(p.color), .first = first };
    // Where both corners lie within the rect and the block's first run each way, read from
    // it: empty where they may not.
    const x_lo: i64 = if (direct) @max(lx.lo1, left) else 1;
    const x_hi: i64 = if (direct) @min(lx.lo1 + lx.n1 - 2, right - 1) else 0;
    const y_lo: i64 = if (direct) @max(ly.lo1, top) else 1;
    const y_hi: i64 = if (direct) @min(ly.lo1 + ly.n1 - 2, bottom - 1) else 0;
    const stride: usize = p.cw;
    const w: usize = p.w;
    // The loop twice: for a block in one chunk (`one`, known when compiled), which stores
    // straight to `out`, and for a chunk of one, summed into `acc`.
    inline for (.{ true, false }) |one| if (one == (first and last)) {
        for (0..p.h) |row| {
            const sy: i64 = @as(i64, p.y) + @as(i64, @intCast(row));
            const my = sy - p.oy;
            for (0..w) |column| {
                const k = row * w + column;
                const sx: i64 = @as(i64, p.x) + @as(i64, @intCast(column));
                const mx = sx - p.ox;
                // Where the map is not, the pixel keeps its own.
                if (mx < 0 or my < 0 or mx >= p.mw or my >= p.mh) {
                    const own = chunk.at(lx.index(sx), ly.index(sy));
                    if (one) {
                        out[k] = own;
                    } else {
                        const v = lanes(own) << @splat(8);
                        acc[k] = if (first) v else acc[k] + v;
                        if (last) out[k] = pixelOf(acc[k]);
                    }

                    continue;
                }

                const bx = mx - p.mbx;
                const by = my - p.mby;
                // The wrapper's map block holds every pixel the tile reads of the map.
                const m = if (bx >= 0 and by >= 0 and bx < p.mbw and by < p.mbh) map[@intCast(by * p.mbw + bx)] else 0;
                // Where to read, in 256ths, converted to an int as the JS's shifts converted it.
                const cx = channelOf(m, p.component_x);
                const cy = channelOf(m, p.component_y);
                const px: i32 = if (ints_x) |*ints| @as(i32, @intCast(sx * 256)) + ints[cx] else color.toInt32(@as(f64, @floatFromInt(sx)) * 256 + moves_x[cx]);
                const py: i32 = if (ints_y) |*ints| @as(i32, @intCast(sy * 256)) + ints[cy] else color.toInt32(@as(f64, @floatFromInt(sy)) * 256 + moves_y[cy]);
                var x0: i64 = px >> 8;
                var y0: i64 = py >> 8;
                const fx: u32 = @as(u32, @bitCast(px)) & 255;
                const fy: u32 = @as(u32, @bitCast(py)) & 255;
                // Ignoring, a place past the rect takes the pixel's own, its fraction kept.
                if (p.mode == .ignore) {
                    if (x0 < left or x0 > right) x0 = sx;
                    if (y0 < top or y0 > bottom) y0 = sy;
                }

                // The corners' weights in 256ths, each truncated, as adl's fixed point has them.
                const w00 = ((256 - fx) * (256 - fy)) >> 8;
                const w10 = (fx * (256 - fy)) >> 8;
                const w01 = ((256 - fx) * fy) >> 8;
                const w11 = (fx * fy) >> 8;
                if (one and x0 >= x_lo and x0 <= x_hi and y0 >= y_lo and y0 <= y_hi) {
                    const at: usize = @as(usize, @intCast(y0 - ly.lo1)) * stride + @as(usize, @intCast(x0 - lx.lo1));
                    out[k] = pixelOf(sum(pixels[at], pixels[at + 1], pixels[at + stride], pixels[at + stride + 1], w00, w10, w01, w11));
                    continue;
                }

                const ia = lx.index(x0);
                const ib = lx.index(x0 + 1);
                const ja = ly.index(y0);
                const jb = ly.index(y0 + 1);
                const v = sum(chunk.at(ia, ja), chunk.at(ib, ja), chunk.at(ia, jb), chunk.at(ib, jb), w00, w10, w01, w11);
                if (one) {
                    out[k] = pixelOf(v);
                } else {
                    acc[k] = if (first) v else acc[k] + v;
                    if (last) out[k] = pixelOf(acc[k]);
                }
            }
        }
    };
}

/// Params over a whole source and map, both copied whole and absolute, the tile the rect.
fn whole(sw: u32, sh: u32, mw: u32, mh: u32) Params {
    return .{
        .scale_x = 0,
        .scale_y = 0,
        .x = 0,
        .y = 0,
        .w = sw,
        .h = sh,
        .rx = 0,
        .ry = 0,
        .rw = sw,
        .rh = sh,
        .sw = sw,
        .sh = sh,
        .ax = .{ .absolute = 1, .lo1 = 0, .n1 = sw, .lo2 = 0, .n2 = 0 },
        .ay = .{ .absolute = 1, .lo1 = 0, .n1 = sh, .lo2 = 0, .n2 = 0 },
        .cx = 0,
        .cy = 0,
        .cw = sw,
        .ch = sh,
        .pixels = 0,
        .mw = mw,
        .mh = mh,
        .ox = 0,
        .oy = 0,
        .mbx = 0,
        .mby = 0,
        .mbw = mw,
        .mbh = mh,
        .map = 0,
        .component_x = .red,
        .component_y = .green,
        .mode = .wrap,
        .color = 0,
        .out = 0,
        .acc = 0,
        .pass = 3,
        .unused = 0,
    };
}

test "a map of 128 everywhere, or none, leaves the source as it was" {
    const source = [_]u32{ 0xff102030, 0x80402010, 0, 0xffffffff, 0x01010101, 0x7f000000 };
    const grey: [6]u32 = @splat(0xff808080);
    var out: [6]u32 = undefined;
    var p = whole(3, 2, 3, 2);
    p.scale_x = 50;
    p.scale_y = -7;
    displace(&p, &source, &grey, &out, &.{});
    try std.testing.expectEqualSlices(u32, &source, &out);

    p.mw = 0;
    p.mh = 0;
    p.mbw = 0;
    p.mbh = 0;
    displace(&p, &source, &.{}, &out, &.{});
    try std.testing.expectEqualSlices(u32, &source, &out);
}

test "a whole pixel's move reads its neighbour, wrapped, clamped or the colour past the rect" {
    const source = [_]u32{ 0xff000001, 0xff000002, 0xff000003 };
    // Red 0 at a scale of -2: (0 - 128) × -2 is 256, a whole pixel right.
    const map: [3]u32 = @splat(0xff008080);
    var out: [3]u32 = undefined;
    var p = whole(3, 1, 3, 1);
    p.scale_x = -2;
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000001 }, &out);

    p.mode = .clamp;
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000003 }, &out);

    p.mode = .color;
    p.color = 0x80ff0000;
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, color.premultiply(0x80ff0000) }, &out);

    p.mode = .ignore;
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000003 }, &out);
}

test "a window holds the pixel each place reads, the mode taken, and gives what the bitmap's places give" {
    var source: [5 * 4]u32 = undefined;
    for (&source, 0..) |*v, i| v.* = 0xff000000 | @as(u32, @intCast(i * 0x010203));
    var map: [5 * 4]u32 = undefined;
    for (&map, 0..) |*v, i| v.* = 0xff000000 | @as(u32, @intCast((i * 0x9e3779b9) & 0xffffff));
    var absolute: [5 * 4]u32 = undefined;
    var windowed: [5 * 4]u32 = undefined;
    for ([_]Mode{ .wrap, .clamp, .ignore, .color }) |mode| {
        var p = whole(5, 4, 5, 4);
        p.scale_x = 3.5;
        p.scale_y = -2.25;
        p.mode = mode;
        p.color = 0x80336699;
        displace(&p, &source, &map, &absolute, &.{});

        // The window: the rect and as far round it as these scales reach, 2 each way.
        const reach = 2;
        var block: [(5 + 2 * reach) * (4 + 2 * reach)]u32 = undefined;
        for (0..4 + 2 * reach) |j| for (0..5 + 2 * reach) |i| {
            const fold = struct {
                fn of(c: i64, n: i64, m: Mode) i64 {
                    if (c >= 0 and c < n) return c;
                    return if (m == .wrap) @mod(c, n) else @max(0, @min(n - 1, c));
                }
            }.of;
            const sx = fold(@as(i64, @intCast(i)) - reach, 5, mode);
            const sy = fold(@as(i64, @intCast(j)) - reach, 4, mode);
            block[j * (5 + 2 * reach) + i] = source[@intCast(sy * 5 + sx)];
        };
        p.ax = .{ .absolute = 0, .lo1 = -reach, .n1 = 5 + 2 * reach, .lo2 = 0, .n2 = 0 };
        p.ay = .{ .absolute = 0, .lo1 = -reach, .n1 = 4 + 2 * reach, .lo2 = 0, .n2 = 0 };
        p.cw = 5 + 2 * reach;
        p.ch = 4 + 2 * reach;
        displace(&p, &block, &map, &windowed, &.{});
        try std.testing.expectEqualSlices(u32, &absolute, &windowed);

        // The same window in two runs along x, its rows longer than the first.
        var split = p;
        split.ax = .{ .absolute = 0, .lo1 = -reach, .n1 = 4, .lo2 = 4 - reach, .n2 = 5 + 2 * reach - 4 };
        displace(&split, &block, &map, &windowed, &.{});
        try std.testing.expectEqualSlices(u32, &absolute, &windowed);

        // The same block in chunks of rows, the sums kept between them.
        var acc: [5 * 4]V = undefined;
        var chunked: [5 * 4]u32 = undefined;
        var top: u32 = 0;
        while (top < p.ch) : (top += 3) {
            var q = p;
            q.cy = top;
            q.ch = @min(3, p.ch - top);
            q.pass = (if (top == 0) @as(u32, 1) else 0) | (if (top + 3 >= p.ch) @as(u32, 2) else 0);
            // Three chunks: the one between them, neither first nor last, is the wrapper's too.
            try std.testing.expect(valid(&q));
            displace(&q, block[top * p.cw ..][0 .. q.ch * p.cw], &map, &chunked, &acc);
        }

        try std.testing.expectEqualSlices(u32, &absolute, &chunked);
    }
}

test "half a pixel's move averages two neighbours, each weight truncated" {
    const source = [_]u32{ 0xff0000ff, 0xff000000 };
    // Red 192: (192 - 128) × 2 = 128, half a pixel.
    const map: [2]u32 = @splat(0xffc08080);
    var out: [2]u32 = undefined;
    var p = whole(2, 1, 2, 1);
    p.scale_x = 2;
    p.mode = .clamp;
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqual(@as(u32, 0xff00007f), out[0]);
}

test "a scale of NaN or Infinity reads at the bitmap's corner, as toInt32 takes the place" {
    const source = [_]u32{ 0xff000001, 0xff000002, 0xff000003, 0xff000004 };
    const map: [4]u32 = @splat(0xffff0080);
    var out: [4]u32 = undefined;
    var p = whole(2, 2, 2, 2);
    for ([_]f64{ std.math.nan(f64), std.math.inf(f64), -std.math.inf(f64) }) |scale| {
        p.scale_x = scale;
        p.scale_y = scale;
        p.component_y = .none;
        displace(&p, &source, &map, &out, &.{});
        // y reads 128, and 0 × NaN or Infinity is NaN: the corner both ways.
        try std.testing.expectEqualSlices(u32, &.{ 0xff000001, 0xff000001, 0xff000001, 0xff000001 }, &out);
    }
}

test "a place past an int wraps as the JS's shift wrapped it" {
    // At x 2^23, 256 × x is 2^31, which wraps to the int's least: the read lands at -2^23.
    const source = [_]u32{0xff00ff00};
    const map = [_]u32{0xff808080};
    var out: [1]u32 = undefined;
    var p = whole(1, 1, 1, 1);
    p.x = 1 << 23;
    p.rx = 1 << 23;
    p.ox = 1 << 23;
    p.mode = .color;
    p.color = 0xffabcdef;
    p.sw = (1 << 23) + 1;
    p.ax = .{ .absolute = 1, .lo1 = 1 << 23, .n1 = 1, .lo2 = 0, .n2 = 0 };
    displace(&p, &source, &map, &out, &.{});
    try std.testing.expectEqual(@as(u32, 0xffabcdef), out[0]);
}

test "a channel read alone is the channel of the pixel unmultiplied" {
    for (0..256) |a| for (0..256) |c| {
        const pixel: u32 = @intCast((a << 24) | (c << 16) | ((255 - c) << 8) | ((c * 7) & 255));
        const straight = color.unmultiply(pixel);
        try std.testing.expectEqual((straight >> 16) & 0xff, channelOf(pixel, .red));
        try std.testing.expectEqual((straight >> 8) & 0xff, channelOf(pixel, .green));
        try std.testing.expectEqual(straight & 0xff, channelOf(pixel, .blue));
        try std.testing.expectEqual(straight >> 24, channelOf(pixel, .alpha));
        try std.testing.expectEqual(@as(u32, 128), channelOf(pixel, .none));
    };
}

test "params the wrapper never gives are refused" {
    const ok = whole(4, 4, 2, 2);
    try std.testing.expect(valid(&ok));
    var long = whole(1, 1, 1, 1);
    long.sw = 107374182;
    long.ax.n1 = 1;
    try std.testing.expect(valid(&long));
    var bad = ok;
    bad.w = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.rw = 0x80000000;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.rh = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.sw = (1 << 27) + 1;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.ax.lo1 = 1;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.ax.lo1 = -1;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.ax.absolute = 2;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.ay.n2 = 1;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.cw = 5;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.cy = std.math.maxInt(u32);
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mh = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mby = std.math.maxInt(u32);
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.component_x = @fromBackingInt(@intCast(5));
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mode = @fromBackingInt(@intCast(4));
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.pass = 4;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.unused = 1;
    try std.testing.expect(!valid(&bad));
}

test "every place and value at the ends of their ranges reads within the blocks" {
    var source: [3 * 2]u32 = undefined;
    for (&source, 0..) |*v, i| v.* = @truncate(i *% 0x9e3779b9);
    const map = [_]u32{ 0xffff00ff, 0x00000000, 0x80ff0040, 0xff00ff00, 0x01020304, 0xffffffff };
    var out: [3 * 2]u32 = undefined;
    var acc: [3 * 2]V = undefined;
    const scales = [_]f64{ 0, -0.0, 1, -1, 0.5, 65535, -65535, 1e300, -1e300, std.math.nan(f64), std.math.inf(f64), -std.math.inf(f64), 5e-324 };
    const places = [_]i32{ 0, -1, 1 << 23, -(1 << 23), (1 << 30) - 4, -(1 << 30), std.math.maxInt(i32) - 3, std.math.minInt(i32) };
    for (scales) |sx| for (scales) |sy| for (places) |at| for (0..4) |mode| for ([_]u32{ 0, 1 }) |absolute| for ([_]u32{ 1, 2, 3 }) |pass| {
        var p = whole(3, 2, 3, 2);
        p.scale_x = sx;
        p.scale_y = sy;
        p.x = at;
        p.y = at;
        p.rx = at;
        p.ry = at;
        p.ox = at;
        p.oy = at;
        p.rw = if (mode == 1) std.math.maxInt(i32) else 3;
        if (absolute == 0) {
            p.ax = .{ .absolute = 0, .lo1 = at, .n1 = 2, .lo2 = at +% 1, .n2 = 1 };
            p.ay = .{ .absolute = 0, .lo1 = at, .n1 = 1, .lo2 = at -% 1, .n2 = 1 };
        }
        p.component_x = @fromBackingInt(@intCast(mode));
        p.component_y = @fromBackingInt(@intCast(4 - mode));
        p.mode = @fromBackingInt(@intCast(mode));
        p.pass = pass;
        displace(&p, &source, &map, &out, &acc);
    };
}
