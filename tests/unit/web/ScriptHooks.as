package hooks
{
	public interface IScorer
	{
		function score(n:int):int;
	}
}

package hooks
{
	public class Base implements IScorer
	{
		public static var lastError:Error;
		public var hp:int = 10;
		private var secret:int = 7;

		public function Base()
		{
		}

		// int in and out: an entry for bound calls beside its own.
		public function score(n:int):int
		{
			return n * 2;
		}

		// A class-typed parameter: two entries too.
		public function pick(other:Base):Base
		{
			return other;
		}

		// No required parameter: one entry for every call.
		public function word():String
		{
			return "base";
		}

		public function get level():int
		{
			return hp / 2;
		}

		public function set level(value:int):void
		{
			hp = value * 2;
		}

		public static function make(n:int):int
		{
			return n + 1;
		}

		private function hidden(n:int):int
		{
			return n + secret;
		}

		public function callHidden(n:int):int
		{
			return hidden(n);
		}

		public function fail(message:String):int
		{
			lastError = new Error(message);
			throw lastError;
		}
	}
}

package hooks
{
	public interface IOther
	{
		function score(n:int):int;
	}
}

package hooks
{
	public class Plain extends Base
	{
	}
}

package hooks
{
	// An interface its base does not implement, for a method it inherits.
	public class Other extends Base implements IOther
	{
	}
}

package hooks
{
	public class Over extends Base
	{
		override public function score(n:int):int
		{
			return super.score(n) + 1;
		}

		// A super call by name: rt.callSuper.
		public function scoreByName(n:int):int
		{
			var f:Function = super.score;
			return f(n);
		}
	}
}

package hooks
{
	import flash.events.Event;
	import flash.events.EventDispatcher;

	public class Runner
	{
		public static function typed(b:Base, n:int):int
		{
			return b.score(n);
		}

		public static function viaInterface(s:IScorer, n:int):int
		{
			return s.score(n);
		}

		public static function viaOther(s:IOther, n:int):int
		{
			return s.score(n);
		}

		public static function untyped(b:*, n:*):*
		{
			return b.score(n);
		}

		public static function picked(b:Base, other:Base):Base
		{
			return b.pick(other);
		}

		public static function word(b:Base):String
		{
			return b.word();
		}

		public static function readLevel(b:Base):int
		{
			return b.level;
		}

		public static function writeLevel(b:Base, value:int):int
		{
			b.level = value;
			return b.hp;
		}

		public static function untypedLevel(b:*):*
		{
			return b.level;
		}

		public static function setUntypedLevel(b:*, value:*):*
		{
			b.level = value;
			return b.hp;
		}

		public static function make(n:int):int
		{
			return Base.make(n);
		}

		public static function closure(b:Base):Function
		{
			return b.score;
		}

		public static function caught(b:Base, n:int):String
		{
			try
			{
				return String(b.score(n));
			}
			catch (e:Error)
			{
				return "Error " + e.message;
			}
			catch (e:*)
			{
				return "value " + e;
			}

			return "";
		}

		public static function failed(b:Base, message:String):String
		{
			try
			{
				b.fail(message);
			}
			catch (e:*)
			{
				return e === Base.lastError ? "same" : "other " + e;
			}

			return "none";
		}

		public static function call(f:Function, a:*, b:*):*
		{
			return f(a, b);
		}

		public static function lengthOf(f:Function):int
		{
			return f.length;
		}

		public static function dispatch(d:EventDispatcher, type:String):Boolean
		{
			return d.dispatchEvent(new Event(type));
		}
	}
}

package
{
	import flash.display.MovieClip;
	import hooks.*;

	public class ScriptHooks extends MovieClip
	{
		// Every class made before the page hooks any.
		public var made:Array = [new Base(), new Plain(), new Over(), new Other(), new Runner()];
	}
}
