// Implicit levels for horizontal lines, following Unicode UAX #9 W1-W7,
// N1-N2, I1-I2 and L2. Work in logical atom order until reordering the
// resulting levels. Keep runs and character offsets in logical order.
import type { ComposedLine } from "./compose.js";

const L = 0;
const R = 1;
const AL = 2;
const EN = 3;
const AN = 4;
const ES = 5;
const CS = 6;
const ET = 7;
const NEUTRAL = 8;
const SEPARATOR = 9;
const rtl =
  /[\u0590-\u08ff\u200f\u202b\u202e\u2067\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1eeff}]/u;
const letter = /\p{Letter}/u;

function kind(code: number): number {
  if ((code | 32) >= 97 && (code | 32) <= 122) {
    return L;
  }
  if (code >= 48 && code <= 57) {
    return EN;
  }
  switch (code) {
    case 9:
    case 10:
    case 13:
    case 0x2028:
    case 0x2029:
      return SEPARATOR;
    case 43:
    case 45:
      return ES;
    case 46:
    case 44:
    case 58:
    case 47:
    case 0x60c:
      return CS;
    case 35:
    case 36:
    case 37:
      return ET;
    case 0x200f:
      return R;
    case 0x200e:
      return L;
  }
  if (code < 128) {
    return NEUTRAL;
  }
  if (code >= 0x660 && code <= 0x669) {
    return AN;
  }
  if (code >= 0x6f0 && code <= 0x6f9) {
    return EN;
  }
  const char = String.fromCodePoint(code);
  if (!letter.test(char)) {
    return NEUTRAL;
  }
  if (!rtl.test(char)) {
    return L;
  }
  return (code >= 0x600 && code <= 0x8ff) || (code >= 0xfb50 && code < 0xff00) ? AL : R;
}

// Treat a run of European digits after Latin text as L. After Hebrew
// or Arabic it retains its own left-to-right order within the RTL run.
function resolve(types: Uint8Array, base: number): void {
  const direction = base & 1;
  let strong = direction;
  for (let i = 0; i < types.length; i++) {
    const type = types[i];
    if (type <= AL) {
      strong = type;
      if (type === AL) {
        types[i] = R;
      }
    } else if (type === EN && strong === AL) {
      types[i] = AN;
    }
  }

  for (let i = 1; i + 1 < types.length; i++) {
    const previous = types[i - 1];
    if (
      types[i + 1] === previous &&
      ((types[i] === CS && (previous === AN || previous === EN)) ||
        (types[i] === ES && previous === EN))
    ) {
      types[i] = previous;
    }
  }
  for (let i = 0; i < types.length; i++) {
    if (types[i] === ET) {
      const start = i;
      while (types[i + 1] === ET) {
        i++;
      }
      if (types[start - 1] === EN || types[i + 1] === EN) {
        types.fill(EN, start, i + 1);
      }
    }
  }

  strong = direction;
  let previous = direction;
  let start = 0;
  for (let i = 0; i <= types.length; i++) {
    let type = i === types.length ? direction : types[i];
    if (type >= ES && type !== SEPARATOR) {
      continue;
    }
    if (type === SEPARATOR) {
      type = direction;
    } else if (type === L || type === R) {
      strong = type;
    } else if (type === EN && strong === L) {
      type = L;
    }

    const next = type === L ? L : R;
    if (i > start) {
      const resolved = next === previous ? next : direction;
      types.fill(base + (resolved ^ direction), start, i);
    }
    if (i < types.length) {
      types[i] = type === R ? base | 1 : (base + (type === L ? 1 : 2)) & ~1;
    }
    start = i + 1;
    previous = next;
  }
}

export interface Direction {
  levels: Uint8Array;
  logical: Uint32Array;
  visual: Uint32Array;
  mirrorEnd: number;
}

