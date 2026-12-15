# @swf2es/render

The renderer of [swf2es](https://github.com/swf2es/swf2es): what a frame
draws as typed arrays (shapes, bitmaps, text, filters, blend modes, masks),
the planner that turns it into commands, a WebGL 2 backend at
`@swf2es/render/webgl`, and a CPU backend for stage frames and BitmapData's draws at
`@swf2es/render/cpu`, over
[`@swf2es/native`](https://www.npmjs.com/package/@swf2es/native)'s raster
kernel. This backend draws shapes, bitmaps, gradients, perspective
meshes, projected 3D objects, embedded text, masks, blend layers and
filters. After `execute`, use
`takeFrame()` once to take the frame's premultiplied ARGB pixels.
Hosts using the player can call `cpuDrawer().render(player)` from
`@swf2es/player/cpu`. `new CpuBackend({ textureLimit })` limits the
target's width and height in samples, 32768 by default. A shared
view also respects the GPU's limit so both paths take the same
samples. The core uses no GPU and no DOM.
`@swf2es/render/ramps` is its gradient ramps alone, which the player
imports with itself. The player drives it
([`@swf2es/player`](https://www.npmjs.com/package/@swf2es/player),
`@swf2es/player/scene`); most pages want
[`@swf2es/web`](https://www.npmjs.com/package/@swf2es/web).

```sh
npm install @swf2es/render
```

[docs/renderer.md](https://github.com/swf2es/swf2es/blob/main/docs/renderer.md)
describes its design.

Apache-2.0 ([LICENSE](LICENSE)).
