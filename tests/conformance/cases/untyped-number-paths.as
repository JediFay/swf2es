// Untyped +, <, <=, >, >=, conversions to Number and Boolean, == null and
// === as avmplus has them, for the values that take the compiler's inline
// number paths (two numbers, a number beside a typed operand) and for those
// that fall to the runtime: -0, NaN, Infinity, int overflow into Number,
// strings, null, undefined, Booleans, XML, XMLList, a Date and objects with
// valueOf and toString.
function show(v:*):String
{
	if (v is Number && v == 0)
	{
		return 1 / v < 0 ? "-0" : "0";
	}

	return typeof v + ":" + String(v);
}

var values:Array = [
		0, -0, 1, -1, 2147483647, -2147483648, 4294967295, 0.5, 1e21, NaN, Infinity, -Infinity,
		"", "1", "a", " 2 ", "0x10", null, undefined, true, false,
		{valueOf: function():*
			{
				return 3;
			}, toString: function():String
			{
				return "t";
			}},
		{toString: function():String
			{
				return "4";
			}},
		new Date(172800000), <x>5</x>, new XMLList(), new XMLList("<a>1</a>")
	];

var i:int;
var j:int;
var a:*;
var b:*;
for (i = 0; i < values.length; i++)
{
	for (j = 0; j < values.length; j++)
	{
		a = values[i];
		b = values[j];
		var sum:* = a + b;
		var line:String = i + "," + j + " " + show(sum is String ? String(sum).substr(0, 9) : sum);
		line += " " + (a < b) + (a <= b) + (a > b) + (a >= b);
		line += " " + (a == b) + (a === b);
		if (!(a < b))
		{
			line += " !<";
		}

		if (a >= b)
		{
			line += " >=";
		}

		trace(line);
	}
}

// One side typed: int, Number, Boolean, String beside an untyped value.
var n:Number = -0;
var k:int = 2147483647;
var u:uint = 4294967295;
var t:Boolean = true;
var s:String = "7";
var z:String = null;
for (i = 0; i < values.length; i++)
{
	a = values[i];
	trace(i, show(n + a), show(a + n), show(k + a), show(a + k), show(u + a), show(t + a),
		show(a + t), n < a, a <= k, u > a, t >= a, s < a, a > s);
	trace(i, a === n, n === a, a === k, a === s, s === a, a === t, a === null, null === a,
		a === undefined, undefined === a, a == null, null == a, a == undefined, z == a);
}

// Overflow: two ints added untyped become a Number.
a = 2147483647;
b = 1;
trace(show(a + b), show(a - -b), show(-2147483648 + (b - 2)));

// Conversions of untyped values to Number and Boolean.
for (i = 0; i < values.length; i++)
{
	a = values[i];
	var num:Number = a;
	var flag:Boolean = a;
	var o:Object = a;
	var fromObject:Number = o;
	var flagObject:Boolean = o;
	trace(i, show(num), flag, show(fromObject), flagObject, a ? "yes" : "no", !a);
}

function numbered(x:Number, y:Boolean, ... rest):String
{
	return show(x) + " " + y;
}

for (i = 0; i < values.length; i++)
{
	trace(i, numbered(values[i], values[i]));
}

// == null on typed values: Strings, Arrays, functions, classes, XML and XMLList.
var str:String = null;
var arr:Array = null;
var fn:Function = null;
var cls:Class = null;
var x:XML = null;
var xl:XMLList = new XMLList();
var xo:XMLList = null;
trace(str == null, arr == null, fn == null, cls == null, x == null, xl == null, xo == null);
trace(null == str, undefined == arr, fn == undefined, xl == undefined, xl != null);
str = "";
arr = [];
fn = show;
cls = Date;
x = <y/>;
trace(str == null, arr == null, fn == null, cls == null, x == null, str != undefined);
trace(str === null, arr === null, fn === undefined, cls === null, str === "", arr === arr);

// A string constant converted to a string, as an object literal's keys are.
var keyed:Object = {"1": "one", "b": 2, "": 3};
trace(keyed["1"], keyed.b, keyed[""]);
