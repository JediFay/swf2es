import flash.utils.ByteArray;
import flash.utils.Dictionary;
import flash.utils.Proxy;
import flash.utils.flash_proxy;

function probe(name:String, source:*):void
{
	try
	{
		var result:Vector.<int> = Vector.<int>(source);
		trace(name, result.length, result);
	}
	catch (e:Error)
	{
		trace(name, "error", e.errorID);
	}
}

probe("dense", [1, 2.5, -3, "4", undefined, null]);
var sparse:Array = [1, 2, 3];
delete sparse[1];
probe("hole", sparse);
Array.prototype[1] = 7;
probe("inherited", sparse);
delete Array.prototype[1];

// A conversion can replace the next element or the source's backing store.
var array:Array = [null, 2, 3];
array[0] = {valueOf: function():Number
	{
		array.length = 0;
		array.push(8, 9);
		return 1;
	}
};
probe("array cleared and regrown", array);

array = [null, 2, 3];
array[0] = {valueOf: function():Number
	{
		delete array[1];
		array[2] = 10;
		array.push(11);
		return 1;
	}
};
probe("array deleted replaced appended", array);

var vector:Vector.<Object> = new <Object>[null, 2, 3];
vector[0] = {valueOf: function():Number
	{
		vector.length = 0;
		vector.push(8, 9, 10);
		return 1;
	}
};
probe("vector cleared and regrown", vector);

vector = new <Object>[null, 2, 3];
vector[0] = {valueOf: function():Number
	{
		vector.length = 0;
		return 1;
	}
};
probe("vector cleared", vector);

var bytes:ByteArray = new ByteArray();
bytes.writeByte(255);
bytes.writeByte(7);
probe("bytes", bytes);
probe("object", {length: 3, "0": 4, "1": 5, "2": 6});

// Dictionary names must stay strings on the generic property path.
var dictionary:Dictionary = new Dictionary();
dictionary["length"] = 2;
dictionary[0] = 40;
dictionary[1] = 50;
dictionary["0"] = 4;
dictionary["1"] = 5;
probe("dictionary", dictionary);

class ConversionProxy extends Proxy
{
	public var reads:Array = [];

	override flash_proxy function getProperty(name:*):*
	{
		reads.push(String(name));
		if (String(name) == "length")
		{
			return 3;
		}

		return int(String(name)) + 6;
	}
}

var proxy:ConversionProxy = new ConversionProxy();
probe("proxy", proxy);
trace("proxy reads", proxy.reads);

var same:Vector.<int> = new <int>[1, 2];
trace("identity", Vector.<int>(same) === same);

// A numeric copy owns its storage and preserves the values of doubles.
var numbers:Array = [];
for (var i:int = 0; i < 8192; i++)
{
	numbers.push(i + 0.25);
}
numbers[0] = -0.0;
numbers[1] = NaN;
numbers[2] = Infinity;
var copied:Vector.<Number> = Vector.<Number>(numbers);
numbers[3] = 100;
copied[4] = 200;
trace("numbers", copied.length, copied.fixed, 1 / copied[0], copied[1], copied[2], copied[3], numbers[4], copied[8191]);
trace("same numbers", Vector.<Number>(copied) === copied);

// Crossing the initial reservation still copies and converts the tail.
var largeNumbers:Array = [];
for (i = 0; i < 262144; i++)
{
	largeNumbers.push(i + 0.25);
}
largeNumbers.push("42.5", -0.0);
copied = Vector.<Number>(largeNumbers);
trace("number tail", copied.length, copied[262143], copied[copied.length - 2], 1 / copied[copied.length - 1]);

delete numbers[100];
delete numbers[101];
Array.prototype[100] = 7.5;
copied = Vector.<Number>(numbers);
delete Array.prototype[100];
trace("number holes", copied[99], copied[100], copied[101], copied[102]);

// Capture the original length but read each element after converting the last.
var conversions:int = 0;
numbers[10] = {valueOf: function():Number
	{
		conversions++;
		numbers.length = 0;
		numbers[11] = "12.5";
		return 10.5;
	}
};
copied = Vector.<Number>(numbers);
trace("number conversion", conversions, copied.length, copied[9], copied[10], copied[11], copied[12]);
