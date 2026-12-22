package
{
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.GraphicsPath;
	import flash.display.GraphicsSolidFill;
	import flash.display.GraphicsStroke;
	import flash.display.IGraphicsData;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Matrix;

	/** What the colours past 0xffffff draw, and what a shape painted with them is to the rest. */
	public class NoFillColour extends Sprite
	{
		private const _ways:Array = [
				["beginFill", solid],
				["lineStyle", line],
				["beginGradientFill", gradient],
				["lineGradientStyle", lineGradient],
				["GraphicsSolidFill", solidData],
				["GraphicsStroke", strokeData],
				["beginFill over red", solidOver],
				["lineStyle over red", lineOver]
			];

		public function NoFillColour()
		{
			addEventListener(Event.ENTER_FRAME, run);
		}

		private function run(event:Event):void
		{
			removeEventListener(Event.ENTER_FRAME, run);
			const colours:Array = [0xff8000, 0xffffffff, -1, 0xfffffffe, 0x1ffffff, NaN];

			for each (var way:Array in _ways)
			{
				trace(way[0]);

				for (var i:int = 0; i < colours.length; i++)
				{
					show(String(colours[i]), way[1], colours[i], 1);
					show(String(colours[i]) + " at half", way[1], colours[i], 0.5);
				}

				show("4294967295 at none", way[1], 0xffffffff, 0);
			}
		}

		private function show(name:String, paint:Function, colour:*, alpha:Number):void
		{
			var shape:Shape = new Shape();
			paint(shape.graphics, colour, alpha);
			addChild(shape);

			var drawn:BitmapData = pixels(shape);
			trace("", name + ":", drawn.getPixel32(10, 10).toString(16), drawn.getPixel32(10, 1).toString(16), drawn.getPixel32(30, 10).toString(16),
				shape.width, shape.height, shape.getBounds(shape), shape.getRect(shape),
				shape.hitTestPoint(10, 10, true), shape.hitTestPoint(10, 1, true), shape.hitTestPoint(10, 10));

			removeChild(shape);

			if (paint == line || paint == lineGradient || paint == strokeData || paint == lineOver)
			{
				return;
			}

			readBack(shape.graphics);

			var masked:Sprite = new Sprite();
			var under:Shape = new Shape();
			under.graphics.beginFill(0x0000ff);
			under.graphics.drawRect(0, 0, 40, 20);
			masked.addChild(under);
			masked.addChild(shape);
			under.mask = shape;
			drawn = pixels(masked);
			trace("  masks", drawn.getPixel32(10, 10).toString(16), drawn.getPixel32(10, 1).toString(16), drawn.getPixel32(30, 10).toString(16));
		}

		private function pixels(of:*):BitmapData
		{
			var drawn:BitmapData = new BitmapData(40, 20, true, 0);
			drawn.draw(of);
			return drawn;
		}

		// The solid fills; a line may be read back as the fill of its outline.
		private function readBack(graphics:Graphics):void
		{
			for each (var datum:IGraphicsData in graphics.readGraphicsData())
			{
				var solid:GraphicsSolidFill = datum as GraphicsSolidFill;

				if (solid)
				{
					trace("  reads", solid.color.toString(16), solid.alpha);
				}
			}
		}

		private function box():Matrix
		{
			var matrix:Matrix = new Matrix();
			matrix.createGradientBox(400, 400, 0, 5, -200);
			return matrix;
		}

		private function solid(g:Graphics, colour:*, alpha:Number):void
		{
			g.beginFill(colour, alpha);
			g.drawRect(0, 0, 20, 20);
		}

		private function line(g:Graphics, colour:*, alpha:Number):void
		{
			g.lineStyle(4, colour, alpha);
			g.drawRect(0, 0, 20, 20);
		}

		private function gradient(g:Graphics, colour:*, alpha:Number):void
		{
			g.beginGradientFill("linear", [colour, 0x0000ff], [alpha, 1], [127, 255], box());
			g.drawRect(0, 0, 20, 20);
		}

		private function lineGradient(g:Graphics, colour:*, alpha:Number):void
		{
			g.lineStyle(4, 0x00ff00);
			g.lineGradientStyle("linear", [colour, 0x0000ff], [alpha, 1], [127, 255], box());
			g.drawRect(0, 0, 20, 20);
		}

		private function path():GraphicsPath
		{
			return new GraphicsPath(Vector.<int>([1, 2, 2, 2, 2]), Vector.<Number>([0, 0, 20, 0, 20, 20, 0, 20, 0, 0]));
		}

		private function solidData(g:Graphics, colour:*, alpha:Number):void
		{
			g.drawGraphicsData(Vector.<IGraphicsData>([new GraphicsSolidFill(colour, alpha), path()]));
		}

		private function strokeData(g:Graphics, colour:*, alpha:Number):void
		{
			g.drawGraphicsData(Vector.<IGraphicsData>([new GraphicsStroke(4, false, "normal", "none", "round", 3, new GraphicsSolidFill(colour, alpha)), path()]));
		}

		private function solidOver(g:Graphics, colour:*, alpha:Number):void
		{
			g.beginFill(0xff0000);
			g.drawRect(20, 0, 20, 20);
			g.beginFill(colour, alpha);
			g.drawRect(0, 0, 20, 20);
		}

		private function lineOver(g:Graphics, colour:*, alpha:Number):void
		{
			g.lineStyle(4, 0xff0000);
			g.moveTo(20, 10);
			g.lineTo(40, 10);
			g.lineStyle(4, colour, alpha);
			g.moveTo(0, 10);
			g.lineTo(20, 10);
		}
	}
}
