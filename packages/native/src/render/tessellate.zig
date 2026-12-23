// libtess2 for wasm32-freestanding, with the curves of a layer's fills
// flattened first (flatten.zig), contours apart from each other filled one by
// one (apart.zig), lyon (lyon.zig) for the fills of densely crossing contours
// libtess2 is slow at (crossings.zig), and the band filler (bands.zig) for
// what either refuses or fails at. The host resets the module's bounded bump
// arena (arena.zig) before each call, a fill (run) or a layer's fills (layer), and copies the
// resulting geometry into owned buffers.
// The vendored C uses its allocator callbacks; libc allocation and longjmp
// are provided here so no C wrapper or libc is needed.
const std = @import("std");
const c = @import("c");
const flatten = @import("flatten.zig");
const apart = @import("apart.zig");
const arena = @import("arena.zig");
const bands = @import("bands.zig");
const earclip = @import("earclip.zig");
const monotone = @import("monotone.zig");
const crossings = @import("crossings.zig");
const lyon = @import("lyon.zig");
const validate = @import("validate.zig");

extern "env" fn failure(code: c_int) noreturn;

/// A fill's positions, two a vertex, and triangles, three indices each.
pub const Output = struct {
    positions: []const f64,
    indices: []const c.TESSindex,
};

/// The last fill's output, libtess2's, lyon's or the band filler's, in the arena.
var out: ?Output = null;
/// The arena's generation `out` was made in: another's reset leaves it none.
var made_in: u32 = 0;
/// Off once libtess2 has unwound an instance through `failure`, or lyon has
/// trapped: the host then fills the call again in a new instance by the
/// bands alone.
var libtess = true;

/// What filled the last fill, for tests (filledBy): none, a fan, the
/// monotone cut, ear clipping, libtess2, lyon sweeping along y, the bands,
/// lyon sweeping along x once its sweep along y failed the check, or each
/// group of its contours apart from the others on its own (apart.zig).
const Filler = enum(u32) { none, fan, monotone, earclip, libtess2, lyon, bands, lyon_x, apart };
var filler: Filler = .none;

export fn filledBy() u32 {
    return @backingInt(filler);
}

/// For tests: what the next lyon fill does in place of filling. 0 fills; a negative status is
/// returned as lyon's own; 1 traps, as a panic in lyon does; 2 fills, and its triangles are
/// taken as having failed the check, both ways; 3 takes the sweep along y as having failed the
/// check and the sweep along x as failing outright (-1). It applies once.
var lyon_fault: i32 = 0;

export fn lyonFault(fault: i32) void {
    lyon_fault = fault;
}

/// For tests: validate.zig's verdict on `index_count` indices at `triangles` into `vertex_count`
/// positions at `at` as the fill of the contours at `coords`: 0 right, 1 wrong, 2 out of
/// memory, -2 for arguments that disagree.
export fn checkFill(coords: [*]const f64, count: usize, ends: [*]const u32, contours: usize, nonzero: i32, at: [*]const f64, vertex_count: usize, triangles: [*]const i32, index_count: usize) i32 {
    if (!valid(coords[0 .. count * 2], ends[0..contours], nonzero) or index_count % 3 != 0) {
        return -2;
    }

    for (triangles[0..index_count]) |index| {
        if (index < 0 or @as(usize, @intCast(index)) >= vertex_count) {
            return -2;
        }
    }

    return switch (validate.covers(arena.allocator, coords[0 .. count * 2], ends[0..contours], nonzero == 1, at[0 .. vertex_count * 2], triangles[0..index_count])) {
        .right => 0,
        .wrong => 1,
        .no_memory => 2,
    };
}

