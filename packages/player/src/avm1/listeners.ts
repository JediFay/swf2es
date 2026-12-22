// The page's listeners for the events an AVM1 movie's objects have
// handlers for: onRelease on a clip, onKeyDown on Key (docs/avm1.md,
// "Page listeners"). A listener is kept beside its object, never on it, so
// the SWF finds its own handler, or none, whatever it sets, deletes or
// inherits. It is made as the page first listens: its constructor puts
// itself in the place of the calls it hears, on this movie's own runtime,
// so that a movie no page listens to runs none of this.
import { avm1 } from "@swf2es/runtime";
import { MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { BUTTON_METHODS } from "./input.js";

type Value = avm1.Value;

/** What the page has called for an event: the object, the handler's `this`, and its arguments. */
export type PageListener = (self: avm1.Avm1Object, args: Value[]) => void;

/** One listener, its call null once the page stopped it. */
interface Entry {
  readonly name: string;
  call: PageListener | null;
}

/**
 * What stops `entry`, which the page may keep longer than the clip or the
 * movie: it holds neither, nor the listener, whose closure often holds the
 * clip's reference. In a scope of its own, as a closure made in `add`
 * would share that one's variables.
 */
export function stopper(entry: { call: unknown; stopped?(): void }): () => void {
  const ref = new WeakRef(entry);
  return () => {
    const kept = ref.deref();
    if (kept !== undefined) {
      kept.call = null;
      kept.stopped?.();
    }
  };
}

export class PageListeners {
  /** By object, weakly: a listener goes with a clip nothing else holds. */
  private readonly entries = new WeakMap<avm1.Avm1Object, readonly Entry[]>();
  private delays = false;

  constructor(private readonly movie: Avm1) {
    const { rt, realm } = movie;
    const callMethod = rt.callMethod;
    rt.callMethod = (cx, object, name, args, version, accept) => {
      callMethod.call(rt, cx, object, name, args, version, accept);
      this.tell(object, name, args);
    };
    realm.called = (object, name, args) => this.tell(object, name, args);
  }

  /**
   * `call` called after `object`'s handler `name` from now on, until what
   * this gives is called, which holds neither the object nor the movie.
   */
  add(object: avm1.Avm1Object, name: string, call: PageListener): () => void {
    const entry: Entry = { name, call };
    // A new list each time: one being told goes on through the old.
    const live = this.entries.get(object)?.filter((e) => e.call !== null) ?? [];
    this.entries.set(object, [...live, entry]);

    if (this.same(name, "onUnload")) {
      this.delayRemovals();
    }

    // Avm1Input.buttonMode asks only marked objects, as one given such a handler is.
    if (BUTTON_METHODS.some((method) => this.same(name, method))) {
      object.marked = true;
    }

    return stopper(entry);
  }

  /** Whether the page listens to `object` for `name`, or one of several. */
  hears(object: avm1.Avm1Object, names: readonly string[]): boolean {
    const entries = this.entries.get(object);
    return (
      entries?.some((e) => e.call !== null && names.some((name) => this.same(e.name, name))) ??
      false
    );
  }

  /** `object`'s handler `name` was called, or would have been: the page's listeners for it, in order. */
  private tell(object: avm1.Avm1Object, name: string, args: Value[]): void {
    const entries = this.entries.get(object);
    if (entries === undefined) {
      return;
    }

    for (const entry of entries) {
      if (entry.call !== null && this.same(entry.name, name) && !this.movie.halted) {
        entry.call(object, args);
      }
    }
  }

  /** A removed clip listened to for onUnload stays its frame, as one with the handler does. */
  private delayRemovals(): void {
    if (this.delays) {
      return;
    }

    this.delays = true;
    const { movie } = this;
    const delays = movie.delays;
    movie.delays = (d) =>
      delays.call(movie, d) ||
      (d instanceof MovieClip && d.avm1 !== null && this.hears(d.avm1, ["onUnload"]));
  }

  /** Whether two names are one for the movie, whose case counts from SWF 7. */
  private same(a: string, b: string): boolean {
    return a === b || (this.movie.version < 7 && avm1.fold(a) === avm1.fold(b));
  }
}
