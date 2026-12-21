// What the element shows over its player while a SWF loads, until it
// plays or fails: swf2es's mark and a bar of the SWF's bytes by default,
// as Ruffle shows its own. A page gives its own in markup, as the
// element's child in slot="loader", which the default gives way to, or as
// a factory in configure({ loader }) that fills a container for each load
// and hears its progress; `loader: false` or the element's loader="false"
// shows nothing. Both of the page's live in the element's light DOM, so
// that the page's CSS reaches them, and fill the player's box.

/** What a page's loader is told as a load goes on. */
export interface LoaderView {
  /** The SWF's bytes so far, and their total, 0 where the server gave none. */
  progress?(loaded: number, total: number): void;
  /** The SWF plays, failed or gave way to another load: its container goes after this. */
  remove?(): void;
}

/**
 * A page's loader: given an empty container over the player for each load,
 * the element's child in slot="loader", which it fills as it likes, and
 * the view that hears that load's progress.
 */
export type LoaderFactory = (container: HTMLElement) => LoaderView | undefined;

/**
 * Its look, which a page may change through custom properties on the
 * element: `--swf2es-loader-background` (the element's bgcolor where none
 * is given), `--swf2es-loader-color` and `--swf2es-loader-accent`, the bar's. By default the browser's light or dark
 * colours. The bar follows `--swf2es-progress`, 0 to 1, which the element
 * sets as the bytes come; where the total is unknown it runs to and fro.
 */
export const LOADER_STYLE =
  " .loader { position: absolute; inset: 0; z-index: 4; display: grid; color-scheme: light dark;" +
  " background: var(--swf2es-loader-background, var(--swf2es-bgcolor, Canvas));" +
  " color: var(--swf2es-loader-color, CanvasText) }" +
  " .loader[hidden] { display: none }" +
  " .splash { place-self: center; display: flex; flex-direction: column; align-items: center;" +
  " gap: 12px;" +
  " font: 600 18px system-ui, sans-serif; animation: swf2es-appear 0.2s 0.15s both }" +
  " .splash .mark { display: flex; align-items: center; gap: 10px }" +
  " .splash svg { width: 40px; height: 40px; flex: none }" +
  " .splash .bar { position: relative; width: 160px; height: 6px; box-sizing: border-box;" +
  " border: 1px solid var(--swf2es-loader-accent, #1f5fbf); border-radius: 3px; overflow: hidden }" +
  " .splash .bar > div { position: absolute; inset: 0; transform-origin: left;" +
  " transform: scaleX(var(--swf2es-progress, 0)); background: var(--swf2es-loader-accent, #1f5fbf) }" +
  " .loader[data-total=unknown] .splash .bar > div { transform: scaleX(0.3);" +
  " animation: swf2es-sweep 1.2s ease-in-out infinite alternate }" +
  " @keyframes swf2es-appear { from { opacity: 0 } }" +
  " @keyframes swf2es-sweep { from { translate: -30% } to { translate: 100% } }" +
  " @media (prefers-reduced-motion: reduce) { .splash { animation: none }" +
  " .loader[data-total=unknown] .splash .bar > div { animation: none } }";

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

/** The default: the mark, the name and the bar. */
function splash(): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "splash";
  const name = document.createElement("div");
  name.className = "mark";
  const label = document.createElement("span");
  label.textContent = "swf2es";
  name.append(mark(), label);
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.append(document.createElement("div"));
  box.append(name, bar);
  return box;
}

export class LoadingScreen {
  readonly #host: HTMLElement;
  readonly #root: HTMLDivElement;
  readonly #slot: HTMLSlotElement;
  /** The page's view of the load showing, null for the default's or none. */
  #view: LoaderView | null = null;
  /** The container a factory filled, in the host's slot, null where none did. */
  #container: HTMLDivElement | null = null;

  /** Over the player in `parent`, the shadow root of `host`, the element. */
  constructor(host: HTMLElement, parent: Node) {
    this.#host = host;
    const root = document.createElement("div");
    root.className = "loader";
    root.hidden = true;
    root.setAttribute("part", "loader");
    root.setAttribute("role", "progressbar");
    root.setAttribute("aria-label", "Loading");
    this.#slot = document.createElement("slot");
    this.#slot.name = "loader";
    root.append(this.#slot);
    parent.appendChild(root);
    this.#root = root;
  }

  /**
   * Shown for a new load: the page's child in the slot, else `factory`'s,
   * else the default, on `background`, the element's bgcolor, where given.
   */
  show(factory: LoaderFactory | null, background: number | null): void {
    this.#close();
    if (background === null) {
      this.#root.style.removeProperty("--swf2es-bgcolor");
    } else {
      this.#root.style.setProperty(
        "--swf2es-bgcolor",
        `#${background.toString(16).padStart(6, "0")}`,
      );
    }

    this.#slot.replaceChildren(splash());
    this.progress(0, 0);
    this.#root.hidden = false;
    if (factory && !this.#slotted()) {
      const container = document.createElement("div");
      container.slot = "loader";
      this.#host.appendChild(container);
      this.#container = container;
      this.#view = guarded(() => factory(container)) ?? null;
    }
  }

  /** Whether the page put a loader of its own in the slot. */
  #slotted(): boolean {
    for (const child of this.#host.children) {
      if (child.slot === "loader") {
        return true;
      }
    }

    return false;
  }

  progress(loaded: number, total: number): void {
    const known = total > 0;
    this.#root.dataset.total = known ? "known" : "unknown";
    this.#root.style.setProperty(
      "--swf2es-progress",
      known ? String(Math.min(1, loaded / total)) : "0",
    );
    if (known) {
      this.#root.setAttribute("aria-valuenow", String(Math.round((100 * loaded) / total)));
    } else {
      this.#root.removeAttribute("aria-valuenow");
    }

    const view = this.#view;
    if (view?.progress) {
      guarded(() => view.progress?.(loaded, total));
    }
  }

  /** Whether it shows, for a load that has yet to play. */
  get shown(): boolean {
    return !this.#root.hidden;
  }

  hide(): void {
    if (this.#root.hidden) {
      return;
    }

    this.#close();
    this.#root.hidden = true;
    this.#slot.replaceChildren();
  }

  /** The page's view told it goes, and its container taken away. */
  #close(): void {
    const view = this.#view;
    this.#view = null;
    if (view?.remove) {
      guarded(() => view.remove?.());
    }

    this.#container?.remove();
    this.#container = null;
  }
}

/** What the page's code gives back, an error it throws reported as uncaught without stopping the load. */
function guarded<T>(call: () => T): T | undefined {
  try {
    return call();
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
    return undefined;
  }
}
