// constants-bench.ts' SWF: shader constants set from a ByteArray, as an
// engine sets a draw's matrix and material before each draw:
// setProgramConstantsFromByteArray of one fragment register and of four
// vertex registers, from offsets that walk a block of floats, a draw after
// every few. Each section traces the colour its last constants drew and
// the time its calls took by the Date.
package
{
	import flash.display.BitmapData;
	import flash.display.Sprite;
	import flash.display.Stage3D;
	import flash.display3D.Context3D;
	import flash.display3D.IndexBuffer3D;
	import flash.display3D.Program3D;
	import flash.display3D.VertexBuffer3D;
	import flash.events.Event;
	import flash.utils.ByteArray;

	public class ConstantsBench extends Sprite
	{
		private var _context:Context3D;
		private var _indices:IndexBuffer3D;
		private var _pixels:BitmapData = new BitmapData(64, 64, true, 0);
		private var _floats:ByteArray = new ByteArray();

		public function ConstantsBench()
		{
			_floats.endian = "littleEndian";
			for (var i:int = 0; i < BLOCK * 4; i++)
			{
				_floats.writeFloat((i % 17) / 16);
			}

			const slot:Stage3D = stage.stage3Ds[0];
			slot.addEventListener(Event.CONTEXT3D_CREATE, created);
			slot.requestContext3D("auto", "baseline");
		}

		private function created(event:Event):void
		{
			_context = (event.target as Stage3D).context3D;
			_context.configureBackBuffer(64, 64, 0, false);
			const vertices:VertexBuffer3D = _context.createVertexBuffer(3, 4);
			vertices.uploadFromVector(Vector.<Number>([-0.8, -0.8, 0, 1, 0.8, -0.8, 0, 1, 0, 0.8, 0, 1]), 0, 3);
			_indices = _context.createIndexBuffer(3);
			_indices.uploadFromVector(Vector.<uint>([0, 1, 2]), 0, 3);
			_context.setVertexBufferAt(0, vertices, 0, "float4");
			const program:Program3D = _context.createProgram();
			program.upload(shader(false), shader(true));
			_context.setProgram(program);

			bench("constants-bytes-1", 1, "fragment");
			bench("constants-bytes-4", 4, "vertex");
			trace("constantsbench complete");
		}

		/** mov op, va0 for the vertices; mov oc, fc0 for the fragments. */
		private function shader(fragment:Boolean):ByteArray
		{
			const bytes:ByteArray = new ByteArray();
			bytes.endian = "littleEndian";
			bytes.writeByte(0xa0);
			bytes.writeUnsignedInt(1);
			bytes.writeByte(0xa1);
			bytes.writeByte(fragment ? 1 : 0);
			bytes.writeUnsignedInt(0);
			bytes.writeUnsignedInt(0x030f0000);
			bytes.writeUnsignedInt(0xe4000000);
			bytes.writeUnsignedInt(fragment ? 1 : 0);
			bytes.writeUnsignedInt(0);
			bytes.writeUnsignedInt(0);
			return bytes;
		}

		private function bench(name:String, registers:int, type:String):void
		{
			for (var warm:int = 0; warm < CALLS / 10; warm++)
			{
				_context.setProgramConstantsFromByteArray(type, 0, registers, _floats, (warm % (BLOCK - registers)) * 16);
			}

			_context.clear(0, 0, 0, 1);
			const started:Number = new Date().time;
			for (var i:int = 0; i < CALLS; i++)
			{
				_context.setProgramConstantsFromByteArray(type, 0, registers, _floats, (i % (BLOCK - registers)) * 16);
				if ((i & (EVERY - 1)) == 0)
				{
					// The fragment's colour: the last register's, the same each run.
					_context.setProgramConstantsFromByteArray("fragment", 0, 1, _floats, (i % (BLOCK - 1)) * 16);
					_context.drawTriangles(_indices, 0, 1);
				}
			}

			const ms:Number = new Date().time - started;
			_context.drawToBitmapData(_pixels);
			trace(name, _pixels.getPixel32(32, 40).toString(16));
			trace("time: " + name + " " + ms);
		}
	}
}

const BLOCK:int = 64;
const CALLS:int = 400000;
const EVERY:int = 256;
