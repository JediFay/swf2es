package
{
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.GraphicsGradientFill;
	import flash.display.GraphicsStroke;
	import flash.display.IGraphicsData;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.geom.Matrix;

	// focalPointRatio: the steps Flash rounds it to, of a fill, a line and the
	// two as graphics data, and how near the circle it draws one.
	public class FocalPointRatios extends Sprite
	{
		private static const RATIOS:Array = [NaN, Infinity, -Infinity, 1e10, 5, 1, 0.99, 0.98, 0.96, 0.5, -0.5, -0.96,
			-1, -5];

		public function FocalPointRatios()
		{
			const box:Matrix = new Matrix(120 / 1638.4, 0, 0, 120 / 1638.4, 60, 0);
			for (var i:int = 0; i < RATIOS.length; i++)
			{
				const shown:Shape = drawing(i % 4, RATIOS[i], box, 0, 120, 8);
				shown.y = i * 10 + 5;
				addChild(shown);
				const read:Shape = drawing(0, RATIOS[i], box, 0, 120, 8);
				trace("read", RATIOS[i], GraphicsGradientFill(read.graphics.readGraphicsData()[0]).focalPointRatio);
			}

			const names:Array = ["fill", "line", "graphics data", "graphics data's line"];
			for (var how:int = 0; how < 4; how++)
			{
				trace("steps", names[how], steps(how, 490, 510), steps(how, -510, -490), steps(how, -10, 10));
			}
		}

		// The thousandths, from and to, at which a gradient 4000 pixels wide moves.
		private function steps(how:int, from:int, to:int):String
		{
			const wide:Matrix = new Matrix(4000 / 1638.4, 0, 0, 4000 / 1638.4);
			const bitmap:BitmapData = new BitmapData(120, 1, false, 0);
			const place:Matrix = new Matrix(1, 0, 0, 1, 1000);
			const found:Array = [];
			var last:int = -1;
			for (var i:int = from; i <= to; i++)
			{
				bitmap.draw(drawing(how, i / 1000, wide, -2000, 2000, 4), place);
				const first:uint = bitmap.getPixel(0, 0);
				var run:int = 0;
				while (run < 119 && bitmap.getPixel(run, 0) == first)
				{
					run++;
				}

				if (last >= 0 && Math.abs(run - last) > 1)
				{
					found.push(i);
				}

				last = run;
			}

			return found.join(" ");
		}

		private function drawing(how:int, focal:Number, m:Matrix, left:Number, right:Number, height:Number):Shape
		{
			const colors:Array = [0xff0000, 0x0000ff];
			const alphas:Array = [1, 1];
			const ratios:Array = [0, 255];
			const made:Shape = new Shape();
			const g:Graphics = made.graphics;
			const fill:GraphicsGradientFill = new GraphicsGradientFill("radial", colors, alphas, ratios, m, "pad", "rgb",
					focal);
			switch (how)
			{
				case 0:
					g.beginGradientFill("radial", colors, alphas, ratios, m, "pad", "rgb", focal);
					break;
				case 1:
					g.lineStyle(height, 0, 1, false, "normal", "none");
					g.lineGradientStyle("radial", colors, alphas, ratios, m, "pad", "rgb", focal);
					break;
				case 2:
					g.drawGraphicsData(Vector.<IGraphicsData>([fill]));
					break;
				default:
					g.drawGraphicsData(Vector.<IGraphicsData>([new GraphicsStroke(height, false, "normal", "none", "round",
							3, fill)]));
			}

			if (how % 2)
			{
				g.moveTo(left, 0);
				g.lineTo(right, 0);
			}
			else
			{
				g.drawRect(left, -height / 2, right - left, height);
			}

			return made;
		}
	}
}
