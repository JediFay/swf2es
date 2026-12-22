package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;
	import flash.geom.Point;

	// Gradients begun with matrices that collapse the plane: a column for each, a
	// row for each transform its shape is drawn through, as what Flash keeps of
	// the ramp follows the two together. Each path is turned the other way, for
	// an upright square on the stage, whose edges are Flash's exactly. Below them,
	// under windows, parents that turn from frame to frame over children nothing
	// else changes.
	public class ScriptCollapsedGradients extends Sprite
	{
		private static const COLORS:Array = [0xe02020, 0x20b040, 0x2040e0];
		private static const ALPHAS:Array = [1, 1, 1];
		private static const RATIOS:Array = [0, 128, 255];
		private static const A:Number = 48 / 1638.4;
		// Each frame's turn, the fifth's the fourth's.
		private static const TURNS:Array = [0, 30, 45, 90, 90, 0];

		private const _turning:Vector.<Sprite> = new <Sprite>[];
		private const _narrowing:Vector.<Sprite> = new <Sprite>[];
		private var _frame:int = 0;

		public function ScriptCollapsedGradients()
		{
			const turned:Matrix = new Matrix();
			turned.rotate(Math.PI / 4);
			const quarter:Matrix = new Matrix(0, 1, -1, 0);
			const back:Matrix = new Matrix(0, -1, 1, 0);

			row(0, new Matrix());
			row(1, new Matrix(0.5, 0, 0, 1.25));
			row(2, quarter);
			row(3, turned);
			// Turned by its parent and back on its own, and by its parent alone.
			row(4, back, quarter);
			row(5, new Matrix(), turned);

			const bitmap:BitmapData = new BitmapData(12 * 32, 32, false, 0x808080);
			for (var i:int = 0; i < 12; i++)
			{
				const through:Matrix = i % 2 ? turned : quarter;
				const place:Matrix = through.clone();
				place.translate(i * 32 + 16, 16);
				bitmap.draw(shape(i, through), place);
			}

			const drawn:Bitmap = new Bitmap(bitmap);
			drawn.y = 6 * 32;
			addChild(drawn);
			turning();
			trace("drawn");
		}

		private function turning():void
		{
			for (var i:int = 0; i < 12; i++)
			{
				const inner:Sprite = new Sprite();
				const outer:Sprite = new Sprite();
				inner.addChild(wide(i % 3));
				outer.addChild(inner);
				outer.x = i * 32 + 16;
				outer.y = 250;
				addChild(outer);
				// Turned by a parent, by its parent, cached by itself and by its parent; the rest stand.
				inner.cacheAsBitmap = i >= 6 && i < 9;
				if (i < 9)
				{
					_turning.push(i < 3 ? inner : outer);
				}
				else if (i < 11)
				{
					_narrowing.push(outer);
				}
			}

			const windows:Shape = new Shape();
			windows.graphics.beginFill(0xffffff);
			windows.graphics.drawRect(0, 224, 384, 48);
			for (i = 0; i < 12; i++)
			{
				// Not down to 256, one row that Flash draws a radial ramp in and swf2es does not.
				windows.graphics.drawRect(i * 32 + 6, 240, 20, 16);
			}

			addChild(windows);
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(e:Event):void
		{
			if (++_frame >= TURNS.length)
			{
				return;
			}

			for each (var turned:Sprite in _turning)
			{
				turned.rotation = TURNS[_frame];
			}

			for each (var narrowed:Sprite in _narrowing)
			{
				narrowed.scaleX = _frame % 2 ? -1.25 : 1;
			}
		}

		/** A square no turn shows the edges of in its window. */
		private function wide(i:int):Shape
		{
			const made:Shape = new Shape();
			const g:Graphics = made.graphics;
			if (i == 2)
			{
				g.lineStyle(30, 0, 1, false, "normal", "none");
				g.lineGradientStyle("linear", COLORS, ALPHAS, RATIOS, new Matrix(A, 0, 0, 0));
				g.moveTo(-15, 0);
				g.lineTo(15, 0);
			}
			else
			{
				begin(g, i ? "radial" : "linear", new Matrix(A, 0, 0, 0));
				g.drawRect(-15, -15, 30, 30);
			}

			return made;
		}

		private function row(at:int, own:Matrix, above:Matrix = null):void
		{
			const through:Matrix = own.clone();
			if (above)
			{
				through.concat(above);
			}

			for (var i:int = 0; i < 12; i++)
			{
				const drawn:Shape = shape(i, through);
				drawn.transform.matrix = own;
				const holder:Sprite = new Sprite();
				if (above)
				{
					holder.transform.matrix = above;
				}

				holder.x = i * 32 + 16;
				holder.y = at * 32 + 16;
				holder.addChild(drawn);
				addChild(holder);
			}
		}

		private function shape(i:int, through:Matrix):Shape
		{
			const made:Shape = new Shape();
			const g:Graphics = made.graphics;
			switch (i)
			{
				case 0:
					begin(g, "linear", new Matrix(A, 0, 0, 0));
					break;
				case 1:
					begin(g, "linear", new Matrix(0, 0, 0, A));
					break;
				case 2:
					begin(g, "linear", new Matrix(0, 0, 0, 0));
					break;
				case 3:
					begin(g, "linear", new Matrix(-A, 0, 0, 0, 6, 6));
					break;
				case 4:
					begin(g, "linear", new Matrix(A, 0, A, 0));
					break;
				case 5:
					begin(g, "linear", new Matrix(A, A, 0, 0));
					break;
				case 6:
					begin(g, "linear", new Matrix(A / 2, 0, 0, 0), "reflect");
					break;
				case 7:
					begin(g, "radial", new Matrix(A, 0, 0, 0));
					break;
				case 8:
					begin(g, "radial", new Matrix(0, A, 0, 0));
					break;
				case 9:
					begin(g, "radial", new Matrix(A, 0, 0, 0), "pad", 0.5);
					break;
				case 10:
					stroke(g, "linear", new Matrix(A, 0, 0, 0));
					break;
				default:
					stroke(g, "radial", new Matrix(A, 0, 0, 0));
			}

			const back:Matrix = through.clone();
			back.invert();
			path(g, back, i < 10 ? [-10, -10, 10, -10, 10, 10, -10, 10] : [-10, 0, 10, 0]);
			return made;
		}

		private function begin(g:Graphics, type:String, m:Matrix, spread:String = "pad", focal:Number = 0):void
		{
			g.beginGradientFill(type, COLORS, ALPHAS, RATIOS, m, spread, "rgb", focal);
		}

		private function stroke(g:Graphics, type:String, m:Matrix):void
		{
			g.lineStyle(10, 0, 1, false, "normal", "none");
			g.lineGradientStyle(type, COLORS, ALPHAS, RATIOS, m);
		}

		private function path(g:Graphics, back:Matrix, points:Array):void
		{
			for (var i:int = 0; i < points.length; i += 2)
			{
				const p:Point = back.transformPoint(new Point(points[i], points[i + 1]));
				if (i)
				{
					g.lineTo(p.x, p.y);
				}
				else
				{
					g.moveTo(p.x, p.y);
				}
			}
		}
	}
}