/// lyon's fill, checked (validate.zig): its status, -3 where the check found no memory for its
/// scratch, as lyon's own buffers report, or -4 where its triangles failed the check every way.
/// Contours that come within thousandths of a pixel of each other can come out wrong one way and
/// right the other, and a try costs a tenth of what libtess2 takes over them: so where lyon's
/// sweep along y, its default and the quicker on decks, fails the check, it sweeps again along x.
/// Snapping the points to whole twips as a third and fourth try rescued none of the decks these
/// two lost. Out of memory for
/// the check is lyon's own: libtess2, in the same nearly full arena, would run out too and unwind
/// the instance, where the bands fail cleanly and the host fills the call again alone.
fn lyonChecked(coords: []const f64, ends: []const u32, nonzero: bool) union(enum) { output: struct { fill: lyon.Output, horizontal: bool }, status: i32 } {
    const fault = lyon_fault;
    lyon_fault = 0;
    if (fault < 0) {
        return .{ .status = fault };
    }

    if (fault == 1) {
        @trap();
    }

    const mark = arena.top;
    for ([_]i32{ 0, lyon.horizontal }) |flags| {
        arena.top = mark;
        const filled: @TypeOf(lyon.fill(coords, ends, nonzero, flags)) = if (fault == 3 and flags != 0) .{ .status = -1 } else lyon.fill(coords, ends, nonzero, flags);
        switch (filled) {
            .output => |result| {
                const verdict = if (fault == 2 or fault == 3) .wrong else validate.covers(arena.allocator, coords, ends, nonzero, result.positions, result.indices);
                switch (verdict) {
                    .right => return .{ .output = .{ .fill = result, .horizontal = flags != 0 } },
                    .wrong => {},
                    .no_memory => return .{ .status = -3 },
                }
            },
            // Once the sweep along y has failed the check, the fill is one lyon gets wrong: should
            // the sweep along x fail outright (-1), libtess2 fills it, as where both fail the
            // check, rather than the bands, which give up on such fills.
            .status => |status| return .{ .status = if (flags != 0 and status == -1) -4 else status },
        }
    }

    return .{ .status = -4 };
}

export fn reset() void {
    arena.reset();
    out = null;
}

export fn bandsOnly(on: i32) void {
    libtess = on == 0;
}

/// The last fill's output, if no reset has let its memory go since.
pub fn current() ?Output {
    return if (made_in == arena.generation) out else null;
}

/// The last fill's output let go of, its memory the caller's to reuse.
pub fn clear() void {
    out = null;
}

fn get(_: ?*anyopaque, n: c_uint) callconv(.c) ?*anyopaque {
    return arena.malloc(n);
}

fn grow(_: ?*anyopaque, p: ?*anyopaque, n: c_uint) callconv(.c) ?*anyopaque {
    return arena.realloc(p, n);
}

fn drop(_: ?*anyopaque, _: ?*anyopaque) callconv(.c) void {}

// The host catches this exception and discards the instance. It must never
// resume an arena whose C stack was unwound without real setjmp support.
export fn longjmp(_: ?*anyopaque, code: c_int) noreturn {
    failure(code);
}

/// What one fill may hold: more is rejected, as too slow to tessellate in a frame.
const most_contours = 100000;
const most_points = 1000000;

/// Whether a fill's input can be filled: `coords` holds the points `ends`
/// closes contours at, every contour has three points or more, and every
/// coordinate is finite.
fn valid(coords: []const f64, ends: []const u32, nonzero: i32) bool {
    if (ends.len > most_contours or coords.len > most_points * 2 or nonzero < 0 or nonzero > 1) {
        return false;
    }

    for (coords) |value| {
        if (!std.math.isFinite(value)) {
            return false;
        }
    }

    var at: usize = 0;
    for (ends) |end| {
        if (end < at or end > coords.len / 2 or end - at < 3) {
            return false;
        }

        at = end;
    }

    return at == coords.len / 2;
}

/// Tessellates a valid fill into `out`: 0, or -1 where neither libtess2 nor
/// the bands could fill it in the memory left.
fn tessellate(coords: []const f64, ends: []const u32, nonzero: bool) i32 {
    if (libtess and ends.len > 1) {
        const mark = arena.top;
        if (eachApart(coords, ends, nonzero)) |result| {
            out = result;
            filler = .apart;
            return 0;
        }

        arena.top = mark;
    }

    return together(coords, ends, nonzero, .fan);
}

