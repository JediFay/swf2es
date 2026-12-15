// Touches enter here, a point at a time, as the browser's pointer events
// give them. The primary touch moves the mouse, as Flash moves it for
// the first finger down whatever Multitouch.inputMode is, and in
// touchPoint mode every touch is a TouchEvent's too, in the mouse's
// order: a move, then out, over and rolls as the point moves on and off
// objects; over and rolls, then a begin; an end, and a tap where it ends
// on the object it began on. Each step's touch events come before its
// mouse events (docs/architecture/input.md, Touch).
import { toStage } from "../display/bounds.js";
import type { Container, DisplayObject } from "../display/display.js";
import { apply, invert } from "../display/geometry.js";
import { dispatchEvent } from "../scripting/events.js";
import type { Scripting } from "../scripting.js";
import { Gesture } from "./gestures.js";
import { pointerTarget } from "./hit-test.js";
import type { PointerInput, PointerState } from "./pointer.js";

export interface TouchState extends PointerState {
  /** The browser's pointerId, which TouchEvent.touchPointID reports. */
  id: number;
  /** Whether it is the first of the touches down at once, which moves the mouse. */
  primary: boolean;
  /** The contact's size, in stage units. */
  width?: number;
  height?: number;
  /** The contact's force, 0 to 1. */
  pressure?: number;
}

interface Point {
  /** What the point is over, as a mouse hovers. */
  over: DisplayObject | null;
  /** What it began on, which a tap must end on. */
  began: DisplayObject | null;
  /** Whether this contact pressed the mouse, even if a listener later turns mapping off. */
  mouseDown: boolean;
  /** Where it is on the stage, which a drag it is given starts from. */
  x: number;
  y: number;
}

export class TouchInput {
  /** How many touch events may show before the next frame: a begin or an end, as a press. */
  redraws = 0;
  private readonly points = new Map<number, Point>();
  /** Each point's latest move, handled at the next flush as the pointer's are. */
  private readonly moved = new Map<number, TouchState>();
  /** A point may move twice. Map order alone cannot tell which modifiers are current. */
  private latest: TouchState | null = null;
  /** The point that moves the mouse, until it ends. */
  private primary: number | null = null;
  private gesture: Gesture | null = null;

  constructor(
    private readonly stage: Container,
    private readonly scripting: Scripting,
    private readonly pointer: PointerInput,
  ) {}

  /** Where touch point `id` is on the stage, or null while it is not down. */
  at(id: number): { x: number; y: number } | null {
    const point = this.points.get(id);
    return point ? { x: point.x, y: point.y } : null;
  }

  /** A move to handle at the next flush, as PointerInput.post. */
  post(t: TouchState): void {
    const point = this.points.get(t.id);
    if (point) {
      this.moved.set(t.id, t);
      if (this.gesture) {
        this.gesture.sample(point, t);
        this.latest = t;
      }
    }
  }

  flush(): void {
    if (this.moved.size === 0) {
      return;
    }

    const latest = this.latest;
    if (latest && this.moved.size === 1) {
      this.moved.clear();
      this.latest = null;
      this.step("move", latest);
      this.gesture?.move(latest, this.points.size);
      return;
    }

    const moves = [...this.moved.values()];
    this.moved.clear();
    this.latest = null;

    for (const t of moves) {
      this.step("move", t);
    }

    // Read the pair together, so a pan cannot look like a pinch halfway through.
    if (latest) {
      this.gesture?.move(latest, this.points.size);
    }
  }

  /** Multitouch changed modes. Never resume a gesture across the change. */
  resetGesture(): void {
    this.latest = null;
    this.gesture = null;
  }

  private cancelGesture(t: TouchState): void {
    const gesture = this.gesture;
    this.gesture = null;
    gesture?.cancel(t);
  }

  private target(x: number, y: number): DisplayObject | null {
    const s = this.scripting;
    return pointerTarget(
      this.stage,
      x,
      y,
      s.stageViewportWidth || s.stageWidth,
      s.stageViewportHeight || s.stageHeight,
      undefined,
      s.stageViewportX,
      s.stageViewportY,
    );
  }

