/** Source over destination, both premultiplied, as Flash does: s + ((d * (256 - sa)) >> 8) a channel. */
export function over(s: number, d: number): number {
  const sa = s >>> 24;
  if (sa === 255) {
    return s >>> 0;
  }

  if (sa === 0) {
    return d >>> 0;
  }

  // Each channel written out: a closure over s and d would take a context each pixel.
  const k = 256 - sa;
  return (
    ((Math.min(255, sa + (((d >>> 24) * k) >> 8)) << 24) |
      (Math.min(255, ((s >>> 16) & 0xff) + ((((d >>> 16) & 0xff) * k) >> 8)) << 16) |
      (Math.min(255, ((s >>> 8) & 0xff) + ((((d >>> 8) & 0xff) * k) >> 8)) << 8) |
      Math.min(255, (s & 0xff) + (((d & 0xff) * k) >> 8))) >>>
    0
  );
}
