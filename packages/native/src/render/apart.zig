//! Which contours of a fill have nothing to do with each other: those whose boxes do not touch,
//! which either rule fills as it fills each alone. libtess2 keeps the active edges of them all in
//! one sorted list, so that a thousand circles of one fill, as a script draws stars or dots after
//! one beginFill, take it seconds together and a few milliseconds one by one.
const std = @import("std");

/// Pairs of boxes looked at, a contour, before giving up on a fill as not worth telling apart:
/// contours stacked along both axes are not what this looks for, and must not cost it the square
/// of their number.
const pairs_per_contour = 256;

/// The contours of a fill in groups: `order` holds their numbers, those of a group side by side
/// and in the order they came, the groups in the order of their firsts; `ends` where in `order`
/// each group ends.
pub const Groups = struct {
    order: []const u32,
    ends: []const u32,
};

const Box = struct { x0: f64, y0: f64, x1: f64, y1: f64 };

/// The groups of the contours of `coords`, each contour ending at its point in `ends`, whose
/// boxes touch, straight or through others': null where all are one, where telling is too much,
/// or where the scratch does not fit in `allocator`. The caller releases the allocations, the
/// scratch left beside the groups too.
pub fn groups(allocator: std.mem.Allocator, coords: []const f64, ends: []const u32) ?Groups {
    return find(allocator, coords, ends) catch null;
}

fn find(allocator: std.mem.Allocator, coords: []const f64, ends: []const u32) !?Groups {
    const n = ends.len;
    if (n < 2) {
        return null;
    }

    const boxes = try allocator.alloc(Box, n);
    var all: Box = .{ .x0 = std.math.inf(f64), .y0 = std.math.inf(f64), .x1 = -std.math.inf(f64), .y1 = -std.math.inf(f64) };
    var start: usize = 0;
    for (boxes, ends) |*box, end| {
        box.* = boxOf(coords[start * 2 .. end * 2]);
        all = .{ .x0 = @min(all.x0, box.x0), .y0 = @min(all.y0, box.y0), .x1 = @max(all.x1, box.x1), .y1 = @max(all.y1, box.y1) };
        start = end;
    }

    // One around all the others, as a glyph's outline is around its holes.
    for (boxes) |box| {
        if (box.x0 == all.x0 and box.y0 == all.y0 and box.x1 == all.x1 and box.y1 == all.y1) {
            return null;
        }
    }

    // Looked through along the longer way of them all, which they lie along if either.
    if (all.y1 - all.y0 > all.x1 - all.x0) {
        for (boxes) |*box| {
            box.* = .{ .x0 = box.y0, .y0 = box.x0, .x1 = box.y1, .y1 = box.x1 };
        }
    }

    const parents = try allocator.alloc(u32, n);
    const sorted = try allocator.alloc(u32, n);
    for (parents, sorted, 0..) |*parent, *at, i| {
        parent.* = @intCast(i);
        at.* = @intCast(i);
    }

    std.sort.heap(u32, sorted, @as([]const Box, boxes), byStart);

    // Those still open along the way, in the front of `sorted`, whose own places are done with.
    var open: usize = 0;
    var left = n;
    var pairs: usize = 0;
    for (0..n) |k| {
        const i = sorted[k];
        const box = boxes[i];
        var kept: usize = 0;
        pairs += open;
        if (pairs > n * pairs_per_contour) {
            return null;
        }

        for (0..open) |o| {
            const j = sorted[o];
            const other = boxes[j];
            if (other.x1 < box.x0) {
                continue;
            }

            sorted[kept] = j;
            kept += 1;
            if (box.y0 <= other.y1 and other.y0 <= box.y1) {
                const one = root(parents, i);
                const two = root(parents, j);
                if (one != two) {
                    // The first of a group is its root.
                    parents[@max(one, two)] = @min(one, two);
                    left -= 1;
                }
            }
        }

        sorted[kept] = i;
        open = kept + 1;
    }

    if (left == 1) {
        return null;
    }

    // Counted, then each put after those of its group before it.
    const group_ends = try allocator.alloc(u32, left);
    const numbers = sorted;
    var count: u32 = 0;
    @memset(group_ends, 0);
    for (0..n) |i| {
        const at = root(parents, @intCast(i));
        if (at == i) {
            numbers[i] = count;
            count += 1;
        } else {
            numbers[i] = numbers[at];
        }

        group_ends[numbers[i]] += 1;
    }

    var total: u32 = 0;
    for (group_ends) |*end| {
        const size = end.*;
        end.* = total;
        total += size;
    }

    const order = try allocator.alloc(u32, n);
    for (0..n) |i| {
        const end = &group_ends[numbers[i]];
        order[end.*] = @intCast(i);
        end.* += 1;
    }

    return .{ .order = order, .ends = group_ends };
}

