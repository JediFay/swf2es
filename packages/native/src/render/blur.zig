//! BitmapData's blur, glow, drop shadow, bevel and gradient glow and bevel,
//! on the CPU, as adl computes them and the player's JS did before this
//! replaced it: a blur's runs truncated to 8 bits each, a glow's alpha from
//! the blur so truncated times strength, a bevel's from the difference of
//! two reads of it. The bitmap blur divides fixed sums in SIMD where it
//! can do so exactly. The other widths keep f64 as in the JS reference.
//! Where the JS converted a number to an int, toInt32 does as it did. A glow or a shadow sums in integers, which
//! give the f64's sums exactly, and its tests hold it to the f64 kernel
//! (glowReference). bitmap.zig wraps it for Wasm.
const std = @import("std");
const color = @import("color.zig");
const blend = @import("pixels.zig");
const premultiply = color.premultiply;
const unmultiply = color.unmultiply;
const toInt32 = color.toInt32;
const round = color.round;

pub const Error = error{OutOfMemory};

/// The blur filter: `pixels` (w × h, premultiplied ARGB) blurred in place.
pub const BlurParams = extern struct {
    w: u32,
    h: u32,
    quality: u32,
    pixels: u32,
    blur_x: f64,
    blur_y: f64,
};

pub const Kind = enum(u32) { glow, shadow, bevel, gradient_glow, gradient_bevel, _ };

/// LayerParams.flags.
pub const Flags = packed struct(u32) {
    /// A glow's or a shadow's `inner`.
    inner: bool = false,
    knockout: bool = false,
    hide_object: bool = false,
    /// A bevel's or a gradient filter's type: inner, outer, else full.
    type_inner: bool = false,
    type_outer: bool = false,
    /// The reads blur 255 less the alpha, as an inner glow blurs what the source leaves.
    invert: bool = false,
    /// BitmapData.applyFilter's runs and colour mask. The stage uses
    /// the layer blend matched against the display renderer.
    bitmap: bool = false,
    unused: u25 = 0,
};

/// A block of the source whose alpha is blurred: rw × rh bytes at `alpha`,
/// blurred in place, cut at (x, y) from the block its moves read, past
/// which it read nothing.
pub const Read = extern struct {
    alpha: u32,
    rw: u32,
    rh: u32,
    x: i32,
    y: i32,
    unused: u32,
};

/// A read of a blurred block at each pixel of the layer, moved by (x, y).
pub const Move = extern struct {
    read: u32,
    unused: u32,
    x: f64,
    y: f64,
};

/// A glow's, a shadow's, a bevel's or a gradient one's layer over the
/// source's pixels shown, w × h at `pixels`, which take its result.
pub const LayerParams = extern struct {
    kind: Kind,
    flags: Flags,
    w: u32,
    h: u32,
    pixels: u32,
    quality: u32,
    reads: u32,
    moves: u32,
    read: [2]Read,
    move: [2]Move,
    blur_x: f64,
    blur_y: f64,
    strength: f64,
    alpha: f64,
    highlight_alpha: f64,
    shadow_alpha: f64,
    color: u32,
    highlight_color: u32,
    shadow_color: u32,
    /// A gradient filter's 256 premultiplied colours.
    table: u32,
};

comptime {
    // The offsets the TS writes the fields at.
    std.debug.assert(@sizeOf(BlurParams) == 32);
    std.debug.assert(@offsetOf(LayerParams, "read") == 32);
    std.debug.assert(@offsetOf(LayerParams, "move") == 80);
    std.debug.assert(@offsetOf(LayerParams, "blur_x") == 128);
    std.debug.assert(@offsetOf(LayerParams, "color") == 176);
    std.debug.assert(@sizeOf(LayerParams) == 192);
}

/// What the kernels take of a plane's sides: as the player's rects are, and
/// of no more pixels than Flash's bitmaps hold, many times over.
const most_side = 0x100000;
const most_pixels: u64 = 1 << 28;

fn sized(w: u32, h: u32) bool {
    return w > 0 and h > 0 and w <= most_side and h <= most_side and @as(u64, w) * h <= most_pixels;
}

/// A blur as the player keeps it: 0 to 255, or NaN, which blurs nothing.
fn blurry(v: f64) bool {
    return std.math.isNan(v) or (v >= 0 and v <= 255);
}

fn unit(v: f64) bool {
    return v >= 0 and v <= 1;
}

/// Whether BlurParams are as the player gives them: else the kernels refuse
/// them rather than compute what the JS never did.
pub fn validBlur(p: *const BlurParams) bool {
    return sized(p.w, p.h) and p.quality <= 15 and blurry(p.blur_x) and blurry(p.blur_y);
}

/// Whether LayerParams are as the player gives them: blurs, quality,
/// strength (0 to 255) and alphas (0 to 1) as its filters keep them,
/// colours of 24 bits, and moves within an int.
pub fn validLayer(p: *const LayerParams) bool {
    if (@backingInt(p.kind) > @backingInt(Kind.gradient_bevel) or p.flags.unused != 0) return false;
    if (!sized(p.w, p.h) or p.quality > 15 or !blurry(p.blur_x) or !blurry(p.blur_y)) return false;
    if (!(p.strength >= 0 and p.strength <= 255)) return false;
    if (!unit(p.alpha) or !unit(p.highlight_alpha) or !unit(p.shadow_alpha)) return false;
    if (p.color > 0xffffff or p.highlight_color > 0xffffff or p.shadow_color > 0xffffff) return false;
    if (p.reads < 1 or p.reads > 2 or p.moves < 1 or p.moves > 2) return false;
    const two = p.kind == .bevel or p.kind == .gradient_bevel;
    if (p.moves != @as(u32, if (two) 2 else 1)) return false;
    for (p.read[0..p.reads]) |r| {
        if (!sized(r.rw, r.rh)) return false;
    }

    for (p.move[0..p.moves]) |m| {
        if (m.read >= p.reads or !(@abs(m.x) < 2147483648.0) or !(@abs(m.y) < 2147483648.0)) return false;
    }

    return true;
}

/// JS's Math.min and Math.max, NaN where either is, by compares: @min's
/// floats lower to a slow sequence in Wasm.
fn min(a: f64, b: f64) f64 {
    if (a != a or b != b) return std.math.nan(f64);
    return if (a < b) a else b;
}

fn max(a: f64, b: f64) f64 {
    if (a != a or b != b) return std.math.nan(f64);
    return if (a > b) a else b;
}

fn int(x: f64) u32 {
    return @bitCast(toInt32(x));
}

fn float(x: anytype) f64 {
    return @floatFromInt(x);
}

/// A box run's taps: whole within `full` each way, the next weighing `part`.
const Box = struct {
    full: usize,
    part: f64,
    scale: f64,

    fn of(width: f64) ?Box {
        if (!(width > 1)) return null;
        const half = width / 2;
        const full = @floor(half - 0.5);
        return .{
            .full = @intFromFloat(full),
            .part = @min(1, @max(0, half - full - 0.5)),
            .scale = 1 / width,
        };
    }

    /// A hair over, so that a value the sum hits exactly stays; truncated.
    inline fn value(b: Box, sum: f64, ends: f64) u8 {
        return @intFromFloat((sum + b.part * ends) * b.scale + 1e-7);
    }
};

