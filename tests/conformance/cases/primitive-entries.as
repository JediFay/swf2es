// The same methods called through a known type and through * or a
// Function. The latter must still check the count before any coercion.
interface Mixer
{
	function mix(a:int, b:uint):int;
}

class BaseMixer implements Mixer
{
	public var bias:int = 3;

	public function mix(a:int, b:uint):int
	{
		return a + int(b) + bias;
	}

	public static function sum(a:int, b:int):int
	{
		return a + b;
	}

	public function choose(flag:Boolean, number:Number, text:String):String
	{
		return flag ? text : String(1 / number);
	}

	public function optional(a:int, b:int = 7):int
	{
		return a + b;
	}

	public function variadic(a:int, ...rest):int
	{
		return a + rest.length;
	}

	public function counted(a:int):int
	{
		return a + arguments.length;
	}
}

class DerivedMixer extends BaseMixer
{
	override public function mix(a:int, b:uint):int
	{
		return super.mix(a, b) + 1;
	}
}

var base:BaseMixer = new DerivedMixer();
var via:Mixer = base;
var dynamicCall:* = base;
var f:Function = base.mix;
var sum:Function = BaseMixer.sum;
var raw:* = "4e";
trace(BaseMixer.sum(0x7fffffff, 1), BaseMixer.sum(raw, 1));
trace(sum("0b11", "4e"), sum(NaN, Infinity), sum(4294967297, -3.5));
trace(base.mix(-5, 0xffffffff), via.mix("4e", -1.5));
trace(dynamicCall.mix(raw, -1), f(raw, -1), f.apply(null, [raw, -1]), f.length, f === base.mix);
trace(base.choose(false, -0.0, null), dynamicCall.choose(1, 0, null) === null);
trace(base.choose(true, 1, raw), dynamicCall.choose("", "-0", "ignored"));
trace(base.optional(1), base.variadic(2, 1, 2), base.counted(3));

var order:String = "";
var first:Object = {valueOf: function():int { order += "a"; return 1; }};
var second:Object = {valueOf: function():int { order += "b"; return 2; }};
trace(base.mix(first, second), order);
order = "";
trace(f(first, second), order);
for each (var args:Array in [[first], [first, second, 3]])
{
	order = "";
	try
	{
		trace(f.apply(null, args));
	}
	catch (e:ArgumentError)
	{
		trace("count", e.errorID, order.length);
	}
}