fn boxOf(points: []const f64) Box {
    var box: Box = .{ .x0 = std.math.inf(f64), .y0 = std.math.inf(f64), .x1 = -std.math.inf(f64), .y1 = -std.math.inf(f64) };
    var i: usize = 0;
    // Comparisons rather than @min and @max, which wasm's NaN rules make slower, as the
    // coordinates are finite.
    while (i < points.len) : (i += 2) {
        const x = points[i];
        const y = points[i + 1];
        if (x < box.x0) box.x0 = x;
        if (x > box.x1) box.x1 = x;
        if (y < box.y0) box.y0 = y;
        if (y > box.y1) box.y1 = y;
    }

    return box;
}

fn byStart(boxes: []const Box, a: u32, b: u32) bool {
    return boxes[a].x0 < boxes[b].x0;
}

fn root(parents: []u32, i: u32) u32 {
    var at = i;
    while (parents[at] != at) {
        parents[at] = parents[parents[at]];
        at = parents[at];
    }

    return at;
}

fn square(x: f64, y: f64, side: f64) [8]f64 {
    return .{ x, y, x + side, y, x + side, y + side, x, y + side };
}

fn expectGroups(comptime n: usize, squares: [n][8]f64, order: []const u32, group_ends: []const u32) !void {
    var scratch = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer scratch.deinit();
    var ends: [n]u32 = undefined;
    for (&ends, 0..) |*end, i| {
        end.* = @intCast(i * 4 + 4);
    }

    const coords: [n * 8]f64 = @bitCast(squares);
    const found = groups(scratch.allocator(), &coords, &ends).?;
    try std.testing.expectEqualSlices(u32, order, found.order);
    try std.testing.expectEqualSlices(u32, group_ends, found.ends);
}

test "contours whose boxes touch are one group, through others too, the groups in their firsts' order" {
    try expectGroups(3, .{ square(20, 0, 5), square(0, 0, 5), square(10, 0, 5) }, &.{ 0, 1, 2 }, &.{ 1, 2, 3 });
    // The second and the fourth touch along a side, the first and the last through the third.
    try expectGroups(5, .{ square(0, 0, 10), square(100, 0, 10), square(8, 8, 10), square(110, 5, 10), square(17, 0, 9) }, &.{ 0, 2, 4, 1, 3 }, &.{ 3, 5 });
    // Taller than wide, where they are looked through downwards.
    try expectGroups(4, .{ square(0, 300, 10), square(0, 0, 10), square(5, 305, 10), square(3, 200, 10) }, &.{ 0, 2, 1, 3 }, &.{ 2, 3, 4 });
}

test "contours all touching, one contour, and too many stacked are told no groups of" {
    var scratch = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer scratch.deinit();
    const allocator = scratch.allocator();
    const ring: [2][8]f64 = .{ square(0, 0, 10), square(2, 2, 3) };
    const coords: [16]f64 = @bitCast(ring);
    const stairs: [3][8]f64 = .{ square(0, 0, 10), square(20, 20, 10), square(10, 10, 10) };
    const steps: [24]f64 = @bitCast(stairs);
    try std.testing.expectEqual(null, groups(allocator, &coords, &.{ 4, 8 }));
    try std.testing.expectEqual(null, groups(allocator, &steps, &.{ 4, 8, 12 }));
    try std.testing.expectEqual(null, groups(allocator, coords[0..8], &.{4}));
    try std.testing.expectEqual(null, groups(std.testing.failing_allocator, &coords, &.{ 4, 8 }));

    // Two heaps far apart, each of a thousand and more within one another.
    const n = 4 * pairs_per_contour + 8;
    const heaps = try allocator.alloc(f64, n * 8);
    const ends = try allocator.alloc(u32, n);
    for (ends, 0..) |*end, i| {
        end.* = @intCast(i * 4 + 4);
        const far: f64 = if (i % 2 == 0) 0 else 1000;
        const corners = square(far, 0, @floatFromInt(i + 1));
        @memcpy(heaps[i * 8 ..][0..8], &corners);
    }

    try std.testing.expectEqual(null, groups(allocator, heaps, ends));
}
