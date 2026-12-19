package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.events.ErrorEvent;
	import flash.events.Event;
	import flash.geom.Matrix;

	// The display list alone till the page calls request: a SWF that never asks
	// for a context, played with Stage3D configured, and then one that asks
	// mid-play. Its bitmap is drawn by BitmapData.draw, whose pixels the GPU may
	// hold alone when the stage moves onto its overlay canvas.
	public class Dormant extends Sprite
	{
		public var ready:Boolean = false;
		public var created:Boolean = false;
		private var slot:Stage3D;

		public function Dormant()
		{
			stage.scaleMode = "noScale";
			stage.align = "TL";
			stage.color = 0x112233;
			graphics.beginFill(0xffffff);
			graphics.drawRect(32, 32, 16, 16);
			graphics.endFill();
			graphics.beginFill(0xffffff, 0.5);
			graphics.drawRect(48, 32, 16, 16);
			graphics.endFill();
			var art:Shape = new Shape();
			art.graphics.beginFill(0xff8800);
			art.graphics.drawCircle(8, 8, 8);
			art.graphics.endFill();
			var drawn:BitmapData = new BitmapData(16, 16, true, 0);
			drawn.draw(art, new Matrix());
			var shown:Bitmap = new Bitmap(drawn);
			shown.x = 64;
			shown.y = 64;
			addChild(shown);
			ready = true;
		}

		// The same art drawn into a bitmap shown twice its size, which Sharp Bitmaps
		// (bitmapResolution "display") draws again at the display's resolution.
		public function sharpen():void
		{
			var art:Shape = new Shape();
			art.graphics.beginFill(0x3366ff);
			art.graphics.drawCircle(8, 8, 7.5);
			art.graphics.endFill();
			var drawn:BitmapData = new BitmapData(16, 16, true, 0);
			drawn.draw(art, new Matrix());
			var shown:Bitmap = new Bitmap(drawn);
			shown.x = 64;
			shown.y = 0;
			shown.scaleX = 2;
			shown.scaleY = 2;
			addChild(shown);
		}

		// A square moved every frame, so that the stage draws every frame.
		public function animate():void
		{
			var moving:Shape = new Shape();
			moving.graphics.beginFill(0x00ffff);
			moving.graphics.drawRect(0, 0, 8, 8);
			moving.graphics.endFill();
			addChild(moving);
			addEventListener(Event.ENTER_FRAME, function(e:Event):void
				{
					moving.x = (moving.x + 1) % 24;
				});
		}

		public function request():void
		{
			slot = stage.stage3Ds[0];
			slot.x = 0;
			slot.y = 56;
			slot.addEventListener(ErrorEvent.ERROR, function(e:ErrorEvent):void
				{
					trace("dormant-error", e.errorID, e.text);
				});
			slot.addEventListener(Event.CONTEXT3D_CREATE, function(e:Event):void
				{
					slot.context3D.configureBackBuffer(32, 32, 0, false);
					slot.context3D.clear(0, 1, 0, 1);
					slot.context3D.present();
					created = true;
				});
			slot.requestContext3D("auto", "baseline");
		}
	}
}
