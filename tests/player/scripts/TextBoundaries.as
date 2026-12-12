package
{
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextBoundaries extends Sprite
	{
		public function TextBoundaries()
		{
			var format:ElementFormat = new ElementFormat();
			var text:TextElement = new TextElement("don't  a.b 1,234 x-y", format);
			var block:TextBlock = new TextBlock(text);
			check(block);
			var saved:TextLine = block.firstLine;
			text.text = "e\u0301_\uD83D\uDE00\r\nZ";
			trace("old", saved.validity, words(saved));
			check(block);
			text.replaceText(0, text.text.length, "A\u4E2D\u6587 ab_cd");
			check(block);
			var prefix:TextElement = new TextElement("ab", format);
			var graphic:GraphicElement = new GraphicElement(null, 10, 12, format);
			var group:GroupElement = new GroupElement(new <ContentElement>[
					prefix, graphic, new TextElement("cd", format)]);
			block.content = group;
			check(block);
			graphic.graphic = new Sprite();
			check(block);
			prefix.text = "x.";
			check(block);
			block.releaseLineCreationData();
			trace("rebuilt", block.findNextWordBoundary(0));
			block.content = new TextElement("abcdef", format);
			var line:TextLine = block.createTextLine(null, 1, 0, true);
			line = block.createTextLine(line);
			trace("wrap", line.textBlockBeginIndex, words(line));
			block.releaseLines(block.firstLine, line);
			line.flushAtomData();
			trace("released", line.validity, words(line));
			try
			{
				line.getAtomWordBoundaryOnLeft(line.atomCount);
			}
			catch (error:Error)
			{
				trace(error.name, error.errorID);
			}

			check(new TextBlock());
			check(new TextBlock(new TextElement("e\u0301\uD83D\uDE00\r\nZ", format)));
			check(new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("a", format), new TextElement("\u0301b", format),
					new GraphicElement(null, 5, 5, format)])));
			check(new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("x\r", format), new TextElement("\ny", format)])));

			block = new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("a", format), new TextElement(".b", format)]));
			line = null;
			while ((line = block.createTextLine(line, 1, 0, true)) != null)
			{
				trace("split", line.textBlockBeginIndex, words(line));
			}

			block.content = new GroupElement(new <ContentElement>[
					new TextElement("a", format), new TextElement("\u0301", format),
					new TextElement("\u0302b", format)]);
			line = block.createTextLine(null, 1, 0, true);
			trace("accent", line.rawTextLength, words(block.createTextLine(line)));
			var any:ElementFormat = new ElementFormat();
			any.breakOpportunity = "any";
			block.content = new TextElement("aaaaa", any);
			line = block.createTextLine(null, 8, 0, true);
			trace("soft", block.createTextLine(line).getAtomWordBoundaryOnLeft(0));

			block.content = new TextElement("ab\u200bcd", format);
			line = block.createTextLine();
			trace("space", words(line), block.findNextAtomBoundary(1), block.findNextWordBoundary(0));
			block.releaseLineCreationData();
			trace("released", block.findNextAtomBoundary(1), block.findNextWordBoundary(0));
		}

		private function words(line:TextLine):String
		{
			var flags:String = "";
			for (var atom:int = 0; atom < line.atomCount; atom++)
			{
				flags += line.getAtomWordBoundaryOnLeft(atom) ? "+" : "-";
			}

			return flags;
		}

		private function check(block:TextBlock):void
		{
			var length:int = block.content == null ? 0 : block.content.rawText.length;
			for each (var key:String in ["findNextAtomBoundary", "findPreviousAtomBoundary",
					"findNextWordBoundary", "findPreviousWordBoundary"])
			{
				var out:String = "";
				for (var i:int = -1; i <= length; i++)
				{
					try
					{
						out += " " + block[key](i);
					}
					catch (error:Error)
					{
						out += " " + error.name + error.errorID;
					}
				}

				trace(key, out);
			}

			trace("before", block.firstLine == null, block.textLineCreationResult);
			var line:TextLine = block.createTextLine();
			if (line)
			{
				trace("words", words(line));
			}
		}
	}
}
