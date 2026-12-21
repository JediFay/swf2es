// --raster-threads=N, for one run: how many threads besides the page's draw
// large BitmapData draws (docs/cpu-raster.md, "Threads"). Without it the
// page takes one fewer than the machine's cores, 3 at most
// (@swf2es/player-hosts' webRasterThreads). The pixels are the same however
// many draw.

/**
 * The most it takes: past 7 a draw gains little, as docs/cpu-raster.md
 * measured, and each thread costs up to 18 MB.
 */
const MOST = 16;

/**
 * --raster-threads' count from `argv`, the last given winning, or null for
 * none given; an error for one that does not read.
 */
export function rasterThreadsArgument(
  argv: readonly string[],
): { rasterThreads: number | null } | { error: string } {
  let rasterThreads: number | null = null;
  for (const arg of argv) {
    const match = /^--raster-threads(=(.*))?$/i.exec(arg);
    if (!match) {
      continue;
    }

    const value = (match[2] ?? "").trim();
    const count = Number(value);
    if (!/^\d+$/.test(value) || count > MOST) {
      return {
        error: `--raster-threads takes a whole number from 0 to ${MOST}, as --raster-threads=3, not ${JSON.stringify(match[2] ?? "")}`,
      };
    }

    rasterThreads = count;
  }

  return { rasterThreads };
}
