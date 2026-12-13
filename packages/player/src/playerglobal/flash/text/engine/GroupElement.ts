import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument, coerceInstance } from "../../display/InteractiveObject.js";
import { blockOf, contentLength, invalidateLines, invalidateText } from "./ContentElement.js";

type Element = avm2.AsObject;

const elementName = "flash.text.engine::ContentElement";
const textName = "flash.text.engine::TextElement";
const groupName = "flash.text.engine::GroupElement";

// Ungrouping leaves the detached group readable as a view of the same
// children. Follow its elements too, since their parent links now differ.
function contains(root: Element, target: Element): boolean {
  if (root === target) {
    return true;
  }

  // Only elements which have had a parent can appear in another list.
  // A removed element's link is null, a new one's is undefined.
  if (!root.$elements || target.$group === undefined) {
    return false;
  }

  // setElements can leave a parent link even after dropping a child.
  for (let parent = target.$group; parent; parent = parent.$group) {
    if (parent === root) {
      return true;
    }
  }

  if (!root.$elements.length) {
    return false;
  }

  const pending = [root];
  const seen = new Set<Element>();
  while (pending.length) {
    const group = pending.pop();
    if (seen.has(group)) {
      continue;
    }

    seen.add(group);
    for (const child of group.$elements) {
      if (child === target) {
        return true;
      }

      if (child.$elements?.length) {
        pending.push(child);
      }
    }
  }

  return false;
}

// A detached group may still refer to children now owned elsewhere.
// Invalidate that owner's aggregate before changing its notification path.
function move(child: Element, from: Element, to: Element): void {
  if (child.$group !== from) {
    invalidateText(child.$group);
  }

  child.$group = to;
}

// Avoid spreading an unbounded AS3 Vector into a JavaScript argument list.
function insert(group: Element, index: number, children: Element[], from: Element): void {
  const elements: Element[] = group.$elements;
  const length = elements.length;
  elements.length += children.length;
  elements.copyWithin(index + children.length, index, length);

  for (let i = 0; i < children.length; i++) {
    elements[index + i] = children[i];
    move(children[i], from, group);
  }
}

