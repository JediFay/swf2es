// A path redrawn by Graphics.drawPath, as a game draws a shape anew each
// frame: a star of moves, lines, curves and wide moves and lines, its
// points moved each round, cleared and drawn again, its commands and data
// in Vectors made once. The section traces the bounds the last drawing
// gives and the time its rounds took by the Date.

import flash.display.GraphicsPathCommand;
import flash.display.Shape;
import flash.geom.Rectangle;

const ROUNDS:int = 40000;
const POINTS:int = 24;

var shape:Shape = new Shape();
var commands:Vector.<int> = new Vector.<int>();
var data:Vector.<Number> = new Vector.<Number>();
commands.push(GraphicsPathCommand.MOVE_TO);
data.push(0, -100);
for (var p:int = 1; p <= POINTS; p++)
{
	commands.push(p % 3 == 0 ? GraphicsPathCommand.CURVE_TO : p % 3 == 1 ? GraphicsPathCommand.LINE_TO : GraphicsPathCommand.WIDE_LINE_TO);
	if (p % 3 != 1)
	{
		data.push(0, 0);
	}

	data.push(0, 0);
}

function round(r:int):void
{
	// Each point turned a little further each round.
	for (var i:int = 2; i < data.length; i += 2)
	{
		const angle:Number = (i + r) * 0.13;
		const radius:Number = (i & 2) ? 40 : 100;
		data[i] = Math.sin(angle) * radius;
		data[i + 1] = -Math.cos(angle) * radius;
	}

	shape.graphics.clear();
	shape.graphics.beginFill(0x3366cc);
	shape.graphics.drawPath(commands, data, "nonZero");
	shape.graphics.endFill();
}

for (var warm:int = 0; warm < ROUNDS / 10; warm++)
{
	round(warm);
}

const started:Number = new Date().time;
for (var r:int = 0; r < ROUNDS; r++)
{
	round(r);
}

const ms:Number = new Date().time - started;
const bounds:Rectangle = shape.getBounds(shape);
trace("drawPath", Math.round(bounds.x), Math.round(bounds.y), Math.round(bounds.width), Math.round(bounds.height));
trace("time: drawPath " + ms);
