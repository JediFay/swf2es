package
{
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TabStop;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextTabAlignment extends Sprite
	{
		public function TextTabAlignment()
		{
			var format:ElementFormat = new ElementFormat();
			var stops:Vector.<TabStop> = new <TabStop>[new TabStop("start", 80, "."),
					new TabStop("end", 150)];
			for each (var alignment:String in ["start", "end", "center", "decimal"])
			{
				stops[0].alignment = alignment;
				var block:TextBlock = new TextBlock(new TextElement("A\t12.3  ", format), stops);
				var line:TextLine = block.createTextLine(null, 200, 7);
				var left:Number = line.getAtomBounds(2).x;
				var right:Number = line.getAtomBounds(5).right;
				trace(alignment, line.hasTabs, line.getAtomBounds(1).right == left, right == line.textWidth,
						left == 73, right == 73, (left + right) / 2 == 73, line.getAtomCenter(4) == 73);

				line = new TextBlock(new TextElement("A\t12.3", format), stops).createTextLine(null, 73, 7);
				trace("fit", line.rawTextLength, line.textWidth);
				line = new TextBlock(new TextElement("A\t12.3", format), stops).createTextLine(null, 50, 7);
				trace("clip", line.rawTextLength, line.textWidth);
			}

			stops[0].decimalAlignmentToken = ",";
			block = new TextBlock(new GroupElement(new <ContentElement>[
							new TextElement("A\t12", format), new TextElement(",3,4\t56", format)]), stops);
			line = block.createTextLine(null, 200, 7);
			trace("fields", line.getAtomCenter(4), line.getAtomBounds(8).right == line.getAtomBounds(9).x,
					line.textWidth, line.unjustifiedTextWidth);

			line = new TextBlock(new TextElement("A\t12.3", format), stops).createTextLine(null, 200, 7);
			trace("absent", line.textWidth);
			stops[0].decimalAlignmentToken = "2.";
			line = new TextBlock(new TextElement("A\t12.3", format), stops).createTextLine(null, 200, 7);
			trace("token", line.getAtomCenter(3));
			block = new TextBlock(new GroupElement(new <ContentElement>[
							new TextElement("A\t12", format), new TextElement(".3", format)]), stops);
			line = block.createTextLine(null, 200, 7);
			trace("split", line.getAtomCenter(3) == 73, line.textWidth == 73);
			stops[0].decimalAlignmentToken = "112";
			block = new TextBlock(new TextElement("A\t11112", format), stops);
			line = block.createTextLine(null, 200, 7);
			trace("overlap", line.getAtomBounds(4).contains(73, 0));
			for each (var token:String in ["a\u0301.", "a.", "a\u0301", "\u0301."])
			{
				stops[0].decimalAlignmentToken = token;
				block = new TextBlock(new TextElement("A\txa\u0301.b", format), stops);
				var whole:TextLine = block.createTextLine(null, 200, 7);
				block = new TextBlock(new GroupElement(new <ContentElement>[
								new TextElement("A\txa", format), new TextElement("\u0301.b", format)]), stops);
				line = block.createTextLine(null, 200, 7);
				trace("mark", whole.textWidth == 73, line.textWidth == 73,
						whole.getAtomBounds(3).contains(73, 0), line.getAtomBounds(3).contains(73, 0));
			}

			stops[0].decimalAlignmentToken = "a\u0301";
			block = new TextBlock(new TextElement("A\txa\u0301", format), stops);
			whole = block.createTextLine(null, 73, 7);
			block = new TextBlock(new GroupElement(new <ContentElement>[
							new TextElement("A\txa", format), new TextElement("\u0301", format)]), stops);
			line = block.createTextLine(null, 73, 7);
			trace("tight", whole.rawTextLength, line.rawTextLength, whole.textWidth <= 73, line.textWidth <= 73);

			stops[0].decimalAlignmentToken = "zz";
			var suffix:String = "\u0301xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
			block = new TextBlock(new TextElement("A\t123 " + suffix, format), stops);
			whole = block.createTextLine(null, 73, 7);
			block = new TextBlock(new GroupElement(new <ContentElement>[
							new TextElement("A\t123 ", format), new TextElement(suffix, format)]), stops);
			line = block.createTextLine(null, 73, 7);
			trace("marked space", whole.rawTextLength, line.rawTextLength, whole.textWidth, line.textWidth);

			for each (var part:String in ["123-", "1 23-", "a-bc-", "123 ", "123\u3000", "123/"])
			{
				wrap(part, "auto", 73);
			}

			for each (var width:int in [73, 80, 84])
			{
				wrap("123-", "any", width);
			}
		}

		private function wrap(part:String, mode:String, width:int):void
		{
			var format:ElementFormat = new ElementFormat();
			format.breakOpportunity = mode;
			var prefix:String = "A\t" + part;
			var token:String = part.substr(-3) + "\u0301";
			var stops:Vector.<TabStop> = new <TabStop>[new TabStop("decimal", 80, token)];
			var block:TextBlock = new TextBlock(new TextElement(prefix + "\u0301", format), stops);
			var whole:TextLine = block.createTextLine(null, width, 7);
			block = new TextBlock(new GroupElement(new <ContentElement>[
							new TextElement(prefix, format), new TextElement("\u0301", format)]), stops);
			var split:TextLine = block.createTextLine(null, width, 7);
			trace(mode, width, part.charCodeAt(part.length - 1), whole.rawTextLength, split.rawTextLength,
					whole.textWidth == split.textWidth, split.textWidth <= width);
		}
	}
}
