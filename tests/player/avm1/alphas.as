// Alphas of beginFill, and right of each the same of lineStyle: before SWF 8
// a whole percentage as an int, which goes round past 2^31; then as given.
var alphas = [0.99, 49.9, "49.9", 50.5, 99.99, 101, -1, 2147483647, 2147483648, 4294967296, 4294967346,
  -4294967246.5, 1e15 + 50, 1 / 0, -1 / 0, 0 / 0, undefined];

for (var i = 0; i < alphas.length; i++) {
  var clip = _root.createEmptyMovieClip("m" + i, i);
  clip._x = i * 26;
  clip.beginFill(0, alphas[i]);
  clip.moveTo(2, 2);
  clip.lineTo(12, 2);
  clip.lineTo(12, 12);
  clip.lineTo(2, 12);
  clip.lineTo(2, 2);
  clip.endFill();
  clip.lineStyle(10, 0, alphas[i]);
  clip.moveTo(19, -10);
  clip.lineTo(19, 24);
}
