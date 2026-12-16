//! BitmapData.draw of one bitmap into another in the normal blend mode, as
//! the player's composite.ts draws it, to the bit. Each pixel goes
//! through the inverse matrix at 16.16 precision, then
//! through the colour transform, scaled by how many of its subpixel samples
//! the source covers, then source over the destination. An unscaled move
//! at a whole pixel skips sampling. Both take the whole draw in one call over
//! what draw-kernel.ts copies into the input (bitmap.zig's resetArena)
//! for it: the rows of the source the draw reads, and the destination's
//! area, which it copies back out. A pixel reads only the source and its
//! own destination pixel, so each is done in one pass, which is what the
//! row passes of composite.ts leave.
const std = @import("std");
const pixels = @import("pixels.zig");
const builtin = @import("builtin");

/// The input the params and blocks must lie in; the host's tests, which take none from memory, have none.
const input = if (builtin.target.cpu.arch.isWasm()) @import("bitmap.zig") else struct {
    pub fn holds(_: usize, _: usize, _: usize) bool {
        return true;
    }
};

pub const SMOOTH: u32 = 1;
pub const TRANSFORM: u32 = 2;
/// The destination store is opaque: what normal leaves takes an alpha of 255.
pub const OPAQUE: u32 = 4;
/// Clear pixels around a layer stay clear even with a positive alpha offset.
pub const SKIP_ZERO_ALPHA: u32 = 8;
pub const BEST: u32 = 16;
pub const SOURCE_OPAQUE: u32 = 32;
pub const BITMAP_TRANSFORM: u32 = 64;
pub const CLEAR_BORDER: u32 = 128;
const FLAGS: u32 = SMOOTH | TRANSFORM | OPAQUE | SKIP_ZERO_ALPHA | BEST | SOURCE_OPAQUE | BITMAP_TRANSFORM | CLEAR_BORDER;

/// A draw, as draw-kernel.ts writes it.
pub const DrawParams = extern struct {
    /// From integer destination coordinates to source samples.
    ia: f64,
    ib: f64,
    ic: f64,
    id: f64,
    itx: f64,
    ity: f64,
    /// The prepared colour transform: multipliers in 256ths and offsets, red, green, blue, alpha.
    muls: [4]f64,
    adds: [4]f64,
    /// The source, `src_w` by `src_h`, of which `src` holds the rows from
    /// `src_top`, `src_rows` of them: every row the draw reads.
    src: u32,
    src_w: u32,
    src_h: u32,
    /// The destination's area, `w` by `h` from (x, y) of its store, as a block of its own.
    dst: u32,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    flags: u32,
    /// composite's move of the source, whole pixels.
    tx: i32,
    ty: i32,
    src_top: u32,
    src_rows: u32,
    samples: u32,
    /// Four corners in subpixels, in drawing order.
    corners: [8]f64,
};

/// What a draw did: refused its params, wrote nothing, or wrote its block.
pub const INVALID: usize = 0;
pub const UNTOUCHED: usize = 1;
pub const WRITTEN: usize = 2;

/// The params at `address`, copied, and checked: null where they or the blocks they name lie past the input.
fn paramsAt(address: usize) ?DrawParams {
    if (!input.holds(address, @sizeOf(DrawParams), @alignOf(DrawParams))) return null;
    const p = @as(*const DrawParams, @ptrFromInt(address)).*;
    if (p.flags & ~FLAGS != 0) return null;
    if (p.samples == 0 or p.samples > 16 or p.samples & (p.samples - 1) != 0) return null;
    if (p.w == 0 or p.h == 0 or p.src_w == 0 or p.src_h == 0 or p.src_rows == 0) return null;
    if (p.src_top >= p.src_h or p.src_rows > p.src_h - p.src_top) return null;
    // A word count always fits u64. Test it before converting to bytes.
    const src = @as(u64, p.src_w) * p.src_rows;
    const dst = @as(u64, p.w) * p.h;
    const max_words = std.math.maxInt(u32) / 4;
    if (src > max_words or dst > max_words) return null;
    if (!input.holds(p.src, @intCast(src * 4), 4) or !input.holds(p.dst, @intCast(dst * 4), 4)) return null;
    if (p.flags & TRANSFORM != 0) {
        for (p.muls, p.adds) |m, a| {
            if (!std.math.isFinite(m) or !std.math.isFinite(a)) return null;
        }
    }
    return p;
}

/// A source row's place among the rows copied in: `row` itself, which the
/// copy always holds, and kept within them whatever it is.
fn local(q: *const DrawParams, row: usize) usize {
    const last = q.src_top + q.src_rows - 1;
    return @min(@max(row, q.src_top), last) - q.src_top;
}

/// The larger of two numbers by comparison, which Wasm's f64.max, a call
/// for its NaN and signed zeros, is not; composite.ts's Math.max differs only
/// for those, which the numbers here never are but for a zero's sign.
fn maxf(a: f64, b: f64) f64 {
    return if (a > b) a else b;
}

fn minf(a: f64, b: f64) f64 {
    return if (a < b) a else b;
}

