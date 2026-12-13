// Structured control flow for a method's blocks (assembly/avm2/emit/
// structure.ts; method.ts tells the translation): the graph's analysis,
// dominators and loops, and the code written along the dominator tree,
// but that the code a loop goes on to outside it is written after the
// loop (loopExits). The translation recurses along that tree as
// AssemblyScript's does; its depth is bounded, by MAX_NESTING, which
// analyze holds every block to.
const std = @import("std");
const options = @import("options");
const Error = std.mem.Allocator.Error;
const ops = @import("../abc/opcodes.zig");
const ir_ = @import("../ir/ir.zig");
const blocks = @import("blocks.zig");
const method_ = @import("method.zig");
const MethodEmitter = method_.MethodEmitter;
const refs = @import("refs.zig");
const IrOp = @import("../ir/ir.zig").Op;

/// The index after block k's last instruction.
fn blockEnd(em: *const MethodEmitter, k: u32) u32 {
    const ir = em.ir;
    return if (k + 1 < ir.blockCount) ir.blockFirst[k + 1] else ir.count;
}

/// Whether block k ends in a branch, return or throw, not falling through.
pub fn terminates(em: *const MethodEmitter, k: u32) bool {
    const ir = em.ir;
    const end = blockEnd(em, k);
    if (end == ir.blockFirst[k]) {
        return false;
    }

    const op = ir.op[end - 1];
    return op == .jump or op == .lookupswitch or op == .returnvoid or op == .returnvalue or op == .throw;
}

/// Whether op branches on a condition.
pub fn conditional(op: IrOp) bool {
    return ir_.opcodeIs(op, ops.Op.isConditional);
}

/// Block k's successors: the handlers covering any of it, the table's last
/// first; then every conditional branch in it, then what its last
/// instruction does, or its fall-through.
fn successors(em: *MethodEmitter, k: u32) Error!void {
    const ir = em.ir;
    const gpa = em.gpa;
    const first = ir.blockFirst[k];
    const end = blockEnd(em, k);
    const next = k + 1 < ir.blockCount;
    if (end > first) {
        const from = ir.pc[first];
        const to = ir.pc[end - 1];
        var h: i32 = @as(i32, @intCast(ir.handlerCount)) - 1;
        while (h >= 0) : (h -= 1) {
            const hu: u32 = @intCast(h);
            if (ir.handlerFrom[hu] <= to and ir.handlerTo[hu] > from) {
                try em.succ.append(gpa, ir.handlerBlock[hu]);
            }
        }
    }

    em.normalStart[k] = @intCast(em.succ.items.len);
    var i = first;
    while (i < end) : (i += 1) {
        if (conditional(ir.op[i])) {
            try em.succ.append(gpa, ir.a[i]);
        }
    }

    if (end == first) {
        if (next) {
            try em.succ.append(gpa, k + 1);
        }

        return;
    }

    const last = end - 1;
    switch (ir.op[last]) {
        .jump => try em.succ.append(gpa, ir.a[last]),
        .lookupswitch => {
            try em.succ.append(gpa, ir.a[last]);
            var c: u32 = 0;
            while (c <= ir.cLastCase(last)) : (c += 1) {
                try em.succ.append(gpa, ir.cases[ir.b[last] + c]);
            }
        },
        // No successor.
        .returnvoid, .returnvalue, .throw => {},
        else => if (next) {
            try em.succ.append(gpa, k + 1);
        },
    }
}

