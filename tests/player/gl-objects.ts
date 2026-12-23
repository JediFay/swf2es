// The textures and framebuffers a WebGL context holds, counted by wrapping
// the calls that make and delete them (leak.ts), and the texels held for
// nothing: WebGL keeps a deleted texture's storage for as long as a
// framebuffer it is attached to lives, unless that is bound as it is deleted.

/** What a context holds of what was made since it was watched (chrome.ts has it for node). */
export interface GlObjects {
  textures: number;
  framebuffers: number;
  /** The bytes of the textures not deleted. */
  bytes: number;
  /** Deleted textures a framebuffer keeps, and their bytes. */
  held: number;
  heldBytes: number;
}

/** Watch `gl` from now on; what it gives tells what it holds as it is called. */
export function watchGlObjects(gl: WebGL2RenderingContext): () => GlObjects {
  const textures = new Set<WebGLTexture>();
  const bytes = new Map<WebGLTexture, number>();
  const attached = new Map<WebGLFramebuffer, Map<number, WebGLTexture>>();
  const after = <K extends keyof WebGL2RenderingContext>(
    method: K,
    note: (args: unknown[], made: unknown) => void,
  ) => {
    const original = gl[method] as unknown as (...args: unknown[]) => unknown;
    (gl as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
      const made = original.apply(gl, args);
      note(args, made);
      return made;
    };
  };
  const bound = (target: number): WebGLFramebuffer | null =>
    gl.getParameter(
      target === gl.READ_FRAMEBUFFER ? gl.READ_FRAMEBUFFER_BINDING : gl.DRAW_FRAMEBUFFER_BINDING,
    );
  const sized = (format: unknown, width: unknown, height: unknown) => {
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    if (texture && textures.has(texture)) {
      const texel = format === gl.RGBA32F ? 16 : 4;
      bytes.set(texture, texel * (width as number) * (height as number));
    }
  };

  after("createTexture", (_, texture) => textures.add(texture as WebGLTexture));
  after("createFramebuffer", (_, made) => attached.set(made as WebGLFramebuffer, new Map()));
  after("deleteFramebuffer", ([framebuffer]) => attached.delete(framebuffer as WebGLFramebuffer));
  after("deleteTexture", ([deleted]) => {
    const texture = deleted as WebGLTexture;
    textures.delete(texture);
    for (const target of [gl.DRAW_FRAMEBUFFER, gl.READ_FRAMEBUFFER]) {
      const attachments = attached.get(bound(target) as WebGLFramebuffer);
      for (const [point, attachment] of attachments ?? []) {
        if (attachment === texture) {
          attachments?.delete(point);
        }
      }
    }
  });
  after("framebufferTexture2D", ([target, point, , texture]) => {
    const attachments = attached.get(bound(target as number) as WebGLFramebuffer);
    if (texture) {
      attachments?.set(point as number, texture as WebGLTexture);
    } else {
      attachments?.delete(point as number);
    }
  });
  after("texStorage2D", ([, , format, width, height]) => sized(format, width, height));
  after("texImage2D", (args) => {
    // One of a host's image is as large as the image, which nothing here uploads.
    if (args.length >= 9) {
      sized(args[2], args[3], args[4]);
    }
  });

  return () => {
    const held = new Set<WebGLTexture>();
    for (const attachments of attached.values()) {
      for (const texture of attachments.values()) {
        if (!textures.has(texture)) {
          held.add(texture);
        }
      }
    }

    const total = (of: Set<WebGLTexture>) => {
      let sum = 0;
      for (const texture of of) {
        sum += bytes.get(texture) ?? 0;
      }

      return sum;
    };
    return {
      textures: textures.size,
      framebuffers: attached.size,
      bytes: total(textures),
      held: held.size,
      heldBytes: total(held),
    };
  };
}