/// One run along x over each row of `plane` (w × h), in place; `line`
/// holds a row between zeros as far as the taps reach past its ends.
fn runX(plane: []u8, w: usize, h: usize, box: Box, line: []i32) void {
    const full = box.full;
    const pad = full + 1;
    @memset(line, 0);
    for (0..h) |y| {
        const row = plane[y * w ..][0..w];
        for (row, line[pad..][0..w]) |v, *l| l.* = v;
        var sum: i32 = 0;
        for (line[pad - full .. pad + full + 1]) |v| sum += v;
        for (0..w) |i| {
            const at = i + pad;
            const near = line[at - full - 1];
            const far = line[at + full + 1];
            row[i] = box.value(float(sum), float(near + far));
            sum += far - line[at - full];
        }
    }
}

const lanes = 4;
const V = @Vector(lanes, i32);
const F = @Vector(lanes, f64);
const B = @Vector(lanes, u8);

fn widen(bytes: [lanes]u8) V {
    const v: B = bytes;
    return @intCast(v);
}

/// Once the window has moved past a source row, replace it with its queued result.
fn runY(plane: []u8, pending: []u8, w: usize, h: usize, box: Box, sums: []i32) void {
    const full = box.full;
    const zero: [lanes]u8 = @splat(0);
    @memset(sums, 0);
    // A row's value at column x, 0 past the plane's ends.
    const Rows = struct {
        from: []const u8,
        w: usize,
        h: usize,

        inline fn at(r: @This(), y: isize, x: usize) [lanes]u8 {
            if (y < 0 or y >= @as(isize, @intCast(r.h))) return zero;
            return r.from[@as(usize, @intCast(y)) * r.w + x ..][0..lanes].*;
        }

        inline fn one(r: @This(), y: isize, x: usize) i32 {
            if (y < 0 or y >= @as(isize, @intCast(r.h))) return 0;
            return r.from[@as(usize, @intCast(y)) * r.w + x];
        }
    };
    const rows = Rows{ .from = plane, .w = w, .h = h };
    const f: isize = @intCast(full);
    var j: isize = -f;
    while (j <= f) : (j += 1) {
        for (0..w) |x| sums[x] += rows.one(j, x);
    }

    const part: F = @splat(box.part);
    const scale: F = @splat(box.scale);
    const hair: F = @splat(1e-7);
    const delay = pending.len / w;
    var slot: usize = 0;
    for (0..h) |yu| {
        const y: isize = @intCast(yu);
        const out = pending[slot * w ..][0..w];
        if (yu >= delay) @memcpy(plane[(yu - delay) * w ..][0..w], out);
        slot += 1;
        if (slot == delay) slot = 0;

        var x: usize = 0;
        while (x + lanes <= w) : (x += lanes) {
            const lo = widen(rows.at(y - f - 1, x));
            const hi = widen(rows.at(y + f + 1, x));
            const leaving = widen(rows.at(y - f, x));
            const s: V = sums[x..][0..lanes].*;
            const v = (@as(F, @floatFromInt(s)) + part * @as(F, @floatFromInt(lo + hi))) * scale + hair;
            const o: B = @intFromFloat(v);
            out[x..][0..lanes].* = o;
            sums[x..][0..lanes].* = s + hi - leaving;
        }

        while (x < w) : (x += 1) {
            const lo = rows.one(y - f - 1, x);
            const hi = rows.one(y + f + 1, x);
            out[x] = box.value(float(sums[x]), float(lo + hi));
            sums[x] += hi - rows.one(y - f, x);
        }
    }

    const tail = plane[(h - delay) * w ..];
    const split = slot * w;
    @memcpy(tail[0 .. pending.len - split], pending[split..]);
    @memcpy(tail[pending.len - split ..], pending[0..split]);
}

/// Bitmap filters group the passes by axis. Truncation after
/// each pass makes the order observable at quality two and up.
fn blur(gpa: std.mem.Allocator, plane: []u8, w: usize, h: usize, blur_x: f64, blur_y: f64, quality: u32, grouped: bool) Error!void {
    const bx = Box.of(blur_x);
    const by = Box.of(blur_y);
    if (quality == 0 or w == 0 or h == 0 or (bx == null and by == null)) return;

    const columns = if (bx) |b| w + 2 * (b.full + 1) + 1 else 0;
    const sums_end = columns + (if (by != null) w else 0);
    // Source row y can last contribute at y + full + 1, through the fractional tap.
    const bytes = if (by) |b| w * @min(b.full + 2, h) else 0;
    // One allocation lets the bump arena reclaim this read's scratch even at odd widths.
    const scratch = try gpa.alloc(i32, sums_end + (bytes + 3) / 4);
    defer gpa.free(scratch);
    const line = scratch[0..columns];
    const sums = scratch[columns..sums_end];
    const pending = std.mem.sliceAsBytes(scratch[sums_end..])[0..bytes];

    if (grouped) {
        if (bx) |b| {
            for (0..quality) |_| runX(plane, w, h, b, line);
        }
        if (by) |b| {
            for (0..quality) |_| runY(plane, pending, w, h, b, sums);
        }
        return;
    }

    for (0..quality) |_| {
        if (bx) |b| runX(plane, w, h, b, line);
        if (by) |b| runY(plane, pending, w, h, b, sums);
    }
}

/// A blur with integral or half-integral taps can divide all four channels
/// exactly with one reciprocal. With divisor d <= 256, rounding 2^24 / d
/// up adds less than 255*d / 2^24 < 1/d to the quotient. It cannot reach
/// the next integer and even the largest product fits in 32 bits.
const FixedBox = struct {
    whole: V,
    edge: V,

    fn of(b: Box) ?FixedBox {
        for ([_]i32{ 1, 2, 4, 8, 16, 32, 64 }) |unit_weight| {
            const edge = b.part * float(unit_weight);
            if (edge != @floor(edge)) continue;
            const part: i32 = @intFromFloat(edge);
            const divisor = @as(i32, @intCast(2 * b.full + 1)) * unit_weight + 2 * part;
            if (divisor > 256) return null;
            const factor = @divTrunc((1 << 24) + divisor - 1, divisor);
            return .{ .whole = @splat(unit_weight * factor), .edge = @splat(part * factor) };
        }
        return null;
    }

    inline fn pixel(b: FixedBox, sum: V, ends: V) u32 {
        const products: @Vector(4, u32) = @bitCast(sum *% b.whole +% ends *% b.edge);
        return @bitCast(@as(B, @truncate(products >> @splat(24))));
    }
};

inline fn unpack(px: u32) V {
    return widen(@bitCast(px));
}

inline fn fractionalPixel(b: Box, sum: V, ends: V) u32 {
    const whole: F = @floatFromInt(sum);
    const outer: F = @floatFromInt(ends);
    const value = (whole + @as(F, @splat(b.part)) * outer) * @as(F, @splat(b.scale)) + @as(F, @splat(1e-7));
    return @bitCast(@as(B, @intFromFloat(value)));
}

