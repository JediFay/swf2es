// Whether the CPU takes the draws past one thread's ceiling, where threads
// share its bands. WebGL has them till it proves slow, and again once the
// CPU proves slower. Kept for the drawer rather than by object, as a
// script may draw a new object each time.

/** The draws a side is judged by, enough to pass over the first shaders' links. */
const DRAWS = 6;
/**
 * The ms a sample WebGL takes, its pixels read back, from which it is slow:
 * 32 ms at one thread's ceiling. SwiftShader takes over twice that, and a
 * GPU less, so that a machine with one spends no draw on finding out.
 */
const SLOW = 1 / (192 * 1024);

export class LargeDraws {
  /** The ms a sample of each side's last draws, 0 till there were as many. */
  private readonly webgl = new Float64Array(DRAWS);
  private readonly raster = new Float64Array(DRAWS);
  private draws = 0;
  private rasterDraws = 0;

  /**
   * Whether WebGL's fastest of its last draws was slow, and slower than the
   * middle one of the CPU's: a pause does not send them back, and three slow
   * draws do, whether threads shared them or could not.
   */
  get onCpu(): boolean {
    const webgl = Math.min(...this.webgl);
    return webgl > SLOW && webgl > (this.raster.slice().sort()[DRAWS / 2] as number);
  }

  /** WebGL took `ms` for a draw and its pixels. */
  gpu(samples: number, ms: number): void {
    this.webgl[this.draws++ % DRAWS] = ms / samples;
  }

  /** The CPU took `ms` for one, or Infinity where it could not draw it. */
  cpu(samples: number, ms: number): void {
    this.raster[this.rasterDraws++ % DRAWS] = ms / samples;
  }
}
