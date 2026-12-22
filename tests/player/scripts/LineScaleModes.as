package
{
	import flash.display.Shape;
	import flash.display.Sprite;

	/**
	 * Each scale mode's line in a shape twice as wide, then in one twice as
	 * high: one vertical is as wide as its x scale makes it, one horizontal
	 * as its y scale does.
	 */
	public class LineScaleModes extends Sprite
	{
		private static const MODES:Vector.<String> = new <String>["normal", "none", "vertical", "horizontal"];

		public function LineScaleModes()
		{
			for (var i:int = 0; i < MODES.length; i++)
			{
				line(i, 0, 2, 1);
				line(i, 1, 1, 2);
			}

			trace("drawn");
		}

		private function line(column:int, row:int, scaleX:Number, scaleY:Number):void
		{
			const s:Shape = new Shape();
			s.graphics.lineStyle(8, 0x103070, 1, false, MODES[column], "none");
			s.graphics.moveTo(6 / scaleX, 20 / scaleY);
			s.graphics.lineTo(28 / scaleX, 20 / scaleY);
			s.graphics.moveTo(46 / scaleX, 6 / scaleY);
			s.graphics.lineTo(46 / scaleX, 34 / scaleY);
			s.scaleX = scaleX;
			s.scaleY = scaleY;
			s.x = column * 60;
			s.y = row * 40;
			this.addChild(s);
		}
	}
}
