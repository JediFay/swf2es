import type { Scripting } from "@swf2es/player";
import { installContext3D } from "@swf2es/player/context3d";
import { type Stage3DSurface, stage3DCanvasHost } from "@swf2es/player-hosts/stage3d";
import type { Placement } from "./layout.js";

/** A fresh, exclusively owned surface for each context requested by a player. */
export type Stage3DSurfaceFactory = (slot: number) => Stage3DSurface;

/** A factory loaded when a SWF first requests a context, as a GPU backend imported then. */
export interface Stage3DSurfaceLoader {
  load(): Promise<Stage3DSurfaceFactory>;
}

/**
 * The built-in WebGL 2 backend, `configure({ stage3D: true })`'s: imported
 * as a SWF first asks for a context, from the same build as the element.
 */
export const builtInStage3D: Stage3DSurfaceLoader = {
  load: async () => (await import("./stage3d-webgl.js")).webglStage3D,
};

/**
 * One load's Stage3D layers, below its transparent display-list canvas.
 * Dormant till the SWF's first context is made: no layer in the box, and
 * the box as it was, so that a SWF that never asks for one is shown as
 * with Stage3D off.
 */
export class Stage3DSession {
  private readonly layer = document.createElement("div");
  private readonly slots = new Map<number, { x: number; y: number; visible: boolean }>();
  private readonly host: ReturnType<typeof stage3DCanvasHost>;
  private readonly close: () => void;
  private destroyed = false;
  private x = 0;
  private y = 0;
  private sx = 1;
  private sy = 1;
  private readonly box: HTMLElement;
  private readonly isolation: string;
  /** Whether the layer is in the box, from the first context made (attach). */
  private attached = false;

  constructor(
    box: HTMLElement,
    scripting: Scripting,
    option: true | Stage3DSurfaceFactory | Stage3DSurfaceLoader,
    changed: () => void,
  ) {
    const source = option === true ? builtInStage3D : option;
    this.box = box;
    this.isolation = box.style.isolation;
    this.layer.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:0";
    let create = typeof source === "function" ? source : null;
    // Asked once for this SWF: a failed load leaves its contexts unavailable.
    let loading: Promise<unknown> | null = null;
    const host = stage3DCanvasHost(this.layer, (slot) => (create as Stage3DSurfaceFactory)(slot));
    this.host = host;

    this.close = installContext3D(scripting, {
      ready: () => {
        if (typeof source === "function" || create) {
          return null;
        }

        loading ??= source.load().then((loaded) => {
          create = loaded;
        });
        return loading;
      },
      create: (slot, lifecycle) => {
        const first = !this.attached;
        this.attach();
        let context: ReturnType<typeof host.create>;
        try {
          context = host.create(slot, lifecycle);
        } catch (error) {
          if (first) {
            this.detach();
          }

          throw error;
        }

        this.slots.set(slot, { x: 0, y: 0, visible: true });
        changed();

        return context;
      },
      place: (slot, x, y, visible) => {
        const position = this.slots.get(slot);
        if (position) {
          position.x = x;
          position.y = y;
          position.visible = visible;
          this.place(slot, position);
        }
      },
      remove: (slot) => {
        host.remove(slot);
        if (this.slots.delete(slot) && !this.destroyed) {
          changed();
        }
      },
    });
  }

  /** The layer put in the box, below the display list, as the first context is made. */
  private attach(): void {
    if (this.attached) {
      return;
    }

    this.attached = true;
    // Below the stage's canvas in the box's order as well as by its z-index, as it was when the
    // layer came before the canvas was made.
    this.box.prepend(this.layer);
    // Keep canvases from different overlapping players in separate stacks.
    this.box.style.isolation = "isolate";
  }

  private detach(): void {
    if (!this.attached) {
      return;
    }

    this.attached = false;
    this.layer.remove();
    this.box.style.isolation = this.isolation;
  }

  get active(): boolean {
    return this.slots.size !== 0;
  }

  layout(placed: Placement, width: number, height: number): void {
    this.x = placed.x;
    this.y = placed.y;
    this.sx = placed.width / (width || 1);
    this.sy = placed.height / (height || 1);

    // AIR transforms viewport positions with the stage, but keeps configured
    // back-buffer sizes in pixels instead of scaling the entire surface.
    for (let slot = 0; slot < 4; slot++) {
      const position = this.slots.get(slot);
      if (position) {
        this.place(slot, position);
      }
    }
  }

  private place(slot: number, position: { x: number; y: number; visible: boolean }): void {
    this.host.place(
      slot,
      this.x + position.x * this.sx,
      this.y + position.y * this.sy,
      position.visible,
    );
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    try {
      this.close();
    } finally {
      this.detach();
    }
  }
}
