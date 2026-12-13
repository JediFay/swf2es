// A BitmapData's common operations, as games and editors use them each
// frame: pixels set and read one at a time (and inside lock and unlock, on
// a bitmap a Bitmap shows), tiles copied by copyPixels, rects filled, vectors,
// bitmaps and a tree of Sprites drawn, and colorTransform, threshold,
// scroll, copyChannel and floodFill over a whole bitmap. Each section traces
// what one round returns, runs a tenth of its rounds to warm up, times its
// rounds by the Date, then traces a hash of every pixel of the bitmap it
// wrote, so that players are compared by their output.

import flash.display.Bitmap;
import flash.display.BitmapData;
import flash.display.BitmapDataChannel;
import flash.display.GradientType;
import flash.display.Shape;
import flash.display.Sprite;
import flash.geom.ColorTransform;
import flash.geom.Matrix;
import flash.geom.Point;
import flash.geom.Rectangle;

const S:int = 512;
const W:int = 1024;
const H:int = 768;
const TILE:int = 64;

/** Every alpha, some clear, as BitmapPixels.as fills its Vector. */
function noise(bd:BitmapData, salt:int):void
{
	const w:int = bd.width;
	const h:int = bd.height;
	const v:Vector.<uint> = new Vector.<uint>(w * h, true);
	for (var k:int = 0; k < w * h; k++)
	{
		v[k] = (((k + salt) * 7) & 0xff) << 24 | ((k + salt) * 2654435761) & 0xffffff;
	}

	bd.setVector(bd.rect, v);
}

function filled(w:int, h:int, transparent:Boolean, salt:int):BitmapData
{
	const bd:BitmapData = new BitmapData(w, h, transparent, 0);
	noise(bd, salt);
	return bd;
}

/** Every pixel, hashed by int arithmetic alone, which every player does alike. */
function hash(bd:BitmapData):int
{
	const v:Vector.<uint> = bd.getVector(bd.rect);
	var h:int = 0;
	for (var i:int = 0; i < v.length; i++)
	{
		h = ((h << 5) - h + int(v[i])) | 0;
	}

	return h;
}

function sample(bd:BitmapData):Number
{
	const w:int = bd.width;
	const h:int = bd.height;
	return bd.getPixel32(1, 0) + bd.getPixel32(w - 1, h / 2) + bd.getPixel32(w / 3, h - 1);
}

var round:int = 0;

function setPixelLoop(bd:BitmapData):Number
{
	round++;
	for (var y:int = 0; y < S; y++)
	{
		for (var x:int = 0; x < S; x++)
		{
			bd.setPixel(x, y, (x * 977 + y * 131 + round * 7919) & 0xffffff);
		}
	}

	return sample(bd);
}

function setPixel32Loop(bd:BitmapData):Number
{
	round++;
	for (var y:int = 0; y < S; y++)
	{
		for (var x:int = 0; x < S; x++)
		{
			bd.setPixel32(x, y, ((x ^ y ^ round) & 0xff) << 24 | (x * 977 + y * 131 + round * 7919) & 0xffffff);
		}
	}

	return sample(bd);
}

function lockedSetPixelLoop(bd:BitmapData):Number
{
	bd.lock();
	const sum:Number = setPixelLoop(bd);
	bd.unlock();
	return sum;
}

function getPixelLoop(bd:BitmapData):Number
{
	var sum:Number = 0;
	for (var y:int = 0; y < S; y++)
	{
		for (var x:int = 0; x < S; x++)
		{
			sum += bd.getPixel(x, y);
		}
	}

	return sum;
}

function getPixel32Loop(bd:BitmapData):Number
{
	var sum:Number = 0;
	for (var y:int = 0; y < S; y++)
	{
		for (var x:int = 0; x < S; x++)
		{
			sum += bd.getPixel32(x, y);
		}
	}

	return sum;
}

// A tile set of 8 by 8 tiles of 64, and maps of 16 by 12 tiles over the destination.
var tilesOpaque:BitmapData = filled(S, S, false, 11);
var tilesTransparent:BitmapData = filled(S, S, true, 13);
var alphaMask:BitmapData = filled(S, S, true, 17);
var tileRect:Rectangle = new Rectangle(0, 0, TILE, TILE);
var tilePoint:Point = new Point();
var alphaPoint:Point = new Point();

function tiles(dest:BitmapData, source:BitmapData, merge:Boolean, mask:BitmapData):Number
{
	round++;
	for (var ty:int = 0; ty < H / TILE; ty++)
	{
		for (var tx:int = 0; tx < W / TILE; tx++)
		{
			const t:int = (tx * 5 + ty * 3 + round) & 63;
			tileRect.x = (t & 7) * TILE;
			tileRect.y = (t >> 3) * TILE;
			tilePoint.x = tx * TILE;
			tilePoint.y = ty * TILE;
			if (mask)
			{
				alphaPoint.x = ((t + 1) & 7) * TILE;
				alphaPoint.y = ((t + 1) >> 3 & 7) * TILE;
				dest.copyPixels(source, tileRect, tilePoint, mask, alphaPoint, merge);
			}
			else
			{
				dest.copyPixels(source, tileRect, tilePoint, null, null, merge);
			}
		}
	}

	return sample(dest);
}

