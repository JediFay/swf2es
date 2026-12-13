// Its API as Flash Player's playerglobal declares it (tools/abc-surface/as3.ts).

package flash.text.engine
{
	[API("662")]
	public final class TextBlock
	{
		public function TextBlock(content:ContentElement = null, tabStops:Vector.<TabStop> = null, textJustifier:TextJustifier = null, lineRotation:String = "rotate0", baselineZero:String = "roman", bidiLevel:int = 0, applyNonLinearFontScaling:Boolean = true, baselineFontDescription:FontDescription = null, baselineFontSize:Number = 12)
		{
			this.content = content;
			this.tabStops = tabStops;
			if (textJustifier != null)
			{
				this.textJustifier = textJustifier;
			}

			this.lineRotation = lineRotation;
			if (baselineZero)
			{
				this.baselineZero = baselineZero;
			}

			this.bidiLevel = bidiLevel;
			this.applyNonLinearFontScaling = applyNonLinearFontScaling;
			if (baselineFontDescription != null)
			{
				this.baselineFontDescription = baselineFontDescription;
				this.baselineFontSize = baselineFontSize;
			}
		}

		public var userData:*;

		public native function get applyNonLinearFontScaling():Boolean;

		public native function set applyNonLinearFontScaling(value:Boolean):void;

		public native function get baselineFontDescription():FontDescription;

		public native function set baselineFontDescription(value:FontDescription):void;

		public native function get baselineFontSize():Number;

		public native function set baselineFontSize(value:Number):void;

		public native function get baselineZero():String;

		public native function set baselineZero(value:String):void;

		public native function get content():ContentElement;

		public native function set content(value:ContentElement):void;

		public native function get bidiLevel():int;

		public native function set bidiLevel(value:int):void;

		public native function get firstInvalidLine():TextLine;

		public native function get firstLine():TextLine;

		public native function get lastLine():TextLine;

		private native function getTextJustifier():TextJustifier;

		private native function setTextJustifier(value:TextJustifier):void;

		public function get textJustifier():TextJustifier
		{
			var value:TextJustifier = getTextJustifier();
			return value == null ? new SpaceJustifier() : value.clone();
		}

		public function set textJustifier(value:TextJustifier):void
		{
			setTextJustifier(value == null ? null : value.clone());
		}

		public native function get textLineCreationResult():String;

		public native function get lineRotation():String;

		public native function set lineRotation(value:String):void;

		private native function getTabStops():Vector.<TabStop>;

		private native function setTabStops(value:Vector.<TabStop>):void;

		public function get tabStops():Vector.<TabStop>
		{
			return getTabStops();
		}

		public function set tabStops(value:Vector.<TabStop>):void
		{
			if (value != null)
			{
				for (var i:int = 0; i < value.length; i++)
				{
					if (value[i] == null)
					{
						throw new TypeError(Error.getErrorMessage(1009), 1009);
					}
				}
			}

			setTabStops(value);
		}

		public native function findNextAtomBoundary(arg0:int):int;

		public native function findPreviousAtomBoundary(arg0:int):int;

		public native function findNextWordBoundary(arg0:int):int;

		public native function findPreviousWordBoundary(arg0:int):int;

		public native function getTextLineAtCharIndex(arg0:int):TextLine;

		private native function DoCreateTextLine(previous:TextLine, width:Number, offset:Number, fit:Boolean, reuse:TextLine):TextLine;

		public function createTextLine(previousLine:TextLine = null, width:Number = 1000000, lineOffset:Number = 0, fitSomething:Boolean = false):TextLine
		{
			if (content == null)
			{
				return null;
			}

			if ((previousLine && (previousLine.validity != "valid" || previousLine.textBlock !== this)) ||
					(width < 0 && !fitSomething) || width > TextLine.MAX_LINE_WIDTH)
			{
				Error.throwError(ArgumentError, 2004);
			}

			if (width == 0 && !fitSomething)
			{
				return null;
			}

			return DoCreateTextLine(previousLine, width, lineOffset, fitSomething, null);
		}

		[API("667")]
		public function recreateTextLine(textLine:TextLine, previousLine:TextLine = null, width:Number = 1000000, lineOffset:Number = 0, fitSomething:Boolean = false):TextLine
		{
			if (textLine == null || textLine === previousLine ||
					(previousLine && (previousLine.validity != "valid" || previousLine.textBlock !== this)) ||
					(width < 0 && !fitSomething) || width > TextLine.MAX_LINE_WIDTH)
			{
				Error.throwError(ArgumentError, 2004);
			}

			textLine.userData = null;
			return DoCreateTextLine(previousLine, width, lineOffset, fitSomething, textLine);
		}

		[API("667")]
		public native function releaseLineCreationData():void;

		public native function releaseLines(start:TextLine, end:TextLine):void;

		public native function dump():String;
	}
}
