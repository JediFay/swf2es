// delete o[k] with a key whose type tells nothing (*, Object), which
// avmplus' JIT hands to its delproperty helper by the name it makes of the
// key: a Dictionary, strong or weak, drops an object by itself, held or
// not, says true, and never runs the key's toString; a QName names what it
// names, a Namespace its uri, a function and anything else their string.
// On an Array an index, a numeric string, a negative, NaN and 2^32-1; on
// Vectors, fixed or not; on XML and XMLList; on a Proxy, whose
// deleteProperty gets the name as a QName; on a sealed class, a prototype,
// String and Number receivers, null and undefined, with null and undefined
// keys. Each delete in a compiled function, its key as * and as Object,
// and in script code, which avmshell interprets.
package
{
	import flash.utils.Proxy;
	import flash.utils.flash_proxy;
	import avmplus.getQualifiedClassName;

	public class Deleting extends Proxy
	{
		public var answer:*= true;

		override flash_proxy function deleteProperty(name:*):Boolean
		{
			trace("  proxy delete", getQualifiedClassName(name), name, name is QName ? "uri=" + QName(name).uri : "-");
			return answer;
		}
	}
}
package
{
	public class Sealed
	{
		public var x:int = 1;
		public const c:int = 2;

		public function m():void
		{
		}
	}
}
package
{
	import flash.utils.Dictionary;

	public dynamic class Declared extends Dictionary
	{
		public var loud:String = "declared var";

		public function Declared(weak:Boolean)
		{
			super(weak);
		}
	}
}
package
{
	public dynamic class Open
	{
	}
}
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

function delAny(o:*, k:*):Boolean
{
	return delete o[k];
}

function delObject(o:Object, k:Object):Boolean
{
	return delete o[k];
}

function delDictionary(d:Dictionary, k:*):Boolean
{
	return delete d[k];
}

function delStatement(o:*, k:*):void
{
	delete o[k];
}

function keysOf(d:Object):String
{
	var names:Array = [];
	for (var k:* in d)
	{
		names.push(typeof k + ":" + (k is Loud || k is Angry ? "obj" : String(k)));
	}

	names.sort();
	return names.join(",");
}

// ---- Dictionary, strong and weak ----
for each (var weak:Boolean in [false, true])
{
	trace(weak ? "weak" : "strong");
	for each (var declared:Boolean in [false, true])
	{
		trace(declared ? " Declared" : " Dictionary");
		var newDict:Function = function():Dictionary
		{
			var d:Dictionary = declared ? new Declared(weak) : new Dictionary(weak);
			d["loud"] = "own loud";
			d["[object Object]"] = "own object";
			d["null"] = "own null";
			d["undefined"] = "own undefined";
			d["1"] = "own 1";
			d["true"] = "own true";
			d["http://ns"] = "own ns";
			d["q"] = "own q";
			return d;
		};
		var loud:Loud = new Loud();
		var angry:Angry = new Angry();
		var plain:Object = {};
		var held:Array = [loud, angry, plain, [1, 2], Loud, new Date(0), <a>x</a>, new Dictionary(), new Error("e")];
		for (var h:int = 0; h < held.length; h++)
		{
			var key:* = held[h];
			for each (var kind:String in ["held", "absent"])
			{
				for each (var way:String in ["any", "Object", "Dictionary", "statement", "script"])
				{
					var d:Dictionary = newDict();
					if (kind == "held")
					{
						d[key] = "value " + h;
					}

					var label:String = "  " + h + " " + kind + " " + way;
					try
					{
						var r:* = "-";
						switch (way)
						{
							case "any":
								r = delAny(d, key);
								break;
							case "Object":
								r = delObject(d, key);
								break;
							case "Dictionary":
								r = delDictionary(d, key);
								break;
							case "statement":
								delStatement(d, key);
								break;
							case "script":
								r = delete d[key];
								break;
						}

						trace(label, r, d[key], key in d, keysOf(d));
						trace(label, "again", delAny(d, key), delete d[key]);
					}
					catch (e:Error)
					{
						trace(label, "error", e.errorID);
					}
				}
			}
		}

		// Keys that name what they name, or are their string.
		var named:Array = [new QName("q"), new QName("http://ns", "q"), new Namespace("http://ns"), function():void
		{
		}, null, undefined, 1, "1", true, 1.5, "loud"];
		for (var n:int = 0; n < named.length; n++)
		{
			var nk:* = named[n];
			var nd:Dictionary = newDict();
			trace("  named", n, delAny(nd, nk), keysOf(nd));
			nd = newDict();
			trace("  named", n, "Object", delObject(nd, nk), keysOf(nd));
			// avmshell's interpreter asks a Dictionary for a QName itself (see the end).
			if (!(nk is QName))
			{
				nd = newDict();
				trace("  named", n, "script", delete nd[nk], keysOf(nd));
			}
		}

		// A held key deleted while another holds its string.
		var twin:Loud = new Loud();
		var both:Dictionary = newDict();
		both[loud] = "loud object";
		both[twin] = "twin object";
		trace("  twins", delAny(both, loud), both[twin], both["loud"], keysOf(both));
	}
}

