// Array.indexOf and Array.lastIndexOf across the 31/32/33 length boundary:
// positive, negative and out-of-range fromIndex, NaN, -0, undefined, holes
// and prototype-supplied elements.

function checkLength(len:int):void
{
	var a:Array = [];
	for (var i:int = 0; i < len; i++)
	{
		a.push(i);
	}

	a[len - 2] = 0;
	trace(
		len,
		"first:", a.indexOf(0), a.lastIndexOf(0),
		"negZero:", a.indexOf(-0), a.lastIndexOf(-0),
		"last:", a.indexOf(len - 1), a.lastIndexOf(len - 1),
		"mid:", a.indexOf(15, 10), a.lastIndexOf(15, 20),
		"negFrom:", a.indexOf(len - 1, -2), a.indexOf(0, -3), a.lastIndexOf(0, -3),
		"oob:", a.indexOf(0, len + 5), a.indexOf(0, -(len + 5)), a.lastIndexOf(0, -(len + 5)), a.lastIndexOf(0, len + 5),
		"miss:", a.indexOf(999), a.lastIndexOf(999),
		"nan:", a.indexOf(NaN), a.lastIndexOf(NaN)
	);
}

checkLength(31);
checkLength(32);
checkLength(33);

// Holes and prototype-supplied elements across the boundary.
for each (var len:int in [31, 32, 33])
{
	var holey:Array = new Array(len);
	holey[0] = "a";
	holey[len - 1] = "z";
	trace(len, "hole undef:", holey.indexOf(undefined), holey.lastIndexOf(undefined));
	Array.prototype[1] = "proto";
	trace(len, "hole proto:", holey.indexOf("proto"), holey.lastIndexOf("proto"));
	delete Array.prototype[1];
	trace(len, "hole after del:", holey.indexOf("proto"), holey.lastIndexOf("proto"));
}
