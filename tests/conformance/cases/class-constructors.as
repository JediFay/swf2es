// Objects as their class's own constructor makes them, by `new` in place,
// through a Class variable, an untyped value, Domain.getClass and AMF:
// its own slots at their initial values in code before super(), and the
// bases' once it has run, a namespace among them; a fresh set
// of dynamic properties for each object of a dynamic class, and none for a
// sealed class below one; classes of no slots; what describeType,
// getQualifiedClassName, is, as, instanceof and `constructor` say of them,
// and a name added to a class's prototype; a constructor that throws; and
// an interface, which nothing constructs.
package
{
	public namespace extra = "urn:extra";

	public class Base
	{
		public var b0:int = 7;
		public var b1:String = "base";
		public var b2:Namespace = extra;
		public var b3:Number;
		public var b4:Base;

		public function Base()
		{
			trace("Base before", b0, b1, b2, b3, b4);
			b3 = b0 * 2;
		}
	}

	public class Early extends Base
	{
		public var e0:Number = 1.5;
		public var e1:Object;
		public var e2:uint = 4000000000;
		public const e3:Namespace = extra;

		public function Early(n:int = 2)
		{
			trace("Early before super", e0, e1, e2, e3);
			e0 = n;
			e2 = n + 1;
			super();
			trace("Early after super", e0, e2, b0, b3);
		}
	}

	public class NoOwnSlots extends Base
	{
	}

	public class Empty
	{
	}

	public class EmptySub extends Empty
	{
	}

	public dynamic class Dyn
	{
		public var d0:int = 3;
	}

	public class SealedSub extends Dyn
	{
		public var s0:int = 4;
	}

	public dynamic class DynSub extends SealedSub
	{
	}

	public class Thrower
	{
		public static var count:int = 0;
		public var t0:int = 5;

		public function Thrower(fail:Boolean)
		{
			t0 = 6;
			count++;
			if (fail)
			{
				throw new Error("thrown");
			}
		}
	}

	public interface IThing
	{
		function thing():int;
	}

	public class Thing implements IThing
	{
		public var k:int = 9;

		public function thing():int
		{
			return k;
		}
	}

	public class Holder
	{
		// Made while its class's static initializer runs.
		public static var made:Holder = new Holder();
		public var h0:String = "held";
	}
}

import avmplus.describeType;
import avmplus.FLASH10_FLAGS;
import avmplus.getQualifiedClassName;
import flash.net.registerClassAlias;
import flash.utils.ByteArray;
import avmplus.Domain;

function attempt(label:String, f:Function):void
{
	try
	{
		trace(label, f());
	}
	catch (e:Error)
	{
		trace(label, "threw", e is TypeError, e is ReferenceError, e is VerifyError, e.errorID, e.message);
	}
}

trace("-- in place");
var early:Early = new Early(10);
trace(early.e0, early.e1, early.e2, early.e3, early.b0, early.b1, early.b2, early.b3, early.b4);
var plain:NoOwnSlots = new NoOwnSlots();
trace(plain.b0, plain.b1, plain.b2, plain.b3);
trace(Holder.made.h0, new Holder().h0, Holder.made != new Holder());

trace("-- by class");
var c:Class = Early;
var byClass:* = new c(3);
trace(byClass.e0, byClass.b0, byClass.b3, byClass is Early, byClass is Base);
var untyped:* = Base;
var byUntyped:* = new untyped();
trace(byUntyped.b0, byUntyped.b3, byUntyped is Base, byUntyped is Early);
var byName:* = new (Domain.currentDomain.getClass("Early"))(4);
trace(byName.e0, byName.b0, getQualifiedClassName(byName));
var holder:Object = {k: NoOwnSlots};
var byProperty:* = new holder.k();
trace(byProperty.b0, byProperty is NoOwnSlots);

