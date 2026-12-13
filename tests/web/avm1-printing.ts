import { Avm1Assembler } from "../avm1-assembler.ts";
import { flashAssembler, script } from "../avm1-script.ts";
import * as w from "../swf-writer.ts";

function square(id: number, color: number) {
  return w.shape({
    id,
    bounds: [0, 400, 0, 400],
    fills: [color],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [400, 0] },
          { line: [400, 400] },
          { line: [0, 400] },
          { line: [0, 0] },
        ],
      },
    ],
  });
}

function actions(source: string) {
  return w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
}

// The second page is a different frame. Seeking the real clip would run its trace.
export const printJob = w.swf({
  version: 8,
  width: 320,
  height: 80,
  frameCount: 1,
  tags: [
    square(1, 0xff0000),
    square(2, 0x0000ff),
    w.sprite(3, 2, [
      w.place({ depth: 1, character: 1, matrix: { tx: 200, ty: 200 } }),
      actions("stop();"),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 1, character: 2, matrix: { tx: 200, ty: 200 } }),
      actions('trace("ran frame 2");'),
      w.showFrame(),
      w.end(),
    ]),
    w.place({ depth: 1, character: 3, name: "page" }),
    actions(`
      var job = new PrintJob();
      trace("ready " + job.start() + " " + job.addPage(0));
      _root.onMouseDown = function() {
        var area = {xMin:10, yMin:10, xMax:40, yMax:50};
        var another = new PrintJob();
        trace("start " + job.start() + " " + another.start() + " " + typeof new PrintJob());
        trace(job.orientation + " " + job.pageWidth + " " + job.pageHeight + " " + job.paperWidth + " " + job.paperHeight);
        trace("pages " + job.addPage(page, area) + " " + job.addPage("_root.page", area, {printAsBitmap:true}, 2));
        page._xscale = -200;
        trace("mirror " + job.addPage(page, {xMin:-40,yMin:10,xMax:-10,yMax:50}));
        page._visible = false;
        trace("level " + job.addPage(0, area) + " " + page._currentframe);
        trace("failed " + job.addPage(99) + " " + job.addPage(page));
        job.send();
        job.send();
        trace("done " + job.addPage(page));
      };
    `),
    w.showFrame(),
    w.end(),
  ],
});

// The compiler writes GetURL or GetURL2, not a call to a global function.
export function legacy(box: string, bitmap: boolean, level: boolean, labels = true) {
  const url = (bitmap ? "printasbitmap:#" : "print:#") + box;
  const body = new Avm1Assembler();
  if (level) {
    body.getUrl(url, "_level0");
  } else {
    body.push(url, "_root").action(0x9a, [0]);
  }

  body.push("printed").trace().end();
  const first = new Avm1Assembler()
    .op("Stop")
    .getUrl(url, "_level0")
    .defineFunction("onMouseDown", [], body)
    .push("ready")
    .trace()
    .end();

  return w.swf({
    version: 6,
    width: 320,
    height: 80,
    frameCount: 3,
    tags: [
      square(1, 0xff0000),
      square(2, 0x0000ff),
      ...(labels ? [w.frameLabel("title"), w.frameLabel("#p"), w.frameLabel("#p")] : []),
      w.place({ depth: 1, character: 1 }),
      w.doAction([...first.bytes()]),
      w.showFrame(),
      ...(labels ? [w.frameLabel("area"), w.frameLabel("#b")] : []),
      w.remove(1),
      w.place({ depth: 1, character: 1, matrix: { a: 4, d: 2 } }),
      actions('trace("ran #b");'),
      w.showFrame(),
      ...(labels ? [w.frameLabel("#p")] : []),
      w.remove(1),
      w.place({ depth: 1, character: 2, matrix: { tx: 400 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A Loader may attach AVM1 before its renderer exists. Its child prints all
// three unlabelled frames at the child's Stage size.
export const hostSource = `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.utils.ByteArray;

  public class PrintHost extends Sprite {
    public function PrintHost() {
      var child:Loader = new Loader();
      addChild(child);
      var bytes:ByteArray = new ByteArray();
      for each (var b:uint in [${legacy("bmovie", true, false, false).join(",")}]) {
        bytes.writeByte(b);
      }
      bytes.position = 0;
      child.loadBytes(bytes);
    }
  }
}`;