  /** A touch begun, moved, lifted or taken back by the browser ("cancel"), which ends it without a tap or a click. */
  handle(type: "begin" | "move" | "end" | "cancel", t: TouchState): void {
    if (type === "move") {
      if (this.gesture) {
        if (!this.points.has(t.id)) {
          return;
        }

        this.post(t);
        this.flush();
      } else {
        this.moved.delete(t.id);
        this.step(type, t);
      }

      return;
    }

    this.flush();
    this.step(type, t);
  }

  private step(type: "begin" | "move" | "end" | "cancel", t: TouchState): void {
    let point = this.points.get(t.id);
    if (type === "begin") {
      // An id begun again whose end never came: what it was over hears it go first.
      if (point) {
        this.cancelGesture(t);
        this.drop(t.id, point, t);
      }

      point = { over: null, began: null, mouseDown: false, x: t.x, y: t.y };
      this.points.set(t.id, point);
      // The browser's primary, as Flash's: the first finger down while none was.
      if (t.primary) {
        this.primary = t.id;
      }
    }

    // A point whose begin the player missed, as one pressed before it bound.
    if (!point) {
      return;
    }

    const moved = point.x !== t.x || point.y !== t.y;
    point.x = t.x;
    point.y = t.y;
    // What the point drags follows it first, as the mouse's drag does, whatever the input mode.
    this.pointer.dragTouch(t.id, t.x, t.y);
    const primary = this.primary === t.id;
    const s = this.scripting;
    if (s.inputMode !== "gesture") {
      this.resetGesture();
      if (s.inputMode === "touchPoint") {
        this.touchEvents(type, t, point, primary);
      }
    } else if (type === "cancel") {
      this.cancelGesture(t);
    } else if (type === "begin") {
      if (this.points.size === 1 && primary) {
        this.gesture = new Gesture(s, this.stage, point, t);
      } else if (this.gesture && !this.gesture.paired && s.maxTouchPoints >= 2) {
        const first = this.gesture.first;
        const target = this.target((first.x + t.x) / 2, (first.y + t.y) / 2);
        this.gesture.join(point, target, t);
      } else {
        this.cancelGesture(t);
      }
    } else if (type === "end") {
      if (moved && this.gesture) {
        this.gesture.sample(point, t);
        this.gesture.move(t, this.points.size);
      }

      if (this.gesture && !this.gesture.end(t, point, this.points.size)) {
        this.gesture = null;
      }
    }

    const ending = type === "end" || type === "cancel";
    if (primary && (!ending || point.mouseDown)) {
      if (s.inputMode !== "touchPoint" || s.mapTouchToMouse) {
        this.mouse(type, t);
        if (type === "begin") {
          point.mouseDown = true;
          if (this.gesture) {
            this.gesture.pressed = this.pointer.pressTarget;
          }
        }
      } else if (ending) {
        this.cancelMouse();
      }
    }

    if (ending) {
      this.points.delete(t.id);
      if (primary) {
        this.primary = null;
      }
    }
  }

  /** Let go of a point that never ended: out of what it is over, and the mouse it pressed released where it is. */
  private drop(id: number, point: Point, t: TouchState): void {
    const primary = this.primary === id;
    const s = this.scripting;
    if (s.inputMode === "touchPoint") {
      this.hover(point, null, t, primary);
    }

    if (primary) {
      this.primary = null;
      if (point.mouseDown) {
        this.cancelMouse();
      }
    }

    this.points.delete(id);
  }

  private cancelMouse(): void {
    const s = this.scripting;
    this.pointer.handle("up", {
      x: s.mouseStageX,
      y: s.mouseStageY,
      button: 0,
      buttons: 0,
      canceled: true,
    });
  }

