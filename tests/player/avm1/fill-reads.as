// What beginGradientFill, beginBitmapFill and lineGradientStyle read of
// what they are given and in which order, what they return, and the bounds
// and hits of what they draw.
var names = ["beginGradientFill", "beginBitmapFill", "lineGradientStyle", "lineBitmapStyle"];
for (var i = 0; i < names.length; i++) {
  trace(names[i] + " " + typeof MovieClip.prototype[names[i]]);
}

var log;
function spy(name, value) {
  return {
    valueOf: function() { log += " " + name; return value; },
    toString: function() { log += " " + name + "'"; return "" + value; }
  };
}
function spies(o) {
  var s = {};
  // In an order of no use, for..in's own.
  for (var k in o) {
    s[k] = spy(k, o[k]);
  }
  return s;
}
var red = [0xff0000, 0x0000ff];
var full = [100, 100];
var ends = [0, 255];
var plain = {a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0};
var box = {matrixType: "box", x: 0, y: 0, w: 20, h: 20, r: 0};
var all = {matrixType: "ball", a: 1, b: 0, c: 0, d: 1, e: 1, f: 0, g: 0, h: 1, i: 1, r: 0, tx: 0, ty: 0, w: 1, x: 0, y: 0};

var pen = _root.createEmptyMovieClip("pen", 1);
pen.lineStyle(1, 0);
function reads(label, name, args) {
  log = "";
  var result = pen[name].apply(pen, args);
  trace(label + " " + typeof result + log);
}
names = ["beginGradientFill", "lineGradientStyle"];
for (i = 0; i < names.length; i++) {
  var name = names[i];
  trace(name);
  reads("matrix", name, [spy("type", "linear"), red, full, ends, spies(plain)]);
  reads("box", name, [spy("type", "linear"), red, full, ends, spies(box)]);
  reads("all", name, [spy("type", "linear"), red, full, ends, spies(all)]);
  reads("type", name, [spy("type", "round"), red, full, ends, spies(plain)]);
  reads("lists", name, [spy("type", "linear"), red, [], null, spies(plain)]);
  reads("part", name, [spy("type", "linear"), red, full, ends, {matrixType: spy("matrixType", "box"), y: spy("y", 0)}]);
  reads("eight", name, [spy("type", "round"), red, full, ends, {}, spy("spread", "pad"), spy("rgb", "RGB"), spy("focal", 0)]);
  reads("four", name, [spy("type", "linear"), red, full, ends]);
  reads("nine", name, [spy("type", "linear"), red, full, ends, spies(plain), 0, 0, 0, 0]);
}

function look(label, name, args) {
  var clip = _root.createEmptyMovieClip("look", 2);
  if (name.charAt(0) == "l") {
    clip.lineStyle(6, 0);
  }
  clip[name].apply(clip, args);
  clip.moveTo(0, 0);
  clip.curveTo(20, 0, 20, 20);
  clip.lineTo(0, 20);
  clip.endFill();
  var b = clip.getBounds(clip);
  trace(label + " " + [b.xMin, b.yMin, b.xMax, b.yMax, clip._width, clip._height]
    + " " + [clip.hitTest(8, 12, true), clip.hitTest(19, 1, true), clip.hitTest(21, 12, true), clip.hitTest(19, 1, false)]);
}
look("filled", "beginGradientFill", ["linear", red, [0, 0], ends, box]);
look("refused", "beginGradientFill", ["linear", red, [0], ends, box]);
if (typeof pen.beginBitmapFill == "function") {
  trace("beginBitmapFill");
  var image = new flash.display.BitmapData(2, 2, true, 0);
  var dead = image.clone();
  dead.dispose();
  reads("bitmap", "beginBitmapFill", [image, spies(all), spy("repeat", 1), spy("smooth", 1)]);
  reads("none", "beginBitmapFill", [null, spies(plain)]);
  look("clear", "beginBitmapFill", [image]);
  look("disposed", "beginBitmapFill", [dead]);
  look("none", "beginBitmapFill", [{}]);
  look("line", "lineGradientStyle", ["linear", red, [0, 0], ends, box]);
}
