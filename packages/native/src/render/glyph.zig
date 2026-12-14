//! Advanced text's two WebGL programs (render/src/webgl/programs.ts,
//! glyphsVertex and glyphsFragment). The corners move to fit the cutoffs
//! chosen for the glyph's size and colour. The fragments read the same
//! outline at the centre of each Flash pixel, even under supersampling.
//! All arithmetic is f32, in the shader's order.

const std = @import("std");

const F2 = @Vector(2, f32);
const F4 = @Vector(4, f32);
pub const Quad = [4][18]f32;
pub const Tables = extern struct {
    mode: [4]f32,
    entries: [48][4]f32,

    /// The two signed distances at which the glyph covers a pixel fully and
    /// leaves it clear. A table's code holds its first entry and its length.
    fn cutoffs(t: *const Tables, code: f32, ppem: f32) ?F2 {
        if (!(code >= 64 and code < 49 * 64)) return null;
        const n: usize = @intFromFloat(code);
        const first = n & 63;
        const end = first + (n >> 6);
        if (end > t.entries.len) return null;
        const entries = t.entries[first..end];
        var c = pair(entries[0][1..3]);
        if (ppem >= entries[entries.len - 1][0]) {
            c = pair(entries[entries.len - 1][1..3]);
        } else if (ppem > entries[0][0]) {
            for (entries[1..], 1..) |b, i| {
                if (ppem <= b[0]) {
                    const a = entries[i - 1];
                    const f = (ppem - a[0]) / (b[0] - a[0]);
                    c = pair(a[1..3]) + @as(F2, @splat(f)) * (pair(b[1..3]) - pair(a[1..3]));
                    break;
                }
            }
        }

        const thickness = std.math.clamp(t.mode[1], -200, 200);
        const sharpness = std.math.clamp(t.mode[2], -400, 400) * 0.5;
        c -= @as(F2, @splat(0.0001 * ppem)) * F2{ thickness + sharpness, thickness - sharpness };
        if (c[0] < c[1]) c = @splat((c[0] + c[1]) * 0.5);
        return c;
    }
};

inline fn pair(xy: *const [2]f32) F2 {
    return xy.*;
}

/// A column-major 2 by 2 matrix, as the row and GLSL store it.
inline fn apply(m: F4, p: F2) F2 {
    return .{ m[0] * p[0] + m[2] * p[1], m[1] * p[0] + m[3] * p[1] };
}

inline fn det(m: F4) f32 {
    return m[0] * m[3] - m[2] * m[1];
}

inline fn dot(a: F2, b: F2) f32 {
    return a[0] * b[0] + a[1] * b[1];
}

inline fn length(p: F2) f32 {
    return @sqrt(dot(p, p));
}

pub const Glyph = struct {
    /// vPixel at each corner of the quad, interpolated as the fill program's texels are.
    corners: [4]F2,
    /// The flat attributes, shared by the two triangles.
    pen: F2,
    inverse: F4,
    to_pixel: F4,
    area: f32,
    cut: F2,
    color: F4,
    segments: []const [4]f32,

    pub fn init(quad: *const Quad, tables: *const Tables, segments: []const [4]f32, row: *const [16]f32, unit: f32, comptime roundEven: fn (f32) f32) ?Glyph {
        const a = &quad[0];
        // The player limits a glyph to 2048 segments. Check before converting
        // or slicing, including on an input with NaNs or infinities.
        if (!(a[10] >= 0 and a[10] < 1 << 24 and a[11] >= 1 and a[11] <= 2048)) return null;
        const start: usize = @intFromFloat(a[10]);
        const end = start + @as(usize, @intFromFloat(a[11]));
        if (end > segments.len) return null;

        const m = @as(F4, row[0..4].*) * @as(F4, @splat(unit));
        var pen = apply(m, pair(a[2..4])) + F2{ roundEven(row[4] * unit), roundEven(row[5] * unit) };
        if (@max(@abs(m[1]), @abs(m[2])) <= @max(@abs(m[0]), @abs(m[3])) / 65536.0) {
            const grid = tables.mode[0];
            const steps: f32 = if (grid == 1) 8 else 4;
            pen[0] = roundEven(pen[0] * steps) / steps + 0.5;
            pen[1] = if (grid == 1 or grid == 2) roundEven(pen[1]) else roundEven(pen[1] * 4.0) / 4.0;
        }

        const rgba = @as(F4, a[14..18].*) * @as(F4, row[8..12].*) + @as(F4, row[12..16].*);
        const shown = @min(@as(F4, @splat(1)), @max(@as(F4, @splat(0)), rgba));
        const rgb = @floor(shown * @as(F4, @splat(255)) + @as(F4, @splat(0.5)));
        const light = rgb[0] * 30 + rgb[1] * 59 + rgb[2] * 11 > 20000;
        const cut = tables.cutoffs(if (light) a[4] else a[5], a[13] * @sqrt(@abs(det(m)))) orelse return null;
        const to_pixel = m * @as(F4, @splat(a[12]));
        const d = det(to_pixel);
        // As in the shader, multiply the matrix by a single reciprocal.
        // Four divisions round differently. At an outline's corner that
        // can pick the other edge, with a different stretch along it.
        const inverse: F4 = if (d == 0) @splat(0) else F4{ to_pixel[3], -to_pixel[1], -to_pixel[2], to_pixel[0] } * @as(F4, @splat(1.0 / d));
        const margin = @max(@abs(cut[0]), @abs(cut[1])) + 1;
        const reach = F2{ length(.{ inverse[0], inverse[2] }), length(.{ inverse[1], inverse[3] }) } * @as(F2, @splat(margin));
        var corners: [4]F2 = undefined;
        for (quad, &corners) |*v, *p| {
            p.* = pen + apply(to_pixel, pair(v[6..8]) + pair(v[8..10]) * reach);
        }

        return .{
            .corners = corners,
            .pen = pen,
            .inverse = inverse,
            .to_pixel = to_pixel,
            .area = @abs(d),
            .cut = cut,
            // Premultiplied and in the rasterizer's byte order.
            .color = .{ shown[2] * shown[3], shown[1] * shown[3], shown[0] * shown[3], shown[3] },
            .segments = segments[start..end],
        };
    }

    /// The signed distance across the nearest edge, stretched by the transform
    /// along its normal. A mask counts a sample only where this is positive
    /// coverage, regardless of the alpha of the ink.
    pub fn coverage(glyph: *const Glyph, centre: F2) f32 {
        const g = apply(glyph.inverse, centre - glyph.pen);
        var nearest: f32 = 3.4e38;
        var along = F2{ 1, 0 };
        var inside = false;
        for (glyph.segments) |*s| {
            const a = pair(s[0..2]);
            const e = pair(s[2..4]) - a;
            const w = g - a;
            const t = @min(@max(dot(w, e) / @max(dot(e, e), 1e-20), 0), 1);
            const off = w - e * @as(F2, @splat(t));
            const dist = dot(off, off);
            if (dist < nearest) {
                nearest = dist;
                along = e;
            }
            if ((a[1] > g[1]) != (s[3] > g[1]) and a[0] + w[1] * e[0] / e[1] > g[0]) inside = !inside;
        }

        const stretch = length(apply(glyph.to_pixel, along));
        const distance = if (stretch > 0) @sqrt(nearest) * glyph.area * length(along) / stretch else 0;
        const d = if (inside) distance else -distance;
        const cut = glyph.cut;
        if (cut[0] <= cut[1]) return if (d >= cut[0]) 1 else 0;
        return @min(@max((d - cut[1]) / (cut[0] - cut[1]), 0), 1);
    }
};
