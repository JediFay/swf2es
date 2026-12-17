// Loaded into a child domain of ScriptHooks.as's, whose hooks.Base it
// extends: the parent's definition wins over the stub here, which only
// lets ASC compile this alone.
package hooks
{
	public class Base
	{
		public function score(n:int):int
		{
			return 0;
		}
	}
}

package hooks
{
	public interface ILate
	{
		function score(n:int):int;
	}
}

package hooks
{
	// An interface its base does not implement, for a method it inherits,
	// in a class made after the page may have hooked it.
	public class Late extends Base implements ILate
	{
	}
}

package
{
	import flash.display.MovieClip;
	import hooks.*;

	public class ScriptHooksChild extends MovieClip
	{
		public var late:Late = new Late();

		public function viaLate(n:int):int
		{
			return ILate(late).score(n);
		}
	}
}
