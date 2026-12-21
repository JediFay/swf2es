// NaN in AMF3 as avmplus writes its own: 7FFFFFFF E0000000, its NaN
// constant's bits and a failed conversion's, which Flash writes a
// SharedObject's NaN as too. A NaN that arithmetic makes is FFF8... in
// avmplus, which no JavaScript number tells apart (nan-bytes.as).
import flash.utils.ByteArray;
function hex(b:ByteArray):String
{
	var s:String = "";
	for (var i:int = 0; i < b.length; i++)
		s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
	return s;
}
function amf(v:*):String
{
	var b:ByteArray = new ByteArray();
	b.writeObject(v);
	return hex(b);
}
trace("constant", amf(NaN));
trace("conversion", amf(Number("x")), amf(parseFloat("x")));
trace("vector", amf(new <Number>[NaN, 1.5]));
trace("property", amf({n: NaN}));
trace("element", amf([NaN]));
