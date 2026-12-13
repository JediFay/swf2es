// Array#AS3::push across 0, 1, 2, and 3+ arguments, undefined arguments,
// sparse arrays, untyped calls, dynamic and sealed subclasses, method
// closures, Function.length, and generic Array.prototype.push.
package
{
	public dynamic class DynArray extends Array
	{
	}

	public class SealedArray extends Array
	{
	}
}

use namespace AS3;

function catchErr(label:String, f:Function):void
{
	try
	{
		trace(label, "ok", f());
	}
	catch (e:Error)
	{
		trace(label, e.name, e.errorID, e.message.indexOf("0") >= 0, e.message.indexOf("SealedArray") >= 0);
	}
}

var a:Array = [];
trace("push0", a.push(), a.length);
trace("push1", a.push("a"), a.length, a.join(","));
trace("pushUndef1", a.push(undefined), a.length, 1 in a, a[1]);
trace("push2", a.push("b", "c"), a.length, a.join(","));
trace("pushUndef2", a.push(undefined, "x"), a.push("y", undefined), 4 in a, 5 in a, 6 in a, 7 in a, a[4], a[7]);
trace("push3", a.push("d", "e", "f"), a.length, a.join(","));
trace("pushUndef3", a.push(undefined, "g", undefined), 11 in a, 12 in a, 13 in a, a[11], a[13]);
trace("push5", a.push(1, 2, 3, 4, 5), a.length, a.join(","));

// Holey array preserves holes across 0, 1, 2, and 3+ arg pushes.
var h:Array = [];
h[3] = "x";
trace("holey0", h.push(), h.length);
trace("holey12", h.push("y"), h.push("z", "w"), 0 in h, 2 in h, 3 in h, h[3], h[4], h[6]);
trace("holey3", h.push("p", "q", "r"), h.length, 2 in h, h[7], h[9]);

// Untyped / late-bound calls (Runtime.callProperty path).
var u:* = [];
trace("untyped", u.push(), u.push(1), u.push(2, 3), u.push(4, 5, 6), u.join(","));

// Method closure, Function.length, .call, .apply, and larger apply batch.
var c:Array = [10];
var p:Function = c.AS3::push;
trace("length", p.length);
trace("closure0", p(), c.length);
trace("closure1", p(20), c.length);
trace("closure2", p(30, 40), c.length);
trace("closure4", p(50, 60, 70, 80), c.length);
trace("call", p.call({}, 90), p.apply({}, [100, 110, 120]), c.join(","));

var batch:Array = [];
for (var bi:int = 0; bi < 10000; bi++)
{
	batch.push(bi);
}
var big:Array = [];
trace("apply10k", big.AS3::push.apply(big, batch), big[0], big[9999]);

// Dynamic Array subclass.
var da:DynArray = new DynArray();
trace("dyn", da.push(), da.push(1), da.push(2, 3), da.push(4, 5, 6), da.join(","));

// Sealed Array subclass: 0 args returns 0; 1+ args throws ReferenceError 1056.
var sa:SealedArray = new SealedArray();
var sp:Function = sa.AS3::push;
trace("sealed0", sa.push(), sp(), sa.length);
catchErr("sealed1", function():uint { return sa.push(1); });
catchErr("sealed2", function():uint { return sa.push(1, 2); });
catchErr("sealed3", function():uint { return sa.push(1, 2, 3); });
catchErr("sealedClosure1", function():uint { return sp(1); });
trace("sealedLen", sa.length);

// Generic Array.prototype["push"] on a non-Array object (brackets avoid AS3::push).
var obj:Object = {length: 2, 0: "p", 1: "q"};
trace("proto", Array.prototype["push"].call(obj, "r", "s"), obj.length, obj[2], obj[3]);
