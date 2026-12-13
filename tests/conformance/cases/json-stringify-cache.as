// JSON.stringify cache invalidation and snapshot semantics: Namespace values,
// getters under a property list, numeric Vector snapshots when later toJSON
// mutates the Vector, and a toJSON getter mutating a primitive prototype.

class G1
{
	public var b:Number = 2;
	public function get a():Number
	{
		Number.prototype.toJSON = function(k:*):*
		{
			return "N" + k;
		};
		return 1;
	}
}

class G3
{
	public var s:String = "x";
	public function get toJSON():*
	{
		String.prototype.toJSON = function(k:*):*
		{
			return "S";
		};
		return null;
	}
}

// 1. Namespace serializes as omitted/null after probing Namespace.prototype.toJSON.
var ns:Namespace = new Namespace("u");
trace("ns direct:", JSON.stringify(ns));
trace("ns array:", JSON.stringify([ns]));
trace("ns object:", JSON.stringify({ ns: ns }));
Namespace.prototype.toJSON = function(k:*):*
{
	return "NS:" + k + ":" + this.uri;
};
trace("ns proto:", JSON.stringify(ns));
trace("ns proto obj:", JSON.stringify({ ns: ns }));
delete Namespace.prototype.toJSON;
trace("ns after delete:", JSON.stringify(ns));

// 2. Property-list getter mutating Number.prototype.toJSON.
trace("prop list:", JSON.stringify(new G1(), ["a", "b"]));
delete Number.prototype.toJSON;
trace("prop list clean:", JSON.stringify(new G1(), ["b"]));

// 3. Numeric Vectors snapshot their elements before later toJSON callbacks run.
var vi:Vector.<int> = new <int>[1, -2, 3];
var vu:Vector.<uint> = new <uint>[1, 4294967295, 3];
var vn:Vector.<Number> = new <Number>[1.5, 2.5];
var mutator:Object = {
	toJSON: function(k:*):*
	{
		vi[0] = 99;
		vu[0] = 77;
		vn[0] = 55.5;
		return 1;
	}
};
trace("vectors:", JSON.stringify([vi, vu, vn, mutator]));
trace("vectors after:", JSON.stringify([vi, vu, vn]));

// 4. toJSON defined as a getter mutating String.prototype.toJSON.
trace("getter toJSON:", JSON.stringify(new G3()));
delete String.prototype.toJSON;
