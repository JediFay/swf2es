// ImportAssets and ImportAssets2 in an AVM1 SWF: the SWFs it imports from,
// fetched, read and their images decoded before its first frame, theirs
// with them, then given to its VM (Avm1.installImports), where an imported
// clip plays its own SWF's actions.
//
// Every import's URL resolves against the movie's base, as the movie's own
// loads do, whichever SWF asks: the main one, one a load brought or an
// imported one (Flash Player 32's projector and plug-in).
//
// Each import of a movie makes its own copy of what it imports, from bytes
// read once, as Ruffle makes a movie of each ImportAssets: the copy goes
// with the movie that imported it, and a later movie's import of the same
// SWF runs its #initclip again. Kept for the next movie, a copy would stay
// for as long as the VM does, a level loaded over and over importing
// another SWF each time; kept weakly, whether its #initclip ran again would
// be the collector's choice.

import type { ActionList, Swf } from "@swf2es/format";
import { decodeImages, type ImageDecode } from "../bitmap/images.js";
import { type Library, readLibrary } from "../display/timeline.js";
import {
  exportsOf,
  type ImportEdge,
  type Imported,
  readImportGraph,
  walkImports,
} from "../imports.js";
import type { CaptureSession } from "../media/capture-session.js";
import type { DeviceFontProvider } from "../text/device-fonts.js";

/** An imported SWF and what it imports in turn, which its VM takes first. */
export interface Avm1Imported extends Imported {
  imports: Gathered[];
}

/** One import of a SWF: what it came from, and the characters it takes. */
export type Gathered = ImportEdge<Avm1Imported>;

/** A SWF read for an import, its images decoded. */
interface Read {
  swf: Swf;
  library: Library;
}

export class Avm1Imports {
  /** The reads under way, by URL, which another import of the URL shares. */
  private readonly reading = new Map<string, Promise<Swf | null>>();
  /**
   * Each URL's SWF, read, until the collector takes it, so a later import
   * of it while it is still about reads it no more. A read that failed is
   * not kept, so a later import asks again.
   */
  private readonly swfs = new Map<string, WeakRef<Swf>>();

  constructor(
    /** The SWF at a URL, fetched and read; null for one that failed or is no SWF. */
    private readonly read: (url: string) => Promise<Swf | null>,
    /** Where the imports' URLs resolve (Avm1Net's base). */
    private readonly base: string,
    private readonly decodeImage: ImageDecode | null,
    private readonly capture?: CaptureSession,
    private readonly deviceFonts?: DeviceFontProvider,
    /** Looks up the module of a SWF's actions compiled ahead of time (Avm1.findModule). */
    private readonly findModule?: (
      bytes: Uint8Array,
      list: ActionList | null,
    ) => Promise<void> | null,
  ) {}

  /** The imports of `swf`, at `url`, each fetched and read with its own; none for a SWF of none. */
  async gather(swf: Swf, url: string): Promise<Gathered[]> {
    const graph = await readImportGraph(
      swf,
      url,
      (at) => this.copy(at),
      () => false,
      this.base,
    );

    return walkImports<Read, Avm1Imported>(
      swf,
      url,
      graph,
      () => undefined,
      (at, read, imports) => {
        const { swf: file, library } = read;

        return { url: at, swf: file, library, exports: exportsOf(file, library), imports };
      },
      this.base,
    );
  }

  /** A library of the SWF at `url` of this import's own, its images decoded; null for none. */
  private async copy(url: string): Promise<Read | null> {
    const swf = await this.readOnce(url);
    if (!swf) {
      return null;
    }

    const library = readLibrary(swf, this.deviceFonts);
    const ready = this.capture?.prepareActions(swf, library.actions);
    const found = this.findModule?.(swf.bytes, library.actions ?? null);
    await decodeImages(library, this.decodeImage);
    if (ready || found) {
      await Promise.all([ready, found]);
    }

    return { swf, library };
  }

  private readOnce(url: string): Promise<Swf | null> {
    const kept = this.swfs.get(url);
    const swf = kept?.deref();
    if (swf) {
      return Promise.resolve(swf);
    }

    if (kept) {
      this.swfs.delete(url);
    }

    let reading = this.reading.get(url);
    if (!reading) {
      reading = this.read(url)
        .catch(() => null)
        .then((read) => {
          this.reading.delete(url);
          if (read) {
            this.swfs.set(url, new WeakRef(read));
          }

          return read;
        });
      this.reading.set(url, reading);
    }

    return reading;
  }
}
