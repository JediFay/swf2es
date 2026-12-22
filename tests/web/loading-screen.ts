// The element's loading screen and its logging in Chrome: swf2es's splash
// shows while a SWF loads, unseen for its first moment, on the SWF's colour
// once read and on nothing under wmode="transparent", with the bytes'
// progress, and goes once it plays or fails; a child in
// slot="loading-screen", a configured factory, loadingscreen="false" and
// configure({ loadingScreen: false }) each take its place, the attribute
// toggled mid-load hiding the same screen and showing it again. Traces,
// warnings and each load's steps reach the console or the page's logger by
// logLevel, a level and those before it or a list of levels alone, "off"
// writing nothing, a logger without a level skipping it, a logger that
// throws stopping no SWF, and a value that is no level warned of once a
// page, however often it is configured.
//
//   node tests/web/loading-screen.ts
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
    const swf = Uint8Array.from(${JSON.stringify([...bytes])});
    const url = URL.createObjectURL(new Blob([swf]));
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

    /**
     * A player on the page playing \`source\`: what showed as it started, its
     * opacity then, its background before and after the SWF was read, and
     * its progress events.
     */
    async function play(attributes = {}, child = null, source = url) {
      const p = document.createElement("swf2es-player");
      p.setAttribute("allowscriptaccess", "always");
      for (const [name, value] of Object.entries(attributes)) p.setAttribute(name, value);
      if (child) p.append(child);
      const progress = [];
      p.addEventListener("progress", (e) => progress.push([e.loaded, e.total, e.lengthComputable]));
      document.body.append(p);
      const children = p.children.length;
      const loading = p.load(source);
      const screen = p.shadowRoot.querySelector(".loading");
      const shown = !!screen && !screen.hidden;
      const opacity = screen ? getComputedStyle(screen).opacity : null;
      const background = screen ? getComputedStyle(screen).backgroundColor : null;
      const slot = screen?.querySelector("slot");
      const showing = slot ? (slot.assignedElements()[0] ?? slot.firstElementChild) : null;
      const sameChildren = p.children.length === children;
      const box = p.shadowRoot.querySelector(".box");
      const busy = box.getAttribute("aria-busy") === "true";
      let failed = null;
      await loading.catch((error) => { failed = error; });
      const after = !screen || screen.hidden;
      const idle = !box.hasAttribute("aria-busy");
      const stage = screen?.style.getPropertyValue("--swf2es-stage") ?? "";
      p.destroy();
      p.remove();
      return { shown, opacity, background, showing, sameChildren, after, stage, progress, failed, busy, idle };
    }

    try {
      const plain = await play();
      check(plain.shown && plain.showing?.className === "splash", "default splash shows as it loads");
      check(plain.opacity === "0", "nothing shows before the delay: " + plain.opacity);
      check(plain.showing.textContent.includes("swf2es"), "splash names swf2es");
      check(plain.showing.querySelector("[role=progressbar]"), "the bar is the progressbar");
      check(plain.after, "splash goes once the SWF plays");
      check(plain.busy && plain.idle, "the player is busy while it loads, and no longer once it plays");
      check(plain.stage === "#336699", "the SWF's colour once read: " + plain.stage);
      const last = plain.progress.at(-1);
      check(last && last[0] === ${bytes.length} && last[1] === ${bytes.length} && last[2],
        "progress reaches the SWF's length: " + JSON.stringify(plain.progress));
      check(lines.includes("log hello from the SWF"), "trace on the console's log: " + lines);
      check(lines.some((l) => l.startsWith("warn swf2es:") && l.includes('"destroy"')), "warnings on its warn: " + lines);
      check(!lines.some((l) => l.startsWith("debug")), "no debug lines at the default level");

      // A page's subclass keeps attachInternals() for itself, and plays.
      class Subclassed extends customElements.get("swf2es-player") {
        constructor() {
          super();
          this.internals = this.attachInternals();
          this.internals.ariaLabel = "a page's player";
        }
      }
      customElements.define("swf2es-subclassed", Subclassed);
      const sub = document.createElement("swf2es-subclassed");
      check(sub.internals instanceof ElementInternals, "a subclass attaches the element's internals");
      document.body.append(sub);
      lines.length = 0;
      const subLoad = sub.load(url);
      check(sub.shadowRoot.querySelector(".box").getAttribute("aria-busy") === "true",
        "a subclass's player is busy while it loads");
      await subLoad;
      check(sub.internals.ariaLabel === "a page's player" && sub.internals.ariaBusy === null,
        "the element leaves the subclass's internals as it set them");
      check(lines.includes("log hello from the SWF"), "a subclass plays: " + lines);
      sub.destroy();
      sub.remove();

      const clear = await play({ wmode: "transparent" });
      check(clear.background === "rgba(0, 0, 0, 0)", "nothing behind it when transparent: " + clear.background);
      const colored = await play({ bgcolor: "#102030" });
      check(colored.background === "rgb(16, 32, 48)" && colored.stage === "#102030", "bgcolor before the SWF's");

      const own = document.createElement("div");
      own.slot = "loading-screen";
      own.textContent = "page's own";
      const slotted = await play({}, own);
      check(slotted.shown && slotted.showing === own && slotted.after, "a slotted child takes the splash's place");

      const told = [];
      let made = 0;
      let removed = 0;
      configure({
        loadingScreen(container) {
          made++;
          container.textContent = "factory's";
          return { progress: (loaded, total) => told.push([loaded, total]), remove: () => removed++ };
        },
      });
      const fromFactory = await play();
      check(fromFactory.shown && fromFactory.showing.textContent === "factory's" && fromFactory.after,
        "a factory fills the container");
      check(fromFactory.sameChildren, "the element gains no child for a factory");
      check(removed === 1 && told.at(-1)?.[0] === ${bytes.length}, "the factory's screen hears progress and removal");

      const broken = await play({}, null, new Uint8Array([1, 2, 3]));
      check(broken.failed && broken.after && made === 2 && removed === 2, "a failed load takes its screen away");
      const p = document.createElement("swf2es-player");
      document.body.append(p);
      const first = p.load(url);
      await p.load(url);
      await first;
      check(made === 4 && removed === 4, "a replaced load's screen goes once: " + made + " " + removed);
      p.destroy();
      p.remove();

      // Taken away and given back mid-load, the factory's screen hides and comes back, made once.
      const toggled = document.createElement("swf2es-player");
      document.body.append(toggled);
      const toggledLoad = toggled.load(url);
      const toggledScreen = toggled.shadowRoot.querySelector(".loading");
      const container = toggledScreen.querySelector(".custom");
      toggled.setAttribute("loadingscreen", "false");
      check(toggledScreen.hidden && made === 5 && removed === 4,
        "loadingscreen=false mid-load hides the factory's screen, not removed: " + made + " " + removed);
      toggled.setAttribute("loadingscreen", "true");
      check(!toggledScreen.hidden && toggledScreen.querySelector(".custom") === container,
        "loadingscreen=true mid-load shows the same container again");
      toggled.setAttribute("loadingscreen", "false");
      toggled.setAttribute("loadingscreen", "true");
      await toggledLoad;
      check(made === 5 && removed === 5 && toggledScreen.hidden,
        "the factory is called once a load and its screen removed once: " + made + " " + removed);
      toggled.setAttribute("loadingscreen", "false");
      await toggled.load(url);
      check(made === 5 && removed === 5, "turned off, a later load calls no factory");
      toggled.setAttribute("loadingscreen", "true");
      await toggled.load(url);
      check(made === 6 && removed === 6, "turned back on, the next load makes its own");
      toggled.destroy();
      toggled.remove();

      const refused = await play({ loadingscreen: "false" });
      check(!refused.shown && refused.progress.length > 0, "loadingscreen=false shows none, progress still fires");
      configure({ loadingScreen: false });
      check(!(await play()).shown, "loadingScreen: false shows none");
      check((await play({ loadingscreen: "true" })).showing?.className === "splash", "loadingscreen=true takes a configured none back");
      const late = document.createElement("swf2es-player");
      late.setAttribute("loadingscreen", "false");
      document.body.append(late);
      const lateLoad = late.load(url);
      late.setAttribute("loadingscreen", "true");
      check(!late.shadowRoot.querySelector(".loading").hidden, "loadingscreen=true mid-load shows it");
      await lateLoad;
      late.remove();
      configure({ loadingScreen: true });

      configure({
        fetch: async (request, signal, progress) => {
          progress?.open({ status: 200, headers: [] }, 10);
          progress?.data(swf);
          return { status: 200, headers: [], bytes: swf };
        },
      });
      const outrun = await play();
      configure({ fetch: undefined });
      check(outrun.progress.every(([loaded, total]) => total === 0 || loaded <= total),
        "progress never passes its total: " + JSON.stringify(outrun.progress));
      check(outrun.progress.at(-1)?.[2] === false, "a total the bytes outran is unknown");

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
      configure({ logLevel: "verbose" });
      await play();
      const typos = lines.filter((l) => l.startsWith("warn swf2es: logLevel"));
      check(typos.length === 1 && lines.includes("log hello from the SWF"), "a level that is none is warned of once: " + lines);
      lines.length = 0;
      // Each configure() makes a new configuration: the same bad value is still warned of once.
      configure({ cache: false });
      await play();
      configure({ logLevel: "verbose" });
      await play();
      configure({ logLevel: ["info", "loud"] });
      await play();
      configure({ logLevel: ["loud"] });
      await play();
      const again = lines.filter((l) => l.startsWith("warn swf2es: logLevel"));
      check(again.length === 1 && again[0].includes('"loud"'),
        "each value that is no level is warned of once a page: " + lines);
      lines.length = 0;

      const logged = [];
      configure({
        logLevel: "debug",
        logger: {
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
      check(pageErrors.length === 1 && pageErrors[0] === "logger failed", "a throwing logger is reported, a missing level skipped: " + pageErrors);
      return "ok";
    } finally {
      Object.assign(console, console_);
      configure({ loadingScreen: true, logLevel: "info", logger: null, fetch: undefined });
    }
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("loading screen, progress and logging passed");
