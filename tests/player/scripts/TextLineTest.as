package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GroupElement;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextLineTest extends Sprite
	{
		public function TextLineTest()
		{
			var format:ElementFormat = new ElementFormat(null, 24, 0xCC0000);
			var element:TextElement = new TextElement("Hello  \r\nA\uD83D\uDE00B", format);
			var block:TextBlock = new TextBlock(element);
			var line:TextLine = block.createTextLine(null, 200);
			trace(block.textLineCreationResult, line.validity, line.specifiedWidth, line.rawTextLength,
					line.atomCount, line.getAtomIndexAtCharIndex(8), line.getAtomTextBlockEndIndex(7));
			trace(line.ascent, line.descent, line.textHeight, line.totalHeight,
					line.textWidth == new TextBlock(new TextElement("Hello", format)).createTextLine().textWidth);
			var next:TextLine = block.createTextLine(line);
			trace(block.firstLine === line, block.lastLine === next, line.nextLine === next,
					next.previousLine === line, block.getTextLineAtCharIndex(9) === next);
			trace(next.textBlockBeginIndex, next.atomCount, next.getAtomIndexAtCharIndex(11),
					next.getAtomTextBlockBeginIndex(1), next.getAtomTextBlockEndIndex(1));
			trace(block.createTextLine(next), block.textLineCreationResult);
			line.x = 5;
			line.y = 30;
			addChild(line);
			var pixels:BitmapData = new BitmapData(120, 45, false, 0xFFFFFF);
			pixels.draw(this);
			var ink:int = 0;
			for (var y:int = 0; y < 45; y++)
			{
				for (var x:int = 0; x < 120; x++)
				{
					var pixel:uint = pixels.getPixel(x, y);
					if ((pixel >> 16) > (pixel & 255) + 60)
					{
						ink++;
					}
				}
			}

			trace("red letters", ink > 60, line.numChildren);
			element.text = "other";
			trace("edit", block.firstInvalidLine === line, line.validity, next.validity);
			try
			{
				block.createTextLine(line);
			}
			catch (error:Error)
			{
				trace(error.errorID);
			}

			block = new TextBlock(new TextElement("abcd", format));
			trace(block.createTextLine(null, 1), block.textLineCreationResult);
			line = block.createTextLine(null, 1, 0, true);
			trace(line.rawTextLength, block.textLineCreationResult);
			block = new TextBlock(new GraphicElement(new Sprite(), 22, 30, format));
			line = block.createTextLine();
			trace(line.textWidth, line.totalAscent, line.hasGraphicElement, line.getAtomBounds(0));
			trace("graphic", line.numChildren, line.getAtomGraphic(0).parent === line.getChildAt(0));
			var group:GroupElement = new GroupElement(new <ContentElement>[
					new TextElement("hi", format), new GraphicElement(null, 22, 30, format),
					new TextElement("w", format)]);
			block = new TextBlock(group);
			line = block.createTextLine();
			trace("omitted", line.rawTextLength, line.atomCount, line.getAtomTextBlockEndIndex(1));
			group.replaceElements(2, 3, null);
			trace("trim", line.validity);
			group.replaceElements(0, 1, null);
			trace("remove", line.validity);
			block = new TextBlock(new TextElement("ab cd", format));
			var word:Number = new TextBlock(new TextElement("ab", format)).createTextLine().textWidth;
			line = block.createTextLine(null, word + 1);
			trace("wrap", block.textLineCreationResult, line.rawTextLength, line.textWidth == word);
			trace(block.createTextLine(line).textBlockBeginIndex);
		}
	}
}