/// `coords` filled a group of contours apart from the others at a time, their triangles one after
/// another: null where they are one group, or one of them could not be filled.
fn eachApart(coords: []const f64, ends: []const u32, nonzero: bool) ?Output {
    const allocator = arena.allocator;
    const groups = apart.groups(allocator, coords, ends) orelse return null;
    const own = allocator.alloc(f64, coords.len) catch return null;
    const own_ends = allocator.alloc(u32, ends.len) catch return null;
    const kept = allocator.alloc(Kept, groups.ends.len) catch return null;
    var vertex_total: usize = 0;
    var index_total: usize = 0;
    var at: usize = 0;
    for (kept, groups.ends) |*chunk, group_end| {
        // Its contours side by side, their ends counted from its first's start.
        var points: usize = 0;
        const from = at;
        while (at < group_end) : (at += 1) {
            const contour = groups.order[at];
            const start = if (contour == 0) 0 else ends[contour - 1];
            const contour_points = coords[start * 2 .. ends[contour] * 2];
            @memcpy(own[points * 2 ..][0..contour_points.len], contour_points);
            points += ends[contour] - start;
            own_ends[at] = @intCast(points);
        }

        const mark = arena.top;
        if (together(own[0 .. points * 2], own_ends[from..group_end], nonzero, .strip) != 0) {
            return null;
        }

        chunk.* = keep(out orelse return null, mark) orelse return null;
        vertex_total += chunk.vertices;
        index_total += chunk.indices;
    }

    const positions = allocator.alloc(f64, vertex_total * 2) catch return null;
    const triangles = allocator.alloc(c.TESSindex, index_total) catch return null;
    var vertex: usize = 0;
    var index: usize = 0;
    for (kept) |chunk| {
        const result = chunk.output();
        @memcpy(positions[vertex * 2 ..][0..result.positions.len], result.positions);
        for (triangles[index..][0..result.indices.len], result.indices) |*to, local| {
            to.* = local + @as(c.TESSindex, @intCast(vertex));
        }

        vertex += chunk.vertices;
        index += chunk.indices;
    }

    return .{ .positions = positions, .indices = triangles };
}

/// An output kept in the arena past the scratch it was made in: its positions, then its indices.
const Kept = struct {
    at: usize,
    vertices: u32,
    indices: u32,

    fn output(chunk: Kept) Output {
        const positions = @as([*]const f64, @ptrFromInt(chunk.at))[0 .. chunk.vertices * 2];
        const indices_at = chunk.at + positions.len * @sizeOf(f64);
        return .{ .positions = positions, .indices = @as([*]const c.TESSindex, @ptrFromInt(indices_at))[0..chunk.indices] };
    }
};

/// `result` copied past the scratch and then down over it, to `mark`, which the arena goes on
/// after: null, with `result` as it was, where the copy does not fit.
fn keep(result: Output, mark: usize) ?Kept {
    const position_bytes = result.positions.len * @sizeOf(f64);
    const bytes = position_bytes + result.indices.len * @sizeOf(c.TESSindex);
    const staged = arena.alloc(bytes);
    if (staged == 0) {
        return null;
    }

    const to: [*]u8 = @ptrFromInt(staged);
    @memcpy(to[0..position_bytes], std.mem.sliceAsBytes(result.positions));
    @memcpy(to[position_bytes..bytes], std.mem.sliceAsBytes(result.indices));
    const at = std.mem.alignForward(usize, mark, 16);
    @memmove(@as([*]u8, @ptrFromInt(at))[0..bytes], to[0..bytes]);
    arena.top = at + bytes;
    return .{ .at = at, .vertices = @intCast(result.positions.len / 2), .indices = @intCast(result.indices.len) };
}

/// How a convex contour is cut: a fan from its first point, or a strip across it.
const Cut = enum { fan, strip };

