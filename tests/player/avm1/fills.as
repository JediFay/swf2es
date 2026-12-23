// MovieClip.beginBitmapFill and lineGradientStyle, from SWF 8, and masks of
// such fills. A bitmap fills a square over a green one begun before it, and
// a line is green before its gradient, so that a refused call shows.
var red = [0xff0000, 0x0000ff];
var full = [100, 100];
var ends = [0, 255];
var box = {matrixType: "box", x: 0, y: 0, w: 24, h: 24, r: 0};
var scaled = {a: 4, b: 0, c: 0, d: 4, tx: 6.01, ty: 5};

function bitmap() {
  var b = new flash.display.BitmapData(3, 3, false, 0x808080);
  b.setPixel(0, 0, 0xff0000);
  b.setPixel(1, 0, 0xffff00);
  b.setPixel(2, 2, 0x0000ff);
  return b;
}
var image = bitmap();
var soft = new flash.display.BitmapData(2, 2, false, 0x606060);
soft.setPixel(1, 0, 0x806060);
soft.setPixel(0, 1, 0x608060);
var clear = new flash.display.BitmapData(2, 2, true, 0x80ff0000);
clear.setPixel32(0, 0, 0);
var dead = bitmap();
dead.dispose();

function square(clip) {
  clip.moveTo(0, 0);
  clip.lineTo(24, 0);
  clip.lineTo(24, 24);
  clip.lineTo(0, 24);
  clip.lineTo(0, 0);
  clip.endFill();
}
var clips = 0;
function make() {
  var clip = _root.createEmptyMovieClip("clip" + clips, clips + 1);
  clip._x = 2 + clips % 10 * 28;
  clip._y = 2 + Math.floor(clips / 10) * 28;
  clips++;
  return clip;
}

function fill() {
  var clip = make();
  clip.beginFill(0x00ff00);
  clip.beginBitmapFill.apply(clip, arguments);
  square(clip);
}
fill(image, scaled);
fill(image);
fill(image, {a: 4, b: 0, c: 0, d: 4, tx: 6});
fill(image, scaled, false);
fill(image, scaled, "");
fill(image, new flash.geom.Matrix(0, 4, -4, 0, 6, 5), "no", 0);
// Its members left out are undefined, and undefined is no place to move to.
fill(image, new flash.geom.Matrix(4, 0, 0, 4));
fill(soft, {a: 8, b: 0, c: 0, d: 8, tx: 4, ty: 4}, true, 1);
fill(clear, scaled);
fill(null, scaled);
fill();
fill(dead);
var later = bitmap();
fill(later, scaled);
later.setPixel(1, 1, 0xffffff);
later = bitmap();
fill(later, scaled);
later.dispose();

// Lines without caps, so that every edge lies between pixels.
function line(clip) {
  clip.moveTo(2, 12);
  clip.lineTo(22, 12);
}
function lined() {
  var clip = make();
  clip.lineStyle(8, 0x00ff00, 100, false, "normal", "none", "miter");
  if (arguments.length) {
    clip.lineGradientStyle("linear", red, full, ends, box);
  }
  clip.lineGradientStyle.apply(clip, arguments);
  return clip;
}
line(lined("radial", red, [50, 100], ends, box));
line(lined());
line(lined(undefined, red, full, ends, box));
line(lined("linear", red, full, [0, 256], box));
line(lined("linear", [], [], [], box));
var clip = lined("linear", red, full, ends, box);
clip.lineStyle(8, 0xffff00, 100, false, "normal", "none");
line(clip);
clip = make();
clip.lineGradientStyle("linear", red, full, ends, box);
line(clip);
// Set where the pen is, it goes on from there.
clip = make();
clip.lineStyle(4, 0x00ff00, 0, false, "normal", "none", "miter");
clip.beginGradientFill("radial", [0xffff00, 0x00ffff], full, ends, box);
clip.moveTo(2, 2);
clip.lineTo(22, 2);
clip.lineGradientStyle("linear", red, full, ends, box);
clip.lineTo(22, 22);
clip.lineTo(2, 22);
clip.endFill();

// As a mask, a fill counts wherever it lies, whatever its alpha, and a line nowhere.
function mask(kind) {
  var under = make();
  under.beginFill(0xcc00cc);
  square(under);
  var over = _root.createEmptyMovieClip("mask" + clips, 100 + clips);
  over._x = under._x + 6;
  over._y = under._y;
  if (kind == 0) {
    over.beginGradientFill("linear", red, [0, 0], ends, box);
  } else if (kind == 1) {
    over.beginBitmapFill(clear);
  } else {
    over.lineStyle(8);
    over.lineGradientStyle("linear", red, full, ends, box);
  }
  square(over);
  under.setMask(over);
}
mask(0);
mask(1);
mask(2);
clip = make();
clip.beginGradientFill("linear", red, full, ends, box);
square(clip);
var over = _root.createEmptyMovieClip("over", 200);
over._x = clip._x + 6;
over._y = clip._y + 6;
over.beginFill(0);
square(over);
clip.setMask(over);

clip = make();
clip.beginGradientFill("linear", red, full, ends, new flash.geom.Matrix(0.02, 0, 0, 0.02));
square(clip);
