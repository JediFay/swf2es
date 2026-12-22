package
{
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.geom.Matrix;

	/**
	 * What a drawing covers as a mask: its fills as one, by the non-zero
	 * rule, so that two wound opposite ways cancel where they overlap; and
	 * the lines of drawPath and drawTriangles, no others, wound
	 * counter-clockwise on the screen as they are drawn there.
	 */
	public class MaskWindings extends Sprite
	{
		private var count:int = 0;

		public function MaskWindings()
		{
			const mirror:Matrix = new Matrix(-1, 0, 0, 1, 50, 0);

			// Fills: one way, opposite ways, a hole, and lines or a bitmap fill between.
			cell(function(g:Graphics):void
				{
					fill(g, 5, 5, 30, true);
					fill(g, 20, 20, 30, true);
				});
			cell(function(g:Graphics):void
				{
					fill(g, 5, 5, 30, true);
					fill(g, 20, 20, 30, false);
				});
			cell(function(g:Graphics):void
				{
					fill(g, 5, 5, 45, false);
					fill(g, 15, 15, 20, true);
				});
			cell(function(g:Graphics):void
				{
					fill(g, 5, 5, 30, true);
					g.lineStyle(2, 0);
					g.moveTo(40, 5);
					g.lineTo(50, 15);
					g.lineStyle();
					fill(g, 20, 20, 30, false);
				});
			cell(function(g:Graphics):void
				{
					g.beginBitmapFill(new BitmapData(4, 4));
					box(g, 5, 5, 30, true);
					fill(g, 20, 20, 30, false);
				});
			cell(function(g:Graphics):void
				{
					g.beginFill(0);
					g.drawTriangles(Vector.<Number>([10, 10, 45, 10, 45, 45, 25, 5, 25, 50, 50, 5]));
				});

			// Lines: lineTo's not at all, drawPath's over a fill wound each way, and alone.
			cell(function(g:Graphics):void
				{
					g.lineStyle(8, 0);
					fill(g, 10, 10, 30, true);
				});
			cell(function(g:Graphics):void
				{
					g.lineStyle(8, 0);
					g.beginFill(0);
					pathBox(g, 10, 10, 30, true);
				});
			cell(function(g:Graphics):void
				{
					g.lineStyle(8, 0);
					g.beginFill(0);
					pathBox(g, 10, 10, 30, false);
				});
			cell(function(g:Graphics):void
				{
					g.lineStyle(8, 0, 0.2, false, "normal", "square", "miter");
					path(g, [1, 2, 2], [12, 42, 27, 14, 42, 42]);
				});
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0);
					g.drawTriangles(Vector.<Number>([10, 10, 45, 10, 45, 45, 5, 20, 40, 50, 5, 50]));
				});
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0);
					path(g, [1, 2], [10, 10, 45, 10]);
					g.lineTo(45, 45);
					path(g, [2], [10, 45]);
				});

			// Lines through a transform: as wide and wound as they are drawn.
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0);
					g.beginFill(0);
					pathBox(g, 10, 10, 30, true);
				}, mirror);
			cell(function(g:Graphics):void
				{
					g.lineStyle(3, 0);
					g.beginFill(0);
					pathBox(g, 5, 5, 15, true);
				}, new Matrix(2, 0, 0, 2));
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0, 1, false, "none");
					g.beginFill(0);
					pathBox(g, 5, 5, 15, true);
				}, new Matrix(2, 0, 0, 2));
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0);
					g.beginFill(0);
					pathBox(g, -12, -12, 24, true);
				}, new Matrix(0.8, 0.6, -0.6, 0.8, 28, 28));
			cell(function(g:Graphics):void
				{
					g.lineStyle(0, 0);
					pathBox(g, 5.25, 5.25, 15, true);
				}, new Matrix(2, 0, 0, 2));
			cell(function(g:Graphics):void
				{
					g.lineStyle(6, 0);
					path(g, [1, 3], [10, 20, 60, 20, 45, 45]);
				}, mirror);
			trace("drawn");
		}

		private function path(g:Graphics, commands:Array, data:Array):void
		{
			g.drawPath(Vector.<int>(commands), Vector.<Number>(data));
		}

		/** A square's corners, clockwise on the screen or not. */
		private function corners(x:Number, y:Number, size:Number, clockwise:Boolean):Array
		{
			const right:Number = x + size;
			const bottom:Number = y + size;
			return clockwise ? [x, y, right, y, right, bottom, x, bottom, x, y] : [x, y, x, bottom, right, bottom, right, y, x, y];
		}

		private function box(g:Graphics, x:Number, y:Number, size:Number, clockwise:Boolean):void
		{
			const c:Array = corners(x, y, size, clockwise);
			g.moveTo(c[0], c[1]);
			for (var i:int = 2; i < c.length; i += 2)
			{
				g.lineTo(c[i], c[i + 1]);
			}
		}

		private function pathBox(g:Graphics, x:Number, y:Number, size:Number, clockwise:Boolean):void
		{
			path(g, [1, 2, 2, 2, 2], corners(x, y, size, clockwise));
		}

		private function fill(g:Graphics, x:Number, y:Number, size:Number, clockwise:Boolean):void
		{
			g.beginFill(0);
			box(g, x, y, size, clockwise);
			g.endFill();
		}

		private function cell(draw:Function, matrix:Matrix = null):void
		{
			const under:Shape = new Shape();
			const over:Shape = new Shape();
			const place:Sprite = new Sprite();
			under.graphics.beginFill(0x2060c0);
			under.graphics.drawRect(0, 0, 58, 58);
			draw(over.graphics);
			if (matrix)
			{
				over.transform.matrix = matrix;
			}

			place.addChild(under);
			place.addChild(over);
			under.mask = over;
			place.x = (this.count % 6) * 60;
			place.y = int(this.count / 6) * 60;
			this.count++;
			this.addChild(place);
		}
	}
}
