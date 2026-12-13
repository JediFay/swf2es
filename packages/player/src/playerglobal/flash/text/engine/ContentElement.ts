import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";
import { lockElementFormat } from "./ElementFormat.js";
import { engineString, rotations } from "./values.js";

type Value = avm2.Value;

export function invalidateLines(block: avm2.AsObject): void {
  if (!block) {
    return;
  }

  block.$composedThrough = 0;
  block.$boundaries = undefined;
  block.$graphicPresence = undefined;
  block.$hasMirrors = undefined;
  block.$result = null;
  for (let line = block.$firstLine; line; line = line.$next) {
    line.$validity = "invalid";
  }
}

export function invalidateText(group: avm2.AsObject): void {
  for (let o = group; o; o = o.$group) {
    o.$groupText = undefined;
    o.$groupRaw = undefined;
    o.$groupLength = undefined;
  }
}

// Even a graphic allocated without running its constructor occupies one
// character in rawText, regardless of its current display object.
function leaf(element: avm2.AsObject, raw: boolean): string | null {
  if (element.$contentText !== undefined) {
    return element.$contentText;
  }

  if (element.$traits.name === "flash.text.engine::GraphicElement") {
    return raw ? "\ufdef" : "";
  }

  return null;
}

type Part = string | null | number;

/** Graphics contribute only to rawText. Until a nonempty string has been
 * seen, AIR takes even the distinction between null and "" from the last
 * element. Walk nested groups without recursing on the JavaScript stack. */
function content(element: avm2.AsObject, key: "$groupText" | "$groupRaw"): string | null;
function content(element: avm2.AsObject, key: "$groupLength"): number;
function content(element: avm2.AsObject, key: "$groupText" | "$groupRaw" | "$groupLength"): Part {
  const raw = key !== "$groupText";
  if (element[key] !== undefined) {
    return element[key];
  }

  const empty = key === "$groupLength" ? 0 : null;
  let text: Part = empty;
  let group = element;
  let index = 0;
  let parents: avm2.Value[] | undefined;
  let views: Map<avm2.AsObject, Part> | undefined;
  let shared = false;
  for (;;) {
    let part: Part;
    if (index === group.$elements.length) {
      // Ungrouping leaves the detached group readable, but edits to its
      // children notify their new parent. Reuse this view only in this walk.
      if (shared) {
        views ??= new Map();
        views.set(group, text);
      } else {
        group[key] = text;
      }

      if (!parents?.length) {
        return text;
      }

      part = text;
      shared = parents.pop() || shared;
      text = parents.pop();
      index = parents.pop();
      group = parents.pop();
    } else {
      const child = group.$elements[index++];
      if (child.$group !== group) {
        shared = true;
      } else if (typeof text === "number") {
        // A length walk already has every offset. Save them together so
        // querying successive children never rescans a growing prefix.
        child.$groupStart = text;
      }

      if (!child.$elements?.length) {
        part = leaf(child, raw);
      } else if (child[key] !== undefined) {
        part = child[key];
      } else if (views?.has(child)) {
        shared = true;
        part = views.get(child) ?? null;
      } else {
        parents ??= [];
        parents.push(group, index, text, shared);
        group = child;
        index = 0;
        text = empty;
        shared = false;
        continue;
      }
    }

    if (typeof text === "number") {
      // Character indices are signed ints. A shared subtree can span more
      // than that without ever needing a JavaScript string of that length.
      const length = typeof part === "number" ? part : (part?.length ?? 0);
      text = Math.min(0x80000000, text + length);
    } else {
      text = text ? text + (part ?? "") : part;
    }
  }
}

export function contentLength(element: avm2.AsObject): number {
  return element.$elements?.length
    ? content(element, "$groupLength")
    : (leaf(element, true)?.length ?? 0);
}

export function blockOf(element: avm2.AsObject): Value {
  let root = element;
  while (root.$group) {
    root = root.$group;
  }

  return root.$textBlock ?? null;
}

