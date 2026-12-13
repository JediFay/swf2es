// Reading a Dictionary, strong or weak, by an object it does not hold:
// undefined, as DictionaryObject::getAtomProperty misses it, though the
// key's string is a property of Dictionary.prototype, of Object.prototype,
// of the Dictionary itself (a string key) and a variable of its class; and
// its toString never runs, nor throws. The keys are of many kinds: a plain
// object, an Array, a function, a class, an instance, XML, an XMLList, a
// Date, an Error and a Dictionary. Then the same keys held, read, read
// again after delete, and added to by +=, in functions, which avmshell
// compiles, and in script code, which it interprets; the key as *, Object
// and its class, and the Dictionary as *, Object and Dictionary.
import flash.utils.Dictionary;

class Loud
{
	public function toString():String
	{
		trace("  Loud.toString");
		return "loud";
	}
}

class Angry
{
	public function toString():String
	{
		trace("  Angry.toString");
		throw new Error("thrown", 7);
	}
}

dynamic class Declared extends Dictionary
{
	public var loud:String = "declared var";

	public function Declared(weak:Boolean)
	{
		super(weak);
	}
}

function probe(label:String, f:Function):void
{
	try
	{
		trace(label, f());
	}
	catch (e:Error)
	{
		trace(label, "error", e.errorID);
	}
}

function getAny(d:*, k:*):*
{
	return d[k];
}

function getObject(d:Object, k:Object):*
{
	return d[k];
}

function getTyped(d:Dictionary, k:Loud):*
{
	return d[k];
}

function addTo(d:*, k:*):*
{
	d[k] += 1;
	return d[k];
}

function keys():Array
{
	var plain:Object = {};
	var list:Array = [1, 2];
	var f:Function = function():void
	{
	};
	return [plain, list, f, Loud, new Loud(), new Angry(), <a>x</a>, <a>x</a> + <b>y</b>, new Date(0), new Error("e"), new Dictionary()];
}

function describe(k:*):String
{
	if (k is Loud)
	{
		return "Loud";
	}

	if (k is Angry)
	{
		return "Angry";
	}

	if (k is XMLList)
	{
		return "XMLList";
	}

	if (k is XML)
	{
		return "XML";
	}

	if (k is Class)
	{
		return "Class";
	}

	if (k is Function)
	{
		return "Function";
	}

	if (k is Dictionary)
	{
		return "Dictionary";
	}

	if (k is Date)
	{
		return "Date";
	}

	return typeof k + ":" + Object.prototype.toString.call(k);
}

// The strings the keys make, put where a lookup by them would find them.
var strings:Array = ["[object Object]", "1,2", "function Function() {}", "[class Loud]", "loud", "x", "[object Date]", "Error: e", "[object Dictionary]"];
for (var i:int = 0; i < strings.length; i++)
{
	Object.prototype[strings[i]] = "Object.prototype " + strings[i];
	Dictionary.prototype[strings[i]] = "Dictionary.prototype " + strings[i];
	// Kept out of the walks below.
	Object.prototype.setPropertyIsEnumerable(strings[i], false);
	Dictionary.prototype.setPropertyIsEnumerable(strings[i], false);
}

for each (var weak:Boolean in [false, true])
{
	trace(weak ? "weak" : "strong");
	var all:Array = keys();
	for each (var d:Dictionary in [new Dictionary(weak), new Declared(weak)])
	{
		trace(" ", d is Declared ? "Declared" : "Dictionary");
		for (var s:int = 0; s < strings.length; s++)
		{
			d[strings[s]] = "own " + strings[s];
		}

		for (var j:int = 0; j < all.length; j++)
		{
			var k:* = all[j];
			var label:String = "    " + describe(k);
			probe(label + " absent", function():*
				{
					return getAny(d, k);
				});
			probe(label + " absent as Object", function():*
				{
					return getObject(d, k);
				});
			trace(label + " absent in script", d[k], d[k] === undefined);
			probe(label + " absent +=", function():*
				{
					return addTo(d, k);
				});
			probe(label + " after +=", function():*
				{
					return getAny(d, k);
				});
			d[k] = "held " + j;
			probe(label + " set", function():*
				{
					return getAny(d, k) + " " + getObject(d, k) + " " + d[k];
				});
			trace(label + " set in script", d[k]);
			delete d[k];
			trace(label + " deleted in script", d[k]);
			probe(label + " deleted", function():*
				{
					return getAny(d, k) + " " + getObject(d, k) + " " + d[k];
				});
		}

		var loud:Loud = new Loud();
		probe("    typed absent", function():*
			{
				return getTyped(d, loud);
			});
		d[loud] = "typed";
		probe("    typed held", function():*
			{
				return getTyped(d, loud);
			});
		probe("    own strings", function():*
			{
				return d["loud"] + ", " + d["[object Object]"];
			});
	}
}

for (var t:int = 0; t < strings.length; t++)
{
	delete Object.prototype[strings[t]];
	delete Dictionary.prototype[strings[t]];
}
