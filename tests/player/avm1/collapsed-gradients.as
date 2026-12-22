// beginGradientFill and lineGradientStyle over boxes of no height or width,
// in clips upright, scaled and turned, their squares upright on the stage.
var colors = [0xe02020, 0x20b040, 0x2040e0];
var full = [100, 100, 100];
var ratios = [0, 128, 255];
var boxes = [[48, 0], [0, 48], [0, 0]];
var turns = [0, 0, 90, 45];

for (var i = 0; i < 48; i++) {
  // Not a radial line over no width: Flash leaves a stray column of the first colour in one.
  var box = boxes[i % 12 == 10 ? 0 : i % 3];
  var turn = Math.floor(i / 12);
  var clip = _root.createEmptyMovieClip("m" + i, i);
  clip._x = (i % 12) * 24 + 12;
  clip._y = turn * 24 + 12;
  clip._rotation = turns[turn];
  clip._xscale = turn == 1 ? 50 : 100;

  var type = i % 6 < 3 ? "linear" : "radial";
  var m = {matrixType: "box", x: -box[0] / 2, y: -box[1] / 2, w: box[0], h: box[1], r: 0};
  var angle = turns[turn] * Math.PI / 180;
  var wide = 1000 / clip._xscale;
  if (i % 12 < 6) {
    clip.beginGradientFill(type, colors, full, ratios, m);
    for (var k = 0; k < 4; k++) {
      var x = k == 1 || k == 2 ? wide : -wide;
      var y = k > 1 ? 10 : -10;
      var over = x * Math.cos(angle) + y * Math.sin(angle);
      var down = y * Math.cos(angle) - x * Math.sin(angle);
      k ? clip.lineTo(over, down) : clip.moveTo(over, down);
    }
  } else {
    clip.lineStyle(10, 0, 100, false, "normal", "none");
    clip.lineGradientStyle(type, colors, full, ratios, m);
    clip.moveTo(-wide * Math.cos(angle), wide * Math.sin(angle));
    clip.lineTo(wide * Math.cos(angle), -wide * Math.sin(angle));
  }
}
