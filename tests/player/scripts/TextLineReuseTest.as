package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextLineReuseTest extends Sprite
	{
		public function TextLineReuseTest()
		{
			var format:ElementFormat = new ElementFormat(null, 24, 0xCC0000);
			var block:TextBlock = new TextBlock(new TextElement("aa\nbbb\ncccc\ndd", format));
			var first:TextLine = block.createTextLine();
			var line:TextLine = block.createTextLine(first);
			var third:TextLine = block.createTextLine(line);
			var last:TextLine = block.createTextLine(third);
			block.releaseLineCreationData();
			trace(block.firstLine === first, block.lastLine === last, block.firstInvalidLine);
			addChild(line);
			line.name = "kept";
			line.userData = 12;
			line.cacheAsBitmap = true;
			line.y = 30;
			line.scrollRect = line.getBounds(line);
			line.mouseEnabled = false;
			line.addEventListener(Event.ENTER_FRAME, logEvent);
			var child:Sprite = new Sprite();
			line.addChild(child);
			child.addEventListener(Event.REMOVED, function(e:Event):void
			{
				trace("removed", line.validity, line.y, line.userData, line.numChildren,
						first.nextLine === line, third.previousLine === line, third.rawTextLength);
			});
			var pixels:BitmapData = new BitmapData(120, 45);
			pixels.draw(this);
			trace("reused", block.recreateTextLine(line, first, 180) === line,
					line.parent === this, line.name, line.y, line.mouseEnabled, line.cacheAsBitmap,
					line.hasEventListener(Event.ENTER_FRAME), line.numChildren, child.parent,
					line.tabChildren, line.scrollRect);
			trace(line.nextLine === third, block.firstInvalidLine === third,
					third.textBlockBeginIndex, third.rawTextLength, last.validity);
			block.releaseLines(third, line);
			trace("release", line.textBlock, line.validity, line.rawTextLength,
					third.previousLine, first.nextLine === last, last.previousLine === first);
			try
			{
				block.releaseLines(first, line);
			}
			catch (error:Error)
			{
				trace(error.errorID);
			}

			try
			{
				Object(block).releaseLines({}, first);
			}
			catch (wrongType:Error)
			{
				trace(wrongType.errorID);
			}

			var other:TextBlock = new TextBlock(new TextElement("NEW", new ElementFormat(null, 24, 0x0000CC)));
			trace(other.recreateTextLine(line) === line, line.textBlock === other, other.firstLine === line);
			line.y = 30;
			pixels.fillRect(pixels.rect, 0xFFFFFFFF);
			pixels.draw(this);
			var blue:int = 0;
			for (var y:int = 0; y < 45; y++)
			{
				for (var x:int = 0; x < 120; x++)
				{
					var pixel:uint = pixels.getPixel(x, y);
					if ((pixel & 255) > ((pixel >> 16) & 255) + 60)
					{
						blue++;
					}
				}
			}

			trace("blue letters", blue > 60);
			line.userData = 42;
			trace(other.recreateTextLine(line, null, 1), other.textLineCreationResult,
					other.firstLine, line.textBlock, line.userData, line.y, line.rawTextLength);
			trace(other.recreateTextLine(line, null, 0), other.textLineCreationResult,
					other.firstLine, line.textBlock, line.y, line.rawTextLength);

			var placed:Sprite = new Sprite();
			var inline:Sprite = new Sprite();
			addChild(placed);
			inline.addEventListener(Event.ADDED, logEvent);
			var graphicsBlock:TextBlock = new TextBlock(new GroupElement(new <ContentElement>[
					new GraphicElement(placed, 12, 12, format), new GraphicElement(inline, 12, 12, format)]));
			var holder:Sprite = Sprite(inline.parent);
			graphicsBlock.recreateTextLine(line);
			trace("graphics", placed.parent === this, line.getAtomGraphic(0) === line.getChildAt(0),
					line.getAtomGraphic(1) === inline, holder.parent === line);
			graphicsBlock.recreateTextLine(line);
			trace("again", holder === inline.parent, holder.parent === line, line.numChildren);
		}

		private function logEvent(e:Event):void
		{
			trace("event", e.type);
		}
	}
}
