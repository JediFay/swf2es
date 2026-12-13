// The same display objects added and removed again and again in one frame,
// as a game's pooled bullets and particles are, while others made fresh come
// and go: 300 kept Sprites added to a layer and removed (readd), beside 300
// Sprites made, added and removed (fresh), which are left off the list for
// the rest of the frame. The four pairs run in one frame, so the later ones
// run beside every Sprite the earlier ones left off; each should take as
// long as the first. Times and traces as Display.as does.
package
{
	import flash.display.Sprite;

	public class Main extends Sprite
	{
		public function Main()
		{
			var layer:Sprite = new Sprite();
			addChild(layer);
			for (var k:int = 1; k <= 4; k++)
			{
				bench("fresh" + k, 600, function():String
					{
						return fresh(layer);
					});
				bench("readd" + k, 600, function():String
					{
						return readd(layer);
					});
			}
			trace("players: done");
		}
	}
}

import flash.display.DisplayObject;
import flash.display.Sprite;

const COUNT:int = 300;

function bench(name:String, rounds:int, f:Function):void
{
	trace(name + " " + f());
	for (var w:int = 0; w < rounds / 10; w++)
	{
		f();
	}

	var started:Number = new Date().time;
	for (var r:int = 0; r < rounds; r++)
	{
		f();
	}
	trace("time: " + name + " " + (new Date().time - started));
}

var made:Vector.<DisplayObject> = new Vector.<DisplayObject>(COUNT);

function fresh(layer:Sprite):String
{
	var s:Number = 0;
	for (var i:int = 0; i < COUNT; i++)
	{
		var c:Sprite = new Sprite();
		c.x = i % 100;
		c.y = i >> 2;
		layer.addChild(c);
		made[i] = c;
		s += layer.numChildren;
	}

	for (var j:int = 0; j < COUNT; j++)
	{
		var b:DisplayObject = made[j];
		s += b.x + b.y;
		layer.removeChild(b);
	}
	return s + " " + layer.numChildren;
}

var kept:Vector.<Sprite> = new Vector.<Sprite>();
for (var at:int = 0; at < COUNT; at++)
{
	var keep:Sprite = new Sprite();
	keep.x = at % 100;
	kept.push(keep);
}

function readd(layer:Sprite):String
{
	var s:Number = 0;
	for (var i:int = 0; i < COUNT; i++)
	{
		layer.addChild(kept[i]);
		s += layer.numChildren;
	}

	for (var j:int = COUNT - 1; j >= 0; j--)
	{
		s += kept[j].x;
		layer.removeChild(kept[j]);
	}
	return s + " " + layer.numChildren;
}
