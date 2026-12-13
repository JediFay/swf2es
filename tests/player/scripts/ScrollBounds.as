// A container's bounds with scrolled children (children with a scrollRect):
// the child's rectangle lies where the child does, not where its scroll's
// origin shifts what it draws to. Each parent is asked for getBounds,
// getRect, width and height, and its children for theirs in its space: a
// child at (10, 8) scrolled from (12, 6); one scrolled only after it was
// added; one scaled; one scrolled inside a scrolled parent, asked from the
// grandparent; a scaled parent asked in the stage's space; a negative
// scroll origin. hitTestPoint by bounds, and BitmapData.draw of two parents,
// whose colour bounds show the child drawn whole, not cut. Flash applies a
// scrollRect only once the object is drawn or rendered, so all is asked on
// later frames, then again after frame 4 scrolls, rotates and scrolls more.
package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Rectangle;

	public class ScrollBounds extends Sprite
	{
		private var _frame:int = 0;
		private var _p1:Sprite;
		private var _c1:Sprite;
		private var _p2:Sprite;
		private var _c2:Sprite;
		private var _p3:Sprite;
		private var _c3:Sprite;
		private var _g4:Sprite;
		private var _p4:Sprite;
		private var _c4:Sprite;
		private var _p5:Sprite;
		private var _c5:Sprite;
		private var _p7:Sprite;
		private var _c7:Sprite;

		public function ScrollBounds()
		{
			addEventListener(Event.ENTER_FRAME, tick);
		}

		private function tick(e:Event):void
		{
			_frame++;
			switch (_frame)
			{
				case 1:
					build();
					break;
				case 3:
					report("A");
					break;
				case 4:
					_c2.scrollRect = new Rectangle(20, 30, 40, 10);
					_c3.rotation = 30;
					_p4.scrollRect = new Rectangle(2, 1, 20, 25);
					break;
				case 6:
					report("B");
					removeEventListener(Event.ENTER_FRAME, tick);
					break;
			}
		}

		private function build():void
		{
			_p1 = new Sprite();
			addChild(_p1);
			_c1 = filled(100, 100);
			_c1.x = 10;
			_c1.y = 8;
			_c1.scrollRect = new Rectangle(12, 6, 30, 22);
			_p1.addChild(_c1);

			_p2 = new Sprite();
			addChild(_p2);
			_c2 = filled(100, 100);
			_c2.x = 5;
			_c2.y = 3;
			_p2.addChild(_c2);

			_p3 = new Sprite();
			addChild(_p3);
			_c3 = filled(100, 100);
			_c3.x = 50;
			_c3.y = 40;
			_c3.scaleX = 2;
			_c3.scaleY = 0.5;
			_c3.scrollRect = new Rectangle(10, 20, 30, 40);
			_p3.addChild(_c3);

			_g4 = new Sprite();
			addChild(_g4);
			_p4 = new Sprite();
			_p4.x = 7;
			_p4.y = 9;
			_g4.addChild(_p4);
			_c4 = filled(100, 100);
			_c4.x = 3;
			_c4.y = 4;
			_c4.scrollRect = new Rectangle(5, 6, 50, 60);
			_p4.addChild(_c4);

			_p5 = new Sprite();
			_p5.x = 100;
			_p5.scaleX = 2;
			addChild(_p5);
			_c5 = filled(100, 100);
			_c5.x = 10;
			_c5.y = 10;
			_c5.scrollRect = new Rectangle(30, 30, 20, 20);
			_p5.addChild(_c5);

			_p7 = new Sprite();
			addChild(_p7);
			_c7 = filled(100, 100);
			_c7.x = 10;
			_c7.y = 10;
			_c7.scrollRect = new Rectangle(-20, -10, 30, 30);
			_p7.addChild(_c7);
		}

		private function report(at:String):void
		{
			trace(at + "1", _p1.getBounds(_p1), _c1.getBounds(_p1), _c1.getBounds(_c1), _p1.width, _p1.height, _c1.width, _c1.height, _p1.getRect(_p1), _p1.getBounds(this));
			trace(at + "2", _p2.getBounds(_p2), _c2.getBounds(_p2), _p2.width, _p2.height);
			trace(at + "3", _p3.getBounds(_p3), _p3.width, _p3.height);
			trace(at + "4", _g4.getBounds(_g4), _p4.getBounds(_g4), _p4.getBounds(_p4), _c4.getBounds(_g4), _c4.getBounds(_p4), _g4.width, _g4.height);
			trace(at + "5", _p5.getBounds(this), _p5.getBounds(_p5), _c5.getBounds(this), _p5.width, _p5.height);
			trace(at + "6", _p1.hitTestPoint(12, 10, false), _p1.hitTestPoint(-1, 4, false), _p1.hitTestPoint(38, 28, false), _p1.hitTestPoint(41, 31, false));
			trace(at + "7", _p7.getBounds(_p7), _c7.getBounds(_p7), _p7.width, _p7.height);

			const drawn:BitmapData = new BitmapData(60, 40, true, 0);
			drawn.draw(_p1);
			trace(at + "8", drawn.getColorBoundsRect(0xff000000, 0xff000000, true));

			const negative:BitmapData = new BitmapData(60, 60, true, 0);
			negative.draw(_p7);
			trace(at + "9", negative.getColorBoundsRect(0xff000000, 0xff000000, true));
		}

		private function filled(w:Number, h:Number):Sprite
		{
			const s:Sprite = new Sprite();
			s.graphics.beginFill(0xff0000);
			s.graphics.drawRect(0, 0, w, h);
			s.graphics.endFill();
			return s;
		}
	}
}
