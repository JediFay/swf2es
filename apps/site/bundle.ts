// The player page's script, src/main.ts as tsc wrote it in dist/js/, bundled by Rspack into
// app/: one module, main.js, and Stage3D's backend as a chunk of its own, app/stage3d.js,
// which loads only once Stage3D is ticked. @swf2es/web is not in it: the page imports it from
// the browser build (packages/swf2es/dist/), which build.ts copies to player/, so the site
// plays what a CDN serves, in a few files rather than every module of every package.
import { type Compiler, rspack, type Stats } from "@rspack/core";

/** Bundle dist/js/main.js into `out`; `player` is the browser build's swf2es.js, by its URL path. */
export async function bundleApp(here: string, out: string, player: string): Promise<void> {
  const compiler = rspack({
    mode: "production",
    context: here,
    entry: { main: { import: "./dist/js/main.js", library: { type: "module" } } },
    target: ["web", "es2022"],
    output: {
      path: out,
      module: true,
      chunkFormat: "module",
      chunkLoading: "import",
      filename: "[name].js",
      chunkFilename: "[name].js",
      publicPath: "auto",
    },
    externalsType: "module",
    externals: { "@swf2es/web": player },
    module: {
      // import.meta.url the module's at run time, from which new URL finds the site's root.
      parser: { javascript: { importMeta: false, url: false } },
    },
    optimization: {
      // A chunk by the name its import gives it (webpackChunkName), as tests/site look for it.
      chunkIds: "named",
    },
    devtool: false,
    performance: { hints: false },
  });

  await run(compiler);
}

/** Separate entries so neither Play nor the published player ships an editor. */
export async function bundlePlayground(
  here: string,
  out: string,
  libraries: { filePath: string; content: string }[],
): Promise<void> {
  await run(
    rspack({
      mode: "production",
      context: here,
      entry: {
        playground: "./dist/js/playground/main.js",
        "movie-types.worker": "./movie-types.ts",
        "ts.worker": "monaco-editor/languages/features/typescript/ts.worker.js",
        "editor.worker": "monaco-editor/editor/editor.worker.js",
      },
      target: ["web", "es2022"],
      output: { path: out, filename: "[name].js", chunkFilename: "[contenthash].js" },
      plugins: [new rspack.DefinePlugin({ SCRIPTING_TYPES: JSON.stringify(libraries) })],
      experiments: { css: true },
      module: {
        // The entries above and MonacoEnvironment.getWorker handle both.
        // Bundling Monaco's fallback new Worker() too duplicates TypeScript.
        parser: { javascript: { worker: false, url: false } },
        rules: [
          // The declaration worker uses the CLI's generator directly.
          {
            test: /\.ts$/,
            loader: "builtin:swc-loader",
            options: { jsc: { parser: { syntax: "typescript" }, target: "es2022" } },
          },
          { test: /\.css$/, type: "css" },
          { test: /\.ttf$/, type: "asset/resource" },
        ],
      },
      devtool: false,
      performance: { hints: false },
    }),
  );

  // The sandbox has an opaque origin. Give it a single classic script so it
  // needs neither module requests across origins nor access to the site.
  await run(
    rspack({
      mode: "production",
      context: here,
      entry: { preview: "./dist/js/playground/preview.js" },
      target: ["web", "es2022"],
      output: { path: out, filename: "[name].js", publicPath: "" },
      plugins: [
        new rspack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
        new rspack.IgnorePlugin({ resourceRegExp: /thread\/player-hosts\/web-worker\.js$/ }),
      ],
      devtool: false,
      performance: { hints: false },
    }),
  );
}

async function run(compiler: Compiler): Promise<void> {
  const stats = await new Promise<Stats>((done, fail) =>
    compiler.run((error, result) => (error || !result ? fail(error) : done(result))),
  );
  await new Promise((done) => compiler.close(done));

  if (stats.hasErrors()) {
    throw new Error(stats.toString({ colors: false, all: false, errors: true }));
  }
}
