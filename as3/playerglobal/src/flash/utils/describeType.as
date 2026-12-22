// Its API as Flash Player's playerglobal declares it (tools/abc-surface/as3.ts).

package flash.utils
{
	import avmplus.FLASH10_FLAGS;
	import avmplus.describeType;

	// avmplus' describeType, with the flags Flash Player 10 and later describe by. Flash's
	// throws #1010 for undefined, which avmplus' describes as void (adl, Flash Player 32).
	public function describeType(value:*):XML
	{
		if (value === undefined)
		{
			Error.throwError(TypeError, 1010);
		}

		return avmplus.describeType(value, avmplus.FLASH10_FLAGS);
	}
}