/// The analysis the translation needs (structure.ts tells each part).
/// False if the graph is irreducible, or nests deeper than MAX_NESTING.
pub fn analyze(em: *MethodEmitter) Error!bool {
    const ir = em.ir;
    const gpa = em.gpa;
    const n = ir.blockCount;
    if (em.rpo.len < n) {
        const size = @max(n, 64);
        em.succStart = try gpa.alloc(u32, size + 1);
        em.predStart = try gpa.alloc(u32, size + 1);
        em.childStart = try gpa.alloc(u32, size + 1);
        em.rpo = try gpa.alloc(i32, size);
        em.order = try gpa.alloc(u32, size);
        em.idom = try gpa.alloc(i32, size);
        em.forwardIn = try gpa.alloc(u32, size);
        em.loopHeader = try gpa.alloc(u8, size);
        em.fill = try gpa.alloc(u32, size);
        em.handlerOf = try gpa.alloc(i32, size);
        em.normalStart = try gpa.alloc(u32, size);
        em.loopOf = try gpa.alloc(i32, size);
        em.loopParent = try gpa.alloc(i32, size);
        em.exitTo = try gpa.alloc(i32, size);
        em.tailTo = try gpa.alloc(i32, size);
        em.tailSplit = try gpa.alloc(u32, size);
        em.exitAt = try gpa.alloc(u32, size);
        em.tailAt = try gpa.alloc(u32, size);
        em.exitStart = try gpa.alloc(u32, size + 1);
        em.labelOpen = try gpa.alloc(u8, size);
    }

    em.succ.clearRetainingCapacity();
    for (0..n) |k_| {
        const k: u32 = @intCast(k_);
        em.succStart[k] = @intCast(em.succ.items.len);
        try successors(em, k);
        em.rpo[k] = -1;
        em.idom[k] = -1;
        em.forwardIn[k] = 0;
        em.loopHeader[k] = 0;
        em.handlerOf[k] = -1;
    }

    // Each handler's own block, one block to a handler.
    for (0..ir.handlerCount) |h| {
        const b = ir.handlerBlock[h];
        if (em.handlerOf[b] >= 0) {
            return false;
        }

        em.handlerOf[b] = @intCast(h);
    }

    em.succStart[n] = @intCast(em.succ.items.len);

    // A depth-first walk from the entry: postorder, reversed. -2 marks a block on the way.
    const stack = &em.dfsStack;
    const edge = &em.dfsEdge;
    stack.clearRetainingCapacity();
    edge.clearRetainingCapacity();
    try stack.append(gpa, 0);
    try edge.append(gpa, 0);
    em.rpo[0] = -2;
    var post = n;
    while (stack.items.len > 0) {
        const top = stack.items.len - 1;
        const k = stack.items[top];
        const e = edge.items[top];
        if (em.succStart[k] + e < em.succStart[k + 1]) {
            edge.items[top] = e + 1;
            const s = em.succ.items[em.succStart[k] + e];
            if (em.rpo[s] == -1) {
                em.rpo[s] = -2;
                try stack.append(gpa, s);
                try edge.append(gpa, 0);
            }
        } else {
            _ = stack.pop();
            _ = edge.pop();
            post -= 1;
            em.rpo[k] = @intCast(post);
        }
    }

    // Reachable blocks, numbered from 0 in reverse postorder.
    const reachable = n - post;
    em.reachable = reachable;
    for (0..n) |k| {
        if (em.rpo[k] >= 0) {
            em.rpo[k] -= @intCast(post);
            em.order[@intCast(em.rpo[k])] = @intCast(k);
        }
    }

    // Predecessors, by counting then filling.
    @memset(em.predStart[0 .. n + 1], 0);
    for (em.succ.items) |s| {
        em.predStart[s + 1] += 1;
    }

    for (0..n) |k| {
        em.predStart[k + 1] += em.predStart[k];
        em.fill[k] = em.predStart[k];
    }

    try em.pred.resize(gpa, em.succ.items.len);
    for (0..n) |p| {
        var e = em.succStart[p];
        while (e < em.succStart[p + 1]) : (e += 1) {
            const s = em.succ.items[e];
            em.pred.items[em.fill[s]] = @intCast(p);
            em.fill[s] += 1;
        }
    }

    // Dominators, iterated to a fixed point in reverse postorder.
    em.idom[0] = 0;
    var changed = true;
    while (changed) {
        changed = false;
        var r: u32 = 1;
        while (r < reachable) : (r += 1) {
            const b = em.order[r];
            var dom: i32 = -1;
            var e = em.predStart[b];
            while (e < em.predStart[b + 1]) : (e += 1) {
                const p = em.pred.items[e];
                if (em.rpo[p] >= 0 and em.idom[p] >= 0) {
                    dom = if (dom < 0) @intCast(p) else @intCast(intersect(em, @intCast(dom), p));
                }
            }

            if (dom != em.idom[b]) {
                em.idom[b] = dom;
                changed = true;
            }
        }
    }

    // Edges: forward ones counted, retreating ones back edges to a
    // dominator, or irreducible. A handler's are forward, and its only ones.
    for (0..reachable) |r| {
        const p = em.order[r];
        var e = em.succStart[p];
        while (e < em.succStart[p + 1]) : (e += 1) {
            const s = em.succ.items[e];
            if (e < em.normalStart[p]) {
                if (em.rpo[s] <= em.rpo[p]) {
                    return false;
                }

                continue;
            }

            if (em.handlerOf[s] >= 0) {
                return false;
            }

            if (em.rpo[s] > em.rpo[p]) {
                em.forwardIn[s] += 1;
            } else if (dominates(em, s, p)) {
                em.loopHeader[s] = 1;
            } else {
                return false;
            }
        }
    }

    try loops(em);
    try loopExits(em);

    // The dominator tree's children, each block's in reverse postorder.
    @memset(em.childStart[0 .. n + 1], 0);
    var r: u32 = 1;
    while (r < reachable) : (r += 1) {
        em.childStart[@as(u32, @intCast(em.idom[em.order[r]])) + 1] += 1;
    }

    for (0..n) |k| {
        em.childStart[k + 1] += em.childStart[k];
        em.fill[k] = em.childStart[k];
    }

    try em.child.resize(gpa, if (reachable > 0) reachable - 1 else 0);
    r = 1;
    while (r < reachable) : (r += 1) {
        const y = em.order[r];
        const d: u32 = @intCast(em.idom[y]);
        em.child.items[em.fill[d]] = y;
        em.fill[d] += 1;
    }

    // The translation recurses, and its code nests, along the dominator
    // tree (structure.ts tells how deep), but that a loop's exits are
    // written beside it, inside the labels around it: deeper keeps the
    // dispatcher.
    em.fill[0] = exitLabels(em, 0) + em.loopHeader[0];
    r = 1;
    while (r < reachable) : (r += 1) {
        const b = em.order[r];
        var outer: u32 = 0;
        if (em.exitTo[b] >= 0) {
            const h: u32 = @intCast(em.exitTo[b]);
            outer = em.fill[h] - em.loopHeader[h] + 1;
        } else {
            const d: u32 = @intCast(em.idom[b]);
            var merges: u32 = 0;
            var c = em.childStart[d];
            while (c < em.childStart[d + 1]) : (c += 1) {
                const y = em.child.items[c];
                if (em.exitTo[y] < 0) {
                    merges += if (em.handlerOf[y] >= 0) 2 else if (em.forwardIn[y] >= 2) 1 else 0;
                }
            }

            outer = em.fill[d] + merges + 1;
        }

        const nesting = outer + exitLabels(em, b) + em.loopHeader[b];
        if (nesting > method_.MAX_NESTING) {
            return false;
        }

        em.fill[b] = nesting;
    }

    return true;
}

