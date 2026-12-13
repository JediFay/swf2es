// Its API as Flash Player's playerglobal declares it (tools/abc-surface/as3.ts).

package flash.text.engine
{
	import flash.utils.getQualifiedClassName;

	[API("662")]
	public class TextJustifier
	{
		public function TextJustifier(locale:String, lineJustification:String)
		{
			if (getQualifiedClassName(this) == "flash.text.engine::TextJustifier")
			{
				Error.throwError(ArgumentError, 2012, "TextJustifier");
			}

			setLocale(locale);
			this.lineJustification = lineJustification;
		}

		public static function getJustifierForLocale(locale:String):TextJustifier
		{
			if (locale == null || locale.length < 2)
			{
				Error.throwError(ArgumentError, 2004);
			}

			switch (locale.substr(0, 2))
			{
				case "ja":
				case "ko":
				case "zh":
					return new EastAsianJustifier(locale);
				default:
					return new SpaceJustifier(locale);
			}
		}

		private native function setLocale(value:String):void;

		public native function get locale():String;

		public native function get lineJustification():String;

		public native function set lineJustification(value:String):void;

		public function clone():TextJustifier
		{
			return null;
		}
	}
}
