// Device faces as measured by ElementFormat.getFontMetrics in AIR at
// 2048 px. Canvas measures the drawn glyphs, but doesn't expose these
// typographic metrics. Keep the ratios here so composition and script
// queries agree, without constructing FontMetrics on the layout path.
function face(
  ascent: number,
  descent: number,
  gap: number,
  underline: number,
  thickness: number,
  sub: number,
  sup: number,
  strike = -530,
  weight = 102,
  scale = 1331,
) {
  return {
    // AIR takes the midpoint in whole font units before scaling.
    center: Math.trunc((descent - ascent) / 2) / 2048,
    ascent: ascent / 2048,
    descent: descent / 2048,
    gap: gap / 2048,
    underline: underline / 2048,
    thickness: thickness / 2048,
    sub: sub / 2048,
    sup: sup / 2048,
    scale: scale / 2048,
    strike: strike / 2048,
    weight: weight / 2048,
  };
}

const serif = face(1420, 442, 307, 223, 100, 293, -928);
const serifItalic = face(1422, 442, 307, 223, 100, 293, -928);
const serifBold = face(1387, 442, 307, 223, 195, 293, -928);
const sans = face(1491, 431, 307, 217, 150, 283, -977);
const sansItalic = face(1491, 425, 307, 217, 150, 283, -977);
const sansBold = face(1491, 431, 307, 217, 215, 283, -977);
const mono = face(1255, 386, 0, 477, 84, 285, -865);
const monoBold = face(1297, 428, 0, 477, 205, 285, -865);
const verdana = face(1566, 423, 202, 180, 120, 293, -928, -679, 120);
const verdanaBold = face(1566, 423, 202, 139, 211, 293, -928, -773, 211);
const dejavuSans = face(1556, 492, 410, 40, 90, 286, -983, -530, 102, 1433);

// A missing face reports generic metrics. Text composed with that same
// description uses a substitute face instead.
const missing = {
  center: -0.178,
  ascent: 0.678,
  descent: 0.322,
  gap: 0.2,
  underline: 0.075,
  thickness: 0.05,
  sub: 0.075,
  sup: -0.35,
  scale: 0.6,
  strike: -0.237,
  weight: 0.05,
};

export interface Font {
  fontName: string;
  fontLookup: string;
  fontWeight: string;
  fontPosture: string;
  resolvedFamily?: string;
  face?: typeof serif;
}

// Resolve a comma-separated fallback list just once per description.
// The setter clears both fields if an unlocked description changes.
function resolve(font: Font): void {
  const bold = font.fontWeight === "bold";
  const italic = font.fontPosture === "italic";
  const name = font.fontName;
  if (font.fontLookup !== "embeddedCFF") {
    if (!name.includes(",")) {
      const key = name === "_serif" ? name : name.toLowerCase();
      const face = lookup(key, bold, italic);
      font.resolvedFamily = face && key.startsWith("_") ? key : name;
      font.face = face ?? missing;
      return;
    }

    for (const entry of name.split(",")) {
      const family = entry.trim();
      const key = family.toLowerCase();
      const face = lookup(key, bold, italic);
      if (face) {
        font.resolvedFamily = key.startsWith("_") ? key : family;
        font.face = face;
        return;
      }
    }
  }

  font.resolvedFamily = "_serif";
  font.face = missing;
}

export function deviceFamily(font?: Font): string {
  if (font && !font.face) {
    resolve(font);
  }

  return font?.resolvedFamily ?? "_serif";
}

export function faceMetrics(font?: Font, substitute = true): typeof serif {
  if (!font) {
    return serif;
  }
  if (!font.face) {
    resolve(font);
  }

  if (substitute && font.face === missing) {
    return times(font.fontWeight === "bold", font.fontPosture === "italic");
  }

  return font.face ?? missing;
}

function times(bold: boolean, italic: boolean) {
  if (bold) {
    return serifBold;
  }

  return italic ? serifItalic : serif;
}

function lookup(family: string, bold: boolean, italic: boolean) {
  switch (family) {
    case "_serif":
    case "times new roman":
      return times(bold, italic);
    case "_sans":
    case "arial":
      if (bold) {
        return sansBold;
      }

      return italic ? sansItalic : sans;
    case "_typewriter":
    case "courier new":
      return bold ? monoBold : mono;
    case "verdana":
      return bold ? verdanaBold : verdana;
    case "dejavu sans":
      return dejavuSans;
    default:
      return undefined;
  }
}

export function baselinePosition(
  name: string,
  line: { ascent: number; descent: number; center: number },
): number {
  switch (name) {
    case "ascent":
    case "ideographicTop":
      return -line.ascent;
    case "descent":
    case "ideographicBottom":
      return line.descent;
    case "ideographicCenter":
      return line.center;
    default:
      return 0;
  }
}
