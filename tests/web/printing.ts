// Print the same Sprite twice, changing it between pages. With --serve,
// open the URL and choose Save as PDF to check the actual print dialog.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import { serve } from "../player/serve.ts";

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
      await p.load(Uint8Array.from(${JSON.stringify([...swf])}));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return lines;
    })()`);
    assert.equal(ready.exception, null, ready.exception ?? "browser exception");
    assert.deepEqual(ready.value, ["ready true false", "inactive 2057"]);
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
      lines: [...ready.value, "another 2141", "portrait 595 842 595 842", "sent"],
      prints: [
        [
          [1190, 1684, [23, 53, 92, 255], [38, 122, 231, 255], [255, 255, 255, 255]],
          [960, 520, [0, 128, 96, 255], [255, 128, 128, 255], [255, 255, 255, 255]],
        ],
      ],
      frames: 0,
    });

    await evaluate("document.querySelector('swf2es-player').remove()");
    const { data } = await send<{ data: string }>("Page.printToPDF", { preferCSSPageSize: true });
    const pdf = Buffer.from(data, "base64");
    writeFileSync(`${out}print.pdf`, pdf);
    assert.equal(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 2);
  });
  console.log("printing: two page snapshots, clipping, alpha and dialog cleanup passed");
}