/// Read a line between two margins and write it into the other line.
/// Moving one pixel adds the far tap to the sum and loses the first
/// whole one, which becomes the near fractional tap.
fn pass(input: []const u32, output: []u32, full: usize, weights: anytype) void {
    var sum: V = @splat(0);
    for (input[1 .. 2 * full + 2]) |px| sum += unpack(px);
    var near = unpack(input[0]);
    for (output, 0..) |*px, i| {
        const far = unpack(input[i + 2 * full + 2]);
        px.* = if (@TypeOf(weights) == FixedBox) weights.pixel(sum, near + far) else fractionalPixel(weights, sum, near + far);
        near = unpack(input[i + 1]);
        sum += far - near;
    }
}

/// All runs of one axis together, with the channels of a pixel in four
/// lanes. A row or column is read and written only once even at high
/// quality. Only the two lines are scratch, reused across both axes.
fn axis(pixels: []u32, w: usize, h: usize, b: Box, quality: u32, clamp: bool, scratch: []u32, comptime across: bool) void {
    const count = if (across) h else w;
    const length = if (across) w else h;
    const pad = b.full + 1;
    const size = length + 2 * pad;
    const fixed = FixedBox.of(b);
    var from = scratch[0..size];
    var into = scratch[size..][0..size];
    for (0..count) |j| {
        const line = from[pad..][0..length];
        if (across) {
            @memcpy(line, pixels[j * w ..][0..w]);
        } else {
            for (line, 0..) |*px, y| px.* = pixels[y * w + j];
        }
        for (0..quality) |_| {
            @memset(from[0..pad], if (clamp) from[pad] else 0);
            @memset(from[pad + length ..], if (clamp) from[pad + length - 1] else 0);
            const out = into[pad..][0..length];
            if (fixed) |weights| {
                pass(from, out, b.full, weights);
            } else {
                pass(from, out, b.full, b);
            }
            std.mem.swap([]u32, &from, &into);
        }
        const result = from[pad..][0..length];
        if (across) {
            @memcpy(pixels[j * w ..][0..w], result);
        } else {
            for (result, 0..) |px, y| pixels[y * w + j] = px;
        }
    }
}

pub const BlurMode = enum(u32) { stage, expanded, clamped, _ };

/// The display filter alternates its axes. BitmapData.applyFilter does
/// all horizontal runs first, truncating between runs even on one axis.
pub fn blurPixels(gpa: std.mem.Allocator, pixels: []u32, p: *const BlurParams, mode: BlurMode) Error!void {
    const bx = Box.of(p.blur_x);
    const by = Box.of(p.blur_y);
    if (p.quality == 0 or (bx == null and by == null)) return;
    const nx = if (bx) |b| p.w + 2 * (b.full + 1) else 0;
    const ny = if (by) |b| p.h + 2 * (b.full + 1) else 0;
    const scratch = try gpa.alloc(u32, 2 * @max(nx, ny));
    defer gpa.free(scratch);
    const groups = if (mode == .stage) p.quality else 1;
    const runs = if (mode == .stage) 1 else p.quality;
    for (0..groups) |_| {
        if (bx) |b| axis(pixels, p.w, p.h, b, runs, mode == .clamped, scratch, true);
        if (by) |b| axis(pixels, p.w, p.h, b, runs, mode == .clamped, scratch, false);
    }
}

/// BitmapData truncates three of the four products to 8.8 and uses the
/// remaining weight for the top left. The forward read of a bevel uses
/// the same four weights reflected about the centre, including the remainder.
const Weights = struct {
    tl: u16,
    tr: u16,
    bl: u16,
    br: u16,

    fn from(x: f64, y: f64, forward: bool) Weights {
        const fx: u32 = @intFromFloat((x - @floor(x)) * 256);
        const fy: u32 = @intFromFloat((y - @floor(y)) * 256);
        var tl = (256 - fx) * (256 - fy) >> 8;
        const tr = fx * (256 - fy) >> 8;
        const bl = (256 - fx) * fy >> 8;
        var br = fx * fy >> 8;
        if (forward) {
            br = 256 - tl - tr - bl;
        } else {
            tl = 256 - tr - bl - br;
        }

        return .{ .tl = @intCast(tl), .tr = @intCast(tr), .bl = @intCast(bl), .br = @intCast(br) };
    }

    inline fn sample(b: Weights, tl: u16, tr: u16, bl: u16, br: u16) u8 {
        return @intCast((b.tl * tl + b.tr * tr + b.bl * bl + b.br * br) >> 8);
    }

    /// The weights add to 256, so even the sum fits in a 16-bit lane.
    fn row(b: Weights, out: []u8, top: []const u8, bottom: []const u8) void {
        const Eight = @Vector(8, u16);
        const Bytes = @Vector(8, u8);
        const unpack8 = struct {
            inline fn read(p: []const u8) Eight {
                const v: Bytes = p[0..8].*;
                return @intCast(v);
            }
        }.read;
        var i: usize = 0;
        while (i + 8 <= out.len) : (i += 8) {
            const a = @as(Eight, @splat(b.tl)) * unpack8(top[i..]) + @as(Eight, @splat(b.tr)) * unpack8(top[i + 1 ..]);
            const c = @as(Eight, @splat(b.bl)) * unpack8(bottom[i..]) + @as(Eight, @splat(b.br)) * unpack8(bottom[i + 1 ..]);
            out[i..][0..8].* = @as(Bytes, @truncate((a + c) >> @splat(8)));
        }

        while (i < out.len) : (i += 1) out[i] = b.sample(top[i], top[i + 1], bottom[i], bottom[i + 1]);
    }
};

/// A whole-pixel move needs no column table or interpolation.
fn wholeMove(plane: []const u8, w: usize, h: usize, first: i64, y0: i64, outside: u8, out: []u8, ow: usize, oh: usize) void {
    const W: i64 = @intCast(w);
    const H: i64 = @intCast(h);
    const lo: usize = @intCast(std.math.clamp(-first, 0, @as(i64, @intCast(ow))));
    const hi: usize = @intCast(std.math.clamp(W - first, @as(i64, @intCast(lo)), @as(i64, @intCast(ow))));
    for (0..oh) |y| {
        const row = out[y * ow ..][0..ow];
        const sy = @as(i64, @intCast(y)) + y0;
        if (sy < 0 or sy >= H) {
            @memset(row, outside);
            continue;
        }

        const line = plane[@intCast(sy * W)..][0..w];
        @memset(row[0..lo], outside);
        if (hi > lo) @memcpy(row[lo..hi], line[@intCast(first + @as(i64, @intCast(lo)))..][0 .. hi - lo]);
        @memset(row[hi..], outside);
    }
}

