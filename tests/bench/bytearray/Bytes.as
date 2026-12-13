package
{
	import flash.utils.ByteArray;

	// Reads and writes on values typed ByteArray. Each fixed-size method by
	// itself, big-endian, over a buffer long enough already. A vertex's two
	// floats set and read at a position, little-endian, as a mesh keeps its
	// vertices. A varint written and read a byte at a time, as a protocol
	// buffer's. Writes that grow an empty ByteArray or reuse one. A subclass
	// that overrides writeByte and readUnsignedByte. Whole quads and parts
	// of them copied between buffers.
	public class Codec
	{
		public static const SIZE:int = 65536;
		public static function writeSignedBytes(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 1;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeByte(i);
				}
			}
			return b.position + b.length;
		}
		public static function writeBooleans(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 1;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeBoolean((i & 1) == 0);
				}
			}
			return b.position + b.length;
		}
		public static function writeShorts(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 2;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeShort(i);
				}
			}
			return b.position + b.length;
		}
		public static function writeInts(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 4;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeInt(i * 2654435);
				}
			}
			return b.position + b.length;
		}
		public static function writeUnsignedInts(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 4;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeUnsignedInt(uint(i) * 3);
				}
			}
			return b.position + b.length;
		}
		public static function writeFloats(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 4;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeFloat(i * 0.5);
				}
			}
			return b.position + b.length;
		}
		public static function writeDoubles(b:ByteArray, passes:int):uint
		{
			const count:int = SIZE / 8;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeDouble(i * 0.25);
				}
			}
			return b.position + b.length;
		}
		public static function readSignedBytes(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 1;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readByte();
				}
			}
			return s;
		}
		public static function readUnsignedBytes(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 1;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readUnsignedByte();
				}
			}
			return s;
		}
		public static function readBooleans(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 1;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readBoolean() ? 1 : 0;
				}
			}
			return s;
		}
		public static function readShorts(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 2;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readShort();
				}
			}
			return s;
		}
		public static function readUnsignedShorts(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 2;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readUnsignedShort();
				}
			}
			return s;
		}
		public static function readInts(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 4;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readInt();
				}
			}
			return s;
		}
		public static function readUnsignedInts(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 4;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readUnsignedInt();
				}
			}
			return s;
		}
		public static function readFloats(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 4;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readFloat();
				}
			}
			return s;
		}
		public static function readDoubles(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 8;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					s += b.readDouble();
				}
			}
			return s;
		}
		public static function setPoint(b:ByteArray, vertex:int, x:Number, y:Number):void
		{
			b.position = vertex * 20 + 8;
			b.writeFloat(x);
			b.writeFloat(y);
		}
		public static function getX(b:ByteArray, vertex:int):Number
		{
			b.position = vertex * 20 + 8;
			return b.readFloat() + b.readFloat();
		}
		public static function vertices(b:ByteArray, passes:int):Number
		{
			const count:int = SIZE / 20;
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				for (var i:int = 0; i < count; i++)
				{
					setPoint(b, i, i + p, i * 0.5);
					s += getX(b, i);
				}
			}
			return s;
		}
		// Batch quads of four 20-byte vertices. Each quad fills its own buffer.
		public static function makeQuads(count:int):Vector.<ByteArray>
		{
			const quads:Vector.<ByteArray> = new Vector.<ByteArray>(count);
			for (var i:int = 0; i < count; i++)
			{
				const quad:ByteArray = new ByteArray();
				quad.length = 80;
				for (var j:int = 0; j < 20; j++)
				{
					quad.writeInt((i * 20 + j) * 2654435);
				}
				quads[i] = quad;
			}
			return quads;
		}
		public static function writeQuads(b:ByteArray, quads:Vector.<ByteArray>, passes:int):uint
		{
			const count:int = quads.length;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeBytes(quads[i]);
				}
			}
			return b.position;
		}
		public static function writePairs(b:ByteArray, quads:Vector.<ByteArray>, passes:int):uint
		{
			const count:int = quads.length;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < count; i++)
				{
					b.writeBytes(quads[i], 20, 40);
				}
			}
			return b.position;
		}
		public static function readVertices(b:ByteArray, dest:ByteArray, passes:int):uint
		{
			const size:int = b.length;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < size; i += 20)
				{
					b.readBytes(dest, i, 20);
				}
			}
			return b.position;
		}
		public static function checksum(b:ByteArray):uint
		{
			var hash:uint = 0;
			b.position = 0;
			while (b.bytesAvailable)
			{
				hash = hash * 31 + b.readUnsignedByte();
			}
			return hash;
		}
		public static function writeVarint(b:ByteArray, value:uint):void
		{
			while (value >= 0x80)
			{
				b.writeByte((value & 0x7F) | 0x80);
				value >>>= 7;
			}
			b.writeByte(value);
		}
		public static function readVarint(b:ByteArray):uint
		{
			var result:uint = 0;
			for (var shift:int = 0; shift < 35; shift += 7)
			{
				const byte:uint = b.readUnsignedByte();
				result |= (byte & 0x7F) << shift;
				if (byte < 0x80)
				{
					break;
				}
			}
			return result;
		}
		public static function varints(b:ByteArray, passes:int):Number
		{
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < 12000; i++)
				{
					writeVarint(b, i * 7919 + p);
				}
				b.position = 0;
				for (i = 0; i < 12000; i++)
				{
					s += readVarint(b);
				}
			}
			return s;
		}
		public static function growing(passes:int):Number
		{
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				const b:ByteArray = new ByteArray();
				for (var i:int = 0; i < 4096; i++)
				{
					b.writeInt(i);
					b.writeByte(i);
				}
				s += b.length;
			}
			return s;
		}
		// A serializer's writes to a buffer it uses again: past the length, within what it holds.
		public static function appending(b:ByteArray, passes:int):Number
		{
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.length = 0;
				for (var i:int = 0; i < 4096; i++)
				{
					b.writeByte(i);
					b.writeInt(i + p);
					b.writeByte(i >> 3);
					b.writeDouble(i * 0.5);
					b.writeBoolean((i & 1) == 0);
					b.writeShort(i);
				}
				s += b.length;
			}
			return s;
		}
		public static function overridden(b:ByteArray, passes:int):Number
		{
			var s:Number = 0;
			for (var p:int = 0; p < passes; p++)
			{
				b.position = 0;
				for (var i:int = 0; i < 4096; i++)
				{
					b.writeByte(i);
				}
				b.position = 0;
				for (i = 0; i < 4096; i++)
				{
					s += b.readUnsignedByte();
				}
			}
			return s;
		}
	}
}
import flash.utils.ByteArray;

