// JSON.stringify of sealed and dynamic class instances: member set (public
// vars, consts, readable accessors, [Transient] including split base/subclass
// accessors, package and file-private interfaces, custom public namespaces,
// toJSON) and single evaluation of overridden accessors.
package
{
	public namespace custom = "http://example.com/custom";

	public interface IFoo
	{
		function get ifg():int;
		function imethod():int;
	}

	public class Base implements IFoo
	{
		public static var bstat:int = 95;
		public var bv1:int = 1;
		public const bc1:int = 2;
		private var bpriv:int = 99;
		protected var bprot:int = 98;
		internal var bint:int = 97;
		[Transient]
		public var btransVar:int = 94;

		public var overCalls:int = 0;
		public function get ifg():int
		{
			return 7;
		}
		public function imethod():int
		{
			return 8;
		}
		public function get bget():int
		{
			return 10;
		}
		public function get bgetset():int
		{
			return 11;
		}
		public function set bgetset(v:int):void
		{
		}
		public function set bwriteonly(v:int):void
		{
		}
		public function get bover():int
		{
			overCalls++;
			return 12;
		}
		public function get bsplit():int
		{
			return 15;
		}
		public function get bsplitTrans():int
		{
			return 16;
		}
		public function set bsubAddsGet(v:int):void
		{
		}
		public function bmethod():int
		{
			return 19;
		}
	}

	public class Sub extends Base
	{
		public var sv1:int = 20;
		public const sc1:int = 21;
		public function get sget():int
		{
			return 22;
		}
		override public function get bover():int
		{
			overCalls++;
			return 120;
		}
		public function set bsplit(v:int):void
		{
		}
		[Transient]
		public function set bsplitTrans(v:int):void
		{
		}
		public function get bsubAddsGet():int
		{
			return 17;
		}
	}

	public dynamic class DynSub extends Base
	{
		public var dv1:int = 30;
		public function get dget():int
		{
			return 31;
		}
	}

	public class ToJsonBase
	{
		public var a:int = 1;
		public function toJSON(k:String):*
		{
			return {from: k, a: a};
		}
	}

	public class ToJsonSub extends ToJsonBase
	{
		public var b:int = 2;
	}

	public class As3ToJson
	{
		public var a:int = 1;
		AS3 function toJSON(k:String):*
		{
			return "as3";
		}
	}

	public class CustomNsSealed
	{
		public var pub:int = 1;
		custom var onlyCustom:int = 2;
	}

	public dynamic class CustomNsDyn
	{
		public var pub:int = 1;
		custom var onlyCustom:int = 2;
	}

	public class CustomNsClash
	{
		public var clash:int = 1;
		custom var clash:int = 2;
	}
}

interface IPriv
{
	function get pg():int;
}

class PrivImpl implements IPriv
{
	public var v:int = 2;
	public var pgCalls:int = 0;
	public function get pg():int
	{
		pgCalls++;
		return 1;
	}
}

function sortedPairs(s:String):String
{
	var o:Object = JSON.parse(s);
	var out:Array = [];
	for (var k:String in o)
	{
		out.push(k + "=" + o[k]);
	}
	out.sort();
	return out.join(",");
}

function runCheck(label:String, obj:Object):void
{
	var counts:Object = {};
	var raw:String = JSON.stringify(obj, function(k:String, v:*):*
	{
		if (k !== "")
		{
			counts[k] = (counts[k] || 0) + 1;
		}
		return v;
	});
	var dups:Array = [];
	for (var name:String in counts)
	{
		if (counts[name] > 1)
		{
			dups.push(name + ":" + counts[name]);
		}
	}
	dups.sort();
	trace(label + ":replacer", "dups=" + dups.join(","), "pairs=" + sortedPairs(raw));
	trace(label + ":direct", "pairs=" + sortedPairs(JSON.stringify(obj)));
}

var b:Base = new Base();
runCheck("Base", b);
trace("Base overCalls:", b.overCalls);

var s:Sub = new Sub();
runCheck("Sub", s);
trace("Sub overCalls:", s.overCalls);

var d:DynSub = new DynSub();
d.z = 100;
d.a = 101;
d["2"] = 102;
d["0"] = 103;
runCheck("DynSub", d);

var p:PrivImpl = new PrivImpl();
runCheck("PrivImpl", p);
trace("PrivImpl pgCalls:", p.pgCalls);

trace("ToJsonSub:", sortedPairs(JSON.stringify(new ToJsonSub())));
trace("As3ToJson:", sortedPairs(JSON.stringify(new As3ToJson())));

var d2:DynSub = new DynSub();
d2.dyn = 5;
d2.toJSON = function(k:String):*
{
	return "dynToJSON:" + k;
};
trace("DynSub toJSON:", JSON.stringify(d2));

try
{
	trace("CustomNsSealed:", JSON.stringify(new CustomNsSealed()));
}
catch (e:Error)
{
	trace("CustomNsSealed err:", e.name, e.errorID);
}

var cd:CustomNsDyn = new CustomNsDyn();
trace("CustomNsDyn empty:", sortedPairs(JSON.stringify(cd)));
cd.onlyCustom = 99;
trace("CustomNsDyn set:", sortedPairs(JSON.stringify(cd)));
trace("CustomNsClash:", sortedPairs(JSON.stringify(new CustomNsClash())));
trace("Class Base:", JSON.stringify(Base));
