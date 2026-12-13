// A movie it loads (shared-object-child-keys-child.as) keeps its default
// SharedObject under its own URL, apart from this movie's, which it does
// not see; one it opens at "/" this movie shares.
this.createEmptyMovieClip("box", 1);
box.loadMovie("shared-object-child-keys-child.swf");
this.onEnterFrame = function() {
  if (!childDone) {
    return;
  }

  delete this.onEnterFrame;
  var own = SharedObject.getLocal("soChildKeys");
  trace("main own " + own.data.v);
  var shared = SharedObject.getLocal("soChildKeysShared", "/");
  trace("main shared " + shared.data.v);
  shared.clear();
};