/// The labelled blocks around loop h for its exits: one for each but the
/// first, which its loop's own label leaves to.
fn exitLabels(em: *const MethodEmitter, h: u32) u32 {
    const count = em.exitStart[h + 1] - em.exitStart[h];
    return if (count > 1) count - 1 else 0;
}

/// The loops: each reachable block's innermost (loopOf), and each loop's
/// enclosing one (loopParent), walking back from each header's back edges
/// to it, the latest header in reverse postorder first, so that a loop
/// inside it is met whole, by its outermost header found so far (fill: a
/// union-find's links among headers).
fn loops(em: *MethodEmitter) Error!void {
    const n = em.ir.blockCount;
    const gpa = em.gpa;
    const top = em.fill;
    @memset(em.loopOf[0..n], -1);
    @memset(em.loopParent[0..n], -1);
    const stack = &em.dfsStack;
    var r = em.reachable;
    while (r > 0) {
        r -= 1;
        const h = em.order[r];
        if (em.loopHeader[h] == 0) {
            continue;
        }

        em.loopOf[h] = @intCast(h);
        top[h] = h;
        stack.clearRetainingCapacity();
        var e = em.predStart[h];
        while (e < em.predStart[h + 1]) : (e += 1) {
            const p = em.pred.items[e];
            if (em.rpo[p] >= em.rpo[h]) {
                try stack.append(gpa, p);
            }
        }

        while (stack.pop()) |b| {
            var from = b;
            if (em.loopOf[b] < 0) {
                em.loopOf[b] = @intCast(h);
            } else {
                const t = loopTop(em, @intCast(em.loopOf[b]));
                if (t == h) {
                    continue;
                }

                em.loopParent[t] = @intCast(h);
                top[t] = h;
                from = t;
            }

            // Its ways in: a joined loop's from outside it, its back edges being inside.
            e = em.predStart[from];
            while (e < em.predStart[from + 1]) : (e += 1) {
                const p = em.pred.items[e];
                if (em.rpo[p] >= 0 and (from == b or em.rpo[p] < em.rpo[from])) {
                    try stack.append(gpa, p);
                }
            }
        }
    }
}

/// The outermost loop found so far around the loop headed by h.
fn loopTop(em: *MethodEmitter, h: u32) u32 {
    const top = em.fill;
    var x = h;
    while (top[x] != x) {
        top[x] = top[top[x]];
        x = top[x];
    }

    return x;
}

/// The code written after a loop rather than inside it, so that a loop is
/// left by a break and its code goes on after it, not inside it (V8's
/// Turbolev keeps a Number a loop carries unboxed only where nothing inside
/// the loop reads it as a value, as a return there does): each block the
/// loop's code goes to that is outside it, and each block's tail, the
/// instructions after its last conditional branch, that leaves it. Each is
/// written after the outermost loop it leaves. A handler stays where its
/// try is; and if any of them would leave a try opened inside a loop it
/// leaves, none is moved.
fn loopExits(em: *MethodEmitter) Error!void {
    const ir = em.ir;
    const n = ir.blockCount;
    @memset(em.exitTo[0..n], -1);
    @memset(em.tailTo[0..n], -1);
    @memset(em.labelOpen[0..n], 0);
    var any = false;
    var r: u32 = 1;
    while (r < em.reachable) : (r += 1) {
        const b = em.order[r];
        if (em.handlerOf[b] >= 0) {
            continue;
        }

        // The loops around b but its own are those around its dominator from `around` out.
        const around = if (em.loopHeader[b] != 0) em.loopParent[b] else em.loopOf[b];
        const h = leftLoop(em, em.loopOf[@intCast(em.idom[b])], around);
        if (h >= 0) {
            em.exitTo[b] = h;
            any = true;
        }
    }

    r = 0;
    while (r < em.reachable) : (r += 1) {
        const k = em.order[r];
        if (em.loopOf[k] >= 0 and tail(em, k)) {
            any = true;
        }
    }

    if (any and !exitsEnclosed(em)) {
        @memset(em.exitTo[0..n], -1);
        @memset(em.tailTo[0..n], -1);
    }

    // Each loop's exits: the tails, then the blocks, each in reverse
    // postorder; the first is the one its own label leaves to.
    @memset(em.exitStart[0 .. n + 1], 0);
    r = 0;
    while (r < em.reachable) : (r += 1) {
        const k = em.order[r];
        for ([_]i32{ em.exitTo[k], em.tailTo[k] }) |h| {
            if (h >= 0) {
                em.exitStart[@as(u32, @intCast(h)) + 1] += 1;
            }
        }
    }

    for (0..n) |k| {
        em.exitStart[k + 1] += em.exitStart[k];
        em.fill[k] = em.exitStart[k];
    }

    try em.exits.resize(em.gpa, em.exitStart[n]);
    var tails: u32 = 0;
    r = 0;
    while (r < em.reachable) : (r += 1) {
        const k = em.order[r];
        if (em.tailTo[k] >= 0) {
            const h: u32 = @intCast(em.tailTo[k]);
            em.exits.items[em.fill[h]] = n + k;
            em.fill[h] += 1;
            em.tailAt[k] = tails;
            tails += 1;
        }
    }

    var single: u32 = 0;
    r = 1;
    while (r < em.reachable) : (r += 1) {
        const b = em.order[r];
        if (em.exitTo[b] >= 0) {
            const h: u32 = @intCast(em.exitTo[b]);
            em.exits.items[em.fill[h]] = b;
            em.fill[h] += 1;
            if (em.forwardIn[b] < 2) {
                em.exitAt[b] = single;
                single += 1;
            }
        }
    }

    // Only a tail goes on from a whole frame; a block written in place
    // would go on from what its branch had checked, and no more.
    try em.tailSaved.resize(em.gpa, tails * tailSlotSize(ir));
    @memset(em.tailSaved.items, 0);
    try em.exitChecked.resize(em.gpa, single * (1 + ir.frameSize));
    @memset(em.exitChecked.items, 0);
}

