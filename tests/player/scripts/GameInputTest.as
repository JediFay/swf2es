package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.GameInputEvent;
	import flash.text.TextField;
	import flash.text.TextFormat;
	import flash.ui.GameInput;
	import flash.ui.GameInputControl;
	import flash.ui.GameInputDevice;
	import flash.utils.ByteArray;

	public class GameInputTest extends Sprite
	{
		private var input:GameInput = new GameInput();
		private var device:GameInputDevice;
		private var header:TextField;
		private var sub:TextField;
		private var status:TextField;
		private var labels:Array = [];
		private var changes:int;
		private var samples:int;
		private var last:String = "—";
		private var bytes:ByteArray = new ByteArray();

		public function GameInputTest()
		{
			header = label(26, 18, 900, 23, 0xffffff);
			sub = label(26, 60, 900, 16, 0xacc4e4);
			status = label(26, 593, 900, 16, 0x53e6bd);
			input.addEventListener("deviceAdded", added);
			input.addEventListener("deviceRemoved", removed);
			addEventListener("enterFrame", update);
			empty();
			if (GameInput.numDevices)
			{
				attach(GameInput.getDeviceAt(0));
			}
		}

		private function label(x:int, y:int, w:int, size:int, color:uint):TextField
		{
			var t:TextField = new TextField();
			t.defaultTextFormat = new TextFormat("_typewriter", size, color);
			t.x = x;
			t.y = y;
			t.width = w;
			t.height = size + 12;
			t.selectable = false;
			addChild(t);
			return t;
		}

		private function background():void
		{
			graphics.clear();
			graphics.beginFill(0x121d31);
			graphics.drawRect(0, 0, 940, 640);
			graphics.endFill();
		}

		private function empty():void
		{
			background();
			header.text = "Waiting for a controller";
			sub.text = "Click here, then press a face button or move a stick.";
			status.text = "GameInput supported   " + GameInput.isSupported + "       Devices   " + GameInput.numDevices;
		}

		private function added(e:GameInputEvent):void
		{
			if (!device)
			{
				attach(e.device);
			}
		}

		private function removed(e:GameInputEvent):void
		{
			if (e.device !== device)
			{
				return;
			}
			for each (var t:TextField in labels)
			{
				removeChild(t);
			}
			labels = [];
			device = null;
			empty();
			if (GameInput.numDevices)
			{
				attach(GameInput.getDeviceAt(0));
			}
		}

		private function attach(d:GameInputDevice):void
		{
			device = d;
			d.enabled = true;
			changes = 0;
			samples = 0;
			last = "—";
			header.text = d.name;
			var ids:Vector.<String> = new Vector.<String>();
			for (var i:int = 0; i < d.numControls && i < 32; i++)
			{
				var c:GameInputControl = d.getControlAt(i);
				ids.push(c.id);
				c.addEventListener("change", changed);
				labels.push(label(26 + int(i / 16) * 454, 106 + (i % 16) * 29, 211, 16, 0xe3edff));
			}
			if (ids.length)
			{
				d.sampleInterval = 10;
				d.startCachingSamples(80, ids);
			}
			sub.text = "ActionScript    " + labels.length + " of " + d.numControls + " controls      "
					+ d.sampleInterval + " ms interval      enabled   " + d.enabled;
		}

		private function changed(e:Event):void
		{
			changes++;
			last = e.target.id;
		}

		private function update(e:Event):void
		{
			if (!device)
			{
				return;
			}
			background();
			samples += device.getCachedSamples(bytes);
			for (var i:int = 0; i < labels.length; i++)
			{
				var c:GameInputControl = device.getControlAt(i);
				var x:Number = 242 + int(i / 16) * 454;
				var y:Number = 113 + (i % 16) * 29;
				var val:Number = c.value;
				var axis:Boolean = c.minValue < 0;
				var t:TextField = labels[i];
				var txt:String = c.id + "        ".substr(0, 12 - c.id.length)
						+ (val >= 0 ? " " : "") + val.toFixed(3);
				if (t.text != txt)
				{
					t.text = txt;
				}
				graphics.beginFill(0x30435f);
				graphics.drawRect(x, y, 198, 10);
				graphics.endFill();
				if (axis)
				{
					x += 99;
					graphics.beginFill(0x738aab);
					graphics.drawRect(x, y - 2, 1, 14);
					graphics.endFill();
				}
				graphics.beginFill(axis ? 0x67a6ff : 0x53e6bd);
				var dx:Number = val * (axis ? 99 : 198);
				graphics.drawRect(Math.min(x, x + dx), y, Math.abs(dx), 10);
				graphics.endFill();
			}
			status.text = "Changes   " + changes + "      Last   " + last + "      Cached samples   " + samples;
		}
	}
}
