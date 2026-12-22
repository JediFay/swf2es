// leak-node.ts's vectors mode: the SWF child.swf loaded over and over, each
// into an application domain of its own, put on the stage for a few frames,
// then taken off and forgotten. Traces a line for each let go of.
package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.net.URLRequest;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;

	public class LeakVectors extends Sprite
	{
		private var _loader:Loader;
		private var _shown:int = 0;
		private var _dropped:int = 0;

		public function LeakVectors()
		{
			addEventListener(Event.ENTER_FRAME, onFrame);
		}

		private function onFrame(e:Event):void
		{
			if (!_loader)
			{
				_shown = 0;
				_loader = new Loader();
				_loader.load(new URLRequest("child.swf"), new LoaderContext(false, new ApplicationDomain(ApplicationDomain.currentDomain)));
				addChild(_loader);
			}
			else if (_loader.content && ++_shown == 3)
			{
				removeChild(_loader);
				_loader = null;
				_dropped++;
				trace("dropped " + _dropped);
			}
		}
	}
}
