package demo
{
	import flash.display.MovieClip;

	public class ScriptHero extends MovieClip
	{
		public static var created:int = 0;
		public var score:int = 0;
		private var secret:int = 42;

		public function ScriptHero(px:Number, py:Number)
		{
			name = "hero";
			x = px;
			y = py;
			created++;
		}

		public function get jump():Function
		{
			return gotoAndStop;
		}

		public function get points():int
		{
			return score * 2;
		}

		public function set points(value:int):void
		{
			score = value / 2;
		}

		public function get unread():String
		{
			throw new Error("inspection ran a getter");
		}

		public function set targets(value:Vector.<ScriptHero>):void
		{
			throw new Error("inspection ran a setter");
		}

		public function move(dx:Number, dy:Number = 0):ScriptHero
		{
			x += dx;
			y += dy;
			return this;
		}

		public static function same(value:ScriptHero):ScriptHero
		{
			return value;
		}

		public function makeCounter():Function
		{
			var counter:Function = function():int
			{
				return counter.count++;
			};
			counter.count = 1;
			return counter;
		}

		public function fail():void
		{
			throw new Error("script failed");
		}
	}
}

package demo
{
	import flash.events.IEventDispatcher;

	public interface ScriptEvents extends IEventDispatcher
	{
		function reset():void;
	}
}

package demo
{
	import flash.utils.Proxy;
	import flash.utils.flash_proxy;

	public dynamic class ScriptLookup extends Proxy
	{
		override flash_proxy function hasProperty(name:*):Boolean
		{
			throw new Error("unexpected property test");
		}

		override flash_proxy function getProperty(name:*):*
		{
			return "read " + name;
		}
	}
}
