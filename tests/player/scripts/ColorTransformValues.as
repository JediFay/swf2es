package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.geom.ColorTransform;

	// What a display object keeps of the colour transform and alpha it is given.
	public class ColorTransformValues extends Sprite
	{
		public function ColorTransformValues()
		{
			var i:int;
			var child:Sprite = new Sprite();
			var multipliers:Array = [0.1, 0.4, 0.5, 0.999, 1.001, 1 / 256, 1 / 257, 255 / 256,
				-0.1, -0.4, -1 / 257, -1, 127.5, 127.999, 128, 200.3, 255.9, 256, 257.1, -128,
				-128.1, -200.3, -257.1, 40000.7, 8388607.9, 8388608, -8388608, -8388609, 1e10,
				-1e10, 1e300, NaN, Infinity, -Infinity];
			for (i = 0; i < multipliers.length; i++)
			{
				var m:Number = multipliers[i];
				child.transform.colorTransform = new ColorTransform(m, 1, 1, m);
				trace("multiplier", m, child.transform.colorTransform.redMultiplier,
					child.transform.colorTransform.alphaMultiplier, child.alpha);
				child.alpha = 1;
				child.alpha = m;
				trace("alpha", m, child.alpha, child.transform.colorTransform.alphaMultiplier);
			}

			var offsets:Array = [0.5, 45.9, -0.5, -45.9, 255, 300.7, -300.7, 32767.9, 32768, 40000.5,
				65536, -32768, -32768.5, -32769, -40000.5, 2147483647, 2147483648, -2147483648,
				-2147483649, 1e10, -1e10, NaN, Infinity, -Infinity];
			for (i = 0; i < offsets.length; i++)
			{
				var o:Number = offsets[i];
				child.transform.colorTransform = new ColorTransform(1, 1, 1, 1, o, 0, 0, o);
				trace("offset", o, child.transform.colorTransform.redOffset,
					child.transform.colorTransform.alphaOffset);
			}

			// A ColorTransform of its own keeps its values, and what it is set on does not change it.
			var own:ColorTransform = new ColorTransform(0.1, -0.4, 200.3, 0.4, 45.9, -45.9, 40000.5, 0.5);
			child.transform.colorTransform = own;
			trace("own", own);
			trace("read", child.transform.colorTransform);
			own.concat(new ColorTransform(0.3, 0.3, 0.3, 0.3, 1.5, 1.5, 1.5, 1.5));
			trace("own concat", own);
			var other:Sprite = new Sprite();
			other.transform = child.transform;
			trace("copied", other.transform.colorTransform);

			// A fade by steps: what each step cuts adds up.
			var fading:Sprite = new Sprite();
			var steps:int = 0;
			while (fading.alpha > 0 && steps < 1000)
			{
				fading.alpha -= 0.02;
				steps++;
			}
			trace("faded", steps, fading.alpha);

			addEventListener(Event.ADDED_TO_STAGE, concatenated);
		}

		private function concatenated(event:Event):void
		{
			var outer:Sprite = new Sprite();
			var middle:Sprite = new Sprite();
			var inner:Sprite = new Sprite();
			outer.addChild(middle);
			middle.addChild(inner);
			var sets:Array = [
				[new ColorTransform(0.1, 0.4, 0.7, 0.9, 45, 45, -45, 7),
					new ColorTransform(0.3, 0.9, 0.7, 0.9, 11, 13, -17, 3),
					new ColorTransform(0.9, 0.7, 0.3, 0.6, 5, -5, 9, -9)],
				[new ColorTransform(-0.1, -0.4, 100, 20, 45, -45, 300, 32000),
					new ColorTransform(0.3, -0.9, 3, 20, 11, 13, 300, 32000),
					new ColorTransform(-0.9, 0.7, -2, 2, 5, -5, 300, 1)],
				[new ColorTransform(0.5, 0.5, 0.5, 0.5, 1, -1, 3, -3),
					new ColorTransform(0.5, 0.5, 0.5, 0.5, 0, 0, 0, 0),
					new ColorTransform(1.5, 0.99, 127, 1 / 256, 0, 0, 0, 0)]
			];
			for each (var set:Array in sets)
			{
				inner.transform.colorTransform = set[0];
				middle.transform.colorTransform = set[1];
				outer.transform.colorTransform = set[2];
				// Off the stage, its own alone.
				trace("detached", inner.transform.concatenatedColorTransform);
				addChild(outer);
				trace("three", inner.transform.concatenatedColorTransform);
				trace("two", middle.transform.concatenatedColorTransform);
				transform.colorTransform = new ColorTransform(0.7, 0.7, 0.7, 0.7, 9, 9, 9, 9);
				trace("under the root", inner.transform.concatenatedColorTransform);
				transform.colorTransform = new ColorTransform();
				removeChild(outer);
			}
		}
	}
}