function copyOpaque(bd:BitmapData):Number
{
	return tiles(bd, tilesOpaque, false, null);
}

function copyMerge(bd:BitmapData):Number
{
	return tiles(bd, tilesTransparent, true, null);
}

function copyAlphaBitmap(bd:BitmapData):Number
{
	return tiles(bd, tilesTransparent, true, alphaMask);
}

function fillFull(bd:BitmapData):Number
{
	round++;
	bd.fillRect(bd.rect, 0xff000000 | (round * 7919) & 0xffffff);
	return sample(bd);
}

var smallRect:Rectangle = new Rectangle(0, 0, 16, 16);

function fillSmall(bd:BitmapData):Number
{
	round++;
	for (var y:int = 0; y < H; y += 16)
	{
		for (var x:int = 0; x < W; x += 16)
		{
			smallRect.x = x;
			smallRect.y = y;
			bd.fillRect(smallRect, ((x ^ y ^ round) & 0xff) << 24 | (x * 977 + y * 131 + round * 7919) & 0xffffff);
		}
	}

	return sample(bd);
}

// A gradient star and rings, drawn turned and scaled each round.
var gradientShape:Shape = new Shape();
var gradientBox:Matrix = new Matrix();
gradientBox.createGradientBox(400, 400, 0.5, -200, -200);
gradientShape.graphics.beginGradientFill(GradientType.RADIAL, [0xff0000, 0x00ff00, 0x0000ff], [1, 0.6, 1], [0, 128, 255], gradientBox);
gradientShape.graphics.moveTo(0, -200);
for (var p:int = 1; p <= 10; p++)
{
	const angle:Number = p * Math.PI / 5;
	const radius:Number = (p & 1) ? 80 : 200;
	gradientShape.graphics.lineTo(Math.sin(angle) * radius, -Math.cos(angle) * radius);
}

gradientShape.graphics.endFill();
gradientShape.graphics.beginGradientFill(GradientType.LINEAR, [0xffffff, 0x000000], [0.8, 0.8], [0, 255], gradientBox);
gradientShape.graphics.drawCircle(0, 0, 60);
gradientShape.graphics.drawCircle(0, 0, 40);
gradientShape.graphics.endFill();

var drawMatrix:Matrix = new Matrix();

function turned(scale:Number):Matrix
{
	round++;
	drawMatrix.identity();
	drawMatrix.scale(scale, scale * 0.8);
	drawMatrix.rotate(round * 0.05);
	drawMatrix.translate(S / 2, S / 2);
	return drawMatrix;
}

function drawShape(bd:BitmapData):Number
{
	bd.fillRect(bd.rect, 0);
	bd.draw(gradientShape, turned(1.1));
	return sample(bd);
}

var picture:BitmapData = filled(256, 256, false, 19);

function drawBitmap(bd:BitmapData):Number
{
	const m:Matrix = turned(1.7);
	m.translate(-1.7 * 128, -1.7 * 128);
	bd.draw(picture, m, null, null, null, true);
	return sample(bd);
}

// A clip of 8 parts, each of a body and 4 limbs, as a character is built.
var tree:Sprite = new Sprite();
for (var part:int = 0; part < 8; part++)
{
	const body:Sprite = new Sprite();
	body.x = (part & 3) * 100 - 150;
	body.y = (part >> 2) * 160 - 80;
	body.rotation = part * 20;
	const torso:Shape = new Shape();
	torso.graphics.beginFill(0x336699 + part * 0x101010);
	torso.graphics.drawRoundRect(-30, -50, 60, 100, 20);
	torso.graphics.endFill();
	torso.graphics.lineStyle(2, 0x000000);
	torso.graphics.drawCircle(0, -70, 18);
	body.addChild(torso);
	for (var limb:int = 0; limb < 4; limb++)
	{
		const arm:Shape = new Shape();
		arm.graphics.beginFill(0xcc9966, 0.9);
		arm.graphics.drawEllipse(-8, 0, 16, 50);
		arm.graphics.endFill();
		arm.x = (limb & 1) ? 30 : -30;
		arm.y = (limb & 2) ? 40 : -40;
		arm.rotation = limb * 45 - 60;
		body.addChild(arm);
	}

	tree.addChild(body);
}

function drawTree(bd:BitmapData):Number
{
	bd.fillRect(bd.rect, 0);
	bd.draw(tree, turned(0.9));
	return sample(bd);
}

var tint:ColorTransform = new ColorTransform(0.9, 0.8, 1.1, 0.95, 12, -5, 7, 3);

function colorTransform(bd:BitmapData):Number
{
	bd.colorTransform(bd.rect, tint);
	return sample(bd);
}

var thresholdTransparentSource:BitmapData = filled(W, H, true, 23);
var thresholdOpaqueSource:BitmapData = filled(W, H, false, 23);
var origin:Point = new Point();

function threshold(bd:BitmapData, source:BitmapData, mask:uint):Number
{
	round++;
	return bd.threshold(source, bd.rect, origin, ">", (round * 0x01030507) & 0xffffffff, 0xff00ff00, mask, true);
}

