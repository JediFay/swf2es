import { agal, check, color, create } from "./context.ts";

const ELS = [0x20, 0, 0, 0, 0, 0];
const EIF = [0x21, 0, 0, 0, 0, 0];
const tex = (slot: number, flags: number) => [0x28, 0x020f0001, 0xe4000000, 4, slot, flags | 5];

/** fs0 in the right half and fs1 in the left, or with `one` fc1 there. */
function branch(flags: number, one = false): Uint8Array {
  return agal(true, [
    [0, 0x020f0001, 0xe4000001, 1, 0, 0], // mov ft1, fc1
    [0x1e, 0, 0x00000000, 4, 0x00000000, 1], // ifg v0.x, fc0.x
    tex(0, flags),
    ...(one ? [] : [ELS, tex(1, flags)]),
    EIF,
    [0, 0x030f0000, 0xe4000001, 2, 0, 0], // mov oc, ft1
  ]);
}

/**
 * A program whose conditionals read samplers at level 0 alone draws by its samplers' state
 * all the same: where one set after the program is selected filters between mip levels or
 * is anisotropic, the program is linked again to read that sampler so, once, its uniforms
 * kept and the program it replaces deleted. Uploaded again as it is, it stays so.
 */
export async function branchReads() {
  const owned = create();
  const { backend: c, gl, live } = owned;
  const link = gl.linkProgram.bind(gl);
  let links = 0;
  gl.linkProgram = (program) => {
    links++;
    link(program);
  };
  try {
    c.profile = "standard";
    c.configure(32, 32);
    const vertices = c.createBuffer(4, 6);
    vertices.upload(
      [-1, 1, 0.5, 1, 0, 0, 1, 1, 0.5, 1, 1, 0, -1, -1, 0.5, 1, 0, 1, 1, -1, 0.5, 1, 1, 1],
      0,
      4,
    );
    const indices = c.createBuffer(6, 0);
    indices.upload([0, 1, 2, 2, 1, 3], 0, 6);
    c.setVertex(0, vertices, 0, "float4");
    c.setVertex(1, vertices, 4, "float2");
    c.setCulling("none");
    // 64 texels across 32 pixels: level 1 where a state filters by mip level, level 0 where not.
    const levels = [
      [0xffff0000, 0xff00ff00, 0xff0000ff],
      [0xffffff00, 0xff00ffff, 0xffff00ff],
    ];
    const textures = levels.map((colours) => {
      const texture = c.createTexture(64, 64);
      for (let level = 0; level < 7; level++) {
        texture.upload(
          new Uint32Array((64 >> level) ** 2).fill(colours[Math.min(level, 2)]),
          level,
        );
      }

      return texture;
    });
    const vertex = agal(false, [
      [0, 0x030f0000, 0xe4000000, 0, 0, 0], // mov op, va0
      [0, 0x040f0000, 0xe4000001, 0, 0, 0], // mov v0, va1
    ]);
    c.setConstants("fragment", 0, [0.5, 0.5, 0.5, 0.5, 0, 0, 1, 1], 2);
    const programs = () => [...live].filter((object) => object instanceof WebGLProgram).length;
    const draw = (label: string, left: string, right: string, linked: number) => {
      c.clear(0, 0, 0, 1);
      c.draw(indices, 0, 2);
      const pixels = c.read();
      const drawn = `${color(pixels, 8, 16, 32)} ${color(pixels, 24, 16, 32)}`;
      check(drawn === `${left} ${right}`, `${label}: drew ${drawn}, expected ${left} ${right}`);
      check(links === linked, `${label}: ${links} links, expected ${linked}`);
    };

    const two = c.createProgram();
    two.upload(vertex, branch(0));
    c.setProgram(two);
    c.setTexture(0, textures[0]);
    c.setTexture(1, textures[1]);
    draw("declared", "ffffff00", "ffff0000", 1);
    // After a draw and a read, which may make programs of the backend's own.
    const held = programs();
    c.setSampler(0, "clamp", "nearest", "mipnearest");
    draw("one state with mips", "ffffff00", "ff00ff00", 2);
    draw("the same state again", "ffffff00", "ff00ff00", 2);
    c.setSampler(1, "clamp", "linear", "mipnearest");
    draw("both states with mips", "ff00ffff", "ff00ff00", 3);
    c.setSampler(0, "clamp", "nearest", "mipnone");
    draw("a state without mips again", "ff00ffff", "ffff0000", 3);
    c.setProgram(two);
    draw("selected again", "ffffff00", "ffff0000", 3);
    check(programs() === held, "a program linked again kept the one it replaced");

    // Uploaded again it reads level 0 in its branches again, till a state says otherwise.
    two.upload(vertex, branch(0x10000000));
    draw("uploaded again", "ffffff00", "ffff0000", 4);
    c.setSampler(1, "clamp", "anisotropic4x", "mipnone");
    draw("an anisotropic state", "ffffff00", "ffff0000", 5);
    c.setSampler(0, "clamp", "linear", "miplinear");
    draw("mips beside it", "ffffff00", "ff00ff00", 6);

    // The same program uploaded again keeps reading those samplers so: one link, not one
    // at the upload and another at the draw that finds their states again.
    two.upload(vertex, branch(0x10000000));
    c.setSampler(0, "clamp", "linear", "miplinear");
    c.setSampler(1, "clamp", "anisotropic4x", "mipnone");
    draw("the same program uploaded again", "ffffff00", "ff00ff00", 7);
    c.setSampler(0, "clamp", "linear", "mipnone");
    draw("and without mips", "ffffff00", "ffff0000", 7);

    // Its constants are sent again to the program that replaces it.
    const one = c.createProgram();
    one.upload(vertex, branch(0, true));
    c.setProgram(one);
    c.setTexture(1, null);
    draw("one sampler", "ff0000ff", "ffff0000", 8);
    c.setSampler(0, "clamp", "nearest", "mipnearest");
    draw("one sampler with mips", "ff0000ff", "ff00ff00", 9);
    c.setConstants("fragment", 1, [0, 1, 1, 1], 1);
    draw("a constant after it", "ff00ffff", "ff00ff00", 9);

    // A program that declares mips, anisotropy or ignoresampler never reads level 0 alone.
    c.setTexture(1, textures[1]);
    for (const flags of [0x01000000, 0x02000000, 0x20000000, 0x00040000]) {
      const program = c.createProgram();
      program.upload(vertex, branch(flags));
      const linked = links;
      c.setSampler(0, "clamp", "nearest", "mipnone");
      c.setSampler(1, "clamp", "nearest", "mipnone");
      c.setProgram(program);
      c.setSampler(0, "clamp", "nearest", "mipnearest");
      c.setSampler(1, "clamp", "nearest", "mipnearest");
      draw(`flags ${flags.toString(16)} with mips`, "ff00ffff", "ff00ff00", linked);
      c.setSampler(0, "clamp", "nearest", "mipnone");
      c.setSampler(1, "clamp", "nearest", "mipnone");
      draw(`flags ${flags.toString(16)} without`, "ffffff00", "ffff0000", linked);
      program.dispose();
    }

    // One that does not link to read a sampler so is not compiled again at every draw: the
    // draw that asked fails, and those after it go on reading level 0.
    const failing = c.createProgram();
    failing.upload(vertex, branch(0));
    c.setProgram(failing);
    c.setSampler(0, "clamp", "nearest", "mipnearest");
    const status = gl.getProgramParameter.bind(gl);
    gl.getProgramParameter = (program, name) => name !== gl.LINK_STATUS && status(program, name);
    const tried = links + 1;
    let refused = false;
    try {
      c.draw(indices, 0, 2);
    } catch {
      refused = true;
    }
    gl.getProgramParameter = status;
    check(refused, "a program that did not link again drew all the same");
    draw("after a link that failed", "ffffff00", "ffff0000", tried);
    draw("and again", "ffffff00", "ffff0000", tried);
    failing.dispose();

    two.dispose();
    one.dispose();
    check(programs() === held - 1, "disposed programs kept GPU handles");
    check(gl.getError() === gl.NO_ERROR, "branch reads polluted GL state");

    return { passed: true };
  } finally {
    c.dispose();
    check(live.size === 0, "branch reads retained GPU handles");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
