import assert from "node:assert/strict";

interface Page {
  value<T>(expression: string): Promise<T>;
  send<T>(method: string, params?: object): Promise<T>;
  until(expression: string): Promise<void>;
  redirected(path: string, pathname: string): Promise<void>;
  base: string;
}

export async function playground({ value, send, until, redirected, base }: Page): Promise<void> {
  const has = (text: string) =>
    `document.getElementById('output').innerText.includes(${JSON.stringify(text)})`;
  const key = async (key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const edit = async (text: string) => {
    const [x, y] = await value<number[]>(`(() => {
      const area = document.getElementById("editor");
      area.scrollIntoView({block:"start",behavior:"instant"});
      const r = area.getBoundingClientRect();
      return [r.left + 80,r.top + 90];
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }

    await key("a", "KeyA", 65, 2);
    await send("Input.insertText", { text });
  };
  const suggest = async (prefix: string, member: string) => {
    await edit(prefix);
    await key(" ", "Space", 32, 2);
    await until(
      `[...document.querySelectorAll(".suggest-widget.visible .monaco-list-row")].some(row=>row.textContent.includes("${member}"))`,
    );
    await key("Escape", "Escape", 27);
  };

  await redirected("playground/", new URL("playground/", base).pathname);
  await until(has("Click the hero"));
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM2");
  assert.ok(await value("document.querySelector('#preview iframe').contentDocument === null"));
  await suggest("movie.", "getDefinitionNames");

  // A TypeScript-only annotation, a real class from the SWF and a fresh
  // realm on every run. Only the script in the preview can see movie.
  await edit(`const x: number = 42;
    const hero = movie.create("demo.Hero", x, 12);
    movie.root.addChild(hero);
    console.log("position", hero.x, hero.y, self.origin);`);
  await key("Enter", "Enter", 13, 2);
  await until(has("position 42 12 null"));
  assert.equal(await value("typeof movie"), "undefined");

  await value(`(() => {
    const select = document.getElementById('sample');
    select.value = 'saucer';
    select.dispatchEvent(new Event('change'));
  })()`);
  await until(has("Flying clip: ship"));
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM1");
  await suggest("movie.root.", "_alpha");
  await edit("console.log('old script');");
  await value(`(async () => {
    const bytes = await (await fetch("${base}demos/bounce.swf")).blob();
    const dropped = new DataTransfer();
    dropped.items.add(new File([bytes], "mine.swf"));
    document.body.dispatchEvent(new DragEvent("drop", {dataTransfer:dropped, bubbles:true, cancelable:true}));
  })()`);
  await until(has("Movie loaded."));
  assert.equal(await value("document.getElementById('filename').textContent"), "mine.swf");
  assert.equal(await value("document.getElementById('vm').textContent"), "AVM2");
  assert.equal(await value(has("old script")), false);
  assert.equal(await value(has('["Bounce"]')), false);

  await value("document.getElementById('run-script').click()");
  await until(has('["Bounce"]'));
  assert.ok(
    await value("document.getElementById('output').clientHeight < 600"),
    "console grows with long traces",
  );
  await edit("const invalid: = ;");
  await value("document.getElementById('run-script').click()");
  await until(has("SyntaxError: Line 1"));
  await value("document.getElementById('reset-script').click()");
  await until(has('["Bounce"]'));
  await value("document.getElementById('clear-output').click()");
  assert.equal(await value(has('["Bounce"]')), false);
}