/// tessellate's fill of contours all together.
fn together(coords: []const f64, ends: []const u32, nonzero: bool, cut: Cut) i32 {
    out = null;
    filler = .none;
    made_in = arena.generation;
    const mark = arena.top;
    const in_range = inRange(coords);
    // One convex contour, a triangle above all, as a drawing redrawn every frame draws thousands:
    // a fan, which either rule fills alike, and no sweep. Within libtess2's range alone, where its
    // turns' cross products are finite: past it they may overflow and pass a concave contour.
    if (libtess and ends.len == 1 and in_range) {
        if (convex(coords, cut)) |result| {
            out = result;
            filler = .fan;
            return 0;
        }

        // One that goes once along an axis and back, a crescent of two curves, is known simple in a
        // pass: a thin one is cut in another, and ear clipping looks at no pair of a wide one's edges.
        arena.top = mark;
        const found = monotone.fill(arena.allocator, coords);
        if (found == .triangles) {
            out = .{ .positions = coords, .indices = found.triangles };
            filler = .monotone;
            return 0;
        }

        arena.top = mark;
        if (earclip.fill(arena.allocator, coords, found == .simple)) |triangles| {
            out = .{ .positions = coords, .indices = triangles };
            filler = .earclip;
            return 0;
        }

        arena.top = mark;
    }

    // Many contours that cross each other densely, which libtess2 takes seconds over: lyon, its
    // triangles checked; the bands where it fails; libtess2 where it refuses the coordinates as
    // past its range, or its triangles fail the check, which the bands cannot fill in good time
    // (they give up on such decks after a tenth of a second or more). A trap in lyon is the
    // host's, as one in libtess2 is.
    var dense = false;
    if (libtess and in_range) {
        dense = crossings.dense(arena.allocator, coords, ends);
        arena.top = mark;
    }

    if (dense) {
        switch (lyonChecked(coords, ends, nonzero)) {
            .output => |result| {
                out = .{ .positions = result.fill.positions, .indices = result.fill.indices };
                filler = if (result.horizontal) .lyon_x else .lyon;
                return 0;
            },
            .status => |status| {
                arena.top = mark;
                dense = status != lyon.refused and status != -4;
            },
        }
    }

    if (!dense and libtess and in_range) {
        if (libtess2(coords, ends, nonzero)) |result| {
            out = result;
            filler = .libtess2;
            return 0;
        }

        arena.top = mark;
    }

    // What libtess2 refused, failed at or gave unfit to draw, or the coordinates past its range.
    const result = bands.fill(arena.allocator, coords, ends, nonzero) orelse {
        arena.top = mark;
        return -1;
    };
    out = .{ .positions = result.positions, .indices = result.indices };
    filler = .bands;
    return 0;
}

/// `coords`, one contour, cut as `cut` says, its positions those given:
/// null where the contour is not convex, as where it turns both ways, or
/// turns one way but winds round more than once, which its edges' going
/// back and forth along an axis more than twice shows; or where memory
/// runs out.
fn convex(coords: []const f64, cut: Cut) ?Output {
    const n = coords.len / 2;
    if (n < 3) {
        return null;
    }

    var left = false;
    var right = false;
    var x_turns: u32 = 0;
    var y_turns: u32 = 0;
    // The edge before, and the last ways along x and along y, that moved at all.
    var ex: f64 = 0;
    var ey: f64 = 0;
    var sx: f64 = 0;
    var sy: f64 = 0;

    // Round twice, counting on the second: each turn and change of way of the closed contour once.
    for (0..2 * n) |i| {
        const a = i % n;
        const b = (a + 1) % n;
        const dx = coords[b * 2] - coords[a * 2];
        const dy = coords[b * 2 + 1] - coords[a * 2 + 1];
        if (dx == 0 and dy == 0) {
            continue;
        }

        if (i >= n) {
            const cross = ex * dy - ey * dx;
            // A turn not known, its product overflowing, is no convex one.
            if (!std.math.isFinite(cross)) {
                return null;
            }

            if (cross > 0) left = true;
            if (cross < 0) right = true;
            if (dx != 0 and sx != 0 and (dx > 0) != (sx > 0)) x_turns += 1;
            if (dy != 0 and sy != 0 and (dy > 0) != (sy > 0)) y_turns += 1;
        }

        ex = dx;
        ey = dy;
        if (dx != 0) sx = dx;
        if (dy != 0) sy = dy;
    }

    if (left and right) {
        return null;
    }

    if (x_turns > 2 or y_turns > 2) {
        return null;
    }

    const triangles = arena.allocator.alloc(c.TESSindex, (n - 2) * 3) catch return null;
    switch (cut) {
        .fan => for (0..n - 2) |k| {
            triangles[k * 3] = 0;
            triangles[k * 3 + 1] = @intCast(k + 1);
            triangles[k * 3 + 2] = @intCast(k + 2);
        },
        .strip => strip(coords, triangles),
    }

    return .{ .positions = coords, .indices = triangles };
}

