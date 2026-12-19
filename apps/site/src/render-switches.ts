// The player's switches, the play page's and the playground's
// (components/RenderSwitches.astro): Enable Stage3D, on by default, as a SWF
// that never asks for a context plays as with it off; Sharp Bitmaps and
// Smooth Animation, off. The viewer's choice is kept for the next visit, on
// either page, once they change one.
import type { Configuration } from "@swf2es/web";

export interface RenderChoices {
  stage3D: boolean;
  sharpBitmaps: boolean;
  interpolate: boolean;
}

const SWITCHES: [keyof RenderChoices, string, boolean][] = [
  ["stage3D", "stage3d", true],
  ["sharpBitmaps", "sharp-bitmaps", false],
  ["interpolate", "interpolate", false],
];

/** Where a choice is kept: "1" on, "0" off, absent for the default. */
const key = (choice: keyof RenderChoices) => `swf2es.site.${choice}`;

function stored(choice: keyof RenderChoices): boolean | null {
  try {
    const value = localStorage.getItem(key(choice));
    return value === null ? null : value === "1";
  } catch {
    return null;
  }
}

function store(choice: keyof RenderChoices, on: boolean): void {
  try {
    localStorage.setItem(key(choice), on ? "1" : "0");
  } catch {
    // Kept for this page alone.
  }
}

/**
 * The page's switches set to the viewer's kept choices, or their defaults,
 * and `changed` told of each the viewer turns; `choices()` reads them as
 * they are now.
 */
export function bindRenderSwitches(changed: (choice: keyof RenderChoices) => void): {
  choices(): RenderChoices;
} {
  const inputs = new Map<keyof RenderChoices, HTMLInputElement>();
  for (const [choice, id, on] of SWITCHES) {
    const input = document.getElementById(id) as HTMLInputElement;
    input.checked = stored(choice) ?? on;
    input.addEventListener("change", () => {
      store(choice, input.checked);
      changed(choice);
    });
    inputs.set(choice, input);
  }

  const checked = (choice: keyof RenderChoices) => inputs.get(choice)?.checked === true;
  return {
    choices: () => ({
      stage3D: checked("stage3D"),
      sharpBitmaps: checked("sharpBitmaps"),
      interpolate: checked("interpolate"),
    }),
  };
}

/** The element's configuration for `choices`: Stage3D's built-in backend, loaded as a SWF asks. */
export function renderConfiguration(
  choices: RenderChoices,
): Pick<Configuration, "stage3D" | "bitmapResolution" | "interpolate"> {
  return {
    stage3D: choices.stage3D ? true : null,
    bitmapResolution: choices.sharpBitmaps ? "display" : "stage",
    interpolate: choices.interpolate,
  };
}
