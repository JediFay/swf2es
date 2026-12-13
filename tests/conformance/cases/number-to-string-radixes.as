package {
  use namespace AS3;

  function catchErr(label:String, f:Function):void {
    try {
      trace(label, "ok", f());
    } catch (e:Error) {
      trace(label, e.name, e.errorID);
    }
  }

  // Default radix (omitted argument) across int, uint, Number.
  var ints:Array = [0, 1, -1, 42, -42, 10000, int.MIN_VALUE, int.MAX_VALUE];
  for (var i:int = 0; i < ints.length; i++) {
    var iv:int = ints[i];
    trace("int0", iv.toString(), iv.AS3::toString(), String(iv));
  }

  var uints:Array = [0, 1, 42, 0x7fffffff, 0x80000000, uint.MAX_VALUE];
  for (var j:int = 0; j < uints.length; j++) {
    var uv:uint = uints[j];
    trace("uint0", uv.toString(), uv.AS3::toString(), String(uv));
  }

  var nums:Array = [
    0, -0, 1, -1, 0.5, -0.5, 0.9, -0.9, 1.9, -1.9, 255.9, -255.9,
    1e-7, -1e-7, 1e-6, -1e-6, 0.00000123456789, -0.00000123456789,
    209.14077758789063, 0.1234567890123456, 123456789012345, -123456789012345,
    999999999999999, 1000000000000000, 9007199254740991, -9007199254740991,
    9007199254740992, -9007199254740992, 9007199254740994, 1e20, -1e20,
    Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity
  ];
  for (var k:int = 0; k < nums.length; k++) {
    var nv:Number = nums[k];
    trace("num0", nv.toString(), nv.AS3::toString(), String(nv));
  }

  // Non-decimal radixes on ints, uints, fractions, safe-int boundary, and large doubles.
  var radixes:Array = [2, 8, 10, 16, 36];
  var radixInts:Array = [0, 1, -1, 255, -255, int.MIN_VALUE, int.MAX_VALUE];
  for (var ri:int = 0; ri < radixes.length; ri++) {
    var r:int = radixes[ri];
    for (var ii:int = 0; ii < radixInts.length; ii++) {
      var v:int = radixInts[ii];
      trace("ir", r, v.toString(r));
    }
    var uBig:uint = uint.MAX_VALUE;
    var uMid:uint = 0x80000000;
    trace("ur", r, uMid.toString(r), uBig.toString(r));
  }

  var radixNums:Array = [
    0, -0, 0.5, -0.5, 0.9, -0.9, 1.9, -1.9, 255.9, -255.9,
    9007199254740991, -9007199254740991,
    9007199254740992, -9007199254740992,
    9007199254740994, -9007199254740994,
    NaN, Infinity, -Infinity
  ];
  for (var rn:int = 0; rn < radixNums.length; rn++) {
    var x:Number = radixNums[rn];
    trace("nr", x.toString(2), x.toString(10), x.toString(16), x.toString(36));
  }
  trace("big-pow2", (1e20).toString(2), (-1e20).toString(2), (1e20).toString(16), (-1e20).toString(16));

  // Non-power-of-two radixes near 2^53.
  var oddRadixes:Array = [3, 5, 7, 9, 35];
  var safeEdge:Array = [
    9007199254740991, -9007199254740991,
    4503599627370495.5, -4503599627370495.5
  ];
  for (var oi:int = 0; oi < oddRadixes.length; oi++) {
    var orad:int = oddRadixes[oi];
    for (var si:int = 0; si < safeEdge.length; si++) {
      var sv:Number = safeEdge[si];
      trace("odd", orad, sv.toString(orad));
    }
  }

  // Non-finite numbers with out-of-range radixes and throwing radix coercion.
  catchErr("nan-r1", function():String { return NaN.toString(1); });
  catchErr("inf-r37", function():String { return Infinity.toString(37); });
  catchErr("ninf-r0", function():String { return (-Infinity).toString(0); });
  var throwRadix:Object = { valueOf: function():int { throw new Error("boom"); } };
  catchErr("nan-throw-radix", function():String { return NaN.toString(throwRadix); });
  catchErr("inf-throw-radix", function():String { return Infinity.toString(throwRadix); });

  // Out-of-range radixes, explicit undefined, and radix coercion edge cases.
  var iv1:int = 42;
  var uv1:uint = 42;
  var nv1:Number = 42.5;
  catchErr("int-undef", function():String { return iv1.toString(undefined); });
  catchErr("uint-undef", function():String { return uv1.toString(undefined); });
  catchErr("num-undef", function():String { return nv1.toString(undefined); });
  catchErr("int-r1", function():String { return iv1.toString(1); });
  catchErr("int-r37", function():String { return iv1.toString(37); });
  catchErr("uint-r0", function():String { return uv1.toString(0); });
  catchErr("num-r-1", function():String { return nv1.toString(-1); });
  catchErr("num-rNaN", function():String { return nv1.toString(NaN); });
  catchErr("num-rInf", function():String { return nv1.toString(Infinity); });
  catchErr("num-rNInf", function():String { return nv1.toString(-Infinity); });
  catchErr("num-r1.9", function():String { return nv1.toString(1.9); });
  catchErr("num-r37.0", function():String { return nv1.toString(37.0); });
  trace("coerce-radix", iv1.toString(16.9), iv1.toString(36.9), iv1.toString(4294967312), iv1.toString(-4294967280), iv1.toString("16"), iv1.toString("0x10"));
  catchErr("num-rEmpty", function():String { return nv1.toString(""); });
  catchErr("num-rNull", function():String { return nv1.toString(null); });
  catchErr("num-rTrue", function():String { return nv1.toString(true); });
  catchErr("num-rFalse", function():String { return nv1.toString(false); });

  // Radix object coercion (valueOf and fallback to toString).
  var rObj:Object = { valueOf: function():int { return 16; } };
  var rFallback:Object = { valueOf: function():Object { return {}; }, toString: function():String { return "16"; } };
  trace("obj-radix", iv1.toString(rObj), uv1.toString(rObj), nv1.toString(rObj), iv1.toString(rFallback));

  // Method closures, length, $id, .call/.apply, and too many arguments before radix coercion.
  var fi:Function = iv1.AS3::toString;
  var fu:Function = uv1.AS3::toString;
  var fn:Function = nv1.AS3::toString;
  trace("lengths", fi.length, fu.length, fn.length);
  trace("ids", Object.prototype.toString.call(fi), Object.prototype.toString.call(fu), Object.prototype.toString.call(fn));
  trace("closures", fi(), fi(16), fu(), fu(16), fn(), fn(16));
  trace("call-apply", fi.call(999, 16), fi.call({}, 16), fi.apply(999, []), fi.apply(999, null));
  catchErr("int-2args", function():String { return fi(10, 20); });
  catchErr("uint-2args", function():String { return fu(10, 20); });
  catchErr("num-2args", function():String { return fn(10, 20); });
  catchErr("2args-before-radix", function():String { return fi(throwRadix, 20); });
  catchErr("apply-2args", function():String { return fi.apply(999, [10, 20]); });

  // Prototype toString / toLocaleString on valid and incompatible receivers.
  trace("proto", Number.prototype.toString.call(Number.prototype), int.prototype.toString.call(int.prototype), uint.prototype.toString.call(uint.prototype));
  trace("proto-val", Number.prototype.toString.call(255), Number.prototype.toString.call(255, 16), int.prototype.toString.call(255), int.prototype.toString.call(255, 16), uint.prototype.toString.call(255), uint.prototype.toString.call(255, 16));
  trace("proto-locale", Number.prototype.toLocaleString.call(255, 16), int.prototype.toLocaleString.call(255, 16), uint.prototype.toLocaleString.call(255, 16));
  catchErr("proto-undef", function():String { return Number.prototype.toString.call(255, undefined); });
  catchErr("proto-2args", function():String { return Number.prototype.toString.call(255, 10, 20); });
  catchErr("proto-bad-num", function():String { return Number.prototype.toString.call({}); });
  catchErr("proto-bad-int", function():String { return int.prototype.toString.call(1.5); });
  catchErr("proto-bad-uint", function():String { return uint.prototype.toString.call("1"); });
}
