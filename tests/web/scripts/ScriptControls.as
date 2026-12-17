package
{
	import flash.display.MovieClip;
	import flash.external.ExternalInterface;

	public class ScriptControls extends MovieClip
	{
		public function ScriptControls()
		{
			if (ExternalInterface.available)
			{
				y = 10;
			}
		}

		override public function stop():void
		{
			y = 4;
			super.stop();
		}

		override public function get totalFrames():int
		{
			stage.removeChild(this);
			return super.totalFrames;
		}

		override public function get x():Number
		{
			y = 8;
			return super.x;
		}
	}
}
