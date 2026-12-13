package
{
	import flash.display.Loader;
	import flash.display.Sprite;
	import flash.external.ExternalInterface;
	import flash.system.ApplicationDomain;
	import flash.system.LoaderContext;

	// Played from bytes, a SWF that loadBytes its own bytes into a domain of their own, so that
	// the child runs its own code: whether each may use ExternalInterface, the child's judged by
	// the URL its loadBytes gives it, its loader's.
	public class BytesSelfLoad extends Sprite
	{
		public function BytesSelfLoad()
		{
			if (loaderInfo.loader != null)
			{
				trace("bytes-self: child " + ExternalInterface.available);
				return;
			}

			trace("bytes-self: root " + ExternalInterface.available);
			var loader:Loader = new Loader();
			addChild(loader);
			loader.loadBytes(loaderInfo.bytes, new LoaderContext(false, new ApplicationDomain()));
		}
	}
}
