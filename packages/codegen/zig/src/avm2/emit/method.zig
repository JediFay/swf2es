// Writes one method's IR as a JavaScript function whose blocks run in a
// dispatcher, or in structured code where the graph allows
// (assembly/avm2/emit/method.ts, whose comments tell each part). Registers
// are `let` variables named as the IR names them (l0, sc0, s0), and the
// runtime is `rt` in the enclosing module.
//
// The emitter's scratch is in the call's arena, sized to the largest method
// so far, as AssemblyScript's emitter keeps it from method to method.
const std = @import("std");
const Allocator = std.mem.Allocator;
const Error = Allocator.Error;
const output = @import("../../output.zig");
const Output = output.Output;
const Abc = @import("../abc/abc.zig").Abc;
const C = @import("../abc/constants.zig");
const ir_ = @import("../ir/ir.zig");
const Ir = ir_.Ir;
const Domain = @import("../link/domain.zig").Domain;
const traits_ = @import("../link/traits.zig");
const TypeId = traits_.TypeId;
const blocks = @import("blocks.zig");
const copies = @import("copies.zig");
const Fact = copies.Fact;
const floats = @import("floats.zig");
const handlers = @import("handlers.zig");
const refs = @import("refs.zig");
const SourceMap = @import("sourcemap.zig").SourceMap;
const structure = @import("structure.zig");
const values = @import("values.zig");
const method_copies = @import("method/copies.zig");
const method_registers = @import("method/registers.zig");

fn primitive(bt: traits_.Builtin) bool {
    return switch (bt) {
        .int, .uint, .number, .boolean, .string => true,
        else => false,
    };
}

const BoundEntry = enum { none, classes, primitives };

pub fn hasBoundEntry(em: *MethodEmitter, m: u32) bool {
    return boundEntryOf(em, m) != .none;
}

/// Decide by signature alone, so callers in other modules agree.
fn boundEntryOf(em: *MethodEmitter, m: u32) BoundEntry {
    const domain = em.domain;
    const traits = &domain.traits;
    if (!(domain.isVirtual(m) or isConstructor(em, m)) or domain.allowsExtraArgs(m)) {
        return .none;
    }

    const start = traits.paramStart.get(m);
    const count = traits.paramCount.get(m);
    var primitives = true;
    var classes = false;
    for (0..count) |p| {
        const ty = traits.paramType.get(start + @as(u32, @intCast(p)));
        const bt = domain.builtin(ty);
        if (bt == .float) {
            return .none;
        }

        if (!primitive(bt)) {
            primitives = false;
            classes = classes or refs.isClassRef(em, ty);
        }
    }

    if (classes) {
        return .classes;
    }

    // Restrict the extra factories to fixed-arity helpers returning a
    // primitive. Setters alone would give many classes a second function
    // for every property.
    if (primitives and count != 0 and traits.optionalCount.get(m) == 0 and
        domain.isVirtual(m) and primitive(domain.builtin(traits.returnType.get(m))))
    {
        return .primitives;
    }

    return .none;
}

/// Whether method m (domain-wide) is a class's instance initializer.
pub fn isConstructor(em: *MethodEmitter, m: u32) bool {
    const traits = &em.domain.traits;
    const t = traits.methodTraits.get(m);
    return t != .none and traits.kind.get(t.index()) == .instance and traits.init.get(t.index()) == @as(i32, @bitCast(m));
}

/// The deepest structured code a method is given; one deeper keeps the dispatcher.
pub const MAX_NESTING: u32 = 500;

/// An entry of a method's T: a class or Vector type, a method of a
/// primitive's class (filled at run time, `null` in the table), or the
/// name a MultinameL makes of a string, by its index in literalMultinames.
pub const TSlot = union(enum) {
    type: TypeId,
    method,
    literal: u32,
};

fn List(comptime T: type) type {
    return std.ArrayList(T);
}

/// A table of the emitter's scratch at least `n` long, zeroed where it grew.
fn atLeast(gpa: Allocator, comptime T: type, table: *[]T, n: usize) Error!void {
    if (table.len < n) {
        const grown = try gpa.alloc(T, n);
        @memcpy(grown[0..table.len], table.*);
        @memset(grown[table.len..], std.mem.zeroes(T));
        table.* = grown;
    }
}

