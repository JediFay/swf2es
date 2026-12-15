import {
  beginProgram,
  endProgram,
  type GlState,
  linkProgram,
  type PendingProgram,
} from "@swf2es/context3d/device";
import type { Target } from "../backend.js";
import { type Commands, RUN, STENCIL_POP, STENCIL_PUSH } from "../commands.js";
import { FILL_SHADER, type Filters } from "../filters.js";
import { fillKernel, kernelImagesFit } from "../kernel-shaders.js";
import {
  CLAMP,
  DRAW,
  MESH,
  MIRROR,
  NORMAL,
  PLANE,
  RADIAL_FILL,
  REPEAT,
  type SceneList,
  SHADED,
  SMOOTH,
  SNAP,
} from "../scene.js";
import { type GeometryAtlas, gathered, type Place } from "./atlas.js";
import { FillBatches } from "./batches.js";
import { setModeBlend } from "./composite.js";
import type { GpuTextures } from "./gpu-textures.js";
import type { KernelHost, KernelPrograms } from "./kernels.js";
import {
  BACK_UNIT,
  BELOW_STEP,
  blendFillFragment,
  FILL_SLOT,
  FILL_TEXTURES,
  FILL_UNIT,
  FRESH,
  fillFragment,
  fillVertex,
  glyphsFragment,
  glyphsVertex,
  MERGED_UNIT,
  meshFragment,
  meshVertex,
  OUTLINE_UNIT,
  RUN_MOST,
  RUN_UNIT,
  radialBlendFillFragment,
  radialFillFragment,
  SNAP_BIT,
  stageFillFragment,
  TABLE_UNIT,
  TEXTURE_UNIT,
} from "./programs.js";
import { framebufferOf, type Open, type TargetPool } from "./targets.js";

/**
 * A bit of a run's units (runUnits) above theirs: one of its fills is a
 * radial gradient's (RADIAL_FILL), which the radial fill program draws.
 */
const RADIAL_RUN = 1 << 30;

/**
 * A fill program, plain or radial (fillFragment, radialFillFragment): where
 * it takes its row, view, Flash's pixels a stage pixel and its run's start
 * in the run table; the row and start it was told last, -1 for none; and
 * the count of views (Draws.views) it was told the view of.
 */
interface FillProgram {
  program: WebGLProgram;
  row: WebGLUniformLocation | null;
  view: WebGLUniformLocation | null;
  unit: WebGLUniformLocation | null;
  runBase: WebGLUniformLocation | null;
  lastRow: number;
  base: number;
  viewed: number;
}

/** A blend program (drawBlended) and where it takes its uniforms. */
interface BlendProgram {
  program: WebGLProgram;
  row: WebGLUniformLocation | null;
  view: WebGLUniformLocation | null;
  unit: WebGLUniformLocation | null;
  mode: WebGLUniformLocation | null;
  layerRow: WebGLUniformLocation | null;
  back: WebGLUniformLocation | null;
}

/** What the backend calls of WEBGL_multi_draw. */
interface MultiDraw {
  multiDrawElementsWEBGL(
    mode: number,
    counts: Int32Array,
    countsOffset: number,
    type: number,
    offsets: Int32Array,
    offsetsOffset: number,
    drawCount: number,
  ): void;
}

/** Last entry, table start, draws, units, batch start/count, then each unit's texture and sampling. */
const RUN_STRIDE = 6 + FILL_TEXTURES * 2;

/**
 * The fewest fills a run copies into the merged stream (FillBatches): with
 * WEBGL_multi_draw, whose one call already draws a run, enough for the GPU's
 * sub-draws to cost more than the copy; without it, two, each fill
 * otherwise a call of its own.
 */
const MERGED_LEAST_MULTI = 32;
const MERGED_LEAST = 2;

/** The most masks the stencil's eight bits count. */
const STENCIL_MOST = 255;

/**
 * The masks pushed on a target drawn into: what is drawn passes where its
 * stencil holds `depth` of them. Its eight bits hold STENCIL_MOST: those
 * pushed past that are left out, `past` of them, and their pops with them.
 */
export interface Masks {
  depth: number;
  past: number;
}

/**
 * The draws of a scene list's entries into the target bound: fills in runs,
 * one multi-draw of the atlas's index ranges a run where WEBGL_multi_draw
 * is, else one draw of the run copied into the merged stream where its
 * geometries are small; meshes and advanced text's glyphs each by a program
 * of its own, and the masks' coverage into the stencil; and the view of the
 * target drawn into, which each program is told.
 */