function thresholdTransparent(bd:BitmapData):Number
{
	return threshold(bd, thresholdTransparentSource, 0xffff00ff);
}

// Red and blue: the alpha of an opaque source would pass every pixel.
function thresholdOpaque(bd:BitmapData):Number
{
	return threshold(bd, thresholdOpaqueSource, 0x00ff00ff);
}

function scroll(bd:BitmapData):Number
{
	bd.scroll(3, -2);
	return sample(bd);
}

var channelSource:BitmapData = filled(W, H, true, 29);
var channels:Array = [BitmapDataChannel.RED, BitmapDataChannel.GREEN, BitmapDataChannel.BLUE, BitmapDataChannel.ALPHA];

function copyChannel(bd:BitmapData):Number
{
	round++;
	bd.copyChannel(channelSource, bd.rect, origin, channels[round & 3], channels[(round >> 2) & 3]);
	return sample(bd);
}

// A maze of walls 2 pixels wide every 16, with a gap in each: one fill reaches nearly all of it.
var maze:BitmapData = new BitmapData(S, S, false, 0xffffff);
var wall:Rectangle = new Rectangle();
for (var m:int = 16; m < S; m += 16)
{
	wall.x = m;
	wall.y = 0;
	wall.width = 2;
	wall.height = S;
	maze.fillRect(wall, 0x000000);
	wall.x = 0;
	wall.y = m;
	wall.width = S;
	wall.height = 2;
	maze.fillRect(wall, 0x000000);
}

for (var gy:int = 0; gy < S; gy += 16)
{
	for (var gx:int = 16; gx < S; gx += 16)
	{
		wall.x = gx;
		wall.y = gy + 4 + (gx * 7 + gy) % 8;
		wall.width = 2;
		wall.height = 4;
		maze.fillRect(wall, 0xffffff);
		wall.x = gy + 4 + (gx * 3 + gy) % 8;
		wall.y = gx;
		wall.width = 4;
		wall.height = 2;
		maze.fillRect(wall, 0xffffff);
	}
}

function floodFill(bd:BitmapData):Number
{
	round++;
	bd.floodFill(5, 5, (round & 1) ? 0xff2040c0 : 0xffffffff);
	return sample(bd);
}

var checksum:Number = 0;

function bench(name:String, rounds:int, f:Function, bd:BitmapData):void
{
	trace(name, f(bd));
	for (var warm:int = 0; warm < rounds / 10; warm++)
	{
		checksum += f(bd);
	}

	const started:Number = new Date().time;
	for (var j:int = 0; j < rounds; j++)
	{
		checksum += f(bd);
	}

	trace("time:", name, new Date().time - started);
	trace(name, "hash", hash(bd));
}

var shown:BitmapData = new BitmapData(S, S, false, 0);
var shownBy:Bitmap = new Bitmap(shown);

bench("setPixel-opaque", 20, setPixelLoop, new BitmapData(S, S, false, 0));
bench("setPixel-transparent", 20, setPixelLoop, filled(S, S, true, 1));
bench("setPixel32-opaque", 20, setPixel32Loop, new BitmapData(S, S, false, 0));
bench("setPixel32-transparent", 20, setPixel32Loop, new BitmapData(S, S, true, 0));
bench("setPixel-shown", 10, setPixelLoop, shown);
bench("setPixel-locked", 10, lockedSetPixelLoop, shown);
bench("getPixel-opaque", 30, getPixelLoop, filled(S, S, false, 2));
bench("getPixel-transparent", 30, getPixelLoop, filled(S, S, true, 3));
bench("getPixel32-opaque", 30, getPixel32Loop, filled(S, S, false, 4));
bench("getPixel32-transparent", 30, getPixel32Loop, filled(S, S, true, 5));
bench("copyPixels-opaque", 200, copyOpaque, new BitmapData(W, H, false, 0));
bench("copyPixels-merge", 50, copyMerge, filled(W, H, true, 6));
bench("copyPixels-alphaBitmap", 20, copyAlphaBitmap, filled(W, H, true, 7));
bench("fillRect-full", 400, fillFull, new BitmapData(W, H, true, 0));
bench("fillRect-small", 40, fillSmall, new BitmapData(W, H, true, 0));
bench("draw-shape", 10, drawShape, new BitmapData(S, S, true, 0));
bench("draw-bitmap", 20, drawBitmap, new BitmapData(S, S, false, 0));
bench("draw-sprites", 8, drawTree, new BitmapData(S, S, true, 0));
bench("colorTransform-opaque", 10, colorTransform, filled(W, H, false, 8));
bench("colorTransform-transparent", 10, colorTransform, filled(W, H, true, 8));
bench("threshold-opaque", 30, thresholdOpaque, new BitmapData(W, H, true, 0));
bench("threshold-transparent", 30, thresholdTransparent, new BitmapData(W, H, true, 0));
bench("scroll", 40, scroll, filled(W, H, false, 9));
bench("copyChannel", 25, copyChannel, filled(W, H, true, 10));
bench("floodFill", 30, floodFill, maze);
trace("checksum", checksum);
