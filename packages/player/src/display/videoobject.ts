import type { VideoPicture, VideoSource } from "../media/video.js";
import { CONTENT, DisplayObject, PIXELS } from "./displayobject.js";

/** Video's display box is independent of the attached frame's dimensions. */
export class VideoObject extends DisplayObject {
  boxWidth = 320;
  boxHeight = 240;
  private smooth = false;
  private attached: VideoSource | null = null;
  private clearedVersion = -1;

  get smoothing(): boolean {
    return this.character?.type === "video" ? this.character.smoothing : this.smooth;
  }

  set smoothing(value: boolean) {
    const stream = this.character;
    if (stream?.type !== "video") {
      this.smooth = value;
      return;
    }

    if (stream.smoothing === value) {
      return;
    }

    stream.smoothing = value;
    for (const ref of stream.views) {
      const video = ref.deref();
      if (video) {
        video.pixelsChanged(false);
      } else {
        stream.views.delete(ref);
      }
    }
  }

  get source(): VideoSource | null {
    return this.attached;
  }

  set source(source: VideoSource | null) {
    this.attached?.views.delete(this.ref);
    this.attached = source;
    source?.views.add(this.ref);

    // Only placements with an image can need redrawing when another sets smoothing.
    if (this.character?.type === "video") {
      if (source) {
        this.character.views.add(this.ref);
      } else {
        this.character.views.delete(this.ref);
      }
    }

    this.clearedVersion = -1;
    this.invalidate(CONTENT);
  }

  get picture(): VideoPicture | null {
    const source = this.attached;
    return source && source.version !== this.clearedVersion ? source.picture : null;
  }

  override pixelsChanged(disposed: boolean): void {
    let hidden: DisplayObject | null = null;
    for (let object: DisplayObject | null = this; object; object = object.parent) {
      if (object.maskOf || object.clipDepth > 0 || disposed) {
        super.pixelsChanged(disposed);
        return;
      }
      if (!object.visible && !hidden) {
        hidden = object;
      }
    }

    if (!hidden) {
      super.pixelsChanged(disposed);
      return;
    }

    // Keep cached layers fresh if shown before another render, without waking the stage.
    this.dirty |= PIXELS;
    for (let object: DisplayObject = this; object !== hidden && object.parent; ) {
      object.parent.descendantsDirty = true;
      object = object.parent;
    }
  }

  /** Adobe documents clear as clearing the image, not stopping the stream. */
  clear(): void {
    this.clearedVersion = this.attached?.version ?? -1;
    this.invalidate(CONTENT);
  }
}