  /** The mouse events of the primary touch: a press is a move there and a press, as a mouse's would be. */
  private mouse(type: "begin" | "move" | "end" | "cancel", t: TouchState): void {
    const p: PointerState = {
      x: t.x,
      y: t.y,
      button: 0,
      buttons: type === "begin" || type === "move" ? 1 : 0,
      altKey: t.altKey,
      ctrlKey: t.ctrlKey,
      shiftKey: t.shiftKey,
      time: t.time,
    };

    // A press where the mouse was elsewhere moves it there first, as Flash Player 32 did
    // under a browser's touch emulation, and as it does for a mouse's press.
    switch (type) {
      case "begin":
        this.pointer.handle("down", p);
        break;
      case "move":
        this.pointer.handle("move", p);
        break;
      default:
        this.pointer.handle("up", { ...p, canceled: type === "cancel" });
    }
  }

  private touchEvents(
    type: "begin" | "move" | "end" | "cancel",
    t: TouchState,
    point: Point,
    primary: boolean,
  ): void {
    const s = this.scripting;
    const target = this.target(t.x, t.y);
    // The empty stage takes the point's events, but no one is over it, as for the mouse.
    const over = target === this.stage ? null : target;
    // A move first, then the hover, in the mouse's order.
    if (type === "move") {
      if (target) {
        this.send("touchMove", target, t, primary);
      }

      this.hover(point, over, t, primary);
      return;
    }

    this.hover(point, over, t, primary);

    this.redraws++;
    if (type === "begin") {
      point.began = target;
      // A touch's begin and end are a user's gesture, as a press and a release are.
      if (target) {
        s.clipboard.gesture(() => this.send("touchBegin", target, t, primary));
      }

      return;
    }

    const canceled = type === "cancel";
    s.clipboard.gesture(() => {
      if (target) {
        this.send("touchEnd", target, t, primary, true, null, canceled);
      }

      if (target && target === point.began && !canceled) {
        this.send("touchTap", target, t, primary);
      }
    });
    // A lifted finger is over nothing any more, unlike a mouse.
    this.hover(point, null, t, primary);
  }

  /** Move the point's hover to `target`: out and roll outs from what it was over, roll overs and over on what it is. */
  private hover(point: Point, target: DisplayObject | null, t: TouchState, primary: boolean): void {
    const previous = point.over;
    if (target === previous) {
      return;
    }

    const entered = new Set<DisplayObject>();
    for (let d = target; d; d = d.parent) {
      entered.add(d);
    }

    let common: DisplayObject | null = this.stage;
    if (previous && target) {
      for (let d: DisplayObject | null = previous; d; d = d.parent) {
        if (entered.has(d)) {
          common = d;
          break;
        }
      }
    }

    if (previous) {
      this.send("touchOut", previous, t, primary, true, target);
      for (let d: DisplayObject | null = previous; d && d !== common; d = d.parent) {
        this.send("touchRollOut", d, t, primary, false, target);
      }
    }

    if (target) {
      for (let d: DisplayObject | null = target; d && d !== common; d = d.parent) {
        this.send("touchRollOver", d, t, primary, false, previous);
      }

      this.send("touchOver", target, t, primary, true, previous);
    }

    point.over = target;
  }

  private send(
    type: string,
    target: DisplayObject,
    t: TouchState,
    primary: boolean,
    bubbles = true,
    related: DisplayObject | null = null,
    canceled = false,
  ): void {
    if (!target.object) {
      return;
    }

    const m = invert(toStage(target, this.stage));
    const [x, y] = m ? apply(m, t.x, t.y) : [Number.NaN, Number.NaN];
    const s = this.scripting;
    const event = s.rt.construct(
      s.rt.classNamed("flash.events::TouchEvent"),
      type,
      bubbles,
      false,
      t.id,
      primary,
      x,
      y,
      t.width ?? Number.NaN,
      t.height ?? Number.NaN,
      t.pressure ?? Number.NaN,
      related?.object ?? null,
      !!t.ctrlKey,
      !!t.altKey,
      !!t.shiftKey,
      // AIR's own: commandKey, controlKey, timestamp, touchIntent, samples, isTouchPointCanceled.
      false,
      !!t.ctrlKey,
      Number.NaN,
      "unknown",
      null,
      canceled,
    );
    dispatchEvent(s, target.object, event);
  }
}
