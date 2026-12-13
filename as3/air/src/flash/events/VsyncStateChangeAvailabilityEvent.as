// Adobe AIR 29's flash.events.VsyncStateChangeAvailabilityEvent.
package flash.events
{
	public class VsyncStateChangeAvailabilityEvent extends Event
	{
		public static const VSYNC_STATE_CHANGE_AVAILABILITY:String = "vSyncStateChangeAvailability";

		private var _available:Boolean;

		public function VsyncStateChangeAvailabilityEvent(type:String, bubbles:Boolean = false,
				cancelable:Boolean = false, available:Boolean = false)
		{
			super(type, bubbles, cancelable);
			_available = available;
		}

		public function get available():Boolean
		{
			return _available;
		}

		override public function clone():Event
		{
			return new VsyncStateChangeAvailabilityEvent(type, bubbles, cancelable, _available);
		}

		override public function toString():String
		{
			return formatToString("VsyncStateChangeAvailabilityEvent", "type", "bubbles", "cancelable", "available");
		}
	}
}