/// The outermost loop from `inner` out that `around` is around, or -1 if
/// `inner` is `around`: the loops code in `inner` leaves for code in `around`.
fn leftLoop(em: *const MethodEmitter, inner: i32, around: i32) i32 {
    if (inner == around) {
        return -1;
    }

    var h = inner;
    while (h >= 0 and em.loopParent[@intCast(h)] != around) {
        h = em.loopParent[@intCast(h)];
    }

    return h;
}

/// Whether block k, in a loop, has a tail that leaves it: code after its
/// last conditional branch, more than a jump, that returns, throws, or goes
/// on to a block outside a loop around k (tailTo and tailSplit).
fn tail(em: *MethodEmitter, k: u32) bool {
    const ir = em.ir;
    const first = ir.blockFirst[k];
    const end = blockEnd(em, k);
    if (end == first) {
        return false;
    }

    var around: i32 = -1;
    var code = end;
    switch (ir.op[end - 1]) {
        .returnvoid, .returnvalue, .throw => {},
        .lookupswitch => return false,
        .jump => {
            around = loopAround(em, k, ir.a[end - 1]);
            code = end - 1;
        },
        else => |op| {
            if (conditional(op) or k + 1 >= ir.blockCount) {
                return false;
            }

            around = loopAround(em, k, k + 1);
        },
    }

    var split = code;
    while (split > first and !conditional(ir.op[split - 1])) {
        split -= 1;
    }

    if (split == first or split == code) {
        return false;
    }

    const h = leftLoop(em, em.loopOf[k], around);
    if (h < 0) {
        return false;
    }

    em.tailTo[k] = h;
    em.tailSplit[k] = split;
    return true;
}

/// The innermost loop around both block k and block s, which k goes to:
/// s's own, if that is a back edge.
fn loopAround(em: *const MethodEmitter, k: u32, s: u32) i32 {
    if (em.loopHeader[s] == 0) {
        return em.loopOf[s];
    }

    return if (em.rpo[s] <= em.rpo[k]) @intCast(s) else em.loopParent[s];
}

/// Whether no code written after a loop would leave a try it is in, one
/// the loop's code opens: for each handler, each block it covers, its tail
/// and the block walked up the dominator tree to the block that opens its
/// try (fill: each block's last handler walked from it, plus one, to walk
/// each once a handler).
fn exitsEnclosed(em: *MethodEmitter) bool {
    const ir = em.ir;
    @memset(em.fill[0..ir.blockCount], 0);
    for (0..ir.handlerCount) |h_| {
        const h: u32 = @intCast(h_);
        const y = ir.handlerBlock[h];
        if (em.rpo[y] < 0) {
            continue;
        }

        const d: u32 = @intCast(em.idom[y]);
        var e = em.predStart[y];
        while (e < em.predStart[y + 1]) : (e += 1) {
            var c = em.pred.items[e];
            if (em.rpo[c] < 0) {
                continue;
            }

            const tailTo = em.tailTo[c];
            if (tailTo >= 0 and em.rpo[@intCast(tailTo)] <= em.rpo[d]) {
                return false;
            }

            while (em.fill[c] != h + 1 and c != d) {
                em.fill[c] = h + 1;
                const to = em.exitTo[c];
                if (to >= 0 and em.rpo[@intCast(to)] <= em.rpo[d]) {
                    return false;
                }

                if (c == 0) {
                    break;
                }

                c = @intCast(em.idom[c]);
            }
        }
    }

    return true;
}

fn intersect(em: *const MethodEmitter, a: u32, b: u32) u32 {
    var x = a;
    var y = b;
    while (x != y) {
        while (em.rpo[x] > em.rpo[y]) {
            x = @intCast(em.idom[x]);
        }

        while (em.rpo[y] > em.rpo[x]) {
            y = @intCast(em.idom[y]);
        }
    }

    return x;
}

/// Whether block a dominates block b.
fn dominates(em: *const MethodEmitter, a: u32, b: u32) bool {
    var x = b;
    while (x != a) {
        if (x == 0) {
            return false;
        }

        x = @intCast(em.idom[x]);
    }

    return true;
}

/// Block x and what it dominates: in a loop if it heads one, with the
/// blocks the loop leaves to after it, each but the first, which the loop's
/// label leaves to, after a labelled block around it, the latest outermost.
pub fn node(em: *MethodEmitter, x: u32) Error!void {
    const out = &em.out;
    // Its children in the dominator tree that are merge nodes or handlers, the latest first.
    var merges: std.ArrayList(u32) = .empty;
    var c = em.childStart[x + 1];
    while (c > em.childStart[x]) : (c -= 1) {
        const y = em.child.items[c - 1];
        if ((em.forwardIn[y] >= 2 or em.handlerOf[y] >= 0) and em.exitTo[y] < 0) {
            try merges.append(em.gpa, y);
        }
    }

    if (em.loopHeader[x] == 0) {
        return within(em, x, merges.items, 0);
    }

    const exits = em.exits.items[em.exitStart[x]..em.exitStart[x + 1]];
    var e = exits.len;
    while (e > 1) {
        e -= 1;
        try openExit(em, exits[e]);
    }

    try out.text("L");
    try out.uint(x);
    try out.text(": for (;;) {\n");
    em.labelOpen[x] |= 2;
    try within(em, x, merges.items, 0);
    em.labelOpen[x] &= ~@as(u8, 2);
    try out.text("}\n");
    for (exits, 0..) |y, i| {
        if (i > 0) {
            try closeExit(em, y);
        }

        try exitNode(em, y);
    }
}

