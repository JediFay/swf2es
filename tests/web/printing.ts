// Print the same Sprite twice, changing it between pages. With --serve,
// open the URL and choose Save as PDF to check the actual print dialog.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import { serve } from "../player/serve.ts";
import { hostSource, legacy, printJob } from "./avm1-printing.ts";

const out = fileURLToPath(new URL("out/printing/", import.meta.url));
const abc = compiler(out)(
  "PrintTest",
  readFileSync(new URL("scripts/PrintTest.as", import.meta.url), "utf8"),
);
const swf = bare(abc, 1, "PrintTest", 320, 80, 32);
writeFileSync(`${out}print.swf`, swf);

if (process.argv.includes("--serve")) {
  const dist = fileURLToPath(new URL("../../packages/swf2es/dist/", import.meta.url));
  writeFileSync(
    `${out}index.html`,
    `<!doctype html>
<link rel="icon" href="data:,"><title>swf2es printing</title><script type="module" src="dist/swf2es.js"></script>
<swf2es-player width="320" height="80" src="print.swf"></swf2es-player>
<p>Choose Save as PDF to check both pages. <a href="print.swf" download>Save the SWF</a></p>`,
  );
  const { url } = await serve([
    ["/dist/", dist],
    ["/", out],
  ]);
  console.log(`Print test at ${url}\nSWF at ${out}print.swf`);
} else {
  await check(
    swf,
    ["ready true false", "inactive 2057"],
    ["another 2141", "portrait 595 842 595 842", "sent"],
    [
      [1190, 1684, [23, 53, 92, 255], [38, 122, 231, 255], [255, 255, 255, 255]],
      [960, 520, [0, 128, 96, 255], [255, 128, 128, 255], [255, 255, 255, 255]],
    ],
    "print",
  );
  const outside = [0, 0, 0, 0];
  await check(
    printJob,
    ["ready false false"],
    [
      "start true false undefined",
      "portrait 595 842 595 842",
      "pages true true",
      "mirror true",
      "level true 1",
      "failed false false",
      "done false",
    ],
    [
      [60, 80, [255, 0, 0, 255], outside, outside],
      [60, 80, [0, 0, 255, 255], outside, outside],
      [60, 80, [255, 0, 0, 255], outside, outside],
      [60, 80, [255, 255, 255, 255], outside, outside],
    ],
    "avm1",
  );
  const red = [255, 0, 0, 255];
  const blue = [0, 0, 255, 255];
  const white = [255, 255, 255, 255];
  await check(
    legacy("bframe", false, false),
    ["ready"],
    ["printed"],
    [
      [1190, 1190, red, red, red],
      [1190, 1190, blue, blue, blue],
    ],
    "bframe",
  );
  await check(
    legacy("bmax", true, true),
    ["ready"],
    ["printed"],
    [
      [1190, 595, red, red, white],
      [1190, 595, white, white, blue],
    ],
    "bmax",
  );
  await check(
    legacy("bmovie", false, true),
    ["ready"],
    ["printed"],
    [
      [1190, 595, red, white, white],
      [1190, 595, white, white, white],
    ],
    "bmovie",
  );
  const host = bare(compiler(out)("PrintHost", hostSource), 1, "PrintHost", 320, 160, 32);
  await check(
    host,
    ["ready"],
    ["printed"],
    [
      [1190, 298, red, outside, outside],
      [1190, 298, red, outside, outside],
      [1190, 298, white, outside, outside],
    ],
    "hosted",
  );
  console.log("printing: AVM1 and AVM2 snapshots, clipping, alpha and dialog cleanup passed");
}

async function check(
  movie: Uint8Array,
  initial: string[],
  lines: string[],
  pages: unknown[],
  name: string,
) {
  await withPage("runSwf", async (evaluate, send) => {
    const ready = await evaluate<string[]>(`(async () => {
      const {configure} = await import("@swf2es/web");
      configure({cache:false});
      const p = document.createElement('swf2es-player');
      p.setAttribute("width","320"); p.setAttribute("height","80");
      p.style.cssText = "position:fixed;left:0;top:0;width:320px;height:80px";
      document.body.append(p);
      window.lines = [];
      console.error = console.log = (...args) => lines.push(args.join(' '));
      const append = document.body.append.bind(document.body);
      window.prints = [];
      document.body.append = function(frame) {
        append(frame);
        if (!(frame instanceof HTMLIFrameElement)) { return; }
        const w = frame.contentWindow;
        w.print = () => {
          prints.push([...w.document.querySelectorAll('canvas')].map(c => {
            const pixel = (x,y) => [...c.getContext('2d').getImageData(x,y,1,1).data];
            return [c.width,c.height,pixel(5,5),pixel(80,380),pixel(800,420)];
          }));
          // Page.printToPDF prints the top document. Keep the actual pages
          // and print rules here when the dialog's frame is removed.
          document.head.append(w.document.querySelector('style'));
          for (const page of [...w.document.body.children]) { document.body.appendChild(page); }
          w.dispatchEvent(new Event('afterprint'));
        };
      };
      await p.load(Uint8Array.from(${JSON.stringify([...movie])}));
      // loadBytes in the AS3 wrapper may attach its AVM1 child on a later frame.
      const until = performance.now() + 5000;
      while (!lines.length && performance.now() < until) {
        await new Promise(requestAnimationFrame);
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return lines;
    })()`);
    assert.equal(ready.exception, null, ready.exception ?? "browser exception");
    assert.deepEqual(ready.value, initial);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", {
        type,
        buttons: type === "mousePressed" ? 1 : 0,
        x: 55,
        y: 35,
        button: "left",
        clickCount: 1,
      });
    }

    const result = await evaluate(
      "({lines,prints,frames:document.querySelectorAll('iframe').length})",
    );
    assert.deepEqual(result.value, {
      lines: [...initial, ...lines],
      prints: [pages],
      frames: 0,
    });

    await evaluate("document.querySelector('swf2es-player').remove()");
    const { data } = await send<{ data: string }>("Page.printToPDF", { preferCSSPageSize: true });
    const pdf = Buffer.from(data, "base64");
    writeFileSync(`${out}${name}.pdf`, pdf);
    assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, pages.length);
  });
}
