package
{
	import flash.display.Sprite;
	import flash.text.engine.ContentElement;
	import flash.text.engine.FontDescription;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.SpaceJustifier;
	import flash.text.engine.TabStop;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;

	public class TextBlockTest extends Sprite
	{
		public function TextBlockTest()
		{
			var first:TextElement = new TextElement("aa");
			var last:TextElement = new TextElement("cc");
			var inner:GroupElement = new GroupElement(new <ContentElement>[new GraphicElement(), last]);
			var group:GroupElement = new GroupElement(new <ContentElement>[first, inner]);
			var font:FontDescription = new FontDescription();
			var justifier:SpaceJustifier = new SpaceJustifier("fi", "allIncludingLast", true);
			var stop:TabStop = new TabStop("center", 15);
			var tabs:Vector.<TabStop> = new <TabStop>[stop];
			var b:TextBlock = new TextBlock(group, tabs, justifier, "rotate90", "ascent", 5, false, font, 18);
			trace("block", b.content === group, b.lineRotation, b.baselineZero, b.bidiLevel,
					b.applyNonLinearFontScaling, b.baselineFontDescription === font, font.locked, b.baselineFontSize);
			trace("tabs", stop === b.tabStops[0], b.tabStops === b.tabStops, b.tabStops.fixed);
			tabs.length = 0;
			stop.position = 5;
			trace("copy", b.tabStops.length, b.tabStops[0].position);
			trace("justifier", b.textJustifier === justifier, b.textJustifier === b.textJustifier,
					b.textJustifier.locale, b.textJustifier.lineJustification);
			justifier.letterSpacing = false;
			b.textJustifier.lineJustification = "unjustified";
			trace("edits", SpaceJustifier(b.textJustifier).letterSpacing, b.textJustifier.lineJustification);
			trace("indices", group.textBlock === b, first.textBlock === b, inner.textBlock === b, last.textBlock === b,
					group.textBlockBeginIndex, first.textBlockBeginIndex, inner.textBlockBeginIndex, last.textBlockBeginIndex);
			first.text = "abcdef";
			trace("offset", inner.textBlockBeginIndex, last.textBlockBeginIndex);
			group.replaceElements(0, 1, null);
			trace("remove", first.textBlock, first.textBlockBeginIndex, inner.textBlockBeginIndex, last.textBlockBeginIndex);
			trace("lines", b.firstLine, b.firstInvalidLine, b.lastLine, b.textLineCreationResult);
			for each (var index:int in [-1, 0, 2, 3])
			{
				try
				{
					trace("line", index, b.getTextLineAtCharIndex(index));
				}
				catch (error:Error)
				{
					trace("line", index, error.name, error.errorID);
				}
			}

			var other:TextBlock = new TextBlock();
			trace("default", other.textJustifier.locale, other.textJustifier.lineJustification);
			check(function():void { other.content = inner; });
			check(function():void { new GroupElement(new <ContentElement>[group]); });
			check(function():void { other.tabStops = new <TabStop>[stop, new TabStop()]; });
			check(function():void { other.tabStops = new <TabStop>[null]; });
			check(function():void { other.textJustifier = null; });
			other.content = group;
			trace("share", other.content === group, b.content === group, group.textBlock === other);
			b.content = null;
			trace("clear", group.textBlock, last.textBlock, last.textBlockBeginIndex);
			other.content = group;
			trace("reattach", inner.textBlockBeginIndex, last.textBlockBeginIndex);
			group.setElements(new <ContentElement>[new TextElement("hello")]);
			trace("old link", inner.textBlock === other, inner.textBlockBeginIndex, last.textBlockBeginIndex);
			var noFont:TextBlock = new TextBlock(null, null, null, "rotate0", null, 0, true, null, -1);
			trace("no font", noFont.baselineZero, noFont.baselineFontSize);

			var leaf:TextElement = new TextElement("leaf");
			var view:GroupElement = new GroupElement(new <ContentElement>[leaf]);
			var owner:GroupElement = new GroupElement(new <ContentElement>[view]);
			owner.ungroupElements(0);
			owner.replaceElements(0, 1, null);
			other.content = leaf;
			try
			{
				view.groupElements(0, 1);
			}
			catch (error:Error)
			{
				trace("regroup", error.name, error.errorID, leaf.textBlock === other);
			}
		}

		private function check(f:Function):void
		{
			try
			{
				f();
				trace("ok");
			}
			catch (error:Error)
			{
				trace(error.name, error.errorID, error.getStackTrace().split("\n")[1]);
			}
		}
	}
}