/// `L<y>: {`, the labelled block a branch to y leaves.
fn openBlock(em: *MethodEmitter, y: u32) Error!void {
    try em.out.text("L");
    try em.out.uint(y);
    try em.out.text(": {\n");
    em.labelOpen[y] |= 1;
}

fn closeBlock(em: *MethodEmitter, y: u32) Error!void {
    em.labelOpen[y] &= ~@as(u8, 1);
    try em.out.text("}\n");
}

/// The labelled block around a loop that a branch to its exit leaves: for
/// block k's tail (exit blockCount + k), `E<k>: {`.
fn openExit(em: *MethodEmitter, exit: u32) Error!void {
    const n = em.ir.blockCount;
    if (exit < n) {
        return openBlock(em, exit);
    }

    try em.out.text("E");
    try em.out.uint(exit - n);
    try em.out.text(": {\n");
    em.labelOpen[exit - n] |= 4;
}

fn closeExit(em: *MethodEmitter, exit: u32) Error!void {
    const n = em.ir.blockCount;
    if (exit < n) {
        return closeBlock(em, exit);
    }

    em.labelOpen[exit - n] &= ~@as(u8, 4);
    try em.out.text("}\n");
}

/// A loop's exit, after it: a block's tail, or a block. One its only way
/// in leaves to goes on from what the code knew there, as written in place,
/// and is not written if that way was not.
fn exitNode(em: *MethodEmitter, exit: u32) Error!void {
    const ir = em.ir;
    const n = ir.blockCount;
    if (exit >= n) {
        const k = exit - n;
        const slot = tailSlot(em, k);
        if (slot[0] == 0) {
            return;
        }

        // On from the tail's first instruction as from a branch written in place.
        try em.saved.appendSlice(em.gpa, slot[3..]);
        restore(em);
        em.loadedSlots = @as(u64, @as(u32, @bitCast(slot[1]))) | @as(u64, @as(u32, @bitCast(slot[2]))) << 32;
        em.clearRaw(0);
        em.drop(0);
        em.pendingNull = -1;
        em.resetEnd = -1;
        em.currentBlock = k;
        try em.mark();
        _ = try blocks.blockRest(em, k, em.tailSplit[k], std.math.maxInt(u32));
        return fallThrough(em, k);
    }

    if (em.forwardIn[exit] < 2) {
        const slot = exitSlot(em, exit);
        if (slot[0] == 0) {
            return;
        }

        if (em.loopHeader[exit] == 0) {
            @memcpy(em.checked[0..ir.frameSize], slot[1..]);
            em.inPlace = true;
        }
    }

    try node(em, exit);
}

/// Block k's tail's words in em.tailSaved: whether its way in was
/// written, loadedSlots there, and save's frame.
fn tailSlot(em: *MethodEmitter, k: u32) []i32 {
    const size = tailSlotSize(em.ir);
    return em.tailSaved.items[em.tailAt[k] * size ..][0..size];
}

fn tailSlotSize(ir: *const ir_.Ir) usize {
    return 3 + SavedFrame.size(ir);
}

/// Exit block b's bytes in em.exitChecked: whether its one way in was
/// written, and what was checked there.
fn exitSlot(em: *MethodEmitter, b: u32) []u8 {
    const size = 1 + em.ir.frameSize;
    return em.exitChecked.items[em.exitAt[b] * size ..][0..size];
}

/// Keep what the code knows here for block k's tail, written after its loop.
fn keepTail(em: *MethodEmitter, k: u32) Error!void {
    const top = em.saved.items.len;
    try save(em);
    const slot = tailSlot(em, k);
    slot[0] = 1;
    slot[1] = @bitCast(@as(u32, @truncate(em.loadedSlots)));
    slot[2] = @bitCast(@as(u32, @truncate(em.loadedSlots >> 32)));
    @memcpy(slot[3..], em.saved.items[top..]);
    em.saved.shrinkRetainingCapacity(top);
}

/// Keep what the code has checked here for exit block b, its one way in.
fn keepChecked(em: *MethodEmitter, b: u32) void {
    const slot = exitSlot(em, b);
    slot[0] = 1;
    @memcpy(slot[1..], em.checked[0..em.ir.frameSize]);
}

/// `break` to loop h's exit: h's own label for its first, else the exit's.
fn leaveFor(em: *MethodEmitter, h: u32, exit: u32) Error!void {
    const n = em.ir.blockCount;
    if (em.exits.items[em.exitStart[h]] == exit) {
        try leave(em, "break L", h, 2);
    } else if (exit < n) {
        try leave(em, "break L", exit, 1);
    } else {
        try leave(em, "break E", exit - n, 4);
    }
}

/// Block x's code inside a labelled block for each merge node from j, each followed by its code.
fn within(em: *MethodEmitter, x: u32, merges: []const u32, j: usize) Error!void {
    const out = &em.out;
    if (j == merges.len) {
        return structuredBlock(em, x);
    }

    const y = merges[j];
    try openBlock(em, y);
    const h = em.handlerOf[y];
    if (h >= 0) {
        try out.text("try {\n");
        try em.tryStack.append(em.gpa, @intCast(h));
        try within(em, x, merges, j + 1);
        _ = em.tryStack.pop();
        try out.text("} catch (e) {\n");
        try catchClause(em, @intCast(h), y);
        try out.text("}\n");
    } else {
        try within(em, x, merges, j + 1);
    }

    try closeBlock(em, y);
    try node(em, y);
}

