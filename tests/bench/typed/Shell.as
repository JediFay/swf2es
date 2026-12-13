// Domain.loadBytes is only available in avmshell. The player benchmarks
// use Typed.as directly.
include "Typed.as"

import avmplus.Domain;
import flash.utils.ByteArray;

// ASC emits astypelate and istypelate. Build Cast.loop(n:int, v:*):int
// with a static Vec operand, as in Haxe's pushnull, astype Vec. It counts
// the iterations where the result strictly equals the expected value.
const CAST:String =
	"10002e0000000007000443617374064f626a656374046c6f6f700356656303696e74021601000607" +
	"01020701030701040701050701060400000000000000000000000002050500000000010102000001" +
	"00020103010003010001010401000400030100020ed030650060022a3058001d6801470000010101" +
	"000106d030d049004700000201010001014700000302040001192400d709";
const ASTYPE:String = "8604";
const ISTYPE:String = "b204";
const PUSHNULL:String = "20";
const PUSHUNDEFINED:String = "21";
const PUSHTRUE:String = "26";
const PUSHFALSE:String = "27";
const GETLOCAL2:String = "d2"; // v

function typeTest(name:String, input:String, op:String, expected:String, value:* = null):void
{
	var code:String = CAST + input + op + expected + "1a020000c203c301d1240017ecffffd3480000";
	var bytes:ByteArray = new ByteArray();
	for (var j:int = 0; j < code.length; j += 2)
	{
		bytes.writeByte(parseInt(code.substr(j, 2), 16));
	}

	var domain:Domain = new Domain(Domain.currentDomain);
	domain.loadBytes(bytes);
	var cast:Class = domain.getClass("Cast");
	var count:int;
	time(name, function():*
		{
			count = cast.loop(N * 3, value);
			return count;
		});
	if (count != N * 3)
	{
		throw new Error(name + " counted " + count);
	}
}

typeTest("asNull", PUSHNULL, ASTYPE, PUSHNULL);
typeTest("isNull", PUSHNULL, ISTYPE, PUSHFALSE);
typeTest("asUndefined", PUSHUNDEFINED, ASTYPE, PUSHNULL);
typeTest("isUndefined", PUSHUNDEFINED, ISTYPE, PUSHFALSE);
typeTest("asHit", GETLOCAL2, ASTYPE, GETLOCAL2, new Vec(1, 2));
typeTest("isHit", GETLOCAL2, ISTYPE, PUSHTRUE, new Vec(1, 2));
typeTest("asMiss", GETLOCAL2, ASTYPE, PUSHNULL, {});
typeTest("isMiss", GETLOCAL2, ISTYPE, PUSHFALSE, {});

// Keep the cast's operands in locals so the loop doesn't read a closure's
// captured variables on every iteration.
function countCasts(values:Vector.<Object>, target:Class):int
{
	var hits:int = 0;
	for (var i:int = 0; i < N * 3; i++)
	{
		if ((values[i & 1023] as target) !== null)
		{
			hits++;
		}
	}
	return hits;
}

function lateCast(name:String, value:Object, target:Class):void
{
	var values:Vector.<Object> = new Vector.<Object>(1024);
	for (var i:int = 0; i < values.length; i++)
	{
		values[i] = value;
	}

	time(name, function():*
		{
			return countCasts(values, target);
		});
}

lateCast("asLateExact", new Base(1), Base);
lateCast("asLateDirect", new Middle(1, "x"), Base);
lateCast("asLateDeep", new Leaf(1, "x", 3), Base);
lateCast("asLateMiss", new Middle(1, "x"), Vec);
lateCast("asLateIface", new Leaf(1, "x", 3), Shape);
lateCast("asLateNull", null, Base);

// A table of bound functions, as in code compiled from C. The receiver
// and method vary, but no arguments cross the call.
time("boundTable", function():*
	{
		var a:Square = new Square(3);
		var b:Square = new Square(5);
		var methods:Vector.<Function> = new <Function>[a.area, b.area, a.perimeter, b.perimeter];
		var sum:Number = 0;
		for (var i:int = 0; i < N; i++)
		{
			sum += methods[i & 3]();
		}
		return sum;
	});

time("boundOne", function():*
	{
		var v:Vec = new Vec(1, 2);
		var scale:Function = v.scaled;
		var sum:Number = 0;
		for (var i:int = 0; i < N; i++)
		{
			sum += scale(i & 7);
		}
		return sum;
	});
