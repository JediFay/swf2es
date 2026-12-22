// The walk (docs/renderer.md, "The view"): the display list walked into the
// frame's scene list and rows, each object's transform kept on a stack of
// places, its masks, layers, filters and blends begun and ended around what
// it and its children draw. The per-object hot path of every frame; what it
// asks of each kind of object is in the modules beside it.
import { type ColorTransform, IDENTITY, type Matrix } from "@swf2es/format";
import {
  BLEND,
  BLEND_NAMES,
  blendsDirect,
  CLAMP,
  FILL_SHADER,
  KERNEL,
  type KeepHandle,
  LAYER,
  NO_WHOLE,
  NORMAL,
  RADIAL_FILL,
  SHADED,
  SMOOTH,
  WHOLE_ALIASED,
  WHOLE_SMOOTH,
} from "@swf2es/render";
import type { BitmapStore } from "../bitmap/bitmap.js";
import { BitmapObject } from "../display/bitmapobject.js";
import { settleGradients } from "../display/collapsed-gradients.js";
import { concatColorInto, IDENTITY_COLOR } from "../display/color.js";
import { Container } from "../display/container.js";
import { blendsBelow, CLEAN, type DisplayObject, LOCAL_MATRIX } from "../display/displayobject.js";
import { drawnFocal, leastEntry, transformsStops } from "../display/gradients.js";
import { sliceDrawn, sliceLayers } from "../display/scale9.js";
import { cached, ShapeObject } from "../display/shapeobject.js";
import { facing, type GradientFill } from "../display/shapes.js";
import { type Linear, settledStretch, stretchOf } from "../display/stretch.js";
import { TextLineObject } from "../display/textline.js";
import { StaticTextObject, TextObject } from "../display/textobjects.js";
import { VideoObject } from "../display/videoobject.js";
import { Clips } from "../display/walk.js";
import { cachedChain, severalFills, soleChild } from "./blend-chains.js";
import { type DisplayBitmaps, type Shown, texelsOf } from "./display-bitmaps.js";
import type { KeptOutput } from "./filter-layers.js";
import { undrawnFilter } from "./filters.js";
import { syncHidden } from "./hidden.js";
import type { LinePiece } from "./lines.js";
import { drawAlphaMask, placedMask, pushMask } from "./mask-walk.js";
import { paintSampler } from "./paints.js";
import { drawPlane } from "./plane-pass.js";
import { type PartPaint, unsupported } from "./shapes.js";
import { contextAt, movableLayer, STANDING, spanBegun, spanContext, TAKEN } from "./span-walk.js";
import { clearOmissions, deviceTextResolution, fieldItems, staticItems } from "./text.js";
import { placedRowAt } from "./text-items.js";
import type { RenderView } from "./view.js";
import { wholePixels, wholeTexels } from "./whole-pixels.js";

/**
 * `o` and what is in it, under its parent's transform on the stage (a b
 * c d tx ty) and colour transform. Masks are walked but not drawn, nor
 * what is hidden; every object's flags are cleared, as the player
 * expects of a renderer.
 */
