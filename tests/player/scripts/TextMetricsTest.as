package
{
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.FontDescription;
	import flash.text.engine.FontMetrics;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextMetricsTest extends Sprite
	{
		public function TextMetricsTest()
		{
			var format:ElementFormat = new ElementFormat();
			metrics(format);
			var old:FontMetrics = format.getFontMetrics();
			old.emBox.width = 42;
			old.underlineOffset = 23;
			metrics(format);
			format.fontSize = 7.5;
			metrics(format);
			format.fontSize = 0;
			metrics(format);
			baselines(new TextBlock(new TextElement("hi", format)));
			for each (var family:String in ["_serif", "_sans", "_typewriter", "MissingFont456"])
			{
				for each (var weight:String in ["normal", "bold"])
				{
					format = new ElementFormat(new FontDescription(family, weight), 16);
					metrics(format);
					baselines(new TextBlock(new TextElement("hi", format)));
				}
			}

			for each (var lookup:String in ["device", "embeddedCFF"])
			{
				format = new ElementFormat(new FontDescription("MissingFont456, _sans", "normal", "italic", lookup), 16);
				metrics(format);
				baselines(new TextBlock(new TextElement("hi", format)));
				var face:String = lookup == "device" ? "_sans" : "_serif";
				var other:ElementFormat = new ElementFormat(new FontDescription(face, "normal", "italic"), 16);
				trace(width(format) == width(other));
			}

			format = new ElementFormat(null, 16);
			var block:TextBlock = new TextBlock(new TextElement("Hi", format));
			metrics(format);
			block.baselineFontDescription = new FontDescription("_sans");
			block.baselineFontSize = 24;
			for each (var name:String in names)
			{
				block.baselineZero = name;
				baselines(block);
			}

			format = new ElementFormat(null, 12);
			format.baselineShift = 3;
			baselines(new TextBlock(new TextElement("x", format)));
			baselines(new TextBlock(new GraphicElement(new Sprite(), 10, 40, format)));
			baselines(new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("x", format), new TextElement("y", new ElementFormat(null, 24))])));
			for each (var first:String in ["_serif", "_sans"])
			{
				var second:String = first == "_serif" ? "_sans" : "_serif";
				baselines(new TextBlock(new GroupElement(new <ContentElement>[
						new TextElement("x", new ElementFormat(new FontDescription(first), 16)),
						new TextElement("y", new ElementFormat(new FontDescription(second), 16))])));
			}

			format = new ElementFormat();
			var mixed:TextBlock = new TextBlock(new GroupElement(new <ContentElement>[
					new TextElement("x", format), new GraphicElement(new Sprite(), 12, 30, format)]));
			mixed.baselineZero = "ascent";
			var mixedLine:TextLine = mixed.createTextLine();
			trace(mixedLine.totalAscent, mixedLine.totalDescent, mixedLine.getAtomBounds(1).y,
					mixedLine.getAtomBounds(1).height, mixedLine.getChildAt(0).y);

			for each (var bad:String in [null, "", "useDominantBaseline"])
			{
				try
				{
					trace(block.firstLine.getBaselinePosition(bad));
				}
				catch (error:Error)
				{
					trace(error.name, error.errorID);
				}
			}
		}

		private const names:Array = ["ascent", "descent", "ideographicBottom",
				"ideographicCenter", "ideographicTop", "roman"];

		private function width(format:ElementFormat):Number
		{
			return new TextBlock(new TextElement("Will it fit?", format)).createTextLine().textWidth;
		}

		private function metrics(format:ElementFormat):void
		{
			var m:FontMetrics = format.getFontMetrics();
			trace(format.locked, m === format.getFontMetrics(), m.emBox, m.strikethroughOffset,
					m.strikethroughThickness, m.underlineOffset, m.underlineThickness,
					m.subscriptOffset, m.subscriptScale, m.superscriptOffset, m.superscriptScale, m.lineGap);
		}

		private function baselines(block:TextBlock):void
		{
			var line:TextLine = block.createTextLine();
			var result:Array = [];
			for each (var name:String in names)
			{
				result.push(line.getBaselinePosition(name));
			}

			trace(block.baselineZero, line.ascent, line.descent, result);
		}
	}
}
