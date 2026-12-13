// Whether a SWF's ActionScript names Camera or Microphone, which only then
// waits for the capture host to read the devices (Scripting.prepareCapture).
// Its bytes are searched first, as most SWFs hold neither word; a game's own
// Camera class holds the word but not flash.media's, which its constant
// pool tells. getDefinitionByName finds them by a string of the full name.
import { type ActionList, abcReferences } from "@swf2es/format";

const textEncoder = new TextEncoder();
const CLASSES = ["Camera", "Microphone"];
const WORDS = CLASSES.map((name) => textEncoder.encode(name));
const STRINGS = CLASSES.flatMap((name) => [`flash.media.${name}`, `flash.media::${name}`]).map(
  (name) => textEncoder.encode(name),
);
const QUALIFIED = new Set(CLASSES.map((name) => `flash.media::${name}`));

function holds(bytes: Uint8Array, word: Uint8Array): boolean {
  const first = word[0];
  const end = bytes.length - word.length;
  for (let at = bytes.indexOf(first); at !== -1 && at <= end; at = bytes.indexOf(first, at + 1)) {
    let k = 1;
    while (k < word.length && bytes[at + k] === word[k]) {
      k++;
    }

    if (k === word.length) {
      return true;
    }
  }

  return false;
}

/** Whether any of `abcs` may reach flash.media's Camera or Microphone. */
export function namesCapture(abcs: Uint8Array[]): boolean {
  for (const abc of abcs) {
    if (!WORDS.some((word) => holds(abc, word))) {
      continue;
    }

    if (STRINGS.some((name) => holds(abc, name))) {
      return true;
    }

    if (abcReferences(abc, QUALIFIED).size > 0) {
      return true;
    }
  }

  return false;
}

/** AVM1 names its globals in actions, case insensitively through SWF 6. */
export function actionsNameCapture(bytes: Uint8Array, list: ActionList): boolean {
  const folded = list.version <= 6;
  for (const { offset, length } of list.blocks) {
    const end = offset + length;
    for (let at = offset; at < end; at++) {
      const first = folded ? bytes[at] & ~32 : bytes[at];
      if (first !== WORDS[0][0] && first !== WORDS[1][0]) {
        continue;
      }

      const word = first === WORDS[0][0] ? WORDS[0] : WORDS[1];
      if (at + word.length > end) {
        continue;
      }

      let k = 1;
      while (k < word.length && (folded ? bytes[at + k] | 32 : bytes[at + k]) === word[k]) {
        k++;
      }

      // Action strings end with NUL. Avoid a device query for names like CameraController.
      if (k === word.length && at + k < end && bytes[at + k] === 0) {
        return true;
      }
    }
  }

  return false;
}
