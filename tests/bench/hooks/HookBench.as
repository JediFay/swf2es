package bench
{
	public class Target
	{
		public var total:int = 0;

		public function hooked(n:int):int
		{
			total += n;
			return total;
		}

		public function other(n:int):int
		{
			total -= n;
			return total;
		}

		public function a(n:int):int
		{
			return n + 1;
		}

		public function b(n:int):int
		{
			return n + 2;
		}

		public function c(n:int):int
		{
			return n + 3;
		}

		public function d(n:int):int
		{
			return n + 4;
		}
	}
}

package bench
{
	// A class of its own, untouched by the hooks on Target's.
	public class Elsewhere
	{
		public var total:int = 0;

		public function other(n:int):int
		{
			total -= n;
			return total;
		}
	}
}

package bench
{
	public class Warm1
	{
		public var v:int = 1;

		public function a(n:int):int
		{
			return n + v;
		}

		public function get w():int
		{
			return v;
		}
	}
}

package bench
{
	public class Warm2 extends Warm1
	{
		override public function a(n:int):int
		{
			return n - v;
		}
	}
}

package bench
{
	public class Warm3
	{
		public function a(n:Number):Number
		{
			return n * 2;
		}

		public function get w():String
		{
			return "w";
		}
	}
}

package bench
{
	import flash.display.Sprite;
	import flash.geom.Point;

	public class Loops
	{
		public static function hookedBound(t:Target, count:int):int
		{
			var r:int = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = t.hooked(i & 7);
			}

			return r;
		}

		public static function otherBound(t:Target, count:int):int
		{
			var r:int = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = t.other(i & 7);
			}

			return r;
		}

		public static function hookedUntyped(t:*, count:int):*
		{
			var r:* = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = t.hooked(i & 7);
			}

			return r;
		}

		// The runtime's untyped calls of a SWF reach many methods of many
		// classes with arguments of every kind, not one method with ints:
		// the paths they share have seen all of those before any hook.
		// A method's closure read again: the runtime's cache of them.
		public static function closureRead(t:Target, count:int):int
		{
			var f:Function = null;
			for (var i:int = 0; i < count; i++)
			{
				f = t.other;
			}

			return f.length;
		}

		// The hooked method's closure, read once and called.
		public static function closureCall(t:Target, count:int):int
		{
			var f:Function = t.hooked;
			var r:int = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = f(i & 7);
			}

			return r;
		}

		// A closure made for each of many objects.
		public static function closureMade(t:Target, count:int):int
		{
			var f:Function = null;
			for (var i:int = 0; i < count; i++)
			{
				f = new Target().other;
			}

			return f.length;
		}

		public static function elsewhereUntyped(t:*, count:int):*
		{
			var r:* = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = t.other(i & 7);
			}

			return r;
		}

		public static function warm(t:*, count:int):*
		{
			var others:Array = [new Warm1(), new Warm2(), new Warm3(), t];
			// The player's natives, which a SWF's untyped calls reach too.
			var sprite:* = new Sprite();
			var date:* = new Date(0);
			var point:* = new Point(1, 2);
			var r:* = 0;
			for (var i:int = 0; i < count; i++)
			{
				var o:* = others[i & 3];
				// Arguments of every kind: an untyped call's array of them is too.
				r = t.a(i) + t.b(i + 0.5) + t.c("1") + t.d(o) + o.a(i);
				if (o is Warm1 || o is Warm3)
				{
					r = o.w;
				}

				r = sprite.hasEventListener("x");
				r = date.getTime();
				r = point.add(point);
			}

			return r;
		}

		public static function otherUntyped(t:*, count:int):*
		{
			var r:* = 0;
			for (var i:int = 0; i < count; i++)
			{
				r = t.other(i & 7);
			}

			return r;
		}
	}
}

package
{
	import flash.display.Sprite;

	public class HookBench extends Sprite
	{
	}
}
