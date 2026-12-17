package
{
	import flash.display.Sprite;
	import flash.events.DataEvent;
	import flash.events.Event;

	public class ScriptDispatch extends Sprite
	{
		public var button:Sprite = new Sprite();
		public var explicitDispatcher:ExplicitDispatcher = new ExplicitDispatcher();
		public var clicks:int = 0;
		private var retry:Boolean = true;

		public function ScriptDispatch()
		{
			button.graphics.beginFill(0x336699);
			button.graphics.drawRect(0, 0, 48, 32);
			button.graphics.endFill();
			addChild(button);
			button.addEventListener("click", clicked);
		}

		private function clicked(event:Event):void
		{
			clicks++;
		}

		public function send():Boolean
		{
			return button.dispatchEvent(new DataEvent("custom", true, true, "from AS3"));
		}

		override public function addEventListener(type:String, listener:Function, useCapture:Boolean = false, priority:int = 0, useWeakReference:Boolean = false):void
		{
			super.addEventListener(type, listener, useCapture, priority, useWeakReference);
			if (type == "failed")
			{
				throw new Error("failed after add");
			}
			if (type == "immediate")
			{
				listener({});
				listener(new Event(type));
			}
		}

		override public function removeEventListener(type:String, listener:Function, useCapture:Boolean = false):void
		{
			if (type == "enterFrame" && retry)
			{
				retry = false;
				throw new Error("failed before remove");
			}

			var registered:Boolean = hasEventListener(type);
			super.removeEventListener(type, listener, useCapture);
			if (registered && (type == "failed" || type == "immediate"))
			{
				listener(new Event(type));
				throw new Error("failed after remove");
			}
		}
	}
}

import flash.events.Event;
import flash.events.EventDispatcher;
import flash.events.IEventDispatcher;

class ExplicitDispatcher implements IEventDispatcher
{
	private namespace api = "flash.events:IEventDispatcher";
	private var events:EventDispatcher = new EventDispatcher(this);

	public function addEventListener(type:String, listener:Function, useCapture:Boolean = false, priority:int = 0, useWeakReference:Boolean = false):void
	{
		throw new Error("public add");
	}

	public function removeEventListener(type:String, listener:Function, useCapture:Boolean = false):void
	{
		throw new Error("public remove");
	}

	api function addEventListener(type:String, listener:Function, useCapture:Boolean = false, priority:int = 0, useWeakReference:Boolean = false):void
	{
		events.addEventListener(type, listener, useCapture, priority, useWeakReference);
	}

	api function removeEventListener(type:String, listener:Function, useCapture:Boolean = false):void
	{
		events.removeEventListener(type, listener, useCapture);
	}

	public function dispatchEvent(event:Event):Boolean
	{
		return events.dispatchEvent(event);
	}

	public function hasEventListener(type:String):Boolean
	{
		return events.hasEventListener(type);
	}

	public function willTrigger(type:String):Boolean
	{
		return events.willTrigger(type);
	}
}