pub const MethodEmitter = struct {
    gpa: Allocator,
    out: Output,
    /// Where the code for each AS3 line starts, by debugfile and debugline.
    map: SourceMap,
    /// The file (a string of the pool, -1 if none) and line (0 if none) of what is being written.
    file: i32 = -1,
    line: u32 = 0,
    /// Each block's file and line where it starts.
    blockFile: []i32 = &.{},
    blockLine: []u32 = &.{},
    /// Each register's type as the instruction being written reads it.
    regType: []TypeId = &.{},
    /// Locals whose float identity is known at every use; their storage is a JS number.
    unboxed: []u8 = &.{},
    /// Float stack values stay unboxed within a block, boxed only for a successor that needs them.
    rawFloat: []u8 = &.{},
    rawTop: i32 = 0,
    rawResult: bool = false,
    unboxResult: bool = false,
    /// Which local scope registers hold with scopes, and how many are pushed.
    scopeWith: []u8 = &.{},
    scopeDepth: u32 = 0,
    /// What the method's T holds, in order.
    types: List(TSlot) = .empty,
    /// By type: its index in types, where its stamp is typeGen, the method's.
    typeIndex: []u32 = &.{},
    typeStamp: []u32 = &.{},
    typeGen: u32 = 1,
    /// The names the method makes of a MultinameL and a string its code holds.
    literalMultinames: List(u32) = .empty,
    literalStrings: List(u32) = .empty,
    /// The methods of primitives' classes the method calls, each kept in an entry of T.
    /// Each held method's type, as its word: a List(TypeId) would be
    /// another copy of append for one comparison.
    heldTypes: List(i32) = .empty,
    heldMethods: List(u32) = .empty,
    heldSlots: List(u32) = .empty,
    /// By string: the index in types of the last such name of it, where its stamp is typeGen.
    literalIndex: []u32 = &.{},
    literalStamp: []u32 = &.{},
    /// The name the method being written is given, a JavaScript identifier; "" for none.
    functionName: []const u8 = "",
    /// Whether the method being written can see the default XML namespace.
    seesDxns: bool = false,
    /// Whether the method loads or stores domain memory in place, and where its try starts.
    inPlaceMemory: bool = false,
    memoryAt: u32 = 0,
    memoryMarks: i32 = 0,
    /// Whether the method reads its factory's scope chain, and its base class.
    usesScope: bool = false,
    usesSup: bool = false,
    /// Whether the method constructs a class in place, in the temporaries `$c` and `$o`.
    constructsInPlace: bool = false,
    /// Whether the method reads or writes a ByteArray's bytes in place, in
    /// the temporaries `$y`, `$p`, `$q` and `$v`.
    bytesInPlace: bool = false,
    /// The method's entry for bound calls, if it has one.
    bound: BoundEntry = .none,
    /// The functions the method creates, in pairs with their scope chains' indices.
    claims: []const u32 = &.{},
    dxnsAt: u32 = 0,
    dxnsMarks: i32 = 0,
    /// The method's name in its own code, for running it again (see checkEntry).
    entryName: []const u8 = "",
    /// The test its arguments' count fails, "" if none; how many it requires and takes, -1 for any.
    argsTest: []const u8 = "",
    argsRequired: u32 = 0,
    argsMax: i32 = -1,
    /// The method being written: its ABC index and body.
    current: u32 = 0,
    body: i32 = -1,
    /// Whether the method is a script's or class's initializer.
    staticInit: bool = false,
    /// Where the block being written ends: the instruction after its last.
    blockLast: u32 = 0,
    /// The register whose null check the next instruction makes where it first reads it.
    pendingNull: i32 = -1,
    pendingRead: i32 = -1,
    pendingUntil: u32 = 0,
    pendingAt: u32 = 0,
    pendingMarks: i32 = 0,
    /// By register: whether it holds an int or uint made a Number by the coercion before it.
    promoted: []u8 = &.{},
    /// The ABC offsets where the set of handlers covering an instruction can change.
    bounds: []u32 = &.{},
    /// Whether a handler covers region r + 1.
    covered: []u8 = &.{},
    boundCount: u32 = 0,
    region: i32 = -1,

    domain: *Domain,
    index: u32 = 0,
    abc: *Abc,
    /// The ABC's bytes and PADDING.
    data: []const u8,
    ir: *const Ir = undefined,

    // Structured control flow (structure.zig).
    succStart: []u32 = &.{},
    succ: List(u32) = .empty,
    rpo: []i32 = &.{},
    order: []u32 = &.{},
    idom: []i32 = &.{},
    forwardIn: []u32 = &.{},
    loopHeader: []u8 = &.{},
    predStart: []u32 = &.{},
    pred: List(u32) = .empty,
    childStart: []u32 = &.{},
    child: List(u32) = .empty,
    fill: []u32 = &.{},
    handlerOf: []i32 = &.{},
    normalStart: []u32 = &.{},
    /// Each block's innermost loop, by its header (a header's own), and
    /// each header's enclosing loop; -1 for none (structure.loops).
    loopOf: []i32 = &.{},
    loopParent: []i32 = &.{},
    /// Each block written after a loop it leaves, that loop's header, else
    /// -1; and the same for its tail, the instructions after its last
    /// conditional branch, from tailSplit (structure.loopExits).
    exitTo: []i32 = &.{},
    tailTo: []i32 = &.{},
    tailSplit: []u32 = &.{},
    /// Each loop's exits, from exitStart: its blocks' tails, as blockCount
    /// plus the block, then blocks.
    exitStart: []u32 = &.{},
    exits: List(u32) = .empty,
    /// Each tail's slot in tailSaved: whether its way in was written,
    /// loadedSlots there and structure.save's frame, which it goes on from.
    tailAt: []u32 = &.{},
    tailSaved: List(i32) = .empty,
    /// Each exit block with one way in, its slot in exitChecked: whether
    /// that way was written, and what the code had checked there. Blocks
    /// with more ways in go on from nothing their branches knew.
    exitAt: []u32 = &.{},
    exitChecked: List(u8) = .empty,
    /// Each block's labels open where code is written: 1 its block, 2 its
    /// loop, 4 its tail's.
    labelOpen: []u8 = &.{},
    tryStack: List(u32) = .empty,
    /// What writing blocks in place keeps, a frame a block (structure.save).
    saved: List(i32) = .empty,
    /// Repeated numeric slots of local zero and the ones already read in this body.
    reusableSlots: u64 = 0,
    loadedSlots: u64 = 0,
    /// What each scope and stack register copies, if it is a copy.
    copyOf: []Fact = &.{},
    /// A register from which up none is a copy.
    copyTop: i32 = 0,
    /// How many scope and stack registers copy each register.
    copiedBy: []u32 = &.{},
    /// Each block's copies on entry, and flowCopies' scratch (copies.zig).
    copyIn: []Fact = &.{},
    flow: []Fact = &.{},
    dirty: []u8 = &.{},
    /// By register: whether it was checked not null since it was last written.
    checked: []u8 = &.{},
    inPlace: bool = false,
    kept: bool = false,
    target: i32 = -1,
    sunk: bool = false,
    /// A handler's try not open around code it covers, or a branch's label
    /// not open where it is written: the dispatcher instead.
    unenclosed: bool = false,
    dfsStack: List(u32) = .empty,
    dfsEdge: List(u32) = .empty,
    reachable: u32 = 0,
    structured: bool = false,
    currentBlock: u32 = 0,
    resetEnd: i32 = -1,
    resetMarks: i32 = 0,
    resets: bool = false,

    // Folding (blocks.zig): held texts of pure expressions.
    held: []u8 = &.{},
    heldAt: []u32 = &.{},
    heldEnd: []u32 = &.{},
    heldLow: []i32 = &.{},
    heldHigh: []i32 = &.{},
    heldCount: u32 = 0,
    heldTop: i32 = 0,
    heldText: Output,
    readLow: i32 = std.math.maxInt(i32),
    readHigh: i32 = -1,

    pub fn init(persist: Allocator, scratch: Allocator, domain: *Domain, index: u32) Error!MethodEmitter {
        return .{
            .gpa = scratch,
            .out = try .init(persist),
            .map = .{ .gpa = persist },
            .heldText = try .init(scratch),
            .domain = domain,
            .index = index,
            .abc = domain.abcs.get(index),
            .data = domain.abcBuffer.get(index),
        };
    }

    /// Write method `method` (domain-wide id `global`) of the ABC, whose body's
    /// IR is `ir`, as `function (p1, ..., pn) { ... }`.
    pub fn method(self: *MethodEmitter, m: u32, global: u32, ir: *const Ir) Error!void {
        const gpa = self.gpa;
        const out = &self.out;
        const traits = &self.domain.traits;
        self.ir = ir;
        self.current = m;
        self.body = self.abc.methodBody[m];
        self.staticInit = values.isStaticInit(self, m);
        const frame = ir.frameSize;
        try atLeast(gpa, TypeId, &self.regType, frame);
        try atLeast(gpa, u8, &self.scopeWith, ir.maxScope);
        try atLeast(gpa, Fact, &self.copyOf, frame);
        try atLeast(gpa, u32, &self.copiedBy, frame);
        try atLeast(gpa, u8, &self.promoted, frame);
        try atLeast(gpa, u8, &self.rawFloat, frame);
        @memset(self.copyOf[0..frame], .none);
        try atLeast(gpa, u8, &self.held, frame);
        try atLeast(gpa, u32, &self.heldAt, frame);
        try atLeast(gpa, u32, &self.heldEnd, frame);
        try atLeast(gpa, i32, &self.heldLow, frame);
        try atLeast(gpa, i32, &self.heldHigh, frame);

        self.drop(0);

        self.recount();
        try atLeast(gpa, u8, &self.checked, frame);

        try floats.floatLocals(self);

        const count = traits.paramCount.get(global);
        // Named, for stacks and profiles: a name its code never binds (stack-names.zig).
        const name = self.functionName;
        self.bound = boundEntryOf(self, global);
        // A method with an entry for bound calls is that entry, `name$u`, then
        // its checked entry, `name` (see boundEntry).
        const entry = if (self.bound != .none) try std.fmt.allocPrint(gpa, "{s}$u", .{name}) else name;
        if (self.bound != .none) {
            try out.text("{\n");
        }

        try out.text("function ");
        try out.text(entry);
        try out.text("(");
        try self.parameters(count);

        const flags = self.abc.methodFlags[m];
        if (flags.need_rest) {
            try out.text(if (count != 0) ", ...rest" else "...rest");
        }

        try out.text(") {\n");
        try self.claim(global - m);
        self.dxnsAt = out.len();
        self.dxnsMarks = self.map.count();
        self.entryName = entry;
        self.seesDxns = false;
        self.usesScope = false;
        self.usesSup = false;
        self.constructsInPlace = false;
        self.bytesInPlace = false;
        try self.prologue(m, global, flags);
        // A method that sets the default XML namespace gives its caller's
        // back when it returns or throws.
        const dxns = flags.sets_dxns;
        if (dxns) {
            try out.text("const $dxns = rt.enterDxns();\ntry {\n");
        }

        self.inPlaceMemory = false;
        self.memoryAt = out.len();
        self.memoryMarks = self.map.count();

        const handled = ir.handlerCount > 0;
        if (handled) {
            try handlers.regions(self);
        }

        try self.debugLines();
        try copies.flowCopies(self);
        self.reusableSlots = blocks.receiverSlots(self, global);
        const marks = self.map.count();

        // Structured control flow where the graph is reducible and each
        // handler's try encloses the code it covers; else the dispatcher.
        if (try structure.analyze(self)) {
            const start = out.len();
            if (handled) {
                try out.text("let t = 0;\n");
            }

            self.structured = true;
            self.unenclosed = false;
            self.tryStack.clearRetainingCapacity();
            try structure.node(self, 0);
            self.structured = false;
            if (!self.unenclosed) {
                try self.memoryEnd();
                try self.leaveDxns(dxns);
                try out.text("}");
                try self.checkEntry();
                try self.boundEntry(m, global);
                return;
            }

            out.shrink(start);
            self.map.truncate(marks);
        }

        if (handled) {
            try out.text("let b = 0, t = 0;\nfor (;;) try { switch (b) {\n");
        } else {
            try out.text("let b = 0;\nfor (;;) switch (b) {\n");
        }

        for (0..ir.blockCount) |k| {
            try blocks.block(self, @intCast(k));
        }

        // The verifier proved every block ends; a dispatcher still needs an end.
        try out.text("default: throw rt.unreachable();\n}");
        if (handled) {
            try out.text(" } catch (e) {\n");
            try handlers.handlers(self);
            try out.text("}");
        }

        try out.text("\n");
        try self.memoryEnd();
        try self.leaveDxns(dxns);
        try out.text("}");
        try self.checkEntry();
        try self.boundEntry(m, global);
    }

    /// `p1, p2, ...`, the parameters' names.
    fn parameters(self: *MethodEmitter, count: u32) Error!void {
        var p: u32 = 1;
        while (p <= count) : (p += 1) {
            try self.out.text(if (p > 1) ", p" else "p");
            try self.out.uint(p);
        }
    }

    /// The end of a method that loads or stores domain memory in place: its
    /// code in a try whose catch makes the view's RangeError avmplus'.
    pub fn memoryEnd(self: *MethodEmitter) Error!void {
        if (!self.inPlaceMemory) {
            return;
        }

        const start = "try {\n";
        try self.out.insert(self.memoryAt, start);
        self.map.shift(self.memoryMarks, @intCast(start.len));
        try self.space();
        try self.out.text("} catch (e) {\nthrow rt.memoryError(e);\n}\n");
    }

    /// The checks on entry, written first in the method once its code shows
    /// which it needs (method.ts tells which), and before them the
    /// temporaries of the classes it constructs in place, and of the
    /// ByteArrays it reads and writes in place.
    pub fn checkEntry(self: *MethodEmitter) Error!void {
        const temporaries: []const u8 = if (self.constructsInPlace) "var $c, $o;\n" else "";
        const bytes: []const u8 = if (self.bytesInPlace) "var $y, $p, $q, $v;\n" else "";
        // A method with an entry for bound calls leaves the count to that entry.
        const entry = try self.entryCheck(if (self.bound != .none) "" else self.argsTest);
        const check = try std.mem.concat(self.gpa, u8, &.{ temporaries, bytes, entry });
        if (check.len == 0) {
            return;
        }

        try self.out.insert(self.dxnsAt, check);
        self.map.shift(self.dxnsMarks, @intCast(check.len));
    }

    /// The statement that checks `args` and the default XML namespace on entry, "" for none.
    pub fn entryCheck(self: *MethodEmitter, args: []const u8) Error![]const u8 {
        const dxns = "rt.defaultXmlNamespace !== $dx";
        if (self.seesDxns and args.len > 0) {
            return std.fmt.allocPrint(self.gpa, "if ({s} || {s}) return rt.enter($dx, {s}, this, arguments, {d}, {d});\n", .{ args, dxns, self.entryName, self.argsRequired, self.argsMax });
        }

        if (self.seesDxns) {
            return std.fmt.allocPrint(self.gpa, "if ({s}) return rt.callInDxns($dx, {s}, this, arguments);\n", .{ dxns, self.entryName });
        }

        return if (args.len > 0) std.fmt.allocPrint(self.gpa, "if ({s}) ac({d}, arguments.length);\n", .{ args, self.argsRequired }) else "";
    }

    /// After a method with an entry for bound calls, `name$u`: its checked
    /// entry, `name` (method.ts tells what it does).
    pub fn boundEntry(self: *MethodEmitter, m: u32, global: u32) Error!void {
        if (self.bound == .none) {
            return;
        }

        const out = &self.out;
        const count = self.domain.traits.paramCount.get(global);
        const unchecked = self.entryName;
        const name = unchecked[0 .. unchecked.len - 2];
        self.entryName = name;
        try out.text("\nfunction ");
        try out.text(name);
        try out.text("(");
        try self.parameters(count);
        try out.text(") {\n");
        try self.claim(global - m);
        try out.text(try self.entryCheck(self.argsTest));
        try out.text("return ");
        try out.text(unchecked);
        try out.text(".call(this");
        var p: u32 = 1;
        while (p <= count) : (p += 1) {
            try out.text(", ");
            try self.parameter(m, global, p, true);
        }

        try out.text(");\n}\n");
        try out.text(name);
        try out.text(".$bound = ");
        try out.text(unchecked);
        try out.text(";\nreturn ");
        try out.text(name);
        try out.text(";\n}");
    }

    /// The contested functions the method creates claimed, first thing, as
    /// avmplus verifies a method before it checks its arguments
    /// (Runtime.claim); `start` is the ABC's first method's domain-wide id.
    pub fn claim(self: *MethodEmitter, start: u32) Error!void {
        const traits = &self.domain.traits;
        const claims = self.claims;
        var c: usize = 0;
        while (c < claims.len) : (c += 2) {
            const g = claims[c];
            var seen = false;
            var d: usize = 0;
            while (d < c) : (d += 2) {
                seen = seen or claims[d] == g;
            }

            if (seen or traits.functionContested.get(g) == 0 or traits.functionMerged.get(g) == null) {
                continue;
            }

            try self.out.text("rt.claim(A, ");
            try self.out.uint(g - start);
            try self.out.text(", ");
            try self.out.uint(claims[c + 1]);
            try self.out.text(");\n");
        }
    }

    /// The end of a method that sets the default XML namespace: its caller's back.
    pub fn leaveDxns(self: *MethodEmitter, dxns: bool) Error!void {
        if (dxns) {
            try self.out.text("} finally {\nrt.defaultXmlNamespace = $dxns;\n}\n");
        }
    }

    /// Each block's file and line where it starts, from the debugfile and debugline instructions before it.
    fn debugLines(self: *MethodEmitter) Error!void {
        const ir = self.ir;
        if (self.blockFile.len < ir.blockCount) {
            self.blockFile = try self.gpa.alloc(i32, @max(ir.blockCount, 64));
            self.blockLine = try self.gpa.alloc(u32, @max(ir.blockCount, 64));
        }

        var file: i32 = -1;
        var line: u32 = 0;
        for (0..ir.blockCount) |k| {
            self.blockFile[k] = file;
            self.blockLine[k] = line;
            const end = if (k + 1 < ir.blockCount) ir.blockFirst[k + 1] else ir.count;
            var i = ir.blockFirst[k];
            while (i < end) : (i += 1) {
                if (ir.op[i] == .debugfile) {
                    file = @bitCast(ir.a[i]);
                } else if (ir.op[i] == .debugline) {
                    line = ir.a[i];
                }
            }
        }
    }

    /// The code written from here on is from the current file and line.
    pub fn mark(self: *MethodEmitter) Error!void {
        try self.map.mark(self.out.len(), self.file, self.line);
    }

    /// Declare the registers: `this`, the parameters, coerced, with defaults, then the rest.
    fn prologue(self: *MethodEmitter, m: u32, global: u32, flags: C.MethodFlags) Error!void {
        const out = &self.out;
        const ir = self.ir;
        const traits = &self.domain.traits;
        const count = traits.paramCount.get(global);

        // As MethodEnv's argcOk, before any coercion (method.ts tells how).
        const required = count - traits.optionalCount.get(global);
        const extra = self.domain.allowsExtraArgs(global);
        self.argsRequired = required;
        self.argsMax = if (extra) -1 else @intCast(count);
        if (required > 0 and !extra) {
            self.argsTest = if (required == count)
                try std.fmt.allocPrint(self.gpa, "arguments.length !== {d}", .{count})
            else
                try std.fmt.allocPrint(self.gpa, "arguments.length - {d} >>> 0 > {d}", .{ required, count - required });
        } else if (required > 0) {
            self.argsTest = try std.fmt.allocPrint(self.gpa, "arguments.length < {d}", .{required});
        } else if (!extra) {
            self.argsTest = try std.fmt.allocPrint(self.gpa, "arguments.length > {d}", .{count});
        } else {
            self.argsTest = "";
        }

        // var, not let: V8 starts a frame's registers undefined.
        try out.text("var l0 = this");
        var p: u32 = 1;
        while (p <= count) : (p += 1) {
            try out.text(", l");
            try out.uint(p);
            try out.text(" = ");
            try self.parameter(m, global, p, self.bound == .none);
        }

        var local = count + 1;
        if (flags.need_rest) {
            try out.text(", l");
            try out.uint(local);
            local += 1;
            try out.text(" = rt.array(rest)");
        } else if (flags.need_arguments) {
            // With the function itself and its receiver, for arguments.callee.
            try out.text(", l");
            try out.uint(local);
            local += 1;
            try out.text(" = rt.arguments(arguments, ");
            try out.text(self.functionName);
            try out.text(", l0)");
        }

        var r = local;
        while (r < ir.frameSize) : (r += 1) {
            try out.text(", ");
            try self.regName(@intCast(r));
        }

        try out.text(";\n");
    }

    /// Parameter p's value on entry: argument p, coerced to the parameter's
    /// type if `coerce`, or the parameter's default where it was not given.
    pub fn parameter(self: *MethodEmitter, m: u32, global: u32, p: u32, coerce: bool) Error!void {
        const out = &self.out;
        const abc = self.abc;
        const traits = &self.domain.traits;
        const count = traits.paramCount.get(global);
        const ty = traits.paramType.get(traits.paramStart.get(global) + p - 1);
        // The parameters with default values (method.ts tells about untyped functions).
        const optional = abc.methodOptionalStart[m + 1] - abc.methodOptionalStart[m];
        const first = count -% optional;
        if (p > first) {
            // A missing optional argument takes its default.
            try out.text("arguments.length < ");
            try out.uint(p);
            try out.text(" ? ");
            const o = abc.methodOptionalStart[m] + p - first - 1;
            if (self.unboxed[p] != 0) {
                try out.text("rt.toNumber(");
            }

            try refs.constant(self, abc.optionalValue[o], abc.optionalKind[o], ty);
            if (self.unboxed[p] != 0) {
                try out.text(")");
            }

            try out.text(" : ");
        }

        if (coerce) {
            try values.convert(self, "p", @intCast(p), ty, .any, self.unboxed[p] != 0);
        } else if (self.bound == .primitives and (ty == self.domain.intType or ty == self.domain.uintType)) {
            // Keep the integer operation visible to the JS engine even
            // when the caller has already converted the argument.
            try values.convert(self, "p", @intCast(p), ty, self.domain.numberType, false);
        } else {
            try out.text("p");
            try out.uint(p);
        }
    }

    // Copies: what a register stands for, written only where needed (method/copies.zig).
    pub const copies_ = method_copies.copies_;
    pub const promotes = method_copies.promotes;
    pub const copied = method_copies.copied;
    pub const literal = method_copies.literal;
    pub const uncopy = method_copies.uncopy;
    pub const setCopy = method_copies.setCopy;
    pub const recount = method_copies.recount;

    /// The builtin type of register r's value now.
    pub fn builtinOf(self: *const MethodEmitter, r: i32) traits_.Builtin {
        return self.domain.builtin(self.regType[@intCast(r)]);
    }

    /// A new method's types: none yet.
    pub fn newTypes(self: *MethodEmitter) void {
        self.types.clearRetainingCapacity();
        self.literalMultinames.clearRetainingCapacity();
        self.literalStrings.clearRetainingCapacity();
        self.heldTypes.clearRetainingCapacity();
        self.heldMethods.clearRetainingCapacity();
        self.heldSlots.clearRetainingCapacity();
        self.typeGen +%= 1;
        if (self.typeGen == 0) {
            // Every 2^32 methods, the stamps of the first generation would match again.
            @memset(self.typeStamp, 0);
            @memset(self.literalStamp, 0);
            self.typeGen = 1;
        }
    }

    /// Class or Vector type t's index in the method's T, given it the next if new.
    pub fn typeSlot(self: *MethodEmitter, t: TypeId) Error!u32 {
        // t is a type of the domain's, which may have more since the tables were sized.
        const count = self.domain.traits.kind.len;
        if (self.typeStamp.len < count) {
            const size = @max(count, self.typeStamp.len * 2);
            const index = try self.gpa.alloc(u32, size);
            const stamp = try self.gpa.alloc(u32, size);
            @memcpy(index[0..self.typeIndex.len], self.typeIndex);
            @memset(index[self.typeIndex.len..], 0);
            @memcpy(stamp[0..self.typeStamp.len], self.typeStamp);
            @memset(stamp[self.typeStamp.len..], 0);
            self.typeIndex = index;
            self.typeStamp = stamp;
        }

        const tu = t.index();
        if (self.typeStamp[tu] != self.typeGen) {
            self.typeStamp[tu] = self.typeGen;
            self.typeIndex[tu] = @intCast(self.types.items.len);
            try self.types.append(self.gpa, .{ .type = t });
        }

        return self.typeIndex[tu];
    }

    /// The index in the method's T of the name multiname `mn` makes of the
    /// pool's string `string`, given it the next if new.
    pub fn literalSlot(self: *MethodEmitter, mn: u32, string: u32) Error!u32 {
        // The tables grow only at a method's first such name: an ABC's methods share a pool.
        const count = self.abc.pool.stringCount();
        if (self.literalStamp.len < count) {
            self.literalIndex = try self.gpa.alloc(u32, count);
            self.literalStamp = try self.gpa.alloc(u32, count);
            @memset(self.literalIndex, 0);
            @memset(self.literalStamp, 0);
        }

        if (self.literalStamp[string] == self.typeGen) {
            const slot = self.literalIndex[string];
            if (self.literalMultinames.items[self.types.items[slot].literal] == mn) {
                return slot;
            }
        }

        const slot: u32 = @intCast(self.types.items.len);
        try self.types.append(self.gpa, .{ .literal = @intCast(self.literalMultinames.items.len) });
        try self.literalMultinames.append(self.gpa, mn);
        try self.literalStrings.append(self.gpa, string);
        self.literalStamp[string] = self.typeGen;
        self.literalIndex[string] = slot;

        return slot;
    }

    /// The index in the method's T of the method by dispatch id `disp` of
    /// type t's prototype, given it the next if new.
    pub fn methodSlot(self: *MethodEmitter, t: TypeId, disp: u32) Error!u32 {
        // A method calls few of them: a search costs less than tables by type.
        for (self.heldTypes.items, self.heldMethods.items, 0..) |ty, d, k| {
            if (ty == @backingInt(t) and d == disp) {
                return self.heldSlots.items[k];
            }
        }

        const slot: u32 = @intCast(self.types.items.len);
        try self.types.append(self.gpa, .method);
        try self.heldTypes.append(self.gpa, @backingInt(t));
        try self.heldMethods.append(self.gpa, disp);
        try self.heldSlots.append(self.gpa, slot);

        return slot;
    }

    // Registers read and written, and texts held for them (method/registers.zig).
    pub const space = method_registers.space;
    pub const reg = method_registers.reg;
    pub const heldLength = method_registers.heldLength;
    pub const regAgain = method_registers.regAgain;
    pub const member = method_registers.member;
    pub const checkedRead = method_registers.checkedRead;
    pub const unpend = method_registers.unpend;
    pub const nameOf = method_registers.nameOf;
    pub const read = method_registers.read;
    pub const unboxedLocal = method_registers.unboxedLocal;
    pub const unboxedTarget = method_registers.unboxedTarget;
    pub const clearRaw = method_registers.clearRaw;
    pub const numberReg = method_registers.numberReg;
    pub const regName = method_registers.regName;
    pub const assign = method_registers.assign;
    pub const src = method_registers.src;
    pub const goto = method_registers.goto;
    pub const readsAt = method_registers.readsAt;
    pub const inline_ = method_registers.inline_;
    pub const hold = method_registers.hold;
    pub const release = method_registers.release;
    pub const clobber = method_registers.clobber;
    pub const releaseAll = method_registers.releaseAll;
    pub const forget = method_registers.forget;
    pub const drop = method_registers.drop;
    pub const reset = method_registers.reset;
};
