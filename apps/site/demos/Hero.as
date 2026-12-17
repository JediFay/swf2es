package demo {
  import flash.display.MovieClip;

  public class Hero extends MovieClip {
    public function Hero(px:Number, py:Number) {
      name = "hero";
      move(px, py);
    }

    public function move(dx:Number, dy:Number):void {
      x += dx;
      y += dy;
    }
  }
}
