// What the element shows over its player while a SWF loads, until it
// plays or fails: swf2es's mark and a bar of the SWF's bytes by default,
// as Ruffle shows its splash. It fades in as a whole only once a load has
// taken DELAY, so a fast load shows nothing, on the stage's colour once
// the SWF is read, and on nothing under wmode="transparent". A page gives
// its own in markup, as the element's child in slot="loading-screen",
// which the default gives way to and which keeps the page's CSS, or as a
// factory in configure({ loadingScreen }) that fills a container in the
// element's shadow root for each load and hears its progress.
import { guarded } from "./logging.js";

/** What a page's loading screen is told as a load goes on. */
export interface LoadingScreen {
  /** The SWF's bytes so far, and their total, 0 where it is unknown. */
  progress?(loaded: number, total: number): void;
  /** The SWF plays, failed or gave way to another load: its container goes after this. */
  remove?(): void;
}

/**
 * A page's loading screen: given an empty container over the player for
 * each load, in the element's shadow root, where the page's CSS does not
 * reach (inline styles or adoptedStyleSheets do), and the screen that
 * hears that load's progress.
 */
export type LoadingScreenFactory = (container: HTMLElement) => LoadingScreen | undefined;

/** How long a load goes before its screen fades in, in ms. */
const DELAY = 150;

/**
 * Its look, which a page may change through custom properties on the
 * element: `--swf2es-loading-screen-background` (the stage's colour by
 * default), `--swf2es-loading-screen-color` (dark or light against it) and
 * `--swf2es-loading-screen-accent`, the bar's. The bar follows
 * `--swf2es-progress`, 0 to 1; where the total is unknown it runs to and fro.
 */
export const LOADING_SCREEN_STYLE =
  " .loading { position: absolute; inset: 0; z-index: 4; display: grid; color-scheme: light dark;" +
  " background: var(--swf2es-loading-screen-background, var(--swf2es-stage, Canvas));" +
  " color: var(--swf2es-loading-screen-color, var(--swf2es-stage-ink, CanvasText));" +
  ` animation: swf2es-appear 0.2s ${DELAY}ms both }` +
  " .loading[hidden] { display: none }" +
  " .loading[data-transparent] { background: var(--swf2es-loading-screen-background, transparent) }" +
  " .loading > slot > .custom { display: grid }" +
  " .splash { place-self: center; display: flex; flex-direction: column; align-items: center;" +
  " gap: 12px; font: 600 18px system-ui, sans-serif }" +
  " .splash .mark { display: flex; align-items: center; gap: 10px }" +
  " .splash svg { width: 40px; height: 40px; flex: none }" +
  " .splash .bar { position: relative; width: 160px; height: 6px; box-sizing: border-box;" +
  " border: 1px solid var(--swf2es-loading-screen-accent, #1f5fbf); border-radius: 3px;" +
  " overflow: hidden }" +
  " .splash .bar > div { position: absolute; inset: 0; transform-origin: left;" +
  " transform: scaleX(var(--swf2es-progress, 0));" +
  " background: var(--swf2es-loading-screen-accent, #1f5fbf) }" +
  " .loading[data-total=unknown] .splash .bar > div { transform: scaleX(0.3);" +
  " animation: swf2es-sweep 1.2s ease-in-out infinite alternate }" +
  " @keyframes swf2es-appear { from { opacity: 0 } }" +
  " @keyframes swf2es-sweep { from { translate: -30% } to { translate: 100% } }" +
  // Still nothing before the delay, then there at once.
  " @media (prefers-reduced-motion: reduce) { .loading { animation-duration: 1ms }" +
  " .loading[data-total=unknown] .splash .bar > div { animation: none } }";

const SVG = "http://www.w3.org/2000/svg";

/** swf2es's mark, the site's icon; made node by node, which a page's Trusted Types allow. */
function mark(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 32 32");
  svg.setAttribute("aria-hidden", "true");
  const square = document.createElementNS(SVG, "rect");
  for (const [name, value] of [
    ["width", "32"],
    ["height", "32"],
    ["rx", "6"],
    ["fill", "#1f5fbf"],
  ]) {
    square.setAttribute(name, value);
  }

  svg.append(square);
  for (const [d, width] of [
    ["M9 23c6 0 6-14 14-14", "3.5"],
    ["M11 16h9", "3"],
  ]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#fff");
    path.setAttribute("stroke-width", width);
    path.setAttribute("stroke-linecap", "round");
    svg.append(path);
  }

  return svg;
}

