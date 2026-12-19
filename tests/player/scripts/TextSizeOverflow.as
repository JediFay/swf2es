// Text fields sized past int's range, as Starling sizes one to measure its text, and near it:
// the width and height read back, the lines wrapped and shown, where each alignment puts them,
// with margins, and how far they scroll.
package
{
	import flash.display.*;
	import flash.geom.*;
	import flash.text.*;

	public class TextSizeOverflow extends Sprite
	{
		public function TextSizeOverflow()
		{
			const widths:Array = [2147483647, 1e10, 107374182.4, 107374182.35, 107374182.3, 107374178, 107374100, 50000000, 30];
			const aligns:Array = ["left", "center", "right"];
			for (var a:int = 0; a < aligns.length; a++)
			{
				for (var i:int = 0; i < widths.length; i++)
				{
					for (var wrap:int = 0; wrap < 2; wrap++)
					{
						var t:TextField = new TextField();
						t.defaultTextFormat = new TextFormat("Stem", 13, 0xffffff, null, null, null, null, null, aligns[a]);
						t.embedFonts = true;
						t.multiline = true;
						t.wordWrap = wrap == 1;
						t.width = widths[i];
						t.height = 100;
						t.text = "123456 lmaW";
						var b:Rectangle = t.getCharBoundaries(0);
						var m:TextLineMetrics = t.getLineMetrics(0);
						trace(aligns[a], widths[i], wrap, "width", t.width, "text", t.textWidth, t.textHeight, "lines", t.numLines, "char0", b ? b.x : null, "line0", m.x, m.width, "maxH", t.maxScrollH, "bounds", t.getBounds(t));
						var f:TextFormat = t.getTextFormat();
						f.leftMargin = 10;
						f.rightMargin = 10;
						t.setTextFormat(f);
						trace("  margins text", t.textWidth, t.numLines, "line0", t.getLineMetrics(0).x);
					}
				}
			}
			const heights:Array = [2147483647, 107374182.35, 107374100, 100, 30];
			for (var j:int = 0; j < heights.length; j++)
			{
				var v:TextField = new TextField();
				v.defaultTextFormat = new TextFormat("Stem", 13, 0xffffff);
				v.embedFonts = true;
				v.multiline = true;
				v.wordWrap = true;
				v.width = 100;
				v.height = heights[j];
				v.text = "a\nb\nc\nd\ne";
				trace("height", heights[j], v.height, v.numLines, v.maxScrollV, v.bottomScrollV, v.textHeight);
				v.scrollV = 3;
				trace("  scrolled", v.scrollV, v.bottomScrollV);
			}
			for (var k:int = 0; k < 2; k++)
			{
				var n:TextField = new TextField();
				n.defaultTextFormat = new TextFormat("Stem", 13, 0xffffff);
				n.embedFonts = true;
				n.type = k == 0 ? "input" : "dynamic";
				n.width = 2147483647;
				n.text = "123456 lmaW";
				trace("type", n.type, n.maxScrollH, n.scrollH);
				n.scrollH = 30;
				trace("  scrolled", n.scrollH);
			}
		}
	}
}
