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

// More classes, never used: what a class keeps, its traits' tables and names among it.
class PartA
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartB
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartC
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartD
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartE
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartF
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartG
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}

class PartH
{
	public var worn:Boolean = false;

	public function wear():void
	{
		worn = true;
	}
}
