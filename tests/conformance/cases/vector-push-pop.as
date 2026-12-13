// A Vector's push of one value and its pop through a reference typed as
// the Vector, which the code does in place where the Vector is not fixed
// and, for a pop, not empty: the length a push gives and its type, what a
// pop gives and its type, int, uint and Number values at the edges of each
// element type, Booleans, null and values of the wrong type for a Vector
// of a class, fixed Vectors, empty pops, a null Vector, the Vector pushed
// into itself, an argument that changes the Vector first, and the pushes
// that stay calls: more values, and values whose conversion runs AS3.
package
{
	public interface Shape
	{
	}
}
package
{
	public class Base implements Shape
	{
		public var n:int;
		public function Base(n:int)
		{
			this.n = n;
		}
		public function toString():String
		{
			return "Base" + n;
		}
	}
}
package
{
	public class Sub extends Base
	{
		public function Sub(n:int)
		{
			super(n);
		}
		override public function toString():String
		{
			return "Sub" + n;
		}
	}
}
package
{
	public class Other
	{
		public function toString():String
		{
			return "Other";
		}
	}
}

// As mxmlc compiles by default: push and pop are the AS3 methods.
use namespace AS3;

function probe(name:String, f:Function):void
{
	try
	{
		trace(name, f());
	}
	catch (e:Error)
	{
		trace(name, e.errorID, e);
	}
}

function show(v:*):String
{
	return v.length + " [" + v.join(",") + "] fixed " + v.fixed;
}

function intPushInt(v:Vector.<int>, x:int):*
{
	return v.push(x);
}
function intPushUint(v:Vector.<int>, x:uint):*
{
	return v.push(x);
}
function intPushNumber(v:Vector.<int>, x:Number):*
{
	return v.push(x);
}
function intPushBoolean(v:Vector.<int>, x:Boolean):*
{
	return v.push(x);
}
function intPushString(v:Vector.<int>, x:String):*
{
	return v.push(x);
}
function intPushAny(v:Vector.<int>, x:*):*
{
	return v.push(x);
}
function intPop(v:Vector.<int>):*
{
	return v.pop();
}
function intPopTyped(v:Vector.<int>):int
{
	var x:int = v.pop();
	return x;
}
function uintPushInt(v:Vector.<uint>, x:int):*
{
	return v.push(x);
}
function uintPushNumber(v:Vector.<uint>, x:Number):*
{
	return v.push(x);
}
function uintPushUint(v:Vector.<uint>, x:uint):*
{
	return v.push(x);
}
function uintPop(v:Vector.<uint>):*
{
	return v.pop();
}
function numberPushNumber(v:Vector.<Number>, x:Number):*
{
	return v.push(x);
}
function numberPushInt(v:Vector.<Number>, x:int):*
{
	return v.push(x);
}
function numberPushUint(v:Vector.<Number>, x:uint):*
{
	return v.push(x);
}
function numberPushBoolean(v:Vector.<Number>, x:Boolean):*
{
	return v.push(x);
}
function numberPop(v:Vector.<Number>):*
{
	return v.pop();
}
function stringPushString(v:Vector.<String>, x:String):*
{
	return v.push(x);
}
function stringPushInt(v:Vector.<String>, x:int):*
{
	return v.push(x);
}
function stringPop(v:Vector.<String>):*
{
	return v.pop();
}
function basePushBase(v:Vector.<Base>, x:Base):*
{
	return v.push(x);
}
function basePushShape(v:Vector.<Base>, x:Shape):*
{
	return v.push(x);
}
function basePushObject(v:Vector.<Base>, x:Object):*
{
	return v.push(x);
}
function basePushAny(v:Vector.<Base>, x:*):*
{
	return v.push(x);
}
function basePop(v:Vector.<Base>):*
{
	return v.pop();
}
function objectPushObject(v:Vector.<Object>, x:Object):*
{
	return v.push(x);
}
function objectPushAny(v:Vector.<Object>, x:*):*
{
	return v.push(x);
}
function objectPop(v:Vector.<Object>):*
{
	return v.pop();
}
function anyPush(v:Vector.<*>, x:*):*
{
	return v.push(x);
}
function anyPop(v:Vector.<*>):*
{
	return v.pop();
}

function described(x:*):String
{
	return typeof x + " " + x + (x is int ? " int" : "") + (x is uint ? " uint" : "");
}