/** AIR records whether the entire block has mirrors with its creation
 * data. A later assignment can change the mirrors it finds, but cannot
 * turn them on until the block drops that data. */
export function hasMirrors(s: Scripting, root: avm2.AsObject): boolean {
  if (!s.mirrorChanges || root.$eventMirror || !root.$elements) {
    return !!root.$eventMirror;
  }

  const pending = [root];
  let shared: Set<avm2.AsObject> | undefined;
  while (pending.length) {
    const group = pending.pop();
    const children = group.$elements;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.$eventMirror) {
        return true;
      }

      if (child.$elements?.length) {
        // Once a detached view shares a subtree, deduplicate every
        // group, including those reached through their owning parent.
        if (child.$group !== group) {
          shared ??= new Set();
        }

        if (shared) {
          if (shared.has(child)) {
            continue;
          }

          shared.add(child);
        }

        pending.push(child);
      }
    }
  }

  return false;
}

export function contentElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class ContentElementNatives {
    declare $elements?: avm2.AsObject[];
    declare $contentFormat: avm2.AsObject;
    declare $eventMirror: avm2.AsObject;
    declare $textRotation: string;
    declare $group: avm2.AsObject;

    get textBlock(): Value {
      return blockOf(this);
    }

    get textBlockBeginIndex(): number {
      if (!blockOf(this)) {
        return -1;
      }

      let index = 0;
      let child: avm2.AsObject = this;
      while (child.$group) {
        const group = child.$group;
        const length = contentLength(group);
        index += child.$groupStart ?? length;
        child = group;
      }

      // Shared views can span more characters than a signed index holds.
      return Math.min(0x7fffffff, index);
    }

    get groupElement(): Value {
      return this.$group ?? null;
    }

    get elementFormat(): Value {
      return this.$contentFormat ?? null;
    }

    set elementFormat(value: Value) {
      const format = coerceArgument(s, value, "flash.text.engine::ElementFormat");
      if (format !== null) {
        lockElementFormat(format);
      }

      this.$contentFormat = format;
      invalidateLines(blockOf(this));
    }

    get eventMirror(): Value {
      return this.$eventMirror ?? null;
    }

    set eventMirror(value: Value) {
      const mirror = coerceArgument(s, value, "flash.events::EventDispatcher");
      if (mirror !== (this.$eventMirror ?? null)) {
        this.$eventMirror = mirror;
        s.mirrorChanges++;
      }
    }

    get textRotation(): string {
      return this.$textRotation ?? "rotate0";
    }

    set textRotation(value: string | null) {
      this.$textRotation = engineString(s, "textRotation", value, rotations);
      invalidateLines(blockOf(this));
    }

    get rawText(): string | null {
      return this.$elements?.length ? content(this, "$groupRaw") : leaf(this, true);
    }

    get text(): string | null {
      return this.$elements?.length ? content(this, "$groupText") : leaf(this, false);
    }
  }

  class TextElementNatives {
    declare $contentText: string | null;
    declare $group: avm2.AsObject;

    set text(value: string | null) {
      this.$contentText = value;
      invalidateText(this.$group);
      invalidateLines(blockOf(this));
    }

    replaceText(begin: number, end: number, replacement: string | null): void {
      const text = this.$contentText ?? null;
      const length = text?.length ?? 0;
      if (begin < 0 || begin > length || end < 0 || end > length) {
        throw s.rt.error("RangeError", 2006);
      }

      // AIR keeps both slices even when the end precedes the beginning.
      if (text === null) {
        this.$contentText = replacement;
      } else {
        this.$contentText = text.slice(0, begin) + (replacement ?? "") + text.slice(end);
      }

      invalidateText(this.$group);
      invalidateLines(blockOf(this));
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::ContentElement", ContentElementNatives);
  avm2.registerNativeClass(natives, "flash.text.engine::TextElement", TextElementNatives);
  return natives;
}
