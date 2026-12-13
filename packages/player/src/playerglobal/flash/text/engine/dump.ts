// Debug XML is built only on demand, from the composition snapshot. No
// live element or display-list reads.
import { wordOnLeft } from "./boundaries.js";
import type { ComposedLine } from "./compose.js";

export const header = "<?xml version='1.0' encoding='UTF-8'?>\n";

function flag(value: boolean): string {
  return value ? "y" : "n";
}

function fixed(value: number): string {
  return value.toFixed(11);
}

function fontName(family: string): string {
  switch (family) {
    case "_serif":
      return "Times New Roman";
    case "_sans":
      return "Arial";
    case "_typewriter":
      return "Courier New";
    default:
      return family
        .replaceAll("&", "&amp;")
        .replaceAll("'", "&apos;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
  }
}

// AIR's XML writes negative integer coordinates one unit towards zero,
// including -0 for -1. This only affects the diagnostic text.
function coordinate(value: number): string {
  return value < 0 && Number.isInteger(value) ? `-${fixed(-value - 1)}` : fixed(value);
}

export function dumpLine(line: ComposedLine, indent: string): string {
  const angle = Number(line.rotation.slice(6));
  let xml = `${indent}<line ascent='${fixed(line.ascent)}' descent='${fixed(line.descent)}' rotation='${angle}'>\n`;
  xml += `${indent}  <elements>\n`;
  let child = 0;
  let index = 0;
  let special = 0;
  let clusters = "";
  let description = "";
  let color = "";
  let previous: object | undefined;
  let onLeft = line.count > 0 && wordOnLeft(line, line.logical(0));
  for (let atom = 0; atom < line.count; atom++) {
    const i = line.logical(atom);
    const graphic = line.graphics?.get(i);
    const x = line.edges[atom];
    if (graphic) {
      xml += `${indent}    <graphic child='${child++}' x='${coordinate(x + line.inset(i))}' y='${coordinate(-graphic.height)}' rotation='${angle}'/>\n`;
    } else {
      // AIR lists elements and numbers graphic children in visual order.
      // Inside an RTL span the format cursors walk backwards.
      while (index && line.runs[index].firstAtom > i) {
        index--;
      }
      while (line.runs[index + 1]?.firstAtom <= i) {
        index++;
      }
      while (special && line.styles && line.styles[special - 1].end > i) {
        special--;
      }
      while (line.styles && line.styles[special]?.end <= i) {
        special++;
      }
      const run = line.runs[index];
      const extra = line.styles?.[special];
      const style = extra && extra.first <= i ? extra : run;
      if (previous !== style) {
        previous = style;
        description = `isEmbedded='n' fontName='${fontName(style.family)}' isBold='${flag(style.bold)}' isItalic='${flag(style.italic)}'`;
        color = style.color.toString(16).padStart(8, "0").toUpperCase();
      }
      const offset = run ? line.starts[i] - line.starts[run.firstAtom] : -1;
      const code = run?.text.codePointAt(offset);
      // Canvas does not expose a glyph index. The default faces number
      // printable ASCII from glyph 3. Use .notdef for other characters.
      let id = 0;
      if (code === undefined) {
        id = 3;
      } else if (code >= 32 && code < 127) {
        id = code - 29;
      }
      const turn = "rotation" in style ? Number(style.rotation.slice(6)) : 0;
      const shift = "shift" in style ? style.shift - line.roman : -style.top - style.ascent;
      const advance = line.edges[atom + 1] - x;
      let pen = x + line.inset(i);
      if (turn === 90) {
        pen += style.size - style.ascent;
      } else if (turn === 180) {
        pen += advance;
      } else if (turn === 270) {
        pen += style.ascent;
      }
      // A CRLF is one cluster but contributes two space glyphs.
      const count = code === undefined && line.starts[i + 1] === line.starts[i] + 2 ? 2 : 1;
      for (let part = 0; part < count; part++) {
        const along = pen + part * advance;
        const dx = angle === 90 || angle === 270 ? -shift : along;
        const dy = angle === 90 || angle === 270 ? along : shift;
        const gx = angle === 180 || angle === 270 ? -dx : dx;
        const gy = angle === 180 || angle === 270 ? -dy : dy;
        xml += `${indent}    <glyph ${description} gid='${id}' pointSize='${fixed(style.size)}' x='${coordinate(gx)}' y='${coordinate(gy)}' rotation='${(angle + turn) % 360}' color='#${color}'/>\n`;
      }
    }
    const right = line.edges[atom + 1];
    const onRight = atom + 1 === line.count || wordOnLeft(line, line.logical(atom + 1));
    clusters += `${indent}    <cluster xLeft='${fixed(x)}' xCenter='${fixed((x + right) / 2)}' xRight='${fixed(right)}' cursorOnLeft='${flag(atom > 0 || line.starts[0] > 0)}' cursorOnRight='y' wordBoundaryOnLeft='${flag(onLeft)}' wordBoundaryOnRight='${flag(onRight)}'/>\n`;
    onLeft = onRight;
  }
  return `${xml}${indent}  </elements>\n${indent}  <clusters>\n${clusters}${indent}  </clusters>\n${indent}</line>\n`;
}