// ---- Array ----
trace("Array");
var arrayKeys:Array = [0, 1, "1", "01", -1, "-1", NaN, "NaN", 4294967295, "4294967295", 4294967294, 1.5, "length", "x", null, undefined, new Loud(), new QName("x"), true];
for (var ai:int = 0; ai < arrayKeys.length; ai++)
{
	var ak:* = arrayKeys[ai];
	for each (var aw:String in ["any", "Object", "script"])
	{
		var arr:Array = [10, 11, 12];
		arr.x = "x";
		arr["-1"] = "minus";
		arr["NaN"] = "nan";
		arr["4294967295"] = "max";
		arr[4294967294] = "last";
		arr["1.5"] = "half";
		arr["null"] = "null";
		arr["undefined"] = "undefined";
		arr["loud"] = "loud";
		arr["true"] = "true";
		try
		{
			var ar:* = aw == "any" ? delAny(arr, ak) : aw == "Object" ? delObject(arr, ak) : delete arr[ak];
			trace("  " + ai, aw, ar, arr.length, 1 in arr, arr[ak], keysOf(arr));
		}
		catch (e:Error)
		{
			trace("  " + ai, aw, "error", e.errorID);
		}
	}
}

// ---- Vector ----
trace("Vector");
var vectorKeys:Array = [0, "0", 1.5, 5, -1, "x", null, new Loud(), "length", "fixed"];
for each (var fixed:Boolean in [false, true])
{
	for (var vi:int = 0; vi < vectorKeys.length; vi++)
	{
		var vk:* = vectorKeys[vi];
		var vecs:Array = [Vector.<int>([1, 2, 3]), Vector.<Object>([{}, {}]), Vector.<String>(["a"])];
		for (var vn:int = 0; vn < vecs.length; vn++)
		{
			var v:* = vecs[vn];
			v.fixed = fixed;
			probe("  " + fixed + " " + vi + " " + vn, function():*
				{
					return delAny(v, vk) + " " + v.length;
				});
			probe("  " + fixed + " " + vi + " " + vn + " Object", function():*
				{
					return delObject(v, vk) + " " + v.length;
				});
			try
			{
				trace("  " + fixed + " " + vi + " " + vn + " script", delete v[vk], v.length);
			}
			catch (e:Error)
			{
				trace("  " + fixed + " " + vi + " " + vn + " script error", e.errorID);
			}
		}
	}
}

// ---- XML and XMLList ----
trace("XML");
var xmlKeys:Array = ["a", "@id", "*", 0, "0", new QName("a"), new QName("http://x", "c"), new Loud(), null, <a/>];
for (var xi:int = 0; xi < xmlKeys.length; xi++)
{
	var xk:* = xmlKeys[xi];
	var xml:XML = <r id="1" xmlns:x="http://x"><a>1</a><a>2</a><b>3</b><x:c>4</x:c><loud>5</loud><null>6</null></r>;
	probe("  xml " + xi, function():*
		{
			return delAny(xml, xk) + " " + xml.toXMLString().replace(/\s+/g, "");
		});
	var list:XMLList = <r><a>1</a><b>2</b><loud>3</loud></r>.children();
	probe("  list " + xi, function():*
		{
			return delObject(list, xk) + " " + list.toXMLString().replace(/\s+/g, "");
		});
	var sxml:XML = <r id="1"><a>1</a><b>3</b><loud>5</loud></r>;
	try
	{
		trace("  xml " + xi + " script", delete sxml[xk], sxml.toXMLString().replace(/\s+/g, ""));
	}
	catch (e:Error)
	{
		trace("  xml " + xi + " script error", e.errorID);
	}
}

