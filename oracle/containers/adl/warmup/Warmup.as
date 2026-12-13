package {
  import flash.desktop.NativeApplication;
  import flash.display.Sprite;
  import flash.events.InvokeEvent;

  // Traces its first argument and quits: the image's build runs it once.
  public class Warmup extends Sprite {
    public function Warmup() {
      NativeApplication.nativeApplication.addEventListener(InvokeEvent.INVOKE, invoked);
    }

    private function invoked(event:InvokeEvent):void {
      trace("swf2es-flash: " + event.arguments.join(" "));
      NativeApplication.nativeApplication.exit(0);
    }
  }
}
