// The host gives us contacts, not the gestures its OS recognizes. See
// docs/architecture/input.md for the thresholds and choice of target.
import { toStage } from "../display/bounds.js";
import type { Container, DisplayObject } from "../display/display.js";
import { apply, invert } from "../display/geometry.js";
import { dispatchEvent, heard } from "../scripting/events.js";
import type { Scripting } from "../scripting.js";
import type { TouchState } from "./touch.js";

const SLOP = 6;
const TAP_MS = 300;

interface Position {
  x: number;
  y: number;
}

/** One primary touch, joined at most once by a second. The positions
 * are the live points TouchInput moves, even when it batches moves. */
export class Gesture {
  pressed: DisplayObject | null = null;
  private readonly startX: number;
  private readonly startY: number;
  private readonly startTime: number;
  private second: Position | null = null;
  private secondTime = 0;
  private secondX = 0;
  private secondY = 0;
  private tap = true;
  private target: DisplayObject | null = null;
  private transform: "gesturePan" | "gestureZoom" | "gestureRotate" | null = null;
  // Midpoint and vector between the fingers at the last transform event.
  private x = 0;
  private y = 0;
  private dx = 0;
  private dy = 0;

  constructor(
    private readonly s: Scripting,
    private readonly stage: Container,
    readonly first: Position,
    t: TouchState,
  ) {
    this.startX = t.x;
    this.startY = t.y;
    this.startTime = t.time ?? s.timers.clock;
  }

  get paired(): boolean {
    return this.second !== null;
  }

  join(second: Position, target: DisplayObject | null, t: TouchState): void {
    this.second = second;
    this.secondX = second.x;
    this.secondY = second.y;
    this.secondTime = t.time ?? this.s.timers.clock;
    this.target = target;
    this.x = (this.first.x + second.x) / 2;
    this.y = (this.first.y + second.y) / 2;
    this.dx = second.x - this.first.x;
    this.dy = second.y - this.first.y;
  }

  /** A third finger or cancellation ends a continuous gesture but never taps. */
  cancel(t: TouchState): void {
    if (this.transform) {
      this.send(t, this.target, this.transform, "end", this.x, this.y);
    }
  }

  /** Count excursions even when the host coalesces the moves before a frame. */
  sample(point: Position, t: TouchState): void {
    if (!this.tap) {
      return;
    }

    const x = point === this.first ? this.startX : this.secondX;
    const y = point === this.first ? this.startY : this.secondY;
    if ((t.x - x) ** 2 + (t.y - y) ** 2 > SLOP ** 2) {
      this.tap = false;
    }
  }

  move(t: TouchState, count: number): void {
    const a = this.first;
    const b = this.second;
    if (!b || count === 1) {
      return;
    }

    const x = (a.x + b.x) / 2;
    const y = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const offsetX = x - this.x;
    const offsetY = y - this.y;
    const previous = Math.hypot(this.dx, this.dy);
    const distance = Math.hypot(dx, dy);
    // No direction or scale at coincident points. Keep the last good
    // vector until they separate; if they began together, take a baseline.
    if (!previous || !distance) {
      this.tap = false;
      if (!previous) {
        this.dx = dx;
        this.dy = dy;
        this.x = x;
        this.y = y;
      }

      return;
    }

    const angle = Math.atan2(this.dx * dy - this.dy * dx, this.dx * dx + this.dy * dy);
    const phase = this.transform ? "update" : "begin";
    if (!this.transform) {
      // Compare translation, change in separation and arc length in
      // stage units. Stick with the dominant motion until either lifts.
      const pan = Math.hypot(offsetX, offsetY);
      const zoom = Math.abs(distance - previous);
      const rotate = Math.abs(angle) * Math.min(distance, previous);
      if (Math.max(pan, zoom, rotate) < SLOP) {
        return;
      }

      this.tap = false;
      if (pan > zoom && pan > rotate) {
        this.transform = "gesturePan";
      } else {
        this.transform = zoom >= rotate ? "gestureZoom" : "gestureRotate";
      }
    }

    this.x = x;
    this.y = y;
    this.dx = dx;
    this.dy = dy;
    const type = this.transform;
    this.send(
      t,
      this.target,
      type,
      phase,
      x,
      y,
      type === "gesturePan" ? offsetX : 0,
      type === "gesturePan" ? offsetY : 0,
      type === "gestureZoom" ? distance / previous : 1,
      type === "gestureRotate" ? (angle * 180) / Math.PI : 0,
    );
  }

  /** Keep the sequence only while a two-finger tap still needs its other release. */
  end(t: TouchState, point: Position, count: number): boolean {
    const time = t.time ?? this.s.timers.clock;
    if (!this.second) {
      const dx = t.x - this.startX;
      const dy = t.y - this.startY;
      if (time - this.startTime <= 500 && Math.max(Math.abs(dx), Math.abs(dy)) >= 40) {
        const horizontal = Math.abs(dx) >= Math.abs(dy);
        this.send(
          t,
          this.pressed,
          "gestureSwipe",
          "all",
          this.startX,
          this.startY,
          horizontal ? Math.sign(dx) : 0,
          horizontal ? 0 : Math.sign(dy),
        );
      }

      return false;
    }

    if (this.transform) {
      this.cancel(t);
      return false;
    }

    if (!this.tap) {
      return false;
    }

    const b = this.second;
    const delay = this.secondTime - this.startTime;
    if (delay >= TAP_MS && point === b && count === 2 && time - this.secondTime <= TAP_MS) {
      this.send(t, this.pressed, "gesturePressAndTap", "all", this.startX, this.startY, b.x, b.y);
    } else if (delay <= 150 && time - this.startTime <= TAP_MS) {
      if (count === 2) {
        return true;
      }

      this.send(t, this.target, "gestureTwoFingerTap", "all", this.x, this.y);
    }

    return false;
  }

  private send(
    t: TouchState,
    target: DisplayObject | null,
    type: string,
    phase: string,
    stageX: number,
    stageY: number,
    offsetX = 0,
    offsetY = 0,
    scale = 1,
    rotation = 0,
  ): void {
    if (!target?.object || !heard(target.object, type)) {
      return;
    }

    const m = invert(toStage(target, this.stage));
    const [x, y] = m ? apply(m, stageX, stageY) : [Number.NaN, Number.NaN];
    const s = this.s;
    let name: string;
    let values: number[];
    switch (type) {
      case "gestureTwoFingerTap":
        name = "GestureEvent";
        values = [];
        break;
      case "gesturePressAndTap":
        name = "PressAndTapGestureEvent";
        values = m ? apply(m, offsetX, offsetY) : [Number.NaN, Number.NaN];
        break;
      default:
        name = "TransformGestureEvent";
        values = [scale, scale, rotation, offsetX, offsetY];
    }

    const event = s.rt.construct(
      s.rt.classNamed(`flash.events::${name}`),
      type,
      true,
      false,
      phase,
      x,
      y,
      ...values,
      !!t.ctrlKey,
      !!t.altKey,
      !!t.shiftKey,
      false,
      !!t.ctrlKey,
    );
    dispatchEvent(s, target.object, event);
  }
}
