// Prototype cache invalidation for Dictionary `in` misses and String(obj):
// fast paths run on clean prototypes, then Object.prototype and
// Dictionary.prototype are edited, queried again, and restored.
import flash.utils.Dictionary;

class Plain
{
}

var d:Dictionary = new Dictionary();
var o:Object = {};
var p:Plain = new Plain();

// Clean prototypes: fast paths taken.
trace("clean in o:", o in d);
trace("clean in p:", p in d);
trace("clean str o:", String(o));
trace("clean str p:", String(p));

// Add "[object Object]" to Object.prototype.
Object.prototype["[object Object]"] = 1;
trace("obj proto key in o:", o in d);
trace("obj proto key in p:", p in d);
delete Object.prototype["[object Object]"];
trace("obj proto key deleted in o:", o in d);

// Add "[object Plain]" to Dictionary.prototype.
Dictionary.prototype["[object Plain]"] = 1;
trace("dict proto key in o:", o in d);
trace("dict proto key in p:", p in d);
delete Dictionary.prototype["[object Plain]"];
trace("dict proto key deleted in p:", p in d);

// Replace Object.prototype.toString, then restore it.
var origToString:Function = Object.prototype.toString;
Object.prototype.toString = function():String
{
	return "customKey";
};
Dictionary.prototype["customKey"] = 1;
trace("custom toString str o:", String(o));
trace("custom toString str p:", String(p));
trace("custom toString in o:", o in d);
trace("custom toString in p:", p in d);
delete Dictionary.prototype["customKey"];
Object.prototype.toString = origToString;
trace("restored str o:", String(o));
trace("restored in o:", o in d);
