package
{
	import flash.display.Sprite;
	import flash.text.engine.ElementFormat;
	import flash.text.engine.FontDescription;

	public class ElementFormatTest extends Sprite
	{
		public function ElementFormatTest()
		{
			var a:ElementFormat = new ElementFormat();
			var b:ElementFormat = new ElementFormat();
			trace("defaults", a.fontDescription.fontName, a.fontDescription.locked,
					a.fontDescription === b.fontDescription, a.fontDescription === a.fontDescription);

			var font:FontDescription = new FontDescription("_sans");
			var format:ElementFormat = new ElementFormat(font, 15, 0xabcdef, 1.5, "rotate90", "ascent",
					"descent", -2, "off", 3, 4, "fi", "any", "lining", "tabular", "none", "title");
			trace("constructor", format.fontDescription === font, font.locked, format.locked);
			format.locked = true;
			trace("lock", format.locked, font.locked);

			var copy:ElementFormat = format.clone();
			trace("clone", copy.locked, copy.fontDescription === font, copy.fontDescription.locked,
					copy.fontSize, copy.color, copy.alpha, copy.textRotation, copy.dominantBaseline,
					copy.alignmentBaseline, copy.baselineShift, copy.kerning, copy.trackingRight,
					copy.trackingLeft, copy.locale, copy.breakOpportunity, copy.digitCase,
					copy.digitWidth, copy.ligatureLevel, copy.typographicCase);
			copy.fontSize = 21;
			trace("independent", format.fontSize, copy.fontSize);

			for each (var key:String in ["fontSize", "color", "kerning", "fontDescription", "locked"])
			{
				try
				{
					format[key] = null;
				}
				catch (e:Error)
				{
					trace(key, e.name, e.errorID);
				}
			}

			a.fontDescription = font;
			trace("setter", a.fontDescription === font, font.locked);

			a.fontSize = a.alpha = a.trackingLeft = a.trackingRight = a.baselineShift = -0.0;
			trace("zero", 1 / a.fontSize, 1 / a.alpha, 1 / a.trackingLeft, 1 / a.trackingRight, 1 / a.baselineShift);

			for each (var target:* in [a, format])
			{
				try
				{
					target["fontDescription"] = {};
				}
				catch (error:Error)
				{
					trace("wrong type", target.locked, error.name, error.errorID);
				}
			}
		}
	}
}