fn bitmapShift(plane: []const u8, r: Read, mv: Move, forward: bool, outside: u8, out: []u8, ow: usize, oh: usize) void {
    const x0 = @as(i64, @intFromFloat(@floor(mv.x))) - r.x;
    const y0 = @as(i64, @intFromFloat(@floor(mv.y))) - r.y;
    if (mv.x == @floor(mv.x) and mv.y == @floor(mv.y)) {
        return wholeMove(plane, r.rw, r.rh, x0, y0, outside, out, ow, oh);
    }

    const weights = Weights.from(mv.x, mv.y, forward);
    const value = struct {
        inline fn at(data: []const u8, area: Read, x: i64, y: i64, past: u8) u8 {
            return if (x >= 0 and x < area.rw and y >= 0 and y < area.rh) data[@intCast(y * area.rw + x)] else past;
        }
    }.at;
    for (0..oh) |dy| {
        const sy = y0 + @as(i64, @intCast(dy));
        const row = out[dy * ow ..][0..ow];
        if (sy >= 0 and sy + 1 < r.rh and x0 >= 0 and x0 + @as(i64, @intCast(ow)) < r.rw) {
            const start: usize = @intCast(sy * r.rw + x0);
            weights.row(row, plane[start..], plane[start + r.rw ..]);
            continue;
        }

        for (row, 0..) |*px, dx| {
            const sx = x0 + @as(i64, @intCast(dx));
            px.* = weights.sample(
                value(plane, r, sx, sy, outside),
                value(plane, r, sx + 1, sy, outside),
                value(plane, r, sx, sy + 1, outside),
                value(plane, r, sx + 1, sy + 1, outside),
            );
        }
    }
}

/// `plane` (w × h) read at each pixel of its first ow × oh moved by (ox,
/// oy), between pixels linearly with weights in 256ths, truncated; `outside`
/// past it. The plane is cut from a block at (cx, cy) in it, which the
/// moves are of: a pixel's place and weights are the block's, so a cut
/// leaves them as they were.
fn shifted(gpa: std.mem.Allocator, plane: []const u8, w: usize, h: usize, cx: i64, cy: i64, ox: f64, oy: f64, outside: u8, out: []u8, ow: usize, oh: usize) Error!void {
    const xs = try gpa.alloc(i64, ow);
    defer gpa.free(xs);
    const fxs = try gpa.alloc(f64, ow);
    defer gpa.free(fxs);
    for (xs, fxs, 0..) |*x0, *fx, x| {
        const at = float(x) + ox;
        // As an Int32Array kept it.
        const whole: f64 = float(toInt32(@floor(at)));
        x0.* = @as(i64, @intFromFloat(whole)) - cx;
        fx.* = @floor((at - whole) * 256) / 256;
    }

    const W: i64 = @intCast(w);
    const H: i64 = @intCast(h);
    // Moved by whole pixels, as a glow reads: rows copied, `outside` past the plane.
    if (oy == @floor(oy) and @abs(oy) < 1e15 and std.mem.allEqual(f64, fxs, 0)) {
        const y0: i64 = @as(i64, @intFromFloat(oy)) - cy;
        if (ow != 0) wholeMove(plane, w, h, xs[0], y0, outside, out, ow, oh);
        return;
    }

    const value = struct {
        inline fn of(p: []const u8, pw: i64, ph: i64, x: i64, yy: i64, o2: u8) f64 {
            return float(if (x >= 0 and x < pw and yy >= 0 and yy < ph) p[@intCast(yy * pw + x)] else o2);
        }
    }.of;
    for (0..oh) |y| {
        const at = float(y) + oy;
        const y0f = @floor(at);
        const fy = @floor((at - y0f) * 256) / 256;
        const y0: i64 = (if (std.math.isFinite(y0f) and @abs(y0f) < 1e15) @as(i64, @intFromFloat(y0f)) else std.math.minInt(i32)) - cy;
        const row = out[y * ow ..][0..ow];
        // Both rows within the plane: a read whose columns are too needs no bounds.
        const inside = y0 >= 0 and y0 + 1 < H;
        const r0 = if (inside) plane[@intCast(y0 * W)..][0..w] else plane[0..0];
        const r1 = if (inside) plane[@intCast((y0 + 1) * W)..][0..w] else plane[0..0];
        for (row, xs, fxs) |*o, x0, fx| {
            if (inside and x0 >= 0 and x0 + 1 < W) {
                const c: usize = @intCast(x0);
                const top = float(r0[c]) * (1 - fx) + float(r0[c + 1]) * fx;
                const bottom = float(r1[c]) * (1 - fx) + float(r1[c + 1]) * fx;
                // As below: with no fraction, top * 1 + bottom * 0 is the pixel, + 1e-7 floored.
                o.* = @intFromFloat(@floor(top * (1 - fy) + bottom * fy + 1e-7));
                continue;
            }

            if (fx == 0 and fy == 0) {
                o.* = @intFromFloat(value(plane, W, H, x0, y0, outside));
                continue;
            }

            const top = value(plane, W, H, x0, y0, outside) * (1 - fx) + value(plane, W, H, x0 + 1, y0, outside) * fx;
            const bottom = value(plane, W, H, x0, y0 + 1, outside) * (1 - fx) + value(plane, W, H, x0 + 1, y0 + 1, outside) * fx;
            o.* = @intFromFloat(@floor(top * (1 - fy) + bottom * fy + 1e-7));
        }
    }
}

/// JS's `(a << 24) | (r << 16) | (g << 8) | b`, each converted as JS converts.
fn pack(a: f64, r: f64, g: f64, b: f64) u32 {
    return (int(a) << 24) | (int(r) << 16) | (int(g) << 8) | int(b);
}

/// Mask premultiplied bytes including alpha. A knockout applies two
/// masks, with an observable round between them.
fn maskPixel(pixel: u32, alpha: u32) u32 {
    var word: u32 = 0;
    inline for (.{ 24, 16, 8, 0 }) |shift| {
        word |= ((((pixel >> shift) & 255) * alpha + 127) / 255) << shift;
    }
    return word;
}

/// Both sides use the same mask as a glow. Index the colour by the
/// signed difference, with 255 for equal coverage.
fn bitmapBevel(pixels: []u32, on: []const u8, back: []const u8, p: *const LayerParams) void {
    const light = premultiply((int(round(p.highlight_alpha * 255)) << 24) | p.highlight_color);
    const dark = premultiply((int(round(p.shadow_alpha * 255)) << 24) | p.shadow_color);
    var shades: [511]u32 = undefined;
    shades[255] = 0;
    for (1..256) |i| {
        const coverage: u32 = @intFromFloat(min(255, @floor(float(i) * p.strength)));
        shades[255 + i] = maskPixel(light, coverage);
        shades[255 - i] = maskPixel(dark, coverage);
    }

    for (pixels, on, back) |*px, o, b| {
        const s = px.*;
        const shade = shades[255 + @as(u32, o) - b];
        if (p.flags.knockout) {
            px.* = maskPixel(shade, if (p.flags.type_inner) s >> 24 else if (p.flags.type_outer) 255 - (s >> 24) else 255);
        } else if (p.flags.type_inner) {
            px.* = innerPixel(s, shade);
        } else if (p.flags.type_outer) {
            px.* = blend.overOne(s, shade);
        } else {
            px.* = blend.overOne(shade, s);
        }
    }
}

fn innerPixel(s: u32, shade: u32) u32 {
    const mixed = blend.overOne(shade, unmultiply(s));
    return premultiply((s & 0xff000000) | (mixed & 0xffffff));
}

