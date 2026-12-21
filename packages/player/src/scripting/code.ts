// The SWFs' code: each DoABC added to the compiler in the application
// domain its SWF loads into, compiled into a module once all of its SWF's
// are added, evaluated and linked into the runtime; and, by the module a
// stack frame is of, the domain, URL and SWF of the code that runs.
import { type CompactProgress, libraryLog, moduleKey } from "@swf2es/codegen";
import { readDoAbc, type Swf, tags } from "@swf2es/format";
import { prepareMp3 } from "@swf2es/native/mp3";
import { avm2 } from "@swf2es/runtime";
import { decodeImages } from "../bitmap/images.js";
import type { Library } from "../display/timeline.js";
import type { CachedModule, ModuleCache } from "../hosts.js";
import { namesCapture } from "../media/capture-names.js";
import type { Scripting } from "../scripting.js";
import { type Evaluated, evaluate, evaluateFunction, type Factory } from "./evaluate.js";
import {
  type HandedModule,
  type HandedModules,
  type ModuleHandover,
  type ModuleRecorder,
  namesWorkerDomain,
} from "./handover.js";
import { sha256 } from "./sha256.js";

const textEncoder = new TextEncoder();

type AsObject = avm2.AsObject;
type Value = avm2.Value;

export class Code {
  /** Each ABC's hash, by its index in the compiler; "" once its domain is dropped. */
  private readonly hashes: string[] = [];
  /** Whether each ABC was added as one of the player's own libraries, and its size in bytes, by its index. */
  private readonly builtins: boolean[] = [];
  private readonly sizes: number[] = [];
  /**
   * How many ABCs there were when the first went into a domain but the
   * root's: the libraries. The log's entries made while there were no
   * more are in every later module's context alike, so the cache's keys
   * name them by a digest taken once (see moduleKey), with the compiler's
   * epoch it was taken in.
   */
  private libraryCount: number | null = null;
  private floatReady: Promise<void> | null = null;
  private libraryLog: { epoch: number; digest: string } | null = null;
  /**
   * The compiler's application domain for each of the runtime's, by its
   * number; the compiler's index of each ABC added into one, in order; and
   * the findings each has been told (see add).
   */
  private readonly codegenDomains = new Map<number, number>([[0, 0]]);
  private readonly codegenAbcs = new Map<number, number[]>([[0, []]]);
  private readonly reported = new Map<number, Set<string>>();
  /**
   * A runtime domain let go of, by its number: no code of its SWFs is left
   * to run, nor of its descendants', which keep it while they live. The
   * compiler drops its domain, the ABCs in it and what they took, and so
   * does Code. Their hashes are no module's linked ABCs, since no live
   * domain saw them. Not if the compiler was reset since, as by another
   * player given it: its numbers are another domain's then.
   */
  private readonly domainGone = new FinalizationRegistry<{ id: number; epoch: number }>(
    ({ id, epoch }) => {
      this.forget(id, epoch);
    },
  );

  /** Let go of runtime domain `id`, which the compiler of `epoch` knew. */
  private forget(id: number, epoch: number): void {
    const target = this.codegenDomains.get(id);
    if (target === undefined) {
      return;
    }

    this.unmodelled();
    this.s.codegen.dropDomain(target, epoch);
    this.compactSoon();
    for (const index of this.codegenAbcs.get(id) ?? []) {
      this.hashes[index] = "";
    }

    this.codegenDomains.delete(id);
    this.codegenAbcs.delete(id);
    this.reported.delete(id);
    this.evictable.delete(id);
    this.revived.delete(id);
    this.revivedEarly.delete(id);
  }

  /** Whether a compaction is asked for and has not run yet, and if so, how to cancel it and whether it comes soon. */
  private compacting = false;
  private cancelCompact: (() => void) | null = null;
  private compactUrgent = false;
  /**
   * The links waiting for a revival the compiler makes a part at a time
   * (see revive), each told once the next part is done; and each revival
   * under way, by the compiler's domain.
   */
  private readonly revivalWaiters: (() => void)[] = [];
  private readonly reviving = new Map<number, Promise<void>>();
  /** When a link first waited for each revival under way, which an early one has none of until a link needs it. */
  private readonly linkWaiting = new Map<number, number>();