/// Partial coverage truncates each stored channel.
fn scaleBy(p: u32, hits: u32) u32 {
    const rb = (p & 0x00ff00ff) * hits;
    const ag = ((p >> 8) & 0x00ff00ff) * hits;
    return ((rb >> 8) & 0x00ff00ff) | (ag & 0xff00ff00);
}

/// A pixel put in normal mode, as composite.ts's blendRow: opaque where the store is, unless already.
fn put(p: u32, d: u32, opaque_bits: u32) u32 {
    return pixels.overOne(p, d) | opaque_bits;
}

fn nearest(q: *const DrawParams, from: []const u32, x: f64, y: f64) u32 {
    const px: u32 = @intFromFloat(minf(@as(f64, @floatFromInt(q.src_w - 1)), maxf(0.0, @floor(x))));
    const py: u32 = @intFromFloat(minf(@as(f64, @floatFromInt(q.src_h - 1)), maxf(0.0, @floor(y))));
    return from[local(q, py) * q.src_w + px];
}

/// One to sixteen scanlines in a destination row. Sampling a half-open
/// interval at its upper edge matters at the top and bottom of a bitmap.
const Span = struct {
    left: [16]f64,
    right: [16]f64,
    start: f64,
    end: f64,
    full_from: f64,
    full_to: f64,

    fn row(vertices: *const [8]f64, y: f64, samples: u32) Span {
        const side: f64 = @floatFromInt(samples);
        const inf = std.math.inf(f64);
        var s = Span{
            .left = undefined,
            .right = undefined,
            .start = inf,
            .end = -inf,
            .full_from = -inf,
            .full_to = inf,
        };
        for (0..samples) |k| {
            s.left[k] = inf;
            s.right[k] = -inf;
            const v = side * y + @as(f64, @floatFromInt(k));
            inline for (0..4) |edge| {
                const i = edge * 2;
                const j = (i + 2) % 8;
                const a = vertices[i + 1];
                const b = vertices[j + 1];
                if ((v < a) != (v < b)) {
                    // The single-precision step and its direction both matter at a tie.
                    const left = if (a < b) vertices[i] else vertices[j];
                    const right = if (a < b) vertices[j] else vertices[i];
                    const slope: f32 = @floatCast((right - left) / @abs(b - a));
                    const advance: f32 = @floatCast(@as(f64, slope) * (v - minf(a, b)));
                    const x = even(@as(f32, @floatCast(left + advance)));
                    s.left[k] = minf(s.left[k], x);
                    s.right[k] = maxf(s.right[k], x);
                }
            }

            // Exclude empty intervals before rounding the bounds
            // outwards. A point between two whole pixels is empty.
            if (s.left[k] < s.right[k]) {
                s.start = minf(s.start, s.left[k]);
                s.end = maxf(s.end, s.right[k]);
            }
            s.full_from = maxf(s.full_from, s.left[k]);
            s.full_to = minf(s.full_to, s.right[k]);
        }

        s.start = @floor(s.start / side);
        s.end = @ceil(s.end / side);
        s.full_from = @ceil(s.full_from / side);
        s.full_to = @floor(s.full_to / side);
        return s;
    }

    fn hits(s: *const Span, x: f64, samples: u32) u32 {
        const side: f64 = @floatFromInt(samples);
        const at = x * side;
        var n: f64 = 0;
        for (0..samples) |k| {
            n += maxf(0, minf(s.right[k], at + side) - maxf(s.left[k], at));
        }

        return @intFromFloat(n * (256 / (side * side)));
    }
};

/// The intersections with the outline round to the nearest subpixel, ties to even.
fn even(x: f64) f64 {
    const n = @floor(x);
    if (x - n == 0.5) return if (n * 0.5 == @floor(n * 0.5)) n else n + 1;
    return @round(x);
}

/// Destination columns whose samples are in the interior in both source axes.
const Interval = struct {
    from: f64,
    to: f64,

    fn narrow(s: *Interval, du: f64, origin: f64, size: f64, smooth: bool) void {
        const lower: f64 = if (smooth) 1.5 else 0;
        const upper: f64 = if (smooth) size - 0.5 else size;
        if (du > 0) {
            s.from = maxf(s.from, @ceil((lower - origin) / du));
            s.to = minf(s.to, @ceil((upper - origin) / du));
        } else if (du < 0) {
            s.from = maxf(s.from, @floor((upper - origin) / du) + 1);
            s.to = minf(s.to, @floor((lower - origin) / du) + 1);
        } else if (origin < lower or origin >= upper) {
            s.to = s.from;
        }
    }
};

const Pixel = @Vector(4, u16);

inline fn unpack(p: u32) Pixel {
    return @intCast(@as(@Vector(4, u8), @bitCast(p)));
}

inline fn pack(v: Pixel) u32 {
    return @bitCast(@as(@Vector(4, u8), @intCast(v)));
}

/// A horizontal run of fully covered pixels. Quantising the inverse
/// once makes the integer steps exact even when the row runs backwards.
const Cursor = struct {
    u: i64,
    v: i64,
    du: i64,
    dv: i64,

    fn start(q: *const DrawParams, x: f64, base_x: f64, base_y: f64, offset: f64) Cursor {
        return .{
            .u = @intFromFloat((q.ia * x + base_x - offset) * 65536),
            .v = @intFromFloat((q.ib * x + base_y - offset) * 65536),
            .du = @intFromFloat(q.ia * 65536),
            .dv = @intFromFloat(q.ib * 65536),
        };
    }

    inline fn advance(cur: *Cursor) void {
        cur.u += cur.du;
        cur.v += cur.dv;
    }
};