/// A convex contour's triangles from its leftmost point on, each time to the nearer next point of
/// its two sides, wound as the contour is: steep cuts, as libtess2's are, where a fan's go every
/// way. The CPU's rasterizer shades four rows of a gradient or a bitmap at a time, as far as the
/// longest goes, which differ most beside a shallow cut, and it copies rows of a gradient along an
/// axis in triangles with sides along the axes alone.
fn strip(coords: []const f64, triangles: []c.TESSindex) void {
    const n = coords.len / 2;
    var leftmost: usize = 0;
    for (1..n) |i| {
        if (coords[i * 2] < coords[leftmost * 2]) {
            leftmost = i;
        }
    }

    // Its sides, one going on from the leftmost point and one back from it.
    var on = leftmost;
    var back = leftmost;
    for (0..n - 1) |k| {
        const next = if (on + 1 == n) 0 else on + 1;
        const before = if (back == 0) n - 1 else back - 1;
        const goes_on = coords[next * 2] <= coords[before * 2];
        const added = if (goes_on) next else before;
        if (k > 0) {
            const corners: [3]usize = if (goes_on) .{ back, on, added } else .{ added, back, on };
            for (triangles[(k - 1) * 3 ..][0..3], corners) |*to, corner| {
                to.* = @intCast(corner);
            }
        }

        if (goes_on) {
            on = added;
        } else {
            back = added;
        }
    }
}

fn inRange(coords: []const f64) bool {
    for (coords) |value| {
        if (value < c.TESS_MIN_VALID_INPUT_VALUE or value > c.TESS_MAX_VALID_INPUT_VALUE) {
            return false;
        }
    }

    return true;
}

/// libtess2's fill of `coords`, in its memory: null where it fails, or its
/// output is not fit to draw (a coordinate not finite or an index past the
/// vertices).
fn libtess2(coords: []const f64, ends: []const u32, nonzero: bool) ?Output {
    var allocator = std.mem.zeroes(c.TESSalloc);
    allocator.memalloc = get;
    allocator.memrealloc = grow;
    allocator.memfree = drop;
    // A small intersection reserve; denser crossings can still grow the queue.
    allocator.extraVertices = @intCast(coords.len / 8 + 16);
    const t = c.tessNewTess(&allocator) orelse return null;

    var at: usize = 0;
    for (ends) |end| {
        c.tessAddContour(t, 2, coords.ptr + at * 2, @sizeOf(f64) * 2, @intCast(end - at));
        at = end;
    }

    const normal = [_]f64{ 0, 0, 1 };
    const rule = if (nonzero) c.TESS_WINDING_NONZERO else c.TESS_WINDING_ODD;
    if (c.tessTesselate(t, rule, c.TESS_POLYGONS, 3, 2, &normal) == 0) {
        return null;
    }

    const vertex_count: usize = @intCast(c.tessGetVertexCount(t));
    const triangle_count: usize = @intCast(c.tessGetElementCount(t));
    const result: Output = .{
        .positions = c.tessGetVertices(t)[0 .. vertex_count * 2],
        .indices = c.tessGetElements(t)[0 .. triangle_count * 3],
    };
    for (result.positions) |value| {
        if (!std.math.isFinite(value)) {
            return null;
        }
    }

    for (result.indices) |index| {
        if (index < 0 or @as(usize, @intCast(index)) >= vertex_count) {
            return null;
        }
    }

    return result;
}

