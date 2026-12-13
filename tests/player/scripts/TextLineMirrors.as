package
{
	import flash.display.Sprite;
	import flash.events.Event;
	import flash.events.EventDispatcher;
	import flash.events.MouseEvent;
	import flash.geom.Rectangle;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextBlock;
	import flash.text.engine.TextElement;
	import flash.text.engine.TextLine;
	import flash.text.engine.TextLineMirrorRegion;

	public class TextLineMirrors extends Sprite
	{
		private var format:ElementFormat = new ElementFormat();
		private var mirror:EventDispatcher = new EventDispatcher();
		private var other:EventDispatcher = new EventDispatcher();

		public function TextLineMirrors()
		{
			var line:TextLine = new TextBlock(new TextElement("abc", format)).createTextLine();
			trace("none", line.mirrorRegions);
			try
			{
				trace(line.getMirrorRegion(mirror));
			}
			catch (empty:Error)
			{
				trace("empty", empty.errorID);
			}

			try
			{
				trace("null", line.getMirrorRegion(null));
			}
			catch (error:Error)
			{
				trace("null", error.errorID);
			}

			var first:TextElement = new TextElement("a", format, mirror);
			var last:TextElement = new TextElement("bc", format, mirror);
			var group:GroupElement = new GroupElement(new <ContentElement>[first, last], null, other);
			line = new TextBlock(group).createTextLine();
			var regions:Vector.<TextLineMirrorRegion> = line.mirrorRegions;
			trace("regions", regions.length, regions.fixed, regions === line.mirrorRegions,
					line.getMirrorRegion(null), line.getMirrorRegion(new EventDispatcher()));
			for each (var r:TextLineMirrorRegion in regions)
			{
				trace(r.element === first, r.element === last, r.element === group,
						r.mirror === mirror, r.textLine === line, r === line.getMirrorRegion(r.mirror),
						r.previousRegion, r.nextRegion);
			}

			trace("group", regions[0].nextRegion === regions[2], regions[2].previousRegion === regions[0]);
			var bounds:Rectangle = line.getAtomBounds(0);
			r = line.getMirrorRegion(mirror);
			trace("bounds", r.bounds === r.bounds, r.bounds.equals(bounds));
			first.eventMirror = other;
			trace("changed", line.validity, r.mirror === mirror, r.element === first,
					r === line.getMirrorRegion(mirror));
			regions[0] = null;
			try
			{
				trace(line.getMirrorRegion(mirror));
			}
			catch (hole:Error)
			{
				trace("hole", hole.errorID);
			}

			regions.length = 0;
			trace("cleared", line.mirrorRegions.length, line.getMirrorRegion(mirror));
			var graphic:GraphicElement = new GraphicElement(new Sprite(), 24, 30, format, mirror);
			line = new TextBlock(graphic).createTextLine();
			trace("graphic", line.getMirrorRegion(mirror).bounds);
			trace("spaces", new TextBlock(new TextElement("  ", format, other)).createTextLine().mirrorRegions);
			links();
			reuse();
			events();
			broadcasts();
		}

		private function reuse():void
		{
			var text:TextElement = new TextElement("hi", format, mirror);
			var group:GroupElement = new GroupElement(new <ContentElement>[text]);
			var block:TextBlock = new TextBlock(group);
			var shared:TextBlock = new TextBlock(group);
			var line:TextLine = block.createTextLine(null, 1, 0, true);
			trace("shared", text.textBlock === shared);
			var child:Sprite = new Sprite();
			child.addEventListener(Event.REMOVED, function(event:Event):void
			{
				trace("removed", line.mirrorRegions, line.validity, block.textLineCreationResult);
				text.eventMirror = null;
				group.eventMirror = group.eventMirror ? null : other;
			});
			line.addChild(child);
			block.recreateTextLine(line);
			trace("replaced", line.mirrorRegions, line.getMirrorRegion(other) != null);
			line.addChild(child);
			block.recreateTextLine(line);
			trace("removed all", line.mirrorRegions);

			shared.createTextLine();
			text.eventMirror = mirror;
			trace("late", shared.createTextLine().mirrorRegions);
			shared.releaseLineCreationData();
			trace("refreshed", shared.createTextLine().mirrorRegions);
		}

		private function broadcasts():void
		{
			var dispatcher:EventDispatcher = new EventDispatcher();
			try
			{
				trace("untouched", dispatcher.hasEventListener(null));
			}
			catch (error:Error)
			{
				trace("untouched", error.errorID);
			}

			dispatcher.addEventListener(Event.ENTER_FRAME, function(event:Event):void
			{
				trace("frame mirror", event.target === alone, event.target === both);
			});
			var block:TextBlock = new TextBlock(new TextElement("a\nb", format, dispatcher));
			var alone:TextLine = block.createTextLine();
			var both:TextLine = block.createTextLine(alone);
			addChild(alone);
			addChild(both);
			both.addEventListener(Event.ENTER_FRAME, function(event:Event):void
			{
				trace("frame line");
			});
			trace("frame listeners", alone.hasEventListener(Event.ENTER_FRAME),
					both.hasEventListener(Event.ENTER_FRAME));
		}

		private function links():void
		{
			var text:TextElement = new TextElement("abc\ndef\nxyz", format, mirror);
			var block:TextBlock = new TextBlock(text);
			var first:TextLine = block.createTextLine();
			var a:TextLineMirrorRegion = first.getMirrorRegion(mirror);
			var second:TextLine = block.createTextLine(first);
			var b:TextLineMirrorRegion = second.getMirrorRegion(mirror);
			var third:TextLine = block.createTextLine(second);
			var c:TextLineMirrorRegion = third.getMirrorRegion(mirror);
			trace("trim", a.bounds.width == first.textWidth);
			trace("links", a.nextRegion === b, b.previousRegion === a, b.nextRegion === c,
					c.previousRegion === b, a.previousRegion, c.nextRegion);
			block.releaseLines(second, second);
			trace("released", a.nextRegion === b, b.previousRegion === a,
					b.nextRegion === c, c.previousRegion === b, b.mirror === mirror);
			try
			{
				trace(b.element);
			}
			catch (error:Error)
			{
				trace(error.errorID);
			}

			block.recreateTextLine(second, first);
			trace("again", b === second.getMirrorRegion(mirror), b.textLine === second,
					a.nextRegion === second.getMirrorRegion(mirror), c.previousRegion === b);

			block = new TextBlock(new TextElement("a\n\nb", format, mirror));
			first = block.createTextLine();
			second = block.createTextLine(first);
			third = block.createTextLine(second);
			a = first.getMirrorRegion(mirror);
			c = third.getMirrorRegion(mirror);
			trace("blank", second.mirrorRegions, a.nextRegion === c, c.previousRegion === a);
		}

		private function events():void
		{
			var first:TextElement = new TextElement("a", format, mirror);
			var last:TextElement = new TextElement("b", format, other);
			var block:TextBlock = new TextBlock(new GroupElement(new <ContentElement>[first, last]));
			var line:TextLine = block.createTextLine();
			var sent:Event;
			function listen(dispatcher:EventDispatcher, name:String):void
			{
				function log(event:Event):void
				{
					trace(name, event.type, event.target === line, event.currentTarget === line,
							event.eventPhase, event === sent, event.bubbles,
							event is MouseEvent && MouseEvent(event).relatedObject === line);
				}

				dispatcher.addEventListener(Event.ADDED, log);
				dispatcher.addEventListener("test", log);
				dispatcher.addEventListener(MouseEvent.CLICK, log);
				dispatcher.addEventListener(MouseEvent.MOUSE_OVER, log);
				dispatcher.addEventListener(MouseEvent.MOUSE_OUT, log);
				dispatcher.addEventListener(MouseEvent.MOUSE_MOVE, log);
			}

			listen(mirror, "first");
			listen(other, "last");
			trace("listens", line.hasEventListener("test"), line.willTrigger("test"));
			addChild(line);
			sent = new Event("test", true);
			line.dispatchEvent(sent);
			sent = new MouseEvent(MouseEvent.CLICK, true, false, line.getAtomCenter(1), -1);
			line.dispatchEvent(sent);
			sent = new MouseEvent(MouseEvent.CLICK, true, false, 500, -1);
			line.dispatchEvent(sent);
			for each (var x:Number in [line.getAtomCenter(0), line.getAtomCenter(1), 500])
			{
				sent = new MouseEvent(MouseEvent.MOUSE_MOVE, true, false, x, -1);
				line.dispatchEvent(sent);
			}

			var child:Sprite = new Sprite();
			child.x = line.getAtomCenter(1);
			line.addChild(child);
			sent = new MouseEvent(MouseEvent.CLICK, true, false, 0, -1);
			child.dispatchEvent(sent);
			var box:Rectangle = line.getMirrorRegion(mirror).bounds;
			box.x = 100;
			sent = new MouseEvent(MouseEvent.CLICK, true, false, 101, -1);
			line.dispatchEvent(sent);
			line.addEventListener("test", function(event:Event):void
			{
				event.stopPropagation();
			});
			sent = new Event("test", true);
			line.dispatchEvent(sent);
			first.text = "edited";
			sent = new MouseEvent(MouseEvent.CLICK, true, false, 101, -1);
			line.dispatchEvent(sent);
		}
	}
}
