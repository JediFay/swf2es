// What LeakVectors loads: a class that names Vectors of a class of its own,
// of one of those and of a class of the player's.
package
{
	import flash.display.MovieClip;
	import flash.display.Sprite;

	public class LeakVectorsChild extends Sprite
	{
		private var _own:Vector.<LeakVectorsPart> = new Vector.<LeakVectorsPart>();
		private var _nested:Vector.<Vector.<LeakVectorsPart>> = new Vector.<Vector.<LeakVectorsPart>>();
		private var _clips:Vector.<MovieClip> = new Vector.<MovieClip>();

		public function LeakVectorsChild()
		{
			_own.push(new LeakVectorsPart());
			_nested.push(_own);
			_clips.push(new MovieClip());
			trace("child " + (_nested is Vector.<Vector.<LeakVectorsPart>>) + " " + _own.length);
		}
	}
}

class LeakVectorsPart
{
}