/// Handler h's catch, around the code before its block y: the exception
/// if it came from one of h's regions and has its type, else on.
fn catchClause(em: *MethodEmitter, h: u32, y: u32) Error!void {
    const out = &em.out;
    const ir = em.ir;
    var low: u32 = 0;
    var high: u32 = 0;
    var r: u32 = 1;
    while (r < em.boundCount) : (r += 1) {
        const start = em.bounds[r - 1];
        if (em.covered[r - 1] != 0 and start >= ir.handlerFrom[h] and start < ir.handlerTo[h]) {
            low = if (low != 0) low else r;
            high = r;
        }
    }

    try out.text("const x = rt.caught(e);\nif (");
    if (low == high) {
        try out.text("t === ");
        try out.uint(low);
    } else {
        try out.text("t >= ");
        try out.uint(low);
        try out.text(" && t <= ");
        try out.uint(high);
    }

    const ty = ir.handlerType[h];
    if (ty.isTraits()) {
        try out.text(" && rt.catches(x, ");
        try refs.typeRef(em, ty);
        try out.text(")");
    }

    try out.text(") { ");
    try em.regName(@intCast(ir.localCount + ir.maxScope));
    try out.text(" = x; break L");
    try out.uint(y);
    try out.text("; }\nthrow e;\n");
}

/// Whether the handlers covering region r have their trys open, innermost first in the table's order.
pub fn enclosed(em: *const MethodEmitter, r: i32) bool {
    if (r == 0) {
        return true;
    }

    const ir = em.ir;
    const start = em.bounds[@intCast(r - 1)];
    var below: i32 = @intCast(em.tryStack.items.len);
    for (0..ir.handlerCount) |h| {
        if (start < ir.handlerFrom[h] or start >= ir.handlerTo[h]) {
            continue;
        }

        var at = below - 1;
        while (at >= 0 and em.tryStack.items[@intCast(at)] != h) {
            at -= 1;
        }

        if (at < 0) {
            return false;
        }

        below = at;
    }

    return true;
}

fn lastByte(em: *const MethodEmitter) u8 {
    const written = em.out.written();
    return if (written.len == 0) 0 else written[written.len - 1];
}

/// Block k's instructions, and its fall-through as an explicit branch.
fn structuredBlock(em: *MethodEmitter, k: u32) Error!void {
    em.currentBlock = k;
    const split = if (em.tailTo[k] >= 0) em.tailSplit[k] else std.math.maxInt(u32);
    if (!try blocks.blockUntil(em, k, split)) {
        // Its tail after the loop it leaves. Nothing waits to be written
        // here: a conditional branch writes every held value but the ones
        // it reads, and a null check pends only within one ABC instruction.
        // Should that change, the test builds say so, and the release build
        // leaves the tail in its loop, its label after the loop unused.
        if (em.heldCount == 0 and em.pendingNull < 0) {
            if (lastByte(em) != '\n') {
                try em.out.text("\n");
            }

            try leaveFor(em, @intCast(em.tailTo[k]), em.ir.blockCount + k);
            try keepTail(em, k);
            try em.out.text("\n");
            return;
        }

        if (options.checks) {
            @panic("a tail cut with a value held or a null check pending");
        }

        _ = try blocks.blockRest(em, k, split, std.math.maxInt(u32));
    }

    try fallThrough(em, k);
}

/// Block k's fall-through, if it has one, as an explicit branch.
fn fallThrough(em: *MethodEmitter, k: u32) Error!void {
    if (!terminates(em, k) and k + 1 < em.ir.blockCount) {
        em.currentBlock = k;
        try branchTo(em, k + 1);
        if (lastByte(em) != '\n') {
            try em.out.text("\n");
        }
    }
}

/// A branch from the current block to block t.
pub fn branchTo(em: *MethodEmitter, t: u32) Error!void {
    const out = &em.out;
    const from = em.currentBlock;
    if (em.loopHeader[t] != 0 and em.rpo[t] <= em.rpo[from]) {
        try leave(em, "continue L", t, 2);
    } else if (em.exitTo[t] >= 0) {
        try leaveFor(em, @intCast(em.exitTo[t]), t);
        if (em.forwardIn[t] < 2) {
            keepChecked(em, t);
        }
    } else if (em.forwardIn[t] >= 2) {
        try leave(em, "break L", t, 1);
    } else {
        // Its only way in: its code here, on a line of its own.
        if (lastByte(em) == ' ') {
            out.shrink(out.len() - 1);
        }

        if (lastByte(em) != '\n') {
            try out.text("\n");
        }

        try save(em);
        // A loop's header is also entered from its end, with other checks.
        em.inPlace = em.loopHeader[t] == 0;
        try node(em, t);
        restore(em);
        try em.mark();
        em.currentBlock = from;
    }
}

/// `continue L<label>;` or `break L<label>;` (or `E`, a tail's), whose
/// label must be open (open: labelOpen's bit); where it is not, the
/// dispatcher.
fn leave(em: *MethodEmitter, comptime branch: []const u8, label: u32, open: u8) Error!void {
    if (em.labelOpen[label] & open == 0) {
        if (options.checks) {
            @panic("a branch to a label not open");
        }

        em.unenclosed = true;
    }

    try em.out.text(branch);
    try em.out.uint(label);
    try em.out.text(";");
}

/// What save keeps of the emitter's scalars: words at a frame's end, as a
/// list of their own would be another copy of append and pop.
const SavedScalars = extern struct {
    scopeDepth: u32,
    region: i32,
    file: i32,
    line: u32,
};