const Pair = @Vector(8, u16);

/// Load two adjacent texels from each of the two source locations,
/// and put the left pair and right pair in separate vectors.
const Taps = struct {
    left: Pair,
    right: Pair,

    inline fn read(p: usize, q: usize, from: []const u32) Taps {
        const s0 = @as(@Vector(2, u32), from[p..][0..2].*);
        const s1 = @as(@Vector(2, u32), from[q..][0..2].*);
        const left = @shuffle(u32, s0, s1, [2]i32{ 0, -1 });
        const right = @shuffle(u32, s0, s1, [2]i32{ 1, -2 });
        return .{
            .left = @intCast(@as(@Vector(8, u8), @bitCast(left))),
            .right = @intCast(@as(@Vector(8, u8), @bitCast(right))),
        };
    }
};

inline fn weights(u: i64, v: i64) Pair {
    const a: u16 = @intCast((u >> 8) & 255);
    const b: u16 = @intCast((v >> 8) & 255);
    return .{ a, a, a, a, b, b, b, b };
}

inline fn mix(a: Pair, b: Pair, t: Pair) Pair {
    // a*256 + (b-a)*t stays in 16 bits, including a falling edge.
    return ((a << @splat(8)) +% ((b -% a) *% t)) >> @splat(8);
}

/// Complete groups of four use two one-dimensional filters. Horizontal
/// rows interpolate vertically first. A short tail uses the edge rule.
fn interpolate(q: *const DrawParams, from: []const u32, dest: []u32, start: Cursor, comptime aligned: bool) void {
    var cur = start;
    var i: usize = 0;
    while (i < dest.len) : (i += 2) {
        const a = cur;
        cur.advance();
        const b = cur;
        cur.advance();
        const x0: u32 = @intCast(a.u >> 16);
        const y0: u32 = @intCast(a.v >> 16);
        const x1: u32 = @intCast(b.u >> 16);
        const y1: u32 = @intCast(b.v >> 16);
        const p0 = (y0 - q.src_top) * q.src_w + x0;
        const p1 = (y1 - q.src_top) * q.src_w + x1;
        const top = Taps.read(p0, p1, from);
        const bottom = Taps.read(p0 + q.src_w, p1 + q.src_w, from);
        const fx = weights(a.u, b.u);
        const fy = weights(a.v, b.v);
        const p = if (aligned)
            mix(mix(top.left, bottom.left, fy), mix(top.right, bottom.right, fy), fx)
        else
            mix(mix(top.left, top.right, fx), mix(bottom.left, bottom.right, fx), fy);
        dest[i..][0..2].* = @bitCast(@as(@Vector(8, u8), @intCast(p)));
    }
}

fn copyNearest(q: *const DrawParams, from: []const u32, dest: []u32, start: Cursor) void {
    var cur = start;
    for (dest) |*d| {
        const col: u32 = @intCast(cur.u >> 16);
        const row: u32 = @intCast(cur.v >> 16);
        d.* = from[(row - q.src_top) * q.src_w + col];
        cur.advance();
    }
}

/// A tail or an edge assigns the unused weight to the bottom right pixel.
fn bilinear(q: *const DrawParams, from: []const u32, x: f64, y: f64) u32 {
    const col = @floor(x);
    const row = @floor(y);
    const fx: u32 = @intFromFloat((x - col) * 256);
    const fy: u32 = @intFromFloat((y - row) * 256);
    const sx: f64 = @floatFromInt(q.src_w - 1);
    const sy: f64 = @floatFromInt(q.src_h - 1);
    const left: u32 = @intFromFloat(maxf(0, minf(col, sx)));
    const right: u32 = @intFromFloat(maxf(0, minf(col + 1, sx)));
    const top = local(q, @intFromFloat(maxf(0, minf(row, sy)))) * q.src_w;
    const bottom = local(q, @intFromFloat(maxf(0, minf(row + 1, sy)))) * q.src_w;
    const a: u16 = @intCast(((256 - fx) * (256 - fy)) >> 8);
    const b: u16 = @intCast((fx * (256 - fy)) >> 8);
    const c: u16 = @intCast(((256 - fx) * fy) >> 8);
    const d: u16 = 256 - a - b - c;
    const first = unpack(from[top + left]) * @as(Pixel, @splat(a)) + unpack(from[top + right]) * @as(Pixel, @splat(b));
    const second = unpack(from[bottom + left]) * @as(Pixel, @splat(c)) + unpack(from[bottom + right]) * @as(Pixel, @splat(d));
    return pack((first + second) >> @splat(8));
}

