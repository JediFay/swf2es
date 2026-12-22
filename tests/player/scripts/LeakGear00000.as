// leak-node.ts's kept mode: what it loads into one domain, each under a name of its own.
package
{
	import flash.display.MovieClip;

	public class LeakGear00000 extends MovieClip
	{
		public static var made:int = 0;

		public function LeakGear00000()
		{
			made++;
		}

		public function describe():String
		{
			return made + " " + numChildren + " " + getChildAt(0).filters.length;
		}
	}
}
