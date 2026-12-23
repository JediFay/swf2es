// leak-node.ts's kept mode: SWFs loaded one after another into a domain it
// keeps, as an online game loads the gear of each player that passes, what is
// in each shown and dropped. Their classes stay with the domain, as Flash's
// do, and make their symbols again whenever they are asked for.
package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.net.URLRequest;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;

	public class LeakGearDomain extends Sprite
	{
		private const _kept:ApplicationDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
		private var _loader:Loader;
		private var _count:int = 0;

		public function LeakGearDomain()
		{
			next();
		}

		private function next():void
		{
			_loader = new Loader();
			_loader.contentLoaderInfo.addEventListener(Event.COMPLETE, loaded);
			_loader.load(new URLRequest(nameOf(_count) + ".swf"), new LoaderContext(false, _kept));
		}

		private function nameOf(index:int):String
		{
			return "LeakGear" + (10000 + index);
		}

		private function make(index:int):String
		{
			const gear:Class = _kept.getDefinition(nameOf(index)) as Class;
			const made:Object = new gear();
			addChild(made as Sprite);
			const described:String = made.describe();
			removeChild(made as Sprite);
			return described;
		}

		private function loaded(event:Event):void
		{
			_loader.unload();
			trace("loaded " + make(_count));
			trace("first " + make(0));
			_count++;
			next();
		}
	}
}