  /**
   * Have the compiler reuse what dropped and evicted domains took, if that
   * is worth a rebuild, a slice at a time when the page is idle: a rebuild
   * links every live ABC again, seconds for a large application, so the
   * compiler moves the domain into another instance a part at a time
   * (Codegen.compactStep) while loads go on, and this asks again while it
   * is moving. An idle callback that comes on its timeout, the page busy,
   * gets one short slice, at most one a timeout; without
   * requestIdleCallback (Safari, workers, node) a timer gives one as often.
   * While a link waits for a revival that the compiler makes so (see
   * revive), slices come more often, the page's frames still going on: the
   * next slice after one a link waited for comes as soon, as that link,
   * told, waits again but a microtask later.
   */
  private compactSoon(moving = false, urgent = this.revivalWaiters.length > 0): void {
    if (this.compacting) {
      if (!urgent || this.compactUrgent) {
        return;
      }

      // One asked for later than a waiting link wants it.
      this.cancelCompact?.();
    }

    this.compacting = true;
    this.compactUrgent = urgent;
    const compact = (idle?: IdleDeadlineLike) => {
      this.compacting = false;
      this.cancelCompact = null;
      // The idle callback's time, or a short slice; a deadline of its own
      // either way, which goes below 0, as an IdleDeadline's stops at it,
      // so that the compiler sees how far past it a part went.
      const left = idle?.timeRemaining() ?? 0;
      const end = performance.now() + (left > 0 ? left : COMPACT_Slice);
      const deadline = { timeRemaining: () => end - performance.now() };
      const waited = this.revivalWaiters.splice(0);
      let progress: CompactProgress = "none";
      try {
        progress = this.s.codegen.compactStep(deadline);
      } finally {
        // Told even when the step threw, to ask for the revival again, in
        // place if the move is gone: nothing else would wake them.
        for (const told of waited) {
          told();
        }
      }

      if (progress === "moving") {
        this.compactSoon(true, waited.length > 0);
      }
    };
    const host = globalThis as {
      requestIdleCallback?: (f: (d: IdleDeadlineLike) => void, o?: object) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    const timeout = urgent ? COMPACT_RevivingTimeout : moving ? COMPACT_MovingTimeout : 1000;
    if (host.requestIdleCallback) {
      const handle = host.requestIdleCallback(compact, { timeout });
      this.cancelCompact = () => host.cancelIdleCallback?.(handle);
    } else {
      const handle = setTimeout(compact, urgent || moving ? timeout : 0);
      this.cancelCompact = () => clearTimeout(handle);
    }
  }
  /**
   * The ABCs of each domain but the root and the main SWF's, by their
   * indices in the compiler, to revive it with once its SWF has linked and
   * it was evicted (see link); and the domains revived so, which stay live,
   * as something adds to them, or under them, again.
   */
  private readonly evictable = new Map<number, Map<number, Uint8Array>>();
  private readonly revived = new Set<number>();
  /**
   * The domains a revival begun early (see reviveEarly) took in, until a
   * link needs them and they join `revived`: a load that never links, as
   * one that fails, keeps none live for good.
   */
  private readonly revivedEarly = new Set<number>();
  /**
   * The domains a SWF was linked into in place of the one it was loaded
   * into, as every ABC of it was loaded there before (see link): each its
   * code's domain stands for that one.
   */
  private readonly stand = new WeakSet<avm2.Domain>();
  /** How many links are in progress in each domain or under it, which keep it live. */
  private readonly linking = new Map<number, number>();
  /** Modules loaded, each under a script name of its own for Runtime.codeDomain. */
  private modules = 0;
  /**
   * The URLs modules were imported from. A document has one module per
   * URL, so the same module loaded into another domain, as a SWF compiled
   * ahead of time loaded again into a sibling of the main SWF's domain,
   * whose context is the same, is imported from a URL of its own, by a
   * fragment, lest its frames name the first's script and so its domain.
   */
  private readonly importedUrls = new Set<string>();

  /** `url` absolute, as frames name it, and not yet imported by this player. */
  private uniqueUrl(url: string): string {
    const unique = new URL(url);
    if (this.importedUrls.has(unique.href)) {
      unique.hash = `swf2es-${this.importedUrls.size}`;
    }

    this.importedUrls.add(unique.href);
    return unique.href;
  }
  /**
   * The SWF each module's code came from, its URL and library, for runningUrl
   * and codeLibrary: by its script name, the module's Abc, and that.
   * Weakly: a module's code keeps its Abc for as long as it can run, and
   * once the SWF is let go, the Abc goes, its origin and entry with it.
   */
  private readonly moduleAbcs = new Map<string, WeakRef<object>>();
  /** The script names of the libraries' modules, builtin's and playerglobal's, for callerUrl. */
  private readonly libraryScripts = new Set<string>();
  /** The URLs of the SWFs whose code was ever loaded, for everUrls. */
  private readonly loadedUrls = new Set<string>();
  private readonly origins = new WeakMap<object, { url: string; library: Library }>();
  /** The least and the greatest version of the main SWF and those whose code was ever loaded (runsBefore). */
  private oldestSwf = Infinity;
  private newestSwf = -Infinity;
  private readonly moduleGone = new FinalizationRegistry<string>((script) => {
    if (!this.moduleAbcs.get(script)?.deref()) {
      this.moduleAbcs.delete(script);
    }
  });

  /**
   * The primordial's journal of its compiler, while it may hand its
   * modules to workers; a worker's side of it, where it was handed some
   * (see handover.ts).
   */
  recorder: ModuleRecorder | null = null;
  handover: ModuleHandover | null = null;

  constructor(private readonly s: Scripting) {}

  /** A call on the compiler that changes what it compiles to, journaled. */
  private journal(op: string): void {
    this.recorder?.op(op, this.s.codegen.epoch);
    this.handover?.op(op);
  }

  /** ABC `index` compiled, read or imported, journaled with its module and log. */
  private recorded(
    index: number,
    module: { text?: string; url?: string },
    log: string | null,
  ): void {
    this.recorder?.compiled(index, this.s.codegen.epoch, module, log);
    this.handover?.op(`compile ${index}`);
  }

  /**
   * ABC `index`'s module, read from the cache, refused as it loaded and
   * compiled again: not handed to a worker, which would fail on it too,
   * nor any after it.
   */
  private refused(index: number): void {
    this.recorder?.forget(index);
    this.unmodelled();
  }

  /** A call the journal does not follow: no module is handed past it. */
  private unmodelled(): void {
    if (this.recorder) {
      this.recorder.open = false;
    }

    this.handover?.stop();
  }

  /** What a worker is handed of this VM's modules, or null. */
  handedModules(): HandedModules | null {
    return this.recorder?.handed(this.hashes, this.s.rt.apiVersion) ?? null;
  }

  /** Load the libraries the SWF's code links against (builtin, playerglobal), whose scripts run on first use. */
  async loadLibraries(abcs: Uint8Array[]): Promise<void> {
    await prepareMp3();
    const root = this.s.rt.root;
    for (const abc of abcs) {
      const index = await this.add(abc, true, root);
      const ready = this.cache() ? await this.prepare([index]) : undefined;
      const linked = this.compileAll([index], root, true, undefined, ready);
      if (linked instanceof Promise) {
        await linked;
      }
    }

    if (avm2.hasFloatLibrary(abcs)) {
      this.floatReady = Promise.resolve();
    }
  }

  /** Load the SWF's DoABCs in tag order, each run unless its lazy flag defers it to first use, then its SymbolClass. */
  async loadSwf(swf: Swf, library: Library): Promise<void> {
    this.s.library = library;
    this.s.symbols.addFontLibrary(library);

    library.domain = this.s.mainDomain;
    this.s.rt.swfVersion = swf.header.version;
    this.sawVersion(library);
    const decoded = decodeImages(library, this.s.decodeImage);
    await this.s.imports.resolve(swf, library, this.s.mainDomain, this.s.url);
    const run = await this.link(swf, this.s.mainDomain, this.s.url, library, true);
    await decoded;
    run();
    this.s.bind(swf, library);
  }

  /**
   * The SWF's DoABCs compiled and linked, in tag order: what runs them,
   * each unless its lazy flag defers it to first use. Linking is
   * asynchronous, running is not, so a load can run its code in a frame.
   * `main` is the main SWF's, not an import linked into its domain first.
   */
  async link(
    swf: Swf,
    domain: avm2.Domain,
    url: string,
    library: Library,
    main = false,
  ): Promise<() => void> {
    // Every DoABC added before any compiles: avmplus has a frame's ABCs all
    // loaded before it verifies a method, so a class in the first tag may
    // extend or name one in the last (the corpus's property_priority).
    const abcs = swf.tags
      .filter((tag) => tag.code === tags.DoABC || tag.code === tags.DoABC2)
      .map((tag) => readDoAbc(swf.bytes, tag));
    // Camera.names and the rest answer at once, so the host reads the
    // devices before the first SWF that names them runs, and not for one
    // that never does: a browser's first enumeration costs a cold start
    // more than a tenth of a second. Started here, it reads while the SWF
    // compiles and links, which runs none of its code; awaited at the end.
    const capture =
      this.s.captureUnprepared && namesCapture(abcs.map(({ abc }) => abc))
        ? this.s.prepareCapture()
        : null;
    if (
      abcs.some(({ abc }) => {
        const version = this.s.codegen.abcVersion(abc);
        return version?.major === 47 && version.minor >= 16;
      })
    ) {
      this.floatReady ??= this.loadLibraries([avm2.floatLibrary]);
      await this.floatReady;
    }

    // Workers are handed what was compiled up to the main SWF's code, and
    // only by a SWF that can make one: another records none of its modules.
    if (main && !namesWorkerDomain(abcs.map(({ abc }) => abc))) {
      this.recorder?.drop();
    }

    // A SWF whose every ABC the domain's chain has loaded already, as an
    // online game loads the same gear into one domain over and over,
    // defines nothing there: each of its names is defined before, and
    // finds the first load's definition, its own code's included. Flash
    // runs its scripts and lets it go with them; kept in the domain, its
    // ABCs would stay in the compiler and here for as long as the domain
    // lives. Linked into a child of its own, which its code's domain
    // stands for (codeDomain), it finds the same and goes with its code.
    // Not a SWF only some of whose ABCs were loaded: those that were not
    // define names in the domain.
    let hashes: (string | undefined)[] = [];
    if (domain !== this.s.rt.root && !main && abcs.length) {
      const loaded = new Set<string>();
      for (let d: avm2.Domain | null = domain; d; d = d.parent) {
        for (let i = 0; i < d.own.length; i++) {
          loaded.add(d.own[i]);
        }
      }

      hashes = await Promise.all(abcs.map(({ abc }) => sha256(abc)));
      if (hashes.every((hash) => loaded.has(hash as string))) {
        domain = this.s.rt.childDomain(domain);
        this.stand.add(domain);
      }
    }

    const added: { index: number; lazy: boolean }[] = [];
    const runs: (() => void)[] = [];
    this.pin(domain, 1);
    try {
      for (const [k, { lazy, abc }] of abcs.entries()) {
        added.push({ index: await this.add(abc, false, domain, hashes[k]), lazy });
      }

      // With a module cache, each module is read or compiled first, so
      // that they all load into the runtime at once, as without one.
      const indices = added.map((a) => a.index);
      const ready = this.cache() ? await this.prepare(indices) : undefined;
      // Awaited only if a module's evaluation waits, so that where none does
      // the link goes on in the same turn, as it did before scripts.
      const linked = this.compileAll(indices, domain, false, { url, library }, ready);
      const modules = linked instanceof Promise ? await linked : linked;
      if (main) {
        this.recorder?.freeze(this.hashes, this.s.rt.apiVersion);
      }

      for (const [k, { lazy }] of added.entries()) {
        const linked = modules[k];
        if (!lazy) {
          runs.push(() => this.s.rt.run(linked));
        }
      }
    } finally {
      this.pin(domain, -1);
      this.evict(domain);
    }

    if (capture) {
      await capture;
    }

    return () => {
      for (const run of runs) {
        run();
      }
    };
  }

  /**
   * An ABC added to the compiler's domain, into the application domain of
   * the runtime's `domain`, linked against what that domain sees of those
   * before it, with what it has found: its index among all added. `hash`
   * is its hash where it was taken already.
   */
  private async add(
    abc: Uint8Array,
    builtin: boolean,
    domain: avm2.Domain,
    hash?: string,
  ): Promise<number> {
    const live = this.codegenDomainOf(domain);
    const target = typeof live === "number" ? live : await live;
    if (domain !== this.s.rt.root) {
      const told = this.reported.get(domain.id) ?? new Set<string>();
      this.reported.set(domain.id, told);
      for (const f of this.s.rt.compileUnit(domain).found) {
        const key = JSON.stringify([f.asType, f.nsKind, f.uri, f.name, f.domain, f.index]);
        const at = this.codegenAbcs.get(f.domain)?.[f.index];
        if (at !== undefined && !told.has(key)) {
          told.add(key);
          this.journal(`found ${key} ${target} ${at}`);
          this.s.codegen.found({ ...f, domain: target, abc: at });
        }
      }
    }

    const error = this.s.codegen.add(abc, builtin, target);
    if (error) {
      throw new Error(`an ABC was rejected: VerifyError #${error}`);
    }

    // Its bytes are checked by their hash, before a module is handed.
    this.journal(`add ${builtin} ${target}`);

    this.codegenAbcs.get(domain.id)?.push(this.hashes.length);
    // Nothing loads into a domain that stands for another, nor under it, so
    // it is never revived: it is evicted with no bytes to revive it with.
    if (!this.stand.has(domain)) {
      this.evictable.get(domain.id)?.set(this.hashes.length, abc.slice());
    }
    if (domain !== this.s.rt.root && this.libraryCount === null) {
      this.libraryCount = this.hashes.length;
    }

    this.builtins.push(builtin);
    this.sizes.push(abc.length);
    this.hashes.push(hash ?? (await sha256(abc)));
    return this.hashes.length - 1;
  }

  /**
   * The compiler's application domain for the runtime's `domain`, live:
   * made with its ancestors' as needed, or revived with them if evicted; a
   * promise only where it waits for a revival (see revive).
   */
  private codegenDomainOf(domain: avm2.Domain): number | Promise<number> {
    const target = this.codegenDomains.get(domain.id);
    if (target === undefined) {
      const parent = this.codegenDomainOf(domain.parent ?? this.s.rt.root);
      if (typeof parent !== "number") {
        // Made once its parent is live, unless another link made it meanwhile.
        return parent.then(() => this.codegenDomainOf(domain));
      }

      const made = this.s.codegen.childDomain(parent);
      this.journal(`domain ${parent} ${made}`);
      this.codegenDomains.set(domain.id, made);
      this.codegenAbcs.set(domain.id, []);
      if (domain !== this.s.mainDomain) {
        this.evictable.set(domain.id, new Map());
      }

      this.domainGone.register(domain, { id: domain.id, epoch: this.s.codegen.epoch });
      return made;
    }

    for (let d: avm2.Domain | null = domain; d && this.revivedEarly.delete(d.id); d = d.parent) {
      this.revived.add(d.id);
    }

    if (!this.s.codegen.isLive(target)) {
      const waiting = this.revive(domain, target);
      if (waiting) {
        return waiting.then(() => target);
      }
    }

    return target;
  }

  /**
   * Revive the compiler's evicted domain `target`, the runtime's `domain`'s,
   * with its evicted ancestors, all at once: one rebuild at most. That
   * rebuild links every live ABC again, seconds for a large application, so
   * the compiler makes it a part at a time where it is long, in another
   * instance as it compacts (Codegen.reviveDomain, stepped), and the links
   * that need the domain wait for it, each idle callback or short slice
   * doing a part, while the page goes on; a promise then, else undefined.
   */
  private revive(domain: avm2.Domain, target: number, early = false): Promise<void> | undefined {
    for (let d: avm2.Domain | null = domain; d; d = d.parent) {
      const at = this.codegenDomains.get(d.id);
      if (at === undefined || this.s.codegen.isLive(at)) {
        break;
      }

      if (!early) {
        this.revivedEarly.delete(d.id);
        this.revived.add(d.id);
      } else if (!this.revived.has(d.id)) {
        this.revivedEarly.add(d.id);
      }
    }

    const under = this.reviving.get(target);
    if (under) {
      this.linkWaits(target, early);
      return under;
    }

    this.unmodelled();
    if (this.s.codegen.reviveDomain(target, this.chainAbcs(domain), true)) {
      return undefined;
    }

    this.linkWaits(target, early);
    const waiting = this.untilLive(domain, target).finally(() => {
      this.reviving.delete(target);
      this.linkWaiting.delete(target);
    });
    this.reviving.set(target, waiting);
    return waiting;
  }

  /** The ABCs of the evicted domains from the runtime's `domain` up, by their indices in the compiler. */
  private chainAbcs(domain: avm2.Domain): Map<number, Uint8Array> {
    const abcs = new Map<number, Uint8Array>();
    for (let d: avm2.Domain | null = domain; d; d = d.parent) {
      const at = this.codegenDomains.get(d.id);
      if (at === undefined || this.s.codegen.isLive(at)) {
        break;
      }

      for (const [index, bytes] of this.evictable.get(d.id) ?? []) {
        abcs.set(index, bytes);
      }
    }

    return abcs;
  }

  /** Note when a link, not an early revival, first waits for the revival of `target`. */
  private linkWaits(target: number, early: boolean): void {
    if (!early && !this.linkWaiting.has(target)) {
      this.linkWaiting.set(target, performance.now());
    }
  }

  /**
   * Once the compiler's domain `target`, the runtime's `domain`'s, is live,
   * its revival done a part at a time, or in place if that was given up.
   * Asked again with the chain as it is then, which a move may have
   * revived part of, or an eviction lengthened. In a hidden page, whose
   * timers fire once a second, if at all, and once a link has waited
   * REVIVAL_Wait for it, it is finished in place, blocking as a revival did
   * before it was stepped, rather than wait longer than that would have
   * taken; an early revival no link waits for yet is never cut short so.
   */
  private async untilLive(domain: avm2.Domain, target: number): Promise<void> {
    while (!this.s.codegen.isLive(target)) {
      const hidden = (globalThis as { document?: { hidden?: boolean } }).document?.hidden === true;
      const since = this.linkWaiting.get(target);
      const stepped = !hidden && (since === undefined || performance.now() - since < REVIVAL_Wait);
      if (this.s.codegen.reviveDomain(target, this.chainAbcs(domain), stepped)) {
        return;
      }

      await new Promise<void>((resolve) => {
        this.revivalWaiters.push(resolve);
        this.compactSoon(true);
      });
    }
  }

  /**
   * Start reviving, without waiting, the compiler's domain a SWF loading
   * into `domain` will link against, if it was evicted, as soon as the load
   * shows a SWF: its revival, which may take seconds a part at a time (see
   * revive), then goes on while the rest of its bytes come and the loads
   * before it link. Its link waits for what is left of it.
   */
  reviveEarly(domain: avm2.Domain): void {
    for (let d: avm2.Domain | null = domain; d; d = d.parent) {
      const target = this.codegenDomains.get(d.id);
      if (target !== undefined) {
        if (!this.s.codegen.isLive(target)) {
          try {
            // A revival that fails is tried again, and fails, in the link.
            this.revive(d, target, true)?.catch(() => {});
          } catch {}
        }

        return;
      }
    }
  }

  /** Count a link in progress in `domain` (`by` 1) or one done (-1), for it and its ancestors. */
  private pin(domain: avm2.Domain, by: number): void {
    for (let d: avm2.Domain | null = domain; d; d = d.parent) {
      const count = (this.linking.get(d.id) ?? 0) + by;
      if (count > 0) {
        this.linking.set(d.id, count);
      } else {
        this.linking.delete(d.id);
      }
    }
  }

  /**
   * Evict the compiler's domain for `domain` once its SWF has linked, its
   * ABCs compiled: what they took is reused at once, not when the runtime
   * lets the domain go, which a garbage collection may put off for hundreds
   * of loads. Not the root's or the main SWF's, nor one with a link in
   * progress in it or under it, nor one revived before: an evicted domain
   * is revived, which may link every live ABC again, when a SWF loads into
   * it or under it, so a domain loaded into again stays.
   */
  private evict(domain: avm2.Domain): void {
    const target = this.codegenDomains.get(domain.id);
    if (
      target !== undefined &&
      this.evictable.has(domain.id) &&
      !this.revived.has(domain.id) &&
      !this.linking.has(domain.id)
    ) {
      this.unmodelled();
      this.s.codegen.evictDomain(target);
      this.compactSoon();
    }
  }

  /**
   * The modules of the ABCs at `indices`, each compiled against every ABC
   * added so far that its domain sees, or `ready` from the host's module
   * cache, loaded into the runtime's `domain` in order; `builtin` for the
   * player's own libraries, a SWF's with its `origin`. Each is evaluated
   * under a script name of its own, or imported from its URL, by which
   * Runtime.codeDomain finds the domain of the code running. All are
   * evaluated before any loads, as evaluating may wait (see evaluate), so
   * that they load at once; a promise only if one waited.
   */
  private compileAll(
    indices: number[],
    domain: avm2.Domain,
    builtin = false,
    origin?: { url: string; library: Library },
    ready?: Ready[],
  ): Value[] | Promise<Value[]> {
    const pending = indices.map((index, k) => this.evaluateAt(index, builtin, ready?.[k]));
    const load = (evaluated: Module[]) =>
      indices.map((index, k) =>
        this.loadAt(index, domain, builtin, evaluated[k], ready?.[k], origin),
      );
    return pending.some((e) => e instanceof Promise)
      ? Promise.all(pending).then(load)
      : load(pending as Module[]);
  }

  /**
   * ABC `index`'s module evaluated, or imported, compiled first if not
   * `ready`. A cached module that does not evaluate is compiled now, the
   * domain already as its compile left it, and its entry goes, not stored
   * again: the SWF's later modules were readied since, and the key the
   * compile now would have is not this one. The player's own need no
   * script the frames name, as codeDomain skips their code.
   */
  private evaluateAt(index: number, builtin: boolean, ready?: Ready): Module | Promise<Module> {
    const compiled = (module?: string): Module | Promise<Module> => {
      const script = `swf2es-${++this.modules}.js`;
      const source = module ?? this.compileNow(index);
      return builtin
        ? { factory: evaluateFunction(source, script), script }
        : evaluate(source, script);
    };
    if (!ready) {
      const handed = this.handover?.take(index, this.hashes);
      if (handed) {
        if (handed.url !== undefined) {
          return this.importHanded(handed);
        }

        // Read only once taken: a worker on other ABCs never reads the SWF's.
        const source = handed.module;
        return typeof source === "string" || source === undefined
          ? compiled(source ?? "")
          : source.text().then((text) => compiled(text));
      }
    }

    if (!ready?.cached) {
      return compiled(ready?.module);
    }

    if (ready.imported) {
      return { factory: ready.imported.factory, script: ready.imported.url, cached: true };
    }

    const recompiled = () => {
      this.refused(index);
      this.discard(ready.key, ready.entry);
      return compiled();
    };
    try {
      const evaluated = compiled(ready.module);
      return evaluated instanceof Promise
        ? evaluated.then((e) => ({ ...e, cached: true }), recompiled)
        : { ...evaluated, cached: true };
    } catch {
      return recompiled();
    }
  }

  /**
   * ABC `index`'s module, `evaluated`, loaded into the runtime's `domain`.
   * A cached module that the runtime refuses before loading anything of
   * it (its linked ABCs differ) is compiled now, as in evaluateAt, and
   * evaluated by a Function, as a load cannot wait: on an engine whose
   * frames name no Function's script, its code is the host's to
   * codeDomain. One that loaded part of itself cannot be, and the load
   * fails.
   */
  private loadAt(
    index: number,
    domain: avm2.Domain,
    builtin: boolean,
    evaluated: Module,
    ready?: Ready,
    origin?: { url: string; library: Library },
  ): Value {
    let script = evaluated.script;
    const run = (factory: Factory) => this.s.rt.loadInto(domain, () => factory(this.s.rt), builtin);
    let linked: Value;
    if (!evaluated.cached || !ready) {
      linked = run(evaluated.factory);
    } else {
      const loaded = domain.own.length;
      try {
        linked = run(evaluated.factory);
      } catch (e) {
        this.discard(ready.key, ready.entry);
        if (domain.own.length !== loaded) {
          throw e;
        }

        this.refused(index);
        script = `swf2es-${++this.modules}.js`;
        linked = run(evaluateFunction(this.s.codegen.compileModule(this.hashes, index), script));
      }
    }

    if (builtin) {
      this.libraryScripts.add(script);
    }

    if (origin) {
      const abc = linked as object;
      this.moduleAbcs.set(script, new WeakRef(abc));
      this.origins.set(abc, origin);
      this.loadedUrls.add(origin.url);
      this.sawVersion(origin.library);
      this.moduleGone.register(abc, script);
    }

    return linked;
  }

  /**
   * ABC `index`'s module compiled now, and journaled; with its log
   * where it may be handed to a worker.
   */
  private compileNow(index: number): string {
    const codegen = this.s.codegen;
    if (this.recorder?.open) {
      const { module, log } = codegen.compileModuleLogged(this.hashes, index);
      this.recorded(index, { text: module }, log);
      return module;
    }

    const module = codegen.compileModule(this.hashes, index);
    this.journal(`compile ${index}`);
    return module;
  }

  /** A module handed by the primordial that it had imported, imported again from its URL. */
  private async importHanded(handed: HandedModule): Promise<Module> {
    const url = this.uniqueUrl(handed.url as string);
    const factory = (await import(/* @vite-ignore */ /* webpackIgnore: true */ url)).default;
    if (typeof factory !== "function") {
      throw new Error(`swf2es: ${handed.url} is no module the player wrote`);
    }

    return { factory, script: url, cached: true };
  }

  /** The host's module cache, where it has one and the compiler has an identity to key it by. */
  private cache(): ModuleCache | null {
    return this.s.codegen.identity === null ? null : this.s.moduleCache;
  }

  /**
   * The modules of the ABCs at `indices`, in order, each from the cache if
   * it holds one for the ABC's key, what its compile fixed in the
   * compiler's domain replayed in its place, else compiled and given to
   * the cache: the domain is as compiling each would have left it either
   * way, which the next one's key names. An ABC smaller than
   * MIN_CACHED_ABC is compiled, the cache not asked. Any error of the
   * cache's is a miss.
   */
  private async prepare(indices: number[]): Promise<Ready[]> {
    const cache = this.cache();
    const ready: Ready[] = [];
    await this.digestLibraries(indices[0]);
    const smallest = cache?.minBytes ?? MIN_CACHED_ABC;
    for (const index of indices) {
      if (this.sizes[index] < smallest) {
        ready.push({ module: this.compileNow(index), key: null, cached: false });
        continue;
      }

      // Read again by the key taken again if the read let another load
      // change the compiler's domain, a few times at most.
      let key = this.moduleKey(index);
      let entry: Read | undefined;
      for (let tries = 0; cache && key !== null && tries < 3; tries++) {
        const revision = this.s.codegen.revision();
        const asked: string = key;
        try {
          entry = await read(cache, await sha256Text(asked), (url) => this.uniqueUrl(url));
        } catch {
          entry = undefined;
        }

        if (this.s.codegen.revision() === revision) {
          break;
        }

        key = this.moduleKey(index);
        if (key === asked) {
          break;
        }

        entry = undefined;
      }

      let failed = false;
      if (key !== null && entry !== undefined) {
        const { entry: cached, imported } = entry;
        if (this.s.codegen.replay(cached.log, index)) {
          this.recorded(
            index,
            cached.url === undefined ? { text: cached.module } : { url: cached.url },
            cached.log,
          );
          ready.push({ module: cached.module, key, cached: true, entry: cached, imported });
          continue;
        }

        // Done part way, the log left the domain as no compile would: the
        // module compiled now is not that key's, and the entry goes.
        this.unmodelled();
        failed = true;
        this.discard(key, cached);
      }

      const { module, log } = this.s.codegen.compileModuleLogged(this.hashes, index);
      this.recorded(index, { text: module }, log);
      if (log !== null && !failed) {
        this.store(key, module, log);
      }

      ready.push({ module, key, cached: false });
    }

    return ready;
  }

  /** Give the cache `module` and `log` under `key`'s hash, with their lengths, not waiting for it. */
  private store(key: string | null, module: string, log: string): void {
    const cache = this.cache();
    if (cache && key !== null) {
      const entry: CachedModule = { module, log, lengths: [module.length, log.length] };
      sha256Text(key)
        .then((k) => cache.put(k, entry))
        .catch(() => {});
    }
  }

  /** Have the cache let go of `entry`, or what it holds, under `key`'s hash, not waiting for it. */
  private discard(key: string | null, entry?: CachedModule): void {
    const cache = this.cache();
    if (cache && key !== null) {
      sha256Text(key)
        .then((k) => cache.delete(k, entry))
        .catch(() => {});
    }
  }

  /**
   * Take the digest of the log's entries made while only the libraries
   * were added, once a compiler's epoch, with ABC `index`, any but theirs:
   * some hundred thousand characters of the context, which keyed into each
   * module's key took milliseconds a module.
   */
  private async digestLibraries(index: number | undefined): Promise<void> {
    const count = this.libraryCount;
    const epoch = this.s.codegen.epoch;
    if (count === null || index === undefined || this.libraryLog?.epoch === epoch) {
      return;
    }

    const digest = await sha256Text(libraryLog(this.s.codegen, index, count));
    this.libraryLog = { epoch, digest };
  }

  /**
   * ABC `index`'s key, as codegen's moduleKey writes it (the swf2es command
   * keys its modules alike), the libraries' part by its digest once this
   * compiler's epoch has one. Null where there is none.
   */
  private moduleKey(index: number): string | null {
    const libraries =
      this.libraryCount !== null && this.libraryLog?.epoch === this.s.codegen.epoch
        ? { count: this.libraryCount, digest: this.libraryLog.digest }
        : null;
    return moduleKey(
      this.s.codegen,
      index,
      { hashes: this.hashes, builtins: this.builtins },
      libraries,
    );
  }

  /** An ApplicationDomain object for the runtime's `domain`: a new one at each ask, as Flash's, without running its constructor. */
  applicationDomainOf(domain: avm2.Domain): AsObject {
    const object = this.s.rt.classNamed("flash.system::ApplicationDomain").$it.instance();
    object.$domain = domain;
    return object;
  }

  /**
   * The domain of the code that asks (Runtime.codeDomain): the main SWF's
   * when no SWF's code is on the stack, only the player's.
   */
  codeDomain(): avm2.Domain {
    let domain = this.s.rt.codeDomain();
    while (this.stand.has(domain) && domain.parent) {
      domain = domain.parent;
    }

    return domain === this.s.rt.root ? this.s.mainDomain : domain;
  }

  /**
   * The URL of the SWF whose code called a gated native, for a security
   * check; null where that cannot be told, never the main SWF's for want
   * of better. `own` counts the player's frames between this one and the
   * native, the native's included. See callingScript for what is read.
   *
   * The frame accounting assumes every call keeps its frame: an engine
   * that elides tail calls (JavaScriptCore's proper tail calls) would drop
   * the runtime's frames, `return f(...)` all of them, and a call through
   * a function value would look direct. The runtime keeps its frames now,
   * calling in no tail position, and a SWF's module names its script on
   * JavaScriptCore too, but the libraries' modules do not there: a frame
   * that names none may be a native's as well as a library's. So
   * callingScript reads V8's stacks alone, and fails closed on any other
   * engine's, until the libraries name their scripts as well.
   */
  callerUrl(own: number): string | null {
    const stack = wholeStack();
    const script =
      stack === null
        ? null
        : callingScript(
            stack,
            // wholeStack's frame and this one, then the player's.
            2 + own,
            { isModule: (s) => this.isModule(s), isLibrary: (s) => this.libraryScripts.has(s) },
            this.byNameChain(),
          );
    if (script === null) {
      return null;
    }

    const abc = this.moduleAbcs.get(script)?.deref();
    return (abc && this.origins.get(abc)?.url) ?? null;
  }

  /** The runtime's frames of a call by name to a global function, measured once; null where they cannot be. */
  private byName: readonly string[] | null | undefined;

  /**
   * The exact sites of the runtime's frames between a SWF's frame and a
   * library's global function it calls by name, `fscommand(...)`, which
   * reaches it as Runtime.call, then callValue, then callClosure. Make
   * such a call to a probe of the player's own to find the sites,
   * so they are this build's, minified or not. Null where the probe does
   * not see them as expected, which no call then matches.
   */
  private byNameChain(): readonly string[] | null {
    if (this.byName !== undefined) {
      return this.byName;
    }

    let stack: string | null = null;
    const probe = () => {
      stack = wholeStack();
    };
    const holder = { proto: { [avm2.methodKey(0)]: probe } };
    this.s.rt.call(this.s.rt.methodClosure(undefined, holder as never, 0), null);
    // wholeStack, the probe, callClosure, callValue, call, then this.
    const sites = stack === null ? [] : avm2.frameSites(stack);
    const here = sites[0] === undefined || sites[0] === null ? null : avm2.siteScript(sites[0]);
    const chain = sites.slice(2, 5);
    const valid =
      here !== null &&
      chain.length === 3 &&
      chain.every((site) => site !== null && !this.isModule(avm2.siteScript(site) ?? "")) &&
      sites[1] !== null &&
      avm2.siteScript(sites[1] ?? "") === here &&
      avm2.siteScript(sites[5] ?? "") === here;
    this.byName = valid ? (chain as string[]) : null;
    return this.byName;
  }

  /** Whether `script` names a module the player loaded, a SWF's or a library's. */
  private isModule(script: string): boolean {
    return this.libraryScripts.has(script) || this.moduleAbcs.has(script);
  }

  /**
   * The URLs of every SWF whose code was ever loaded in the player, the
   * main SWF's among them: those whose code may be calling. Never fewer:
   * an unloaded SWF's timers and closures outlive its modules, which are
   * held weakly, and still run its code. Strings alone, so it costs little.
   */
  everUrls(): string[] {
    return [...new Set([this.s.url, ...this.loadedUrls])];
  }

  /** Whether more than one SWF URL has ever had code loaded, the main SWF's included. */
  hasMultipleUrls(): boolean {
    if (this.loadedUrls.size === 0) {
      return false;
    }

    if (this.loadedUrls.size > 1) {
      return true;
    }

    return !this.loadedUrls.has(this.s.url);
  }

  /**
   * Whom a security check asks about, `own` being the player's frames
   * above the caller's, the native's included (callerUrl): the calling SWF's URL, or, where the
   * caller cannot be told, every SWF's ever loaded, each of which must
   * pass, so that a check fails closed rather than taking the main SWF's word.
   */
  securityUrls(own: number): string[] {
    const caller = this.callerUrl(own + 1);
    return caller === null ? this.everUrls() : [caller];
  }

  /** The SWF whose code called a playerglobal native. */
  codeLibrary(): Library | null {
    return this.codeOrigin(new Error().stack)?.library ?? this.s.library;
  }

  /**
   * The SWF whose code is running, the innermost on the stack, as
   * codeLibrary; null when only the player's is. More frames are asked of
   * the engine than it keeps by default: the runtime's own, between a
   * native and the method that called it, take most of those.
   */
  runningLibrary(): Library | null {
    return this.codeOrigin(captureStack(48))?.library ?? null;
  }

  /**
   * Whether the SWF whose code is running, as runningLibrary finds it, or
   * the main one when only the player's is, is of a version before
   * `version`. The stack, dear to a script that asks many times a frame,
   * is read only where SWFs on both sides of `version` were loaded.
   */
  runsBefore(version: number): boolean {
    if (this.newestSwf < version) {
      return true;
    }

    if (this.oldestSwf >= version) {
      return false;
    }

    return ((this.runningLibrary() ?? this.s.library)?.version ?? 0) < version;
  }

  private sawVersion(library: Library): void {
    const version = library.version ?? 0;
    this.oldestSwf = Math.min(this.oldestSwf, version);
    this.newestSwf = Math.max(this.newestSwf, version);
  }

  /** The URL of the SWF whose code is running, as runningLibrary finds it; null when only the player's is. */
  runningUrl(): string | null {
    return this.codeOrigin(captureStack(48))?.url ?? null;
  }

  /**
   * The SWF whose code the player called and whose error nothing caught,
   * as Flash has it from the function it called, not from the one that
   * threw: `by`'s, the function called (Runtime.moduleOf); else the
   * outermost SWF's on the stack `error` was made with, an AS3 Error's.
   * Null where neither tells.
   */
  calledLibrary(by: Value, error: Value): Library | null {
    const abc = this.s.rt.moduleOf(by);
    const origin = abc && this.origins.get(abc);
    if (origin) {
      return origin.library;
    }

    const made = (error as { $jsError?: Error } | null)?.$jsError;
    let outermost: Library | null = null;
    for (const at of made instanceof Error ? avm2.frameScripts(made.stack) : []) {
      const abc = this.moduleAbcs.get(at)?.deref();
      outermost = (abc && this.origins.get(abc)?.library) ?? outermost;
    }

    return outermost;
  }

  /**
   * Where the innermost SWF's code on `stack` came from, if any SWF's is.
   * The stack is the caller's: a frame more of the player's would push the
   * SWF's out of the engine's stackTraceLimit frames sooner.
   */
  private codeOrigin(stack: string | undefined): { url: string; library: Library } | undefined {
    for (const at of avm2.frameScripts(stack)) {
      const abc = this.moduleAbcs.get(at)?.deref();
      const origin = abc && this.origins.get(abc);
      if (origin) {
        return origin;
      }
    }

    return undefined;
  }
}

/**
 * The smallest ABC, in bytes, whose module is looked for in the cache.
 * Measured in Chrome, medians of nine, a module's key, read and replay
 * against its compile, the libraries' digest (1.7 ms, once a player) left
 * out: 1 KB 0.5 ms against 0.3, 2.4 KB 0.5 against 0.6, 4.3 KB 0.6
 * against 1.0, 6.8 KB 0.9 against 1.5, 12 KB 0.9 against 2.4, 31 KB 1.5
 * against 6.0, 128 KB 4.3 against 27, 517 KB 33 against 133. Below 8 KB
 * the cache would save half a millisecond at most, for a read of a
 * database that may first have to open and a write.
 */
const MIN_CACHED_ABC = 8 * 1024;

/** A requestIdleCallback's deadline, as Codegen.compactStep takes it. */
interface IdleDeadlineLike {
  timeRemaining(): number;
}

/** The milliseconds a compaction's slice takes when the page is not idle, or has no idle callbacks. */
const COMPACT_Slice = 6;
/**
 * The idle callback's timeout while the compiler moves its domain, and
 * without idle callbacks the timer's: a busy page gives a move one slice
 * this often, COMPACT_Slice long, or while the move rebuilds 9 ms and a
 * part (the compiler's REBUILD_Floor): some 6 to 14 percent of its time.
 */
const COMPACT_MovingTimeout = 100;
/**
 * The idle callback's timeout, and the timer's, while a link waits for a
 * revival the compiler makes a part at a time: a busy page gives it a
 * slice each frame of 60 a second, for the second or two a large domain's
 * rebuild takes, rather than stop for it. That is a third of its time, but
 * while the move rebuilds, when a slice takes 9 ms and a part (the
 * compiler's REBUILD_Floor), over half; and catching up long, a slice of
 * 25 ms or later 50 each time.
 */
const COMPACT_RevivingTimeout = 16;
/**
 * The milliseconds a link waits for a revival made a part at a time before
 * it has the rest made at once, counted from when the first link waits for
 * it, not from an early start: twice what a large domain's takes on an idle
 * page, so that a throttled one waits little longer than it blocked.
 */
const REVIVAL_Wait = 3000;

/**
 * Whether `entry` is a module and a log of the lengths stored with them: a
 * write cut short at a line's end is a shorter log. A module to import is
 * not read, and its import is what tells whether it is whole.
 */
function whole(entry: CachedModule): boolean {
  return (
    typeof entry.log === "string" &&
    Array.isArray(entry.lengths) &&
    entry.lengths[1] === entry.log.length &&
    (entry.url === undefined
      ? typeof entry.module === "string" && entry.lengths[0] === entry.module.length
      : typeof entry.url === "string")
  );
}

/** A module imported from its URL, which its code's stack frames name it by. */
interface Imported {
  factory: Factory;
  url: string;
}

/**
 * What `cache` holds under `key`, if it is whole, its module imported
 * first if it has a URL, from `unique(url)`. An entry that is not whole,
 * or does not import, is deleted and asked for again once: a chain of
 * caches then answers from the next that holds it (see chainCaches).
 */
async function read(
  cache: ModuleCache,
  key: string,
  unique: (url: string) => string,
): Promise<{ entry: CachedModule; imported?: Imported } | undefined> {
  for (let tries = 0; tries < 2; tries++) {
    const entry = await cache.get(key);
    if (entry === undefined) {
      return undefined;
    }

    if (whole(entry)) {
      if (entry.url === undefined) {
        return { entry };
      }

      try {
        const url = unique(entry.url);
        const factory = (await import(/* @vite-ignore */ /* webpackIgnore: true */ url)).default;
        if (typeof factory === "function") {
          return { entry, imported: { factory, url } };
        }
      } catch {
        // Deleted, as an entry cut short is.
      }
    }

    try {
      await cache.delete(key, entry);
    } catch {
      return undefined;
    }
  }

  return undefined;
}

/** A module evaluated or imported, and whether it came from the cache. */
interface Module extends Evaluated {
  cached?: boolean;
}

type Read = NonNullable<Awaited<ReturnType<typeof read>>>;

/**
 * A module made ready to load: from the cache, its log replayed, or
 * compiled; its key, if it has one; and if cached, the cache's entry, and
 * if imported, its factory.
 */
interface Ready {
  module: string;
  key: string | null;
  cached: boolean;
  entry?: CachedModule;
  imported?: Imported;
}

/** The SHA-256 of `text`'s UTF-8, a cache key of fixed length however many ABCs it names. */
function sha256Text(text: string): Promise<string> {
  return sha256(textEncoder.encode(text));
}

/**
 * Capture a stack trace with up to `maxFrames` frames; falls back to the
 * engine's default depth when Error is frozen (e.g. SES lockdown).
 */
function captureStack(maxFrames: number): string | undefined {
  const engine = Error as ErrorConstructor & { stackTraceLimit?: number };
  const limit = engine.stackTraceLimit;
  let raised = false;
  try {
    engine.stackTraceLimit = maxFrames;
    raised = true;
  } catch {
    // Frozen Error: keep the engine's default frame limit.
  }

  try {
    return new Error().stack;
  } finally {
    if (raised) {
      try {
        engine.stackTraceLimit = limit;
      } catch {
        // Ignore if Error was frozen concurrently.
      }
    }
  }
}

/**
 * The whole stack here, the engine's frame limit lifted for this capture;
 * null where the limit cannot be lifted, as on a page that froze Error
 * (SES lockdown), so that a check fails closed rather than throws.
 */
function wholeStack(): string | null {
  const engine = Error as ErrorConstructor & { stackTraceLimit?: number };
  const limit = engine.stackTraceLimit;
  try {
    engine.stackTraceLimit = Number.POSITIVE_INFINITY;
  } catch {
    return null;
  }

  try {
    return engine.stackTraceLimit === Number.POSITIVE_INFINITY ? (new Error().stack ?? null) : null;
  } finally {
    engine.stackTraceLimit = limit;
  }
}

/**
 * The script a SWF's code called a gated native from, read from a whole
 * V8 stack: past `own` frames of the player's (none a module's, or the
 * count is off), past the library function it called, ExternalInterface's
 * `call` say, the next frame must be a SWF module's, the SWF calling it
 * directly; or `byName`'s three runtime frames exactly, then a SWF's, a
 * global function such as fscommand called by its name. Anything else
 * there, the player's or the runtime's code calling a function value (a
 * dispatchEvent's listener, an Array's forEach or sort, `.call`,
 * `.apply`, `o.f()`), or a frame line it cannot read, is no one's: null.
 * So is any other engine's stack: JavaScriptCore's, whose libraries'
 * frames name no script, and SpiderMonkey's, which reads the same.
 */
export function callingScript(
  stack: string,
  own: number,
  modules: { isModule(script: string): boolean; isLibrary(script: string): boolean },
  byName: readonly string[] | null,
): string | null {
  // V8's frames are "    at" lines, as avm2.frameSites tells them.
  if (!stack.split("\n").some((line) => /^\s*at /.test(line))) {
    return null;
  }

  const sites = avm2.frameSites(stack);
  const scripts = sites.map((site) => (site === null ? null : avm2.siteScript(site)));
  const swf = (script: string | null | undefined) =>
    script !== null &&
    script !== undefined &&
    modules.isModule(script) &&
    !modules.isLibrary(script);
  if (
    scripts.length <= own ||
    scripts.slice(0, own).some((script) => script === null || modules.isModule(script))
  ) {
    return null;
  }

  let at = own;
  while (at < scripts.length && modules.isLibrary(scripts[at] ?? "")) {
    at++;
  }

  if (swf(scripts[at])) {
    return scripts[at];
  }

  const called = at > own;
  if (called && byName?.every((site, i) => sites[at + i] === site)) {
    const below = scripts[at + byName.length];
    return swf(below) ? (below as string) : null;
  }

  return null;
}

/** The script each frame of a stack names, for security checks: see avm2.stackFrames. */
export const frameLocations = avm2.stackFrames;
