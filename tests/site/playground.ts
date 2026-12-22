import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { compiler } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

// The internal class can't be constructed by name, but its public methods
// and those of Sprite should be available on the root.
function customMovie(): string {
  const compile = compiler(fileURLToPath(new URL("./out/scripts", import.meta.url)));
  const abc = compile(
    "Scene",
    `package {
    import flash.display.Sprite;
    internal class Actor extends Sprite {
      public function walk(dx:Number):void { x += dx; }
      public function then():void {}
      public function toJSON():void {}
    }
    public class Scene extends Actor {
      public static const STEP:int = 5;
      private var secret:int;
    }
  }`,
  );
  const movie = w.swf({
    width: 100,
    height: 100,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, "Scene"),
      w.symbolClass([[0, "Scene"]]),
      w.showFrame(),
      w.end(),
    ],
  });

  return Buffer.from(movie).toString("base64");
}

interface Page {
  value<T>(expression: string): Promise<T>;
  send<T>(method: string, params?: object): Promise<T>;
  until(expression: string): Promise<void>;
  listen(method: string, listener: (params: Record<string, unknown>) => void): void;
  redirected(path: string, pathname: string): Promise<void>;
  base: string;
}

export async function playground({
  value,
  send,
  listen,
  until,
  redirected,
  base,
}: Page): Promise<void> {
  const has = (text: string) =>
    `document.getElementById('output').innerText.includes(${JSON.stringify(text)})`;
  const key = async (key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const click = async (x: number, y: number) => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
  };
  const edit = async (text: string, mode: "replace" | "append" = "replace") => {
    const [x, y] = await value<number[]>(`(() => {
      const area = document.getElementById("editor");
      area.scrollIntoView({block:"start",behavior:"instant"});
      const r = area.getBoundingClientRect();
      return [r.left + 80,r.top + 90];
    })()`);
    await click(x, y);
    if (mode === "append") {
      await key("End", "End", 35, 2);
    } else {
      await key("a", "KeyA", 65, 2);
    }

    await send("Input.insertText", { text });
  };
  const suggest = async (prefix: string, member: string) => {
    await edit(prefix);
    await key(" ", "Space", 32, 2);
    await until(
      `[...document.querySelectorAll(".suggest-widget.visible .label-name")].some(label=>label.textContent === "${member}")`,
    );
    await key("Escape", "Escape", 27);
  };

  // A first visit: no switch kept from /play, whose choices the playground shares. Wide enough
  // for the switches and the picker to share the title's row, whatever an earlier check left.
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1000,
    height: 1100,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await value("(localStorage.clear(), true)");
  await redirected("playground/", new URL("playground/", base).pathname);
  await until(has("Click the hero"));
  assert.deepEqual(
    await value(`(() => {
      const tools = document.querySelector(".tools");
      const switches = [...tools.querySelectorAll("[role=switch]")];
      const sample = document.getElementById("sample");
      return {
        switches: switches.map(e => [e.labels[0].textContent.trim(), e.checked]),
        before: switches.every(e => e.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING),
        row: switches.every(e => Math.abs(e.getBoundingClientRect().top - sample.getBoundingClientRect().top) < sample.offsetHeight),
      };
    })()`),
    {
      switches: [
        ["Enable Stage3D", true],
        ["Sharp Bitmaps", false],
        ["Smooth Animation (2×)", false],
      ],
      before: true,
      row: true,
    },
  );
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM2");
  assert.ok(await value("document.querySelector('#preview iframe').contentDocument === null"));
  const download = "document.getElementById('download-types')";
  const contents = `fetch(${download}.href).then(r => r.text())`;
  await until(`!${download}.hidden`);
  assert.equal(await value(`${download}.download`), "hero.d.ts");
  const declarations = await value<string>(contents);
  assert.match(declarations, /"demo::Hero": As3_demo_Hero;/);
  assert.match(declarations, /move\(dx: number, dy: number\): void;/);
  assert.doesNotMatch(declarations, /createEmptyFunction|mapTouchToMouse|flash.text::StageText/);
  assert.match(declarations, /disposeXML\(/, "a member shared by Flash Player and AIR");
  const link = await value<string>(`${download}.href`);
  const types = "document.getElementById('types-tab')";
  const script = "document.getElementById('script-tab')";
  const code =
    "document.querySelector('#editor .view-lines').textContent.replaceAll('\\u00a0', ' ')";
  assert.equal(await value(`${types}.textContent.trim()`), "hero.d.ts");

  // Click the hero at its starting point, in the actual preview.
  const [x, y] = await value<number[]>(`(() => {
    const preview = document.getElementById("preview");
    preview.scrollIntoView({block:"center",behavior:"instant"});
    const r = preview.getBoundingClientRect();
    const scale = Math.min(r.width / 480, r.height / 270);
    return [r.left + r.width / 2, r.top + r.height / 2 - 15 * scale];
  })()`);
  // The hero's own click handler calls showChatBubble("Hello"), which the sample hooks.
  await click(x, y);
  await until(has("Glow on"));
  await until(has("The hero says: Hello from hook!"));
  assert.ok(await value(has("Intercepting showChatBubble")));
  await click(x, y);
  await until(has("Glow off"));

  await edit('console.log("kept");');
  await value(`${script}.focus()`);
  await key("ArrowRight", "ArrowRight", 39);
  await until(`${code}.includes("As3_demo_Hero")`);
  assert.equal(await value(`${types}.getAttribute('aria-selected')`), "true");
  assert.equal(await value("document.getElementById('run-script').offsetWidth"), 0);
  await edit("this must not modify the declarations");
  assert.ok(await value(`${code}.includes("As3_demo_Hero")`));
  assert.ok(await value(has("Click the hero")));
  await value(`${script}.click()`);
  await until(`${code}.includes('console.log("kept")')`);

  // The Find buttons use a font for their icons. A page-wide .button
  // rule once replaced it with the text font, leaving empty squares.
  await edit("movie.root");
  await key("f", "KeyF", 70, 2);
  const icons = "#editor .find-widget.visible .button.codicon";
  await until(`!!document.querySelector("${icons}")`);
  assert.ok(await value("document.fonts.load('16px codicon').then(faces => faces.length > 0)"));
  assert.ok(
    await value(`[...document.querySelectorAll("${icons}")].every(button =>
      getComputedStyle(button, "::before").fontFamily.includes("codicon"))`),
  );
  await key("Escape", "Escape", 27);

  await suggest("movie.", "getDefinitionNames");
  await suggest('movie.create("demo.Hero", 0, 0).mov', "move");
  await suggest('movie.create("demo::Hero", 0, 0).gotoAndSt', "gotoAndStop");
  await suggest('movie.getClass("flash.display.BlendMode").AD', "ADD");

  // A TypeScript-only annotation, a real class from the SWF and a fresh
  // realm on every run. Only the script in the preview can see movie.
  await edit(`const x: number = 42;
    const hero = movie.create("demo.Hero", x, 12);
    movie.root.addChild(hero);
    console.log("position", hero.x, hero.y, self.origin);`);
  await key("Enter", "Enter", 13, 2);
  await until(has("position 42 12 null"));
  assert.equal(await value("typeof movie"), "undefined");
  assert.equal(await value(`${download}.href`), link, "Run regenerated the same file");

  await value(`${types}.click()`);
  await value(`(() => {
    const select = document.getElementById('sample');
    select.value = 'saucer';
    select.dispatchEvent(new Event('change'));
  })()`);
  await until(has("Flying clip: ship"));
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM1");
  assert.ok(await value(`${types}.hidden && ${script}.getAttribute("aria-selected") === "true"`));
  assert.ok(await value(`${download}.hidden && !${download}.hasAttribute("href")`));

  // Hold the moving saucer at the same spot as the hero for both clicks.
  await edit(
    `
    let last = -1;
    movie.onFrame(() => {
      ship._x = 240;
      ship._y = 120;
      const filters = ship.filters as { blurX: number; blurY: number }[];
      if (filters.length !== last) {
        last = filters.length;
        console.log(last ? [filters[0].blurX, filters[0].blurY] : "Parked");
      }
    });`,
    "append",
  );
  await key("Enter", "Enter", 13, 2);
  await until(has("Parked"));
  await click(x, y);
  await until(has("Blur on"));
  await until(has("Intercepting toggleBlur"));
  await until(has("[14,4]"));
  await click(x, y);
  await until(has("Blur off"));

  await suggest("movie.root.", "_alpha");
  await edit("console.log('old script');");
  await value(`(() => {
    const bytes = Uint8Array.from(atob("${customMovie()}"), c => c.charCodeAt(0));
    const dropped = new DataTransfer();
    dropped.items.add(new File([bytes], "mine.swf"));
    document.body.dispatchEvent(new DragEvent("drop", {dataTransfer:dropped, bubbles:true, cancelable:true}));
  })()`);
  await until(has("Movie loaded."));
  assert.equal(await value("document.getElementById('filename').textContent"), "mine.swf");
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM2");
  assert.equal(await value(has("old script")), false);
  assert.equal(await value(has("Root: Scene")), false);
  await until(`!${download}.hidden`);
  assert.equal(await value(`${download}.download`), "mine.d.ts");
  assert.equal(await value(`${types}.textContent.trim()`), "mine.d.ts");
  const local = await value<string>(contents);
  assert.match(local, /readonly root: Root<"Scene">/);
  assert.doesNotMatch(local, /demo::Hero|"Actor":|secret:| then\(| toJSON\(/);
  await suggest("movie.root.wa", "walk");
  await suggest("movie.root.grap", "graphics");
  await suggest('movie.getClass("Scene").ST', "STEP");
  await suggest('movie.create("Number", 1).toFi', "toFixed");

  await value("document.getElementById('reset-script').click()");
  await until(has("Root: Scene"));
  assert.ok(
    await value("document.getElementById('output').clientHeight < 600"),
    "console grows with long traces",
  );
  await edit("const invalid: = ;");
  await value("document.getElementById('run-script').click()");
  await until(has("SyntaxError: Line 1"));
  await value("document.getElementById('reset-script').click()");
  await until(has("Root: Scene"));
  await value("document.getElementById('clear-output').click()");
  assert.equal(await value(has("Root: Scene")), false);

  await renderSwitches({ value, send, listen, until, has, edit, key });
}

/**
 * The playground's switches change the player in its preview: Stage3D and Sharp Bitmaps by
 * running the SWF and the script again, Smooth Animation in the running one.
 */
async function renderSwitches({
  value,
  send,
  listen,
  until,
  has,
  edit,
  key,
}: {
  value: Page["value"];
  send: Page["send"];
  listen: Page["listen"];
  until: Page["until"];
  has: (text: string) => string;
  edit: (text: string) => Promise<void>;
  key: (key: string, code: string, code2: number, modifiers?: number) => Promise<void>;
}): Promise<void> {
  // The preview's frame, of an opaque origin, is a target of its own: its document is reached
  // through a session on it, attached anew for each question as a restart makes another frame.
  const replies = new Map<number, (reply: { result?: { result: { value: unknown } } }) => void>();
  listen("Target.receivedMessageFromTarget", (params) => {
    const reply = JSON.parse(params.message as string);
    replies.get(reply.id)?.(reply);
    replies.delete(reply.id);
  });
  let asked = 0;
  /** `body` of `element`, the preview's player, in the preview frame; undefined while there is none. */
  const inPreview = async <T>(body: string): Promise<T | undefined> => {
    const { targetInfos } = await send<{ targetInfos: { type: string; targetId: string }[] }>(
      "Target.getTargets",
    );
    const frame = targetInfos.find((target) => target.type === "iframe");
    if (!frame) {
      return undefined;
    }

    try {
      const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", {
        targetId: frame.targetId,
        flatten: false,
      });
      const id = ++asked;
      const reply = new Promise<{ result?: { result: { value: unknown } } }>((resolve) => {
        replies.set(id, resolve);
      });
      const expression = `(() => {
        const element = document.querySelector("swf2es-player");
        return element && element.player ? (${body}) : undefined;
      })()`;
      await send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      });
      const answer = await Promise.race([
        reply,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000)),
      ]);
      await send("Target.detachFromTarget", { sessionId }).catch(() => {});
      return answer?.result?.result.value as T | undefined;
    } catch {
      // The frame went as the run restarted.
      return undefined;
    }
  };
  const untilPreview = async (body: string) => {
    const start = Date.now();
    while (!(await inPreview<boolean>(body))) {
      assert.ok(Date.now() - start < 30_000, `timed out waiting for ${body} in the preview`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const flip = (id: string) => value(`document.getElementById('${id}').click()`);
  const clear = () => value("document.getElementById('clear-output').click()");
  const kept = (id: string) => value(`localStorage.getItem("swf2es.site.${id}")`);

  // Stage3D, on by default: the script's request gets a context; off, Flash's #3702.
  await edit(`const slot = movie.root.stage.stage3Ds[0];
    slot.addEventListener("context3DCreate", movie.fn(() => console.log("Stage3D created")));
    slot.addEventListener("error", movie.fn((event: { errorID: number }) => console.log("Stage3D error " + event.errorID)));
    slot.requestContext3D();`);
  await key("Enter", "Enter", 13, 2);
  await until(has("Stage3D created"));
  await clear();
  await flip("stage3d");
  await until(has("Stage3D error 3702"));
  assert.equal(await kept("stage3D"), "0");
  await clear();
  await flip("stage3d");
  await until(has("Stage3D created"));
  assert.equal(await kept("stage3D"), "1");

  // Sharp Bitmaps: the run starts again drawing bitmaps at the display's resolution.
  const sharp = "element.player.scripting.drawer.displayDraws";
  await untilPreview(`${sharp} === false`);
  await flip("sharp-bitmaps");
  await untilPreview(`${sharp} === true`);
  await flip("sharp-bitmaps");
  await untilPreview(`${sharp} === false`);

  // Smooth Animation: the same run, moving each frame, presents moves twice from then on.
  await clear();
  await edit(
    'movie.onFrame(() => { movie.root.x = (movie.root.x + 7) % 70; }); console.log("moving");',
  );
  await key("Enter", "Enter", 13, 2);
  await until(has("moving"));
  await untilPreview(`(() => {
    globalThis.sameRun = true;
    globalThis.extraFrames = 0;
    element.frameListener = (stats) => { if (stats.extraFrame) globalThis.extraFrames++; };
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(await inPreview("globalThis.extraFrames"), 0);
  await flip("interpolate");
  await untilPreview("globalThis.extraFrames > 2");
  assert.equal(await inPreview("globalThis.sameRun === true"), true);
  await flip("interpolate");
  assert.equal(await inPreview("globalThis.sameRun === true"), true);
  assert.equal(await kept("interpolate"), "0");
}
