// A typed Vector's push of one value and its pop, written in place where
// calls.zig's virtual finds a call bound to one on a receiver typed
// Vector.<int>, Vector.<uint>, Vector.<Number> or a Vector of some type, as
// the runtime's natives do them (packages/runtime's natives/vector.ts): the
// value converted to the element type and appended, the new length its
// result, and the last element removed and given. Anything else is the
// call itself: a fixed Vector, which throws the RangeError, an empty one
// popped, which gives the element type's default, a push of more values or
// of one whose conversion could run AS3 or throw, which the native makes
// the room for first, and a float Vector's or a Vector.<*>'s. The Vector
// classes are final, so that a receiver of one of those types has the
// natives' methods and the runtime's `$a` and `$fixed`.
const std = @import("std");
const Error = std.mem.Allocator.Error;
const domain_ = @import("../../link/domain.zig");
const Domain = domain_.Domain;
const traits_ = @import("../../link/traits.zig");
const TypeId = traits_.TypeId;
const method_ = @import("../method.zig");
const MethodEmitter = method_.MethodEmitter;
const hasBoundEntry = method_.hasBoundEntry;
const refs = @import("../refs.zig");
const values = @import("../values.zig");
const objects = @import("../objects.zig");
const properties = @import("properties.zig");
const u = objects.u;

/// A call written in place, or none.
pub const Access = enum { none, push, pop };

/// The access for the call by dispatch id `disp`, bound to method m, on
/// the receiver in register `src` with `argc` arguments after it: a push
/// of one value whose conversion to the element type runs no AS3, or a
/// pop; none for any other call.
pub fn accessOf(em: *MethodEmitter, disp: u32, m: i32, src: i32, argc: u32) Error!Access {
    if (m < 0) {
        return .none;
    }

    // The method is a Vector class's own, which a Vector of some type has
    // from Vector.<*>: asked first, as most calls are no Vector's and the
    // receiver's kind may take a subtype query.
    const domain = em.domain;
    const holder = domain.traits.methodTraits.get(@intCast(m));
    if (holder == .none) {
        return .none;
    }

    const h = TypeId.of(holder.index());
    const vector = h.isBuiltin(domain.vectorIntType) or
        h.isBuiltin(domain.vectorUintType) or
        h.isBuiltin(domain.vectorDoubleType) or
        h.isBuiltin(domain.vectorObjectType);
    if (!vector) {
        return .none;
    }

    const t = receiverType(em, src);
    const kind = try properties.vectorKind(em, t);
    const class: TypeId = switch (kind) {
        .Int => domain.vectorIntType,
        .Uint => domain.vectorUintType,
        .Double => domain.vectorDoubleType,
        .Object => if (t != domain.vectorObjectType) domain.vectorObjectType else return .none,
        else => return .none,
    };
    if (h != class) {
        return .none;
    }

    const name = as3Name(domain, holder.index(), disp);
    if (name == domain_.URI_None) {
        return .none;
    }

    if (argc == 0 and properties.stringIs(domain, name, "pop")) {
        return .pop;
    }

    // A null check pending on the value would be written in one branch alone.
    const pushes = argc == 1 and
        src + 1 != em.pendingNull and
        properties.stringIs(domain, name, "push") and
        try elementType(em, kind, t, src + 1) != null;
    return if (pushes) .push else .none;
}

/// The element type the value in register `value` converts to when it is
/// pushed onto a Vector of type t and `kind`, where the conversion runs no
/// AS3 and cannot throw; else null. The native, as avmplus' push, makes
/// the room first, so that a value of the wrong class leaves the default
/// there as it throws: its class is checked by the call.
fn elementType(em: *MethodEmitter, kind: properties.Kind, t: TypeId, value: i32) Error!?TypeId {
    const element = try properties.storedType(em, kind, t, value) orelse return null;
    const checked = refs.isClassRef(em, element) and !try values.keeps(em, element, em.regType[u(value)]);
    return if (checked) null else element;
}

/// The type of the receiver in register `src`: the type of the register
/// it copies, if it copies one. The verifier coerces a call's receiver to
/// the class that declares the method, as avmplus does, so that a
/// Vector.<String>'s is Vector.<*> there; the register it was read from
/// still has the Vector's own, which holds the same value.
fn receiverType(em: *const MethodEmitter, src: i32) TypeId {
    const from = em.copyOf[u(src)].orRegister(src);
    return em.regType[u(if (from.isRegister()) from.register() else src)];
}

/// The name of the AS3 namespace's method that traits t bind dispatch id
/// `disp` to themselves, as a string id; URI_None if they bind none.
fn as3Name(domain: *const Domain, t: u32, disp: u32) u32 {
    const traits = &domain.traits;
    const last = traits.memberEnd.get(t);
    var member = traits.memberStart.get(t);
    while (member < last) : (member += 1) {
        const b = traits.memberBinding.get(member);
        if (b.kind == .method and b.index() == disp) {
            const uri = domain.nsUri.get(traits.memberNs.get(member));
            const as3 = uri != domain_.URI_None and properties.stringIs(domain, uri, properties.AS3_URI);
            return if (as3) traits.memberName.get(member) else domain_.URI_None;
        }
    }

    return domain_.URI_None;
}

/// The call of `access` on the receiver in `src`, by dispatch id `disp`:
/// where the receiver is not fixed, a push of the value converted as an
/// element is, or where it is not empty either, a pop; else the call,
/// which throws, or gives the default, as the native does. The receiver
/// is read three times, a register's read, which blocks.zig holds no
/// object in; the value is in both branches, the call's first, which keeps
/// a held text held for the push, a pure number's held text evaluated in
/// either.
pub fn inPlace(em: *MethodEmitter, access: Access, disp: u32, src: i32, m: i32) Error!void {
    const out = &em.out;
    try out.byte('(');
    try em.member(src);
    switch (access) {
        .push => {
            try out.text(".$fixed ? ");
            try call(em, disp, src, m);
            try em.regAgain(src + 1);
            try out.text(") : ");
            try em.member(src);
            try out.text(".$a.push(");
            const t = receiverType(em, src);
            const element = (try elementType(em, try properties.vectorKind(em, t), t, src + 1)).?;
            try values.convert(em, "", src + 1, element, em.regType[u(src + 1)], false);
            try out.text("))");
        },
        .pop => {
            try out.text(".$fixed || ");
            try em.member(src);
            try out.text(".$a.length === 0 ? ");
            try call(em, disp, src, m);
            try out.text(") : ");
            try em.member(src);
            try out.text(".$a.pop())");
        },
        .none => unreachable,
    }
}

/// The receiver's own method m by dispatch id `disp`, up to its
/// arguments, as virtual calls it.
fn call(em: *MethodEmitter, disp: u32, src: i32, m: i32) Error!void {
    try em.member(src);
    try em.out.text(if (hasBoundEntry(em, @intCast(m))) ".$b" else ".$m");
    try em.out.uint(disp);
    try em.out.byte('(');
}
