// The element's loading screen and its logging in Chrome: swf2es's splash
// shows while a SWF loads, with the bytes' progress, and goes once it
// plays; a child in slot="loader", a configured factory, loader="false" and
// configure({ loader: false }) each take its place. Traces, warnings and
// each load's steps reach the console or the page's logger by logLevel, a
// level and those before it or a list of levels alone, "off" writing nothing, and a logger that throws stops no SWF.
//
//   node tests/web/loader.ts
import assert from "node:assert/strict";
import { flashAssembler, script } from "../avm1-script.ts";
import { withPage } from "../player/chrome.ts";
import * as w from "../swf-writer.ts";

const version = 8;
const bytes = w.swf({
  version,
  width: 64,
  height: 32,
  frameRate: 24,
  frameCount: 1,
  tags: [
    w.fileAttributes(false),
    w.backgroundColor(0x336699),
    w.doAction([
      ...script(
        'stop(); trace("hello from the SWF");' +
          ' flash.external.ExternalInterface.addCallback("destroy", null, function() {});',
        version,
      )(flashAssembler())
        .end()
        .bytes(),
    ]),
    w.showFrame(),
    w.end(),
  ],
});

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const { configure } = await import("@swf2es/web");
    configure({ cache: false });
    const url = URL.createObjectURL(new Blob([Uint8Array.from(${JSON.stringify([...bytes])})]));
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    const console_ = { log: console.log, warn: console.warn, error: console.error, debug: console.debug };
    const lines = [];
    for (const level of ["log", "warn", "error", "debug"]) {
      console[level] = (line) => lines.push(level + " " + line);
    }
    const pageErrors = [];
    window.addEventListener("error", (e) => {
      pageErrors.push(String(e.error?.message ?? e.message));
      e.preventDefault();
    });

    /** A player on the page playing the SWF, what showed as it started, and its progress events. */
    async function play(attributes = {}, child = null) {
      const p = document.createElement("swf2es-player");
      p.setAttribute("allowscriptaccess", "always");
      for (const [name, value] of Object.entries(attributes)) p.setAttribute(name, value);
      if (child) p.append(child);
      const progress = [];
      p.addEventListener("progress", (e) => progress.push([e.loaded, e.total, e.lengthComputable]));
      p.src = url;
      document.body.append(p);
      const loader = p.shadowRoot.querySelector(".loader");
      const shown = !!loader && !loader.hidden;
      const slot = loader?.querySelector("slot");
      const showing = slot ? (slot.assignedElements()[0] ?? slot.firstElementChild) : null;
      await p.ready;
      const after = !loader || loader.hidden;
      p.destroy();
      p.remove();
      return { shown, showing, after, progress };
    }

    try {
      const plain = await play();
      check(plain.shown && plain.showing?.className === "splash", "default splash shows as it loads");
      check(plain.showing.textContent.includes("swf2es"), "splash names swf2es");
      check(plain.after, "splash goes once the SWF plays");
      const last = plain.progress.at(-1);
      check(last && last[0] === ${bytes.length} && last[1] === ${bytes.length} && last[2],
        "progress reaches the SWF's length: " + JSON.stringify(plain.progress));
      check(lines.includes("log hello from the SWF"), "trace on the console's log: " + lines);
      check(lines.some((l) => l.startsWith("warn swf2es:") && l.includes('"destroy"')), "warnings on its warn: " + lines);
      check(!lines.some((l) => l.startsWith("debug")), "no debug lines at the default level");

      const own = document.createElement("div");
      own.slot = "loader";
      own.textContent = "page's own";
      const slotted = await play({}, own);
      check(slotted.shown && slotted.showing === own && slotted.after, "a slotted child takes the splash's place");

      const told = [];
      let removed = 0;
      configure({
        loader(container) {
          container.textContent = "factory's";
          return { progress: (loaded, total) => told.push([loaded, total]), remove: () => removed++ };
        },
      });
      const made = await play();
      check(made.shown && made.showing.textContent === "factory's" && made.after, "a factory fills the container");
      check(removed === 1 && told.at(-1)?.[0] === ${bytes.length}, "the factory's view hears progress and removal");

      const refused = await play({ loader: "false" });
      check(!refused.shown && refused.progress.length > 0, "loader=false shows none, progress still fires");
      configure({ loader: false });
      check(!(await play()).shown, "loader: false shows none");
      check((await play({ loader: "true" })).showing?.className === "splash", "loader=true takes a configured none back");
      configure({ loader: true });

      lines.length = 0;
      configure({ logLevel: "warn" });
      await play();
      check(lines.length === 1 && lines[0].startsWith("warn"), "warn level: " + lines);
      lines.length = 0;
      configure({ logLevel: "error" });
      await play();
      check(lines.length === 0, "error level: " + lines);
      lines.length = 0;
      configure({ logLevel: "off" });
      await play();
      check(lines.length === 0, "off writes nothing: " + lines);
      configure({ logLevel: ["info"] });
      await play();
      check(lines.length > 0 && lines.every((l) => l.startsWith("log ")), "a list writes its levels alone: " + lines);
      lines.length = 0;
      configure({ logLevel: ["warn", "debug"] });
      await play();
      check(lines.some((l) => l.startsWith("warn")) && lines.some((l) => l.startsWith("debug")) &&
        !lines.some((l) => l.startsWith("log ")), "a list skips the levels between: " + lines);
      lines.length = 0;
      configure({ logLevel: [] });
      await play();
      check(lines.length === 0, "an empty list writes nothing: " + lines);

      const logged = [];
      configure({
        logLevel: "debug",
        logger: {
          error: (m) => logged.push("error " + m),
          warn: (m) => logged.push("warn " + m),
          info: (m) => { logged.push("info " + m); throw new Error("logger failed"); },
          debug: (m) => logged.push("debug " + m),
        },
      });
      await play();
      await new Promise((done) => setTimeout(done, 0));
      check(logged.includes("info hello from the SWF"), "the page's logger hears traces: " + logged);
      check(logged.some((l) => l.startsWith("debug swf2es: loading blob:")), "debug names the load: " + logged);
      check(logged.some((l) => l.startsWith("debug") && l.endsWith(" plays")), "debug says it plays: " + logged);
      check(logged.some((l) => l.startsWith("warn swf2es:")), "the page's logger hears warnings");
      check(lines.length === 0, "a logger keeps lines off the console");
      check(pageErrors.includes("logger failed"), "a throwing logger is reported: " + pageErrors);
      return "ok";
    } finally {
      Object.assign(console, console_);
      configure({ loader: true, logLevel: "info", logger: null });
    }
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("loading screen, progress and logging passed");
