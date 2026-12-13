// The browser offers one virtual printer. Paper sizes and the printable
// area are in points. The actual destination is chosen in print() at send.
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../../../as3/types.js";
import { A4, canPrint, MAX_PPI, PrintDocument, type Sheet } from "../../../printing.js";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;
const PRINTER = "Print dialog";

// PaperSize's media, portrait, rounded to the closest point.
const PAPER: Record<string, [number, number]> = {
  letter: [612, 792],
  legal: [612, 1008],
  executive: [522, 756],
  statement: [396, 612],
  folio: [612, 936],
  env_10: [297, 684],
  env_monarch: [279, 540],
  a4: [A4.width, A4.height],
  a5: [420, 595],
  a6: [298, 420],
  env_b5: [499, 709],
  jis_b5: [516, 729],
  env_dl: [312, 624],
  env_c5: [459, 649],
  choukei3gou: [340, 666],
  choukei4gou: [255, 581],
  env_personal: [261, 468],
};

class Job {
  media = "a4";
  orientation = "portrait";
  name: string | null = "Flash";
  copies = 1;
  document?: PrintDocument;

  sheet(): Sheet {
    const [w, h] = PAPER[this.media];
    return this.orientation === "portrait" ? { width: w, height: h } : { width: h, height: w };
  }
}

interface Owner {
  $printJob?: Job;
}

function job(o: Owner): Job {
  o.$printJob ??= new Job();
  return o.$printJob;
}

export function printJobNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  let active: Job | undefined;

  function supported(): boolean {
    return !!s.drawer && canPrint();
  }

  function start(o: Owner): boolean {
    const j = job(o);
    if (active && active !== j) {
      throw s.rt.error("Error", 2141);
    }

    // Only a user's input may start a print job. Browsers cannot open a
    // print dialog before they have the pages or silently print from AIR.
    if (!supported() || PrintDocument.busy || !s.clipboard.writable) {
      return false;
    }

    j.document = new PrintDocument(j.copies);
    active = j;
    return true;
  }

  function finish(j: Job): PrintDocument | undefined {
    const doc = j.document;
    if (active === j) {
      j.document = undefined;
      active = undefined;
    }

    return doc;
  }

  function area(o: Owner): Value {
    const { width, height } = job(o).sheet();
    return s.rt.construct(s.rt.classNamed("flash.geom::Rectangle"), 0, 0, width, height);
  }

  class PrintJobNatives {
    declare $printJob?: Job;

    static get isSupported(): boolean {
      return supported();
    }

    static get supportsPageSetupDialog(): boolean {
      return false;
    }

    static get active(): boolean {
      return !!active;
    }

    static get printers(): Value {
      if (!supported()) {
        return null;
      }

      const printers = s.rt.resolve(s.rt.vector("String")).$it.instance();
      printers.$a = [PRINTER];
      return printers;
    }

    get paperWidth(): number {
      return job(this).sheet().width;
    }

    get pageWidth(): number {
      return job(this).sheet().width;
    }

    get paperHeight(): number {
      return job(this).sheet().height;
    }

    get pageHeight(): number {
      return job(this).sheet().height;
    }

    get paperArea(): Value {
      return area(this);
    }

    get printableArea(): Value {
      return area(this);
    }

    get orientation(): string {
      return job(this).orientation;
    }

    set orientation(value: Value) {
      if (value !== "portrait" && value !== "landscape") {
        throw s.rt.error("ArgumentError", 2008, "PrintJobOrientation");
      }

      job(this).orientation = value;
    }

    get printer(): string {
      return supported() ? PRINTER : "";
    }

    set printer(_value: Value) {
      // Unknown names leave the sole destination selected, as in AIR.
    }

    get jobName(): string | null {
      return job(this).name;
    }

    set jobName(value: Value) {
      const j = job(this);
      if (active === j) {
        throw s.rt.error("Error", 2037);
      }

      j.name = value == null ? null : s.rt.toString(value);
    }

    get copies(): number {
      return job(this).copies;
    }

    set copies(value: Value) {
      const j = job(this);
      if (active !== j) {
        j.copies = Math.max(1, Math.min(99, s.rt.toInt(value)));
      }
    }

    get maxPixelsPerInch(): number {
      return MAX_PPI;
    }

    get isColor(): boolean {
      return true;
    }

    // Zero means all pages. The browser handles any page range at send.
    get firstPage(): number {
      return 0;
    }

    get lastPage(): number {
      return 0;
    }

    showPageSetupDialog(): boolean {
      return false;
    }

    selectPaperSize(value: Value): void {
      const media = s.rt.toString(value);
      if (!Object.hasOwn(PAPER, media)) {
        throw s.rt.error("ArgumentError", 2008, "PaperSize");
      }

      job(this).media = media;
    }

    start(): boolean {
      return start(this);
    }

    start2(): boolean {
      return start(this);
    }

    addPage(sprite: Value, rect: Value = null, options: Value = null, frame: Value = 0): void {
      const doc = job(this).document;
      if (!doc || !sprite?.$display || !s.drawer) {
        throw s.rt.error("Error", 2057);
      }

      const r = rect as As3<"flash.geom::Rectangle">;
      const bounds =
        rect == null
          ? null
          : {
              x: s.rt.prop(r, "x"),
              y: s.rt.prop(r, "y"),
              width: s.rt.prop(r, "width"),
              height: s.rt.prop(r, "height"),
            };
      const opts = options as As3<"flash.printing::PrintJobOptions">;
      const ppi = opts && s.air ? s.rt.prop(opts, "pixelsPerInch") : NaN;
      const method = options?.$printMethod;
      const bitmap =
        method === "bitmap" || (method !== "vector" && !!opts && s.rt.prop(opts, "printAsBitmap"));
      if (
        !doc.add(
          s.drawer,
          job(this).sheet(),
          sprite.$display,
          bounds,
          s.rt.toInt(frame),
          ppi > 0 ? Math.min(MAX_PPI, ppi) : MAX_PPI,
          bitmap,
        )
      ) {
        throw s.rt.error("Error", 2057);
      }
    }

    send(): void {
      const j = job(this);
      finish(j)?.send(j.name);
    }

    terminate(): void {
      finish(job(this));
    }
  }

  class PrintJobOptionsNatives {
    declare $printMethod?: string;

    get printMethod(): string | null {
      return this.$printMethod ?? null;
    }

    set printMethod(value: Value) {
      if (value !== "auto" && value !== "bitmap" && value !== "vector") {
        throw s.rt.error("ArgumentError", 2008, "printMethod");
      }

      this.$printMethod = value;
    }
  }

  avm2.registerNativeClass(natives, "flash.printing::PrintJob", PrintJobNatives);
  avm2.registerNativeClass(natives, "flash.printing::PrintJobOptions", PrintJobOptionsNatives);
  return natives;
}