/// BitmapData premultiplies the filter colour once before masking it
/// with the blurred alpha. A normal outer glow then composites the
/// source over that pixel with copyPixels' integer blend.
fn bitmapGlow(pixels: []u32, moved: []const u8, p: *const LayerParams) void {
    const ink = premultiply((int(round(p.alpha * 255)) << 24) | p.color);
    var shades: [256]u32 = undefined;
    for (&shades, 0..) |*shade, i| {
        const coverage: u32 = @intFromFloat(min(255, @floor(float(i) * p.strength)));
        shade.* = maskPixel(ink, coverage);
    }

    const hide = p.kind == .shadow and p.flags.hide_object;
    if (!p.flags.inner and !hide and !p.flags.knockout) {
        var i: usize = 0;
        while (i + 4 <= pixels.len) : (i += 4) {
            const values = moved[i..][0..4];
            const glow_pixels: @Vector(4, u32) = .{ shades[values[0]], shades[values[1]], shades[values[2]], shades[values[3]] };
            pixels[i..][0..4].* = blend.overFour(pixels[i..][0..4].*, glow_pixels);
        }
        for (pixels[i..], moved[i..]) |*px, v| px.* = blend.overOne(px.*, shades[v]);
        return;
    }

    for (pixels, moved) |*px, v| {
        const s = px.*;
        const shade = shades[v];
        if (p.flags.knockout or (hide and p.flags.inner)) {
            px.* = maskPixel(shade, if (p.flags.inner) s >> 24 else 255 - (s >> 24));
        } else if (hide) {
            px.* = shade;
        } else {
            px.* = innerPixel(s, shade);
        }
    }
}

/// A glow or a shadow: the moved blur times strength (to 255) and alpha,
/// rounded, in its colour; behind the source, or atop it, or alone.
fn glow(pixels: []u32, moved: []const u8, p: *const LayerParams) void {
    // The glow's alpha at each of the blur's 256 values, a whole number to 255. The alpha's product
    // rounds, where the strength's truncates (adl).
    var raws: [256]u32 = undefined;
    for (&raws, 0..) |*raw, v| raw.* = int(round(min(255, @floor(float(v) * p.strength)) * p.alpha));
    const inner = p.flags.inner;
    const knockout = p.flags.knockout;
    const hide = p.kind == .shadow and p.flags.hide_object;
    if (inner and !knockout and !hide) return innerGlow(pixels, moved, &raws, p.color);

    // The JS took each channel in f64 and rounded it. Each is a whole number over 255, or over
    // 255 * 255 where the glow's colour and the source's alpha both scale it. Neither divisor is
    // even, so the value is never a half and rounds as the integer division with half the divisor
    // added: it lies at least 1 / (2 * 255 * 255) from a half, and f64's error here is some 1e-13.
    const cr = (p.color >> 16) & 0xff;
    const cg = (p.color >> 8) & 0xff;
    const cb = p.color & 0xff;
    for (pixels, moved) |*px, blur_a| {
        const s = px.*;
        const sa = s >> 24;
        const raw = raws[blur_a];
        const ga = if (inner) (raw * sa + 127) / 255 else raw;
        var oa: u32 = undefined;
        var o_r: u32 = undefined;
        var og: u32 = undefined;
        var ob: u32 = undefined;
        if (knockout and !inner) {
            const behind = 255 - sa;
            oa = (ga * behind + 127) / 255;
            o_r = (cr * ga * behind + 32512) / 65025;
            og = (cg * ga * behind + 32512) / 65025;
            ob = (cb * ga * behind + 32512) / 65025;
        } else if (knockout or hide) {
            oa = ga;
            o_r = (cr * ga + 127) / 255;
            og = (cg * ga + 127) / 255;
            ob = (cb * ga + 127) / 255;
        } else {
            const behind = 255 - sa;
            oa = sa + (ga * behind + 127) / 255;
            o_r = ((s >> 16) & 0xff) + (cr * ga * behind + 32512) / 65025;
            og = ((s >> 8) & 0xff) + (cg * ga * behind + 32512) / 65025;
            ob = (s & 0xff) + (cb * ga * behind + 32512) / 65025;
        }

        // A channel past its alpha, as a source not premultiplied may hold, stops at it.
        const ka: u32 = @min(oa, 255);
        px.* = (ka << 24) | (@min(o_r, ka) << 16) | (@min(og, ka) << 8) | @min(ob, ka);
    }
}

/// An inner glow over the source's straight colour by the glow's own alpha, the glow's rounded and
/// the source's in 256ths truncated, then premultiplied by the source's alpha, which it keeps: a
/// full glow over a half-transparent source is the glow's colour alone (adl).
///
/// The JS summed each channel in f64, rounding and flooring. The glow's alpha is a whole number to
/// 255, so the glow's term takes one of 256 values a channel, looked up by the blur, and the
/// source's is a whole product shifted: the same sums with no float per pixel. Each is at most 255
/// (the glow's term is at most its alpha, the source's at most 255 less it), so the three channels
/// add packed with no carry.
fn innerGlow(pixels: []u32, moved: []const u8, raws: *const [256]u32, rgb: u32) void {
    const cr = float((rgb >> 16) & 0xff);
    const cg = float((rgb >> 8) & 0xff);
    const cb = float(rgb & 0xff);
    var glows: [256]u32 = undefined;
    var keeps: [256]u32 = undefined;
    for (raws, &glows, &keeps) |raw, *g, *k| {
        const a = float(raw);
        g.* = (int(round((cr * a) / 255)) << 16) | (int(round((cg * a) / 255)) << 8) | int(round((cb * a) / 255));
        k.* = 256 - raw;
    }

    for (pixels, moved) |*px, blur_a| {
        const s = px.*;
        const u = unmultiply(s);
        const k = keeps[blur_a];
        const kept = ((((u >> 16) & 0xff) * k) >> 8 << 16) | ((((u >> 8) & 0xff) * k) >> 8 << 8) | (((u & 0xff) * k) >> 8);
        px.* = premultiply((s & 0xff000000) | (glows[blur_a] + kept));
    }
}

/// How a bevel or a gradient filter places its layer (premultiplied, alpha
/// la) on the source's pixel `s`, as the JS's placer did.
fn place(p: *const LayerParams, s: u32, la: i64, lr: i64, lg: i64, lb: i64) u32 {
    const sa: i64 = s >> 24;
    const sr: i64 = (s >> 16) & 0xff;
    const sg: i64 = (s >> 8) & 0xff;
    const sb: i64 = s & 0xff;
    const inner = p.flags.type_inner;
    const outer = p.flags.type_outer;
    const knockout = p.flags.knockout;
    const over = struct {
        fn of(top: i64, ta: i64, bottom: i64) i64 {
            return @min(255, top + ((bottom * (256 - ta)) >> 8));
        }
    }.of;
    const m: i64 = if (inner) sa else if (outer and knockout) 255 - sa else 255;
    const ma = @divFloor(la * m + 127, 255);
    const mr = @divFloor(lr * m + 127, 255);
    const mg = @divFloor(lg * m + 127, 255);
    const mb = @divFloor(lb * m + 127, 255);
    var oa: i64 = undefined;
    var o_r: i64 = undefined;
    var og: i64 = undefined;
    var ob: i64 = undefined;
    if (knockout) {
        oa = ma;
        o_r = mr;
        og = mg;
        ob = mb;
    } else if (outer) {
        oa = over(sa, sa, ma);
        o_r = over(sr, sa, mr);
        og = over(sg, sa, mg);
        ob = over(sb, sa, mb);
    } else if (inner) {
        // Atop the source's straight colour by the layer's own alpha, the source keeping its alpha.
        const u = unmultiply(s);
        const mix = struct {
            fn of(c: i64, straight: u32, a: i64) f64 {
                return @min(255, @floor(float(c) + (float(straight) * float(256 - a)) / 256));
            }
        }.of;
        return premultiply(pack(float(sa), mix(lr, (u >> 16) & 0xff, la), mix(lg, (u >> 8) & 0xff, la), mix(lb, u & 0xff, la)));
    } else {
        // What is left shows through, by its masked alpha over.
        oa = over(ma, ma, sa);
        o_r = over(mr, ma, sr);
        og = over(mg, ma, sg);
        ob = over(mb, ma, sb);
    }

    return pack(float(oa), float(@min(o_r, oa)), float(@min(og, oa)), float(@min(ob, oa)));
}