comptime {
    if (@sizeOf(SavedScalars) != 4 * @sizeOf(i32)) {
        @compileError("SavedScalars must be four words of em.saved");
    }
}

/// A frame of em.saved: each register's type, checked and promoted, each
/// scope's with, each scope and stack register's copy, a word each, and
/// the scalars. One slice a table, on purpose: the frame used to pair each
/// register's checked and promoted, which no slice could name.
const SavedFrame = struct {
    types: []i32,
    checked: []i32,
    promoted: []i32,
    withs: []i32,
    copies: []i32,
    scalars: *SavedScalars,

    fn size(ir: *const ir_.Ir) usize {
        return 3 * ir.frameSize + ir.maxScope + (ir.frameSize - ir.localCount) + 4;
    }

    fn of(ir: *const ir_.Ir, words: []i32) SavedFrame {
        const frame = ir.frameSize;
        const copies = 3 * frame + ir.maxScope;
        const scalars = copies + frame - ir.localCount;
        return .{
            .types = words[0..frame],
            .checked = words[frame..][0..frame],
            .promoted = words[2 * frame ..][0..frame],
            .withs = words[3 * frame ..][0..ir.maxScope],
            .copies = words[copies..scalars],
            .scalars = @ptrCast(words[scalars..][0..4]),
        };
    }
};

/// Push what writing a block follows: its registers' types and copies, scopes and region.
fn save(em: *MethodEmitter) Error!void {
    const ir = em.ir;
    const gpa = em.gpa;
    const saved = &em.saved;
    const frame = ir.frameSize;
    // Word by word, with the copies as one slice after as many words as
    // before: a list grows by the length asked for, so it grows at the
    // lengths it always did, which the memory's high water follows (one
    // addManyAsSlice for the frame raised conformance's by 0.375 MiB).
    for (em.regType[0..frame]) |t| {
        try saved.append(gpa, @backingInt(t));
    }

    for (em.checked[0..frame]) |c| {
        try saved.append(gpa, c);
    }

    for (em.promoted[0..frame]) |p| {
        try saved.append(gpa, p);
    }

    for (em.scopeWith[0..ir.maxScope]) |w| {
        try saved.append(gpa, w);
    }

    try saved.appendSlice(gpa, @ptrCast(em.copyOf[ir.localCount..frame]));
    const scalars: [4]i32 = @bitCast(std.mem.toBytes(SavedScalars{
        .scopeDepth = em.scopeDepth,
        .region = em.region,
        .file = em.file,
        .line = em.line,
    }));
    for (scalars) |w| {
        try saved.append(gpa, w);
    }
}

/// Pop what save pushed.
fn restore(em: *MethodEmitter) void {
    const ir = em.ir;
    const frame = ir.frameSize;
    const top = em.saved.items.len - SavedFrame.size(ir);
    const f = SavedFrame.of(ir, em.saved.items[top..]);
    for (em.regType[0..frame], f.types) |*t, w| {
        t.* = @fromBackingInt(w);
    }

    for (em.checked[0..frame], em.promoted[0..frame], f.checked, f.promoted) |*checked, *promoted, c, p| {
        checked.* = @intCast(c);
        promoted.* = @intCast(p);
    }

    for (em.scopeWith[0..ir.maxScope], f.withs) |*with, w| {
        with.* = @intCast(w);
    }

    @memcpy(@as([]i32, @ptrCast(em.copyOf[ir.localCount..frame])), f.copies);
    em.recount();

    em.scopeDepth = f.scalars.scopeDepth;
    em.region = f.scalars.region;
    em.file = f.scalars.file;
    em.line = f.scalars.line;
    em.saved.shrinkRetainingCapacity(top);
}

/// One instruction of a test's blocks: its op, and the block a branch goes to.
const TestOp = struct { op: IrOp = .nop, to: u32 = 0 };

/// The analysis of `code`'s blocks, an instruction's ABC offset its index,
/// and of `handlers`, each covering [from, to) and starting at a block.
fn testAnalyzed(arena: std.mem.Allocator, code: []const []const TestOp, handlers: []const [3]u32) !MethodEmitter {
    var count: u32 = 0;
    for (code) |block| {
        count += @intCast(block.len);
    }

    const ir = try arena.create(ir_.Ir);
    ir.* = .{ .gpa = arena, .count = count, .blockCount = @intCast(code.len), .frameSize = 1 };
    ir.op = try arena.alloc(IrOp, count);
    ir.a = try arena.alloc(u32, count);
    ir.pc = try arena.alloc(u32, count);
    ir.blockFirst = try arena.alloc(u32, code.len);
    var i: u32 = 0;
    for (code, 0..) |block, k| {
        ir.blockFirst[k] = i;
        for (block) |instruction| {
            ir.op[i] = instruction.op;
            ir.a[i] = instruction.to;
            ir.pc[i] = i;
            i += 1;
        }
    }

    ir.handlerCount = @intCast(handlers.len);
    ir.handlerFrom = try arena.alloc(u32, handlers.len);
    ir.handlerTo = try arena.alloc(u32, handlers.len);
    ir.handlerBlock = try arena.alloc(u32, handlers.len);
    for (handlers, 0..) |handler, h| {
        ir.handlerFrom[h] = handler[0];
        ir.handlerTo[h] = handler[1];
        ir.handlerBlock[h] = handler[2];
    }

    var em: MethodEmitter = .{
        .gpa = arena,
        .out = undefined,
        .map = undefined,
        .domain = undefined,
        .abc = undefined,
        .data = &.{},
        .heldText = undefined,
        .ir = ir,
    };
    try std.testing.expect(try analyze(&em));
    return em;
}