/// Subpixel areas in 256ths, with 255 minus the first fraction for
/// the leading texel, 256 for each whole one and the final fraction
/// for the trailing texel. One texel on an axis takes the first rule.
const Footprint = struct {
    low: f64,
    high: f64,
    first: u32,
    end: u32,

    fn range(start: f64, step: f64, size: u32, extend: bool) Footprint {
        const low = @floor(start * 256);
        const high = @floor((start + step) * 256);
        const bound: f64 = @floatFromInt(size);
        return .{
            .low = low,
            .high = high,
            .first = @intFromFloat(maxf(0, @floor(start))),
            .end = @intFromFloat(maxf(0, @ceil(if (extend) high / 256 else minf(bound, high / 256)))),
        };
    }

    fn empty(self: Footprint) bool {
        return self.first >= self.end or (self.end - self.first == 1 and self.weight(self.first) == 0);
    }

    /// The last real texel can repeat billions of times at best
    /// quality. Count all whole copies together, then the fraction.
    fn repeat(self: Footprint, i: u32, size: u32) u32 {
        return if (i == size) @max(1, self.end - 1 - i) else 1;
    }

    fn weight(self: Footprint, i: u32) u32 {
        const pos = @as(f64, @floatFromInt(i)) * 256;
        return @intFromFloat(if (self.low >= pos) 255 - (self.low - pos) else minf(256, self.high - pos));
    }
};

/// Edge pixels discard weights outside the source. At best quality
/// interior pixels reduce too, repeating the last row or column.
fn reduced(q: *const DrawParams, from: []const u32, x: f64, y: f64, dx: f64, dy: f64, inside: bool, direct: bool) u32 {
    const range_x = Footprint.range(x, dx, q.src_w, inside);
    const range_y = Footprint.range(y, dy, q.src_h, inside);
    if (range_x.empty() or range_y.empty()) return nearest(q, from, x, y);
    const solid_alpha: u32 = if (direct) 0xff000000 else 0;
    var sums: @Vector(4, u32) = @splat(0);
    var total: u32 = 0;
    var row = range_y.first;
    while (row < range_y.end) {
        const base = local(q, row) * q.src_w;
        const h = range_y.weight(row);
        const rows = range_y.repeat(row, q.src_h);
        row += rows;
        if (h == 0) continue;
        var col = range_x.first;
        while (col < range_x.end) {
            const columns = range_x.repeat(col, q.src_w);
            // Once the 24-bit reciprocal is zero no channel survives.
            // Saturate repetitions before they could wrap back below it.
            const w = ((h * range_x.weight(col)) >> 8) *| rows *| columns;
            if (w > 0x1000000 - total) return solid_alpha;
            total += w;
            const p = from[base + @min(col, q.src_w - 1)];
            col += columns;
            sums += @as(@Vector(4, u32), unpack(p)) * @as(@Vector(4, u32), @splat(w));
        }
    }

    if (total == 0) return nearest(q, from, x, y);
    const factor: @Vector(4, u32) = @splat(0x1000000 / total);
    return pack(@intCast((sums * factor) >> @splat(24))) | solid_alpha;
}

fn channel(v: f64, mul: f64, add: f64) u32 {
    return @intFromFloat(maxf(0.0, minf(255.0, @floor((v * mul) / 256.0) + add)));
}

/// A display object arrives as a rasterised layer, tinted in straight colour.
fn tint(p: u32, q: *const DrawParams) u32 {
    const a0 = p >> 24;
    if (a0 == 0 and q.flags & SKIP_ZERO_ALPHA != 0) return 0;
    const a = channel(@floatFromInt(a0), q.muls[3], q.adds[3]);
    var out = a << 24;
    inline for (.{ 16, 8, 0 }, 0..) |shift, k| {
        const straight: u32 = if (a0 == 0) 0 else @min(255, (((p >> shift) & 0xff) * 255) / a0);
        const v = channel(@floatFromInt(straight), q.muls[k], q.adds[k]);
        out |= (if (a == 255) v else (v * (a + 1)) >> 8) << shift;
    }

    return out;
}

/// Draw and colorTransform use the same arithmetic on a run of samples.
/// Partial pixels reach this function alone.
fn transform(q: *const DrawParams, buf: []u32) void {
    if (q.flags & BITMAP_TRANSFORM == 0) {
        for (buf) |*p| p.* = tint(p.*, q);
        return;
    }
    const n: u32 = @intCast(buf.len);
    const p = pixels.TransformParams{ .w = n, .h = 1, .pixels = 0, .stride = n, .mul = q.muls, .add = q.adds };
    pixels.colorTransform(buf.ptr, &p, q.flags & SOURCE_OPAQUE != 0);
}