export function reorder(line: ComposedLine, level: number): void {
  // AIR only takes explicit levels above 1 into account for bidi text.
  if (level !== 1 && !line.runs.some(hasRtl)) {
    return;
  }
  const base = level & 127;
  const count = line.count;
  const levels = new Uint8Array(count).fill(SEPARATOR);
  if (line.graphics) {
    for (const index of line.graphics.keys()) {
      levels[index] = NEUTRAL;
    }
  }
  let trailing = 0;
  let segment = 0;
  let embedding = base;
  let override = false;
  let stack: number[] | undefined;
  for (const run of line.runs) {
    const start = line.starts[run.firstAtom];
    for (let i = run.firstAtom; i < count && line.starts[i] - start < run.text.length; i++) {
      const code = run.text.codePointAt(line.starts[i] - start) ?? 0;
      if (code !== 32 && code !== 0x3000) {
        trailing = i + 1;
      }
      // AIR keeps embedding and override controls as atoms at the level
      // they enter. Resolve each intervening segment independently.
      if (code >= 0x202a && code <= 0x202e) {
        resolve(levels.subarray(segment, i), embedding);
        segment = i + 1;
        if (code === 0x202c) {
          const saved = stack?.pop() ?? base;
          embedding = saved & 127;
          override = saved > 127;
        } else if (level <= 125) {
          const odd = code === 0x202b || code === 0x202e;
          const next = odd ? (embedding + 1) | 1 : (embedding + 2) & ~1;
          if (next <= 125) {
            stack ??= [];
            stack.push(embedding | (override ? 128 : 0));
            embedding = next;
            override = code >= 0x202d;
          }
        }
        levels[i] = embedding;
      } else {
        levels[i] = override ? embedding & 1 : kind(code);
      }
    }
  }
  resolve(segment === 0 ? levels : levels.subarray(segment), embedding);
  // Trailing whitespace is reset to direction alone, including on a
  // block whose numeric bidiLevel is higher than 1.
  if (line.graphics) {
    for (const index of line.graphics.keys()) {
      trailing = Math.max(trailing, index + 1);
    }
  }
  levels.fill(base & 1, trailing);

  const logical = new Uint32Array(count);
  const visual = new Uint32Array(count);
  let lowest = 127;
  let highest = 0;
  for (let i = 0; i < count; i++) {
    logical[i] = i;
    const value = levels[i] & 127;
    levels[i] = value;
    if (i < trailing && value & 1) {
      lowest = Math.min(lowest, value);
    }
    highest = Math.max(highest, value);
  }
  for (let threshold = highest; threshold >= lowest; threshold--) {
    for (let i = 0; i < trailing; i++) {
      if (levels[i] < threshold) {
        continue;
      }
      let first = i;
      while (i + 1 < trailing && levels[i + 1] >= threshold) {
        i++;
      }
      for (let last = i; first < last; first++, last--) {
        const tmp = logical[first];
        logical[first] = logical[last];
        logical[last] = tmp;
      }
    }
  }

  if (base & 1 && trailing < count) {
    logical.copyWithin(count - trailing, 0, trailing);
    for (let i = 0; i < count - trailing; i++) {
      logical[i] = count - i - 1;
    }
  }

  // A trailing tab resets its direction but still contributes to the
  // width. Only atoms beyond the measured width hang outside mirrors.
  let mirrorEnd = count;
  while (mirrorEnd && line.edges[mirrorEnd - 1] >= line.width) {
    mirrorEnd--;
  }
  // In RTL the hanging atoms are on the left of the line's origin.
  const edges = [base & 1 ? line.width - line.edges[count] : 0];
  for (let i = 0; i < count; i++) {
    const source = logical[i];
    visual[source] = i;
    edges.push(edges[i] + (line.edges[source + 1] - line.edges[source]));
  }
  // A format can straddle two directional runs. Their glyphs may
  // end up separated by text in a different format. Place each piece
  // independently, leaving the glyphs within it in canvas input order.
  const runs: typeof line.runs = [];
  for (const run of line.runs) {
    const start = line.starts[run.firstAtom];
    const end = start + run.text.length;
    const tracking = run.x - line.edges[run.firstAtom] - line.inset(run.firstAtom);
    let first = run.firstAtom;
    while (first < count && line.starts[first] < end) {
      let next = first + 1;
      while (next < count && line.starts[next] < end && levels[next] === levels[first]) {
        next++;
      }
      const left = Math.min(visual[first], visual[next - 1]);
      const x = edges[left] + tracking + line.inset(logical[left], levels[first]);
      if (first === run.firstAtom && line.starts[next] >= end) {
        run.x = x;
        run.rtl = (levels[first] & 1) !== 0;
        runs.push(run);
        break;
      }
      const from = line.starts[first] - start;
      const to = line.starts[next] - start;
      const pens = run.pens.slice(from, to);
      for (let j = 0; j < pens.length; j++) {
        pens[j] -= run.pens[from];
      }
      runs.push({
        ...run,
        firstAtom: first,
        rtl: (levels[first] & 1) !== 0,
        x,
        pens,
        text: run.text.slice(from, to),
      });
      first = next;
    }
  }
  line.runs = runs;
  line.edges = edges;
  line.bidi = { levels, logical, visual, mirrorEnd };
}

function hasRtl(run: { text: string }): boolean {
  return rtl.test(run.text);
}
