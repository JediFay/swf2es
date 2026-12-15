package
{
	import flash.display.Sprite;
	import flash.events.GestureEvent;
	import flash.events.MouseEvent;
	import flash.events.PressAndTapGestureEvent;
	import flash.events.TransformGestureEvent;
	import flash.ui.Multitouch;

	public class GestureMain extends Sprite
	{
		public function GestureMain()
		{
			var box:Sprite = new Sprite();
			box.name = "box";
			box.x = box.y = 10;
			box.scaleX = box.scaleY = 2;
			box.graphics.beginFill(0);
			box.graphics.drawRect(0, 0, 30, 30);
			addChild(box);

			var types:Vector.<String> = Multitouch.supportedGestures;
			trace(Multitouch.supportsGestureEvents, types);
			if (types)
			{
				types.length = 0;
				for each (var type:String in Multitouch.supportedGestures)
				{
					stage.addEventListener(type, heard);
				}
			}
		}

		private function heard(e:GestureEvent):void
		{
			var line:String = e.type + " " + e.phase + " " + e.target.name + " " + e.localX + "," + e.localY + " " + e.stageX + "," + e.stageY;
			if (e is TransformGestureEvent)
			{
				var t:TransformGestureEvent = TransformGestureEvent(e);
				line += " " + t.offsetX + "," + t.offsetY + " " + t.scaleX + "," + t.scaleY + " " + t.rotation;
			}
			if (e is PressAndTapGestureEvent)
			{
				var p:PressAndTapGestureEvent = PressAndTapGestureEvent(e);
				line += " " + p.tapLocalX + "," + p.tapLocalY + " " + p.tapStageX + "," + p.tapStageY;
			}
			if (e.ctrlKey || e.shiftKey || e.altKey || e.cancelable)
			{
				line += " " + e.ctrlKey + "," + e.shiftKey + "," + e.altKey + "," + e.cancelable;
			}
			trace(line);
			if (e.ctrlKey)
			{
				Multitouch.inputMode = "touchPoint";
				stage.addEventListener("mouseUp", mouse);
				stage.addEventListener("click", mouse);
			}
		}

		private function mouse(e:MouseEvent):void
		{
			trace(e.type, e.stageX, e.stageY);
		}
	}
}