export function groupElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  let vector: avm2.AsObject;

  function vectorClass(): avm2.AsObject {
    vector ??= s.rt.applyType(s.rt.classNamed("__AS3__.vec::Vector"), [
      s.rt.classNamed(elementName),
    ]);
    return vector;
  }

  function contents(value: avm2.Value): Element[] | null {
    if (value == null) {
      return null;
    }

    // AIR accepts a vector of a ContentElement subclass too. Its elements
    // are copied out, so the caller's narrower vector is never written.
    const cls = vectorClass();
    if (value.$traits !== cls.$it) {
      const param = value.$traits?.cls?.$param;
      if (!param || !s.rt.classOf(param).$it.isSubtypeOf(s.rt.classNamed(elementName).$it)) {
        coerceInstance(s, value, cls);
      }
    }

    return value.$a;
  }

  function validate(group: Element, elements: Element[]): void {
    const seen = elements.length > 1 ? new Set<Element>() : null;
    for (const child of elements) {
      if (
        !child ||
        child.$group ||
        child.$textBlock ||
        seen?.has(child) ||
        contains(child, group)
      ) {
        throw s.rt.error("ArgumentError", 2004);
      }

      seen?.add(child);
    }
  }

  function range(group: Element, begin: number, end: number): void {
    if (begin < 0 || end < begin || end > (group.$elements?.length ?? 0)) {
      throw s.rt.error("RangeError", 2006);
    }
  }

  function at(group: Element, index: number): Element {
    range(group, index, index + 1);
    return group.$elements[index];
  }

  class GroupElementNatives {
    declare $elements: Element[];
    declare $contentText: string | null;

    get elementCount(): number {
      return this.$elements?.length ?? 0;
    }

    getElementAt(index: number): Element {
      return at(this, index);
    }

    getElementIndex(element: Element): number {
      const child = coerceArgument(s, element, elementName);
      return this.$elements?.indexOf(child) ?? -1;
    }

    getElementAtCharIndex(index: number): Element {
      if (index >= 0 && this.$elements) {
        for (const child of this.$elements) {
          index -= contentLength(child);
          if (index < 0) {
            return child;
          }
        }
      }

      throw s.rt.error("RangeError", 2006);
    }

    setElements(value: avm2.Value): void {
      const elements = contents(value);
      if (elements !== null) {
        if (elements.length === 0) {
          return;
        }

        validate(this, elements);
      }

      // Unlike replaceElements, setElements(null) clears to null and
      // setElements leaves the former children's group links intact.
      // AIR reports their offset at the end of the new list.
      if (this.$elements) {
        for (const child of this.$elements) {
          if (child.$group === this) {
            child.$groupStart = undefined;
          }
        }
      }

      if (elements) {
        invalidateLines(blockOf(this));
      }

      this.$elements = elements?.slice() ?? [];
      this.$contentText = null;
      for (const child of this.$elements) {
        child.$group = this;
      }

      invalidateText(this);
    }

    replaceElements(begin: number, end: number, value: avm2.Value): avm2.Value {
      const elements = contents(value);
      if (begin === end && !elements?.length) {
        return null;
      }

      range(this, begin, end);
      if (elements?.length) {
        validate(this, elements);
      }

      this.$elements ??= [];
      // In AIR an insertion or a deletion through the end leaves the
      // composed lines valid, even if the last now runs past the content.
      if (begin !== end && (elements?.length || end < this.$elements.length)) {
        invalidateLines(blockOf(this));
      }

      const removed = this.$elements.splice(begin, end - begin);
      for (const child of removed) {
        move(child, this, null);
      }

      if (elements?.length) {
        insert(this, begin, elements, null);
      }

      this.$contentText = "";
      invalidateText(this);
      const result = vectorClass().$it.instance();
      result.$a = removed;
      result.$fixed = false;
      return result;
    }

    groupElements(begin: number, end: number): Element {
      range(this, begin, end);
      for (let i = begin; i < end; i++) {
        const child = this.$elements[i];
        if (child.$textBlock || (child.$group !== this && contains(child, this))) {
          throw s.rt.error("ArgumentError", 2004);
        }
      }

      const group = s.rt.construct(s.rt.classNamed(groupName));
      this.$elements ??= [];
      group.$elements = this.$elements.splice(begin, end - begin, group);
      group.$group = this;
      for (const child of group.$elements) {
        move(child, this, group);
      }

      invalidateText(this);
      return group;
    }

    ungroupElements(index: number): void {
      const group = at(this, index);
      if (!s.rt.isInstance(group, s.rt.classNamed(groupName))) {
        throw s.rt.error("ArgumentError", 2004);
      }

      if (group.$elements?.length) {
        for (const child of group.$elements) {
          if (child.$textBlock || contains(child, this)) {
            throw s.rt.error("ArgumentError", 2004);
          }
        }

        this.$elements.splice(index, 1);
        insert(this, index, group.$elements, group);
        move(group, this, null);
        invalidateText(group);
        invalidateText(this);
      }
    }

    splitTextElement(index: number, split: number): Element {
      const right = at(this, index);
      const cls = s.rt.classNamed(textName);
      if (!s.rt.isInstance(right, cls)) {
        throw s.rt.error("ArgumentError", 2004);
      }

      const text: string = right.$contentText ?? "";
      if (split < 0 || split >= text.length) {
        throw s.rt.error("RangeError", 2006);
      }

      // Flash keeps the original object on the right. Only the format
      // carries over to the newly created prefix.
      const left = s.rt.construct(cls, text.slice(0, split), right.$contentFormat);
      left.$group = this;
      right.$contentText = text.slice(split);
      this.$elements.splice(index, 0, left);
      if (right.$group !== this) {
        invalidateText(right.$group);
      }

      invalidateText(this);
      return right;
    }

    mergeTextElements(begin: number, end: number): Element {
      range(this, begin, end);
      const first = at(this, begin);
      const cls = s.rt.classNamed(textName);
      for (let i = begin; i < Math.max(end, begin + 1); i++) {
        if (!s.rt.isInstance(this.$elements[i], cls)) {
          throw s.rt.error("ArgumentError", 2004);
        }
      }

      if (end > begin + 1) {
        let text = first.$contentText ?? "";
        for (let i = begin + 1; i < end; i++) {
          const child = this.$elements[i];
          text += child.$contentText ?? "";
          move(child, this, null);
        }

        first.$contentText = text;
        invalidateLines(blockOf(this));
        if (first.$group !== this) {
          invalidateText(first.$group);
        }

        this.$elements.splice(begin + 1, end - begin - 1);
        invalidateText(this);
      }

      return first;
    }
  }

  avm2.registerNativeClass(natives, groupName, GroupElementNatives);
  return natives;
}
