package
{
	import flash.display.Sprite;
	import flash.text.engine.EastAsianJustifier;
	import flash.text.engine.SpaceJustifier;
	import flash.text.engine.TextJustifier;

	public class TextJustifierTest extends Sprite
	{
		public function TextJustifierTest()
		{
			var child:TextJustifier = new CustomJustifier();
			trace("subclass", child.locale, child.lineJustification, child.clone());
			try
			{
				new TextJustifier("en", "unjustified");
			}
			catch (error:Error)
			{
				trace("base", error.name, error.errorID);
			}

			for each (var locale:String in [null, "", "e", "en-US", "ja-JP", "JA", "zh-Hant", "ko", "th", "xx"])
			{
				try
				{
					var j:TextJustifier = TextJustifier.getJustifierForLocale(locale);
					trace("factory", locale, j, j.locale, j.lineJustification);
				}
				catch (error:Error)
				{
					trace("factory", locale, error.name, error.errorID);
				}

				try
				{
					trace("locale", new SpaceJustifier(locale).locale);
				}
				catch (error:Error)
				{
					trace("locale", error.name, error.errorID);
					trace(error.getStackTrace().split("\n")[1]);
				}
			}

			var s:SpaceJustifier = new SpaceJustifier();
			trace(s.locale, s.lineJustification, s.letterSpacing, s.minimumSpacing, s.optimumSpacing, s.maximumSpacing);
			s = new SpaceJustifier("fr", "allIncludingLast", true);
			s.minimumSpacing = 0.25;
			s.maximumSpacing = 3;
			s.optimumSpacing = 1.25;
			var sc:SpaceJustifier = s.clone() as SpaceJustifier;
			trace(sc !== s, sc.locale, sc.lineJustification, sc.letterSpacing, sc.minimumSpacing, sc.optimumSpacing, sc.maximumSpacing);
			s.optimumSpacing = 2;
			s.minimumSpacing = 1.6;
			sc = s.clone() as SpaceJustifier;
			trace("above default", sc.minimumSpacing, sc.optimumSpacing, sc.maximumSpacing);
			var a:EastAsianJustifier = new EastAsianJustifier();
			trace(a.locale, a.lineJustification, a.justificationStyle, a.composeTrailingIdeographicSpaces);
			a = new EastAsianJustifier("zh", "allButMandatoryBreak", "pushOutOnly");
			a.composeTrailingIdeographicSpaces = true;
			var ac:EastAsianJustifier = a.clone() as EastAsianJustifier;
			trace(ac !== a, ac.locale, ac.lineJustification, ac.justificationStyle, ac.composeTrailingIdeographicSpaces);

			check(s, "lineJustification", [null, "other", "allButMandatoryBreak"]);
			check(a, "justificationStyle", [null, "other", "prioritizeLeastAdjustment"]);
			s.optimumSpacing = NaN;
			check(s, "maximumSpacing", [-1]);
			for each (var property:String in ["minimumSpacing", "optimumSpacing", "maximumSpacing"])
			{
				check(new SpaceJustifier(), property, [-1, 0, 0.1, 1, 3, Infinity, NaN]);
			}
		}

		private function check(target:Object, property:String, values:Array):void
		{
			for each (var value:* in values)
			{
				try
				{
					target[property] = value;
				}
				catch (error:Error)
				{
					trace("error", error.name, error.errorID);
				}
				trace(property, value, target[property]);
			}
		}
	}

	internal class CustomJustifier extends TextJustifier
	{
		public function CustomJustifier()
		{
			super("fi", "allIncludingLast");
		}

		override public function set lineJustification(value:String):void
		{
			trace("override", super.lineJustification, value, locale);
		}
	}
}
