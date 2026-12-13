package
{
	import flash.display.DisplayObject;
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;

	public class TextAtomGraphicTest extends Sprite
	{
		public function TextAtomGraphicTest()
		{
			for each (var level:int in [0, 1])
			{
				for each (var parts:Array in [["abc", "def"], ["ab", "cd", "ef"], ["ab", "", "cd"],
						["", "\u05d0\u05d1", ""], ["\u05d0", "\u05d1", "xyz"], ["a", "bc", "d", "ef"]])
				{
					show(level, parts);
				}
			}
		}

		private function show(level:int, parts:Array):void
		{
			var format:ElementFormat = new ElementFormat();
			var elements:Vector.<ContentElement> = new <ContentElement>[];
			for (var i:int = 0; i < parts.length; i++)
			{
				if (i > 0)
				{
					var sprite:Sprite = new Sprite();
					sprite.name = String(i);
					elements.push(new GraphicElement(sprite, 20, 20, format));
				}
				elements.push(new TextElement(parts[i], format));
			}
			var block:TextBlock = new TextBlock(new GroupElement(elements));
			block.bidiLevel = level;
			var line:TextLine = block.createTextLine();
			var graphics:String = "";
			for (i = 0; i < line.atomCount; i++)
			{
				var graphic:DisplayObject = line.getAtomGraphic(i);
				graphics += graphic ? graphic.name : "-";
			}
			trace(level, parts, graphics);
		}
	}
}
