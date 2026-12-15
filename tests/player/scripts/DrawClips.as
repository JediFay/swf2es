package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.GradientType;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.display.StageQuality;
	import flash.events.Event;
	import flash.geom.ColorTransform;
	import flash.geom.Matrix;
	import flash.geom.Rectangle;

	// BitmapData.draw of what is clipped (cases.ts, draw-clips): objects under
	// masks, masks within masks, scroll rectangles, the two within one another,
	// and objects scaled under a nine-slice grid. Scenes whose every edge lies
	// on whole pixels are drawn at low and at high quality, and moved through a
	// clipRect, and traced, exactly. A sheet of the same with round and turned
	// masks, scroll rectangles under matrices and nine-slice shapes with round
	// corners is drawn at each quality, and through a matrix, a colour
	// transform and a clipRect; the frame shows them all, live and drawn,
	// compared within a tolerance. A scroll rectangle takes effect when Flash
	// next draws the stage, so everything is on the stage from the first frame
	// and drawn into the bitmaps on the second.
	public class DrawClips extends Sprite
	{
		private static const CELL:int = 40;
		private static const WIDE:int = 64;
		private static const HIGH:int = 48;

		private const _sheet:Sprite = new Sprite();
		private const _scenes:Array = [];
		private const _names:Array = [];
		private var _cell:int = 0;
		private var _frame:int = 0;

		public function DrawClips()
		{
			exact();
			sheet();
			_sheet.x = 2;
			_sheet.y = 2;
			addChild(_sheet);
			for (var i:int = 0; i < _scenes.length; i++)
			{
				const scene:Sprite = _scenes[i];
				scene.x = 2 + i * (WIDE + 2);
				scene.y = 166;
				addChild(scene);
			}
			addEventListener(Event.ENTER_FRAME, step);
		}

		private function step(e:Event):void
		{
			if (++_frame != 2)
			{
				return;
			}

			// A scrolled object's rectangle lies at the object's place in its parent's bounds, which
			// a draw of the parent goes by; asked itself, it answers where its scroll shifts what it
			// draws to.
			const about:Sprite = _scenes[2];
			trace("bounds", about.getBounds(about), about.getChildAt(0).getBounds(about));

			for (var i:int = 0; i < _scenes.length; i++)
			{
				const scene:Sprite = _scenes[i];
				const low:BitmapData = new BitmapData(WIDE, HIGH, true, 0);
				low.drawWithQuality(scene, null, null, null, null, false, StageQuality.LOW);
				trace(_names[i], "low", hash(low), px(low, 7, 6), px(low, 30, 20), px(low, 40, 30), px(low, 60, 44), px(low, 2, 2));
				const high:BitmapData = new BitmapData(WIDE, HIGH, true, 0);
				high.drawWithQuality(scene, null, null, null, null, false, StageQuality.HIGH);
				trace(_names[i], "high", hash(high));
				// Moved up and left past the bitmap's sides, and cut by a clipRect, over a colour.
				const through:BitmapData = new BitmapData(WIDE, HIGH, true, 0xFF204060);
				through.drawWithQuality(scene, new Matrix(1, 0, 0, 1, -10, -6), null, null, new Rectangle(4, 4, 40, 30), false, StageQuality.LOW);
				trace(_names[i], "through", hash(through), px(through, 5, 5), px(through, 20, 14), px(through, 43, 33), px(through, 44, 33));
				show(low, 2 + (_scenes.length + i) * (WIDE + 2), 166);
				show(through, 2 + (_scenes.length + i) * (WIDE + 2), 166 + HIGH + 2);
				show(high, 2 + i * (WIDE + 2), 166 + HIGH + 2);
			}

			const low2:BitmapData = new BitmapData(160, 160, true, 0);
			low2.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.LOW);
			const medium:BitmapData = new BitmapData(160, 160, false, 0xFFFFFF);
			medium.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.MEDIUM);
			const high2:BitmapData = new BitmapData(160, 160, true, 0x80336699);
			high2.drawWithQuality(_sheet, null, null, null, null, false, StageQuality.HIGH);
			const turned:Matrix = new Matrix(1.4, 0.2, -0.2, 1.4, 30, -10);
			const through2:BitmapData = new BitmapData(240, 240, true, 0);
			// The colour transform scales colours alone. An alpha in it Flash gives each fill, so that
			// fills that overlap show through one another; swf2es gives it to the drawing as a whole.
			through2.draw(_sheet, turned, new ColorTransform(0.8, 1, 0.6, 1, 0, 0, 0, 0), null, new Rectangle(10, 5, 215, 225));
			trace("drawn");

			var x:Number = 164;
			for each (var drawn:BitmapData in [low2, medium, high2, through2])
			{
				show(drawn, x, 2);
				x += drawn.width + 2;
			}
		}

		private function show(drawn:BitmapData, x:Number, y:Number):void
		{
			const shown:Bitmap = new Bitmap(drawn);
			shown.x = x;
			shown.y = y;
			addChild(shown);
		}

		private function px(bd:BitmapData, x:int, y:int):String
		{
			return bd.getPixel32(x, y).toString(16);
		}

		// A bitmap's pixels as one number.
		private function hash(bd:BitmapData):String
		{
			var h:Number = 0;
			for (var y:int = 0; y < bd.height; y++)
			{
				for (var x:int = 0; x < bd.width; x++)
				{
					h = (h * 31 + bd.getPixel32(x, y)) % 4294967296;
				}
			}
			return h.toString(16);
		}

		// Four quarters of a colour each, and a translucent rectangle over where they meet.
		private function quarters(width:Number, height:Number):Shape
		{
			const shape:Shape = new Shape();
			const w:Number = width / 2;
			const h:Number = height / 2;
			shape.graphics.beginFill(0xFF0000);
			shape.graphics.drawRect(0, 0, w, h);
			shape.graphics.beginFill(0x00C000);
			shape.graphics.drawRect(w, 0, w, h);
			shape.graphics.beginFill(0x0000FF);
			shape.graphics.drawRect(0, h, w, h);
			shape.graphics.beginFill(0xFFC000);
			shape.graphics.drawRect(w, h, w, h);
			shape.graphics.beginFill(0xFFFFFF, 0.5);
			shape.graphics.drawRect(w / 2, h / 2, w, h);
			shape.graphics.endFill();
			return shape;
		}

		private function box(color:uint, x:Number, y:Number, width:Number, height:Number):Shape
		{
			const shape:Shape = new Shape();
			shape.graphics.beginFill(color);
			shape.graphics.drawRect(x, y, width, height);
			shape.graphics.endFill();
			return shape;
		}

		private function disc(x:Number, y:Number, radius:Number):Shape
		{
			const shape:Shape = new Shape();
			shape.graphics.beginFill(0);
			shape.graphics.drawCircle(x, y, radius);
			shape.graphics.endFill();
			return shape;
		}

		// A square of a linear gradient, turned.
		private function gradient():Shape
		{
			const m:Matrix = new Matrix();
			m.createGradientBox(36, 36, 0.7, 2, 2);
			const shape:Shape = new Shape();
			shape.graphics.beginGradientFill(GradientType.LINEAR, [0xFF0000, 0xFFFF00, 0x0000FF], [1, 1, 0.6], [0, 100, 255], m);
			shape.graphics.drawRect(0, 0, CELL, CELL);
			shape.graphics.endFill();
			return shape;
		}

		// A square of a bitmap's fill, repeated: a checker of two colours, three pixels a texel.
		private function checker():Shape
		{
			const tile:BitmapData = new BitmapData(2, 2, false, 0x206080);
			tile.setPixel(0, 0, 0xF0E0A0);
			tile.setPixel(1, 1, 0xF0E0A0);
			const shape:Shape = new Shape();
			shape.graphics.beginBitmapFill(tile, new Matrix(3, 0, 0, 3, 1, 1), true, false);
			shape.graphics.drawRect(0, 0, CELL, CELL);
			shape.graphics.endFill();
			return shape;
		}

		// `content` and its mask as children of `parent`, the mask over it.
		private function masked(parent:Sprite, content:DisplayObject, mask:DisplayObject):Sprite
		{
			parent.addChild(content);
			parent.addChild(mask);
			content.mask = mask;
			return parent;
		}

		// `content` in a sprite of its own at (x, y) that shows `rect` of it.
		private function scrolled(content:DisplayObject, rect:Rectangle, x:Number, y:Number):Sprite
		{
			const sprite:Sprite = new Sprite();
			sprite.addChild(content);
			sprite.scrollRect = rect;
			sprite.x = x;
			sprite.y = y;
			return sprite;
		}

		// A frame of rectangles, 40 by 30, under a grid that keeps its sides' 8 pixels.
		private function framed():Sprite
		{
			const sprite:Sprite = new Sprite();
			sprite.graphics.beginFill(0x203040);
			sprite.graphics.drawRect(0, 0, 40, 30);
			sprite.graphics.beginFill(0xE0E8F0);
			sprite.graphics.drawRect(4, 4, 32, 22);
			sprite.graphics.beginFill(0xD02010);
			sprite.graphics.drawRect(12, 8, 8, 14);
			sprite.graphics.endFill();
			sprite.scale9Grid = new Rectangle(8, 8, 24, 14);
			return sprite;
		}

		// A round-cornered plate with a ring on it, 40 by 24, under a grid within its corners.
		private function plate():Sprite
		{
			const sprite:Sprite = new Sprite();
			sprite.graphics.beginFill(0x4060C0);
			sprite.graphics.drawRoundRect(0, 0, 40, 24, 12, 12);
			sprite.graphics.beginFill(0xF0F0F0);
			sprite.graphics.drawRoundRect(3, 3, 34, 18, 8, 8);
			sprite.graphics.beginFill(0xC04040, 0.8);
			sprite.graphics.drawEllipse(14, 6, 12, 12);
			sprite.graphics.endFill();
			sprite.scale9Grid = new Rectangle(10, 8, 20, 8);
			return sprite;
		}

		private function scene(name:String):Sprite
		{
			const sprite:Sprite = new Sprite();
			_names.push(name);
			_scenes.push(sprite);
			return sprite;
		}

		// The scenes traced: every edge on a whole pixel, so that each pixel is all or none of a fill.
		private function exact():void
		{
			// A mask of two rectangles that overlap, counted once where they do.
			const two:Sprite = new Sprite();
			two.addChild(box(0, 6, 5, 30, 20));
			two.addChild(box(0, 24, 15, 30, 25));
			masked(scene("mask"), quarters(WIDE, HIGH), two);

			// Masks three deep: the quarters under one, in a sprite under another, in a group under
			// a third, each reaching past the one about it; and in the group a rectangle under a
			// mask of its own.
			const innermost:Sprite = masked(new Sprite(), quarters(WIDE, HIGH), box(0, 20, 10, 40, 36));
			const group:Sprite = masked(new Sprite(), innermost, box(0, 8, 14, 44, 20));
			masked(group, box(0xC000C0, 0, 0, WIDE, HIGH), box(0, 30, 2, 10, 44));
			masked(scene("nested"), group, box(0, 4, 4, 50, 40));

			// A scroll rectangle: a part of the quarters, shown from its sprite's place.
			scene("scroll").addChild(scrolled(quarters(WIDE, HIGH), new Rectangle(12, 6, 30, 22), 10, 8));

			// A scroll rectangle within another, and beside it a rectangle under a mask.
			const inner:Sprite = scrolled(quarters(WIDE, HIGH), new Rectangle(8, 8, 40, 30), 20, 12);
			const both:Sprite = new Sprite();
			both.addChild(inner);
			masked(both, box(0x00C0C0, 0, 0, WIDE, HIGH), box(0, 6, 30, 20, 14));
			scene("scrolls").addChild(scrolled(both, new Rectangle(5, 5, 50, 40), 3, 2));

			// A frame under a nine-slice grid: its sides kept, its middle twice as wide and as high.
			const slices:Sprite = framed();
			slices.scaleX = 1.6;
			slices.scaleY = 44 / 30;
			slices.y = 2;
			scene("slices").addChild(slices);

			// The same under a mask and within a scroll rectangle.
			const sliced:Sprite = framed();
			sliced.scaleX = 1.6;
			sliced.scaleY = 44 / 30;
			const held:Sprite = new Sprite();
			masked(held, sliced, box(0, 2, 3, 48, 38));
			scene("sliced").addChild(scrolled(held, new Rectangle(6, 2, 52, 40), 4, 4));
		}

		// A sprite at the sheet's next cell, 40 pixels a side, four across.
		private function cell(span:int = 1):Sprite
		{
			const sprite:Sprite = new Sprite();
			sprite.x = (_cell % 4) * CELL;
			sprite.y = int(_cell / 4) * CELL;
			_sheet.addChild(sprite);
			_cell += span;
			return sprite;
		}

		// The sheet shown: round masks, turned ones, masks and scroll rectangles under matrices.
		private function sheet():void
		{
			// A disc's mask; a turned rectangle's over a gradient; two discs that overlap as one
			// mask over a bitmap's fill; and masks three deep.
			masked(cell(), quarters(CELL, CELL), disc(20, 20, 15));
			const turned:Shape = box(0, -13, -8, 26, 16);
			turned.x = 20;
			turned.y = 20;
			turned.rotation = 30;
			masked(cell(), gradient(), turned);
			const two:Sprite = new Sprite();
			two.addChild(disc(14, 16, 10));
			two.addChild(disc(25, 23, 11));
			masked(cell(), checker(), two);
			const innermost:Sprite = masked(new Sprite(), quarters(CELL, CELL), disc(24, 22, 11));
			const middle:Shape = box(0, -14, -9, 28, 18);
			middle.x = 19;
			middle.y = 20;
			middle.rotation = -15;
			const group:Sprite = masked(new Sprite(), innermost, middle);
			masked(cell(), group, disc(18, 19, 16));

			// A scroll rectangle off whole pixels; one under a matrix that turns and scales it;
			// one within a mask; and a mask within one.
			cell().addChild(scrolled(quarters(CELL, CELL), new Rectangle(6, 4, 26, 30), 7.5, 5.25));
			const spun:Sprite = scrolled(quarters(CELL, CELL), new Rectangle(4, 4, 24, 24), 14, 2);
			spun.rotation = 20;
			spun.scaleX = 1.2;
			cell().addChild(spun);
			masked(cell(), scrolled(gradient(), new Rectangle(5, 8, 30, 26), 4, 6), disc(20, 20, 14));
			cell().addChild(scrolled(masked(new Sprite(), checker(), disc(22, 20, 15)), new Rectangle(8, 6, 26, 28), 6, 5));

			// A mask of nothing, which leaves nothing, beside a rectangle of no mask; a mask that
			// reaches past its object; and a plate under a nine-slice grid, two cells wide.
			const none:Sprite = masked(cell(), quarters(CELL, CELL), new Shape());
			none.addChild(box(0x808080, 2, 2, 6, 6));
			masked(cell(), quarters(CELL, CELL), disc(34, 30, 17));
			const wide:Sprite = plate();
			wide.scaleX = 1.9;
			wide.scaleY = 1.5;
			wide.x = 2;
			wide.y = 2;
			cell(2).addChild(wide);

			// A plate taller than wide under a disc's mask; translucent quarters under a mask off
			// whole pixels; a mask that lies in a turned sprite of its own; and quarters under a
			// colour transform and a mask.
			const tall:Sprite = plate();
			tall.scaleX = 0.9;
			tall.scaleY = 1.5;
			tall.x = 2;
			tall.y = 2;
			masked(cell(), tall, disc(20, 20, 17));
			const faint:Shape = quarters(CELL, CELL);
			faint.alpha = 0.6;
			masked(cell(), faint, box(0, 10.5, 8.25, 19.5, 23.5));
			const holder:Sprite = new Sprite();
			holder.addChild(box(0, -10, -14, 20, 28));
			holder.x = 20;
			holder.y = 20;
			holder.rotation = 40;
			holder.scaleY = 0.8;
			const away:Sprite = cell();
			away.addChild(holder);
			const under:Shape = gradient();
			away.addChild(under);
			under.mask = holder.getChildAt(0);
			const tinted:Shape = quarters(CELL, CELL);
			tinted.transform.colorTransform = new ColorTransform(0.5, 1, 0.75, 1, 60, 0, -40, 0);
			masked(cell(), tinted, disc(20, 20, 16));
		}
	}
}
