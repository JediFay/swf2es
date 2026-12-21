package
{
	import flash.display.BitmapData;
	import flash.display.BlendMode;
	import flash.display.GradientType;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;

	// Plays 20 frames without drawing into a bitmap, then draws a sprite of the
	// bitmap's size into a new one on each of the next 40, each time elsewhere,
	// added so that its pixels are made on the CPU, and traces a hash of them all.
	public class RasterThreads extends Sprite
	{
		private const _quiet:int = 20;
		private const _draws:int = 40;
		private var _art:Sprite = new Sprite();
		private var _frame:int = 0;
		private var _hash:uint = 0x811c9dc5;

		public function RasterThreads()
		{
			const box:Matrix = new Matrix();
			for (var i:int = 0; i < 24; i++)
			{
				const x:Number = (i * 97) % 400;
				const y:Number = (i * 61) % 300;
				if (i % 3 == 0)
				{
					box.createGradientBox(120, 120, i, x, y);
					_art.graphics.beginGradientFill(GradientType.LINEAR, [0xff8040, 0x204080], [0.9, 0.6], [0, 255], box);
				}
				else
				{
					_art.graphics.beginFill(0x103050 + i * 0x050a07, 0.8);
				}

				_art.graphics.drawEllipse(x, y, 90 + (i * 13) % 60, 70 + (i * 29) % 80);
				_art.graphics.endFill();
			}

			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(event:Event):void
		{
			_frame++;
			if (_frame == _quiet)
			{
				trace("raster: quiet");
			}

			if (_frame <= _quiet)
			{
				return;
			}

			const data:BitmapData = new BitmapData(480, 360, true, 0x40102030);
			data.draw(_art, new Matrix(1, 0, 0, 1, _frame / 4, _frame / 8), null, BlendMode.ADD);
			const pixels:Vector.<uint> = data.getVector(data.rect);
			data.dispose();
			for (var i:int = 0; i < pixels.length; i += 7)
			{
				_hash = (_hash ^ pixels[i]) * 31;
			}

			if (_frame == _quiet + _draws)
			{
				removeEventListener(Event.ENTER_FRAME, step);
				trace("raster: drawn " + _hash.toString(16));
			}
		}
	}
}
