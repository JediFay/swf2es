package
{
	import flash.display.Sprite;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.FontDescription;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextDumpTest extends Sprite
	{
		public function TextDumpTest()
		{
			var graphic:TextBlock = new TextBlock(new GraphicElement(new Sprite(), 14, 24, new ElementFormat()));
			trace(graphic.dump());
			var line:TextLine = graphic.createTextLine();
			trace(line.dump());
			trace(graphic.dump());
			graphic.releaseLines(line, line);
			trace(graphic.dump());
			trace(line.dump());

			var format:ElementFormat = new ElementFormat(null, 12, 0x123456);
			var block:TextBlock = new TextBlock(new TextElement("A\nB", format));
			var first:TextLine = block.createTextLine();
			var last:TextLine = block.createTextLine(first);
			// Device glyph advances depend on the host font.
			trace(layout(first.dump()));
			trace(layout(block.dump()));
			block.releaseLines(first, first);
			trace(layout(block.dump()));
			trace(last.dump());

			format = new ElementFormat(new FontDescription("_sans", "bold", "italic"), 30, 0x123456, 0.5);
			format.textRotation = "rotate90";
			block = new TextBlock(new TextElement("A", format));
			block.lineRotation = "rotate270";
			trace(layout(block.createTextLine().dump()));
			format = new ElementFormat(null, 30, 0x123456, 0.5);
			trace(new TextBlock(new TextElement("\t", format)).createTextLine().dump());
			trace(layout(new TextBlock(new TextElement("\n", format)).createTextLine().dump()));
			trace(layout(new TextBlock(new TextElement("\r\n", format)).createTextLine().dump()));
			block.releaseLineCreationData();
			trace(block.firstLine.dump() != null);
			block.firstLine.validity = "invalid";
			trace(block.firstLine.dump());
		}

		private function layout(xml:String):String
		{
			return xml.replace(/(x|xLeft|xRight|xCenter)='[0-9.]+'/g, "$1='*'");
		}
	}
}
