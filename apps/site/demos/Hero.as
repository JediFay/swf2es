package demo {
  import flash.display.Graphics;
  import flash.display.MovieClip;
  import flash.display.Sprite;
  import flash.events.MouseEvent;
  import flash.text.TextField;
  import flash.text.TextFieldAutoSize;
  import flash.text.TextFormat;
  import flash.utils.clearTimeout;
  import flash.utils.setTimeout;

  public class Hero extends MovieClip {
    // The top of the hero's art, which is centred on its origin.
    private static const TOP:Number = -38;

    private var _bubble:Sprite;
    private var _hiding:uint;

    public function Hero(px:Number, py:Number) {
      name = "hero";
      move(px, py);
      addEventListener(MouseEvent.CLICK, clicked);
    }

    public function move(dx:Number, dy:Number):void {
      x += dx;
      y += dy;
    }

    // Says text in a bubble above the hero for two seconds, in place of the one it shows.
    public function showChatBubble(text:String):void {
      trace("The hero says: " + text);
      hideChatBubble();

      const label:TextField = new TextField();
      label.defaultTextFormat = new TextFormat("_sans", 14, 0x131833, true);
      label.autoSize = TextFieldAutoSize.LEFT;
      label.selectable = false;
      label.text = text;
      const width:Number = Math.ceil(label.width) + 12;
      const height:Number = Math.ceil(label.height) + 4;
      label.x = 6 - width / 2;
      label.y = 2;

      _bubble = new Sprite();
      // Clicks go through it to the hero.
      _bubble.mouseEnabled = false;
      _bubble.mouseChildren = false;
      const g:Graphics = _bubble.graphics;
      g.lineStyle(2, 0x131833);
      g.beginFill(0xffffff);
      g.drawRoundRect(-width / 2, 0, width, height, 12, 12);
      g.endFill();
      // The tail, its fill over the box's edge where they join.
      g.lineStyle();
      g.beginFill(0xffffff);
      g.moveTo(-6, height - 2);
      g.lineTo(0, height + 8);
      g.lineTo(6, height - 2);
      g.endFill();
      g.lineStyle(2, 0x131833);
      g.moveTo(-6, height);
      g.lineTo(0, height + 8);
      g.lineTo(6, height);
      _bubble.addChild(label);
      _bubble.y = TOP - 4 - (height + 8);
      addChild(_bubble);
      _hiding = setTimeout(hideChatBubble, 2000);
    }

    private function hideChatBubble():void {
      if (_bubble) {
        removeChild(_bubble);
        _bubble = null;
        clearTimeout(_hiding);
      }
    }

    private function clicked(event:MouseEvent):void {
      showChatBubble("Hello");
    }
  }
}