var ints:Vector.<int> = new Vector.<int>();
probe("int push 1", function():* { return described(intPushInt(ints, 1)); });
probe("int push -1", function():* { return described(intPushInt(ints, -1)); });
probe("int push uint max", function():* { return described(intPushUint(ints, 4294967295)); });
probe("int push 2^31", function():* { return described(intPushUint(ints, 2147483648)); });
probe("int push NaN", function():* { return described(intPushNumber(ints, NaN)); });
probe("int push -1.5", function():* { return described(intPushNumber(ints, -1.5)); });
probe("int push 2.75", function():* { return described(intPushNumber(ints, 2.75)); });
probe("int push 2^32+5", function():* { return described(intPushNumber(ints, 4294967301)); });
probe("int push -2^31-1", function():* { return described(intPushNumber(ints, -2147483649)); });
probe("int push Infinity", function():* { return described(intPushNumber(ints, Infinity)); });
probe("int push -0", function():* { return described(intPushNumber(ints, -0)); });
probe("int push true", function():* { return described(intPushBoolean(ints, true)); });
probe("int push false", function():* { return described(intPushBoolean(ints, false)); });
probe("int push '12'", function():* { return described(intPushString(ints, "12")); });
probe("int push 'x'", function():* { return described(intPushString(ints, "x")); });
probe("int push null string", function():* { return described(intPushString(ints, null)); });
probe("int push undefined", function():* { return described(intPushAny(ints, undefined)); });
probe("int push 7.9 any", function():* { return described(intPushAny(ints, 7.9)); });
trace("ints", show(ints));
probe("int pop", function():* { return described(intPop(ints)); });
probe("int pop typed", function():* { return described(intPopTyped(ints)); });
trace("ints", show(ints));
while (ints.length > 0)
{
	intPop(ints);
}
probe("int pop empty", function():* { return described(intPop(ints)); });
probe("int pop typed empty", function():* { return described(intPopTyped(ints)); });
trace("ints", show(ints));

var uints:Vector.<uint> = new Vector.<uint>();
probe("uint push -1", function():* { return described(uintPushInt(uints, -1)); });
probe("uint push int min", function():* { return described(uintPushInt(uints, -2147483648)); });
probe("uint push NaN", function():* { return described(uintPushNumber(uints, NaN)); });
probe("uint push -1.5", function():* { return described(uintPushNumber(uints, -1.5)); });
probe("uint push 2^32+5", function():* { return described(uintPushNumber(uints, 4294967301)); });
probe("uint push 3.5", function():* { return described(uintPushNumber(uints, 3.5)); });
probe("uint push max", function():* { return described(uintPushUint(uints, 4294967295)); });
trace("uints", show(uints));
probe("uint pop max", function():* { return described(uintPop(uints)); });
probe("uint pop", function():* { return described(uintPop(uints)); });
uints.length = 0;
probe("uint pop empty", function():* { return described(uintPop(uints)); });

var numbers:Vector.<Number> = new Vector.<Number>();
probe("number push NaN", function():* { return described(numberPushNumber(numbers, NaN)); });
probe("number push -0", function():* { return described(numberPushNumber(numbers, -0)); });
probe("number push 1.25", function():* { return described(numberPushNumber(numbers, 1.25)); });
probe("number push 2^53+1", function():* { return described(numberPushNumber(numbers, 9007199254740993)); });
probe("number push int", function():* { return described(numberPushInt(numbers, -7)); });
probe("number push uint", function():* { return described(numberPushUint(numbers, 4294967295)); });
probe("number push true", function():* { return described(numberPushBoolean(numbers, true)); });
trace("numbers", show(numbers));
probe("number pop", function():* { return described(numberPop(numbers)); });
probe("number pop uint", function():* { return described(numberPop(numbers)); });
probe("number pop -0", function():* { var x:Number = numberPop(numbers); x = numberPop(numbers); x = numberPop(numbers); x = numberPop(numbers); return 1 / x; });
probe("number pop NaN", function():* { return described(numberPop(numbers)); });
probe("number pop empty", function():* { return described(numberPop(numbers)); });

var strings:Vector.<String> = new Vector.<String>();
probe("string push", function():* { return described(stringPushString(strings, "a")); });
probe("string push null", function():* { return described(stringPushString(strings, null)); });
probe("string push int", function():* { return described(stringPushInt(strings, 42)); });
trace("strings", show(strings));
probe("string pop", function():* { return described(stringPop(strings)); });
probe("string pop null", function():* { return described(stringPop(strings)); });
probe("string pop a", function():* { return described(stringPop(strings)); });
probe("string pop empty", function():* { return described(stringPop(strings)); });

var bases:Vector.<Base> = new Vector.<Base>();
probe("base push base", function():* { return described(basePushBase(bases, new Base(1))); });
probe("base push sub", function():* { return described(basePushBase(bases, new Sub(2))); });
probe("base push null", function():* { return described(basePushBase(bases, null)); });
probe("base push shape", function():* { return described(basePushShape(bases, new Sub(3))); });
probe("base push other object", function():* { return described(basePushObject(bases, new Other())); });
probe("base push other any", function():* { return described(basePushAny(bases, new Other())); });
probe("base push undefined", function():* { return described(basePushAny(bases, undefined)); });
probe("base push string", function():* { return described(basePushAny(bases, "Base1")); });
trace("bases", show(bases));
probe("base pop", function():* { return described(basePop(bases)); });
probe("base pop null", function():* { return described(basePop(bases)); });
bases.length = 0;
probe("base pop empty", function():* { return described(basePop(bases)); });