export fn run(coords: [*]const f64, count: usize, ends: [*]const u32, contours: usize, nonzero: i32) i32 {
    if (contours > most_contours or count > most_points) {
        out = null;
        return -2;
    }

    return fill(coords[0 .. count * 2], ends[0..contours], nonzero);
}

/// run's checks and tessellation of `coords`, each contour ending at its
/// point in `ends`: run's status, its output in `out`.
pub fn fill(coords: []const f64, ends: []const u32, nonzero: i32) i32 {
    out = null;
    filler = .none;
    if (!valid(coords, ends, nonzero)) {
        return -2;
    }

    return tessellate(coords, ends, nonzero == 1);
}

export fn vertices() usize {
    return if (current()) |value| @intFromPtr(value.positions.ptr) else 0;
}

export fn indices() usize {
    return if (current()) |value| @intFromPtr(value.indices.ptr) else 0;
}

export fn vertexCount() u32 {
    return if (current()) |value| @intCast(value.positions.len / 2) else 0;
}

export fn triangleCount() u32 {
    return if (current()) |value| @intCast(value.indices.len / 3) else 0;
}

/// A layer's output (layer), followed in memory by a Range for each fill.
const Layer = extern struct {
    /// The fills' positions, x then y, one fill after another.
    positions: u32,
    /// Their triangles, each index counted from the layer's first vertex.
    indices: u32,
    vertex_count: u32,
    index_count: u32,
    /// 2 through 65,536 vertices, else 4: the host's rule for a fill's indices.
    index_size: u32,
};

/// Where a fill's output lies in its layer's.
const Range = extern struct {
    /// run's: 0, -1 where it ran out of memory, which may be the layer's
    /// and is worth trying alone, or -2 where the input was rejected.
    status: i32,
    vertex_start: u32,
    vertex_count: u32,
    index_start: u32,
    index_count: u32,
};

/// A fill's contours, `commands[from..]` up to each of `ends`, flattened
/// (flatten.zig) into the arena and tessellated into `out`: run's status,
/// with `out` left null for a fill of no polygon. Its scratch is the
/// caller's to let go.
fn flattened(commands: []const f64, from: usize, ends: []const u32, rule: u8) i32 {
    if (ends.len > most_contours) {
        return -2;
    }

    var most: usize = 0;
    var start = from;
    for (ends) |end| {
        most += flatten.bound(commands[start..end]) orelse return -2;
        if (most > most_points) {
            return -2;
        }

        start = end;
    }

    const points_at = arena.alloc(most * 2 * @sizeOf(f64));
    const kept_at = arena.alloc(ends.len * @sizeOf(u32));
    if (points_at == 0 or kept_at == 0) {
        return -1;
    }

    const points = @as([*]f64, @ptrFromInt(points_at))[0 .. most * 2];
    const kept = @as([*]u32, @ptrFromInt(kept_at))[0..ends.len];
    var written: usize = 0;
    var contours: usize = 0;
    start = from;
    for (ends) |end| {
        const added = flatten.polygon(commands[start..end], points[written * 2 ..]);
        start = end;
        // Fewer than three points enclose nothing.
        if (added >= 3) {
            written += added;
            kept[contours] = @intCast(written);
            contours += 1;
        }
    }

    const coords = points[0 .. written * 2];
    if (!valid(coords, kept[0..contours], rule)) {
        return -2;
    }

    if (contours == 0) {
        return 0;
    }

    return tessellate(coords, kept[0..contours], rule == 1);
}

