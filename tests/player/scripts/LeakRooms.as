// leak.ts's rooms mode: every other frame another room, whose bitmaps take
// the place of the last one's. One room in two draws its art into its
// BitmapData, of sizes that change from room to room, which then live on the
// GPU; the next only sets pixels of its own, so that its textures take the
// ids of those drawn into. A room left disposes half its bitmaps and forgets
// the rest. A line traced a room. `side` is the least side of a bitmap (32).
package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;

	public class LeakRooms extends Sprite
	{
		private const _art:Shape = new Shape();
		private var _bitmaps:Array = [];
		private var _frame:int = 0;
		private var _made:int = 0;
		private var _side:int = 32;

		public function LeakRooms()
		{
			_side = int(loaderInfo.parameters.side) || _side;
			for (var i:int = 0; i < 40; i++)
			{
				_art.graphics.beginFill((i * 104729) & 0xFFFFFF);
				_art.graphics.drawCircle((i * 13) % 100, (i * 29) % 100, 4 + i % 9);
				_art.graphics.endFill();
			}

			addEventListener(Event.ENTER_FRAME, onFrame);
		}

		private function onFrame(e:Event):void
		{
			_frame++;
			if (_frame % 2 != 0)
			{
				return;
			}

			leave();
			enter();
			_made++;
			trace("room " + _made);
		}

		private function leave():void
		{
			for (var i:int = 0; i < _bitmaps.length; i++)
			{
				const shown:Bitmap = _bitmaps[i];
				removeChild(shown);
				if (i % 2 == 0)
				{
					shown.bitmapData.dispose();
				}
			}

			_bitmaps = [];
		}

		private function enter():void
		{
			const drawn:Boolean = _made % 2 == 0;
			const count:int = 4 + _made % 5 * 2;
			for (var i:int = 0; i < count; i++)
			{
				const width:int = _side + (_made * 37 + i * 53) % _side;
				const height:int = _side + (_made * 59 + i * 31) % _side;
				const data:BitmapData = new BitmapData(width, height, true, 0);
				if (drawn)
				{
					data.draw(_art, new Matrix(width / 100, 0, 0, height / 100));
				}
				else
				{
					data.setPixel32(i, i, 0xFF336699);
				}

				const shown:Bitmap = new Bitmap(data);
				shown.width = shown.height = 20;
				shown.x = i * 7;
				addChild(shown);
				_bitmaps.push(shown);
			}
		}
	}
}
