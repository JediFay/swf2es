// Advanced text measured and drawn into a BitmapData as Starling's TextField
// renders it: the font scaled, the field as wide as its text plus 5 and
// as tall plus 4, drawn with drawWithQuality at medium; where its pixels
// reach against the bitmap's size, at sizes from 13 to 40.
package
{
	import flash.display.*;
	import flash.geom.*;
	import flash.text.*;

	public class TextDrawnBounds extends Sprite
	{
		public function TextDrawnBounds()
		{
			var sizes:Array = [13, 16.25, 22.1, 32.5, 40];
			for (var i:int = 0; i < sizes.length; i++)
			{
				var t:TextField = new TextField();
				t.defaultTextFormat = new TextFormat("Stem", sizes[i], 0xffffff, null, null, null, null, null, "left");
				t.width = 2147483647;
				t.height = 2147483647;
				t.antiAliasType = AntiAliasType.ADVANCED;
				t.selectable = false;
				t.multiline = true;
				t.wordWrap = true;
				t.text = "123456 lmaW";
				t.embedFonts = true;
				var w:Number = Math.ceil(t.textWidth + 5);
				var h:Number = Math.ceil(t.textHeight + 4);
				t.width = w;
				t.height = h;
				var bd:BitmapData = new BitmapData(w, h, true, 0);
				bd.drawWithQuality(t, new Matrix(1, 0, 0, 1, 0, 2 - 2), null, null, null, false, "medium");
				var r:Rectangle = bd.getColorBoundsRect(0xff000000, 0, false);
				trace(sizes[i], "text", t.textWidth, t.textHeight, "bitmap", w, h, "drawn", r.x, r.y, r.right, r.bottom);
				var shown:Bitmap = new Bitmap(bd);
				shown.y = i * 50;
				addChild(shown);
			}
		}
	}
}