/// Tessellates every fill of a layer in one call, as run would each
/// alone once flatten.zig has flattened its contours: `count` fills, the
/// contours of fill i ending at `ends[fills[i - 1]..fills[i]]`, each end
/// counted in f64s from the start of `commands`, where each contour's path
/// commands follow the last's, and its rule in `rules[i]`. Each fill's
/// scratch goes once its output is kept. Returns the Layer's address, or 0
/// where the arguments disagree or the layer's own output does not fit, for
/// the host to try each fill alone.
export fn layer(commands: [*]const f64, length: usize, ends: [*]const u32, contours: usize, fills: [*]const u32, rules: [*]const u8, count: usize) usize {
    out = null;
    const head = arena.alloc(@sizeOf(Layer) + count * @sizeOf(Range));
    const kept = arena.alloc(count * @sizeOf(Kept));
    if (head == 0 or kept == 0) {
        return 0;
    }

    const ranges = @as([*]Range, @ptrFromInt(head + @sizeOf(Layer)))[0..count];
    const chunks = @as([*]Kept, @ptrFromInt(kept))[0..count];
    var command: usize = 0;
    var contour: usize = 0;
    var vertex_total: u64 = 0;
    var index_total: u64 = 0;
    for (ranges, chunks, 0..) |*range, *chunk, i| {
        const last = fills[i];
        if (last < contour or last > contours) {
            return 0;
        }

        const own = ends[contour..last];
        contour = last;
        const from = command;
        for (own) |end| {
            if (end < command or end > length) {
                return 0;
            }

            command = end;
        }

        range.* = .{ .status = 0, .vertex_start = 0, .vertex_count = 0, .index_start = 0, .index_count = 0 };
        chunk.* = .{ .at = 0, .vertices = 0, .indices = 0 };
        const mark = arena.top;
        range.status = flattened(commands[0..length], from, own, rules[i]);
        const result = out orelse {
            arena.top = mark;
            continue;
        };
        if (range.status != 0) {
            arena.top = mark;
            out = null;
            continue;
        }

        chunk.* = keep(result, mark) orelse {
            range.status = -1;
            arena.top = mark;
            out = null;
            continue;
        };
        out = null;

        range.vertex_start = @intCast(vertex_total);
        range.vertex_count = chunk.vertices;
        range.index_start = @intCast(index_total);
        range.index_count = chunk.indices;
        vertex_total += range.vertex_count;
        index_total += range.index_count;
    }

    if (command != length or contour != contours or vertex_total > std.math.maxInt(u32)) {
        return 0;
    }

    const index_size: usize = if (vertex_total <= 0x10000) 2 else 4;
    const positions = arena.alloc(@intCast(vertex_total * 2 * @sizeOf(f64)));
    const indices_at = arena.alloc(@intCast(index_total * index_size));
    if (positions == 0 or indices_at == 0) {
        return 0;
    }

    const all_positions = @as([*]f64, @ptrFromInt(positions));
    for (ranges, chunks) |range, chunk| {
        if (chunk.at == 0) {
            continue;
        }

        const result = chunk.output();
        const local = result.indices;
        @memcpy(all_positions[range.vertex_start * 2 ..][0..result.positions.len], result.positions);
        if (index_size == 2) {
            gather(u16, @as([*]u16, @ptrFromInt(indices_at))[range.index_start..][0..local.len], local, range.vertex_start);
        } else {
            gather(u32, @as([*]u32, @ptrFromInt(indices_at))[range.index_start..][0..local.len], local, range.vertex_start);
        }
    }

    const header: *Layer = @ptrFromInt(head);
    header.* = .{
        .positions = @intCast(positions),
        .indices = @intCast(indices_at),
        .vertex_count = @intCast(vertex_total),
        .index_count = @intCast(index_total),
        .index_size = @intCast(index_size),
    };
    return head;
}

/// A fill's indices, checked in range by tessellate, counted from the layer's first vertex.
fn gather(comptime T: type, to: []T, from: []const c.TESSindex, start: u32) void {
    for (to, from) |*index, local| {
        index.* = @intCast(@as(u32, @intCast(local)) + start);
    }
}