/// One source scanline through the inverse, split at the two ends of
/// the interior. Only the borders need clipped taps and coverage counts.
const Scan = struct {
    q: *const DrawParams,
    from: []const u32,
    dx: f64,
    dy: f64,
    base_x: f64,
    base_y: f64,
    direct: bool,
    opaque_bits: u32,

    fn sample(s: *const Scan, x: f64, inside: bool) u32 {
        const q = s.q;
        const sx = q.ia * x + s.base_x;
        const sy = q.ib * x + s.base_y;
        if (!inside and q.flags & CLEAR_BORDER != 0) {
            // The one-texel guard band is transparent by construction.
            // A filtered sample can still interpolate from its neighbour.
            if (q.flags & SMOOTH != 0) return bilinear(q, s.from, sx - 0.5, sy - 0.5);
            if (sx < 1 or sy < 1 or sx >= @as(f64, @floatFromInt(q.src_w)) - 1 or sy >= @as(f64, @floatFromInt(q.src_h)) - 1) return 0;
        }
        if (q.flags & SMOOTH == 0) return nearest(q, s.from, sx, sy);
        if ((s.dx > 1 or s.dy > 1) and (!inside or q.flags & BEST != 0)) {
            return reduced(q, s.from, sx - 0.5, sy - 0.5, s.dx, s.dy, inside, s.direct);
        }
        return bilinear(q, s.from, sx - 0.5, sy - 0.5);
    }

    fn edge(s: *const Scan, span: *const Span, dst: []u32, start: f64) bool {
        const q = s.q;
        var wrote = false;
        for (dst, 0..) |*d, i| {
            const x = start + @as(f64, @floatFromInt(i));
            const hit = if (x >= span.full_from and x < span.full_to) 256 else span.hits(x, q.samples);
            if (hit == 0) continue;

            var p = s.sample(x, false);
            if (q.flags & TRANSFORM != 0) transform(q, (&p)[0..1]);
            if (hit < 256) p = scaleBy(p, hit);
            d.* = put(p, d.*, s.opaque_bits);
            wrote = true;
        }
        return wrote;
    }

    fn interior(s: *const Scan, dst: []u32, x: f64) void {
        const q = s.q;
        if (q.flags & SMOOTH == 0) {
            copyNearest(q, s.from, dst, Cursor.start(q, x, s.base_x, s.base_y, 0));
            return;
        }
        var n: usize = 0;
        if (q.flags & BEST == 0 or (s.dx <= 1 and s.dy <= 1)) {
            n = dst.len & ~@as(usize, 3);
            const cur = Cursor.start(q, x, s.base_x, s.base_y, 0.5);
            if (q.ib == 0) interpolate(q, s.from, dst[0..n], cur, true) else interpolate(q, s.from, dst[0..n], cur, false);
        }

        for (dst[n..], n..) |*d, i| d.* = s.sample(x + @as(f64, @floatFromInt(i)), true);
    }

    /// The buffer restarts every 256 columns from the first whole
    /// pixel. Drawing an opaque source directly needs no buffer.
    fn covered(s: *const Scan, dst: []u32, start: f64, grid: f64) void {
        if (s.direct and s.q.flags & TRANSFORM == 0) {
            s.interior(dst, start);
            return;
        }
        var buffer: [chunk]u32 = undefined;
        var at: usize = 0;
        const first = if (s.direct) chunk else chunk - (@as(usize, @intFromFloat(start - grid)) % chunk);
        while (at < dst.len) {
            const n = @min(if (at == 0) first else chunk, dst.len - at);
            s.interior(buffer[0..n], start + @as(f64, @floatFromInt(at)));
            if (s.q.flags & TRANSFORM != 0) transform(s.q, buffer[0..n]);
            _ = blendRow(dst[at..][0..n], buffer[0..n], s.opaque_bits, true);
            at += n;
        }
    }
};

/// The inverse supplied by draw-grid.ts fits in 16.16 steps. Keep the
/// products exact in a double and the conversion to a signed cursor
/// defined for callers of the kernel outside the player, too.
fn validGrid(q: *const DrawParams) bool {
    const limit = 0x1p32;
    const xmax: f64 = @floatFromInt(@as(i64, @abs(q.x)) + q.w);
    const ymax: f64 = @floatFromInt(@as(i64, @abs(q.y)) + q.h);
    for ([_]f64{ q.ia, q.ib, q.ic, q.id, q.itx, q.ity }, [_]f64{ xmax, xmax, ymax, ymax, 1, 1 }) |v, b| {
        if (!(@abs(v) * b < limit) or @floor(v * 65536) != v * 65536) return false;
    }
    for (q.corners) |v| if (!(@abs(v) < 0x1p50) or @floor(v) != v) return false;

    // As in the player, all four corners must be in reach. A footprint
    // starts below 2^30 and can extend at most another 2^31 texels.
    const x: f64 = @floatFromInt(q.x);
    const y: f64 = @floatFromInt(q.y);
    for ([_]f64{ x, x + @as(f64, @floatFromInt(q.w)) }) |u| {
        for ([_]f64{ y, y + @as(f64, @floatFromInt(q.h)) }) |v| {
            if (@abs(q.ia * u + q.ic * v + q.itx) >= 0x1p30 or
                @abs(q.ib * u + q.id * v + q.ity) >= 0x1p30) return false;
        }
    }
    return true;
}