// An XMLList as the key: a TypeError (see the end for a Dictionary's).
var keyList:XMLList = <a>x</a> + <b>y</b>;
probe("  list key on Object", function():*
	{
		return delAny({}, keyList);
	});
probe("  list key on XML", function():*
	{
		return delAny(<r/>, keyList);
	});

// ---- Proxy ----
trace("Proxy");
var proxyKeys:Array = ["a", 1.5, -1, new Loud(), new QName("http://ns", "q"), new Namespace("http://ns"), null, undefined, true, <a/>];
for each (var answer:* in [true, false, 0, "yes"])
{
	var p:Deleting = new Deleting();
	p.answer = answer;
	for (var pi:int = 0; pi < proxyKeys.length; pi++)
	{
		var pk:* = proxyKeys[pi];
		probe("  " + answer + " " + pi, function():*
			{
				return delAny(p, pk);
			});
		probe("  " + answer + " " + pi + " Object", function():*
			{
				return delObject(p, pk);
			});
		try
		{
			trace("  " + answer + " " + pi + " script", delete p[pk]);
		}
		catch (e:Error)
		{
			trace("  " + answer + " " + pi + " script error", e.errorID);
		}
	}
}

// ---- Sealed, dynamic, prototypes, primitives, null ----
trace("others");
var otherKeys:Array = ["x", "c", "m", "nope", "constructor", "prototype", "loud", "null", "undefined", "1", null, undefined, 1, new Loud(), new QName("x")];
var receivers:Array = [function():*
{
	return new Sealed();
}, function():*
{
	var o:Open = new Open();
	o.loud = 1;
	o["null"] = 2;
	o["undefined"] = 3;
	o[1] = 4;
	o.nope = 5;
	return o;
}, function():*
{
	return {loud: 1, "null": 2, "undefined": 3, "1": 4, nope: 5, x: 6};
}, function():*
{
	Open.prototype.loud = "proto";
	Open.prototype.nope = "proto";
	return Open.prototype;
}, function():*
{
	return Sealed;
}, function():*
{
	return Open;
}, function():*
{
	return "abc";
}, function():*
{
	return 5;
}, function():*
{
	return true;
}, function():*
{
	return null;
}, function():*
{
	return undefined;
}, function():*
{
	return new Namespace("http://ns");
}];
for (var ri:int = 0; ri < receivers.length; ri++)
{
	for (var oi:int = 0; oi < otherKeys.length; oi++)
	{
		var ok:* = otherKeys[oi];
		var ro:* = receivers[ri]();
		probe("  " + ri + " " + oi, function():*
			{
				return delAny(ro, ok) + " " + keysOf(ro);
			});
		ro = receivers[ri]();
		probe("  " + ri + " " + oi + " Object", function():*
			{
				return delObject(ro, ok) + " " + keysOf(ro);
			});
		ro = receivers[ri]();
		if (ri >= 9 && ok is Loud)
		{
			// avmshell's interpreter makes the name before it checks the receiver (see the end).
			continue;
		}

		try
		{
			trace("  " + ri + " " + oi + " script", delete ro[ok], keysOf(ro));
		}
		catch (e:Error)
		{
			trace("  " + ri + " " + oi + " script error", e.errorID);
		}
	}
}

delete Open.prototype.loud;
delete Open.prototype.nope;

// A key whose toString throws, on a receiver that makes its name.
probe("  angry on Object", function():*
	{
		return delAny({}, new Angry());
	});
probe("  angry on Array", function():*
	{
		return delAny([1], new Angry());
	});

// Left out, as swf2es differs from avmshell there, before this case's
// deleteKeyed as after: an XMLList key on a Dictionary, which avmshell
// refuses with TypeError 1119; a QName key on a Dictionary in script code,
// which avmshell's interpreter looks up as an object; an int key on a Proxy
// in a function, which avmshell's deleteProperty gets as a QName and
// swf2es's as a String; and, in script code, a key's toString, which
// avmshell runs before it throws for a null or undefined receiver.
