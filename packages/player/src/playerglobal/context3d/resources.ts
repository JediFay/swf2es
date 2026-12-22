import {
  blockBytes,
  compressedFormat,
  isContext3DError,
  isSamplerBiasError,
  MOST_CUBE,
  profileLimits,
  TEXEL_BYTES,
  type Texture3D,
} from "@swf2es/context3d";
import {
  AtfError,
  type AtfHeader,
  type AtfImage,
  atfKind,
  decodeAtf,
  readAtfHeader,
} from "@swf2es/native/atf";
import { avm2 } from "@swf2es/runtime";
import { dispatchEvent } from "../../scripting/events.js";
import type { Scripting } from "../../scripting.js";
import { storeOf } from "../flash/display/bitmap-stores.js";

import { argumentChecks } from "./arguments.js";
import { flashError } from "./errors.js";
import type { AsObject, Bindings } from "./lifecycle.js";

export function registerResources(natives: avm2.Natives, s: Scripting, bindings: Bindings): void {
  const { dynamicUsage, streamingLevels, textureFormat } = argumentChecks(s);
  const {
    buffers,
    programs,
    textures,
    contexts,
    disposeResource,
    own,
    allocate,
    state,
    context,
    buffer,
    program,
    construct,
    texture,
    bytes,
  } = bindings;

  /** Context3D's natives that make resources; the others are context.ts's ContextNatives. */
  class ContextResourceNatives {
    declare $ignoreResourceLimits?: boolean;

    createVertexBuffer(
      count: number,
      stride: number,
      usage: string | null = "staticDraw",
    ): AsObject {
      const dynamic = dynamicUsage(usage);
      if (count < 0 || stride < 0) {
        throw s.rt.error("Error", 2004);
      }
      if (!this.$ignoreResourceLimits && (count > 65535 || stride > 64)) {
        throw s.rt.error("ArgumentError", 3670);
      }
      if (count === 0 || stride === 0) {
        throw s.rt.error("ArgumentError", 3671);
      }

      const owner = this as unknown as AsObject;
      const resource = allocate(owner, () => context(owner).createBuffer(count, stride, dynamic));
      const object = construct("VertexBuffer3D", resource);
      buffers.set(
        object,
        own(object, {
          value: resource,
          owner,
          disposed: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }

    createIndexBuffer(count: number, usage: string | null = "staticDraw"): AsObject {
      const dynamic = dynamicUsage(usage);
      const owner = this as unknown as AsObject;
      if (count < 0) {
        throw s.rt.error("Error", 2004);
      }
      if (count === 0) {
        throw s.rt.error("ArgumentError", 3671);
      }
      if (!this.$ignoreResourceLimits && count > 983039) {
        throw s.rt.error("ArgumentError", 3670);
      }

      const resource = allocate(owner, () => context(owner).createBuffer(count, 0, dynamic));
      const object = construct("IndexBuffer3D", resource);
      buffers.set(
        object,
        own(object, {
          value: resource,
          owner,
          disposed: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }

    createProgram(): AsObject {
      const owner = this as unknown as AsObject;
      const resource = allocate(owner, () => context(owner).createProgram());
      const object = construct("Program3D", resource);
      programs.set(
        object,
        own(object, {
          value: resource,
          owner,
          disposed: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }

    createTexture(
      width: number,
      height: number,
      format: string,
      _target: boolean,
      levels = 0,
    ): AsObject {
      const entry = state(this as unknown as AsObject);
      const backend = entry.backend;
      const compressed = textureFormat(entry, format);
      const most = profileLimits(entry.profile).textureSize;
      if (!this.$ignoreResourceLimits && (width > most || height > most)) {
        throw s.rt.error("ArgumentError", 3683, most);
      }
      streamingLevels(levels, Math.max(width, height));
      const value = allocate(this as unknown as AsObject, () =>
        backend.createTexture(width, height, false, compressed, levels),
      );
      const object = construct("Texture", value, "flash.display3D.textures");
      textures.set(
        object,
        own(object, {
          value,
          owner: this as unknown as AsObject,
          disposed: false,
          initialized: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }

    createRectangleTexture(
      width: number,
      height: number,
      format: string | null,
      _target: boolean,
    ): AsObject {
      const entry = state(this as unknown as AsObject);
      const backend = entry.backend;
      // baselineConstrained has none.
      const most = profileLimits(entry.profile).rectangleSize;
      if (!most) {
        throw s.rt.error("Error", 3782);
      }
      const kind = textureFormat(entry, format);
      if (width <= 0 || height <= 0) {
        throw s.rt.error("ArgumentError", 3681);
      }
      if (!this.$ignoreResourceLimits && (width > most || height > most)) {
        throw s.rt.error("ArgumentError", 3766, most);
      }
      if (compressedFormat(kind)) {
        throw s.rt.error("ArgumentError", 3762);
      }

      const value = allocate(this as unknown as AsObject, () =>
        backend.createRectangleTexture(width, height, kind),
      );
      const object = construct("RectangleTexture", value, "flash.display3D.textures");
      textures.set(
        object,
        own(object, {
          value,
          owner: this as unknown as AsObject,
          disposed: false,
          initialized: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }

    createCubeTexture(size: number, format: string, _target: boolean, levels = 0): AsObject {
      const entry = state(this as unknown as AsObject);
      const backend = entry.backend;
      const compressed = textureFormat(entry, format);
      if (!this.$ignoreResourceLimits && size > MOST_CUBE) {
        throw s.rt.error("ArgumentError", 3705);
      }
      streamingLevels(levels, size);
      const value = allocate(this as unknown as AsObject, () =>
        backend.createTexture(size, size, true, compressed, levels),
      );
      const object = construct("CubeTexture", value, "flash.display3D.textures");
      textures.set(
        object,
        own(object, {
          value,
          owner: this as unknown as AsObject,
          disposed: false,
          initialized: false,
          reference: new WeakRef(object),
        }),
      );

      return object;
    }
  }

  class BufferNatives {
    uploadFromByteArray(data: AsObject | null, offset: number, start: number, count: number): void {
      if (!data) {
        throw s.rt.error("TypeError", 2007, "data");
      }

      const entry = buffers.get(this as unknown as AsObject);
      if (!entry) {
        throw s.rt.error("Error", 3694);
      }

      // Unlike vector uploads, AIR ignores byte uploads after explicit disposal.
      if (entry.disposed) {
        return;
      }

      context(entry.owner);

      const storage = avm2.bytesOf(s.rt, data);
      const value = entry.value;
      const length = count * (value.stride === 0 ? 2 : value.stride * 4);
      if (
        offset < 0 ||
        offset >= storage.length ||
        start < 0 ||
        count < 0 ||
        start > value.count - count ||
        length > storage.length - offset
      ) {
        throw s.rt.error("RangeError", 3669);
      }

      value.uploadBytes(storage.buffer, offset, start, count);
    }

    uploadFromVector(values: AsObject, start: number, count: number): void {
      buffer(this as unknown as AsObject).upload(values.$a, start, count);
    }

    dispose(): void {
      const object = this as unknown as AsObject;
      disposeResource(object, buffers.get(object));
    }
  }

  class ProgramNatives {
    upload(vertex: AsObject, fragment: AsObject): void {
      try {
        program(this as unknown as AsObject).upload(bytes(vertex), bytes(fragment));
      } catch (error) {
        if (isSamplerBiasError(error)) {
          throw s.rt.error("Error", 3696);
        }

        throw error;
      }
    }

    dispose(): void {
      const object = this as unknown as AsObject;
      disposeResource(object, programs.get(object));
    }
  }

  function uploadTexture(object: AsObject, source: AsObject, level: number, face: number): void {
    const value = texture(object);
    // AIR accepts this call after explicit texture disposal without reviving
    // the resource. A disposed owner context is still rejected above.
    if (textures.get(object)?.disposed) {
      return;
    }

    if (face >= (value.cube ? 6 : 1)) {
      throw s.rt.error("ArgumentError", 3673);
    }
    if (level >= value.levels) {
      throw s.rt.error("ArgumentError", 3674);
    }
    if (!source) {
      throw s.rt.error("TypeError", 2007, "source");
    }

    const bitmap = storeOf(s, source);

    value.upload(bitmap.readable, level, face, bitmap.width, bitmap.height);
    const entry = textures.get(object);
    if (entry && level === 0 && !value.cube) {
      entry.initialized = true;
    }
  }

  function uploadTextureBytes(
    object: AsObject,
    data: AsObject,
    offset: number,
    level: number,
    face: number,
  ): void {
    if (!data) {
      throw s.rt.error("TypeError", 2007, "data");
    }

    // Unlike bitmap uploads, explicit disposal wins over owner disposal.
    if (textures.get(object)?.disposed) {
      return;
    }

    const value = texture(object);
    if (face >= (value.cube ? 6 : 1)) {
      throw s.rt.error("ArgumentError", 3673);
    }
    if (level >= value.levels) {
      throw s.rt.error("ArgumentError", 3674);
    }

    const storage = avm2.bytesOf(s.rt, data);
    // Each format's texels: BGRA's four bytes, the packed ones' two, half floats' eight.
    const length =
      Math.max(1, value.width >> level) *
      Math.max(1, value.height >> level) *
      (TEXEL_BYTES[value.format] ?? 4);
    if (offset > storage.length - length) {
      throw s.rt.error("RangeError", 3669);
    }

    value.uploadBytes(storage.buffer, offset, level, face);
    const entry = textures.get(object);
    if (entry && level === 0 && !value.cube) {
      entry.initialized = true;
    }
  }

  /** AIR's errors for an ATF it refuses, their classes, and an ErrorEvent's whole text. */
  const ATF_IDS = { size: 3669, decode: 3677, format: 3675 } as const;
  const ATF_ERRORS: Record<number, string> = {
    3669: "RangeError",
    3675: "ArgumentError",
    3677: "ArgumentError",
    3679: "ArgumentError",
  };

  /**
   * The ATF's levels uploaded to `value`, checked as AIR checks them after
   * its header: a format AIR knows (#3677), the texture's (#3675), levels
   * that decode (#3677), then the texture's size (#3679). 0 where it is
   * uploaded, else the error's ID, and nothing uploaded.
   */
  function applyAtf(
    object: AsObject,
    value: Texture3D,
    data: Uint8Array,
    header: AtfHeader,
  ): number {
    // AIR reads the new header and CompressedAlpha for content from SWF 17,
    // and version 3, with ETC2's blocks, from SWF 29: before, they are corrupt.
    const kind = atfKind(header.format);
    const swf = s.rt.swfVersion;
    if (
      kind === undefined ||
      (swf < 17 && (!header.old || kind === "compressedAlpha")) ||
      (swf < 29 && header.version >= 3)
    ) {
      return ATF_IDS.decode;
    }
    if (kind !== value.format || header.cube !== value.cube) {
      return ATF_IDS.format;
    }

    let images: AtfImage[];
    try {
      images = decodeAtf(data, header);
    } catch (error) {
      if (error instanceof AtfError) {
        return ATF_IDS[error.reason];
      }

      throw error;
    }

    if (header.width !== value.width || header.height !== value.height) {
      return 3679;
    }

    // Every level is checked before any goes up, so that an upload is whole or
    // nothing, as AIR's is. Then the backend cannot refuse one: it checks only
    // these ranges and lengths, and its context, which nothing here changes;
    // WebGL reports its own failures by getError, not by throwing, and a
    // context lost meanwhile takes calls as no-ops.
    for (const image of images) {
      const face = value.cube ? image.face ^ 1 : 0;
      const width = Math.max(1, value.width >> image.level);
      const height = Math.max(1, value.height >> image.level);
      const length =
        kind === "bgra"
          ? width * height * 4
          : blockBytes(width, height, kind === "compressedAlpha");
      if (
        image.level >= value.levels ||
        face >= (value.cube ? 6 : 1) ||
        image.width !== width ||
        image.height !== height ||
        image.bytes.length !== length
      ) {
        return ATF_IDS.decode;
      }
    }

    for (const image of images) {
      // ATF's faces go -X, +X, -Y, +Y, -Z, +Z; CubeTexture's sides +X, -X, and so on.
      const face = value.cube ? image.face ^ 1 : 0;
      if (kind === "bgra") {
        value.uploadBytes(image.bytes, 0, image.level, face);
      } else {
        value.uploadCompressed(image.bytes, image.level, face);
      }
    }

    const entry = textures.get(object);
    if (entry && !value.cube && images.some((image) => image.level === 0)) {
      entry.initialized = true;
    }

    return 0;
  }

  /**
   * uploadCompressedTextureFromByteArray. AIR checks the signature and the
   * length before returning, even for an asynchronous upload; the rest of
   * an asynchronous one it reports as an ErrorEvent on the texture, or
   * textureReady once it is uploaded, at the next frame before its
   * enterFrame. The bytes are read when it is called.
   */
  function uploadAtf(
    object: AsObject,
    data: AsObject | null,
    offset: number,
    async: boolean,
  ): void {
    if (!data) {
      throw s.rt.error("TypeError", 2007, "data");
    }

    // As for byte uploads, explicit disposal wins over the owner's.
    if (textures.get(object)?.disposed) {
      return;
    }

    const value = texture(object);
    const storage = avm2.bytesOf(s.rt, data);
    const bytes = storage.buffer.subarray(0, storage.length);
    let header: AtfHeader;
    try {
      header = readAtfHeader(bytes, offset);
    } catch (error) {
      if (error instanceof AtfError) {
        throw s.rt.error(ATF_ERRORS[ATF_IDS[error.reason]], ATF_IDS[error.reason]);
      }

      throw error;
    }

    if (!async) {
      const id = applyAtf(object, value, bytes, header);
      if (id) {
        throw s.rt.error(ATF_ERRORS[id], id);
      }

      return;
    }

    // AIR reads on past the length, as far as the data goes.
    const copy = bytes.slice(offset);
    s.loads.deferHostEvent(() => {
      // A texture whose context is gone hears nothing; one disposed meanwhile, #3677, as in AIR.
      const entry = textures.get(object);
      if (!entry || !contexts.has(entry.owner) || s.destroyed) {
        return;
      }

      let id: number = ATF_IDS.decode;
      try {
        id = entry.disposed ? id : applyAtf(object, value, copy, readAtfHeader(copy, 0));
      } catch (error) {
        // The backend's own failure, which a synchronous upload throws translated, as an event.
        const flash = isContext3DError(error) ? flashError(error) : null;
        if (!flash) {
          throw error;
        }

        id = flash.id;
      }

      const event = id
        ? (s.rt.construct(
            s.rt.classNamed("flash.events::ErrorEvent"),
            "error",
            false,
            false,
            // AIR's whole message, in debugger players and release ones alike.
            `Error #${id}: ${avm2.errorMessages[id] ?? ""}`,
            id,
          ) as AsObject)
        : s.event("textureReady");
      dispatchEvent(s, object, event);
    });
  }

  class TextureNatives {
    uploadCompressedTextureFromByteArray(
      data: AsObject | null,
      offset: number,
      async = false,
    ): void {
      uploadAtf(this as unknown as AsObject, data, offset, async);
    }

    uploadFromByteArray(data: AsObject, offset: number, level = 0): void {
      uploadTextureBytes(this as unknown as AsObject, data, offset, level, 0);
    }

    uploadFromBitmapData(source: AsObject, level = 0): void {
      uploadTexture(this as unknown as AsObject, source, level, 0);
    }
  }

  class RectangleTextureNatives {
    uploadFromByteArray(data: AsObject, offset: number): void {
      uploadTextureBytes(this as unknown as AsObject, data, offset, 0, 0);
    }

    uploadFromBitmapData(source: AsObject): void {
      if (!source) {
        throw s.rt.error("TypeError", 2007, "source");
      }

      if (textures.get(this as unknown as AsObject)?.disposed) {
        return;
      }

      uploadTexture(this as unknown as AsObject, source, 0, 0);
    }
  }

  class CubeTextureNatives {
    uploadCompressedTextureFromByteArray(
      data: AsObject | null,
      offset: number,
      async = false,
    ): void {
      uploadAtf(this as unknown as AsObject, data, offset, async);
    }

    uploadFromByteArray(data: AsObject, offset: number, face: number, level = 0): void {
      uploadTextureBytes(this as unknown as AsObject, data, offset, level, face);
    }

    uploadFromBitmapData(source: AsObject, face: number, level = 0): void {
      uploadTexture(this as unknown as AsObject, source, level, face);
    }
  }

  class TextureBaseNatives {
    dispose(): void {
      const object = this as unknown as AsObject;
      disposeResource(object, textures.get(object));
    }
  }

  avm2.registerNativeClass(natives, "flash.display3D::Context3D", ContextResourceNatives);
  avm2.registerNativeClass(natives, "flash.display3D::VertexBuffer3D", BufferNatives);
  avm2.registerNativeClass(natives, "flash.display3D::IndexBuffer3D", BufferNatives);
  avm2.registerNativeClass(natives, "flash.display3D::Program3D", ProgramNatives);
  avm2.registerNativeClass(natives, "flash.display3D.textures::Texture", TextureNatives);
  avm2.registerNativeClass(natives, "flash.display3D.textures::CubeTexture", CubeTextureNatives);
  avm2.registerNativeClass(
    natives,
    "flash.display3D.textures::RectangleTexture",
    RectangleTextureNatives,
  );
  avm2.registerNativeClass(natives, "flash.display3D.textures::TextureBase", TextureBaseNatives);
}