var objects:Vector.<Object> = new Vector.<Object>();
probe("object push self", function():* { return objectPushObject(objects, objects); });
probe("object push undefined", function():* { return objectPushAny(objects, undefined); });
probe("object push 1", function():* { return objectPushAny(objects, 1); });
probe("object self", function():* { return objects[0] === objects; });
probe("object pop 1", function():* { return described(objectPop(objects)); });
probe("object pop undefined", function():* { return described(objectPop(objects)); });
probe("object pop self", function():* { return objectPop(objects) === objects; });
probe("object pop empty", function():* { return described(objectPop(objects)); });

var anys:Vector.<*> = new Vector.<*>();
probe("any push self", function():* { return anyPush(anys, anys); });
probe("any push undefined", function():* { return anyPush(anys, undefined); });
probe("any pop undefined", function():* { return described(anyPop(anys)); });
probe("any pop self", function():* { return anyPop(anys) === anys; });
probe("any pop empty", function():* { return described(anyPop(anys)); });

// Fixed Vectors throw, full or empty, whatever the value; again once not.
var fixedInts:Vector.<int> = new Vector.<int>(2, true);
probe("fixed int push", function():* { return intPushInt(fixedInts, 1); });
probe("fixed int push string", function():* { return intPushString(fixedInts, "x"); });
probe("fixed int pop", function():* { return intPop(fixedInts); });
fixedInts.fixed = false;
probe("unfixed int push", function():* { return intPushInt(fixedInts, 5); });
probe("unfixed int pop", function():* { return intPop(fixedInts); });
fixedInts.fixed = true;
probe("refixed int pop", function():* { return intPop(fixedInts); });
trace("fixed ints", show(fixedInts));
var fixedEmpty:Vector.<Number> = new Vector.<Number>(0, true);
probe("fixed empty number pop", function():* { return numberPop(fixedEmpty); });
probe("fixed empty number push", function():* { return numberPushNumber(fixedEmpty, 1); });
var fixedBases:Vector.<Base> = new Vector.<Base>(1, true);
probe("fixed base push wrong", function():* { return basePushAny(fixedBases, new Other()); });
probe("fixed base push", function():* { return basePushBase(fixedBases, new Base(9)); });
probe("fixed base pop", function():* { return basePop(fixedBases); });
var fixedUints:Vector.<uint> = new Vector.<uint>(1, true);
probe("fixed uint push", function():* { return uintPushInt(fixedUints, -1); });
probe("fixed uint pop", function():* { return uintPop(fixedUints); });

// A null Vector.
probe("null int push", function():* { return intPushInt(null, 1); });
probe("null int pop", function():* { return intPop(null); });
probe("null base push", function():* { return basePushBase(null, null); });
probe("null base pop", function():* { return basePop(null); });

// The argument is evaluated before the push: here it pushes first.
function grow(v:Vector.<int>):int
{
	v.push(100);
	return v.length;
}
function pushGrown(v:Vector.<int>):uint
{
	return v.push(grow(v));
}
var grown:Vector.<int> = new Vector.<int>();
probe("push grown", function():* { return pushGrown(grown); });
trace("grown", show(grown));

// A push as a statement, its result unused, and pops in a loop.
function fill(v:Vector.<int>, n:int):int
{
	for (var i:int = 0; i < n; i++)
	{
		v.push(i * 3 - 4);
	}

	var sum:int = 0;
	while (v.length > 0)
	{
		sum += v.pop();
	}

	return sum;
}
probe("fill", function():* { return fill(new Vector.<int>(), 10); });

// A pop's value used typed, and pushed on.
function move(from:Vector.<Base>, to:Vector.<Base>):int
{
	var n:int = 0;
	while (from.length > 0)
	{
		to.push(from.pop());
		n++;
	}

	return n;
}
var source:Vector.<Base> = new Vector.<Base>();
source.push(new Base(1), new Sub(2), null);
var target:Vector.<Base> = new Vector.<Base>();
probe("move", function():* { return move(source, target); });
trace("moved", show(source), show(target));

// Pushes of more values, or none, stay calls.
function pushTwo(v:Vector.<int>, a:Number, b:Number):uint
{
	return v.push(a, b);
}
function pushNone(v:Vector.<int>):uint
{
	return v.push();
}
var two:Vector.<int> = new Vector.<int>();
probe("push two", function():* { return pushTwo(two, 1.5, -2.5); });
probe("push none", function():* { return pushNone(two); });
trace("two", show(two));

// A conversion that runs AS3, which changes the Vector, stays a call.
var target2:Vector.<int> = new Vector.<int>();
var sneaky:Object = {valueOf: function():Number { target2.push(7); return 8; }};
probe("push valueOf", function():* { return intPushAny(target2, sneaky); });
trace("target2", show(target2));
var fixedLater:Vector.<int> = new Vector.<int>();
var fixer:Object = {valueOf: function():Number { fixedLater.fixed = true; return 1; }};
probe("push fixes", function():* { return intPushAny(fixedLater, fixer); });
trace("fixedLater", show(fixedLater));