pub fn draw(q: *const DrawParams) usize {
    if (!validGrid(q)) return INVALID;
    const from = @as([*]const u32, @ptrFromInt(q.src))[0 .. @as(usize, q.src_w) * q.src_rows];
    const into = @as([*]u32, @ptrFromInt(q.dst))[0 .. @as(usize, q.w) * q.h];
    const sw: f64 = @floatFromInt(q.src_w);
    const sh: f64 = @floatFromInt(q.src_h);
    const smooth = q.flags & SMOOTH != 0;
    const x0: f64 = @floatFromInt(q.x);
    const n: f64 = @floatFromInt(q.w);
    var scan = Scan{
        .q = q,
        .from = from,
        .dx = maxf(@abs(q.ia), @abs(q.ic)),
        .dy = maxf(@abs(q.ib), @abs(q.id)),
        .base_x = undefined,
        .base_y = undefined,
        .direct = q.flags & SOURCE_OPAQUE != 0 and (q.flags & TRANSFORM == 0 or (q.muls[3] >= 256 and q.adds[3] >= 0)),
        .opaque_bits = if (q.flags & OPAQUE != 0) 0xff000000 else 0,
    };
    var wrote = false;
    for (0..q.h) |r| {
        const y: f64 = @floatFromInt(@as(i64, q.y) + @as(i64, @intCast(r)));
        const span = Span.row(&q.corners, y, q.samples);
        const start = maxf(x0, span.start);
        const end = minf(x0 + n, span.end);
        if (start >= end) continue;

        scan.base_x = q.ic * y + q.itx;
        scan.base_y = q.id * y + q.ity;
        const row = into[r * q.w ..][0..q.w];
        const first: usize = @intFromFloat(start - x0);
        const last: usize = @intFromFloat(end - x0);
        var full = Interval{ .from = maxf(start, span.full_from), .to = minf(end, span.full_to) };
        const grid = full.from;
        full.narrow(q.ia, scan.base_x, sw, smooth);
        full.narrow(q.ib, scan.base_y, sh, smooth);
        if (full.from >= full.to) {
            wrote = scan.edge(&span, row[first..last], start) or wrote;
            continue;
        }
        // The inverse is affine. Checking the endpoints proves that
        // all the interior taps have been copied in, including the
        // second row of a bilinear sample.
        const a = q.ib * full.from + scan.base_y;
        const b = q.ib * (full.to - 1) + scan.base_y;
        const margin: f64 = if (smooth) 0.5 else 0;
        if (minf(a, b) < @as(f64, @floatFromInt(q.src_top)) + margin or maxf(a, b) >= @as(f64, @floatFromInt(q.src_top + q.src_rows)) - margin) return INVALID;

        const lo: usize = @intFromFloat(full.from - x0);
        const hi: usize = @intFromFloat(full.to - x0);
        _ = scan.edge(&span, row[first..lo], start);
        scan.covered(row[lo..hi], full.from, grid);
        _ = scan.edge(&span, row[hi..last], full.to);
        wrote = true;
    }
    return if (wrote) WRITTEN else UNTOUCHED;
}

/// composite: the source at (tx, ty), unscaled, over the area, in normal mode.
pub fn composite(q: *const DrawParams) usize {
    // The area within the source moved, as drawBitmap makes it.
    const left = @as(i64, q.x) - q.tx;
    const top = @as(i64, q.y) - q.ty;
    if (left < 0 or top < q.src_top or left + q.w > q.src_w or top + q.h > q.src_top + q.src_rows) return INVALID;
    const opaque_bits: u32 = if (q.flags & OPAQUE != 0) 0xff000000 else 0;
    const from: [*]const u32 = @ptrFromInt(q.src);
    const into: [*]u32 = @ptrFromInt(q.dst);
    var wrote = false;
    for (0..q.h) |r| {
        const src = from[(@as(usize, @intCast(top)) - q.src_top + r) * q.src_w + @as(usize, @intCast(left)) ..][0..q.w];
        const dst = into[r * q.w ..][0..q.w];
        if (q.flags & TRANSFORM == 0) {
            wrote = overRow(dst, src, opaque_bits) or wrote;
            continue;
        }

        // Every pixel put, a clear one too, as composite.ts's row passes put them, a chunk at a time.
        var buffer: [chunk]u32 = undefined;
        var at: usize = 0;
        while (at < q.w) : (at += chunk) {
            const n = @min(chunk, q.w - at);
            @memcpy(buffer[0..n], src[at..][0..n]);
            transform(q, buffer[0..n]);
            _ = blendRow(dst[at..][0..n], buffer[0..n], opaque_bits, true);
        }

        wrote = true;
    }

    return if (wrote) WRITTEN else UNTOUCHED;
}

const lanes = 4;
const Four = @Vector(lanes, u32);

/// Plain composites leave a clear source pixel's destination alone,
/// even on an opaque store. A transformed row puts every covered pixel,
/// forcing the store's alpha on a clear pixel too.
noinline fn blendRow(dst: []u32, src: []const u32, opaque_bits: u32, comptime put_clear: bool) bool {
    const solid: Four = @splat(opaque_bits);
    var wrote = false;
    var i: usize = 0;
    // Classify longer runs together, then four at a time.
    inline for (.{ 8, lanes }) |count| {
        const Group = @Vector(count, u32);
        while (i + count <= dst.len) : (i += count) {
            const source: Group = src[i..][0..count].*;
            // The high byte of the OR is zero only when all are clear.
            // That of the AND is 255 only when all are opaque.
            if (@reduce(.Or, source) >> 24 == 0) {
                if (put_clear) {
                    const d: Group = dst[i..][0..count].*;
                    dst[i..][0..count].* = d | @as(Group, @splat(opaque_bits));
                    wrote = true;
                }
                continue;
            }

            wrote = true;
            if (@reduce(.And, source) >> 24 == 255) {
                dst[i..][0..count].* = source;
                continue;
            }

            inline for (0..count / lanes) |j| {
                const at = i + j * lanes;
                const s: Four = src[at..][0..lanes].*;
                const d: Four = dst[at..][0..lanes].*;
                const clear = (s >> @splat(24)) == @as(Four, @splat(0));
                const bits = if (put_clear) solid else @select(u32, clear, @as(Four, @splat(0)), solid);
                dst[at..][0..lanes].* = pixels.overFour(s, d) | bits;
            }
        }
    }

    while (i < dst.len) : (i += 1) {
        const s = src[i];
        if (!put_clear and s >> 24 == 0) continue;
        dst[i] = put(s, dst[i], opaque_bits);
        wrote = true;
    }

    return wrote;
}

