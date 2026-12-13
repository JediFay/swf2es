// The default XML namespace a callee sees when its caller set another. A
// method compiled from AS3 sees the one of the scope it was made in,
// whatever its caller set, as avmplus' MethodFrame::findDxns stops at the
// nearest frame of a method: a function, a class's constructor, getter,
// setter, method and static method, a method called through an interface,
// super or an untyped value, a closure, one a native calls back, and a
// toString a coercion calls. XML's, XMLList's and QName's natives, reached
// by new or by a call of their class, see their caller's, which is the one
// of the method calling them. A method between the caller and the callee
// that does nothing with XML itself changes none of this.
package
{
	public class Reader implements IReader
	{
		public var seen:String;

		public function Reader()
		{
			seen = new QName("c").uri;
		}

		public function get uri():String
		{
			return new QName("g").uri;
		}

		public function set uri(v:String):void
		{
			seen = v + new QName("s").uri;
		}

		public function read():String
		{
			return new QName("m").uri;
		}

		public function toString():String
		{
			return "R" + new QName("t").uri;
		}

		public static function readStatic():String
		{
			return new QName("st").uri;
		}
	}
}

interface IReader
{
	function read():String;
}

class Sub extends Reader
{
	override public function read():String
	{
		return "sub" + super.read();
	}
}

// Its two b in urn:caller, which an unqualified name finds only where that
// is the default XML namespace.
var doc:XML = <a><b xmlns="urn:caller"/><b xmlns="urn:caller"/></a>;

function readFn():String
{
	return new QName("f").uri;
}

function readXml(x:XML):String
{
	return String(x.child("b").length()) + x.b.length();
}

function setsItsOwn():void
{
	default xml namespace = "urn:inner";
}

// Between the caller and the callee: nothing here reads the namespace.
function viaFunction():String
{
	return readFn();
}

function viaNew():String
{
	return new Reader().seen;
}

function viaGetter(r:Reader):String
{
	return r.uri;
}

function viaSetter(r:Reader):String
{
	r.uri = "v";
	return r.seen;
}

function viaMethod(r:Reader):String
{
	return r.read();
}

function viaStatic():String
{
	return Reader.readStatic();
}

function viaInterface(i:IReader):String
{
	return i.read();
}

function viaSuper():String
{
	return new Sub().read();
}

function viaUntyped(o:*):String
{
	return o.read();
}

function viaClosure(f:Function):String
{
	return f();
}

function viaNative(f:Function):String
{
	var a:Array = [1];
	return a.map(f).join();
}

function viaCoercion(r:Reader):String
{
	return "" + r;
}

function viaConversion(r:Reader):String
{
	return String(r);
}

function viaSetsItsOwn():String
{
	setsItsOwn();
	return readFn();
}

function viaTwo():String
{
	return viaFunction();
}

// These read it themselves, in their own scope's.
function ownQName():String
{
	return new QName("q").uri;
}

function ownXml(x:XML):String
{
	return readXml(x) + x.b.length();
}

// XML's, XMLList's and QName's constructors and conversions, reached by new
// and by a call of the class as a value; each untyped, read by the caller.
function newXml():Object
{
	return new XML("<b/>");
}

function newXmlList():Object
{
	return new XMLList("<b/>");
}

function parenXmlNew():Object
{
	return new (XML)("<b/>");
}

function parenXmlListNew():Object
{
	return new (XMLList)("<b/>");
}

function parenXmlCall():Object
{
	return (XML)("<b/>");
}

function parenQNameCall():Object
{
	return (QName)("c");
}

function uriOf(o:*):String
{
	if (o is QName)
	{
		return o.uri;
	}
	if (o is XMLList)
	{
		o = o[0];
	}
	return o.name().uri;
}

function makeReader():Function
{
	default xml namespace = "urn:made";
	return function(... rest):String
	{
		return new QName("r").uri;
	};
}

function makeForwarder():Function
{
	default xml namespace = "urn:made";
	return function():String
	{
		return readFn();
	};
}

function show(name:String, f:Function):void
{
	try
	{
		trace(name, "[" + f() + "]");
	}
	catch (e:Error)
	{
		trace(name, "error", e.errorID);
	}
}

// Each callee called from here, and from closures made here, which see
// what is set here.
function run(label:String, sets:Boolean):void
{
	if (sets)
	{
		default xml namespace = "urn:caller";
	}
	trace(label, "caller before", "[" + new QName("x").uri + "]");
	var r:Reader = new Reader();
	var reader:Function = makeReader();
	var forwarder:Function = makeForwarder();
	var x:XML = doc;
	show(label + " function", viaFunction);
	show(label + " new", viaNew);
	show(label + " getter", function():String
		{
			return viaGetter(r);
		});
	show(label + " setter", function():String
		{
			return viaSetter(r);
		});
	show(label + " method", function():String
		{
			return viaMethod(r);
		});
	show(label + " static", viaStatic);
	show(label + " interface", function():String
		{
			return viaInterface(r);
		});
	show(label + " super", viaSuper);
	show(label + " untyped", function():String
		{
			return viaUntyped(r);
		});
	show(label + " closure", function():String
		{
			return viaClosure(reader);
		});
	show(label + " forwarder", function():String
		{
			return viaClosure(forwarder);
		});
	show(label + " native", function():String
		{
			return viaNative(reader);
		});
	show(label + " coercion", function():String
		{
			return viaCoercion(r);
		});
	show(label + " conversion", function():String
		{
			return viaConversion(r);
		});
	show(label + " sets its own", viaSetsItsOwn);
	show(label + " two deep", viaTwo);
	show(label + " own QName", ownQName);
	show(label + " own XML", function():String
		{
			return ownXml(x);
		});
	trace(label, "direct function", "[" + viaFunction() + "]");
	trace(label, "direct new", "[" + viaNew() + "]");
	trace(label, "direct getter", "[" + viaGetter(r) + "]");
	trace(label, "direct sets its own", "[" + viaSetsItsOwn() + "]");
	trace(label, "direct closure", "[" + viaClosure(reader) + "]");
	trace(label, "direct native", "[" + viaNative(reader) + "]");
	trace(label, "direct coercion", "[" + viaCoercion(r) + "]");
	trace(label, "direct own QName", "[" + ownQName() + "]");
	trace(label, "direct own XML", "[" + ownXml(x) + "]");
	trace(label, "new XML", "[" + uriOf(newXml()) + "]");
	trace(label, "new XMLList", "[" + uriOf(newXmlList()) + "]");
	trace(label, "new (XML)", "[" + uriOf(parenXmlNew()) + "]");
	trace(label, "new (XMLList)", "[" + uriOf(parenXmlListNew()) + "]");
	trace(label, "(XML)(s)", "[" + uriOf(parenXmlCall()) + "]");
	trace(label, "(QName)(s)", "[" + uriOf(parenQNameCall()) + "]");
	trace(label, "caller's XML", "[" + x.b.length() + "]");
	trace(label, "caller after", "[" + new QName("x").uri + "]");
}

run("unset", false);
run("set", true);
trace("top after", "[" + new QName("x").uri + "]");