export class Draws {
  private readonly gl: WebGL2RenderingContext;
  private readonly state: GlState;
  private readonly atlas: GeometryAtlas;
  private readonly batches: FillBatches;
  private readonly gpu: GpuTextures;
  private readonly pool: TargetPool;
  /**
   * The fill program; the radial one, linked as a run of a radial
   * gradient's fill first needs it, from radialPending, begun with the rest;
   * and the one in use.
   */
  private plain!: FillProgram;
  private radial: FillProgram | null = null;
  private radialPending: PendingProgram | null = null;
  private fill!: FillProgram;
  /** Views given (drawInto), which a fill program is told as it is next used. */
  private views = 0;
  /**
   * The stage fill program (stageFillFragment), for fills that sample the
   * stage's pixel (Place.stage), each drawn alone: linked as one is first
   * drawn, null till then and after the context is made again; and where it
   * takes its row, view, Flash's pixels a stage pixel and the stage.
   */
  private stageProgram: WebGLProgram | null = null;
  private stageRowLocation: WebGLUniformLocation | null = null;
  private stageViewLocation: WebGLUniformLocation | null = null;
  private stageUnitLocation: WebGLUniformLocation | null = null;
  private stageLocation: WebGLUniformLocation | null = null;
  /**
   * The fill programs that blend a fill straight onto what is below it
   * (drawBlended), a draw a call, taking what the fill program does and the
   * blend's mode, its layer's row and where the copy of what is below lies:
   * the plain one, and the radial one for a radial gradient's fill, linked
   * as one is first drawn from radialBlendPending, begun with the rest.
   */
  private blend!: BlendProgram;
  private radialBlend: BlendProgram | null = null;
  private radialBlendPending: PendingProgram | null = null;
  /** WEBGL_multi_draw, which draws a run of fills alike a call (drawEntries), where there is. */
  private multi: MultiDraw | null = null;
  /**
   * Whether, without WEBGL_multi_draw, runs are merged; false draws a call a
   * fill, as a reference the merged draws are tested against (multi-draw.ts).
   */
  merging = true;
  /** Avoid the dynamically indexed uniform table used in the Intel GPU hang reproducer. */
  private runTable: WebGLTexture | null = null;
  private runTableHeight = 0;
  private runTableMost = 0;
  private tableRows = new Int32Array(RUN_MOST);
  private tableCounts = new Int32Array(RUN_MOST);
  private tableOffsets = new Int32Array(RUN_MOST);
  private runs = new Int32Array(RUN_STRIDE * 256);
  private commandStarts = new Uint32Array(256);
  private prepared = false;
  /** A run's draws: their index counts, their offsets in bytes, and their rows (FILL_SLOT). */
  private readonly runCounts = new Int32Array(RUN_MOST);
  private readonly runOffsets = new Int32Array(RUN_MOST);
  private readonly runRows = new Int32Array(RUN_MOST);
  private readonly runPlaces: Place[] = [];
  /** Draws gathered by gatherRun, and the fill units they sample, a bit each. */
  private runCount = 0;
  private runUnits = 0;
  /**
   * The texture and sampling each fill unit was last given (runSlot), -1 for
   * none, and the unit to take next when every one holds a texture.
   */
  private readonly unitIds = new Int32Array(FILL_TEXTURES).fill(-1);
  private readonly unitSampling = new Int32Array(FILL_TEXTURES);
  private unitNext = 0;
  /** The meshes' program (MESH), and where it takes its row, view, fragments' place and mode. */
  private mesh!: WebGLProgram;
  private meshRowLocation: WebGLUniformLocation | null = null;
  private meshViewLocation: WebGLUniformLocation | null = null;
  private meshFragLocation: WebGLUniformLocation | null = null;
  private meshModeLocation: WebGLUniformLocation | null = null;
  /**
   * The view the target drawn into gives the fill program, and where its
   * fragments lie from the stage's origin (meshFragment's uFrag): told the
   * mesh program as it next draws a mesh, once they change (meshStale).
   */
  private readonly view = new Float32Array(4);
  private readonly frag = new Float32Array(4);
  /** A fragment to the target's pixels from the stage's origin, as frag, then a stage pixel of them. */
  private readonly stage = new Float32Array(4);
  /** Whether the stage fill program is to be told the view, unit and stage as it next draws. */
  private stageStale = true;
  private meshStale = true;
  /** The row and mode (REPEAT, SMOOTH) the mesh program was told last, -1 for none. */
  private meshRow = -1;
  private meshMode = -1;
  private meshWidth = 0;
  private meshHeight = 0;
  /**
   * Advanced text's program (GeometryData.glyphs), where it takes its row, view, Flash's
   * pixels a stage pixel and its text's slot in the glyph tables (GlyphTables), and the row
   * and slot told it last, -1 for none; its vertices are in an atlas of their own.
   */
  private glyphProgram!: WebGLProgram;
  private glyphRowLocation: WebGLUniformLocation | null = null;
  private glyphViewLocation: WebGLUniformLocation | null = null;
  private glyphUnitLocation: WebGLUniformLocation | null = null;
  private glyphTableLocation: WebGLUniformLocation | null = null;
  private glyphStale = true;
  private glyphRow = -1;
  private glyphTable = -1;
  /** Flash's pixels a stage pixel: the target's pixels a stage pixel over those a pixel of Flash's. */
  private unit = 1;

  /** Each shader fill's fragment shader by its entry in the frame's filters, for the generation it is of. */
  private readonly fillShaders = new Map<number, string | null>();
  /** A shader fill's program as it is linked: its rows' unit. */
  private readonly prepareFill = (program: WebGLProgram) => {
    this.gl.uniform1i(this.gl.getUniformLocation(program, "uRows"), 0);
  };
  private fillFilters: Filters | null = null;
  private fillGeneration = -1;

  constructor(
    gl: WebGL2RenderingContext,
    state: GlState,
    atlas: GeometryAtlas,
    gpu: GpuTextures,
    pool: TargetPool,
    /** Where shader fills find the frame's filters, whose chains their draws name (SHADED). */
    private readonly host: KernelHost & { filters(): Filters | null },
    /** Shader fills' programs, the backend's one cache of kernels'. */
    private readonly kernels: KernelPrograms,
  ) {
    this.gl = gl;
    this.state = state;
    this.atlas = atlas;
    this.batches = new FillBatches(gl, state);
    this.gpu = gpu;
    this.pool = pool;
  }

