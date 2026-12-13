package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.geom.Matrix;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.SpaceJustifier;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextSpacing extends Sprite
	{
		public function TextSpacing()
		{
			var plain:SpaceJustifier = new SpaceJustifier();
			var natural:TextLine = compose("a b", plain);
			var width:Number = natural.textWidth;
			var space:Number = natural.getAtomBounds(1).width;
			for each (var mode:String in ["unjustified", "allButLast", "allButMandatoryBreak", "allIncludingLast"])
			{
				var justifier:SpaceJustifier = new SpaceJustifier("en", mode);
				var line:TextLine = compose("a b  ", justifier);
				trace(mode, line.textWidth == 90, line.unjustifiedTextWidth == width,
						line.getAtomBounds(0).width == natural.getAtomBounds(0).width,
						line.getAtomBounds(1).width > space, line.getAtomBounds(3).width == space,
						line.getAtomBounds(3).x == line.textWidth);
				var wrapped:TextLine = compose("a b WWWWWWWWWWWWWWWWWWWW", justifier);
				trace("break", compose("a b\nc", justifier).textWidth == 90,
						compose("a b\n", justifier).textWidth == 90, wrapped.rawTextLength,
						wrapped.textWidth == 90, wrapped.unjustifiedTextWidth == width);
				line = compose("a b", justifier, width - space / 4);
				trace("fit", line.rawTextLength, line.getAtomBounds(1).width < space,
						line.unjustifiedTextWidth == width, line.textWidth == line.specifiedWidth);
			}

			justifier = new SpaceJustifier("en", "allIncludingLast");
			line = compose("a b\tc d", justifier);
			trace("tab", line.getAtomBounds(1).width == space, line.getAtomBounds(3).right,
					line.getAtomBounds(5).width > space, line.textWidth);
			line = compose("a  b", justifier);
			trace("equal", line.getAtomBounds(1).width == line.getAtomBounds(2).width, line.textWidth);
			line = compose("ab", justifier);
			trace("letters", line.getAtomBounds(0).width > width, line.textWidth,
					compose("a", justifier).textWidth == natural.getAtomBounds(0).width);

			var content:GroupElement = new GroupElement(new <ContentElement>[
						new TextElement("a b", new ElementFormat()),
						new GraphicElement(new Sprite(), 12, 12, new ElementFormat()),
						new TextElement(" c", new ElementFormat(null, 24))]);
			line = new TextBlock(content, null, justifier).createTextLine(null, 120);
			trace("mixed", line.getAtomBounds(4).width > line.getAtomBounds(1).width,
					line.getAtomGraphic(3).parent.x > width + 10, line.textWidth);

			for each (var text:String in ["a b\u3000", "ab\u3000", "a b \u3000 "])
			{
				line = compose(text, justifier, 100);
				var before:TextLine = compose(text, plain, 100);
				var at:int = text.indexOf("\u3000");
				trace("hanging", line.textWidth, line.unjustifiedTextWidth == before.textWidth,
						Math.round(line.getAtomBounds(text.indexOf("b")).right),
						line.getAtomBounds(at).width == before.getAtomBounds(at).width);
			}

			var first:Sprite = new Sprite();
			var last:Sprite = new Sprite();
			content = new GroupElement(new <ContentElement>[
						new GraphicElement(first, 10, 10, new ElementFormat()),
						new GraphicElement(last, 10, 10, new ElementFormat())]);
			var rtl:TextBlock = new TextBlock(content, null, justifier);
			rtl.bidiLevel = 1;
			line = rtl.createTextLine(null, 100);
			trace("rtl", first.parent.x, last.parent.x, line.dump().match(/<graphic child='[0-9]+' x='[0-9.]+'/g));

			justifier.letterSpacing = true;
			line = compose("a b", justifier, 40);
			trace("both", line.getAtomBounds(0).width > natural.getAtomBounds(0).width,
					line.getAtomBounds(1).width > space, line.textWidth);
			justifier.minimumSpacing = 1;
			trace("minimum", compose("a b", justifier, width - space / 4).rawTextLength);
			plain.maximumSpacing = 2;
			plain.optimumSpacing = 2;
			line = compose("a b ", plain);
			trace("optimum", line.getAtomBounds(1).width == 2 * space, line.getAtomBounds(3).width == space);

			trace("right ink", hasInk("A B"), hasInk("A\u0301 B"), hasInk("\u05d0 \u05d1"),
					hasInk("\u05d0\u05d1"));
			trace("left ink", hasInk("\u05d0\u05d1", 0));
		}

		private function hasInk(text:String, start:int = 75):Boolean
		{
			var pixels:BitmapData = new BitmapData(100, 25, true, 0);
			pixels.draw(compose(text, new SpaceJustifier("en", "allIncludingLast")),
					new Matrix(1, 0, 0, 1, 0, 16));
			var ink:Boolean = false;
			for (var x:int = start; x < start + 20; x++)
			{
				for (var y:int = 0; y < 25; y++)
				{
					ink ||= pixels.getPixel32(x, y) != 0;
				}
			}

			return ink;
		}

		private function compose(text:String, justifier:SpaceJustifier, width:Number = 90):TextLine
		{
			var block:TextBlock = new TextBlock(new TextElement(text, new ElementFormat()), null, justifier);
			return block.createTextLine(null, width, 7);
		}
	}
}
