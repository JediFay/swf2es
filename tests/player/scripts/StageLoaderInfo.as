package
{
	import flash.display.Loader;
	import flash.display.LoaderInfo;
	import flash.display.MovieClip;
	import flash.display.Sprite;

	/**
	 * The Stage's LoaderInfo tells the main SWF's URL, content and bytes, but never its header: Error #2099 for
	 * good, also from an object on the stage itself. So a game that reads the first two objects' sizes in a try,
	 * and the stage's in its catch, reads the stage's once it has put something on it.
	 */
	public class StageLoaderInfo extends MovieClip
	{
		private static const FACTS:Array = ["width", "height", "frameRate", "swfVersion", "actionScriptVersion",
			"sameDomain", "childAllowsParent", "parentAllowsChild", "contentType"];

		private var on:Sprite = new Sprite();

		public function StageLoaderInfo()
		{
			stage.addChild(on);
			addFrameScript(2, third);
		}

		private function third():void
		{
			stop();
			var info:LoaderInfo = stage.loaderInfo;
			trace("same", info === loaderInfo, on.loaderInfo === info, on.root === stage);
			trace("told", info.url === loaderInfo.url, info.loaderURL === loaderInfo.loaderURL,
					info.content === this, info.bytesLoaded === loaderInfo.bytesLoaded,
					info.bytesTotal === loaderInfo.bytesTotal, info.bytes.length === loaderInfo.bytes.length,
					info.applicationDomain !== null, info.loader);
			facts("root", loaderInfo);
			facts("stage", info);
			facts("on the stage", on.loaderInfo);
			facts("unloaded", new Loader().contentLoaderInfo);
			trace("size", size());
		}

		private function facts(name:String, info:LoaderInfo):void
		{
			for each (var fact:String in FACTS)
			{
				try
				{
					trace(name, fact, info[fact]);
				}
				catch (e:Error)
				{
					trace(name, fact, "threw", e.errorID);
				}
			}
		}

		private function size():String
		{
			var width:int = 0;
			var height:int = 0;

			try
			{
				width = stage.getChildAt(0).loaderInfo.width;
				width = stage.getChildAt(1).loaderInfo.width;
			}
			catch (e:Error)
			{
				width = stage.stageWidth;
				height = stage.stageHeight;
			}

			return width + "x" + height;
		}
	}
}
