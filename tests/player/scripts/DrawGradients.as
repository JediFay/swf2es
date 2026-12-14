package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.GradientType;
	import flash.display.InterpolationMethod;
	import flash.display.Shape;
	import flash.display.SpreadMethod;
	import flash.display.Sprite;
	import flash.display.StageQuality;
	import flash.geom.ColorTransform;
	import flash.geom.Matrix;
	import flash.geom.Rectangle;

	// BitmapData.draw of gradients (cases.ts, draw-gradients). Linear ramps 256
	// pixels wide drawn at low quality, so that each pixel is one entry of its
	// ramp, are traced row by row, exactly: random opaque stops in RGB and in
	// linear RGB, and under a colour transform that clamps them. A sheet of
	// gradients, linear and radial, about focal points, padded, reflected and
	// repeated, with alpha, on lines, under colour transforms and collapsed, is
	// drawn at each quality, and through a matrix, a colour transform and a
	// clipRect; the frame shows the bitmaps, compared within a tolerance.
	public class DrawGradients extends Sprite
	{
		private static const ROWS:int = 24;
		private static const CELL:int = 40;

		// Park and Miller's generator, whose products stay whole in a Number.
		private var _seed:Number = 4242;
		private var _cell:int = 0;
		private const _sheet:Sprite = new Sprite();

		public function DrawGradients()
		{
			const ramps:Sprite = new Sprite();
			for (var row:int = 0; row < ROWS; row++)
			{
				const count:int = 2 + next(4);
				const ratios:Array = [];
				for (var k:int = 0; k < count; k++)
				{
					ratios.push(next(256));
				}
				ratios.sort(Array.NUMERIC);
				const colors:Array = [];
				const alphas:Array = [];
				for (k = 0; k < count; k++)
				{
					colors.push(next(0x1000000));
					alphas.push(1);
				}
				const box:Matrix = new Matrix();
				box.createGradientBox(256, 1, 0, 0, row);
				const ramp:Shape = new Shape();
				ramp.graphics.beginGradientFill(GradientType.LINEAR, colors, alphas, ratios, box, SpreadMethod.PAD, row % 2 == 1 ? InterpolationMethod.LINEAR_RGB : InterpolationMethod.RGB);
				ramp.graphics.drawRect(0, row, 256, 1);
				ramp.graphics.endFill();
				// The last third under a colour transform that takes some stops past a byte.
				if (row >= 16)
				{
					ramp.transform.colorTransform = new ColorTransform(1.5, 1, 0.5, 1, 40, -60, 0, 0);
				}
				ramps.addChild(ramp);
			}
			const read:BitmapData = new BitmapData(256, ROWS, true, 0);
			read.drawWithQuality(ramps, null, null, null, null, false, StageQuality.LOW);
			for (row = 0; row < ROWS; row++)
			{
				trace("ramp", row, hash(read, row), px(read, 0, row), px(read, 100, row), px(read, 255, row));
			}

			sheet();
			const low:BitmapData = new BitmapData(160, 160, true, 0);
			low.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.LOW);
			const medium:BitmapData = new BitmapData(160, 160, false, 0xFFFFFF);
			medium.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.MEDIUM);
			const high:BitmapData = new BitmapData(160, 160, true, 0x80336699);
			high.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.HIGH);
			const turned:Matrix = new Matrix(1.4, 0.2, -0.2, 1.4, 30, -10);
			const through:BitmapData = new BitmapData(240, 240, true, 0);
			through.draw(_sheet, turned, new ColorTransform(1, 1, 1, 0.75, 0, 0, 0, 0), null, new Rectangle(10, 5, 215, 225));
			trace("drawn");

			var x:Number = 2;
			for each (var drawn:BitmapData in [low, medium, high, through])
			{
				const shown:Bitmap = new Bitmap(drawn);
				shown.x = x;
				shown.y = 2;
				addChild(shown);
				x += drawn.width + 2;
			}
			const rampsShown:Bitmap = new Bitmap(read);
			rampsShown.x = 2;
			rampsShown.y = 166;
			rampsShown.scaleY = 2;
			addChild(rampsShown);
		}

		private function next(n:uint):uint
		{
			_seed = (_seed * 16807) % 2147483647;
			return uint(_seed % n);
		}

		private function px(bd:BitmapData, x:int, y:int):String
		{
			return bd.getPixel32(x, y).toString(16);
		}

		// A row's 256 pixels as one number.
		private function hash(bd:BitmapData, row:int):String
		{
			var h:Number = 0;
			for (var x:int = 0; x < 256; x++)
			{
				h = (h * 31 + bd.getPixel32(x, row)) % 4294967296;
			}
			return h.toString(16);
		}

		// The sheet's gradients, a cell of 40 pixels each, four across.
		private function sheet():void
		{
			const rgb:String = InterpolationMethod.RGB;
			const linearRgb:String = InterpolationMethod.LINEAR_RGB;
			const three:Array = [0xFF0000, 0xFFFF00, 0x0000FF];
			const ones:Array = [1, 1, 1];
			const thirds:Array = [0, 100, 255];

			// Linear: padded, turned and reflected, turned and repeated, with alpha in linear RGB.
			cell(GradientType.LINEAR, three, ones, thirds, boxed(30, 30, 0, 5, 5), SpreadMethod.PAD, rgb, 0);
			cell(GradientType.LINEAR, three, ones, thirds, boxed(14, 14, 0.6, 3, 9), SpreadMethod.REFLECT, rgb, 0);
			cell(GradientType.LINEAR, three, ones, thirds, boxed(11, 25, -1.2, 12, 2), SpreadMethod.REPEAT, rgb, 0);
			cell(GradientType.LINEAR, [0x00FF00, 0x8000FF], [1, 0.2], [30, 220], boxed(36, 36, 2.5, 2, 2), SpreadMethod.PAD, linearRgb, 0);

			// Radial: centred and padded, about focal points reflected and repeated, and on the circle.
			cell(GradientType.RADIAL, three, ones, thirds, boxed(36, 36, 0, 2, 2), SpreadMethod.PAD, rgb, 0);
			cell(GradientType.RADIAL, three, ones, thirds, boxed(22, 16, 0.5, 6, 10), SpreadMethod.REFLECT, rgb, 0.6);
			cell(GradientType.RADIAL, three, ones, thirds, boxed(26, 26, -2, 6, 9), SpreadMethod.REPEAT, linearRgb, -0.8);
			cell(GradientType.RADIAL, [0xFFFFFF, 0x004080, 0x000000], [1, 0.5, 1], [0, 128, 255], boxed(30, 24, 1, 5, 8), SpreadMethod.PAD, rgb, 1);

			// Under a colour transform that clamps its stops, and one that does not.
			cell(GradientType.LINEAR, three, ones, thirds, boxed(36, 36, 0.3, 2, 2), SpreadMethod.PAD, rgb, 0).transform.colorTransform = new ColorTransform(1, 1, 1, 1, 100, -50, 0, 0);
			cell(GradientType.RADIAL, three, ones, thirds, boxed(30, 30, 0, 5, 5), SpreadMethod.REFLECT, rgb, -0.4).transform.colorTransform = new ColorTransform(0.5, 1, 0.75, 0.8, 0, 0, 0, 0);

			// Matrices that collapse the plane: the colour at the square's centre.
			cell(GradientType.LINEAR, three, ones, thirds, new Matrix(0, 0, 0, 0, 20, 20), SpreadMethod.PAD, rgb, 0);
			cell(GradientType.RADIAL, three, ones, thirds, new Matrix(0.02, 0.01, 0.04, 0.02, 20, 20), SpreadMethod.PAD, rgb, 0.5);

			// Lines of gradients: a frame of a linear one, a ring of a radial one.
			const frame:Shape = place(new Shape());
			frame.graphics.lineStyle(6);
			frame.graphics.lineGradientStyle(GradientType.LINEAR, three, ones, thirds, boxed(30, 30, 0.8, 5, 5), SpreadMethod.REFLECT);
			frame.graphics.drawRect(6, 6, 28, 28);
			const ring:Shape = place(new Shape());
			ring.graphics.lineStyle(8);
			ring.graphics.lineGradientStyle(GradientType.RADIAL, three, ones, thirds, boxed(36, 36, 0, 2, 2), SpreadMethod.PAD, rgb, 0.3);
			ring.graphics.drawCircle(20, 20, 13);

			// A gradient far larger than its shape, and one far smaller.
			cell(GradientType.RADIAL, three, ones, thirds, boxed(900, 700, 0.2, -300, -400), SpreadMethod.PAD, rgb, 0.9);
			cell(GradientType.LINEAR, three, ones, thirds, boxed(9, 9, 0.4, 15, 15), SpreadMethod.REFLECT, linearRgb, 0);
		}

		private function boxed(width:Number, height:Number, turn:Number, x:Number, y:Number):Matrix
		{
			const box:Matrix = new Matrix();
			box.createGradientBox(width, height, turn, x, y);
			return box;
		}

		// A shape at the sheet's next cell.
		private function place(shape:Shape):Shape
		{
			shape.x = (_cell % 4) * CELL;
			shape.y = int(_cell / 4) * CELL;
			_sheet.addChild(shape);
			_cell++;
			return shape;
		}

		// A cell filled with a gradient, a pixel in from its sides and its corners rounded.
		private function cell(type:String, colors:Array, alphas:Array, ratios:Array, m:Matrix, spread:String, interpolation:String, focal:Number):Shape
		{
			const shape:Shape = place(new Shape());
			shape.graphics.beginGradientFill(type, colors, alphas, ratios, m, spread, interpolation, focal);
			shape.graphics.drawRoundRect(1, 1, 38, 38, 12, 12);
			shape.graphics.endFill();
			return shape;
		}
	}
}
