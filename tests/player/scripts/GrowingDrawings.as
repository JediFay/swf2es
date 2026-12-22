package
{
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;

	/**
	 * Drawings added to on every frame and never cleared: a fill, a line,
	 * a line's path or a contour of the one fill more, some over what was
	 * drawn frames before; as they are, and as masks.
	 */
	public class GrowingDrawings extends Sprite
	{
		private const drawings:Vector.<Graphics> = new Vector.<Graphics>();
		private var at:int = 0;

		public function GrowingDrawings()
		{
			for (var i:int = 0; i < 10; i++)
			{
				const art:Shape = new Shape();
				const place:Sprite = new Sprite();
				place.x = (i % 5) * 64;
				place.y = int(i / 5) * 64;
				if (i >= 5)
				{
					const under:Shape = new Shape();
					under.graphics.beginFill(0x2060c0);
					under.graphics.drawRect(0, 0, 60, 60);
					place.addChild(under);
					under.mask = art;
				}

				place.addChild(art);
				addChild(place);
				drawings.push(art.graphics);
			}

			for each (var g:Graphics in [drawings[2], drawings[7]])
			{
				g.lineStyle(2, 0x204060, 0.5, false, "normal", "none");
			}

			for each (g in [drawings[3], drawings[4], drawings[8], drawings[9]])
			{
				g.beginFill(0x806020);
			}

			addEventListener(Event.ENTER_FRAME, step);
			step(null);
		}

		private function step(e:Event):void
		{
			for (var i:int = 0; i < 10; i++)
			{
				draw(drawings[i], i % 5);
			}

			at++;
			if (at == 80)
			{
				trace("drawn");
			}
		}

		private function draw(g:Graphics, kind:int):void
		{
			const x:Number = 2 + (at % 8) * 7;
			const y:Number = 2 + (int(at / 8) % 7) * 7;
			switch (kind)
			{
				case 0:
					g.beginFill(at * 0x030507 & 0xffffff, 0.7);
					box(g, x, y, 9, at % 3 != 0);
					g.endFill();
					break;
				case 1:
					g.lineStyle(4, at * 0x070503 & 0xffffff, 0.5, false, "normal", "none");
					g.drawPath(new <int>[1, 2], new <Number>[x, y + 2, x + 12, y + 2]);
					break;
				case 2:
					g.moveTo(x + 2, y);
					g.lineTo(x + 2, y + 11);
					break;
				case 3:
					// Apart, but for one in eleven over those about it.
					if (at % 11 == 10)
					{
						box(g, x - 4, y - 4, 13, true);
					}
					else
					{
						box(g, x, y, 5, true);
					}

					break;
				case 4:
					// Each over the last, wound one way or the other.
					box(g, x, y, 12, at % 5 != 0);
					break;
			}
		}

		private function box(g:Graphics, x:Number, y:Number, size:Number, clockwise:Boolean):void
		{
			g.moveTo(x, y);
			g.lineTo(clockwise ? x + size : x, clockwise ? y : y + size);
			g.lineTo(x + size, y + size);
			g.lineTo(clockwise ? x : x + size, clockwise ? y + size : y);
			g.lineTo(x, y);
		}
	}
}
