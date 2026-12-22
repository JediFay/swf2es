package
{
	import flash.display.MovieClip;

	public class Bound extends MovieClip
	{
		public var runs:int = 0;

		public function Bound()
		{
			addFrameScript(0, function():void
				{
					runs++;
				}, 1, function():void
				{
					runs++;
				});
		}
	}
}

package
{
	import flash.display.Shape;
	import flash.display.Sprite;
	import flash.events.Event;

	// Empty sprites taken off the list at once, which are given a clip later: in it or in its
	// child, before their time is up or after, listening for a frame's events meanwhile or not.
	public class Main extends Sprite
	{
		public var bound:Bound;
		private var _early:Sprite = taken();
		private var _nested:Sprite = taken();
		private var _late:Sprite = taken();
		private var _listening:Sprite = taken();
		private var _childListening:Sprite = taken();
		private var _again:Sprite = taken();
		private var _clips:Array = [];
		private var _frame:int = 0;

		public function Main()
		{
			addEventListener(Event.ENTER_FRAME, onFrame);
		}

		private function taken():Sprite
		{
			var s:Sprite = new Sprite();
			s.addChild(new Sprite());
			s.addChild(new Shape());
			addChild(s);
			removeChild(s);
			return s;
		}

		private function give(name:String, parent:Sprite):void
		{
			var clip:Bound = new Bound();
			clip.name = name;
			parent.addChild(clip);
			_clips.push(clip);
		}

		private function onFrame(event:Event):void
		{
			_frame++;
			switch (_frame)
			{
				case 10:
					give("early", _early);
					give("nested", _nested.getChildAt(0) as Sprite);
					_listening.addEventListener(Event.EXIT_FRAME, idle);
					_childListening.getChildAt(1).addEventListener(Event.EXIT_FRAME, idle);
					break;
				case 100:
					addChild(_again);
					removeChild(_again);
					break;
				case 150:
					give("late", _late);
					give("listening", _listening);
					give("childListening", _childListening);
					give("again", _again);
					break;
				case 300:
					for each (var clip:Bound in _clips)
					{
						trace(clip.name + " " + clip.runs);
					}
			}
		}

		private function idle(event:Event):void
		{
		}
	}
}