trace("-- empty classes");
var empty:Empty = new Empty();
var emptySub:EmptySub = new EmptySub();
trace(getQualifiedClassName(empty), getQualifiedClassName(emptySub));
trace(empty is Empty, emptySub is Empty, empty is EmptySub, emptySub instanceof Empty, empty instanceof EmptySub);
trace(empty.constructor == Empty, emptySub.constructor == EmptySub, (emptySub as Empty) != null, (empty as EmptySub));

trace("-- dynamic and sealed");
var d1:Dyn = new Dyn();
var d2:Dyn = new Dyn();
d1.x = 1;
d1["y"] = 2;
trace(d1.x, d2.x, "x" in d1, "x" in d2, d1.d0, d2.d0);
var keys:Array = [];
for (var key:String in d1)
{
	keys.push(key);
}

keys.sort();
trace(keys, d2.propertyIsEnumerable("x"));
var sealed:SealedSub = new SealedSub();
attempt("sealed set", function():*
{
	Object(sealed).z = 1;
	return Object(sealed).z;
});
trace(sealed.d0, sealed.s0, "z" in sealed);
var ds1:DynSub = new DynSub();
var ds2:DynSub = new DynSub();
ds1.z = "own";
trace(ds1.z, ds2.z, ds1.d0, ds1.s0, ds2.hasOwnProperty("z"));

trace("-- describeType and prototypes");
var described:XML = describeType(early, FLASH10_FLAGS);
trace(described.@name, described.@base, described.extendsClass.length(), described.variable.length(), described.constant.length());
trace(describeType(new Empty(), FLASH10_FLAGS).@name, describeType(new Empty(), FLASH10_FLAGS).@isDynamic);
Base.prototype.fromProto = "proto";
Dyn.prototype.alsoProto = "dyn proto";
trace(Object(early).fromProto, Object(plain).fromProto, d2.alsoProto, ds2.alsoProto, Object(sealed).alsoProto);
trace(early.hasOwnProperty("fromProto"), early.hasOwnProperty("b0"), early.propertyIsEnumerable("b0"));

trace("-- throwing");
attempt("throws", function():*
{
	return new Thrower(true).t0;
});
trace(new Thrower(false).t0, Thrower.count);

trace("-- interface and class");
attempt("interface", function():*
{
	var i:* = IThing;
	return new i();
});
var thing:IThing = new Thing();
trace(thing.thing(), thing is IThing, thing is Thing);
attempt("Class", function():*
{
	return new Class();
});

trace("-- AMF");
registerClassAlias("conformance.Thing", Thing);
registerClassAlias("conformance.Dyn", Dyn);
var bytes:ByteArray = new ByteArray();
var toWrite:Thing = new Thing();
toWrite.k = 12;
bytes.writeObject(toWrite);
var dynToWrite:Dyn = new Dyn();
dynToWrite.extraName = "dynamic";
dynToWrite.d0 = 11;
bytes.writeObject(dynToWrite);
bytes.position = 0;
var read:* = bytes.readObject();
trace(getQualifiedClassName(read), read is Thing, read.k, read.thing(), new Thing().k);
var readDyn:* = bytes.readObject();
trace(getQualifiedClassName(readDyn), readDyn.d0, readDyn.extraName, new Dyn().extraName);

trace("-- many");
var made:Array = [];
var sealedClass:Class = SealedSub;
var dynamicClass:* = DynSub;
for (var i:int = 0; i < 300; i++)
{
	var o:Dyn;
	switch (i % 3)
	{
		case 0:
			o = new Dyn();
			break;
		case 1:
			o = new sealedClass();
			break;
		default:
			o = new dynamicClass();
			o.n = i;
			break;
	}

	o.d0 += i;
	made.push(o);
}

var sum:Number = 0;
for (var j:int = 0; j < made.length; j++)
{
	var m:Dyn = made[j];
	sum += m.d0 + (m is SealedSub ? SealedSub(m).s0 : 0) + (m is DynSub ? Object(m).n : 0);
}

trace(sum, made.length);
