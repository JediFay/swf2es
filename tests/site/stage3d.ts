import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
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

export function stage3DChecks(page: Page): [string, () => Promise<void>][] {
  const { value, send, until, navigate, out, site } = page;
  const logHas = (text: string) =>
    `document.getElementById('log').innerText.includes(${JSON.stringify(text)})`;
  const backendRequests =
    "performance.getEntriesByType('resource').filter(e => /\\/app\\/stage3d\\.js$/.test(e.name)).length";
  const clear = () => value("document.getElementById('log').replaceChildren()");
  const click = (id: string) => value(`document.getElementById('${id}').click()`);
  const ready = () => until(logHas("site-stage3d ready"));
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
  const open = async () => {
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
    await until(logHas("site-stage3d worker replied"));
    await until(logHas("site-stage3d unavailable 3702"));
  };

  return [
    [
      "closing during the optional Stage3D import cannot restart the SWF",
      async () => {
        await send("Page.addScriptToEvaluateOnNewDocument", {
          source: "performance.setResourceTimingBufferSize(5000)",
        });
        await navigate("play/");
        await open();
        assert.equal(await value(backendRequests), 0, "default playback fetched the backend");
        const path = `${site}app/stage3d.js`;
        const source = readFileSync(path, "utf8");
        const original = `${site}app/stage3d-original.js`;
        writeFileSync(original, source);
        writeFileSync(
          path,
          `
          export * from "./stage3d-original.js";
          await new Promise(resolve => { globalThis.releaseSiteStage3D = resolve; });
        `,
        );
        try {
          await click("stage3d");
          await until("typeof globalThis.releaseSiteStage3D === 'function'");
          await click("close");
          await value("releaseSiteStage3D()");
          // Await the same import so its late completion can resume play().
          await value("import(new URL('../app/stage3d.js', location.href).href).then(() => true)");
        } finally {
          writeFileSync(path, source);
          rmSync(original);
        }

        assert.equal(await value("document.getElementById('status').textContent"), "Closed.");
        assert.equal(await value("document.getElementById('player').hidden"), true);
        assert.equal(await value("document.getElementById('player').player === null"), true);
      },
    ],
    [
      "Stage3D opts in, draws beside a real Worker, restarts and releases its contexts",
      async () => {
        await navigate("play/");
        assert.equal(await value("document.getElementById('stage3d').checked"), false);
        await open();
        assert.equal(await value(backendRequests), 0, "default playback fetched the backend");
        await clear();
        await click("stage3d");
        await ready();
        assert.ok((await value<number>(backendRequests)) > 0);
        // The backend is the page's own copy of @swf2es/context3d, not the player's: its errors
        // are still Flash's, a program too short for AGAL #3615 to the SWF's catch.
        assert.equal(await value<boolean>(logHas("site-stage3d caught 3615")), true);
        assert.equal(
          await value(
            "document.getElementById('player').shadowRoot.querySelectorAll('canvas').length",
          ),
          2,
        );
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
        await click("stage3d");
        await until(logHas("site-stage3d unavailable 3702"));
        await until(logHas("site-stage3d worker replied"));
        await retired();
        assert.equal(
          await value(
            "document.getElementById('player').shadowRoot.querySelectorAll('canvas').length",
          ),
          1,
        );
        await clear();
        await click("stage3d");
        await ready();
        await remember();
        await click("close");
        await retired();
        assert.equal(await value("document.getElementById('status').textContent"), "Closed.");
        await navigate("play/");
        assert.equal(await value("document.getElementById('stage3d').checked"), false);
        assert.equal(await value(backendRequests), 0, "a fresh page eagerly fetched the backend");
      },
    ],
    [
      "Sharp Bitmaps switches the running renderer independently of Stage3D",
      async () => {
        await navigate("play/");
        assert.deepEqual(
          await value(
            "[...document.querySelectorAll('.controls [role=switch]')].map(e => [e.labels[0].textContent.trim(), e.checked])",
          ),
          [
            ["Enable Stage3D", false],
            ["Sharp Bitmaps", false],
            ["Smooth Animation (2×)", false],
          ],
        );
        await click("sharp-bitmaps");
        await open();
        const displayDraws =
          "document.getElementById('player').player.scripting.drawer.displayDraws";
        assert.equal(await value(displayDraws), true);
        assert.equal(await value(backendRequests), 0);
        await click("stage3d");
        await ready();
        assert.equal(await value(displayDraws), true);
        await clear();
        await click("sharp-bitmaps");
        await ready();
        assert.equal(await value(displayDraws), false);
      },
    ],
    [
      "a SWF asking for noScale is shown at its own size, with Stage3D and without",
      async () => {
        await navigate("play/");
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
        await ownSize("without Stage3D");

        await clear();
        await click("stage3d");
        await ownSize("with Stage3D");

        await clear();
        await click("stage3d");
        await ownSize("without Stage3D again");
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
