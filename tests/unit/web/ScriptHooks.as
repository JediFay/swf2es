package hooks
{
	public interface IScorer
	{
		function score(n:int):int;
	}
}

package hooks
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;

	public class Base implements IScorer
	{
		public static var lastError:Error;
		public var hp:int = 10;
		public var pings:int = 0;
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

		public function onPing(event:Event):void
		{
			pings++;
		}

		// Recursion without end: the stack's overflow, Error 1023.
		public function deep(n:int):int
		{
			return deep(n + 1) + 1;
		}

		// Unsupported without a renderer: an IllegalOperationError.
		public function snap():String
		{
			new BitmapData(1, 1).draw(new Sprite());
			return "drawn";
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
	import flash.display.Loader;
	import flash.errors.IllegalOperationError;
	import flash.events.Event;
	import flash.events.EventDispatcher;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;
	import flash.utils.ByteArray;

	public class Runner
	{
		public static var loaders:Array = [];
		public static var loaded:Array = [];

		// A SWF, its bytes as a string's char codes, into a child domain of its own.
		public static function load(swf:String):void
		{
			var bytes:ByteArray = new ByteArray();
			for (var i:int = 0; i < swf.length; i++)
			{
				bytes.writeByte(swf.charCodeAt(i));
			}

			var context:LoaderContext = new LoaderContext(false, new ApplicationDomain(ApplicationDomain.currentDomain));
			context.allowCodeImport = true;
			var loader:Loader = new Loader();
			loader.contentLoaderInfo.addEventListener(Event.COMPLETE, loadedChild);
			loader.loadBytes(bytes, context);
			loaders.push(loader);
		}

		private static function loadedChild(event:Event):void
		{
			loaded.push(event.target.content);
		}

		public static function unload():void
		{
			for (var i:int = 0; i < loaders.length; i++)
			{
				loaders[i].contentLoaderInfo.removeEventListener(Event.COMPLETE, loadedChild);
				loaders[i].unloadAndStop();
			}

			loaders = [];
			loaded = [];
		}

		public static var held:Function;

		public static function hold(b:Base):Boolean
		{
			var f:Function = b.score;
			var same:Boolean = held == null || held == f;
			held = f;
			return same;
		}

		public static function callHeld(n:int):int
		{
			return held(n);
		}

		public static function sameClosure(b:Base, f:Function):Boolean
		{
			return b.score == f;
		}

		public static function listen(d:EventDispatcher, b:Base):void
		{
			d.addEventListener("ping", b.onPing);
		}

		public static function unlisten(d:EventDispatcher, b:Base):void
		{
			d.removeEventListener("ping", b.onPing);
		}

		public static function overflow(b:Base):String
		{
			try
			{
				b.deep(0);
			}
			catch (e:Error)
			{
				return "Error " + e.errorID;
			}

			return "none";
		}

		public static function unsupported(f:Function):String
		{
			try
			{
				return f();
			}
			catch (e:IllegalOperationError)
			{
				return "IllegalOperationError";
			}
			catch (e:*)
			{
				return "other " + e;
			}

			return "";
		}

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
