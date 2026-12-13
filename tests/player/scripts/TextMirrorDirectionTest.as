package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.EventDispatcher;
	import flash.events.MouseEvent;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;
	import flash.text.engine.TextLineMirrorRegion;

	public class TextMirrorDirectionTest extends Sprite
	{
		private var names:String = "RBG*";
		private var mirrors:Array = [];
		private var clicks:String;

		public function TextMirrorDirectionTest()
		{
			for (var i:int = 0; i < names.length; i++)
			{
				listen(names.charAt(i));
			}

			for each (var level:int in [0, 1])
			{
				show(level, "a\u05d0", "\u05d1b", false);
				show(level, "a\u05d0", "\u05d1b", true);
				show(level, "\u05d0a", "b\u05d1", false);
				show(level, "\u05d0\u05d1", "xyz", true);
				show(level, "x", "\u05d0  ", false);
				for each (var suffix:String in ["  ", "\t", " \t", "\t ", " \n", "\u3000"])
				{
					var block:TextBlock = new TextBlock(new TextElement("a\u05d0b" + suffix, new ElementFormat(), mirrors[0]));
					block.bidiLevel = level;
					var line:TextLine = block.createTextLine();
					var region:TextLineMirrorRegion = line.mirrorRegions[0];
					clicks = "";
					line.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false, 1, -1));
					line.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false, 46, -1));
					trace(level, region.bounds.x, Math.abs(region.bounds.right - line.textWidth) < 0.01,
							line.textWidth == 48, line.getAtomCenter(0) < 0, clicks);
				}
			}
		}

		private function listen(name:String):void
		{
			var mirror:EventDispatcher = new EventDispatcher();
			mirror.addEventListener(MouseEvent.CLICK, function(event:MouseEvent):void
			{
				clicks += name;
			});
			mirrors.push(mirror);
		}

		private function show(level:int, red:String, blue:String, graphic:Boolean):void
		{
			var reds:ElementFormat = new ElementFormat(null, 32, 0xFF0000);
			var blues:ElementFormat = new ElementFormat(null, 32, 0x0000FF);
			var first:TextElement = new TextElement(red, reds, mirrors[0]);
			var last:TextElement = new TextElement(blue, blues, mirrors[1]);
			var children:Vector.<ContentElement> = new <ContentElement>[first];
			var icon:Sprite = new Sprite();
			if (graphic)
			{
				children.push(new GraphicElement(icon, 40, 40, reds, mirrors[2]));
			}
			children.push(last);
			var block:TextBlock = new TextBlock(new GroupElement(children, null, mirrors[3]));
			block.bidiLevel = level;
			var line:TextLine = block.createTextLine();
			trace(level, red, blue, graphic);
			check(line, icon);

			if (graphic)
			{
				icon.parent.addEventListener(Event.REMOVED, function(event:Event):void
				{
					first.eventMirror = mirrors[1];
					last.eventMirror = null;
				});
				block.recreateTextLine(line);
				check(line, icon);
			}
		}

		private function check(line:TextLine, icon:Sprite):void
		{
			var regions:Vector.<TextLineMirrorRegion> = line.mirrorRegions;
			var parts:Array = [];
			var hits:Array = [];
			// Each region names its mirror and next link. A caret marks a
			// rectangle that reaches the top of the inline graphic.
			for each (var region:TextLineMirrorRegion in regions)
			{
				parts.push(names.charAt(mirrors.indexOf(region.mirror)) + regions.indexOf(region.nextRegion)
						+ (region.bounds.y <= -35 ? "^" : ""));
			}

			// Per visual atom, list covering regions, mouse recipients and
			// whether getAtomGraphic returns the icon (!).
			for (var i:int = 0; i < line.atomCount; i++)
			{
				var x:Number = line.getAtomCenter(i);
				var found:Array = [];
				for (var j:int = 0; j < regions.length; j++)
				{
					if (regions[j].bounds.contains(x, -1))
					{
						found.push(j);
					}
				}
				clicks = "";
				line.dispatchEvent(new MouseEvent(MouseEvent.CLICK, true, false, x, -1));
				hits.push(found.join("+") + ":" + clicks + (line.getAtomGraphic(i) === icon ? "!" : ""));
			}
			trace(parts, hits);
		}
	}
}
