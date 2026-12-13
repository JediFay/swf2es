package
{
	import flash.display.Sprite;
	import flash.events.EventDispatcher;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.GraphicElement;
	import flash.text.engine.GroupElement;
	import flash.text.engine.TextElement;

	public class TextElementTest extends Sprite
	{
		public function TextElementTest()
		{
			var format:ElementFormat = new ElementFormat();
			var mirror:EventDispatcher = new EventDispatcher();
			var e:TextElement = new TextElement("abc", format, mirror, "rotate90");
			trace("constructor", e.text, e.rawText, e.elementFormat === format, format.locked,
					e.eventMirror === mirror, e.textRotation);
			var other:TextElement = new TextElement(null, format);
			trace("shared", other.elementFormat === format, other.text === null);
			format = new ElementFormat();
			var group:GroupElement = new GroupElement(null, format, mirror, "rotate90");
			trace("group", group.elementFormat === format, format.locked, group.eventMirror === mirror, group.textRotation);
			format = new ElementFormat();
			var graphic:GraphicElement = new GraphicElement(null, 5, 6, format, mirror, "rotate180");
			trace("graphic", graphic.elementFormat === format, format.locked, graphic.eventMirror === mirror, graphic.textRotation);
			e.elementFormat = null;
			e.eventMirror = null;
			trace("clear", e.elementFormat, e.eventMirror, format.locked);
			format = new ElementFormat();
			e.elementFormat = format;
			trace("assign", e.elementFormat === format, format.locked);
			var target:* = e;
			try
			{
				target.eventMirror = {};
			}
			catch (error:Error)
			{
				trace("coercion", error.errorID, error.getStackTrace().split("\n").slice(1).join("\n"));
			}

			format = new ElementFormat();
			try
			{
				new TextElement("bad", format, null, "auto");
			}
			catch (error:Error)
			{
				trace("rotation", error.errorID, format.locked);
			}

			e.text = "a\r\nb\tc\u0000d\uFDEF";
			trace("control", e.text.length, e.rawText.length, e.rawText === e.text, e.text.charCodeAt(1),
					e.text.charCodeAt(2), e.text.charCodeAt(6), e.text.charCodeAt(8));

			replace(null, 0, 0, "x");
			replace(null, 0, 0, null);
			replace(null, 0, 0, "");
			replace("abc", 1, 2, null);
			replace("abc", 0, 3, "");
			replace("abc", 0, 3, null);
			replace("abc", 2, 1, "X");
			replace("abc", 3, 0, "");
			replace("abc", 3, 3, "!");
			replace("abc", -1, 1, null);
			replace("abc", 1, 4, "X");
			replace("abc", 4, 1, "X");
			replace("abc", 1, -1, "X");
			replace("a\uD83D\uDE00b", 1, 3, "X");
		}

		private function replace(text:String, start:int, end:int, value:String):void
		{
			var e:TextElement = new TextElement(text);
			try
			{
				e.replaceText(start, end, value);
			}
			catch (error:Error)
			{
				trace("error", error.name, error.errorID);
			}
			trace(start, end, e.text === null ? "(null)" : "[" + e.text + "]", e.text === e.rawText);
		}
	}
}