class Masked extends ByteArray
{
	public var calls:int = 0;
	override public function writeByte(value:int):void
	{
		calls++;
		super.writeByte(value ^ 0x55);
	}
	override public function readUnsignedByte():uint
	{
		calls++;
		return super.readUnsignedByte() ^ 0x55;
	}
}

function time(name:String, f:Function):void
{
	var start:Number = new Date().time;
	var r:* = f();
	trace("time: " + name + " " + (new Date().time - start));
	trace(name + " " + r);
}

const PASSES:int = 400;
const bytes:ByteArray = new ByteArray();
bytes.length = Codec.SIZE;
time("writeByte", function():*
	{
		return Codec.writeSignedBytes(bytes, PASSES * 1);
	});
time("readByte", function():*
	{
		return Codec.readSignedBytes(bytes, PASSES * 1);
	});
time("readUnsignedByte", function():*
	{
		return Codec.readUnsignedBytes(bytes, PASSES * 1);
	});
time("writeBoolean", function():*
	{
		return Codec.writeBooleans(bytes, PASSES * 1);
	});
time("readBoolean", function():*
	{
		return Codec.readBooleans(bytes, PASSES * 1);
	});
time("writeShort", function():*
	{
		return Codec.writeShorts(bytes, PASSES * 2);
	});
time("readShort", function():*
	{
		return Codec.readShorts(bytes, PASSES * 2);
	});
time("readUnsignedShort", function():*
	{
		return Codec.readUnsignedShorts(bytes, PASSES * 2);
	});
time("writeInt", function():*
	{
		return Codec.writeInts(bytes, PASSES * 4);
	});
time("readInt", function():*
	{
		return Codec.readInts(bytes, PASSES * 4);
	});
time("writeUnsignedInt", function():*
	{
		return Codec.writeUnsignedInts(bytes, PASSES * 4);
	});
time("readUnsignedInt", function():*
	{
		return Codec.readUnsignedInts(bytes, PASSES * 4);
	});
time("writeFloat", function():*
	{
		return Codec.writeFloats(bytes, PASSES * 4);
	});
time("readFloat", function():*
	{
		return Codec.readFloats(bytes, PASSES * 4);
	});
time("writeDouble", function():*
	{
		return Codec.writeDoubles(bytes, PASSES * 8);
	});
time("readDouble", function():*
	{
		return Codec.readDoubles(bytes, PASSES * 8);
	});
time("vertices", function():*
	{
		const little:ByteArray = new ByteArray();
		little.endian = "littleEndian";
		little.length = Codec.SIZE;
		return Codec.vertices(little, PASSES * 4);
	});
time("varints", function():*
	{
		return Codec.varints(bytes, PASSES);
	});
time("growing", function():*
	{
		return Codec.growing(PASSES);
	});
time("appending", function():*
	{
		return Codec.appending(new ByteArray(), PASSES * 4);
	});
time("overridden", function():*
	{
		const masked:Masked = new Masked();
		masked.length = 4096;
		return Codec.overridden(masked, PASSES * 4) + masked.calls;
	});
const quads:Vector.<ByteArray> = Codec.makeQuads(800);
const batch:ByteArray = new ByteArray();
batch.length = quads.length * 80;
time("writeBytes", function():*
	{
		return Codec.writeQuads(batch, quads, PASSES * 4);
	});
trace("quads " + Codec.checksum(batch));
const pairs:ByteArray = new ByteArray();
pairs.length = quads.length * 40;
time("writeBytesRange", function():*
	{
		return Codec.writePairs(pairs, quads, PASSES * 4);
	});
trace("pairs " + Codec.checksum(pairs));
const vertices:ByteArray = new ByteArray();
vertices.length = batch.length;
time("readBytes", function():*
	{
		return Codec.readVertices(batch, vertices, PASSES);
	});
trace("vertices " + Codec.checksum(vertices));