export function walkObject(
  view: RenderView,
  o: DisplayObject,
  tint: ColorTransform | null,
  hidden: boolean,
): void {
  if (hidden) {
    syncHidden(o, view.snapshotting);
    return;
  }

  // What it is, asked once: instanceof is among the dearest of the walk's checks.
  const isContainer = o instanceof Container;
  const isShape = !isContainer && o instanceof ShapeObject;
  const isOther = !isContainer && !isShape;

  // Where its span begins, and its span of the frame before taken instead of a walk where that
  // stands for it (Spans): counted unkept unless plain.
  const first = view.scene.length;
  const rowsFirst = view.rows.count;
  const unkept = view.unkept;
  const standing = spanBegun(view, o, tint, isContainer, isShape, first, rowsFirst);
  if (standing === TAKEN) {
    return;
  }

  // Its parent's transform from the stack of them, where its own goes for its children: numbers
  // a recursive call passed were boxed, six an object on every frame.
  const depth = view.walkDepth++;
  let places = view.places;
  const at = depth * 6;
  const pa = places[at];
  const pb = places[at + 1];
  const pc = places[at + 2];
  const pd = places[at + 3];
  const ptx = places[at + 4];
  const pty = places[at + 5];
  const root = o === view.drawRoot;
  // An alpha mask drawn for what it masks is placed by its parent's slot alone (drawAlphaMask).
  const placing = o === view.placedAlphaMask;
  let m = root ? view.drawMatrix : placing ? IDENTITY : o.scroll ? o.flatPlaced : o[LOCAL_MATRIX];
  // Only the stage walk's stack changes. Picking, scripts and draws into
  // BitmapData always see the real matrices. A layer that spanBegun ruled
  // out for reuse can still move as a unit if it has no children.
  if (
    view.positions &&
    o.visible &&
    spanContext(view) &&
    (view.unkept === unkept || movableLayer(o, isShape))
  ) {
    const midpoint = view.positions.sample(o, pa, pb, pc, pd);
    if (midpoint) {
      m = midpoint;
      // Neither this draw nor an ancestor's span can replay a halfway placement.
      view.unkept++;
    }
  }

  const a = pa * m.a + pc * m.b;
  const b = pb * m.a + pd * m.b;
  const c = pa * m.c + pc * m.d;
  const d = pb * m.c + pd * m.d;
  const tx = pa * m.tx + pc * m.ty + ptx;
  const ty = pb * m.tx + pd * m.ty + pty;

  // Its own after its parent's, where its rows and its children read it.
  if (at + 12 > places.length) {
    const grown = new Float64Array(places.length * 2);
    grown.set(places);
    view.places = grown;
    places = grown;
  }

  places[at + 6] = a;
  places[at + 7] = b;
  places[at + 8] = c;
  places[at + 9] = d;
  places[at + 10] = tx;
  places[at + 11] = ty;

  if (!hidden && o.visible) {
    noteUnsupported(o);
  }

  // What BitmapData.draw takes is drawn though hidden, or a mask.
  hidden ||= !root && !placing && (!o.visible || o.maskOf !== null || o.clipDepth > 0);

  // BitmapData.draw takes its object without its own colour transform, as adl draws it.
  const own = root ? null : o.colorTransform;
  // Into a slot of its depth's, which its subtree's walk alone reads: rows copy what they take.
  let color = own ? (tint ? concatAt(view, depth, tint, own) : own) : tint;
  // Its mask, drawn where it stands on the stage, then its scroll's rectangle, clip all it draws;
  // a 3D mask, or one inside what it masks, masks nothing in Flash. A script's mask on the display
  // list masks by its alpha where both are cached as bitmaps, as adl draws it (the `alpha-masks`
  // case): what it masks drawn as a layer, the mask's own layer composited onto it by its alpha
  // (drawAlphaMask). A timeline's masks clip by their shapes, cached or not (`alpha-masks-avm1`).
  // One met while an alpha mask is drawn clips by its shape: two masks each holding what the other
  // masks would otherwise draw each other without end.
  let clipped = false;
  let alphaMask: DisplayObject | null = null;
  let stencil: DisplayObject | null = null;
  // A 3D object's content is drawn into its bitmap (drawPlane), which a 2D mask clips there, in
  // its pass, not its quad on the stage.
  const plane = !hidden && !root && o.space !== null;
  if (!hidden && !plane && o.mask) {
    const mask = !o.maskOf && !o.mask.encloses(o) && !o.mask.space ? o.mask : null;
    if (mask?.parent && !view.inAlphaMask && cached(o) && cached(mask)) {
      alphaMask = mask;
    } else if (mask) {
      stencil = mask;
    } else {
      unsupported.masks++;
    }
  }

  // A blend mode draws it as a layer, composited onto what is below in its mode. An explicit
  // layer with children colours their combined pixels, its own fills with them, which then take
  // no colour of their own; without children, it colours each fill.
  // A layer of no children is its fills, drawn as normal; a mode it has no blend for (a Pixel
  // Bender shader's) is drawn as normal, and counted.
  // BitmapData.draw takes its object with no blend mode, as with no transform or colour.
  // A blend shader's mode names its kernel's chain of the frame's filters; "shader" with none is
  // normal. A filtered object blends as the bitmap Flash keeps of it, over its whole rectangle.
  const shading = !root && !hidden && o.blendMode === "shader";
  const named = shading
    ? o.blendShader
      ? KERNEL +
        view.filterLayers.kernelChain(
          o.blendShader,
          view.filters,
          BLEND,
          !plane && o.filters.length > 0,
        )
      : NORMAL
    : root
      ? NORMAL
      : BLEND_NAMES.indexOf(o.blendMode);
  if (named < 0 && !hidden) {
    unsupported.blendModes++;
  }

  const childful = isContainer && (o as Container).children.length > 0;
  // A 3D object's layer is its bitmap already.
  const mode = hidden || named < 0 || (named === LAYER && (!childful || plane)) ? NORMAL : named;
  // Its filters draw it as a layer too, which they run over before its blend: adl filters the
  // object, then blends what they make, in its colour from the stage down, as a bitmap of it. The
  // 9-slice grid that reshapes what it draws itself (display/scale9.ts): its own, sliced as its
  // morphs take their new ratios, so that its bounds are this frame's; or, for a Shape, its
  // owner's, kept as the owner's children are walked, unless it is filtered, which adl draws as a
  // bitmap of it, stretched whole (sliceFor). Masks are hidden, and draw unsliced; so does what
  // BitmapData.draw takes, its Shapes by its grid too, which draws with no transform of its own.
  const ownSlice = !hidden && o.scale9Grid && !root ? sliceDrawn(o) : null;
  const slice =
    ownSlice ??
    (!hidden &&
    isShape &&
    o.parent !== null &&
    o.parent === view.sliceOwner &&
    o.filters.length === 0
      ? view.ownerSlice
      : null);
  // A 3D object's content is drawn in its own space into a bitmap, which its quad then places in
  // perspective (drawPlane); its filters run in the bitmap, its blend on the quad.
  // Its transform to the target in stage pixels, a draw's at the zoom it is drawn at.
  const toPixels = view.drawRoot !== null ? 1 / (view.screenScale ?? 1) : 1;
  let filtering =
    hidden || plane || o.filters.length === 0
      ? null
      : view.filterLayers.filterPlan(
          o,
          view.filterUnits,
          view.scale,
          view.drawRoot !== null,
          a * toPixels,
          b * toPixels,
          c * toPixels,
          d * toPixels,
          view.target.scale / (view.target.filterPixel ?? 1),
        );
  if (filtering && !view.webgl && !view.drawRoot) {
    filtering = view.filterLayers.forCpuStage(o, filtering, view.target, view.backend.textureLimit);
  }

  // Its colour, which a 3D object's bitmap takes, all above it drawn into it.
  const full = color;
  // A ShaderFilter's kernel runs over Flash's bitmap of the object, of whole pixels.
  const whole = !filtering?.whole
    ? NO_WHOLE
    : view.stageQuality === "LOW"
      ? WHOLE_ALIASED
      : WHOLE_SMOOTH;
  let layerRow = -1;
  let layer = -1;
  // A blend over what Flash keeps a bitmap of, it or the chain of only children it holds, where
  // that is fills that meet: Flash blends the bitmap as one picture, which the fills drawn
  // straight onto what is below would not be, each blended by what it covers
  // (WebGLBackend.blendDirect, SceneList.groups). One fill or a bitmap draws alike either way.
  const grouped = !hidden && blendsDirect(mode) && cachedChain(o) && severalFills(o);
  let drawnFrom = 0;
  let output: KeptOutput | null = null;
  let scriptMasks = 0;
  let undrawnBefore = 0;
  // Its mask clips what its filters run on, inside their layer, as adl masks a filtered object
  // before it filters it, by its shape or by its alpha alike: their bitmap is the masked object,
  // padded, and a glow follows the masked outline, past the mask. Unfiltered, a mask clipping by
  // its shape clips all the object draws, from outside its layer.
  const stencilPlace = stencil ? placedMask(view, stencil) : null;
  if (stencil && !filtering) {
    pushMask(view, stencil, stencilPlace as Matrix);
    clipped = true;
  }

  // What an alpha mask masks, filtered, is a layer of its own in the filters' (drawAlphaMask).
  const wrapped = alphaMask !== null && filtering !== null;
  const filterMask = filtering ? (stencil ?? alphaMask) : null;
  const filterMaskPlace =
    stencilPlace ?? (alphaMask && filtering ? placedMask(view, alphaMask) : null);

  // A clip cached as a bitmap blends what it holds in a mode with its bitmap, not with what is
  // below it, as Flash draws them into the bitmap: drawn as a layer of its own where it holds
  // one, as a filtered one is, its colour still on each fill, as adl colours them.
  const isolated =
    mode === NORMAL &&
    !hidden &&
    !filtering &&
    !alphaMask &&
    !root &&
    !plane &&
    childful &&
    o.cachedAsBitmap &&
    o.blendsWithin > (blendsBelow(o.blendMode) ? 1 : 0);
  if (mode !== NORMAL || filtering || alphaMask || isolated) {
    if (mode === LAYER || filtering) {
      layerRow = color ? view.rows.add(1, 0, 0, 1, 0, 0, color) : -1;
      color = null;
    }

    // What its filters made last, where nothing they ran on changed: composited again where it
    // moved to, and all in it walked hidden, as Flash draws a filtered object's bitmap again.
    // A blend shader's layer is composited anew each frame: a kept one's mode is a byte.
    output =
      filtering && !view.drawRoot && mode < KERNEL && !view.inAlphaMask
        ? view.filterLayers.keptOutput(
            o,
            filtering,
            slice?.key ?? "",
            view.places,
            at + 6,
            view.target,
            view.frames,
            view.keptGeneration,
            whole,
            filterMask,
            filterMaskPlace,
            wrapped,
          )
        : null;
    if (output?.reused) {
      view.keptUndrawn += output.undrawnTexts;
      const k = output.handle as KeepHandle;
      const rect = view.filterLayers.keptRect;
      view.scene.keptLayer(k.id, mode, layerRow, rect[0], rect[1], rect[2], rect[3], output.solid);
      view.keeps.use(k.id);
      hidden = true;
    } else {
      // Over the rectangle of what is drawn in it, which measureLayers finds; its padding is set
      // once its filters are fitted to that.
      drawnFrom = view.scene.length;
      undrawnBefore = view.undrawnTexts;
      scriptMasks = view.positions?.masks ?? 0;
      const keep = output?.keeping ? (output.handle as KeepHandle).id : -1;
      // Flash draws a blend layer's pixels that nothing in it covers as an object blended onto
      // them is, but not a filter's, an alpha mask's or a cached bitmap's (SceneList.fresh).
      const fresh = !filtering && !alphaMask && !grouped && !cached(o) && mode < KERNEL;
      layer = view.scene.layerBegin(filtering ? 0 : -1, keep, whole, grouped, fresh);
      if (stencil && filtering) {
        pushMask(view, stencil, stencilPlace as Matrix);
        clipped = true;
      } else if (wrapped) {
        view.scene.layerBegin();
      }
    }
  }

  // Drawn in its pass, which walked all in it, its flags cleared: walked here no further. Else
  // walked hidden, to clear them. What it holds is drawn into its bitmap, never straight onto
  // what is below a blend around it (soleBlended).
  const sole = view.soleBlended;
  view.soleBlended = plane ? null : sole;
  const passed = plane && drawPlane(view, o, full, pa, pb, pc, pd, ptx, pty);
  view.soleBlended = sole;
  hidden ||= plane;

  // Its scroll's rectangle clips what it draws, inside its layer.
  const r = hidden ? null : o.scroll;
  if (r) {
    // A rectangle of no size clips everything, as an empty one does.
    const width = Math.max(0, r.xMax - r.xMin);
    const height = Math.max(0, r.yMax - r.yMin);
    const first = view.masks.maskBegin(view.scene);
    view.masks.rectMask(view.scene, view.rows, view.places, at + 6, r.xMin, r.yMin, width, height);
    view.masks.maskUse(view.scene, first);
  }

  // A shape takes a morph's new ratio as it is drawn, which its bounds and hit tests follow; one
  // whose bitmap cache Flash shows stale draws what that shows (staleShape).
  const shape = isShape
    ? view.staleShapes.staleShape(o as ShapeObject, hidden, view.snapshotting, view.places, at + 6)
    : null;
  // adl culls drawTriangles' triangles as they turn on the screen, or in a BitmapData's draw.
  const version = o.drawing ? o.drawing.version : 0;
  let drawn = o.drawing
    ? facing(o.drawing.layers, a * d - b * c < 0, version)
    : (shape?.layers ?? null);
  if (drawn && o.drawing?.collapsed) {
    drawn = settleGradients(drawn, a, b, c, d, version);
  }

  const layers =
    hidden || !drawn
      ? null
      : slice
        ? sliceLayers(drawn, slice, ownSlice ? null : o.placed, version)
        : drawn;
  if (o.drawing && layers) {
    view.parts.dropUndrawn(o, layers, version);
  }

  // A sliced line keeps the width it has in its owner's parent's space, as adl's does, times a
  // Shape child's own scale; made as a stroked layer first needs it.
  let lineBy: number[] | null = null;
  let row = -1;
  let lineRow = -1;
  // Its rows in no colour, for gradients that take the colour transform into their stops.
  let plainRow = -1;
  let plainLineRow = -1;
  let plainStretchRow = -1;
  // Lines that scale both ways, stroked through the transform's settled stretch, which every
  // angle and instance shares (display/stretch.ts), and placed by the rest of it.
  let stretch: Linear | null | undefined;
  let stretchRow = -1;
  if (layers) {
    // A pixel of the screen, in the stage's pixels: the least a line is wide.
    const least = 1 / (view.screenScale ?? view.scale * view.resolution);
    // Alpha left whole by the colour transform: a line's overlaps then draw nothing new.
    const opaque = !color || color.aMul + color.aAdd / 255 >= 1;
    // Read once for the object, not for each textured part.
    const smoothing = view.smoothing;
    // A layer of a part of several fills alone, its own or an ancestor's that holds it alone,
    // drawn without the layer where they do not overlap (WebGLBackend.blendDirect): looked into
    // only then, as it tessellates them again.
    const alone =
      ((layer >= 0 && blendsDirect(mode) && !grouped) ||
        (mode === NORMAL && o === view.soleBlended && !clipped)) &&
      !filtering &&
      !alphaMask &&
      !r &&
      !childful &&
      layers.length === 1 &&
      layers[0].strokes.length === 0;

    for (let i = 0; i < layers.length; i++) {
      const parts = view.parts.partsOf(layers[i], version);
      // A CPU stage capture must keep the same rounding when repeated.
      // Promoting a part to a direct blend after its first frame would
      // skip the intermediate layer's rounding to bytes.
      if (alone && parts.length === 1 && (view.webgl || view.drawRoot !== null)) {
        view.parts.markFlat(o, layers[i], parts[0]);
      }

      for (let j = 0; j < parts.length; j++) {
        const part = parts[j];
        // Kept while drawn, even with no texture yet: a layer let go of is tessellated again whole.
        view.geometries.use(part.handle.id);
        // A shader fill's draw names its kernel's chain of the frame's filters.
        if (part.paint?.type === "shader") {
          view.unkept++;
          if (row < 0) {
            row = view.rows.addPlaced(view.places, at + 6, color);
          }

          const chain = view.filterLayers.kernelChain(part.paint.use, view.filters, FILL_SHADER);
          view.scene.draw(part.handle.id, row, NORMAL, chain, SHADED);
          continue;
        }

        const textured = part.paint !== null || part.mesh !== null;
        const stopColor = stopColorOf(part, color);
        const texture = textured ? view.paints.paintTexture(part, stopColor) : null;
        // Its bitmap still to come, which no flag will tell of.
        if (textured && !texture) {
          view.unkept++;
          continue;
        }

        // A gradient's ramp, by a row of its own (rampRow).
        const line = texture ? view.textures.lineOf(texture.id) : -1;
        const radial = radialOf(part);
        let drawRow: number;
        if (line >= 0 || radial) {
          drawRow = view.rows.addPlaced(view.places, at + 6, stopColor ? null : color);
          rampRow(view, drawRow, line, radial);
        } else if (stopColor) {
          if (plainRow < 0) {
            plainRow = view.rows.addPlaced(view.places, at + 6, null);
          }

          drawRow = plainRow;
        } else {
          if (row < 0) {
            row = view.rows.addPlaced(view.places, at + 6, color);
          }

          drawRow = row;
        }

        if (texture) {
          view.textures.use(texture.id);
        }

        view.scene.draw(
          part.handle.id,
          drawRow,
          NORMAL,
          texture?.id ?? -1,
          texture ? paintSampler(part, smoothing) | (radial ? RADIAL_FILL : 0) : 0,
        );
      }

      // The layer's lines after its fills: through its stretch where they scale both ways, else
      // stroked in the stage's axes and placed by the translation alone.
      if (layers[i].strokes.length === 0) {
        continue;
      }

      if (slice && !lineBy) {
        lineBy = ownSlice ? [pa, pb, pc, pd] : childLineSpace(view, o);
      }

      const layerLines = view.lineCache.of(layers[i], version);
      const even = !lineBy && layerLines.even;
      if (even && stretch === undefined) {
        // Settled for the widest line of the object's layers that scale both ways (evenWidth).
        let widest = 0;
        for (let k = 0; k < layers.length; k++) {
          widest = Math.max(widest, view.lineCache.of(layers[k], version).width);
        }

        const m = view.stretchScratch;
        m[0] = a;
        m[1] = b;
        m[2] = c;
        m[3] = d;
        stretch = stretchOf(m, m);
        stretch = stretch && settledStretch(stretch, widest, least, stretch);
      }

      const by = even ? stretch : null;
      // The cache's key: the transform the lines are stroked through, and the least width.
      const key = view.lineKey;
      key[0] = by ? by[0] : a;
      key[1] = by ? by[1] : b;
      key[2] = by ? by[2] : c;
      key[3] = by ? by[3] : d;
      key[4] = least;
      // A layer with a painted line in pieces, each textured by its paint as a fill's part is.
      const painted = layerLines.painted;
      const lines = painted
        ? null
        : view.lineCache.take(layers[i], version, key, by ? null : lineBy, opaque, layerLines);
      const pieces = !painted
        ? null
        : view.lineCache.pieces(layers[i], version, key, by ? null : lineBy, opaque, layerLines);
      // Stroked to nothing, or not built, which a later frame tries again.
      if (!lines && !pieces?.length) {
        view.unkept++;
        continue;
      }

      if (by && stretchRow < 0) {
        // m s⁻¹, s symmetric: what turns and mirrors the stretched lines into place.
        const det = by[0] * by[3] - by[1] * by[1];
        const n0 = by[3] / det;
        const n1 = -by[1] / det;
        const n3 = by[0] / det;
        // Through a typed array, as six numbers passed would each be boxed.
        const turn = view.turn;
        turn[0] = a * n0 + c * n1;
        turn[1] = b * n0 + d * n1;
        turn[2] = a * n1 + c * n3;
        turn[3] = b * n1 + d * n3;
        turn[4] = tx;
        turn[5] = ty;
        stretchRow = view.rows.addPlaced(turn, 0, color);
      } else if (!by && lineRow < 0) {
        lineRow = view.rows.addTranslated(view.places, at + 6, color);
      }

      const placed = by ? stretchRow : lineRow;
      if (lines) {
        view.geometries.use(lines.id);
        view.scene.draw(lines.id, placed, NORMAL);
        continue;
      }

      // No lines, so pieces, as the check above found.
      const drawnPieces = pieces as readonly LinePiece[];
      for (let j = 0; j < drawnPieces.length; j++) {
        const { part, handle } = drawnPieces[j];
        // Kept while drawn, even with no texture yet, as a fill's part is.
        view.geometries.use(handle.id);
        const stopColor = stopColorOf(part, color);
        const texture = part.paint ? view.paints.paintTexture(part, stopColor) : null;
        if (part.paint && !texture) {
          view.unkept++;
          continue;
        }

        const line = texture ? view.textures.lineOf(texture.id) : -1;
        const radial = radialOf(part);
        let drawRow = placed;
        if (line >= 0 || radial) {
          const own = stopColor ? null : color;
          drawRow = by
            ? view.rows.addPlaced(view.turn, 0, own)
            : view.rows.addTranslated(view.places, at + 6, own);
          rampRow(view, drawRow, line, radial);
        } else if (stopColor && by) {
          if (plainStretchRow < 0) {
            plainStretchRow = view.rows.addPlaced(view.turn, 0, null);
          }

          drawRow = plainStretchRow;
        } else if (stopColor) {
          if (plainLineRow < 0) {
            plainLineRow = view.rows.addTranslated(view.places, at + 6, null);
          }

          drawRow = plainLineRow;
        }

        if (texture) {
          view.textures.use(texture.id);
        }

        view.scene.draw(
          handle.id,
          drawRow,
          NORMAL,
          texture?.id ?? -1,
          texture ? paintSampler(part, smoothing) | (radial ? RADIAL_FILL : 0) : 0,
        );
      }
    }
  }

  // A TextLine draws at its baseline, before any inline graphics or
  // children the SWF added. The same device runs survive between frames.
  if (!hidden && isContainer && o instanceof TextLineObject) {
    const resolution = deviceTextResolution(view.places, view.scale * view.resolution, at + 6);
    for (const item of o.line.runs) {
      view.textItems.drawTextItem(
        view.scene,
        view.rows,
        item,
        view.places,
        at + 6,
        color,
        resolution,
        view.target.scale,
        view.target.pixel,
      );
    }
  }

  if (!hidden && isOther && (o instanceof TextObject || o instanceof StaticTextObject)) {
    // Read before any other text is walked.
    const omitted = view.omitted;
    clearOmissions(omitted);
    const items = o instanceof TextObject ? fieldItems(o, omitted) : staticItems(o, omitted);
    // Its embedded glyphs as Saffron draws them, all in one geometry drawn where the first of
    // them was, else as normal text.
    // In a 3D object's bitmap, whose pixels are not the stage's, as normal text.
    const advanced =
      omitted.advanced && !view.planes.inPass
        ? view.advancedTexts.advancedText(o, a, b, c, d, view.target, view.drawRoot !== null)
        : null;
    if (omitted.advanced && !advanced) {
      unsupported.advancedTexts++;
    }

    let glyphsDrawn = false;
    let glyph = 0;
    let normal = 0;

    // Device text as sharp as the text is shown: canvas pixels a stage pixel, at its stretch, its
    // runs on whole canvas pixels.
    const resolution =
      o instanceof TextObject && !o.embedFonts
        ? deviceTextResolution(view.places, view.scale * view.resolution, at + 6)
        : 1;
    // Its text, where it runs over, clipped inside the gutter; its box and caret are not.
    const clip = omitted.clip;

    for (let k = 0; k < items.length; k++) {
      if (clip && k === omitted.clipFrom) {
        const first = view.masks.maskBegin(view.scene);
        view.masks.rectMask(
          view.scene,
          view.rows,
          view.places,
          at + 6,
          clip.x,
          clip.y,
          clip.width,
          clip.height,
        );
        view.masks.maskUse(view.scene, first);
      }

      // A glyph whose tables found no room among Saffron's is drawn as normal text.
      const item = items[k];
      let drawnNormal = false;
      if (advanced && item.kind === "glyph") {
        drawnNormal = advanced.normal[normal] === glyph;
        normal += drawnNormal ? 1 : 0;
        glyph++;
      }

      if (!advanced || item.kind !== "glyph" || drawnNormal) {
        view.textItems.drawTextItem(
          view.scene,
          view.rows,
          item,
          view.places,
          at + 6,
          color,
          resolution,
          view.target.scale,
          view.target.pixel,
        );
      } else if (!glyphsDrawn && advanced.handle) {
        glyphsDrawn = true;
        view.geometries.use(advanced.handle.id);
        view.scene.draw(
          advanced.handle.id,
          placedRowAt(view.rows, view.places, at + 6, advanced.m, color),
          NORMAL,
        );
      }

      if (clip && k === omitted.clipTo - 1) {
        view.masks.popMask(view.scene);
      }
    }
  }

  if (isOther && o instanceof VideoObject && !hidden && o.picture && o.source) {
    const picture = o.picture;
    const texture = view.videos.texture(o.source);
    if (texture && o.boxWidth > 0 && o.boxHeight > 0) {
      const quad = view.parts.quad(picture.width, picture.height);
      const sx = o.boxWidth / picture.width;
      const sy = o.boxHeight / picture.height;
      const videoRow = view.rows.add(a * sx, b * sx, c * sy, d * sy, tx, ty, color);

      view.geometries.use(quad.id);
      view.scene.draw(
        quad.id,
        videoRow,
        NORMAL,
        texture.id,
        (o.smoothing && view.smoothing ? SMOOTH : 0) | CLAMP,
      );
    }
  }

  const store = isOther && o instanceof BitmapObject && !hidden ? o.store : null;
  if (store && !store.disposed && store.width > 0 && store.height > 0) {
    // On the stage, at the display's resolution where it is shown so (DisplayBitmaps).
    const display = view.displayBitmaps !== null && view.drawRoot === null;
    const shown = display ? shownAtDisplay(view, store, at) : null;
    if (shown) {
      // A quad of its texels, each 1/zoom of a pixel: where they land on the screen's pixels one
      // for one, put on whole ones and read unsmoothed, as the stage's own art draws; else
      // smoothed.
      const { zoom, handle } = shown;
      const quad = view.parts.quad(texelsOf(store.width, zoom), texelsOf(store.height, zoom));
      const placed = view.moved;
      for (let k = 0; k < 4; k++) {
        placed[k] = view.places[at + 6 + k] / zoom;
      }

      placed[4] = view.places[at + 10];
      placed[5] = view.places[at + 11];
      const whole = wholeTexels(placed, view.target.scale / view.target.pixel);
      view.geometries.use(quad.id);
      view.textures.use(handle.id);
      const shownRow = view.rows.addPlaced(placed, 0, color);
      const smooth = !whole && view.smoothing;
      view.scene.draw(quad.id, shownRow, NORMAL, handle.id, (smooth ? SMOOTH : 0) | CLAMP);
    } else {
      const texture = view.paints.storeTexture(store);
      const quad = view.parts.quad(store.width, store.height);
      const moved = wholePixels(
        view.places,
        at + 6,
        view.target.scale / view.target.pixel,
        view.moved,
      );
      if (moved) {
        row = view.rows.addPlaced(view.moved, 0, color);
      } else if (row < 0) {
        row = view.rows.addPlaced(view.places, at + 6, color);
      }

      view.geometries.use(quad.id);
      view.textures.use(texture.id);
      const smooth = !moved && (o as BitmapObject).smoothing && view.smoothing;
      view.scene.draw(quad.id, row, NORMAL, texture.id, (smooth ? SMOOTH : 0) | CLAMP);
    }
  }

  if (isContainer && !passed) {
    const container = o as Container;
    // A timeline's clip layer clips the children after it, up to its clip depth: kept track of
    // only where a child is one, as most containers have none.
    const children = container.children;
    let clips: Clips | null = null;
    let open = 0;

    // A sliced owner's Shapes are sliced by its grid, their lines as wide as in its parent's space.
    const owner = view.sliceOwner;
    const ownerSlice = view.ownerSlice;
    const ownerParent = view.ownerParent;
    // A clip in a blend mode that draws nothing but one child, as a SWF blends its art: that
    // child's fills may be drawn without the clip's layer, as a blend set on it would be. A layer,
    // mask, scroll rectangle or 3D plane on the way between leaves that layer more than them.
    const soleBlended = view.soleBlended;
    if (layer >= 0 || clipped || alphaMask || r || plane) {
      view.soleBlended =
        layer >= 0 &&
        blendsDirect(mode) &&
        !grouped &&
        !filtering &&
        !alphaMask &&
        !r &&
        !o.drawing?.layers.length
          ? soleChild(container)
          : null;
    }

    view.sliceOwner = ownSlice ? o : null;
    view.ownerSlice = ownSlice;
    if (ownSlice) {
      view.ownerParent = [pa, pb, pc, pd];
    }

    // Where its children's spans lie, if they stand under what they did the frame before
    // (Spans.under); none for children walked hidden, which draw nothing.
    const childContext = contextAt(view, depth + 1);
    if (!hidden && spanContext(view)) {
      view.spans.under(
        o,
        first,
        rowsFirst,
        view.places,
        at + 6,
        color,
        contextAt(view, depth),
        childContext,
      );
    } else {
      childContext.frame = -1;
    }

    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!clips && child.clipDepth > 0) {
        clips = new Clips();
      }

      if (clips) {
        const n = clips.enter(child);
        for (; open > n; open--) {
          view.masks.popMask(view.scene);
        }
      }

      if (child.clipDepth > 0) {
        view.unkept++;
      }

      if (child.clipDepth > 0 && !hidden) {
        const first = view.masks.maskBegin(view.scene);
        view.masks.walkMask(
          view.scene,
          view.rows,
          view.snapshotting,
          child,
          a,
          b,
          c,
          d,
          tx,
          ty,
          false,
        );
        view.masks.maskUse(view.scene, first);
        open++;
        continue;
      }

      view.walk(child, color, hidden);
    }

    view.sliceOwner = owner;
    view.ownerSlice = ownerSlice;
    view.ownerParent = ownerParent;
    view.soleBlended = soleBlended;
    for (; open > 0; open--) {
      view.masks.popMask(view.scene);
    }

    if (!view.snapshotting) {
      container.descendantsDirty = false;
    }
  }

  if (r) {
    view.masks.popMask(view.scene);
  }

  // A mask inside the filters' layer ends before they run.
  if (clipped && filtering) {
    view.masks.popMask(view.scene);
    clipped = false;
  } else if (alphaMask && filtering && !output?.reused) {
    drawAlphaMask(view, alphaMask);
    view.scene.layerEnd(NORMAL, -1);
  }

  if (output?.reused) {
    // Composited again already.
  } else if (filtering) {
    const fitted = view.filterLayers.fitFilters(
      o,
      filtering,
      drawnFrom,
      view.scene,
      view.rows,
      view.target,
      view.target.resolution,
      view.scale,
      view.filterUnits,
      view.drawRoot !== null,
      view.backend.textureLimit,
    );
    view.scene.padLayer(layer, fitted.padding, fitted.solid);
    view.scene.layerEnd(mode, layerRow, view.filterLayers.chainOf(fitted, view.filters));
    if (output) {
      output.undrawnTexts = view.undrawnTexts - undrawnBefore;
      // keptOutput checks this object's own mask only. A child's mask
      // could otherwise stay at its halfway placement on the next draw.
      if (
        view.textItems.retryMissing(output.undrawnTexts) ||
        (view.positions?.moved && view.positions.masks !== scriptMasks)
      ) {
        output.keeping = false;
      }

      output.pad = fitted.padding;
      output.solid = fitted.solid;
      view.filterLayers.ranLayer(output, layer);
    }
  }

  if (alphaMask && !wrapped) {
    drawAlphaMask(view, alphaMask);
    view.scene.layerEnd(mode, layerRow);
  } else if (!filtering && (mode !== NORMAL || isolated)) {
    view.scene.layerEnd(mode, layerRow);
  }

  if (clipped) {
    view.masks.popMask(view.scene);
  }

  if (standing === STANDING && view.unkept === unkept) {
    view.spans.record(o, first, view.scene.length, rowsFirst, view.rows.count);
  }

  view.walkDepth--;
  // A draw for BitmapData leaves them for the stage's.
  if (!view.snapshotting) {
    o.dirty = CLEAN;
  }
}

