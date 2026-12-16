// One large draw, before composition. The caller has already put all
// the bytes the rasterizer can read in one instance. This includes the
// textures and any retained geometry before the input (arena.keep).
const MAX_WORDS = 1 << 20;

// A hint for whether to save the next result. Read about one word per
// KiB, out of step with common texture strides. No hit depends on it.
function sample(words: Uint32Array, from: number, to: number, hint: number): number {
  const step = to - from < 256 ? 1 : 251;
  for (let i = from; i < to; i += step) {
    hint = Math.imul(hint ^ (words[i] as number), 16777619);
  }

  return hint;
}

export class RasterResult {
  private saved = new Uint32Array(0);
  private first = -1;
  private kept = 0;
  private input = -1;
  private end = -1;
  private count = 0;
  private probe = 0;
  private hint = 0;
  private repeats = 0;
  private threshold = 1;
  pixels = this.saved;
  ready = false;

  /** Whether to draw into pixels, or use them again if ready. Offsets in words. */
  prepare(
    words: Uint32Array,
    first: number,
    kept: number,
    input: number,
    end: number,
    pixels: number,
  ): boolean {
    const length = end - first;
    const total = length + pixels;
    if (total > MAX_WORDS) {
      return false;
    }

    // Compare every input word, including the target and all addresses.
    // The padding and allocation header between the two blocks can
    // change between draws and are never read by the rasterizer.
    const sameLayout =
      this.first === first &&
      this.kept === kept &&
      this.input === input &&
      this.end === end &&
      this.count === pixels;
    if (!sameLayout) {
      this.first = first;
      this.kept = kept;
      this.input = input;
      this.end = end;
      this.count = pixels;
      this.probe = end - 1;
    } else if (
      this.ready &&
      this.same(words, input, end) &&
      this.same(words, first, first + kept)
    ) {
      this.threshold = 1;
      return true;
    }

    // Wait for a likely repeat before allocating or copying. Sample
    // the last differing word too, e.g. a moving shape's translation.
    let hint = sample(words, input, end, words[this.probe] as number);
    hint = sample(words, first, first + kept, hint);
    if (!sameLayout || this.ready || this.hint !== hint) {
      this.hint = hint;
      this.repeats = 0;
      this.ready = false;
      return false;
    }

    // A pose held for just two draws can keep paying for a snapshot
    // on its last draw. Require a longer run after each unused save.
    if (++this.repeats < this.threshold) {
      return false;
    }

    this.threshold = Math.min(8, this.threshold + 1);
    if (this.saved.length < total) {
      try {
        this.saved = new Uint32Array(2 ** Math.ceil(Math.log2(total)));
      } catch {
        // A draw that fits without the cache can still go ahead.
        return false;
      }
    }

    this.saved.set(words.subarray(first, end));
    this.pixels = this.saved.subarray(length, total);

    return true;
  }

  private same(words: Uint32Array, from: number, to: number): boolean {
    const { saved, first } = this;
    for (let i = from; i < to; i++) {
      if (saved[i - first] !== words[i]) {
        this.probe = i;
        return false;
      }
    }

    return true;
  }
}
