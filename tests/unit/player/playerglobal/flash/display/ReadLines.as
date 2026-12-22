package
{
	import flash.display.BitmapData;
	import flash.display.Graphics;
	import flash.display.GraphicsBitmapFill;
	import flash.display.GraphicsEndFill;
	import flash.display.GraphicsPath;
	import flash.display.GraphicsSolidFill;
	import flash.display.GraphicsStroke;
	import flash.display.IGraphicsData;
	import flash.display.Shape;
	import flash.display.Sprite;

	/** What readGraphicsData gives of drawings with lines (Graphics.test.ts). */
	public class ReadLines extends Sprite
	{
		public function ReadLines()
		{
			probe("lines", function(g:Graphics):void
				{
					g.lineStyle(3.5, 0xff0000, 0.5, true, "none", "square", "miter", 7);
					g.lineTo(50, 0);
					g.curveTo(60, 0, 60, 10);
					g.moveTo(0, 20);
					g.lineTo(9, 20);
				});
			probe("fill and line", function(g:Graphics):void
				{
					g.lineStyle(2, 0xff);
					g.beginFill(0xffff00);
					g.drawRect(0, 0, 50, 50);
				});
			probe("two styles", function(g:Graphics):void
				{
					g.lineStyle(0, 0xff);
					g.lineTo(20, 0);
					g.lineStyle(300, 0xff00);
					g.lineTo(20, 20);
				});
			probe("loops", function(g:Graphics):void
				{
					g.lineStyle(1);
					for (var i:int = 1; i < 3; i++)
					{
						g.lineTo(20 * i, 0);
						g.lineTo(20, 20 * i);
						g.lineTo(0, 0);
					}

					g.lineTo(-9, 0);
				});
			probe("drawPath", function(g:Graphics):void
				{
					g.lineStyle(1);
					g.lineTo(5, 5);
					g.drawPath(new <int>[1, 2, 1, 2], new <Number>[0, 0, 20, 0, 30, 0, 40, 0]);
					g.drawPath(new <int>[2], new <Number>[40, 20]);
					g.lineTo(9, 9);
				});
			probe("bitmap line", function(g:Graphics):void
				{
					g.lineStyle(4);
					g.lineBitmapStyle(new BitmapData(2, 3));
					g.lineTo(20, 0);
				});

			const parent:Sprite = new Sprite();
			const child:Shape = new Shape();
			parent.graphics.lineStyle(2);
			parent.graphics.lineTo(10, 0);
			child.graphics.lineStyle(3);
			child.graphics.lineTo(10, 0);
			child.scaleX = 2;
			parent.addChild(child);
			dump("child", parent.graphics);
		}

		private function probe(name:String, draw:Function):void
		{
			const s:Shape = new Shape();
			draw(s.graphics);
			dump(name, s.graphics);
		}

		private function dump(name:String, g:Graphics):void
		{
			const parts:Array = [];
			for each (var d:IGraphicsData in g.readGraphicsData())
			{
				parts.push(describe(d));
			}

			trace(name + ": " + parts.join(", "));
		}

		private function describe(d:Object):String
		{
			if (d is GraphicsSolidFill)
			{
				return "solid " + d.color.toString(16) + " " + d.alpha.toFixed(2);
			}
			else if (d is GraphicsBitmapFill)
			{
				return "bitmap " + d.bitmapData.width + "x" + d.bitmapData.height;
			}
			else if (d is GraphicsPath)
			{
				return d.winding + " " + d.commands.join("") + " " + d.data;
			}
			else if (d is GraphicsStroke)
			{
				return "stroke " + [d.thickness, d.pixelHinting, d.scaleMode, d.caps, d.joints, d.miterLimit].join(" ") + " (" + (d.fill ? describe(d.fill) : "") + ")";
			}

			return d is GraphicsEndFill ? "end" : String(d);
		}
	}
}