/**
 * The linear transform a Shape child of a sliced owner draws its lines
 * as wide through: the owner's parent's, kept as the owner's children
 * are walked, times its own matrix.
 */
function childLineSpace(view: RenderView, o: DisplayObject): number[] {
  const q = view.ownerParent;
  const m = o.matrix;
  return [
    q[0] * m.a + q[2] * m.b,
    q[1] * m.a + q[3] * m.b,
    q[0] * m.c + q[2] * m.d,
    q[1] * m.c + q[3] * m.d,
  ];
}

/**
 * `color` where a part's paint is a gradient whose stops it must be taken
 * into, as Flash transforms a gradient's stops and then spans the ramp
 * between them (transformsStops); else null, the part drawn in it.
 */
function stopColorOf(part: PartPaint, color: ColorTransform | null): ColorTransform | null {
  const paint = part.paint;
  return color && paint?.type === "gradient" && transformsStops(paint.stops, paint.linearRgb, color)
    ? color
    : null;
}

/**
 * Row `row` of a gradient's draw: on its ramp's line where the ramp is a
 * line texture (Rows.line), and for a radial gradient its focal point,
 * from which the fill program finds each fragment's place (Rows.radial).
 */
function rampRow(view: RenderView, row: number, line: number, radial: GradientFill | null): void {
  if (line >= 0) {
    view.rows.line(row, line);
  }

  if (radial) {
    view.rows.radial(row, drawnFocal(radial.focal), leastEntry(radial));
  }
}

