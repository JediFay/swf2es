# The compiler

## Parsing, linking and verifying

avmplus checks an ABC in three places, and swf2es checks it in the same
three, with the same VerifyError numbers:

1. **Parsing** (`codegen/zig/src/avm2/abc`): everything avmplus rejects while
   parsing that one ABC can decide on its own: counts, pool indices, trait
   kinds and names, class order, a method bound to two owners.
2. **Linking**, when classes are defined: anything that needs classes from
   other ABCs or playerglobal, such as base classes, interfaces, overrides
   and name clashes.
   The ABCs loaded together form a domain (`codegen/zig/src/avm2/link`), which
   interns strings and namespaces across them and finds script definitions
   by qualified name. Builtin ABCs mark their namespace URIs with the API
   version that introduced a name; as in avmplus, user code sees the names
   of its own version and series, so AIR-only and VM-internal names stay
   hidden. The version a domain is reset with picks the series: Flash
   Player's 50 by default, AIR's 51 for an AIR host (the player's `air`).
   Every namespace's version moves into that series as it is interned, as
   `AvmCore::newNamespace` moves it, so a lookup and the binding it finds
   compare versions of one series; in AIR's, a Flash Player version
   becomes the next AIR one (`link/namespaces.ts`). While an ABC loads,
   its classes link to base classes and interfaces defined by earlier
   ABCs' scripts or by its own earlier classes, as avmplus' `AbcParser`
   links them (`link/classes.ts`, `link/typenames.ts`).
   The domain's ABCs are loaded into application domains, a tree whose
   root is 0, as avmplus' DomainMgr keeps them: an ABC sees the names its
   own application domain and its ancestors define, the first from the
   root down, unless the runtime has reported that the domain finds
   another (`found`: what its caches hold, by name or as a type), and its
   module names as `linked` the ABCs it sees, in load order.
   Each class's, script's and activation's traits then lay out their
   members, binding names to slot and dispatch ids after their base's
   (`link/traits.ts`, `link/bindings.ts`). Types resolve later, when a
   class is first used: slot types, method signatures, and the override
   and interface checks that compare them (`link/signatures.ts`). A type
   is the id of a traits, including void and null, or `*`.
   An application domain the runtime has let go of is dropped with its
   descendants (`dropDomain`, `link/lifetime.ts`), and one the host has
   no use for now, as once its ABCs are compiled, is evicted with them
   (`evictDomain`): no other sees their ABCs, which compile no more and
   keep their indices.
   `compact` rebuilds the domain without those ABCs, in a new instance
   of the compiler made ahead, once a move will be due before long, not
   for every compiler, which then takes the old one's place
   (`domainSaveBytes`, `domainLoad`): wasm memory never shrinks, so a
   rebuild in place kept, for good, as much as the dead tables and the
   old and the new ones took together, and over a long session of busy
   real content that loads some 1,500 SWFs, many of them again and
   again, memory went from one doubling to the next. The new instance is
   given what a rebuild reads of the domain, its log and the live ABCs'
   bytes, and its memory is grown at once to what they will hold, by an
   estimate from the tables' rows, so that it holds the live tables and a
   reserve, and the old instance's memory goes with it. It is due when
   the tables come near memory's size, which a load would then grow, and
   the dead ABCs weigh 4 MB, a sixteenth of memory and a quarter of the
   live ones, so that a rebuild of seconds is not done for a few
   megabytes; or when memory is four times what the live ones need, as a
   large compile leaves it; and only where the new instance would take an
   eighth less memory at least, or a rebuild in place would not fit.
   Otherwise, and while there is no new instance, as one that could not
   be made or used, `compact` rebuilds in place only while the old tables,
   the dead and the new fit in memory, once a few more loads would leave
   them no room, for dead ones of an eighth of memory and half the live
   ones, and, with a new instance at hand, only where a move would not
   take less memory, as for a small domain; past that it waits, and
   memory grows only as the loads need it. `usage` tells the estimate, and `compact` asks the same before it
   collects and rebuilds; a host calls it when it has time, as the player
   does when idle. A rebuild
   links the live ABCs again, in their places, and does again, where it
   happened, what the domain has logged: each finding recorded, and the
   first answer to what resolves lazily, a traits' types, a method's
   signature, an ABC's first verification and the scopes it finds. Those
   see the ABCs there were when first asked; an ancestor may define the
   same name since, which a lookup would find now. So a live ABC links,
   resolves and compiles as it did, since no ABC let go of was ever seen
   by it, and none of what the others took is left, the names only they
   spelled included. It goes a part at a time (`domainRebuildStep`), the
   garbage of each collected before the next, as a module's parts are:
   verifying every ABC again in one call took more memory than the
   tables. A rebuild of a large application's domain takes seconds, its
   verifications most of them, so a host that goes on meanwhile, as the
   player does, calls `compactStep` rather than `compact`: the move then
   goes a part at a time in the spare instance, given a few milliseconds
   a call, from a snapshot of the domain (`domainSaveBytes`), while the
   host goes on compiling in the old one, whose calls that change the
   domain are journaled as for recovery from a panic (`createCodegen`'s
   journal) and replayed into the spare once it has rebuilt, a compile's
   verification a part at a time as the rebuild's are
   (`replayEntryStepped`, `replayEntryStep`), the calls after it waiting,
   and a long method's verification in both across parts, its decoder
   paused before an instruction and going on from there in the next;
   caught up, the spare takes the old instance's place, and the snapshot
   and the calls since are the checkpoint and journal recovery starts
   from. A revival
   meanwhile of a domain evicted before the snapshot is journaled with its
   ABCs' bytes, which the spare's rebuild let go of. The move is given up,
   the old instance going on as it was, if the spare panics, runs out of
   memory or refuses a part, or a call cannot be journaled, or the domain
   is reset, recovered or rebuilt in place meanwhile; `usage` counts the
   moves and why each was given up. Only a small domain is rebuilt in
   place by `compactStep`, in one call. An evicted domain is
   revived (`reviveDomain`) with its evicted ancestors, the first a child
   of a live domain, given their ABCs again if a rebuild let go of them:
   one rebuild links them in their places, their log done again with
   them. That rebuild, needed once any rebuild has been since they were
   evicted, links every live ABC again, as long as a compaction's, so a
   host that goes on meanwhile asks for it `stepped`: a large domain is
   then revived by a move, as `compactStep` compacts, whose spare loads
   the snapshot with the evicted domains made live and their ABCs given
   (`domainLoadRevive`), so that its one rebuild revives and compacts at
   once; the domain stays evicted in the old instance until the swap,
   `isLive` telling when it is live, and the snapshot carries the
   revival, so recovery's checkpoint revives it too. A move that only
   compacts takes the revival into its load if its spare has not begun
   to rebuild and the revival's chain of evicted domains is the one its
   snapshot has, and is given up for one that revives otherwise; one
   that revives leaves a revival it cannot take to the next move. A
   revival's ABCs are the chain's when it was asked for: those of
   domains revived since, which the snapshot holds live, are left out,
   and a revival whose chain an eviction lengthened is let go of, the
   host asking again with its bytes. A domain the load revived that no
   revival wants by the swap, its revival's domain dropped, is evicted
   in the spare before it takes the old instance's place. A revival
   whose move fails is done in place when asked for again, as is one of
   a small domain (under 4 MB of live weight, the chain's ABCs counted
   at their weight) or one that needs no rebuild, and so is one asked
   for without `stepped` while its move is under way, which finishes
   the move. `reset` counts an epoch, which `dropDomain` checks, so that a
   drop meant for a domain of before a reset does nothing.
3. **Verifying a method**, when it is first compiled: its signature's types
   and its bytecode.

An ABC with errors in more than one stage may report a different first
error than avmshell. Well-formed ABCs are unaffected.

## Compiling a method

Each method goes through the same steps, in `codegen`:

1. **Decode** (`abc/code.ts`): the reachable instructions, as the avmplus
   verifier reads them.
2. **Verify and build the IR**, as avmplus' `Verifier` does its checks,
   with its VerifyError numbers (`abc/code.ts`; each instruction's checks
   `abc/verify.ts`, its types `abc/typing.ts`, and for finding, getting,
   setting and calling properties `abc/properties.ts`; branch and handler
   targets and their entry states `abc/targets.ts`). A first pass keeps a frame state per block
   (the locals, scope stack and operand stack, each value with its type,
   whether it is known not null, and whether it is a with scope), merges it
   where control flow joins, and walks a block again when its entry state
   changes, until none does. avmplus knows a value not null after a null
   check of it, but not the local it copies, so a frame state also keeps
   which locals are neither null nor undefined at run time: checked since
   they were last set, as a copy of them on the stack was, or compared with
   a `pushnull` or `pushundefined` (`==`, not `===`; a value only typed
   void, as a native's result, may be anything) or tested true where a
   branch goes on, on every path in; a handler gets the locals as they were where its range threw.
   That takes away only checks that cannot fail, and changes no type the
   verifier sees. Nor does what a frame state keeps of an untyped value:
   the type it had before a `coerce_a` made it `*`. ASC writes `a || b`,
   `a && b` and `c ? a : b` with a `coerce_a` on one branch only, so the
   verifier joins the two as `*`, and the conversion after the join, to
   the type of what is assigned, is one from `*`: a call of the runtime
   for a class, though both branches hold one. What a `*` is known to be
   of is joined where control flow joins by the verifier's own rule
   (`findCommonBase`: a class with the same class, a base they share,
   `null` with a class; `int` with `uint` is `Object`), and copied with the
   value through locals, `dup` and `swap`. Only a conversion reads it: the
   row before a conversion's tells the emitter the register's type, and
   the conversion is then one from that type, no code where it changes
   nothing. A `float` is never kept, which a register holds raw where it is
   typed one and boxed where it is `*`. A second pass walks the blocks in code order
   with their final states; there `newclass` and `newfunction` capture the
   scope chains the methods they create run in, and the same pass will
   write the IR, so what is compiled is exactly what was verified. An ABC's
   methods are verified from its scripts outward, as each becomes
   creatable; methods nothing can create are never verified, as in avmplus.
   Only a body that may create a function or a class is verified before
   the module's methods are written, for the scope chains it captures, and
   without its IR: its code read in order holds a `newfunction` or
   `newclass`, or something that reading cannot vouch for, as a branch
   into an instruction (`abc/code/verifier.zig`'s `mayCapture`). Each
   other reachable body is verified by the decode that writes its IR, as
   the module's methods are written, rather than decoded twice; it
   captures nothing, so nothing verified before it waits on it, and its
   VerifyError and IR are what verifying it first gave. What that decode
   resolves is logged after the ABC's verification, so every verification
   the log records leaves the same bodies, a rebuild's and a replay's
   too, and so does again what the compile's did, in its order.
   Where avmplus changed after the oracle's avmshell was built, swf2es
   follows the newer Flash Player: since PSIRT 3037, a method that can
   throw into a handler needs `max_stack` of at least 1, which the
   oracle's avmshell does not check.
3. **The IR** (`ir/ir.ts`) is register form with types, not SSA. A
   register is an index into the verifier's frame: locals `l_n`, then scope
   entries `sc_n`, then stack slots `s_d`, so `getlocal1; getlocal2; add;
   setlocal3` is `s0 = getlocal1 l1; s1 = getlocal2 l2; s0 = add s0 s1;
   l3 = setlocal3 s0`. An instruction reads consecutive registers and
   writes one, with the verifier's type there (`int`, `uint`, `Number`,
   `Boolean`, `String`, a class, `null`, `*`) and whether it is known not
   null. Each block keeps its entry state, so a lowering can follow every
   register's type: `add` then `convert_i` on two `int`s is `(a + b) | 0`.
   The instructions are what avmplus' verifier tells its code generator:
   the ABC instruction, or the verifier's decision made explicit, as a
   slot bound early (`getslot`), a method called by dispatch id
   (`callmethod`), where a name was found (`getscopeobject`,
   `getouterscope`, `finddef`, the global scope), and every coercion and
   null check. V8 does SSA-level optimization on the JavaScript anyway.
   The tables are flat, like the parser's, and reused across methods.
4. **Control flow** (`emit/structure.ts`). First a per-method dispatcher
   (`for (;;) switch (block) { ... }`), which handles any control flow,
   irreducible or obfuscated included. Then structured JavaScript (loops, `if`,
   labelled `break`) from the dominator tree for the reducible code compilers
   emit, falling back to the dispatcher. Conformance tests check that both
   give the same results.
5. **Emission** writes JavaScript as ASCII into a growable byte buffer: no
   JavaScript strings, and names are copied straight from the ABC, every
   character past ASCII a `\u` escape (`output.ts`), so that V8 keeps a
   module's source one byte a character; a single character past U+00FF
   would make it keep the whole source two. A
   method's frame, its entry checks and how it reads and writes registers
   are `emit/method.ts`'s; its blocks, written an instruction at a time,
   `emit/blocks.ts`'s, and its handler regions and catch
   `emit/handlers.ts`'s. Its instructions are `emit/instructions.ts`'s,
   those of the object model (scopes, properties, calls, construction)
   `emit/objects.ts`'s; arithmetic, comparisons and conversions
   `emit/values.ts`'s, domain memory `emit/memory.ts`'s, how types,
   namespaces and constants are named `emit/refs.ts`'s, and the module
   around the methods `emit/module.ts`'s.

### Generated code

Each ABC compiles to one ES module. Every method becomes a JavaScript
function whose registers are `var` variables, and whose blocks are
structured JavaScript, as Norman Ramsey's "Beyond Relooper" translates a
reducible control-flow graph by its dominator tree:

- a loop header (the target of a back edge) is `L3: for (;;) { ... }`;
- a merge node (more than one forward edge in) is a labelled block,
  `L5: { ... }`, followed by its own code;
- a branch to a loop header is `continue L3`, to a merge node `break L5`,
  and to a block it is the only way into, that block's code in place;
- what a loop goes on to outside it (a block, or the rest of a block after
  its last conditional branch) is written after the loop, which the branch
  leaves by `break L3`, or, for each exit but the first, by a `break` out
  of a labelled block around the loop: `L5: { L3: for (;;) { ... } ... }`.
  V8's Turbolev keeps a Number a loop carries unboxed only where nothing in
  the loop reads it as a value, as a `return` inside it does;
- every path ends in a branch, return or throw, so nothing falls out of a
  loop or through a case.

A block starts only where something branches to, so a conditional branch
may be in the middle of one; it is then an `if` whose body branches, and
the block goes on after it.

An exception handler's block counts as entered from every block its
range covers, so it is a child of the block that dominates them all, and
is written as a merge node is, with a `try` inside the labelled block:
`L7: { try { ... } catch (e) { ...; break L7; } }`, then the handler's
code; how its `catch` finds the handler is below.

Where that translation does not apply, a dispatcher runs the blocks:
`for (;;) switch (b) { case 0: ...; b = 2; continue; }`. It handles any
control flow: an irreducible graph (a loop entered in more than one
place), or handlers whose `try`s cannot enclose the code they cover, in
the order avmplus looks for them. With handlers, the whole loop is in
`try`/`catch`; the catch picks the handler covering the throwing
instruction, matches the exception's type, and continues at its block
with the exception as the only stack value, or rethrows.

Scope and stack registers that only copy another register or a constant
are not written: a `getlocal`, `dup`, `getscopeobject`, `getglobalscope`,
the IR's nip, or a `pushscope` of a local leaves its register a copy, read
as what it copies, until that changes. A forward dataflow over the blocks
(`emit/copies.ts`) finds the copies each block is entered with on every
way in, a loop's back edges included, so a branch writes only the copies
its target does not know; locals are always written, so a handler, which
starts with none, finds them as they are wherever its range threw. A value
the next instruction only moves to a local or a scope (a `setlocal` or
`pushscope`, after conversions that change nothing) goes there straight;
one it duplicates to set a local (`dup; setlocal`) goes to the local, and
the stack register is its copy. A conversion that changes nothing writes
no code.

The code is written short where that costs nothing at run time:
`undefined` is `void 0`, and a return of it a bare `return;`, each of
which V8 compiles to the same bytecode as `undefined`; and registers a
run of `kill`s or `popscope`s leaves undefined are one statement,
`sc2 = sc1 = l3 = void 0;`. A method's code is not indented: it was
not nested by its blocks either, only shifted, a tenth of a module's
bytes; each statement keeps a line of its own, for stacks, the source
map and a debugger's steps.

A null check is `r ?? nn(r)`, where `nn`, the module's, throws the
runtime's TypeError for the value, 1009 for null and 1010 for undefined.
It is made where the instruction it checks for reads the register, when
that instruction reads it before doing anything that can throw or be
seen, as a property's get, set or call does: `s0 = (s1 ?? nn(s1)).$2`,
`rt.getProperty(l1 ?? nn(l1), M[3])`. Otherwise, as when a conversion
of an argument comes between, it is a statement of its own, `s1 ??
nn(s1);`. A method's count of arguments is checked first, as avmplus'
`argcOk` does, and its ArgumentError 1063 thrown by the module's `ac`:
`if (arguments.length - 1 >>> 0 > 2) ac(1, arguments.length);` for one
to three. Neither `nn`'s frame nor `ac`'s is named with a `$`, so the
stack a host is shown starts at the method, as before.

A public `length` read on a value typed `*` or Object tells a string
first, whose length is read in place: `typeof s1 === "string" ?
s1.length : rt.getProperty(s1 ?? nn(s1), M[3])`. A string has no other
property, its class's getter cannot be replaced or hidden, and the
lookup costs several times the read; the value is read from its
register, so an expression is evaluated once.

A call the verifier binds (`callmethod`, a bound setter) has coerced its
arguments to the callee's parameter types and passes a count the callee
takes, as avmplus' JIT coerces at the call site. So a method of some
traits with a parameter of a class's type, the costly coercion on entry
(`rt.coerceTo` for anything but the class's own instances), and with no
rest, `arguments` or float parameter, is written as two functions in its
factory: `$C_m$u`, its code, taking its parameters as given, and `$C_m`,
its checked entry, which counts and coerces them as above and calls the
other. The factory gives the checked one, with the other on it as
`$bound`, and the runtime keeps that under `$b<id>` beside `$m<id>` (the
method itself where it has none). Bound calls of such a method call
`$b<id>`. Calls through `*`, closures and `apply` use `$m<id>`.

The compiler also gives a method both entries when it takes one or more
required parameters and the parameters and return value are all `int`,
`uint`, `Number`, `Boolean` or `String`. Optional parameters, rest,
`arguments` and constructors are excluded from this rule. Requiring a
primitive result avoids a second function for every setter. The bound
entry keeps `| 0` on signed integer parameters and `>>> 0` on unsigned
ones so a JavaScript engine can see the integer arithmetic even when a
sum overflows. Both rules use the signature alone, so the module that
defines a method and those that call it agree.

`callsuper` of a name the base class binds to a method, given a count
the method takes, is bound as avmplus' JIT binds it (`OP_callsuperid`):
its arguments are coerced at the call site and the base's method called
directly, `sup.$it.proto.$b<id>.call(this, ...)` (`$m<id>` for a method
with no entry for bound calls). Any other count, and a name bound to
anything else, goes by name through `rt.callSuper`, as before.

`getsuper` and `setsuper` are bound the same way, as avmplus' JIT binds
them: a name the base class binds to a slot is read as a field, and a var
written as one, its value coerced to the slot's type; a getter that takes
no arguments, and a setter that takes one, is the base's method called
directly, the setter's argument coerced at the call site. A write of a
const, or of an accessor with no setter, is no code at all: avmplus' JIT
drops it without an error, where its interpreter, which runs the static
initializers, throws ReferenceError 1074, as `rt.setSuper` does there.
avmshell interprets other methods too, which throw there the same and
are not modelled, their writes dropped here: one whose frame is too large
for the JIT to be tried on (`CodegenLIR::jitWillFail`, over about 2,048
entries), one its JIT failed on, and one under OSR until it is compiled,
which the oracle's avmshell has off.
Any other name, a method's among them, goes by name through `rt.getSuper`
and `rt.setSuper`.

A class's instance initializer has the two entries too under the rule
for class-typed parameters. The runtime keeps the second as `$binit` beside `$init`.
`super(...)`, whose arguments the verifier coerces to the base's
constructor, calls it; and so does `new` of a known class constructed in
place (see below), whose arguments the emitter coerces there to the
constructor's parameter types, as avmplus' JIT coerces them for a
constructor it binds, where the constructor takes the count. What else
constructs the class, `rt.construct` and its hooks among it, is given
the arguments as they are and calls `$init`.

A call through an interface coerces its arguments to the interface
method's signature, which the class's method has too (avmplus refuses a
class whose method does not match, VerifyError 1053), but the class may
place the method at any dispatch id. So each class that implements an
interface has an alias of its `$b<id>` for each of the interface's
methods, under one name for all classes, made from the method's name and
namespace (`"$i0.5:Shape:area"`: the namespace's kind, its URI's length,
the URI and the name). The module lists them in the class's descriptor
(`aliases`), and `newClass` sets them on the prototype with its methods,
before any instance exists, so that the prototype's shape is fixed from
then on; a class inherits its base's aliases, and lists those its own
methods override and those of interfaces its base does not implement. A
call given no more arguments than the method declares is then
`o["$i0.5:Shape:area"](...)`: a named property, which a site that sees
several classes keeps polymorphic in the engine, where keys that differ
by class make it megamorphic. A private namespace is not compared by its
URI, so a member in one has no alias, and its calls are
`o[rt.interfaceKey(T[k], disp, o)](...)`: the runtime finds the `$b<id>`
the class binds the interface's name to once for each class and
interface, and keeps it on the class's traits, the last interface apart.
More arguments, which a rest parameter takes, go by name through
`rt.callInterface`, as the class's method counts them.

Each module has a source map (version 3) from the ABC's `debugfile` and
`debugline`, where an ABC compiled with them has them (asc's `-d`): the
method emitter marks where the code for each AS3 line starts as it writes
it, and the map finds the marks' lines and columns in the module. A block
starts with the line the instructions before it in the ABC left, and code
after a block written in place inside another goes back to the other's.
With it, stacks name AS3 lines and a debugger steps through the AS3;
`node tests/conformance/debug.ts <case> --lines` compiles a case with `-d`
to try it.

The IR's types decide the JavaScript from the start where that is simple:
`int` arithmetic ends in `| 0`, `uint` in `>>> 0`, a slot bound early is a
field access, a method bound early a direct call, a coercion to a class
`rt.coerceTo` (no builtin for the runtime to look for), and a typed
Vector's element `rt.vectorGetInt` and the like, one for each kind of
element, so that each sees one kind of array. A domain memory load or
store at an `int` or `uint` address is in place, on the runtime's view
of the memory, a DataView whose own range check rejects the addresses
avmplus rejects; a method that has one is in a `try` whose `catch` makes
the view's RangeError avmplus' 1506 (`rt.memoryError`, and `rt.caught`
for the method's own handlers), so no caller sees the view's. A second
check of its own made each access cost twice, and the code of a large C
function too long for V8 to optimize (60 KB of bytecode). Other
addresses go through the runtime (`rt.li32` and the like). Anything typed
`*` goes through the runtime, which does what avmplus does at run time.

`obj[k]`, a name whose only part from the stack is the key, is emitted by
the key's type, as avmplus' JIT chooses its helper by it. A number's is
`rt.getIndexed` and `rt.setIndexed`, which read and write an element, or
a dynamic object's property, by the number and make no name; a String's
is the name it makes (`rt.runtimeName`), kept for the strings a site
repeats; a string the code itself holds, `obj["name"]`, makes the same
name each time, so the method has it in its table T
(`rt.literalName(M[k], "name")`), made once as the module loads, with a
cache as the module's own names have. A key of any other type, `*` among them, is `rt.getKeyed` and
`rt.setKeyed`, which look at the value: a number goes the number's way,
an object that a Dictionary has as a key is read and replaced by itself,
and anything else, a QName and a Dictionary's key not yet there among
them, makes the name. `delete obj[k]` with such a key is
`rt.deleteKeyed`: a Dictionary drops an object by itself, held or not,
with no name made, and anything else is deleted by the name it makes. A
name without a public namespace is a name
whatever the key, so `d.ns::[object]` is no Dictionary key there. A
script's and a class's initializer, which avmplus interprets, keep the
name made of the key, by which a Dictionary is asked for an object under
any name, as avmplus' interpreter asks it; and an int key of an object
is an element there by a name without a public namespace too
(`rt.getInterpreted` and `rt.setInterpreted`), where the JIT throws. A name made
at run time records what made it (`Multiname.made`), for a Proxy, which
avmplus hands a number as its string and anything else as a QName.

Two ints or uints multiplied and the product made an int or uint by the
next instruction, in the same block, are `Math.imul`: avmplus' JIT
multiplies them as ints (`CodegenLIR::coerceNumberToInt`), which wraps,
where the double product loses the low bits past 2^53, and compiled C
such as Crossbridge's depends on it. Its interpreter multiplies doubles,
and it runs the static initializers, scripts' and classes', so those
stay double products. The JIT also wraps a product that reaches the
conversion later in the block or through a local, which swf2es does not
follow yet; `int-multiply.as` keeps to the forms it does.

### The object model

An AS3 object is a JavaScript object made from its traits' prototype,
which `newclass` builds from the module's layout:

- **Each class has a constructor of its own**, a plain JavaScript function
  the module makes (`make`, see below) and `newclass` gives the traits'
  prototype, so that the prototype, and all that is read through it, is
  as it was. It is named as a stack trace names the class
  (`flash.geom::Point`), as a heap snapshot and the console show the
  class's objects. It sets `$d` and every slot, and every allocation of
  the class calls it: `new` in compiled code as `new $c.$K()`, and the
  traits' `instance()` for rt.construct, allocate, the natives and AMF,
  so the class's objects take one hidden class, made in one allocation.
  V8 inlines a constructor called by name at the site and removes an
  object that does not escape, which it could not do while every class
  was made through `instance()`'s Object.create, one site for all of them:
  `new` of a class of a few Number slots took about half the time, in
  Chrome 159, of objects kept or dropped alike. A class whose objects a
  hook allocates (display objects, Error, ByteArray, Array, Vector and the
  rest) keeps that hook, and has no constructor (`$K` null), which `new`
  takes as its cue to call `instance()`, as does one with a slot past
  `SPILL_SLOTS`: a constructor that returned what the hook makes cost
  `new` of a Sprite a tenth more, an object thrown away and a call
  through each class's own function. Object, Class and Function have
  none either: the runtime makes their objects everywhere (object
  literals, closures, classes), and a constructor of their own slowed
  every `for each` of the enumeration benchmark by a few per cent. An
  allocation path left on another shape would undo it, as the sites that
  read the objects would see two hidden classes; so `newclass` makes the
  constructor before the class's prototype, which is an instance of the
  class for Date and RegExp (`tests/unit/player/class-constructors.test.ts`
  checks that every path gives one).

- **Slots** are fields named by slot id (`$0`, `$1`, ...), set to their
  initial values when the object is made, so an early bound slot is one
  property access and cannot collide with any dynamic name. They are set by
  name, by a function the module has for each traits (`fill`, see below):
  V8 makes an object a dictionary once stores by a computed key give it a
  seventeenth property, and every access to it a lookup. The function sets
  the slots highest first, the base's included, so a class's objects keep
  one shape, and as each class has its own, its stores see that shape
  alone and stay inline. It is code in the module, not made from text at
  run time, so a page without 'unsafe-eval' runs it too. Objects of a class
  of 24 slots were made nine times as fast so, and read four times as
  fast; of 5 slots, made a third faster. In a straight-line instance method
  doing numeric arithmetic, the compiler can keep a repeatedly read
  numeric slot of `this` in a local. The first read initializes it. Any
  store to that slot, including through another receiver, disqualifies it.
  Calls and operations that might invoke user code disqualify the method.
- **Methods, getters and setters** are on the prototype, named by dispatch
  id, so `callmethod` is a direct call and overriding is JavaScript's own
  inheritance: `$m<id>`, and `$b<id>` for calls the verifier bound (see
  above).
- **`new`** of a class found in a slot is done in place where the class
  only allocates and initializes (no construct hook, not an interface,
  not uninstantiable, which the runtime marks `$new` on the class): its
  constructor, `new $c.$K()` (its traits' `instance()` where `$K` is
  null), then its `$init` called with the arguments
  as they are (`$binit` with them coerced, see above), so each site's
  allocation and constructor can be inlined. The slots are set before the
  AS3 constructor runs, the bases' too, so code before `super()` reads a
  base's slots at their initial values, where avmplus sets each class's
  own as its constructor starts and a base's read 0 or null until
  `super()`. Anything else goes to `rt.construct`; a
  slot still empty, where avmplus' JIT binds the constructor (it takes
  the count, outside static initializers, which avmplus interprets), is
  null checked first, TypeError 1009 as avmshell's, not 1007.
  `super()` calls the base's `$init` (or `$binit`) directly.
- **Dynamic properties** of dynamic classes live in their own map, apart
  from slots and methods.
- **Names**: each traits has its own bindings by namespace and name, and
  a lookup goes on to its base's, as avmplus' does. The runtime's multiname
  lookup (getproperty, setproperty, callproperty with a name that did not
  bind early) searches as avmplus does: bindings, then dynamic properties,
  then the AS3 prototype chain, which each object reaches through `$p`.
- **Inline caches**: each multiname a module makes keeps what its lookups
  found on the traits of the objects they were made on, for up to eight
  traits (`property-cache.ts`): the binding, as the slot's field and type, the
  getter, setter or method, or that it is a dynamic property's. The next
  get, set or call of the name on an object with those traits does that
  directly, which is what the lookup would decide, since that depends only
  on the traits and the name, whose namespaces and versions are fixed. A
  dynamic property's entry, a sealed object's too, still looks for it on
  the object, then on its prototypes, and leaves what neither has to the
  full lookup. Describing traits, and setting up a class's or script's
  methods and hooks, bumps an epoch that empties every cache, and so does
  a Loader's unload. An entry holds its traits and
  their code, so emptying drops those references at once, not as the name
  is next filled: otherwise a name the main SWF used on a loaded SWF's
  objects would keep that SWF alive after its unload. A name that has
  replaced 16 entries keeps the ones it has until the epoch moves, as a
  name seen on more traits than it keeps would otherwise replace one on
  every miss; what it then finds on other traits is kept on those traits,
  by name (`Traits.manyTraitsEntries`), and emptied with the rest, so that
  `x`, read on every display object, is not left to the full lookup on the
  class a loop reads it on. A primitive's bindings are cached by its
  class's traits, not its prototype's properties. Not cached: a name made
  at run time, a name a hook resolves (a Proxy's, XML's), an element's
  index and a Dictionary's key. A findproperty the compiler could not bind, in a
  function whose captured chain it could not type, keeps on that chain
  which of its objects binds each name (`ScopeFinds`), for the epoch, if
  the chain has no with scope, which has names by its properties too.
- **A class object** is an instance of its static traits, whose base is
  Class's instance traits; it holds its instances' traits (`$it`) and its
  AS3 `prototype`. Class is dynamic, so class objects are, as the builtins
  need (`String.fromCharCode = function ...`).

Values are JavaScript's own: `undefined`, `null`, numbers for `Number`,
`int` and `uint`, booleans, strings. AIR's scalar `float` uses `FloatValue`
with a binary32 payload, rounded by `Math.fround` when produced. The tag
preserves its identity through `*`, calls, properties and arrays: AIR treats
`float(1) === Number(1)` as false. Two float operands produce a rounded float;
a mixed float/Number operation produces Number. Known Number arithmetic
keeps its direct JavaScript operators. Float values crossing method and
object/array storage boundaries use small tags; zero, negative zero and NaN
are shared. Locals known to hold floats at every use, and float temporaries
within a basic block, keep their payloads as JS numbers, with `Math.fround`
at float operations. Live temporaries crossing control-flow edges are boxed;
locals with mixed or unknown types keep the general tagged representation.
Typed float-vector accesses also read and write unboxed payloads.

AIR ABC 47.16 and above insert one scalar float pool after the doubles;
current AIR omits the experimental Tamarin float4 pool. The scalar
`pushfloat`, `convert_f` and `unplus` instructions are version-gated, and
`float4` instructions remain rejected. The separate builtin `floatLibrary`,
generated from `as3/builtin/src/float.as`, declares the primitive beside the
Flash builtins without replacing them. The player and CLI load it once on demand
when AIR float bytecode is encountered, before adding any ABC of that SWF;
direct compiler/runtime users can supply
`avm2.floatLibrary` as a builtin after `builtin.abc`. AIR's AMF3 float and
float-vector markers are preserved, including signed zero and NaN. The
`air-float` player case holds AIR's reference traces; its source is under
`tests/conformance/cases/air`, outside the avmshell-only runner.

A namespace value is the runtime's
interned namespace, whose class is Namespace. Arrays and most Vectors keep
their elements in a JavaScript array, `$a`. For `Vector.<float>`, `$a` holds
a `FloatVector`: a `Float32Array` buffer, a logical length and spare capacity
grown by about 1.5x. Explicit-length construction allocates exactly that
length; setting length to zero releases the buffer. Dynamic reads and
callbacks box their float values, while enumeration, JSON and AMF respect
the logical length and float identity without storing a tag per element.
A script's global object is an instance of its traits like any other.
Errors thrown by the runtime are AS3 `Error` objects with avmplus'
error numbers. Their messages are the release player's, as avmshell's
are: `Error #1009`, and nothing more, since AS3 can read and print them.
With the runtime's `debugger` option they are the debugger player's,
`Error #1009: Cannot access a property or method of a null object
reference.`, and `System.isDebugger` is true.

### Modules and the bootstrap

The compiler computes every traits' layout, so a module states it and the
runtime never derives one. An ABC's module exports a function of the
runtime, `rt`, that returns:

- **names**: the ABC's namespaces and multinames as runtime objects,
  interned by the compiler's rules (kind and URI, API version, a private
  namespace per ABC entry);
- **methods**: a factory per method, `(scope, sup) => function (...) { ... }`,
  so that each `newclass` or `newfunction` binds the scope chain it
  captured, and a class's methods the base class their super instructions
  use; a factory names only the parameters its method uses, `() =>` for
  one that uses neither; one whose method has an entry for bound calls is
  a block declaring both entries that returns the checked one;
- **traits**: for each class, its base class and interfaces by name,
  resolved when the class is created as avmplus resolves them, its own
  bindings by namespace and name, its slots' defaults, and its methods,
  getters and setters by dispatch id; and, for traits of up to 1000 slots,
  `fill: (o, v) => { o.$n = ...; ... o.$0 = ...; }`, which sets a new
  object's slots, its base's too. A value is a literal where it is one
  however the module is compiled, a type's default or a constant of the
  module's own ABC; a namespace, or a base's constant from another ABC, it
  takes from `v`, the runtime's initial values by slot. Traits without one,
  a catch scope's or past 1000 slots where V8 keeps no object fast, are set
  by key. A class's instance traits of up to `SPILL_SLOTS` (900) slots also
  have `make: (v, D) => ({"pkg::Name": function () { this.$d = null;
  this.$n = ...; ... }})["pkg::Name"]`, which makes the class's
  constructor, named by its key, from the same values; a dynamic class's
  takes `(d)` and sets `this.$d = d ?? new D()`, a new DynamicProperties
  unless `instance()` passes one;
- **scripts**: each script's traits and initializer, run the first time
  something asks for a name it defines, as avmplus runs them.
- **hash** and **linked**: the hash of its ABC and of the ABCs loaded
  before it that its application domain sees, in order (`domainLinked`). Its layouts depend on
  those ABCs, so the runtime refuses to load it after any others.

The runtime starts with builtin.abc, then the ABCs that follow it (for
avmshell's programs, shell_toplevel.abc):

1. make the traits of Object, Class and Function, empty, before any module
   loads: global objects and class objects are made with them as their
   bases before their classes exist;
2. load the builtin modules: their scripts' names become visible, and
   nothing runs;
3. run a script the first time a name it defines is looked up (`finddef`,
   `findpropstrict`, `getlex` of a global name, a coercion to a class) and
   the entry point, the last script, of each module that is not a builtin,
   as avmshell does.

The first lookup of any builtin name runs the builtin script that defines
Object, Class and Function. Its `newclass` of Object fills in Object's
traits; class objects made before Class exists already inherit from
Class's traits, so they see its bindings and prototype once it does. A
coercion to Object, Class or Function checks against their traits, so it
works while they are being made, as avmplus' does.

A native method is bound by its class's and its own qualified name, as
avmplus binds its C++ ones: `"Math.floor"` for a static method,
`"String#indexOf"` for an instance method, and the name alone for a
script's function; accessors as `"get:"` and `"set:"` names, and a name
outside the public namespace with its namespace's URI, `"uri::name"`. A
native the runtime lacks throws an error naming it when called, not when
loaded. The natives reach a runtime as a record by name, or as a provider
`(rt) => natives` that the runtime calls on itself once it is made, so
that a module of natives can close over the runtime it serves, as a class
of natives written with `registerNativeClass` does.

Generated methods follow one calling convention. A slot is the field `$n`,
by its slot id from 0, and a method, getter or setter is `$mn` on the
prototype, by its dispatch id (`$bn` too, for bound calls); dynamic properties are kept apart from
both. A method of a primitive receiver is called through its class's
prototype, `(T[k] ??= rt.prototypeOf(int).$mn).call(x, ...)`, which the
calling method keeps in an entry of its table T from the first call on:
the prototype has it for good once the class is set up, and is not
there to read it from when the module loads. A String's `length`, its
only getter, is read from the string itself, and its `AS3::charAt` and
`AS3::charCodeAt` by a number, or by nothing, are the string's own
methods, as the natives call them. A `flash.utils.ByteArray`'s reads and
writes of a fixed size (`readFloat`, `writeInt`, `readUnsignedByte` and the
rest of `emit/objects/bytes.zig`'s table) are written in place on a value
typed ByteArray or a class below it: a read as `(($y = b.$bytes)?.direct
=== true && ($p = $y.position) + 4 <= $y.length ? ($y.position = $p + 4,
$y.view.getFloat32($p, $y.littleEndian)) : b.$m5())`, and a write as
`(($y = b.$bytes)?.direct === true && (($q = ($p = $y.position) + 4) <=
$y.length || $q <= $y.room && ($y.length = $q, true)) ? ($y.position = $q,
$y.view.setInt32($p, v, $y.littleEndian)) : b.$m12(v))`. That is what the
native does, on the ByteArray's own buffer and view, where a read's bytes
are all below the length and where a write's are, or the buffer has the
room for them; where they are not, the native is called, which throws the
EOFError or grows the ByteArray. The runtime's `direct` is false for a
ByteArray whose class overrides one of those methods, which is then called
as before, and its `room` is the buffer's length only while raising the
length is no more than storing it: 0 for bytes a worker shares, whose
length is the shared memory's, for the domain memory, which is told when
its length changes, and for a buffer something else bounds. The native's
own write takes the room the same way. A write's value is in both
branches: a held text of over 32 bytes is bound first, `($v = ..., ...)`,
which its being pure allows, and a shorter one is written twice, which
measured faster than binding it. A
method's own scope
registers and the chain it captured are passed to the runtime together
when it looks a name up or creates a function or class, with a bit per
scope for the with scopes.

In a method with exception handlers, the handlers' ranges split the code
into regions, and the variable `t` holds the region of the instruction
running, set only where it changes. Each handler's `try` encloses the code
its range covers, and maybe other code; its `catch` takes the exception
only if `t` is one of its regions and the exception's type matches, and
otherwise rethrows it to the next `try` out. The `try`s covering each
region are open innermost first in the order of the ABC's table, so the
handler that gets an exception is the first in the table that covers the
instruction and matches, as avmplus finds it. It gets the exception as its
only stack value; with no match, the exception goes on to the caller. The
emitter checks that order as it writes each block, and writes the method
with the dispatcher where it does not hold: one `try`/`catch` around the
loop, whose `catch` tries the handlers covering `t`'s region in the
table's order and goes on at the first match's block.