/// Shared by bitmap composites and the rasterizer's resolved rows.
pub fn overRow(dst: []u32, src: []const u32, opaque_bits: u32) bool {
    return blendRow(dst, src, opaque_bits, false);
}

/// How many pixels a row's pass takes at a time, through a buffer on the stack.
const chunk = 256;

/// drawBitmap's path through the matrix, per the DrawParams at `address`: WRITTEN, UNTOUCHED, or INVALID.
export fn drawPixels(address: usize) usize {
    const p = paramsAt(address) orelse return INVALID;
    return draw(&p);
}

/// composite, per the DrawParams at `address`: WRITTEN, UNTOUCHED, or INVALID.
export fn compositePixels(address: usize) usize {
    const p = paramsAt(address) orelse return INVALID;
    return composite(&p);
}

test "over and its rows composite as the store does" {
    try std.testing.expectEqual(@as(u32, 0xff112233), put(0xff112233, 0x80402010, 0));
    try std.testing.expectEqual(@as(u32, 0x80402010), put(0x00000000, 0x80402010, 0));
    // 0x40 + ((0x80 * 0xc0) >> 8) = 0xa0, and so on a channel.
    try std.testing.expectEqual(@as(u32, 0xa0502814), put(0x40201008, 0x80402010, 0));
    var dst = [_]u32{ 0x80402010, 0x80402010, 0x80402010, 0x80402010, 0x80402010 };
    const src = [_]u32{ 0x40201008, 0, 0xff010203, 0x40201008, 0x40201008 };
    try std.testing.expect(overRow(&dst, &src, 0));
    try std.testing.expectEqualSlices(u32, &.{ 0xa0502814, 0x80402010, 0xff010203, 0xa0502814, 0xa0502814 }, &dst);
}

test "row blends preserve clear lanes, opaque runs and short tails" {
    // An opaque store can itself hold alpha. A clear source must leave
    // it alone on the plain path and force it opaque on the other one.
    var dest: [64]u32 = undefined;
    for (&dest, 0..) |*d, i| d.* = @as(u32, @intCast(i)) *% 0x10203040;
    var src: [63]u32 = undefined;
    @memset(src[0..16], 0x00abcdef);
    @memset(src[16..32], 0xff012345);
    for (0..256) |a| {
        const p = (@as(u32, @intCast(a)) << 24) | 0x00fe7f20;
        for (src[32..], 0..) |*value, i| {
            value.* = switch (i % 4) {
                0 => p,
                1 => 0x00ffffff,
                2 => 0xff987654,
                else => 0x40ffffff,
            };
        }

        for ([_]u32{ 0, 0xff000000 }) |bits| {
            for (0..src.len + 1) |n| {
                var plain = dest;
                var all = dest;
                try std.testing.expectEqual(n > 16, overRow(plain[0..n], src[0..n], bits));
                try std.testing.expectEqual(n != 0, blendRow(all[0..n], src[0..n], bits, true));
                for (src[0..n], 0..) |s, i| {
                    const out = pixels.overOne(s, dest[i]) | bits;
                    try std.testing.expectEqual(if (s >> 24 == 0) dest[i] else out, plain[i]);
                    try std.testing.expectEqual(out, all[i]);
                }
                try std.testing.expectEqualSlices(u32, dest[n..], plain[n..]);
                try std.testing.expectEqualSlices(u32, dest[n..], all[n..]);
            }
        }
    }
}

test "bilinear samples clamp at both ends of a partial strip of source rows" {
    var q = std.mem.zeroes(DrawParams);
    q.src_w = 3;
    q.src_h = 6;
    q.src_top = 2;
    q.src_rows = 2;
    const from = [_]u32{ 0, 4, 8, 12, 16, 20 };
    try std.testing.expectEqual(2, bilinear(&q, &from, 0.5, 1.75));
    try std.testing.expectEqual(8, bilinear(&q, &from, 0.5, 2.5));
    try std.testing.expectEqual(14, bilinear(&q, &from, 2.5, 2.5));
    try std.testing.expectEqual(18, bilinear(&q, &from, 1.5, 3.25));
    try std.testing.expectEqual(0, bilinear(&q, &.{ 0, 1, 1, 1, 1, 1 }, 0.5, 2));
}

test "half-quarter intersections round to even and partial coverage drops the fraction" {
    const s = Span.row(&.{ 0, 0, 8, 0, 12, 8, 4, 8 }, 0, 4);
    // The four scanlines start at 0, 0, 1 and 2, each eight samples long.
    try std.testing.expectEqual(13 * 16, s.hits(0, 4));
    try std.testing.expectEqual(16 * 16, s.hits(1, 4));
    try std.testing.expectEqual(3 * 16, s.hits(2, 4));
    try std.testing.expectEqual(@as(u32, 0x7f402010), scaleBy(0xff804020, 128));
    try std.testing.expectEqual(@as(u32, 0), scaleBy(0x01010101, 240));
}

