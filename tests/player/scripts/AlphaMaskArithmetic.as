// Flash's arithmetic of a mask by alpha, both cached as bitmaps: each
// premultiplied byte c of what is masked times the mask's alpha m as
// (c × m) >> 8, c itself where m is 255. Each column a mask of alpha k, 0
// to 255, from a BitmapData, over an opaque red square, over red bitmaps of
// alpha 128, 64 and 200, and inside a parent masked by a bitmap of alpha
// 128: over the white stage, each pixel's green is 255 less the alpha the
// masks left.
package
{
	import flash.display.*;

	public class AlphaMaskArithmetic extends Sprite
	{
		public function AlphaMaskArithmetic()
		{
			for (var k:int = 0; k < 256; k++)
			{
				var x:int = 2 * k;
				opaque(x, 0).mask = bitmapMask(k, x, 0);
				content(0x80, x, 4).mask = bitmapMask(k, x, 4);
				content(0x40, x, 8).mask = bitmapMask(k, x, 8);
				content(0xc8, x, 12).mask = bitmapMask(k, x, 12);

				var parent:Sprite = new Sprite();
				parent.cacheAsBitmap = true;
				var inner:Shape = square(x, 16);
				parent.addChild(inner);
				inner.mask = bitmapMask(k, x, 16, parent);
				addChild(parent);
				parent.mask = bitmapMask(128, x, 16);
			}

			trace("masked");
		}

		private function square(x:int, y:int):Shape
		{
			var s:Shape = new Shape();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(x, y, 2, 4);
			s.graphics.endFill();
			s.cacheAsBitmap = true;
			return s;
		}

		private function opaque(x:int, y:int):DisplayObject
		{
			var s:Shape = square(x, y);
			addChild(s);
			return s;
		}

		private function content(alpha:uint, x:int, y:int):DisplayObject
		{
			var b:Bitmap = new Bitmap(new BitmapData(2, 4, true, (alpha << 24) | 0xff0000));
			b.x = x;
			b.y = y;
			b.cacheAsBitmap = true;
			addChild(b);
			return b;
		}

		private function bitmapMask(alpha:uint, x:int, y:int, parent:Sprite = null):Bitmap
		{
			var b:Bitmap = new Bitmap(new BitmapData(2, 4, true, (alpha << 24) | 0x0000ff));
			b.x = x;
			b.y = y;
			b.cacheAsBitmap = true;
			(parent ? parent : this).addChild(b);
			return b;
		}
	}
}
