package
{
	import flash.display.*;
	import flash.filters.*;
	import flash.geom.Matrix;

	// An alpha offset and a convolution's bias on turned and scaled Shapes,
	// which adl fills over its bitmap of the object, a pixel wider right and
	// down only where a Shape's edge lands 5/8 of a pixel or more past a
	// pixel's left: turned 30°, a square of 20 reaches 17.3 right and 27.3
	// down and gets none; scaled 1.02 it reaches 20.4 and gets none, scaled
	// 1.04, 20.8, and gets it. A Shape alone and in a Sprite, on the stage
	// and drawn into transparent bitmaps by its own matrix.
	public class FilterEdgesTurned extends Sprite
	{
		private static const SIZE:int = 70;

		private function shape(turn:Number, scale:Number):Shape
		{
			var s:Shape = new Shape();
			s.graphics.beginFill(0xd04020, 1);
			s.graphics.drawRect(0, 0, 20, 20);
			s.graphics.endFill();
			s.rotation = turn;
			s.scaleX = s.scaleY = scale;
			return s;
		}

		private function make(i:int):DisplayObject
		{
			switch (i >> 1)
			{
				case 0:
					return shape(30, 1);
				case 1: {
					var turned:Sprite = new Sprite();
					turned.addChild(shape(30, 1));
					return turned;
				}
				case 2:
					return shape(0, 1.02);
				case 3:
					return shape(0, 1.04);
				default: {
					var scaled:Sprite = new Sprite();
					scaled.addChild(shape(0, 1.04));
					return scaled;
				}
			}
		}

		private function filters(i:int):Array
		{
			return (i & 1) == 0
				? [new ColorMatrixFilter([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 128])]
				: [new ConvolutionFilter(3, 3, [0, 0, 0, 0, 1, 0, 0, 0, 0], 1, 128, false, false)];
		}

		public function FilterEdgesTurned()
		{
			graphics.beginFill(0x808080);
			graphics.drawRect(0, 0, 320, 450);
			graphics.endFill();
			for (var i:int = 0; i < 10; i++)
			{
				var x:int = (i % 4) * 80;
				var y:int = int(i / 4) * 150;
				var o:DisplayObject = make(i);
				o.x += x + 30;
				o.y += y + 10;
				o.filters = filters(i);
				addChild(o);
				var d:DisplayObject = make(i);
				d.filters = filters(i);
				var m:Matrix = d.transform.matrix.clone();
				m.translate(30, 10);
				var data:BitmapData = new BitmapData(SIZE, SIZE, true, 0);
				data.draw(d, m);
				var bitmap:Bitmap = new Bitmap(data);
				bitmap.x = x;
				bitmap.y = y + 70;
				addChild(bitmap);
			}
			trace("drawn");
		}
	}
}
