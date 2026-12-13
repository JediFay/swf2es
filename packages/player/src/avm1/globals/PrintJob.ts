// PrintJob's AS2 face, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/print_job.rs has it: MIT OR Apache-2.0, Copyright
// (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { MovieClip } from "../../display/movieclip.js";
import type { Drawer } from "../../hosts.js";
import { A4, canPrint, MAX_PPI, PrintDocument } from "../../printing.js";
import type { Avm1 } from "../avm1.js";
import { printFrames, stageArea } from "../printing.js";

type Value = avm1.Value;
const MEASURES = {
  paperHeight: A4.height,
  paperWidth: A4.width,
  pageHeight: A4.height,
  pageWidth: A4.width,
  orientation: "portrait",
};

interface Job {
  owner: avm1.Avm1Object;
  document: PrintDocument;
  failed: boolean;
}

function area(value: Value, version: number) {
  if (!(value instanceof avm1.Avm1Object)) {
    return null;
  }

  const read = (name: string) => avm1.toNumber(avm1.get(value, name, version), version);
  const x = read("xMin");
  const y = read("yMin");
  const width = read("xMax") - x;
  const height = read("yMax") - y;
  return Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
    ? { x, y, width, height }
    : null;
}

export class Avm1Printing {
  /** A Loader may attach the movie before the AS3 player's renderer is ready. */
  host?: { readonly drawer: Drawer | null };

  private get drawer() {
    return this.host?.drawer ?? this.movie.drawer;
  }

  private inGesture = false;
  private active?: Job;
  private readonly started = new WeakMap<avm1.Avm1Object, boolean>();

  constructor(private readonly movie: Avm1) {}

  // AS2 asks for one synchronous sequence. Drop abandoned pages on return,
  // even when an event handler throws or the SWF keeps the job object.
  gesture<T>(body: () => T): T {
    if (this.inGesture) {
      return body();
    }

    this.inGesture = true;
    try {
      return body();
    } finally {
      this.inGesture = false;
      this.active = undefined;
    }
  }

  private available(): boolean {
    return this.inGesture && !this.active && !!this.drawer && canPrint() && !PrintDocument.busy;
  }

  printMovie(target: string, box: string, bitmap: boolean, version: number): void {
    if (!this.available()) {
      return;
    }

    const clip = this.movie.resolve(target, version);
    if (clip instanceof MovieClip && this.drawer && this.available()) {
      printFrames(this.movie, this.drawer, clip, box, bitmap);
    }
  }

  private start(owner: avm1.Avm1Object): boolean {
    if (!this.started.has(owner) || !this.available()) {
      return false;
    }

    this.active = { owner, document: new PrintDocument(1), failed: false };
    this.started.set(owner, true);
    return true;
  }

  private addPage(owner: avm1.Avm1Object, args: Value[], v: number): boolean {
    const job = this.active;
    const drawer = this.drawer;
    if (!job || job.owner !== owner || job.failed || !drawer) {
      return false;
    }

    const [target, rect, options, frame] = args;
    const clip =
      typeof target === "number" ? this.movie.level(target) : this.movie.resolve(target, v);
    if (!(clip instanceof MovieClip)) {
      job.failed = true;
      return false;
    }

    const crop = area(rect, v) ?? stageArea(this.movie, clip);
    const bitmap =
      options instanceof avm1.Avm1Object &&
      avm1.toBoolean(avm1.get(options, "printAsBitmap", v), v);
    const n = avm1.toNumber(frame, v) | 0;
    // A getter may have sent the job or failed another addPage.
    if (this.active !== job || job.failed) {
      return false;
    }

    job.failed = !job.document.add(drawer, A4, clip, crop, n, MAX_PPI, bitmap, "screen");

    return !job.failed;
  }

  private send(owner: avm1.Avm1Object): undefined {
    const job = this.active;
    if (job?.owner === owner) {
      this.active = undefined;
      job.document.send(null);
    }

    return undefined;
  }

  printJobClass(): avm1.Avm1Object {
    const realm = this.movie.realm;
    const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE;
    // Flash's prototype has its constructor before its __proto__, which SWF 7
    // on sees: up to 6 it inherits nothing, not even toString (adl).
    const proto = new avm1.Avm1Object();

    let measured = false;
    const constr = realm.classOf(
      proto,
      (self) => {
        if (this.active) {
          return undefined;
        }

        this.started.set(self, false);
        // The first job made adds the measures to the prototype, over what a
        // script set there, in its place; later jobs add none again, not even
        // one deleted. Read of anything but a job, they are undefined (adl).
        if (!measured) {
          measured = true;
          for (const [name, value] of Object.entries(MEASURES)) {
            const p = proto.define(name, undefined, 0);
            p.get = realm.method((job) => {
              const active = this.started.get(job);
              if (active === undefined) {
                return undefined;
              }

              return active ? value : 0;
            });
            p.set = realm.method(() => undefined);
          }
        }

        return self;
      },
      () => undefined,
    );
    proto.define("__proto__", realm.objectProto, FIXED | avm1.VERSION_7);
    proto.define(
      "start",
      realm.method((o) => this.start(o)),
      FIXED | avm1.VERSION_7,
    );
    proto.define(
      "addPage",
      realm.method((o, args, v) => this.addPage(o, args, v)),
      FIXED | avm1.VERSION_7,
    );
    proto.define(
      "send",
      realm.method((o) => this.send(o)),
      FIXED | avm1.VERSION_7,
    );
    return constr;
  }
}
