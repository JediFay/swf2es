package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.geom.Matrix;
	import flash.geom.Rectangle;
	import flash.text.engine.ContentElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextDirectionTest extends Sprite
	{
		public function TextDirectionTest()
		{
			for each (var text:String in ["xyz", "a\u05d0\u05d1c", "a 12 \u05d0\u05d1 34!", "\u05d0\u05d1 12",
					"\u0628\u062a \u0661\u0662", "abc \u05d0\u05d1"])
			{
				for each (var level:int in [0, 1, 2, 3])
				{
					var block:TextBlock = new TextBlock(new TextElement(text, new ElementFormat()));
					block.bidiLevel = level;
					var line:TextLine = block.createTextLine();
					block.bidiLevel = 0;
					var order:Array = [];
					for (var i:int = 0; i < line.atomCount; i++)
					{
						var start:int = line.getAtomTextBlockBeginIndex(i);
						order.push(start + ":" + line.getAtomBidiLevel(i) + ":" + line.getAtomIndexAtCharIndex(start)
								+ (line.getAtomWordBoundaryOnLeft(i) ? "+" : "-"));
					}
					trace(level, order);
				}
			}

			block = new TextBlock(new TextElement("a\u05d0\u05d1c", new ElementFormat()));
			line = block.createTextLine();
			line.y = 40;
			addChild(line);
			for (i = 0; i < line.atomCount; i++)
			{
				trace(line.getAtomTextBlockEndIndex(i), line.getAtomIndexAtPoint(line.getAtomCenter(i), 40),
						line.getAtomBounds(i).contains(line.getAtomCenter(i), 0));
			}

			var reds:ElementFormat = new ElementFormat(null, 40, 0xFF0000);
			var blues:ElementFormat = new ElementFormat(null, 40, 0x0000FF);
			block = new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("a\u05d0", reds), new TextElement("\u05d1b", blues)]));
			line = block.createTextLine();
			var pixels:BitmapData = new BitmapData(160, 80, false, 0xFFFFFF);
			var matrix:Matrix = new Matrix();
			matrix.translate(0, 50);
			pixels.draw(line, matrix);
			var colors:String = "";
			for (i = 0; i < line.atomCount; i++)
			{
				var rect:Rectangle = line.getAtomBounds(i);
				var score:int = 0;
				for (var x:int = Math.ceil(rect.x); x < rect.right; x++)
				{
					for (var y:int = 0; y < 80; y++)
					{
						var pixel:uint = pixels.getPixel(x, y);
						score += (pixel >> 16) - (pixel & 255);
					}
				}
				colors += score > 0 ? "R" : score < 0 ? "B" : "-";
			}
			trace(colors);

			block = new TextBlock(new TextElement("\u05d0\u05d1 ", reds));
			block.bidiLevel = 1;
			line = block.createTextLine();
			pixels.fillRect(pixels.rect, 0xFFFFFF);
			matrix.tx = 24;
			pixels.draw(line, matrix);
			var empty:Boolean = true;
			for (x = 0; x < matrix.tx - 1; x++)
			{
				for (y = 0; y < 80; y++)
				{
					if (pixels.getPixel(x, y) != 0xFFFFFF)
					{
						empty = false;
					}
				}
			}
			trace(line.getAtomTextBlockBeginIndex(0), empty);

			for each (var content:String in ["a\u05d0\u05d1c", " \u0627\u0661 ", "\u202babc\u202c"])
			{
				for each (level in [0, 1, 2, 63, 128, 255, 256, 999])
				{
					block = new TextBlock(new TextElement(content, new ElementFormat()));
					block.bidiLevel = level;
					line = block.createTextLine();
					order = [];
					for (i = 0; i < line.atomCount; i++)
					{
						order.push(line.getAtomTextBlockBeginIndex(i) + ":" + line.getAtomBidiLevel(i));
					}
					trace(level, order);
				}
			}

			for each (var rotation:String in ["rotate0", "rotate90", "rotate180", "rotate270"])
			{
				var format:ElementFormat = new ElementFormat();
				format.textRotation = "rotate90";
				block = new TextBlock(new TextElement("hi", format));
				block.lineRotation = rotation;
				line = block.createTextLine();
				block.lineRotation = "rotate0";
				line.flushAtomData();
				trace(rotation, line.getAtomTextRotation(0), line.getAtomTextRotation(1));
			}

			for each (var index:int in [-1, line.atomCount])
			{
				try
				{
					trace(line.getAtomTextRotation(index));
				}
				catch (error:Error)
				{
					trace(error.name, error.errorID);
				}

				try
				{
					trace(line.getAtomBidiLevel(index));
				}
				catch (error:Error)
				{
					trace(error.name, error.errorID);
				}
			}
		}
	}
}