fn testExits(em: *const MethodEmitter, h: u32) []const u32 {
    return em.exits.items[em.exitStart[h]..em.exitStart[h + 1]];
}

test "a loop's exit is written after it, the loop's own label leaving to it" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    // 0: jump to the condition; 1: the body; 2: if (...) back to 1; 3: return.
    const em = try testAnalyzed(arena.allocator(), &.{
        &.{.{ .op = .jump, .to = 2 }},
        &.{.{}},
        &.{.{ .op = .iflt, .to = 1 }},
        &.{.{ .op = .returnvoid }},
    }, &.{});
    try std.testing.expectEqual(1, em.loopHeader[2]);
    try std.testing.expectEqualSlices(i32, &.{ -1, 2, 2, -1 }, em.loopOf[0..4]);
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, 2 }, em.exitTo[0..4]);
    try std.testing.expectEqualSlices(u32, &.{3}, testExits(&em, 2));
    try std.testing.expectEqual(0, exitLabels(&em, 2));
}

test "an exit is written after the outermost loop it leaves, a loop's own exits after it" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    // for (outer: 5) { 1; for (inner: 3) { 2: if (...) return (7) } 4 } return (6)
    const em = try testAnalyzed(arena.allocator(), &.{
        &.{.{ .op = .jump, .to = 5 }},
        &.{.{ .op = .jump, .to = 3 }},
        &.{.{ .op = .iftrue, .to = 7 }},
        &.{.{ .op = .iflt, .to = 2 }},
        &.{.{}},
        &.{.{ .op = .iflt, .to = 1 }},
        &.{.{ .op = .returnvoid }},
        &.{.{ .op = .returnvoid }},
    }, &.{});
    try std.testing.expectEqualSlices(i32, &.{ -1, 5, 3, 3, 5, 5, -1, -1 }, em.loopOf[0..8]);
    try std.testing.expectEqual(5, em.loopParent[3]);
    try std.testing.expectEqual(-1, em.loopParent[5]);
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, -1, 3, -1, 5, 5 }, em.exitTo[0..8]);
    // In reverse postorder: 6 first, after the loop, then 7 after a labelled block around it.
    try std.testing.expectEqualSlices(u32, &.{ 6, 7 }, testExits(&em, 5));
    try std.testing.expectEqualSlices(u32, &.{4}, testExits(&em, 3));
    try std.testing.expectEqual(1, exitLabels(&em, 5));
}

test "an exit that heads a loop is written after the loop it leaves" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const em = try testAnalyzed(arena.allocator(), &.{
        &.{.{}},
        &.{.{ .op = .iflt, .to = 1 }},
        &.{.{ .op = .iflt, .to = 2 }},
        &.{.{ .op = .returnvoid }},
    }, &.{});
    try std.testing.expectEqualSlices(i32, &.{ -1, 1, 2, -1 }, em.loopOf[0..4]);
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, 1, 2 }, em.exitTo[0..4]);
}

test "a try opened inside a loop keeps every exit in place if it covers one" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    // for (2) { try { 1: if (...) return (4) } catch (5) {} } return (3)
    const code: []const []const TestOp = &.{
        &.{.{ .op = .jump, .to = 2 }},
        &.{.{ .op = .iftrue, .to = 4 }},
        &.{.{ .op = .iflt, .to = 1 }},
        &.{.{ .op = .returnvoid }},
        &.{.{ .op = .returnvoid }},
        &.{.{ .op = .jump, .to = 2 }},
    };
    // Covering 1 alone, its try is opened by 1, and the exits leave none.
    const body = try testAnalyzed(arena.allocator(), code, &.{.{ 1, 2, 5 }});
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, 2, 2, -1 }, body.exitTo[0..6]);
    // Covering 1 to 4, the header opens it, and the exits are in it.
    const covered = try testAnalyzed(arena.allocator(), code, &.{.{ 1, 5, 5 }});
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, -1, -1, -1 }, covered.exitTo[0..6]);
    try std.testing.expectEqual(0, covered.exits.items.len);
}

test "a block's tail after its last branch, leaving the loop, is written after it" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    // 0: jump to the condition; 1: the body; 2: if (...) back to 1, then return.
    const em = try testAnalyzed(arena.allocator(), &.{
        &.{.{ .op = .jump, .to = 2 }},
        &.{.{}},
        &.{ .{ .op = .iflt, .to = 1 }, .{}, .{ .op = .returnvoid } },
    }, &.{});
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, 2 }, em.tailTo[0..3]);
    try std.testing.expectEqual(3, em.tailSplit[2]);
    try std.testing.expectEqualSlices(u32, &.{3 + 2}, testExits(&em, 2));
}

test "a tail that goes on in its loop, or is only a jump out of it, stays in it" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    // for (3) { 1: if (...) return (5); 2: jump back to 3 } 4: jump to 5; 5: return
    const em = try testAnalyzed(arena.allocator(), &.{
        &.{.{ .op = .jump, .to = 3 }},
        &.{ .{ .op = .iftrue, .to = 5 }, .{}, .{ .op = .jump, .to = 3 } },
        &.{.{}},
        &.{ .{ .op = .iflt, .to = 1 }, .{ .op = .jump, .to = 4 } },
        &.{.{ .op = .jump, .to = 5 }},
        &.{.{ .op = .returnvoid }},
    }, &.{});
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, -1, -1, -1 }, em.tailTo[0..6]);
    // 5, entered from 1 and 4, both its loop's.
    try std.testing.expectEqualSlices(i32, &.{ -1, -1, -1, -1, 3, 3 }, em.exitTo[0..6]);
    try std.testing.expectEqualSlices(u32, &.{ 4, 5 }, testExits(&em, 3));
}
