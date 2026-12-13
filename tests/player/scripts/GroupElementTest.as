package
{
	import flash.display.Sprite;
	import flash.events.EventDispatcher;
	import flash.text.engine.ContentElement;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextElement;

	public class GroupElementTest extends Sprite
	{
		public function GroupElementTest()
		{
			var graphic:GraphicElement = new GraphicElement();
			trace("graphic", graphic.graphic, graphic.elementWidth, graphic.elementHeight, graphic.text === "",
					graphic.rawText.charCodeAt(0) == ContentElement.GRAPHIC_ELEMENT);
			graphic.graphic = this;
			graphic.elementWidth = -2.5;
			graphic.elementHeight = NaN;
			trace("size", graphic.graphic === this, graphic.elementWidth, graphic.elementHeight);

			var format:ElementFormat = new ElementFormat();
			var t:TextElement = new TextElement("abc", format, new EventDispatcher(), "rotate90");
			t.userData = 7;
			var u:TextElement = new TextElement("de");
			var v:Vector.<ContentElement> = new <ContentElement>[t, u, graphic];
			var g:GroupElement = new GroupElement(v);
			v.length = 0;
			trace("group", g.text, g.rawText.length, g.rawText.charCodeAt(5), g.elementCount, u.groupElement === g);
			trace("index", g.getElementIndex(u), g.getElementIndex(null), g.getElementIndex(new TextElement()));
			trace("char", g.getElementAtCharIndex(0) === t, g.getElementAtCharIndex(4) === u,
					g.getElementAtCharIndex(5) === graphic);

			var right:TextElement = g.splitTextElement(0, 1);
			var left:TextElement = g.getElementAt(0) as TextElement;
			trace("split", right === t, left.text, t.text, left.elementFormat === format, left.eventMirror,
					left.textRotation, left.userData, t.userData, g.text);
			var h:GroupElement = g.groupElements(0, 2);
			trace("nested", h.elementCount, h.text, h.groupElement === g, g.getElementAtCharIndex(1) === h,
					g.getElementIndex(t), t.groupElement === h);
			t.text = "NEW";
			trace("set", g.text, h.text, g.rawText.length);
			t.replaceText(0, 3, "xy");
			trace("edit", g.text, h.text, g.getElementAtCharIndex(3) === u);
			g.ungroupElements(0);
			trace("ungroup", g.elementCount, h.groupElement, h.elementCount, h.text, t.groupElement === g);
			t.text = "b";
			trace("shared", g.text, h.text);
			var merged:TextElement = g.mergeTextElements(0, 2);
			trace("merged", merged === left, merged.text, merged.elementFormat === format, t.groupElement,
					t.text, g.elementCount, g.text);
			var removed:Vector.<ContentElement> = g.replaceElements(0, 2, new <ContentElement>[t]);
			trace("replace", removed.fixed, removed.length, removed[0] === merged, removed[1] === u,
					u.groupElement, t.groupElement === g, g.text);
			removed.length = 0;
			trace("unchanged", g.elementCount, g.text);
			trace("noop", g.replaceElements(50, 50, null), g.replaceElements(0, 0, v));
			trace("insert", g.replaceElements(0, 0, new <ContentElement>[u]).length, g.text);
			g.setElements(v);
			trace("empty vector", g.elementCount, g.text);
			g.setElements(null);
			trace("clear", g.elementCount, g.text === null, g.rawText === null, t.groupElement === g);

			var a:TextElement = new TextElement("ab");
			var b:TextElement = new TextElement("cd");
			graphic = new GraphicElement();
			g = new GroupElement(new <ContentElement>[a, graphic]);
			check(function():void { g.getElementAt(-1); });
			check(function():void { g.getElementAtCharIndex(3); });
			check(function():void { g.splitTextElement(1, 0); });
			check(function():void { g.splitTextElement(0, 2); });
			check(function():void { g.mergeTextElements(0, 2); });
			check(function():void { g.ungroupElements(0); });
			check(function():void { g.setElements(new <ContentElement>[null]); });
			check(function():void { g.setElements(new <ContentElement>[b, b]); });
			check(function():void { g.replaceElements(0, 1, new <ContentElement>[a]); });
			check(function():void { g.replaceElements(0, 4, null); });
			trace("after errors", g.text, g.elementCount, a.groupElement === g, b.groupElement);

			g.replaceElements(0, 2, null);
			trace("removed all", g.text === "", g.rawText === "", a.groupElement, graphic.groupElement);

			a = new TextElement("aa");
			b = new TextElement("bb");
			h = new GroupElement(new <ContentElement>[a, b]);
			g = new GroupElement(new <ContentElement>[h]);
			g.ungroupElements(0);
			trace("before", g.text, g.rawText, h.text);
			h.splitTextElement(0, 1);
			trace("split view", g.text, g.rawText, h.text);
			h.replaceElements(1, 2, null);
			trace("removed from view", a.groupElement, g.text, h.text);
			a.text = "A";
			trace("after", g.text, h.text);

			var target:* = g;
			try
			{
				target.setElements(new <TextElement>[a]);
				trace("subtype", g.elementCount, g.text);
				target.setElements(new <Object>[b]);
			}
			catch (error:Error)
			{
				trace("coercion", error.errorID, error.getStackTrace().split("\n")[1]);
			}
		}

		private function check(f:Function):void
		{
			try
			{
				f();
				trace("ok");
			}
			catch (error:Error)
			{
				trace(error.name, error.errorID);
			}
		}
	}
}