/// A bevel: the difference of the blur read on and back, times strength (to
/// 255) and the colour's alpha, rounded, highlight where on is more.
fn bevel(pixels: []u32, on: []const u8, back: []const u8, p: *const LayerParams) void {
    const hr: i64 = (p.highlight_color >> 16) & 0xff;
    const hg: i64 = (p.highlight_color >> 8) & 0xff;
    const hb: i64 = p.highlight_color & 0xff;
    const sr: i64 = (p.shadow_color >> 16) & 0xff;
    const sg: i64 = (p.shadow_color >> 8) & 0xff;
    const sb: i64 = p.shadow_color & 0xff;
    for (pixels, on, back) |*px, o, b| {
        const d = @as(i32, o) - @as(i32, b);
        const lit = d > 0;
        const la = round(min(255, @floor(float(@abs(d)) * p.strength)) * (if (lit) p.highlight_alpha else p.shadow_alpha));
        const a: i64 = toInt32(la);
        const channel = struct {
            fn of(c: i64, alpha: f64) i64 {
                return toInt32(@floor((float(c) * alpha) / 255));
            }
        }.of;
        px.* = place(p, px.*, a, channel(if (lit) hr else sr, la), channel(if (lit) hg else sg, la), channel(if (lit) hb else sb, la));
    }
}

