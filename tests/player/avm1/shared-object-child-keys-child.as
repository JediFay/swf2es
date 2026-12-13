// Loaded by shared-object-child-keys.as: its default SharedObject and one at
// "/" written, and the main movie's path, which does not lead to this
// movie, refused.
var own = SharedObject.getLocal("soChildKeys");
own.data.v = "child";
trace("child own flush " + own.flush());
var shared = SharedObject.getLocal("soChildKeysShared", "/");
shared.data.v = "child";
trace("child shared flush " + shared.flush());
var url = _root._url;
var path = url.substring(url.indexOf(":") + 1);
if (path.substring(0, 2) == "//") {
  path = path.substring(path.indexOf("/", 2));
}
trace("child main's path " + SharedObject.getLocal("soChildKeys", path));
_root.childDone = true;
