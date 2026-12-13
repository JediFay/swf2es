// Domain.loadBytes is only available in avmshell. The player benchmarks
// use Typed.as directly.
include "Typed.as"

// ASC emits astypelate for null as Vec. Cast.loop(n:int) uses Haxe's
// pushnull, astype Vec instead, counting how many of n casts give null.
import avmplus.Domain;
import flash.utils.ByteArray;
const CAST:String =
	"10002e0000000007000443617374064f626a656374046c6f6f700356656303696e74021601000607" +
	"01020701030701040701050701060400000000000000000000000001050500000001010200000100" +
	"020103010003010001010401000400030100020ed030650060022a3058001d680147000001010100" +
	"0106d030d049004700000201010001014700000302030001192400d609208604201a020000c202c3" +
	"01d1240017ecffffd2480000";
var bytes:ByteArray = new ByteArray();
for (var j:int = 0; j < CAST.length; j += 2)
{
	bytes.writeByte(parseInt(CAST.substr(j, 2), 16));
}
var domain:Domain = new Domain(Domain.currentDomain);
domain.loadBytes(bytes);
var cast:Class = domain.getClass("Cast");
time("asNull", function():*
	{
		return cast.loop(N * 3);
	});