fn placeColor(p: *const LayerParams, s: u32, c: u32) u32 {
    return place(p, s, c >> 24, (c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff);
}

/// A gradient glow: the moved blur times strength to 255 picks its colour.
fn gradientGlow(pixels: []u32, moved: []const u8, table: []const u32, p: *const LayerParams) void {
    for (pixels, moved) |*px, v| {
        const at = min(255, @floor(float(v) * p.strength));
        px.* = placeColor(p, px.*, table[@as(u32, @bitCast(toInt32(at))) & 0xff]);
    }
}

/// A gradient bevel: a bevel's difference picks its colour, the middle where they agree.
fn gradientBevel(pixels: []u32, on: []const u8, back: []const u8, table: []const u32, p: *const LayerParams) void {
    for (pixels, on, back) |*px, o, b| {
        const d = max(-255, min(255, @floor(float(@as(i32, o) - @as(i32, b)) * p.strength)));
        const at = @floor((d + 256) / 2);
        px.* = placeColor(p, px.*, table[@as(u32, @bitCast(toInt32(at))) & 0xff]);
    }
}

/// The layer over `pixels`, in place: each read's alpha (`reads`, blurred
/// in place) blurred, each move read from its block, and the layer placed
/// on the source.
pub fn layer(gpa: std.mem.Allocator, pixels: []u32, reads: []const []u8, p: *const LayerParams, table: []const u32) Error!void {
    const n = pixels.len;
    for (reads, 0..) |plane, k| {
        if (p.flags.invert) {
            for (plane) |*v| v.* = 255 - v.*;
        }

        const r = p.read[k];
        try blur(gpa, plane, r.rw, r.rh, p.blur_x, p.blur_y, p.quality, p.flags.bitmap);
    }

    var moved: [2][]u8 = .{ &.{}, &.{} };
    defer for (moved) |m| gpa.free(m);
    for (0..p.moves) |k| {
        const mv = p.move[k];
        const r = p.read[mv.read];
        moved[k] = try gpa.alloc(u8, n);
        const past: u8 = if (p.flags.invert) 255 else 0;
        if (p.flags.bitmap) {
            bitmapShift(reads[mv.read], r, mv, p.moves == 2 and k == 0, past, moved[k], p.w, p.h);
        } else {
            try shifted(gpa, reads[mv.read], r.rw, r.rh, r.x, r.y, mv.x, mv.y, past, moved[k], p.w, p.h);
        }
    }

    switch (p.kind) {
        .bevel => if (p.flags.bitmap) bitmapBevel(pixels, moved[0], moved[1], p) else bevel(pixels, moved[0], moved[1], p),
        .gradient_bevel => gradientBevel(pixels, moved[0], moved[1], table, p),
        .gradient_glow => gradientGlow(pixels, moved[0], table, p),
        else => if (p.flags.bitmap) bitmapGlow(pixels, moved[0], p) else glow(pixels, moved[0], p),
    }
}

test "a box run of width 3 averages a pixel with its neighbours, truncated" {
    var plane = [_]u8{ 0, 0, 255, 0, 0, 0 };
    var line: [6 + 2 * 2 + 1]i32 = undefined;
    runX(&plane, 6, 1, Box.of(3).?, &line);
    try std.testing.expectEqualSlices(u8, &.{ 0, 85, 85, 85, 0, 0 }, &plane);
}

test "runs along y give what runs along x give the plane turned" {
    var rows: [5 * 7]u8 = undefined;
    var turned: [7 * 5]u8 = undefined;
    for (0..7) |y| for (0..5) |x| {
        rows[y * 5 + x] = @truncate(x * 37 + y * 91);
        turned[x * 7 + y] = rows[y * 5 + x];
    };
    var pending: [5 * 3]u8 = undefined;
    var sums: [5]i32 = undefined;
    runY(&rows, &pending, 5, 7, Box.of(3.5).?, &sums);
    var line: [7 + 2 * 2 + 1]i32 = undefined;
    runX(&turned, 7, 5, Box.of(3.5).?, &line);
    for (0..7) |y| for (0..5) |x| try std.testing.expectEqual(rows[y * 5 + x], turned[x * 7 + y]);
}

test "stage blur retains the alternating single-channel runs" {
    const allocator = std.testing.allocator;
    const w = 23;
    const h = 29;
    var random = std.Random.DefaultPrng.init(117);
    var input: [w * h]u32 = undefined;
    for (&input) |*px| px.* = random.random().int(u32);

    for ([_]f64{ 1.09375, 1.3, 2.4, 3.125, 4, 9, 16.125, 64, 254.5 }) |size| {
        var pixels = input;
        const params: BlurParams = .{ .w = w, .h = h, .quality = 3, .pixels = 0, .blur_x = size, .blur_y = 5.5 };
        try blurPixels(allocator, &pixels, &params, .stage);
        var plane: [w * h]u8 = undefined;
        inline for (.{ 24, 16, 8, 0 }) |shift| {
            for (&plane, input) |*value, px| value.* = @truncate(px >> shift);
            try blur(allocator, &plane, w, h, size, params.blur_y, params.quality, false);
            for (plane, pixels) |value, px| try std.testing.expectEqual(value, @as(u8, @truncate(px >> shift)));
        }
    }
}

test "integer box weights retain every quotient including exact multiples" {
    for (2..257) |d| {
        const divisor: u32 = @intCast(d);
        const scale = ((1 << 24) + divisor - 1) / divisor;
        for (0..256) |i| {
            const n = divisor * @as(u32, @intCast(i));
            try std.testing.expectEqual(i, (n * scale) >> 24);
            if (n > 0) try std.testing.expectEqual(i - 1, ((n - 1) * scale) >> 24);
        }
    }
}

test "a bitmap blur needs two lines of scratch" {
    var pixels: [64 * 128]u32 = @splat(0xff224488);
    const params: BlurParams = .{ .w = 64, .h = 128, .quality = 3, .pixels = 0, .blur_x = 4, .blur_y = 8 };
    var space: [2 * (128 + 8) * 4]u8 align(4) = undefined;
    var buffer = std.heap.FixedBufferAllocator.init(&space);
    try blurPixels(buffer.allocator(), &pixels, &params, .stage);
    try std.testing.expectEqual(@as(u32, 0xff224488), pixels[64 * 64 + 32]);
}

test "a pixel moved by whole pixels is read as it is, past the plane its outside" {
    const plane = [_]u8{ 1, 2, 3, 4 };
    var out: [4]u8 = undefined;
    try shifted(std.testing.allocator, &plane, 2, 2, 0, 0, 1, 0, 9, &out, 2, 2);
    try std.testing.expectEqualSlices(u8, &.{ 2, 9, 4, 9 }, &out);
}

test "toInt32 wraps and takes NaN as 0, as JS converts" {
    try std.testing.expectEqual(@as(i32, 0), toInt32(std.math.nan(f64)));
    try std.testing.expectEqual(@as(i32, -1), toInt32(4294967295));
    try std.testing.expectEqual(@as(i32, -2), toInt32(-2.7));
    try std.testing.expectEqual(@as(f64, 3), round(2.5));
    try std.testing.expectEqual(@as(f64, 0), round(0.49999999999999994));
}

test "params the player never gives are refused" {
    const blur_ok: BlurParams = .{ .w = 4, .h = 4, .quality = 2, .pixels = 0, .blur_x = std.math.nan(f64), .blur_y = 3 };
    try std.testing.expect(validBlur(&blur_ok));
    for ([_]BlurParams{
        .{ .w = 0, .h = 4, .quality = 2, .pixels = 0, .blur_x = 3, .blur_y = 3 },
        .{ .w = 4, .h = 4, .quality = 16, .pixels = 0, .blur_x = 3, .blur_y = 3 },
        .{ .w = 4, .h = 4, .quality = 2, .pixels = 0, .blur_x = -1, .blur_y = 3 },
        .{ .w = 4, .h = 4, .quality = 2, .pixels = 0, .blur_x = 256, .blur_y = 3 },
        .{ .w = 0x100000, .h = 0x100000, .quality = 2, .pixels = 0, .blur_x = 3, .blur_y = 3 },
    }) |p| try std.testing.expect(!validBlur(&p));

    const read: Read = .{ .alpha = 0, .rw = 8, .rh = 8, .x = 0, .y = 0, .unused = 0 };
    const move: Move = .{ .read = 0, .unused = 0, .x = 2, .y = 2 };
    const layer_ok: LayerParams = .{ .kind = .glow, .flags = .{}, .w = 4, .h = 4, .pixels = 0, .quality = 1, .reads = 1, .moves = 1, .read = .{ read, read }, .move = .{ move, move }, .blur_x = 4, .blur_y = 4, .strength = 2, .alpha = 1, .highlight_alpha = 1, .shadow_alpha = 1, .color = 0xff0000, .highlight_color = 0, .shadow_color = 0, .table = 0 };
    try std.testing.expect(validLayer(&layer_ok));
    var bad = layer_ok;
    bad.strength = std.math.nan(f64);
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.strength = -1;
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.alpha = std.math.nan(f64);
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.color = 0x1000000;
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.flags.unused = 1;
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.moves = 2;
    try std.testing.expect(!validLayer(&bad));
    bad = layer_ok;
    bad.move[0].x = std.math.inf(f64);
    try std.testing.expect(!validLayer(&bad));
}

test "every failed allocation is reported" {
    var pixels: [16]u32 = @splat(0xff00ff00);
    const p: BlurParams = .{ .w = 4, .h = 4, .quality = 2, .pixels = 0, .blur_x = 3, .blur_y = 3 };
    try std.testing.checkAllAllocationFailures(std.testing.allocator, struct {
        fn run(gpa: std.mem.Allocator, px: []u32, params: *const BlurParams) !void {
            try blurPixels(gpa, px, params, .clamped);
        }
    }.run, .{ &pixels, &p });
}

test "a plane cut from its block reads as the block where the cut holds it" {
    var block: [6 * 6]u8 = undefined;
    for (&block, 0..) |*v, i| v.* = @truncate(i * 37);
    // The block's middle 4 by 4, cut at (1, 1).
    var cut: [4 * 4]u8 = undefined;
    for (0..4) |y| for (0..4) |x| {
        cut[y * 4 + x] = block[(y + 1) * 6 + x + 1];
    };
    var whole: [2 * 2]u8 = undefined;
    var part: [2 * 2]u8 = undefined;
    try shifted(std.testing.allocator, &block, 6, 6, 0, 0, 1.75, 2.3, 0, &whole, 2, 2);
    try shifted(std.testing.allocator, &cut, 4, 4, 1, 1, 1.75, 2.3, 0, &part, 2, 2);
    try std.testing.expectEqualSlices(u8, &whole, &part);
}

/// glow as it was, every channel in f64 as the JS has it: what glow and innerGlow are held to.
fn glowReference(pixels: []u32, moved: []const u8, p: *const LayerParams) void {
    const cr = float((p.color >> 16) & 0xff);
    const cg = float((p.color >> 8) & 0xff);
    const cb = float(p.color & 0xff);
    const inner = p.flags.inner;
    const knockout = p.flags.knockout;
    const hide = p.kind == .shadow and p.flags.hide_object;
    // max(0, min(255, round(v))), NaN once checked.
    const clamp = struct {
        inline fn of(v: f64) f64 {
            if (v != v) return v;
            const r = round(v);
            return if (r < 0) 0 else if (r > 255) 255 else r;
        }
    }.of;
    for (pixels, moved) |*px, blur_a| {
        const s = px.*;
        const sa = float(s >> 24);
        const sr = float((s >> 16) & 0xff);
        const sg = float((s >> 8) & 0xff);
        const sb = float(s & 0xff);
        // The alpha's product rounds, where the strength's truncates (adl).
        const raw = round(min(255, @floor(float(blur_a) * p.strength)) * p.alpha);
        const ga = if (inner) round((raw * sa) / 255) else raw;
        const gr = (cr * ga) / 255;
        const gg = (cg * ga) / 255;
        const gb = (cb * ga) / 255;
        var oa: f64 = undefined;
        var o_r: f64 = undefined;
        var og: f64 = undefined;
        var ob: f64 = undefined;
        if (knockout and !inner) {
            oa = (ga * (255 - sa)) / 255;
            o_r = (gr * (255 - sa)) / 255;
            og = (gg * (255 - sa)) / 255;
            ob = (gb * (255 - sa)) / 255;
        } else if (inner and !knockout and !hide) {
            // Over the source's straight colour by the glow's own alpha, the glow's rounded and the
            // source's in 256ths truncated, then premultiplied by the source's alpha, which it keeps:
            // a full glow over a half-transparent source is the glow's colour alone (adl).
            const keep = 256 - raw;
            const u = unmultiply(s);
            const mix = struct {
                fn of(c: f64, r: f64, straight: u32, k: f64) f64 {
                    return round((c * r) / 255) + @floor((float(straight) * k) / 256);
                }
            }.of;
            px.* = premultiply(pack(sa, mix(cr, raw, (u >> 16) & 0xff, keep), mix(cg, raw, (u >> 8) & 0xff, keep), mix(cb, raw, u & 0xff, keep)));
            continue;
        } else if (knockout or hide) {
            oa = ga;
            o_r = gr;
            og = gg;
            ob = gb;
        } else {
            const behind = (255 - sa) / 255;
            oa = sa + ga * behind;
            o_r = sr + gr * behind;
            og = sg + gg * behind;
            ob = sb + gb * behind;
        }

        const ka = clamp(oa);
        px.* = pack(ka, min(clamp(o_r), ka), min(clamp(og), ka), min(clamp(ob), ka));
    }
}

/// LayerParams for glow alone: the fields it reads.
fn glowParams(kind: Kind, flags: Flags, strength: f64, alpha: f64, rgb: u32) LayerParams {
    const read: Read = .{ .alpha = 0, .rw = 1, .rh = 1, .x = 0, .y = 0, .unused = 0 };
    const move: Move = .{ .read = 0, .unused = 0, .x = 0, .y = 0 };
    return .{ .kind = kind, .flags = flags, .w = 1, .h = 1, .pixels = 0, .quality = 1, .reads = 1, .moves = 1, .read = .{ read, read }, .move = .{ move, move }, .blur_x = 4, .blur_y = 4, .strength = strength, .alpha = alpha, .highlight_alpha = 0, .shadow_alpha = 0, .color = rgb, .highlight_color = 0, .shadow_color = 0, .table = 0 };
}

test "a glow or a shadow gives the f64 kernel's bytes at every alpha, channel and blur" {
    // Every source alpha with every value of each channel, premultiplied or not, under every blur.
    var source: [256 * 256]u32 = undefined;
    for (&source, 0..) |*s, i| {
        const a: u32 = @intCast(i >> 8);
        const c: u32 = @intCast(i & 0xff);
        s.* = (a << 24) | (c << 16) | ((255 - c) << 8) | ((c * 7 + a) & 0xff);
    }

    var moved: [source.len]u8 = undefined;
    var got: [source.len]u32 = undefined;
    var want: [source.len]u32 = undefined;
    // Strength in 256ths and alpha in 255ths, as the player keeps them, the glow's alpha the blur
    // itself (strength and alpha 1), and the edges: none, full.
    const sets = [_][3]f64{
        .{ 1, 1, 0x9a3c17 },
        .{ 2, 230.0 / 255.0, 0x00ff00 },
        .{ 343.0 / 256.0, 77.0 / 255.0, 0xffffff },
        .{ 255, 1, 0x010203 },
        .{ 0, 1, 0xff00ff },
        .{ 2, 0, 0x00ff00 },
    };
    const colors = [_]u32{ 0x9a3c17, 0xff00ff, 0x00ff01, 0x17ff9a, 0xffffff, 0x3c9a00, 0x010203, 0xfefdfc };
    // A shadow's every way to be placed (a glow's are those without hide_object): all the sets for
    // an inner one, the commonest, and for the rest every glow alpha in a colour of its own.
    for (0..8) |way| {
        const flags: Flags = .{ .inner = way & 1 != 0, .knockout = way & 2 != 0, .hide_object = way & 4 != 0 };
        for (sets[0..if (way == 1) sets.len else 1]) |set| {
            const rgb: u32 = if (way == 1) @intFromFloat(set[2]) else colors[way];
            const p = glowParams(.shadow, flags, set[0], set[1], rgb);
            // The blur reaches either kernel only as the glow's alpha: each alpha once.
            var seen: [256]bool = @splat(false);
            for (0..256) |b| {
                const raw: usize = @intFromFloat(round(min(255, @floor(float(b) * p.strength)) * p.alpha));
                if (seen[raw]) continue;
                seen[raw] = true;
                @memset(&moved, @intCast(b));
                got = source;
                want = source;
                glow(&got, &moved, &p);
                glowReference(&want, &moved, &p);
                try std.testing.expectEqualSlices(u32, &want, &got);
            }
        }
    }
}

test "every glow and shadow gives the f64 kernel's bytes, whatever its flags and values" {
    var prng = std.Random.DefaultPrng.init(0x61057);
    const random = prng.random();
    const edge = struct {
        // 0 and 255 a quarter of the time each, as clear and solid stretches hold them.
        fn of(r: std.Random) u32 {
            return switch (r.uintLessThan(u32, 4)) {
                0 => 0,
                1 => 255,
                else => r.int(u8),
            };
        }
    }.of;
    var source: [4096]u32 = undefined;
    var moved: [source.len]u8 = undefined;
    var got: [source.len]u32 = undefined;
    var want: [source.len]u32 = undefined;
    for (0..2000) |n| {
        // Mostly as the player keeps them, in 256ths and 255ths; else anything within their ranges.
        const strength = switch (random.uintLessThan(u32, 4)) {
            0 => float(random.uintLessThan(u32, 255 * 256 + 1)) / 256,
            1 => float(random.uintLessThan(u32, 4)),
            2 => 255,
            else => random.float(f64) * 255,
        };
        const alpha = if (random.boolean()) float(random.uintLessThan(u32, 256)) / 255 else random.float(f64);
        const flags: Flags = .{ .inner = random.boolean(), .knockout = random.boolean(), .hide_object = random.boolean() };
        const p = glowParams(if (n % 2 == 0) .glow else .shadow, flags, strength, alpha, random.uintLessThan(u32, 0x1000000));
        for (&source, &moved) |*s, *b| {
            // Premultiplied, as a bitmap holds them, but now and then a channel past its alpha.
            const argb = (edge(random) << 24) | random.int(u24);
            s.* = if (random.uintLessThan(u32, 8) == 0) argb else premultiply(argb);
            b.* = @intCast(edge(random));
        }

        got = source;
        want = source;
        glow(&got, &moved, &p);
        glowReference(&want, &moved, &p);
        try std.testing.expectEqualSlices(u32, &want, &got);
    }
}
