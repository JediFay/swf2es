// MovieClip.beginGradientFill: each call's fill on a square, over a green
// one begun before it, which shows where Flash refuses the call. What a SWF
// up to 7 refuses or reads otherwise than one of 8 is among them.
var red = [0xff0000, 0x0000ff];
var full = [100, 100];
var ends = [0, 255];
var box = {matrixType: "box", x: 0, y: 0, w: 24, h: 24, r: 0};
var wide = {matrixType: "box", x: -12, y: -12, w: 72, h: 72, r: 0};
var small = {matrixType: "box", x: 4, y: 0, w: 12, h: 24, r: 0};
var scale = 24 / 1638.4;

function count(n) {
  var lists = [[], [], []];
  for (var i = 0; i < n; i++) {
    lists[0].push(i * 0x0a0806);
    lists[1].push(100);
    lists[2].push(i * 12);
  }
  return ["linear", lists[0], lists[1], lists[2], wide];
}
function object(n) {
  return {valueOf: function() { return n; }};
}
function heir(proto) {
  var o = {};
  o.__proto__ = proto;
  return o;
}
function got(o, name, value) {
  o.addProperty(name, function() { return value; }, null);
  return o;
}

var calls = [
  // Types, and how many arguments.
  ["linear", red, full, ends, box],
  ["radial", red, full, ends, box],
  ["LINEAR", red, full, ends, box],
  [undefined, red, full, ends, box],
  [null, red, full, ends, box],
  ["linear", red, full, ends],
  [],
  ["linear", red, full, ends, small, "reflect"],
  ["linear", red, full, ends, small, "REFLECT"],
  ["linear", red, full, ends, wide, "pad", "linearRGB"],
  ["radial", red, full, ends, wide, "pad", "RGB", 0.5],
  ["radial", red, full, ends, wide, "pad", "RGB", undefined],
  ["linear", red, full, ends, box, "pad", "RGB", 0, 0],
  // Matrices.
  ["linear", red, full, ends, {matrixType: "box", x: 6, y: 2, w: 20, h: 40, r: 1}],
  ["radial", red, full, ends, {matrixType: "box", x: 6, y: 2, w: 20, h: 40, r: 1}],
  ["linear", red, full, ends, {a: 20, b: 5, c: 9, d: 12, e: 24, f: 9, g: 11.99, h: 12, i: 9}],
  ["linear", red, full, ends, {a: scale, b: 0, c: scale, d: scale, tx: 12, ty: 12, e: 1, g: 1, h: 1}],
  ["linear", red, full, ends, {matrixType: "box", x: 0, a: 0, b: scale, c: -scale, d: 0, tx: "12", ty: 12}],
  ["linear", red, full, ends, {matrixType: "", a: 24, b: 0, d: 0, e: 24, g: 12, h: 12}],
  ["linear", red, full, ends, {matrixType: "box", x: 0, y: 0, w: 24, h: 24}],
  ["linear", red, full, ends, heir({a: scale, b: 0, c: 0, d: scale, tx: 12, ty: 12})],
  ["linear", red, full, ends, got({a: scale, b: 0, c: 0, d: scale, ty: 12}, "tx", 12)],
  ["linear", red, full, ends, {matrixType: "box", x: null, y: 0, w: 24, h: 24, r: 0}],
  // Lists.
  ["linear", red, [100], ends, box],
  ["linear", [], [], [], box],
  count(10),
  count(20),
  ["linear", red, full, [-1, 255], box],
  ["linear", red, full, [-0.9, 255.9], box],
  ["linear", red, full, [0, 256], box],
  ["linear", red, full, [Infinity, 255], box],
  ["linear", ["0xff0000", "255"], full, ends, box],
  ["linear", red, ["50", 100], ends, box],
  ["linear", red, [30.9, Infinity], ends, box],
  ["linear", red, [object(100), 100], ends, box],
  ["linear", [1000000000000, 0x1ffff00], full, ends, box],
  ["linear", {length: "2", "0": 0xff0000, "1": 0x0000ff}, full, ends, box],
  ["linear", heir(red), full, ends, box],
  ["linear", red, full, [255, 0], box]
];
for (var i = 0; i < calls.length; i++) {
  var clip = _root.createEmptyMovieClip("clip" + i, i + 1);
  clip._x = 2 + i % 10 * 28;
  clip._y = 2 + Math.floor(i / 10) * 28;
  clip.beginFill(0x00ff00);
  clip.beginGradientFill.apply(clip, calls[i]);
  clip.moveTo(0, 0);
  clip.lineTo(24, 0);
  clip.lineTo(24, 24);
  clip.lineTo(0, 24);
  clip.endFill();
}
