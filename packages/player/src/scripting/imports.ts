// ImportAssets and ImportAssets2 in an AS3 SWF: the SWFs it imports from,
// fetched and linked before its own code, their classes in its domain, their
// fonts in its fields' reach and the characters it names under its own ids.
// Many SWFs of a game import the same library, so each URL is fetched and
// read once while a domain that linked it lives, and linked once into a
// domain and the domains under it.
import { definesImports, isAs3, type Swf } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import { decodeImages } from "../bitmap/images.js";
import { type Library, readLibrary } from "../display/timeline.js";
import type { FetchRequest } from "../hosts.js";
import {
  exportsOf,
  type ImportEdge,
  type Imported,
  readImported,
  readImportGraph,
  take,
  walkImports,
} from "../imports.js";
import type { Scripting } from "../scripting.js";

type Linking = Promise<Imported | null>;

export class Imports {
  /** The reads under way, by URL, which a second import of the URL shares. */
  private readonly reading = new Map<string, Promise<Swf | null>>();
  /**
   * Each URL's SWF, read, for as long as something keeps it, as a domain
   * that linked it does. A read that failed is not kept, so a later import
   * asks again.
   */
  private readonly swfs = new Map<string, WeakRef<Swf>>();
  /** Each URL's SWF linked into a domain, which the domains under it share. */
  private readonly linked = new WeakMap<avm2.Domain, Map<string, Linking>>();
  /** What the main domain linked, by URL, which a background worker is handed (handed). */
  private readonly main = new Map<string, Swf>();
  /** A background worker's: the SWFs its primordial imported, read in place of a fetch (give). */
  private readonly given = new Map<string, Uint8Array>();

  constructor(private readonly s: Scripting) {}

  /**
   * The imports of `swf`, at `url`, into `domain`, done before its code
   * links: its library given their fonts and the characters it names. One
   * that fails to link is left out, its error reported, and the importer
   * plays on without it.
   */
  async resolve(swf: Swf, library: Library, domain: avm2.Domain, url: string): Promise<void> {
    if (!definesImports(swf)) {
      return;
    }

    const made = (at: string) => this.linkedIn(domain, at);
    const graph = await readImportGraph(
      swf,
      url,
      async (at) => {
        const read = await this.read(at);

        return read && { swf: read };
      },
      (at) => made(at) !== undefined,
    );

    const edges = walkImports(swf, url, graph, made, (at, read, imports) => {
      let urls = this.linked.get(domain);
      if (!urls) {
        urls = new Map();
        this.linked.set(domain, urls);
      }

      const linking = this.link(at, read.swf, domain, imports);
      urls.set(at, linking);

      return linking;
    });

    await this.take(library, edges);
  }

  /** The SWF at `url`, fetched and read once whatever imports it, AVM1 movies' imports too. */
  read(url: string): Promise<Swf | null> {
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
      reading = this.fetch(url).then((swf) => {
        this.reading.delete(url);
        if (swf) {
          this.swfs.set(url, new WeakRef(swf));
        } else {
          this.swfs.delete(url);
        }

        return swf;
      });
      this.reading.set(url, reading);
    }

    return reading;
  }

  /**
   * The SWFs the main domain imported, by URL, as a background worker is
   * handed them: it has no network of its own, and its SWF, the main one's
   * bytes as often as not, imports the same.
   */
  handed(): [string, Uint8Array][] {
    return [...this.main].map(([url, swf]) => [url, swf.bytes]);
  }

  /** A background worker's: `swfs`, its primordial's (handed), read where it imports their URLs. */
  give(swfs: readonly [string, Uint8Array][]): void {
    for (const [url, bytes] of swfs) {
      this.given.set(url, bytes);
    }
  }

  /** The SWF at `url` as linked into `domain`, or a domain above it; undefined for none. */
  private linkedIn(domain: avm2.Domain, url: string): Linking | undefined {
    for (let d: avm2.Domain | null = domain; d; d = d.parent) {
      const known = this.linked.get(d)?.get(url);
      if (known) {
        return known;
      }
    }

    return undefined;
  }

  /** `library` given what each import took, of those that linked. */
  private async take(library: Library, edges: ImportEdge<Linking>[]): Promise<void> {
    const imported = await Promise.all(edges.map((edge) => edge.from));

    for (let i = 0; i < edges.length; i++) {
      const from = imported[i];
      if (from) {
        take(library, from, edges[i].assets);
      }
    }
  }

  /**
   * The SWF at `url` linked into `domain`, after what it imports. One that
   * fails to verify, or whose scripts throw, is reported and stays out for
   * every later import into the domain too: linked again, it would fail
   * the same way, or define its classes twice.
   */
  private async link(
    url: string,
    swf: Swf,
    domain: avm2.Domain,
    imports: ImportEdge<Linking>[],
  ): Linking {
    const library = readLibrary(swf, this.s.deviceFonts);
    library.domain = domain;

    try {
      await this.take(library, imports);
      await decodeImages(library, this.s.decodeImage);

      // Its classes are the importer's to use, as a shared library's are: its
      // scripts run, its symbols bound, but no root of it is made.
      if (isAs3(swf)) {
        const run = await this.s.code.link(swf, domain, url, library);
        run();
        this.s.bind(swf, library);
      }
    } catch (error) {
      this.s.reportUncaught(error);

      return null;
    }

    if (domain === this.s.mainDomain) {
      this.main.set(url, swf);
    }

    return { url, swf, library, exports: exportsOf(swf, library) };
  }

  private async fetch(url: string): Promise<Swf | null> {
    const given = this.given.get(url);
    if (given) {
      return readImported(given);
    }

    const fetch = this.s.fetch;
    if (!fetch) {
      return null;
    }

    const request: FetchRequest = {
      url,
      method: "GET",
      headers: [],
      body: null,
      purpose: "content",
    };
    // No Loader's close ends it, only the VM's end: its fetch is cut off as
    // the VM is destroyed (fetchWhile under Scripting's stopped signal).
    const result = await fetch(request, new AbortController().signal).catch(() => null);
    return result?.bytes ? readImported(result.bytes) : null;
  }
}
