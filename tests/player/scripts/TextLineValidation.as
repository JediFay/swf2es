package
{
	import flash.display.Sprite;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.FontDescription;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextLineValidation extends Sprite
	{
		public function TextLineValidation()
		{
			for each (var family:String in ["_SANS", "_SeRiF", "_TYPEWRITER"])
			{
				var expected:Number = width(family.toLowerCase());
				trace(family, width(family) == expected, width("MissingFont456, " + family) == expected);
			}

			var font:FontDescription = new FontDescription("_serif");
			var block:TextBlock = new TextBlock(new TextElement("Wi\nWi\nWi", new ElementFormat(null, 20)));
			block.baselineFontDescription = font;
			block.baselineFontSize = 30;
			var first:TextLine = block.createTextLine();
			trace(font.locked, block.baselineFontDescription === font, first.ascent, first.descent);
			font.fontName = "_sans";
			var line:TextLine = block.createTextLine(first);
			trace(first.ascent, line.ascent, line.descent);
			var last:TextLine = block.createTextLine(line);
			line.userData = 12;
			var foreign:TextLine = new TextBlock(new TextElement("a", new ElementFormat())).createTextLine();
			for each (var args:Array in [[line, line], [line, foreign], [line, first, -1],
					[line, first, TextLine.MAX_LINE_WIDTH + 1], [null, first]])
			{
				try
				{
					trace(block.recreateTextLine.apply(block, args));
				}
				catch (error:Error)
				{
					trace(error.name, error.errorID);
				}

				trace(line.userData, line.validity, block.textLineCreationResult, line.textBlock === block,
						line.previousLine === first, first.nextLine === line, line.nextLine === last, last.previousLine === line);
			}
		}

		private function width(name:String):Number
		{
			var format:ElementFormat = new ElementFormat(new FontDescription(name), 30);
			return new TextBlock(new TextElement("Wiii", format)).createTextLine().textWidth;
		}
	}
}
