package demo
{
	import flash.external.ExternalInterface;

	public class ScriptLazy
	{
		public static var started:* = ExternalInterface.call("stopDuringInit");

		public function ScriptLazy()
		{
			ExternalInterface.call("constructedAfterStop");
		}
	}
}