test "a zero-width outline between pixel boundaries has no covered span" {
    const s = Span.row(&.{ 2, 0, 2, 0, 2, 12, 2, 12 }, 1, 4);
    try std.testing.expectEqual(0, s.hits(0, 4));
    try std.testing.expect(s.start >= s.end);
}

test "scan bounds keep every partial pixel and the interior never clamps" {
    var random = std.Random.DefaultPrng.init(1291);
    const r = random.random();
    for (0..3000) |i| {
        var corners: [8]f64 = undefined;
        for (&corners) |*v| v.* = @floor(r.float(f64) * 112) - 56;
        const y = @as(f64, @floatFromInt(i % 27)) - 13;
        const samples = @as(u32, 1) << @intCast(i % 5);
        const s = Span.row(&corners, y, samples);
        const step = if (i % 7 == 0) 0 else @round(r.float(f64) * 65536 - 32768) / 65536;
        const start = if (i % 5 == 0) 1.5 else @round(r.float(f64) * 12) - 2;
        var inner = Interval{ .from = s.full_from, .to = s.full_to };
        inner.narrow(step, start, 7, true);

        for (0..33) |k| {
            const x = @as(f64, @floatFromInt(k)) - 16;
            const hits = s.hits(x, samples);
            if (x < s.start or x >= s.end) try std.testing.expectEqual(0, hits);
            if (x >= s.full_from and x < s.full_to) try std.testing.expectEqual(256, hits);
            const u = x * step + start;
            try std.testing.expectEqual(hits == 256 and u >= 1.5 and u < 6.5, x >= inner.from and x < inner.to);
        }
    }
}

test "validate sizes before multiplying by bytes and reject unrepresentable sample grids" {
    var q = std.mem.zeroes(DrawParams);
    q.w = 1;
    q.h = 1;
    q.samples = 4;
    q.src_w = 4;
    q.src_h = 4;
    q.src_rows = 4;
    q.ia = 1;
    q.id = 1;
    const address = @intFromPtr(&q);
    try std.testing.expect(paramsAt(address) != null);
    try std.testing.expect(validGrid(&q));
    for ([_]u32{ 0, 3, 17, 0xffffffff }) |n| {
        q.samples = n;
        try std.testing.expect(paramsAt(address) == null);
    }

    q.samples = 16;
    q.src_w = 0xffffffff;
    q.src_h = 0xffffffff;
    q.src_rows = 0xffffffff;
    try std.testing.expect(paramsAt(address) == null);
    q.src_w = 1;
    q.src_rows = 1;
    q.w = 0xffffffff;
    q.h = 0xffffffff;
    try std.testing.expect(paramsAt(address) == null);

    q.w = 1;
    q.h = 1;
    for ([_]f64{ std.math.nan(f64), std.math.inf(f64), -0x1p32, 0x1p30, 0x1p-17 }) |v| {
        q.ia = v;
        try std.testing.expect(!validGrid(&q));
    }

    q.ia = 1;
    for ([_]f64{ std.math.nan(f64), std.math.inf(f64), -0x1p50, 0.5 }) |v| {
        q.corners[7] = v;
        try std.testing.expect(!validGrid(&q));
    }
}

test "best quality reduces repeated edge texels without visiting a huge footprint" {
    var q = std.mem.zeroes(DrawParams);
    q.src_w = 4;
    q.src_h = 4;
    q.src_rows = 4;
    var from: [16]u32 = undefined;
    for (&from, 0..) |*p, i| p.* = 0xff123456 + @as(u32, @intCast(i)) * 0x050302;

    // Compare the shortcut with a source padded by hand, including
    // the fractional last texel after the repeated whole columns.
    var padded: [12 * 12]u32 = undefined;
    for (&padded, 0..) |*p, i| p.* = from[@as(usize, @min(3, i / 12)) * 4 + @min(3, i % 12)];
    var large = q;
    large.src_w = 12;
    large.src_h = 12;
    large.src_rows = 12;
    for ([_]f64{ 1.0, 2.5, 3.125, 6.625, 8.0 }) |dx| {
        for ([_]f64{ 1.0, 2.375, 4.875, 7.25 }) |dy| {
            const expected = reduced(&large, &padded, 1.75, 2, dx, dy, false, false);
            try std.testing.expectEqual(expected, reduced(&q, &from, 1.75, 2, dx, dy, true, false));
        }
    }

    // One texel with zero weight falls back to nearest. Otherwise
    // the 24-bit reciprocal rounds down to zero for these large areas.
    try std.testing.expectEqual(from[5], reduced(&q, &from, 511.0 / 256.0, 1, 1.0 / 256.0, 0x1p28, true, false));
    try std.testing.expectEqual(0, reduced(&q, &from, 1, 1, 0x1p27, 0x1p27, true, false));
    try std.testing.expectEqual(0xff000000, reduced(&q, &from, 1, 1, 0x1p27, 0x1p27, true, true));
}
