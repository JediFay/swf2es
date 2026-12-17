// The pointer, touches and wheel on the renderer's canvas, taken to the
// player's stage from the browser's events themselves: Flash's display
// list chooses the target, and the same rules hold for moves outside the
// canvas, releases outside it, touches, the wheel, the cursor and the menu.
import { canvasPoint, wheelLines } from "../input/canvas.js";
import type { PointerState } from "../input/pointer.js";
import type { TouchState } from "../input/touch.js";
import type { Player } from "../player.js";
import { bindContextMenu } from "./context-menu.js";
import { bindMouseLock } from "./mouse-lock.js";

/** The part of the stage the canvas shows, read as each event comes, as the view may be zoomed. */
export interface ShownStage {
  readonly bounds: { x: number; y: number; width: number; height: number };
}

/** The bit of PointerEvent.buttons for each PointerEvent.button: left, middle, right, back, forward. */
const BUTTON_BITS = [1, 4, 2, 8, 16];

/**
 * The mouse, touches and wheel on `canvas` to `player`'s stage, of which
 * the canvas shows `shown`; what undoes it. An event over the canvas
 * counts where the canvas is its target: over an element on
 * top of it, as a menu or a host's control, it is outside.
 */
export function bindCanvasPointer(
  canvas: HTMLCanvasElement,
  player: Player,
  shown: ShownStage,
): () => void {
  const page = canvas.ownerDocument.defaultView as Window;
  const pointer = player.pointer;
  const fullScreen = player.scripting?.fullScreen;
  const unbindLock = fullScreen && bindMouseLock(canvas, fullScreen);
  // Live: read once, it follows the element's style as the page changes it.
  const style = page.getComputedStyle(canvas);
  // A point on the stage, a touch's size there, and whether it is over the canvas's pixels.
  const at: [x: number, y: number, width: number, height: number, inside: boolean] = [
    0,
    0,
    0,
    0,
    false,
  ];
  const place = (e: MouseEvent, w = 0, h = 0) => {
    const [cx, cy, sx, sy] = canvasPoint(canvas, style, e.clientX, e.clientY);
    const bounds = shown.bounds;
    const kx = bounds.width / canvas.width;
    const ky = bounds.height / canvas.height;
    at[0] = cx * kx + bounds.x;
    at[1] = cy * ky + bounds.y;
    at[2] = (w / sx) * kx;
    at[3] = (h / sy) * ky;
    // Its first target, the canvas itself where it is in a shadow root, whose host the page's
    // listeners see as the target.
    at[4] =
      e.composedPath()[0] === canvas &&
      ((fullScreen?.mouseLock && (e as PointerEvent).pointerType === "mouse") ||
        (cx >= 0 && cy >= 0 && cx < canvas.width && cy < canvas.height));
    return at;
  };

  // A move is posted, handled when the player next advances or before the
  // next press, release, leave or key; a frame callback of its own handles
  // it where the host does not advance (a paused player, say).
  let frame = 0;
  const flushSoon = () => {
    frame ||= page.requestAnimationFrame(() => {
      frame = 0;
      player.pointer?.flush();
      player.touch?.flush();
    });
  };
  const unbindMenu = bindContextMenu(
    canvas,
    player,
    (e) => {
      const [x, y] = place(e);
      return [x, y];
    },
    () => shown.bounds,
    (x, y) => {
      // The inverse of place: where a point on the stage is in the page.
      const [x0, y0, sx, sy] = canvasPoint(canvas, style, 0, 0);
      const bounds = shown.bounds;
      const cx = ((x - bounds.x) * canvas.width) / bounds.width;
      const cy = ((y - bounds.y) * canvas.height) / bounds.height;
      return [(cx - x0) * sx, (cy - y0) * sy];
    },
  );

  // Each touch's last point, which a cancel, whose own may be anywhere, ends at.
  const touches = new Map<number, TouchState>();
  const touching = () => !player.touch && touches.size > 0;
  let pressing = false;
  const touched = (type: "move" | "down" | "up", e: PointerEvent) => {
    const touch = player.touch;

    if (!touch && type !== "down" && !touches.has(e.pointerId)) {
      return;
    }

    const [x, y, width, height] = at;
    const t: TouchState = {
      x,
      y,
      id: e.pointerId,
      primary: e.isPrimary,
      width,
      height,
      pressure: e.pressure,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      time: e.timeStamp,
    };
    if (type === "up") {
      touches.delete(t.id);
    } else {
      touches.set(t.id, t);
    }

    if (type === "move") {
      (touch ?? pointer)?.post(t);
      flushSoon();
      return;
    }

    if (touch) {
      touch.handle(type === "down" ? "begin" : "end", t);
      return;
    }

    if (type === "up") {
      pointer?.handle("up", t);
      return;
    }

    // A finger arrives with the press. Either callback may unbind
    // this view, even before onMouseDown has taken the mouse.
    pressing = true;
    try {
      pointer?.handle("move", t);
      if (!player.destroyed && touches.has(t.id)) {
        pointer?.handle("down", t);
      }
    } finally {
      pressing = false;
      if (!touches.has(t.id) && pointer?.captured) {
        cancelTouch(t);
      }
    }
  };
  const cancelTouch = (t: TouchState, time = t.time) => {
    if (player.touch) {
      player.touch.handle("cancel", { ...t, time });
    } else if (!pressing && !player.destroyed) {
      pointer?.handle("up", { ...t, time, canceled: true });
    }
  };
  // False for a mouse or pen press ignored while a finger owns AVM1's
  // mouse. Ignore its release too, even if the finger lifts first.
  const pressed = new Map<number, boolean>();
  // The mouse's or a pen's, at the point `place` last found.
  const send = (type: "move" | "down" | "up" | "leave", e: PointerEvent) => {
    if (!player.touch && (touches.size || pressed.get(e.pointerId) === false)) {
      return;
    }

    const p: PointerState = {
      x: at[0],
      y: at[1],
      button: e.button,
      buttons: e.buttons,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      time: e.timeStamp,
    };
    if (type === "move" && player.pointer) {
      if (fullScreen?.mouseLock && e.pointerType === "mouse") {
        p.movementX = e.movementX;
        p.movementY = e.movementY;
      }
      player.pointer.post(p);
      flushSoon();
      return;
    }

    player.pointer?.handle(type, p);
  };

  // Every move on the page: one over the canvas, and, while the mouse's button is down after a
  // press on it, one anywhere, as Flash keeps the mouse until the release. A release outside after
  // a press that held the mouse leaves it at the next move outside, as Flash's mouseLeave comes.
  // A lifted finger leaves the canvas too, as a touch: the mouse it moved stays, as Flash's does.
  let leaveNext = false;
  const move = (e: PointerEvent) => {
    const touch = e.pointerType === "touch";
    const inside = place(e, e.width, e.height)[4];
    if (touch) {
      if (inside || pressed.has(e.pointerId)) {
        touched("move", e);
      }

      return;
    }

    // A button pressed or let go while another is held comes as a move that names it, as
    // pointer events chord buttons: a press or a release to the player.
    if (e.button >= 0 && (inside || pressed.has(e.pointerId))) {
      leaveNext = false;
      send(e.buttons & BUTTON_BITS[e.button] ? "down" : "up", e);
      return;
    }

    if (inside || player.pointer?.captured) {
      leaveNext = false;
      send("move", e);
    } else if (leaveNext) {
      leaveNext = false;
      send("leave", e);
    }
  };
  // A press over the stage the canvas shows: in a letterbox's bars it is on no stage.
  const down = (e: PointerEvent) => {
    if (!place(e, e.width, e.height)[4]) {
      return;
    }

    // Standalone AVM1 has one mouse. The first finger can take it
    // only while all physical buttons are up, including Key's 2 and 4.
    const touch = e.pointerType === "touch";
    if (touch && !player.touch && (!pointer || !e.isPrimary || pressed.size || pointer.captured)) {
      return;
    }

    pressed.set(e.pointerId, touch || !touching());
    if (touch) {
      touched("down", e);
    } else {
      send("down", e);
    }
  };
  // A release over the canvas, or outside it after a press on it.
  const up = (e: PointerEvent) => {
    const inside = place(e, e.width, e.height)[4];
    const ours = pressed.get(e.pointerId);
    pressed.delete(e.pointerId);
    if (ours === false || (!inside && !ours)) {
      return;
    }

    if (e.pointerType === "touch") {
      touched("up", e);
      return;
    }

    const held = !inside && !!player.pointer?.captured;
    send("up", e);
    leaveNext ||= held && !player.pointer?.captured;
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== "touch") {
      place(e);
      send("leave", e);
    }
  };
  // The browser takes a touch back so, as for a system gesture, and the touch ends where it last
  // was, without its tap or click. A mouse's cancel, as a native drag starts, leaves its press:
  // its release outside still comes to the player.
  const cancel = (e: PointerEvent) => {
    if (e.pointerType !== "touch") {
      return;
    }

    pressed.delete(e.pointerId);
    const t = touches.get(e.pointerId);
    if (t) {
      touches.delete(t.id);
      cancelTouch(t, e.timeStamp);
    }
  };

  // The wheel in Flash's lines (input/canvas.ts). The page scrolls unless the SWF takes the wheel
  // where the pointer is. With Ctrl, as a touchpad's pinch comes too, the page zooms and the SWF
  // hears nothing.
  const left = { lines: 0 };
  const wheel = (e: WheelEvent) => {
    if (!pointer || e.deltaY === 0 || e.ctrlKey || touching()) {
      return;
    }

    const delta = wheelLines(left, e);
    const [x, y] = place(e);
    const p: PointerState = {
      x,
      y,
      buttons: e.buttons,
      altKey: e.altKey,
      shiftKey: e.shiftKey,
      time: e.timeStamp,
    };
    if (pointer.wheel(p, delta)) {
      e.preventDefault();
    }
  };

  // A middle press the SWF hears is its own, not the browser's scroll, which a mousedown starts.
  // Over the stage only: a press in a letterbox's bars never reached the player.
  const middle = (e: MouseEvent) => {
    if (e.button === 1 && place(e)[4] && player.pointer?.taken(1)) {
      e.preventDefault();
    }
  };

  page.addEventListener("pointermove", move);
  canvas.addEventListener("mousedown", middle);
  canvas.addEventListener("pointerdown", down);
  page.addEventListener("pointerup", up);
  canvas.addEventListener("pointerleave", leave);
  page.addEventListener("pointercancel", cancel);
  canvas.addEventListener("wheel", wheel, { passive: false });
  // A finger's drags are the SWF's, not the page's pans and zooms.
  const touchAction = canvas.style.touchAction;
  canvas.style.touchAction = "none";
  // Flash's arrow, auto's or a forced one, is the arrow, not the page's cursor.
  if (pointer) {
    pointer.onCursor = (cursor) => {
      canvas.style.cursor = cursor;
    };
    canvas.style.cursor = pointer.cursor();
  }

  return () => {
    unbindLock?.();
    unbindMenu();
    if (pointer) {
      pointer.onCursor = null;
      canvas.style.cursor = "";
    }

    canvas.style.touchAction = touchAction;
    if (frame) {
      page.cancelAnimationFrame(frame);
      frame = 0;
    }

    player.pointer?.flush();
    player.touch?.flush();
    page.removeEventListener("pointermove", move);
    canvas.removeEventListener("mousedown", middle);
    canvas.removeEventListener("pointerdown", down);
    page.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointerleave", leave);
    page.removeEventListener("pointercancel", cancel);
    canvas.removeEventListener("wheel", wheel);

    // A view can be rebound to the same player after these fingers lift.
    for (const t of touches.values()) {
      touches.delete(t.id);
      cancelTouch(t);
    }
  };
}
