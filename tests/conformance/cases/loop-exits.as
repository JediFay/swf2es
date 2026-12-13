// Loops left in every way: the code a loop goes on to is written after it,
// each exit reached by a break, with what the loop's code knew there.
function sum(v:Vector.<Number>):Number
{
	var s:Number = 0;
	for (var i:int = 0; i < v.length; i++)
		s += v[i];
	return s;
}
trace("sum", sum(new <Number>[0.5, 1.25, 2]));

function firstOver(v:Vector.<int>, limit:int):int
{
	for (var i:int = 0; i < v.length; i++)
	{
		if (v[i] > limit)
			return i;
	}
	return -1;
}
trace("firstOver", firstOver(new <int>[1, 5, 9], 4), firstOver(new <int>[1, 2], 4));

function grid(target:int):String
{
	for (var y:int = 0; y < 4; y++)
	{
		for (var x:int = 0; x < 4; x++)
		{
			if (x * y == target)
				return x + "," + y;
		}
	}
	return "none";
}
trace("grid", grid(6), grid(0), grid(7));

function broken(n:int):String
{
	var s:String = "";
	var i:int = 0;
	while (true)
	{
		if (i >= n)
			break;
		if (i == 3)
		{
			s += "!";
			break;
		}
		s += i;
		i++;
	}
	return s + "/" + i;
}
trace("broken", broken(2), broken(6));

function labelled():String
{
	var s:String = "";
	outer: for (var a:int = 0; a < 3; a++)
	{
		for (var b:int = 0; b < 3; b++)
		{
			if (b > a)
				continue outer;
			if (a + b == 3)
				break outer;
			s += a + "" + b + " ";
		}
	}
	return s + a;
}
trace("labelled", labelled());

function caught(v:Array):String
{
	var s:String = "";
	for (var i:int = 0; i < v.length; i++)
	{
		try
		{
			if (v[i] == null)
				return s + "null at " + i;
			s += v[i].length;
		}
		catch (e:Error)
		{
			s += "?";
		}
	}
	return s;
}
trace("caught", caught(["ab", "c"]), caught(["ab", null, "c"]), caught(["a", 3, "bc"]));

function aroundTry(n:int):String
{
	var s:String = "";
	try
	{
		for (var i:int = 0; i < n; i++)
		{
			if (i == 2)
				throw new Error("two");
			s += i;
		}
		s += "done";
	}
	catch (e:Error)
	{
		s += e.message;
	}
	return s;
}
trace("aroundTry", aroundTry(2), aroundTry(5));

function inSwitch(v:Array):String
{
	var s:String = "";
	for each (var x:* in v)
	{
		switch (x)
		{
			case 0:
				continue;
			case 9:
				return s + "nine";
			default:
				s += x;
		}
	}
	return s;
}
trace("inSwitch", inSwitch([1, 0, 2]), inSwitch([1, 9, 2]));

function twoLoops(n:int):Number
{
	var a:Number = 0;
	var i:int = 0;
	while (i < n)
		a += i++ * 0.5;
	do
	{
		a = a * 2 + 1;
	}
	while (a < 100);
	return a;
}
trace("twoLoops", twoLoops(3), twoLoops(0));

function keys(o:Object):String
{
	for (var k:String in o)
	{
		if (o[k] == 2)
			return k;
	}
	return "-";
}
trace("keys", keys({a: 2}), keys({b: 1}));

function thrown(v:Vector.<Number>):Number
{
	var s:Number = 0;
	var i:int = 0;
	while (i < v.length)
	{
		if (v[i] < 0)
			throw new RangeError("negative " + s);
		s += v[i++];
	}
	return s;
}
try
{
	trace("thrown", thrown(new <Number>[1.5, 2]));
	thrown(new <Number>[1.5, -1]);
}
catch (e:RangeError)
{
	trace("thrown", e.message);
}
