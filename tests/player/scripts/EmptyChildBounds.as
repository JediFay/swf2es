package
{
	import flash.display.Bitmap;
	import flash.display.BitmapData;
	import flash.display.DisplayObject;
	import flash.display.Loader;
	import flash.display.Shape;
	import flash.display.SimpleButton;
	import flash.display.Sprite;
	import flash.text.TextField;

	/** Which children with nothing to show count for their parent's bounds, beside a rectangle placed away from the origin. */
	public class EmptyChildBounds extends Sprite
	{
		public function EmptyChildBounds()
		{
			measure("none", null);
			measure("sprite", new Sprite());
			measure("shape", new Shape());
			measure("loader", new Loader());
			measure("button", new SimpleButton());
			measure("text", new TextField());
			measure("bitmap", new Bitmap());
			measure("sprite of a bitmap", inside(new Bitmap()));
			measure("sprite of a sprite", inside(new Sprite()));
			measure("rectangle of no size", drawn(0, 0));
			measure("rectangle of no height", drawn(24, 0));

			var moved:Bitmap = new Bitmap();
			moved.x = -10;
			moved.y = 3;
			moved.scaleX = 2;
			measure("bitmap placed", moved);

			var disposed:Bitmap = new Bitmap(new BitmapData(24, 24));
			disposed.bitmapData.dispose();
			measure("bitmap disposed", disposed);

			measure("bitmap of disposed data", new Bitmap(disposed.bitmapData));

			var emptied:Bitmap = new Bitmap(new BitmapData(24, 24));
			emptied.bitmapData = null;
			measure("bitmap emptied", emptied);

			var filled:Bitmap = new Bitmap();
			var holder:Sprite = holding(filled);
			trace("filled before", holder.width, holder.height);
			filled.bitmapData = new BitmapData(24, 24);
			trace("filled after", holder.width, holder.height);

			var empty:Bitmap = new Bitmap();
			empty.x = 50;
			empty.y = 8;
			holder = holding(empty);
			trace("hits the rectangle", empty.hitTestObject(holder.getChildAt(1)), holder.getChildAt(1).hitTestObject(empty));
			empty.x = 5;
			trace("beside the rectangle", empty.hitTestObject(holder.getChildAt(1)), holder.getChildAt(1).hitTestObject(empty));
		}

		private function measure(name:String, child:DisplayObject):void
		{
			var holder:Sprite = holding(child);
			trace(name, holder.width, holder.height, holder.getBounds(holder), holder.getRect(holder));

			if (child)
			{
				trace(name, "alone", child.width, child.height, child.getBounds(child));
				holder.removeChildAt(1);
				trace(name, "only", holder.width, holder.height, holder.getBounds(holder));
			}
		}

		private function holding(child:DisplayObject):Sprite
		{
			var holder:Sprite = new Sprite();

			if (child)
			{
				holder.addChild(child);
			}

			var beside:Shape = new Shape();
			beside.graphics.beginFill(0);
			beside.graphics.drawRect(0, 0, 100, 10);
			beside.x = 26;
			beside.y = 5;
			holder.addChild(beside);
			return holder;
		}

		private function inside(child:DisplayObject):Sprite
		{
			var sprite:Sprite = new Sprite();
			sprite.addChild(child);
			return sprite;
		}

		private function drawn(width:Number, height:Number):Shape
		{
			var shape:Shape = new Shape();
			shape.graphics.beginFill(0);
			shape.graphics.drawRect(0, 0, width, height);
			return shape;
		}
	}
}
