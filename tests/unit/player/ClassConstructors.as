// Objects of the SWF's classes and of playerglobal's, made by `new` in
// place, through an untyped value, getDefinitionByName, Event.clone and
// AMF, for class-constructors.test.ts to compare; and a timeline's symbol
// of a class of its own.
package
{
	import flash.display.MovieClip;
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.net.registerClassAlias;
	import flash.utils.ByteArray;
	import flash.utils.getDefinitionByName;

	public class Main extends MovieClip
	{
		public static var made:Array = [];

		public function Main()
		{
			var untyped:* = Particle;
			var byName:Class = getDefinitionByName("Particle") as Class;
			made.push(new Particle(1), new untyped(2), new byName(3));

			var tick:Tick = new Tick("tick", 5);
			var plain:Event = new Event("plain");
			made.push(tick, tick.clone(), plain, plain.clone());

			var bag:Bag = new Bag();
			bag.extra = "own";
			made.push(bag, new (getDefinitionByName("Bag") as Class)());

			registerClassAlias("test.Particle", Particle);
			var bytes:ByteArray = new ByteArray();
			bytes.writeObject(new Particle(4));
			bytes.position = 0;
			made.push(bytes.readObject());

			var sprite:Holder = new Holder();
			made.push(sprite);

			var clip:Clip = getChildAt(0) as Clip;
			trace("particles", made[0].n, made[1].n, made[2].n, made[9].n, made[9] is Particle, made[0].x, made[0].y, made[0].label);
			trace("events", tick.power, Tick(made[4]).power, made[4].type, made[4].eventPhase, plain.eventPhase, made[5].type);
			trace("bags", bag.extra, made[8].extra, bag.size, made[8].size);
			trace("display", clip.hp, clip.made, sprite.kept, sprite.numChildren);
		}
	}

	public class Particle
	{
		public var x:Number = 1.5;
		public var y:Number;
		public var n:int;
		public var label:String = "p";

		public function Particle(n:int = 0)
		{
			this.n = n;
		}
	}

	public class Tick extends Event
	{
		public var power:int;
		public var note:String = "note";

		public function Tick(type:String, power:int)
		{
			super(type);
			this.power = power;
		}

		override public function clone():Event
		{
			return new Tick(type, power);
		}
	}

	public dynamic class Bag
	{
		public var size:int = 2;
	}

	public class Clip extends MovieClip
	{
		public var hp:int = 3;
		public var made:Boolean;

		public function Clip()
		{
			made = true;
		}
	}

	public class Holder extends Sprite
	{
		public var kept:String = "kept";
	}
}
