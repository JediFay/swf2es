// Vector.splice whose items' conversion throws partway: what the vector
// holds after the throw shows the order splice moves and writes in.

class Item
{
	public var name:String;

	public function Item(name:String)
	{
		this.name = name;
	}

	public function toString():String
	{
		return name;
	}
}

class Other
{
}

function thrower():Object
{
	return {
		valueOf: function():Number
		{
			throw new Error("valueOf");
		},
		toString: function():String
		{
			throw new Error("toString");
		}
	};
}

function report(name:String, v:*, f:Function):void
{
	try
	{
		var removed:* = f();
		trace(name, "returned", removed, "length", v.length, "->", v);
	}
	catch (e:Error)
	{
		trace(name, "threw", e.errorID, e.message, "length", v.length, "->", v);
	}
}

// Deleted 1, 4 and 3 at 1 of six, with three items each: more, fewer and
// as many as deleted, the throw on the first, the middle and the last item.
const SHAPES:Array = [["more", 1], ["fewer", 4], ["equal", 3]];
const PLACES:Array = ["first", "middle", "last"];

function items(place:int, good:Array, bad:*):Array
{
	var r:Array = good.concat();
	r[place] = bad;
	return r;
}

function run(type:String, make:Function, good:Array, bad:*):void
{
	for (var s:int = 0; s < SHAPES.length; s++)
	{
		for (var p:int = 0; p < PLACES.length; p++)
		{
			var v:* = make();
			var args:Array = [1, SHAPES[s][1]].concat(items(p, good, bad));
			report(type + " " + SHAPES[s][0] + " " + PLACES[p], v, function():*
			{
				return v.splice.apply(v, args);
			});
		}
	}

	// The same through the prototype's splice.
	var w:* = make();
	report(type + " prototype more middle", w, function():*
	{
		return w.constructor.prototype.splice.call(w, 1, 1, good[0], bad, good[2]);
	});
}

run("int", function():*
{
	return Vector.<int>([1, 2, 3, 4, 5, 6]);
}, [7, 8, 9], thrower());
run("uint", function():*
{
	return Vector.<uint>([1, 2, 3, 4, 5, 6]);
}, [7, 8, 9], thrower());
run("Number", function():*
{
	return Vector.<Number>([1.5, 2.5, 3.5, 4.5, 5.5, 6.5]);
}, [7.5, 8.5, 9.5], thrower());
run("String", function():*
{
	return Vector.<String>(["a", "b", "c", "d", "e", "f"]);
}, ["x", "y", "z"], thrower());

function items6():Vector.<Item>
{
	var r:Vector.<Item> = new Vector.<Item>();
	for (var i:int = 1; i <= 6; i++)
	{
		r.push(new Item("i" + i));
	}

	return r;
}

run("Item", items6, [new Item("x"), new Item("y"), new Item("z")], new Other());
run("Item null", items6, [new Item("x"), new Item("y"), new Item("z")], null);

// Object takes anything: no conversion throws, the control for the rest.
run("Object", function():*
{
	return Vector.<Object>([1, 2, 3, 4, 5, 6]);
}, [7, 8, 9], {toString: function():String
	{
		return "plain";
	}});

// The start and the count clamped, then the throw. avmshell leaves what
// its buffer held past the old length, stale or uninitialized, and swf2es
// 0 or null there, so these keep the room inside the old length or where
// a length set cleared it.
var short:Vector.<int> = Vector.<int>([1, 2, 3, 4, 5, 6]);
short.length = 3;
report("int past end", short, function():*
{
	return short.splice(5, 2, 7, thrower(), 9);
});
var negative:Vector.<int> = Vector.<int>([1, 2, 3, 4, 5, 6]);
report("int negative start", negative, function():*
{
	return negative.splice(-3, 5, 7, 8, thrower(), 9);
});

// A length set or a splice clears what it gives up, which the room then holds.
var shrunk:Vector.<int> = Vector.<int>([1, 2, 3, 4, 5, 6]);
shrunk.length = 2;
report("int after length", shrunk, function():*
{
	return shrunk.splice(2, 0, thrower(), 8, 9);
});
var spliced:Vector.<int> = Vector.<int>([1, 2, 3, 4, 5, 6]);
spliced.splice(1, 4);
report("int after splice", spliced, function():*
{
	return spliced.splice(2, 0, thrower(), 8, 9);
});

// splice does not check fixedness.
var fixed:Vector.<int> = new Vector.<int>(3, true);
report("int fixed", fixed, function():*
{
	return fixed.splice(1, 1, 7, thrower());
});

// A conversion that grows the vector: later items go where splice made room.
var grown:Vector.<int> = Vector.<int>([1, 2, 3, 4, 5, 6]);
var grow:Object = {valueOf: function():Number
	{
		grown.push(40, 50);
		return 9;
	}};
report("int grown", grown, function():*
{
	return grown.splice(1, 0, 7, grow, thrower());
});
var strings:Vector.<String> = Vector.<String>(["a", "b", "c", "d", "e", "f"]);
var growString:Object = {toString: function():String
	{
		strings.push("p", "q");
		return "g";
	}};
report("String grown", strings, function():*
{
	return strings.splice(1, 0, "x", growString, thrower());
});

// unshift makes room as a splice at 0 does: the elements move up, and the
// room keeps the numbers that were in it, or null for objects.
function runUnshift(type:String, make:Function, good:Array, bad:*):void
{
	for (var p:int = 0; p < PLACES.length; p++)
	{
		var v:* = make();
		var args:Array = items(p, good, bad);
		report(type + " unshift " + PLACES[p], v, function():*
		{
			return v.unshift.apply(v, args);
		});
	}

	var w:* = make();
	report(type + " prototype unshift middle", w, function():*
	{
		return w.constructor.prototype.unshift.call(w, good[0], bad, good[2]);
	});
}

runUnshift("int", function():*
{
	return Vector.<int>([1, 2, 3, 4, 5, 6]);
}, [7, 8, 9], thrower());
runUnshift("uint", function():*
{
	return Vector.<uint>([1, 2, 3, 4, 5, 6]);
}, [7, 8, 9], thrower());
runUnshift("Number", function():*
{
	return Vector.<Number>([1.5, 2.5, 3.5, 4.5, 5.5, 6.5]);
}, [7.5, 8.5, 9.5], thrower());
runUnshift("String", function():*
{
	return Vector.<String>(["a", "b", "c", "d", "e", "f"]);
}, ["x", "y", "z"], thrower());
runUnshift("Item", items6, [new Item("x"), new Item("y"), new Item("z")], new Other());

var two:Vector.<Number> = Vector.<Number>([1.5, 2, 3, 4, 5, 6]);
report("Number unshift two", two, function():*
{
	return two.unshift(thrower(), 8);
});
