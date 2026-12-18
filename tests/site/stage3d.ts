import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { bare } from "../player/cases.ts";
import { decodePng } from "../player/image.ts";
import { compileScripts } from "../player/scripts.ts";

interface Page {
  value<T>(expression: string): Promise<T>;
  send<T>(method: string, params?: object): Promise<T>;
  until(expression: string): Promise<void>;
  navigate(path: string): Promise<void>;
  out: string;
  site: string;
}

/** The browser build's chunk of Stage3D's WebGL backend in the built site, by the message only its factory throws. */
function backendChunk(site: string): string {
  const chunks = readdirSync(`${site}player/chunks/`).filter((file) => file.endsWith(".js"));
  const found = chunks.filter((file) =>
    readFileSync(`${site}player/chunks/${file}`, "utf8").includes("WebGL2 is unavailable"),
  );
  assert.equal(found.length, 1, `the backend's chunk among ${chunks.join(" ")}`);
  return found[0];
}

export function stage3DChecks(page: Page): [string, () => Promise<void>][] {
  const { value, send, until, navigate, out, site } = page;
  const logHas = (text: string) =>
    `document.getElementById('log').innerText.includes(${JSON.stringify(text)})`;
  const backend = () => backendChunk(site);
  const backendRequests = () =>
    value<number>(
      `performance.getEntriesByType('resource').filter(e => e.name.endsWith(${JSON.stringify(`/player/chunks/${backend()}`)})).length`,
    );
  const clear = () => value("document.getElementById('log').replaceChildren()");
  const click = (id: string) => value(`document.getElementById('${id}').click()`);
  const ready = () => until(logHas("site-stage3d ready"));
  /** The play page as a first visit finds it: the switches' kept choices forgotten. */
  const firstVisit = async () => {
    await navigate("play/");
    await value("(localStorage.clear(), true)");
    await navigate("play/");
  };
  const remember = () =>
    value(`(() => {
      globalThis.siteStage3DCanvas = [...document.getElementById('player').shadowRoot.querySelectorAll('canvas')]
        .find(c => c.width === 32 && c.height === 32);
      if (!globalThis.siteStage3DCanvas) throw new Error('no Stage3D surface');
    })()`);
  const retired = async () => {
    assert.equal(
      await value(
        "!siteStage3DCanvas.isConnected && siteStage3DCanvas.getContext('webgl2').isContextLost()",
      ),
      true,
    );
    await value("delete globalThis.siteStage3DCanvas");
  };
  const canvases = () =>
    value<number>("document.getElementById('player').shadowRoot.querySelectorAll('canvas').length");
  /** The Stage3D fixture given to the page's file input. */
  const load = async () => {
    const abc = compileScripts(
      [
        {
          name: "SiteStage3D",
          source: readFileSync(new URL("SiteStage3D.as", import.meta.url), "utf8"),
        },
      ],
      `${out}stage3d`,
    ).get("SiteStage3D") as Uint8Array;
    const file = `${out}stage3d.swf`;
    writeFileSync(file, bare(abc, 1, "SiteStage3D", 96, 96));
    const { result } = await send<{ result: { objectId: string } }>("Runtime.evaluate", {
      expression: "document.getElementById('file')",
    });
    await send("DOM.setFileInputFiles", { objectId: result.objectId, files: [file] });
  };
  /** The Stage3D fixture opened, settled with a context or with #3702, as the switch says. */
  const open = async (stage3D: boolean) => {
    await load();
    if (stage3D) {
      await ready();
    } else {
      await until(logHas("site-stage3d worker replied"));
      await until(logHas("site-stage3d unavailable 3702"));
    }
  };

  return [
    [
      "closing while a SWF waits for Stage3D's backend cannot restart it",
      async () => {
        await send("Page.addScriptToEvaluateOnNewDocument", {
          source: "performance.setResourceTimingBufferSize(5000)",
        });
        await firstVisit();
        const path = `${site}player/chunks/${backend()}`;
        const source = readFileSync(path, "utf8");
        const original = path.replace(/\.js$/, "-original.js");
        const originalName = original.slice(original.lastIndexOf("/") + 1);
        writeFileSync(original, source);
        writeFileSync(
          path,
          `
          export * from "./${originalName}";
          await new Promise(resolve => { globalThis.releaseSiteStage3D = resolve; });
        `,
        );
        try {
          // On by default: the SWF's requestContext3D imports the backend, which waits.
          await load();
          await until("typeof globalThis.releaseSiteStage3D === 'function'");
          await click("close");
          await value("releaseSiteStage3D()");
          // Await the same import so its late completion can make its context.
          await value(
            `import(new URL(${JSON.stringify(`../player/chunks/${backend()}`)}, location.href).href).then(() => true)`,
          );
          await value(
            "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))",
          );
        } finally {
          writeFileSync(path, source);
          rmSync(original);
        }

        assert.equal(await value("document.getElementById('status').textContent"), "Closed.");
        assert.equal(await value("document.getElementById('player').hidden"), true);
        assert.equal(await value("document.getElementById('player').player === null"), true);
        assert.equal(await canvases(), 0);
        assert.equal(await value<boolean>(logHas("site-stage3d ready")), false);
      },
    ],
    [
      "Stage3D is on by default, draws beside a real Worker, restarts and releases its contexts",
      async () => {
        await firstVisit();
        assert.equal(await value("document.getElementById('stage3d').checked"), true);
        assert.equal(await backendRequests(), 0, "a fresh page eagerly fetched the backend");
        await clear();
        await open(true);
        await until(logHas("site-stage3d worker replied"));
        assert.ok((await backendRequests()) > 0);
        // The backend is the browser build's own copy of @swf2es/context3d: its errors are
        // Flash's, a program too short for AGAL #3615 to the SWF's catch.
        assert.equal(await value<boolean>(logHas("site-stage3d caught 3615")), true);
        assert.equal(await canvases(), 2);
        await remember();
        const box = await value<number[]>(`(() => {
          const rect = siteStage3DCanvas.getBoundingClientRect();
          return [rect.x + 16, rect.y + 16];
        })()`);
        const shot = await send<{ data: string }>("Page.captureScreenshot", {
          format: "png",
          clip: { x: box[0], y: box[1], width: 1, height: 1, scale: 1 },
        });
        const pixel = decodePng(Buffer.from(shot.data, "base64"));
        assert.deepEqual([...pixel.data], [0, 255, 0, 255]);
        // The performance meter shows above Stage3D's layer in every corner. Its background lets
        // what is under it through: inside its border, the screen is that background laid over
        // what shows there with the meter hidden, as only a meter on top draws it. That tells
        // only where what is under differs from the meter's fill by more than about 17 a channel
        // (the 12 allowed, over the fill's 0.7), as Stage3D's green and the display list's colours
        // do from the theme's panel; and only the top left corner lies over the SWF's 32 by 32
        // back buffer, the others over the display list around it.
        const pixelAt = async (x: number, y: number) => {
          const shot = await send<{ data: string }>("Page.captureScreenshot", {
            format: "png",
            clip: { x, y, width: 1, height: 1, scale: 1 },
          });
          return [...decodePng(Buffer.from(shot.data, "base64")).data].slice(0, 3);
        };
        let visible = 0;
        for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
          const at = await value<{ x: number; y: number; background: string }>(`(() => {
            const player = document.getElementById('player');
            player.performanceMeterCorner = ${JSON.stringify(corner)};
            player.performanceMeter = true;
            const meter = player.shadowRoot.querySelector('.meter');
            const rect = meter.getBoundingClientRect();
            return { x: rect.x + 2, y: rect.y + 2, background: getComputedStyle(meter).backgroundColor };
          })()`);
          await new Promise((done) => setTimeout(done, 100));
          const shown = await pixelAt(at.x, at.y);
          await value("(document.getElementById('player').performanceMeter = false, true)");
          await new Promise((done) => setTimeout(done, 100));
          const under = await pixelAt(at.x, at.y);
          const [fill, alpha] = cssColor(at.background);
          assert.ok(alpha > 0.3 && alpha < 1, `the meter's background is ${at.background}`);
          const expected = fill.map((c, i) => alpha * c + (1 - alpha) * under[i]);
          assert.ok(
            expected.every((c, i) => Math.abs(c - shown[i]) <= 12),
            `the meter at the ${corner} is not on top: ${shown} for ${expected.map(Math.round)} over ${under}`,
          );
          if (shown.some((c, i) => Math.abs(c - under[i]) > 30)) {
            visible++;
          }
        }
        assert.ok(visible > 0, "the meter changed no corner it covered");
        await value(
          "(Object.assign(document.getElementById('player'), { performanceMeter: false, performanceMeterCorner: 'top-left' }), true)",
        );
        const report = new URL(
          await value<string>(`(() => {
            const link = document.getElementById('report');
            link.dispatchEvent(new Event('focus'));
            return link.href;
          })()`),
        );
        assert.match(report.searchParams.get("body") ?? "", /Stage3D: enabled\b/);
        await clear();
        await click("reload");
        await ready();
        await retired();
        await remember();
        await clear();
        // Off: the SWF restarts without a context, and the choice is kept for the next visit.
        await click("stage3d");
        await until(logHas("site-stage3d unavailable 3702"));
        await until(logHas("site-stage3d worker replied"));
        await retired();
        assert.equal(await canvases(), 1);
        await navigate("play/");
        assert.equal(await value("document.getElementById('stage3d').checked"), false);
        await clear();
        await open(false);
        assert.equal(await canvases(), 1);
        await clear();
        await click("stage3d");
        await ready();
        await remember();
        await click("close");
        await retired();
        assert.equal(await value("document.getElementById('status').textContent"), "Closed.");
        await navigate("play/");
        assert.equal(await value("document.getElementById('stage3d').checked"), true);
      },
    ],
    [
      "Sharp Bitmaps switches the running renderer independently of Stage3D",
      async () => {
        await firstVisit();
        assert.deepEqual(
          await value(
            "[...document.querySelectorAll('.controls [role=switch]')].map(e => [e.labels[0].textContent.trim(), e.checked])",
          ),
          [
            ["Enable Stage3D", true],
            ["Sharp Bitmaps", false],
            ["Smooth Animation (2×)", false],
          ],
        );
        await click("sharp-bitmaps");
        await open(true);
        const displayDraws =
          "document.getElementById('player').player.scripting.drawer.displayDraws";
        assert.equal(await value(displayDraws), true);
        await clear();
        await click("stage3d");
        await until(logHas("site-stage3d unavailable 3702"));
        assert.equal(await value(displayDraws), true);
        await clear();
        await click("sharp-bitmaps");
        await until(logHas("site-stage3d unavailable 3702"));
        assert.equal(await value(displayDraws), false);
        await clear();
        await click("stage3d");
        await ready();
        assert.equal(await value(displayDraws), false);
      },
    ],
    [
      "a SWF asking for noScale is shown at its own size, with Stage3D and without",
      async () => {
        await firstVisit();
        const abc = compileScripts(
          [
            {
              name: "SiteNoScale",
              source: readFileSync(new URL("SiteNoScale.as", import.meta.url), "utf8"),
            },
          ],
          `${out}noscale`,
        ).get("SiteNoScale") as Uint8Array;
        const file = `${out}noscale.swf`;
        writeFileSync(file, bare(abc, 1, "SiteNoScale", 96, 96));
        const { result } = await send<{ result: { objectId: string } }>("Runtime.evaluate", {
          expression: "document.getElementById('file')",
        });
        await send("DOM.setFileInputFiles", { objectId: result.objectId, files: [file] });
        const width = () =>
          value<number>("document.getElementById('stage').getBoundingClientRect().width");
        const authored = "document.getElementById('stage').classList.contains('authored')";
        const ownSize = async (how: string) => {
          await until(logHas("site-noscale ready"));
          await until(authored);
          assert.ok(Math.abs((await width()) - 96) <= 2, `the box is ${await width()} wide ${how}`);
        };
        await ownSize("with Stage3D");
        // It never asks for a context: Stage3D on leaves it as with Stage3D off.
        assert.equal(await canvases(), 1);
        assert.equal(await backendRequests(), 0, "a SWF that never asks fetched the backend");

        await clear();
        await click("stage3d");
        await ownSize("without Stage3D");

        await clear();
        await click("stage3d");
        await ownSize("with Stage3D again");
      },
    ],
  ];
}

/**
 * A computed CSS colour's sRGB channels, 0 to 255, and its alpha: rgb(), rgba() or a
 * color(srgb …) as a color-mix() computes.
 */
function cssColor(text: string): [number[], number] {
  const numbers = (text.match(/[\d.]+/g) ?? []).map(Number);
  if (text.startsWith("color(srgb")) {
    return [numbers.slice(0, 3).map((c) => c * 255), numbers[3] ?? 1];
  }

  return [numbers.slice(0, 3), numbers[3] ?? 1];
}