  /** The fill, mesh and glyph programs made, as the context comes or comes back. */
  setUp(textureMost: number): void {
    const gl = this.gl;
    this.multi = gl.getExtension("WEBGL_multi_draw") as MultiDraw | null;
    // All begun before any is asked after, so that a driver that compiles on threads of its own
    // (KHR_parallel_shader_compile) compiles them at once.
    const fill = beginProgram(gl, fillVertex(this.multi !== null, true), fillFragment);
    const blend = beginProgram(gl, fillVertex(false, false), blendFillFragment);
    const mesh = beginProgram(gl, meshVertex, meshFragment);
    const glyphs = beginProgram(gl, glyphsVertex, glyphsFragment);
    let program: WebGLProgram;
    try {
      program = endProgram(gl, fill);
    } catch (e) {
      // Not where the context is flagged lost, whose every link fails.
      if (!this.multi || gl.isContextLost()) {
        throw e;
      }

      // An extension offered whose shader directive the compiler refuses: runs merged alone.
      this.multi = null;
      program = linkProgram(gl, fillVertex(false, true), fillFragment);
    }

    // Begun once the extension is known to compile, compiled while the rest are linked.
    this.radialPending = beginProgram(
      gl,
      fillVertex(this.multi !== null, true, false, true),
      radialFillFragment,
    );
    this.radial = null;
    this.radialBlendPending = beginProgram(
      gl,
      fillVertex(false, false, false, true),
      radialBlendFillFragment,
    );
    this.radialBlend = null;
    this.views = 0;
    this.unitIds.fill(-1);
    // The context's own, gone with it, or not made yet.
    this.stageProgram = null;
    this.runTable = null;
    this.runTableHeight = 0;
    this.runTableMost = textureMost;
    this.prepared = false;
    this.batches.setUp(textureMost);
    if (this.multi) {
      this.sizeRunTable(1);
    }

    this.plain = this.fillProgram(program);
    this.fill = this.plain;
    this.blend = this.blendProgram(endProgram(gl, blend));
    this.mesh = endProgram(gl, mesh);
    this.meshRowLocation = gl.getUniformLocation(this.mesh, "uRow");
    this.meshViewLocation = gl.getUniformLocation(this.mesh, "uView");
    this.meshFragLocation = gl.getUniformLocation(this.mesh, "uFrag");
    this.meshModeLocation = gl.getUniformLocation(this.mesh, "uMode");
    this.state.useProgram(this.mesh);
    gl.uniform1i(gl.getUniformLocation(this.mesh, "uRows"), 0);
    gl.uniform1i(gl.getUniformLocation(this.mesh, "uTexture"), TEXTURE_UNIT);
    this.meshStale = true;
    this.meshRow = -1;
    this.meshMode = -1;
    this.glyphProgram = endProgram(gl, glyphs);
    this.glyphRowLocation = gl.getUniformLocation(this.glyphProgram, "uRow");
    this.glyphViewLocation = gl.getUniformLocation(this.glyphProgram, "uView");
    this.glyphUnitLocation = gl.getUniformLocation(this.glyphProgram, "uUnit");
    this.glyphTableLocation = gl.getUniformLocation(this.glyphProgram, "uTable");
    this.state.useProgram(this.glyphProgram);
    gl.uniform1i(gl.getUniformLocation(this.glyphProgram, "uRows"), 0);
    gl.uniform1i(gl.getUniformLocation(this.glyphProgram, "uSegments"), OUTLINE_UNIT);
    gl.uniform1i(gl.getUniformLocation(this.glyphProgram, "uTables"), TABLE_UNIT);
    this.glyphStale = true;
    this.glyphRow = -1;
    this.glyphTable = -1;
  }