/** `parent` and `child` concatenated into depth `depth`'s colour slot, made once and kept. */
function concatAt(
  view: RenderView,
  depth: number,
  parent: ColorTransform,
  child: ColorTransform,
): ColorTransform {
  let slot = view.colorSlots[depth];
  if (!slot) {
    slot = { ...IDENTITY_COLOR };
    view.colorSlots[depth] = slot;
  }

  return concatColorInto(slot, parent, child);
}

/**
 * The texture the Bitmap walked at `at` shows `store` through on the
 * stage, at the display's resolution, where it has one; the scale it is
 * shown at noted, which one is made at.
 */
function shownAtDisplay(view: RenderView, store: BitmapStore, at: number): Shown | null {
  const display = view.displayBitmaps as DisplayBitmaps;
  const p = view.places;
  const area = Math.abs(p[at + 6] * p[at + 9] - p[at + 7] * p[at + 8]);
  display.shown(store, Math.sqrt(area) * (view.target.scale / view.target.pixel));
  return display.texture(store);
}

/** A part's paint where it is a radial gradient, else null. */
function radialOf(part: PartPaint): GradientFill | null {
  const paint = part.paint;
  return paint?.type === "gradient" && paint.radial ? paint : null;
}

/** Count what `o` asks of the renderer that it does not draw yet (shapes.ts, unsupported). */
function noteUnsupported(o: DisplayObject): void {
  if (o.filters.length > 0 && undrawnFilter(o.filters)) {
    unsupported.filters++;
  }
}
