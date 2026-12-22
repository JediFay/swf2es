package
{
	import flash.display.Graphics;
	import flash.display.Shape;
	import flash.display.Sprite;

	/**
	 * drawPath's lines on the stage: joined to no line drawn before or after
	 * them, and all of a run of calls one line, whose overlaps draw once,
	 * where those of lineTo's draw over each other.
	 */
	public class DrawPathLines extends Sprite
	{
		private static const M:int = 1;
		private static const L:int = 2;

		private var count:int = 0;

		public function DrawPathLines()
		{
			// The top row opaque and mitred, where a join would show.
			cell(1, function(g:Graphics):void
				{
					path(g, [M, L], [10, 45, 10, 15]);
					g.lineTo(45, 15);
				});
			cell(1, function(g:Graphics):void
				{
					g.moveTo(10, 45);
					g.lineTo(10, 15);
					path(g, [L], [45, 15]);
				});
			cell(1, function(g:Graphics):void
				{
					path(g, [M, L], [10, 45, 10, 15]);
					path(g, [L], [45, 15]);
				});
			cell(1, function(g:Graphics):void
				{
					path(g, [M, L, L], [10, 45, 10, 15, 45, 15]);
				});
			// The bottom row see-through, where an overlap would show.
			cell(0.5, function(g:Graphics):void
				{
					path(g, [M, L, M, L], [10, 27, 45, 27, 27, 10, 27, 45]);
				});
			cell(0.5, function(g:Graphics):void
				{
					path(g, [M, L], [10, 27, 45, 27]);
					path(g, [M, L], [27, 10, 27, 45]);
				});
			cell(0.5, function(g:Graphics):void
				{
					g.moveTo(10, 27);
					g.lineTo(45, 27);
					g.moveTo(27, 10);
					g.lineTo(27, 45);
				});
			cell(0.5, function(g:Graphics):void
				{
					path(g, [M, L], [10, 27, 45, 27]);
					g.moveTo(27, 10);
					g.lineTo(27, 45);
				});
			trace("drawn");
		}

		private function path(g:Graphics, commands:Array, data:Array):void
		{
			g.drawPath(Vector.<int>(commands), Vector.<Number>(data));
		}

		private function cell(alpha:Number, draw:Function):void
		{
			const s:Shape = new Shape();
			s.graphics.lineStyle(10, 0x103070, alpha, false, "normal", "none", "miter");
			draw(s.graphics);
			s.x = (this.count % 4) * 60;
			s.y = int(this.count / 4) * 60;
			this.count++;
			this.addChild(s);
		}
	}
}
