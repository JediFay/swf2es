package {
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.Rectangle;

	public class BitmapLock extends Sprite {
		private var _frame:int = 0;
		private var _a:BitmapData = new BitmapData(30, 30, false, 0x000000);
		private var _b:BitmapData = new BitmapData(30, 30, false, 0x000000);
		private var _c:BitmapData = new BitmapData(30, 30, false, 0x000000);
		private var _d:BitmapData = new BitmapData(30, 30, false, 0x000000);
		private var _e:BitmapData = new BitmapData(30, 30, false, 0x000000);
		private var _moving:Sprite = new Sprite();

		public function BitmapLock() {
			show(_a, 0);
			show(_b, 40);
			show(_c, 80);
			show(_d, 120);
			show(_e, 160);
			_moving.graphics.beginFill(0x0000ff);
			_moving.graphics.drawRect(0, 0, 10, 10);
			_moving.y = 50;
			addChild(_moving);
			addEventListener(Event.ENTER_FRAME, frame);
		}

		private function show(bd:BitmapData, x:Number):void {
			const b:Bitmap = new Bitmap(bd);
			b.x = x;
			addChild(b);
		}

		private function paint(bd:BitmapData, color:uint):void {
			for (var y:int = 0; y < 30; y++) {
				for (var x:int = 0; x < 30; x++) {
					bd.setPixel(x, y, color);
				}
			}
		}

		private function frame(e:Event):void {
			_frame++;
			trace("frame", _frame);
			switch (_frame) {
				case 1:
					// a: locked and changed, never unlocked.
					_a.lock();
					paint(_a, 0xff0000);
					// b: locked twice, unlocked once, then changed.
					_b.lock();
					_b.lock();
					_b.unlock();
					paint(_b, 0x00ff00);
					// c: unlocked without a lock, then changed.
					_c.unlock();
					paint(_c, 0x0000ff);
					// d: locked, changed, unlocked in the frame.
					_d.lock();
					paint(_d, 0xffff00);
					_d.unlock();
					// e: locked and changed, then disposed... no: filled by fillRect while locked.
					_e.lock();
					_e.fillRect(new Rectangle(0, 0, 30, 30), 0xff00ff);
					break;
				case 3:
					// Something else on the stage moves: the stage is drawn again, a away from it.
					_moving.x = 100;
					break;
				case 5:
					_a.unlock();
					_b.unlock();
					_e.unlock();
					break;
			}
		}
	}
}