/** The default: the mark, the name and the bar, which is the progressbar a screen reader hears. */
function splash(): { box: HTMLDivElement; bar: HTMLDivElement } {
  const box = document.createElement("div");
  box.className = "splash";
  const name = document.createElement("div");
  name.className = "mark";
  const label = document.createElement("span");
  label.textContent = "swf2es";
  name.append(mark(), label);
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Loading");
  bar.append(document.createElement("div"));
  box.append(name, bar);
  return { box, bar };
}

/** Text that reads on `rgb`: dark on a light colour, light on a dark one. */
function ink(rgb: number): string {
  const luma = 0.299 * ((rgb >> 16) & 255) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255);
  return luma > 140 ? "#1a1a1a" : "#f2f2f2";
}

export class LoadingOverlay {
  readonly #root: HTMLDivElement;
  readonly #slot: HTMLSlotElement;
  /** The default's bar, null while a page's factory fills the slot's fallback. */
  #bar: HTMLDivElement | null = null;
  /** The page's screen of the load showing, null for the default's or none. */
  #screen: LoadingScreen | null = null;
  /** Whether the slot holds the load's view, shown or concealed, kept until the load ends. */
  #view = false;
  /** The bytes told so far, for a screen shown once the load is under way. */
  #loaded = 0;
  #total = 0;

  /** Over the player, in `parent`, the element's shadow root. */
  constructor(parent: Node) {
    const root = document.createElement("div");
    root.className = "loading";
    root.hidden = true;
    root.setAttribute("part", "loading-screen");
    this.#slot = document.createElement("slot");
    this.#slot.name = "loading-screen";
    root.append(this.#slot);
    parent.appendChild(root);
    this.#root = root;
  }

  /**
   * Shown for a load: the page's child in the slot, else `factory`'s, else
   * the default; `fresh` for a new load, else the one under way, its bytes
   * so far kept and the view it concealed shown again, so that a factory is
   * called once a load.
   */
  show(factory: LoadingScreenFactory | null, fresh: boolean): void {
    if (!fresh && this.#view) {
      this.#root.hidden = false;
      this.progress(this.#loaded, this.#total);
      return;
    }

    this.#close();
    if (fresh) {
      this.#loaded = 0;
      this.#total = 0;
    }

    const custom = factory !== null && this.#slot.assignedNodes().length === 0;
    if (custom) {
      const container = document.createElement("div");
      container.className = "custom";
      this.#slot.replaceChildren(container);
      this.#bar = null;
      this.#root.hidden = false;
      this.#screen = guarded(() => factory(container)) ?? null;
    } else {
      const { box, bar } = splash();
      this.#slot.replaceChildren(box);
      this.#bar = bar;
      this.#root.hidden = false;
    }

    this.#view = true;
    this.progress(this.#loaded, this.#total);
  }

  /** The stage's colour under the screen, 0xRRGGBB, "transparent", or null for the browser's. */
  stage(color: number | "transparent" | null): void {
    const style = this.#root.style;
    this.#root.toggleAttribute("data-transparent", color === "transparent");
    if (typeof color === "number") {
      style.setProperty("--swf2es-stage", `#${color.toString(16).padStart(6, "0")}`);
      style.setProperty("--swf2es-stage-ink", ink(color));
    } else {
      style.removeProperty("--swf2es-stage");
      style.removeProperty("--swf2es-stage-ink");
    }
  }

  progress(loaded: number, total: number): void {
    this.#loaded = loaded;
    this.#total = total;
    if (this.#root.hidden) {
      return;
    }

    const known = total > 0;
    this.#root.dataset.total = known ? "known" : "unknown";
    this.#root.style.setProperty(
      "--swf2es-progress",
      known ? String(Math.min(1, loaded / total)) : "0",
    );
    if (known) {
      this.#bar?.setAttribute("aria-valuenow", String(Math.round((100 * loaded) / total)));
    } else {
      this.#bar?.removeAttribute("aria-valuenow");
    }

    const screen = this.#screen;
    if (screen?.progress) {
      guarded(() => screen.progress?.(loaded, total));
    }
  }

  /** Whether it shows, for a load that has yet to play. */
  get shown(): boolean {
    return !this.#root.hidden;
  }

  /** Hidden for the rest of a load, its view kept for show() to bring back. */
  conceal(): void {
    this.#root.hidden = true;
  }

  /** Gone with its load: the page's screen told so, and its view let go. */
  hide(): void {
    if (!this.#view) {
      return;
    }

    this.#close();
    this.#view = false;
    this.#root.hidden = true;
    this.#slot.replaceChildren();
    this.#bar = null;
  }

  /** The page's screen told it goes. */
  #close(): void {
    const screen = this.#screen;
    this.#screen = null;
    if (screen?.remove) {
      guarded(() => screen.remove?.());
    }
  }
}
