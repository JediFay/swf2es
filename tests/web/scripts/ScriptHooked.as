package demo
{
	public class Counter
	{
		public var total:int = 0;

		public function add(n:int):int
		{
			total += n;
			return total;
		}

		public static function run(c:Counter, times:int):int
		{
			var r:int = 0;
			for (var i:int = 0; i < times; i++)
			{
				r = c.add(1);
			}

			return r;
		}

		public static function apply(f:Function, value:*):*
		{
			return f(value);
		}
	}
}

package
{
	import flash.display.Sprite;

	public class ScriptHooked extends Sprite
	{
	}
}