  /**
   * Blend program `program` linked, made the current program: its samplers
   * told their units, its uniforms found. The radial one is so made as it is
   * first drawn with, which changes the current program in the middle of
   * drawBlended, before drawBlended makes it current itself.
   */
  private blendProgram(program: WebGLProgram): BlendProgram {
    const gl = this.gl;
    this.state.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "uRows"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "uBack"), BACK_UNIT);
    gl.uniform1iv(
      gl.getUniformLocation(program, "uTextures"),
      Array.from({ length: FILL_TEXTURES }, (_, k) => FILL_UNIT + k),
    );
    return {
      program,
      row: gl.getUniformLocation(program, "uRow"),
      view: gl.getUniformLocation(program, "uView"),
      unit: gl.getUniformLocation(program, "uUnit"),
      mode: gl.getUniformLocation(program, "uMode"),
      layerRow: gl.getUniformLocation(program, "uLayerRow"),
      back: gl.getUniformLocation(program, "uBackOffset"),
    };
  }

  /**
   * The radial blend program, linked as first drawn with: from
   * radialBlendPending, or begun again where its link failed, as radialFill.
   */
  private radialBlendProgram(): BlendProgram {
    if (!this.radialBlend) {
      const pending =
        this.radialBlendPending ??
        beginProgram(this.gl, fillVertex(false, false, false, true), radialBlendFillFragment);
      this.radialBlendPending = null;
      this.radialBlend = this.blendProgram(endProgram(this.gl, pending));
    }

    return this.radialBlend;
  }

  /** Fill program `program` linked, in use: its samplers told their units, its uniforms found. */
  private fillProgram(program: WebGLProgram): FillProgram {
    const gl = this.gl;
    this.state.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "uRows"), 0);
    gl.uniform1iv(
      gl.getUniformLocation(program, "uTextures"),
      Array.from({ length: FILL_TEXTURES }, (_, k) => FILL_UNIT + k),
    );
    gl.uniform1i(gl.getUniformLocation(program, "uMergedRows"), MERGED_UNIT);
    if (this.multi) {
      gl.uniform1i(gl.getUniformLocation(program, "uRunTable"), RUN_UNIT);
    }

    return {
      program,
      row: gl.getUniformLocation(program, "uRow"),
      view: gl.getUniformLocation(program, "uView"),
      unit: gl.getUniformLocation(program, "uUnit"),
      runBase: gl.getUniformLocation(program, "uRunBase"),
      lastRow: -1,
      base: -1,
      viewed: -1,
    };
  }

  /**
   * Upload before any draws, so that updating a run cannot stall earlier
   * draws reading it: the run table, with WEBGL_multi_draw, and the merged
   * stream and its rows.
   */
  prepare(commands: Commands, scene: SceneList): void {
    this.prepared = false;
    const multi = this.multi !== null;
    // Without a multi-draw, rows are told by uniform or merged; the table is not read.
    const tableMost = multi ? RUN_MOST * this.runTableMost : Number.POSITIVE_INFINITY;
    const least = multi
      ? MERGED_LEAST_MULTI
      : this.merging
        ? MERGED_LEAST
        : Number.POSITIVE_INFINITY;
    this.batches.reset();
    if (commands.length > this.commandStarts.length) {
      this.commandStarts = new Uint32Array(commands.ops.length / 4);
    }

    let count = 0;
    let run = 0;
    const ops = commands.ops;
    for (let k = 0; k < commands.length; k++) {
      const at = k * 4;
      const op = ops[at];
      if (op !== RUN && op !== STENCIL_PUSH && op !== STENCIL_POP) {
        continue;
      }

      const stencil = op !== RUN;
      const end = ops[at + 1] + ops[at + 2];
      this.commandStarts[k] = run;
      // Held layers execute in a different order. Save each run's bindings independently
      // of the commands executed before it.
      this.unitIds.fill(-1);
      this.unitNext = 0;
      for (let i = ops[at + 1]; i < end; i++) {
        if (scene.kind[i] !== DRAW) {
          continue;
        }

        const place = this.atlas.places[scene.geometry[i]];
        if (
          !place ||
          place.glyphs ||
          (!stencil && (place.stage || scene.sampler[i] & (MESH | PLANE | SHADED)))
        ) {
          continue;
        }

        i = this.gatherRun(scene, i, end, stencil);
        const needed = count + this.runCount;
        if (needed > tableMost) {
          // An unusually large frame still draws by updating the first row a run at a time.
          return;
        }

        if (needed > this.tableRows.length) {
          const size = Math.min(tableMost, Math.max(needed, this.tableRows.length * 2));
          const rows = new Int32Array(size);
          rows.set(this.tableRows);
          this.tableRows = rows;
          const counts = new Int32Array(size);
          counts.set(this.tableCounts);
          this.tableCounts = counts;
          const offsets = new Int32Array(size);
          offsets.set(this.tableOffsets);
          this.tableOffsets = offsets;
        }

        if (run + RUN_STRIDE > this.runs.length) {
          const runs = new Int32Array(this.runs.length * 2);
          runs.set(this.runs);
          this.runs = runs;
        }

        this.runs[run] = i;
        this.runs[run + 1] = count;
        this.runs[run + 2] = this.runCount;
        this.runs[run + 3] = this.runUnits;
        // A mask's fills merged too where each would be a call.
        const segment =
          !stencil || !multi
            ? this.batches.add(
                this.runPlaces,
                this.runRows,
                this.runCount,
                this.atlas.frame,
                least,
                !multi,
              )
            : null;

        this.runs[run + 4] = segment ? segment.indexStart : 0;
        this.runs[run + 5] = segment ? segment.indices : 0;
        for (let j = 0; j < FILL_TEXTURES; j++) {
          if (this.runUnits & (1 << j)) {
            this.runs[run + 6 + j * 2] = this.unitIds[j];
            this.runs[run + 7 + j * 2] = this.unitSampling[j];
          }
        }

        run += RUN_STRIDE;
        for (let j = 0; j < this.runCount; j++) {
          this.tableRows[count] = this.runRows[j];
          this.tableCounts[count] = this.runCounts[j];
          this.tableOffsets[count++] = this.runOffsets[j];
        }
      }
    }

    const height = Math.ceil(count / RUN_MOST);
    if (multi && height > 0) {
      this.sizeRunTable(height);
      const gl = this.gl;
      this.state.bindTexture(RUN_UNIT, this.runTable);
      this.state.activeTexture(RUN_UNIT);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        RUN_MOST,
        height,
        gl.RED_INTEGER,
        gl.INT,
        this.tableRows,
      );
    }

    this.batches.upload();
    this.prepared = true;
  }

  private sizeRunTable(height: number): void {
    if (height <= this.runTableHeight) {
      return;
    }

    const gl = this.gl;
    if (this.runTable) {
      this.state.dropTexture(this.runTable);
      gl.deleteTexture(this.runTable);
    }

    this.runTableHeight = Math.min(this.runTableMost, Math.max(height, this.runTableHeight * 2));
    this.runTable = gl.createTexture();
    this.state.bindTexture(RUN_UNIT, this.runTable);
    this.state.activeTexture(RUN_UNIT);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32I, RUN_MOST, this.runTableHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }

  /**
   * Draw into `open` from here on: its framebuffer bound, its viewport its
   * rectangle's size, and the stage placed on it as on the canvas, its
   * rectangle's corner the origin, its rows running up on the canvas and
   * down in a layer. The fill program takes the view.
   */
  drawInto(open: Open, target: Target): void {
    const state = this.state;
    const ox = open.ox ?? 0;
    const oy = open.oy ?? 0;
    state.bindFramebuffer(framebufferOf(open));
    state.viewport(ox, oy, open.width, open.height);
    const down = open.layer ? 1 : -1;
    const view = this.view;
    view[0] = (2 * target.scale) / open.width;
    view[1] = (down * 2 * target.scale) / open.height;
    view[2] = -1 + (2 * (target.x - open.x)) / open.width;
    view[3] = -down * (1 - (2 * (target.y - open.y)) / open.height);
    // A layer's rows run down from its corner; the canvas' up from its bottom.
    const frag = this.frag;
    frag[0] = open.x - target.x - ox;
    frag[1] = (open.layer ? open.y : open.y + open.height) - target.y - oy;
    frag[2] = down;
    frag[3] = target.pixel;
    const stage = this.stage;
    stage[0] = frag[0];
    stage[1] = frag[1];
    stage[2] = down;
    stage[3] = 1 / target.scale;
    this.unit = target.scale / target.pixel;
    this.views++;
    this.useFill();
    this.stageStale = true;
    this.meshStale = true;
    this.glyphStale = true;
  }

  /** The row the fill programs were told forgotten, so that the next fill tells it again. */
  forgetRow(): void {
    this.plain.lastRow = -1;
    if (this.radial) {
      this.radial.lastRow = -1;
    }
  }

  /**
   * The fill program, or with `radial` the radial one, by default the one
   * last used, so that a run of one kind after another switches programs
   * once, and rows bound, the program told the view where it has not been;
   * each run selects its vertex array.
   */
  useFill(radial = this.fill === this.radial): void {
    const fill = radial ? this.radialFill() : this.plain;
    const gl = this.gl;
    this.fill = fill;
    this.state.useProgram(fill.program);
    this.state.bindTexture(0, this.gpu.rowsTexture);
    if (fill.viewed !== this.views) {
      fill.viewed = this.views;
      gl.uniform4fv(fill.view, this.view);
      gl.uniform1f(fill.unit, this.unit);
    }
  }

  /**
   * The radial fill program, linked as first asked for: from radialPending,
   * or begun again where its link failed and the frame was conceded without
   * a setUp (LinkLosses), as endProgram deletes a program it cannot link.
   */
  private radialFill(): FillProgram {
    if (!this.radial) {
      const pending =
        this.radialPending ??
        beginProgram(
          this.gl,
          fillVertex(this.multi !== null, true, false, true),
          radialFillFragment,
        );
      this.radialPending = null;
      this.radial = this.fillProgram(endProgram(this.gl, pending));
    }

    return this.radial;
  }

  /** Entries `first` up to `end` drawn as fills, where the masks pushed pass. */
  drawRun(scene: SceneList, first: number, end: number, command: number): void {
    const gl = this.gl;
    // Premultiplied, as every blend mode will be.
    this.useFill();
    this.state.setBlend(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.drawEntries(scene, first, end, false, command);
  }

  /**
   * Whether entry `i` is a flat fill (GeometryData.flat), a bitmap's quad or
   * one fill of a shape, of no mesh, shader fill or text, whose texture, if
   * it samples one, is there. Drawn straight onto what is below in a blend
   * mode, it is as its layer would be composited, as no part of it is over
   * another. Not one that samples the stage's pixel, which the blend
   * program does not: its layer takes it.
   */
  blendable(scene: SceneList, i: number): boolean {
    if (scene.kind[i] !== DRAW || scene.sampler[i] & (MESH | PLANE | SHADED)) {
      return false;
    }

    const place = this.atlas.places[scene.geometry[i]];
    const id = scene.texture[i];
    return (
      !!place && place.flat && !place.glyphs && !place.stage && (id < 0 || !!this.gpu.textures[id])
    );
  }

  /**
   * Entry `i`, blendable, drawn onto the target bound in blend mode `mode`,
   * a layer drawn for its blend mode alone where `fresh` (SceneList.fresh),
   * what is below read as `below` says there (SceneList.below),
   * coloured by its layer's row `layerRow` (or -1), where the masks pushed
   * pass: GL's blending computing add, screen and, where it does not
   * `reads` below, multiply, the program the rest from the copy of what is
   * below (Compositor.copyBoxes, made for it or shared with the blends
   * drawn direct before it: Backdrops), whose texel at a fragment is
   * (`backX`, `backY`) short of it.
   */
  drawBlended(
    scene: SceneList,
    i: number,
    mode: number,
    reads: boolean,
    fresh: boolean | undefined,
    below: number,
    layerRow: number,
    backX: number,
    backY: number,
  ): void {
    const gl = this.gl;
    const state = this.state;
    const blend = scene.sampler[i] & RADIAL_FILL ? this.radialBlendProgram() : this.blend;
    state.useProgram(blend.program);
    state.bindTexture(0, this.gpu.rowsTexture);
    gl.uniform4fv(blend.view, this.view);
    gl.uniform1f(blend.unit, this.unit);
    // Its pixel alone where GL's blending computes the mode (readsBelow).
    gl.uniform1i(blend.mode, (reads ? mode : NORMAL) + (fresh ? FRESH : 0) + below * BELOW_STEP);
    gl.uniform1i(blend.layerRow, layerRow);
    gl.uniform2i(blend.back, backX, backY);
    this.gatherRun(scene, i, i + 1, false);
    if (this.runCount === 0) {
      return;
    }

    state.bindVertexArray(this.atlas.pages[this.runPlaces[0].page].vertexArray);
    for (let k = 0; k < FILL_TEXTURES; k++) {
      if (this.runUnits & (1 << k)) {
        state.bindTexture(FILL_UNIT + k, this.gpu.textures[this.unitIds[k]] as WebGLTexture);
        state.bindSampler(FILL_UNIT + k, this.gpu.sampler(this.unitSampling[k]));
      }
    }

    gl.uniform1i(blend.row, this.runRows[0]);
    setModeBlend(gl, state, reads ? -1 : mode);
    gl.drawElements(gl.TRIANGLES, this.runCounts[0], gl.UNSIGNED_INT, this.runOffsets[0]);
  }

  /**
   * Entries `first` up to `end`, a mask, pushed onto `masks` (STENCIL_PUSH)
   * or popped off them (STENCIL_POP), left out past STENCIL_MOST: its
   * coverage, once a pixel however its fills overlap, counted up into the
   * stencil where the masks pushed before it pass, and back down where it
   * and they did.
   */
  drawMask(
    scene: SceneList,
    first: number,
    end: number,
    push: boolean,
    masks: Masks,
    command: number,
  ): void {
    if (push ? masks.depth >= STENCIL_MOST || masks.past > 0 : masks.past > 0) {
      masks.past += push ? 1 : -1;
      return;
    }

    const gl = this.gl;
    const state = this.state;
    this.useFill();
    state.colorMask(0);
    state.stencil(gl.EQUAL, masks.depth, push ? gl.INCR : gl.DECR);
    this.drawEntries(scene, first, end, true, command);
    masks.depth += push ? 1 : -1;
    state.colorMask(15);
    this.maskBy(masks);
  }

  /** What is drawn from here on kept to where `masks` pass, by the stencil. */
  maskBy(masks: Masks): void {
    const gl = this.gl;
    this.state.stencil(masks.depth > 0 ? gl.EQUAL : null, masks.depth, gl.KEEP);
  }

  /** The draws at `scene`'s entries from `first` up to `end`; for the stencil alone, untextured. */
  drawEntries(
    scene: SceneList,
    first: number,
    end: number,
    stencil: boolean,
    command: number,
  ): void {
    const gl = this.gl;
    const state = this.state;
    const places = this.atlas.places;
    let run = this.prepared ? this.commandStarts[command] : 0;

    // Whether the mesh or the glyph program is in use, till the next entry of neither.
    let other = false;
    for (let i = first; i < end; i++) {
      if (scene.kind[i] !== DRAW) {
        continue;
      }

      const place = places[scene.geometry[i]];
      if (!place) {
        continue;
      }

      // A mesh by the mesh program; in a mask, its triangles' coverage as a fill's. Glyphs by the
      // glyph program, in a mask too, which covers their shapes alone.
      if (place.glyphs) {
        this.drawGlyphs(scene, i, place);
        other = true;
        continue;
      }

      if (!stencil && scene.sampler[i] & (MESH | PLANE)) {
        other = this.drawMesh(scene, i, place) || other;
        continue;
      }

      if (!stencil && scene.sampler[i] & SHADED) {
        other = this.drawShaded(scene, i, place) || other;
        continue;
      }

      // In a mask, its coverage as any fill's.
      if (!stencil && place.stage) {
        other = this.drawStage(scene, i) || other;
        continue;
      }

      let base = 0;
      let draws: number;
      let units: number;
      let batchStart = 0;
      let batchCount = 0;
      const bindings = run + 6;
      if (this.prepared) {
        i = this.runs[run];
        base = this.runs[run + 1];
        draws = this.runs[run + 2];
        units = this.runs[run + 3];
        batchStart = this.runs[run + 4];
        batchCount = this.runs[run + 5];
        run += RUN_STRIDE;
      } else {
        i = this.gatherRun(scene, i, end, stencil);
        draws = this.runCount;
        units = this.runUnits;
      }

      if (draws === 0) {
        continue;
      }

      // A mask's coverage by either.
      const radial = stencil ? this.fill === this.radial : (units & RADIAL_RUN) !== 0;
      if (other || radial !== (this.fill === this.radial)) {
        this.useFill(radial);
        other = false;
      }

      for (let k = 0; k < FILL_TEXTURES; k++) {
        if (units & (1 << k)) {
          const id = this.prepared ? this.runs[bindings + k * 2] : this.unitIds[k];
          const sampling = this.prepared ? this.runs[bindings + k * 2 + 1] : this.unitSampling[k];
          state.bindTexture(FILL_UNIT + k, this.gpu.textures[id] as WebGLTexture);
          state.bindSampler(FILL_UNIT + k, this.gpu.sampler(sampling));
        }
      }

      if (batchCount > 0) {
        state.bindVertexArray(this.batches.vertexArray);
        state.bindTexture(MERGED_UNIT, this.batches.rowsTexture);
        state.bindSampler(MERGED_UNIT, null);
        gl.drawElements(gl.TRIANGLES, batchCount, gl.UNSIGNED_INT, batchStart * 4);
        continue;
      }

      // A run's geometries all in the page of its first.
      state.bindVertexArray(this.atlas.pages[place.page].vertexArray);
      if (!this.multi) {
        // A run not merged: a call a fill, its row told as it changes.
        const rows = this.prepared ? this.tableRows : this.runRows;
        const counts = this.prepared ? this.tableCounts : this.runCounts;
        const offsets = this.prepared ? this.tableOffsets : this.runOffsets;
        const fill = this.fill;
        for (let k = base; k < base + draws; k++) {
          if (rows[k] !== fill.lastRow) {
            fill.lastRow = rows[k];
            gl.uniform1i(fill.row, fill.lastRow);
          }

          gl.drawElements(gl.TRIANGLES, counts[k], gl.UNSIGNED_INT, offsets[k]);
        }

        continue;
      }

      state.bindTexture(RUN_UNIT, this.runTable);
      state.bindSampler(RUN_UNIT, null);
      if (!this.prepared) {
        state.activeTexture(RUN_UNIT);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, draws, 1, gl.RED_INTEGER, gl.INT, this.runRows);
      }

      this.tellRunBase(base);
      this.multi.multiDrawElementsWEBGL(
        gl.TRIANGLES,
        this.prepared ? this.tableCounts : this.runCounts,
        base,
        gl.UNSIGNED_INT,
        this.prepared ? this.tableOffsets : this.runOffsets,
        base,
        draws,
      );
    }

    if (other) {
      this.useFill();
    }
  }

  /** The fill program in use told where its run starts in the run table, if it was told another. */
  private tellRunBase(base: number): void {
    const fill = this.fill;
    if (base !== fill.base) {
      fill.base = base;
      this.gl.uniform1i(fill.runBase, base);
    }
  }

  /**
   * The fills from entry `i` on that one call draws, as many as fit its
   * textures (FILL_TEXTURES, each with its sampling), RUN_MOST at most:
   * their runCounts, runOffsets and runRows (FILL_SLOT), and the units their
   * textures take in runUnits. Without WEBGL_multi_draw, a run is of
   * geometries that do not merge (Place.batch: too large, or short-lived
   * and let go of after a single draw), of geometries added this
   * frame, or of stable ones alone, so that a stable run's merged copy is
   * drawn again while a part of it changes from frame to frame; and without
   * merging each fill is a run. A fill that samples the stage's pixel
   * (Place.stage) ends a run, drawn alone (drawStage). The last entry
   * gathered, past those whose texture is gone, which draw nothing.
   */
  private gatherRun(scene: SceneList, i: number, end: number, stencil: boolean): number {
    const places = this.atlas.places;
    const textures = this.gpu.textures;
    const single = !this.multi;
    const most = this.multi || this.merging ? RUN_MOST : 1;
    const frame = this.atlas.frame;
    // Without a multi-draw, what the run is of: geometries that do not merge, geometries added
    // this frame, or stable ones, whose merged copy later frames draw again.
    let kind = -1;
    let draws = 0;
    let last = i;
    this.runUnits = 0;

    for (let j = i; j < end && draws < most; j++) {
      if (scene.kind[j] !== DRAW) {
        continue;
      }

      const place = places[scene.geometry[j]];
      if (!place) {
        continue;
      }

      if (
        place.glyphs ||
        (!stencil && ((place.stage && j > i) || scene.sampler[j] & (MESH | PLANE | SHADED)))
      ) {
        break;
      }

      if (single) {
        const of = !place.batch ? 0 : place.batch.frame === frame ? 1 : 2;
        if (draws === 0) {
          kind = of;
        } else if (of !== kind) {
          break;
        }
      }

      const id = stencil ? -1 : scene.texture[j];
      let slot = 0;
      if (id >= 0) {
        if (!textures[id]) {
          last = j;
          continue;
        }

        const sampling = scene.sampler[j] & (SMOOTH | REPEAT | MIRROR);
        slot = this.runSlot(id, sampling);
        if (slot === 0) {
          break;
        }
      }

      if (!stencil && scene.sampler[j] & RADIAL_FILL) {
        this.runUnits |= RADIAL_RUN;
      }

      this.runCounts[draws] = place.indices;
      this.runPlaces[draws] = place;
      // A short-lived geometry drawn more than once keeps its arrays (atlas.ts, settle).
      gathered(place, frame, j);

      this.runOffsets[draws] = place.indexStart * 4;
      this.runRows[draws] =
        scene.row[j] | (slot << FILL_SLOT) | (scene.sampler[j] & SNAP ? SNAP_BIT : 0);
      draws++;
      last = j;
    }

    // Places past the count are left from runs before: trimmed, the array would grow again.
    this.runCount = draws;

    return last;
  }

  /**
   * The slot (FILL_SLOT) of the unit texture `id` is sampled from so in the
   * run: the one it was left on, else one the run has not taken, an empty
   * one first, so that a texture stays where it is from run to run; 0 when
   * the run has taken all. Line textures (Textures.addLine), all one texture
   * here, share a unit.
   */
  private runSlot(id: number, sampling: number): number {
    const textures = this.gpu.textures;
    const texture = textures[id];
    for (let k = 0; k < FILL_TEXTURES; k++) {
      const at = this.unitIds[k];
      if (
        (at === id || (at >= 0 && textures[at] === texture)) &&
        this.unitSampling[k] === sampling
      ) {
        this.runUnits |= 1 << k;
        return k + 1;
      }
    }

    let free = -1;
    for (let n = 0; n < FILL_TEXTURES; n++) {
      const k = (this.unitNext + n) % FILL_TEXTURES;
      if (!(this.runUnits & (1 << k)) && (free < 0 || this.unitIds[k] < 0)) {
        free = k;
        if (this.unitIds[k] < 0) {
          break;
        }
      }
    }

    if (free < 0) {
      return 0;
    }

    this.unitIds[free] = id;
    this.unitSampling[free] = sampling;
    this.unitNext = (free + 1) % FILL_TEXTURES;
    this.runUnits |= 1 << free;
    return free + 1;
  }

  /**
   * Entry `i`, a fill that samples the stage's pixel (Place.stage), drawn
   * alone by the stage fill program, linked as it is first needed and told
   * the view as it changed; whether it was drawn, that program left in use.
   */
  private drawStage(scene: SceneList, i: number): boolean {
    this.gatherRun(scene, i, i + 1, false);
    if (this.runCount === 0) {
      return false;
    }

    const gl = this.gl;
    const state = this.state;
    if (!this.stageProgram) {
      // A link that fails is given up on as the fill program's would be (WebGLBackend.gaveUp).
      const program = linkProgram(gl, fillVertex(false, false, true, true), stageFillFragment);
      this.stageProgram = program;
      this.stageRowLocation = gl.getUniformLocation(program, "uRow");
      this.stageViewLocation = gl.getUniformLocation(program, "uView");
      this.stageUnitLocation = gl.getUniformLocation(program, "uUnit");
      this.stageLocation = gl.getUniformLocation(program, "uStage");
      state.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, "uRows"), 0);
      gl.uniform1iv(
        gl.getUniformLocation(program, "uTextures"),
        Array.from({ length: FILL_TEXTURES }, (_, k) => FILL_UNIT + k),
      );
      this.stageStale = true;
    }

    state.useProgram(this.stageProgram);
    if (this.stageStale) {
      gl.uniform4fv(this.stageViewLocation, this.view);
      gl.uniform1f(this.stageUnitLocation, this.unit);
      gl.uniform4fv(this.stageLocation, this.stage);
      this.stageStale = false;
    }

    state.bindVertexArray(this.atlas.pages[this.runPlaces[0].page].vertexArray);
    for (let k = 0; k < FILL_TEXTURES; k++) {
      if (this.runUnits & (1 << k)) {
        state.bindTexture(FILL_UNIT + k, this.gpu.textures[this.unitIds[k]] as WebGLTexture);
        state.bindSampler(FILL_UNIT + k, this.gpu.sampler(this.unitSampling[k]));
      }
    }

    gl.uniform1i(this.stageRowLocation, this.runRows[0]);
    gl.drawElements(gl.TRIANGLES, this.runCounts[0], gl.UNSIGNED_INT, this.runOffsets[0]);
    return true;
  }

  /**
   * Entry `i`, advanced text's glyph quads (GeometryData.glyphs), drawn by the glyph
   * program from its atlas, which is told the view as it changed, and its
   * row and its text's slot in the glyph tables as they change; the glyph
   * program left in use.
   */
  private drawGlyphs(scene: SceneList, i: number, place: Place): void {
    const gl = this.gl;
    const state = this.state;
    const glyphs = place.glyphs as NonNullable<Place["glyphs"]>;
    state.useProgram(this.glyphProgram);
    state.bindVertexArray(this.atlas.glyphArray);
    if (this.glyphStale) {
      gl.uniform4fv(this.glyphViewLocation, this.view);
      gl.uniform1f(this.glyphUnitLocation, this.unit);
      this.glyphStale = false;
    }

    const row = scene.row[i];
    if (row !== this.glyphRow) {
      gl.uniform1i(this.glyphRowLocation, row);
      this.glyphRow = row;
    }

    const tables = this.atlas.tables;
    const slot = glyphs.slot >= 0 ? glyphs.slot : tables.scratch(glyphs.mode, glyphs.table);
    if (slot !== this.glyphTable) {
      gl.uniform1i(this.glyphTableLocation, slot);
      this.glyphTable = slot;
    }

    state.bindTexture(OUTLINE_UNIT, this.gpu.outlines);
    state.bindSampler(OUTLINE_UNIT, null);
    state.bindTexture(TABLE_UNIT, tables.texture);
    state.bindSampler(TABLE_UNIT, null);
    gl.drawElements(gl.TRIANGLES, place.indices, gl.UNSIGNED_INT, place.indexStart * 4);
  }

  /**
   * Entry `i`, a mesh (MESH), drawn by the mesh program, which is told the
   * view as it changed, and its row and mode as they change; whether it
   * was drawn, the mesh program left in use.
   */
  private drawMesh(scene: SceneList, i: number, place: Place): boolean {
    const id = scene.texture[i];
    const plane = (scene.sampler[i] & PLANE) !== 0;
    const layer = plane && id >= 0 ? this.pool.keptLayer(id) : null;
    const texture = id < 0 ? null : plane ? layer?.texture : this.gpu.textures[id];
    if (!texture) {
      return false;
    }

    const gl = this.gl;
    const state = this.state;
    state.useProgram(this.mesh);
    // The atlas' vertices, which a glyph draw before may have left bound for its own.
    state.bindVertexArray(this.atlas.pages[place.page].vertexArray);
    if (this.meshStale) {
      gl.uniform4fv(this.meshViewLocation, this.view);
      gl.uniform4fv(this.meshFragLocation, this.frag);
      this.meshStale = false;
    }

    const row = scene.row[i];
    if (row !== this.meshRow) {
      this.meshRow = row;
      gl.uniform1i(this.meshRowLocation, row);
    }

    const mode = scene.sampler[i] & (REPEAT | SMOOTH | PLANE);
    const width = layer?.width ?? 0;
    const height = layer?.height ?? 0;
    if (mode !== this.meshMode || width !== this.meshWidth || height !== this.meshHeight) {
      this.meshMode = mode;
      this.meshWidth = width;
      this.meshHeight = height;
      gl.uniform3i(
        this.meshModeLocation,
        layer ? width : mode & REPEAT ? 1 : 0,
        layer ? height : mode & SMOOTH ? 1 : 0,
        plane ? 1 : 0,
      );
    }

    state.bindTexture(TEXTURE_UNIT, texture);
    // Both paths fetch individual texels, through a sampler without mipmaps.
    state.bindSampler(TEXTURE_UNIT, this.gpu.sampler(CLAMP));
    gl.drawElements(gl.TRIANGLES, place.indices, gl.UNSIGNED_INT, place.indexStart * 4);
    return true;
  }

  /**
   * Entry `i`, a shader fill (SHADED), drawn by its kernel's program, after
   * the mesh's vertex shader, told the view, its row and its kernel's
   * uniforms; whether it was drawn, its program left in use.
   */
  private drawShaded(scene: SceneList, i: number, place: Place): boolean {
    const filters = this.host.filters();
    const chain = scene.texture[i];
    if (!filters || chain < 0 || chain >= filters.chainCount) {
      return false;
    }

    // A kernel the GPU will not link, of more images than a program binds, or with an image
    // gone, fills nothing. Its shader is found once a frame for its entry; its program is the
    // cache's, linked again where another took its place.
    const entry = filters.chains[chain];
    const fragment = this.fillShader(filters, entry);
    const kernel = fragment ? this.kernels.use(meshVertex, fragment, this.prepareFill) : null;
    if (!kernel) {
      return false;
    }

    const gl = this.gl;
    this.state.bindVertexArray(this.atlas.pages[place.page].vertexArray);
    gl.uniform4fv(kernel.at("uView"), this.view);
    gl.uniform4fv(kernel.at("uFrag"), this.frag);
    gl.uniform1i(kernel.at("uRow"), scene.row[i]);
    this.kernels.setUniforms(kernel, filters, entry, this.host);
    // The mesh program is told its uniforms again after another program drew.
    this.meshStale = true;
    this.meshRow = -1;
    this.meshMode = -1;
    gl.drawElements(gl.TRIANGLES, place.indices, gl.UNSIGNED_INT, place.indexStart * 4);
    return true;
  }

  /** The fragment shader of the shader fill at entry `i` of `filters`, made once a frame; null for none. */
  private fillShader(filters: Filters, i: number): string | null {
    if (this.fillFilters !== filters || this.fillGeneration !== filters.generation) {
      this.fillShaders.clear();
      this.fillFilters = filters;
      this.fillGeneration = filters.generation;
    }

    let fragment = this.fillShaders.get(i);
    if (fragment === undefined) {
      const source = filters.kernels[i];
      const images =
        source && filters.kind[i] === FILL_SHADER
          ? this.kernels.readImages(filters, i, this.host)
          : null;
      fragment = source && images && kernelImagesFit(images) ? fillKernel(source, images) : null;
      this.fillShaders.set(i, fragment);
    }

    return fragment;
  }

  /** The programs and draw table made on the context, deleted. */
  destroy(): void {
    this.batches.destroy();

    if (this.runTable) {
      this.state.dropTexture(this.runTable);
      this.gl.deleteTexture(this.runTable);
      this.runTable = null;
    }

    const gl = this.gl;
    gl.deleteProgram(this.plain.program);
    gl.deleteProgram(this.radial?.program ?? null);
    if (this.radialPending) {
      gl.deleteProgram(this.radialPending.program);
      gl.deleteShader(this.radialPending.vertex);
      gl.deleteShader(this.radialPending.fragment);
      this.radialPending = null;
    }

    gl.deleteProgram(this.blend.program);
    gl.deleteProgram(this.radialBlend?.program ?? null);
    if (this.radialBlendPending) {
      gl.deleteProgram(this.radialBlendPending.program);
      gl.deleteShader(this.radialBlendPending.vertex);
      gl.deleteShader(this.radialBlendPending.fragment);
      this.radialBlendPending = null;
    }

    gl.deleteProgram(this.stageProgram);
    gl.deleteProgram(this.mesh);
    gl.deleteProgram(this.glyphProgram);
  }
}
