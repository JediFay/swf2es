// The site's pages, built by build.ts after it stages the player's files in
// dist/public/. Starlight frames them all: the home page, the player, the
// guide (docs/guide.md, by astro/content.config.ts), the compatibility page
// and the licences. Every page has the site's header (astro/components/);
// the home page's hero, sections and footer are its own (astro/components/home/).
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { benchmarks } from "./benchmarks.ts";
import { compatibility } from "./compatibility.ts";
import {
  AS3PB,
  AVMPLUS,
  as3pbCommit,
  avmplus,
  BASE,
  blob,
  build,
  mplFiles,
  ORIGIN,
  REPOSITORY,
  root,
  ruffleFiles,
  version,
} from "./facts.ts";
import { readGuide, rewriteLinks, topHeading } from "./guide.ts";

/** A module the pages import as `id`, which exports `value` as JSON made at build time. */
function virtual(id: string, value: unknown) {
  const source = `export default ${JSON.stringify(value)};`;
  return {
    name: id.replace(/^virtual:/, ""),
    resolveId: (name: string) => (name === id ? `\0${id}` : undefined),
    load: (name: string) => (name === `\0${id}` ? source : undefined),
  };
}

const guidePages = readGuide(root, BASE, blob);

/**
 * What the pages show of the build, and the base they link under, as the
 * module virtual:swf2es/facts (read through astro/site.ts): the
 * pages are bundled, where facts.ts would no longer find the repository by
 * its own URL.
 */
const facts = virtual("virtual:swf2es/facts", {
  base: BASE,
  guide: guidePages[0].id,
  build,
  blob,
  version,
  repository: REPOSITORY,
  avmplusSource: avmplus ? `${AVMPLUS}/tree/${avmplus}` : AVMPLUS,
  avmplusCommit: avmplus ? avmplus.slice(0, 12) : "its default branch",
  as3pbSource: as3pbCommit ? `${AS3PB}/tree/${as3pbCommit}` : AS3PB,
  mpl: mplFiles(),
  ruffle: ruffleFiles(),
});
/** The compatibility page's figures (compatibility.ts), worked out from the repository's baselines. */
const scores = virtual("virtual:swf2es/compatibility", compatibility(root));
/** The home page's figures against Flash Player (benchmarks.ts), from docs/benchmarks.md. */
const races = virtual("virtual:swf2es/benchmarks", benchmarks(root));

/** The site's address, from SITE_ORIGIN and SITE_BASE (facts.ts). */
const SITE = new URL(BASE, ORIGIN).href;
/**
 * The guide for llms.txt and llms-full.txt (astro/pages/llms*.txt.ts), as virtual:swf2es/guide:
 * its pages with their links made whole, as a file read away from the site needs them.
 */
const llms = virtual("virtual:swf2es/guide", {
  site: SITE,
  pages: readGuide(root, SITE, blob).map(({ id, title, summary, body }) => ({
    id,
    title,
    summary,
    // Its links whole, to a heading of the same page too, and its headings under its title:
    // # the page's, ## its sections', as one file of pages has them.
    body: topHeading(
      rewriteLinks(body, (to) => (to.startsWith("#") ? `${SITE}${id}/${to}` : to)),
      2,
    ),
  })),
});

export default defineConfig({
  site: ORIGIN,
  base: BASE,
  srcDir: "./astro",
  publicDir: "./dist/public",
  outDir: "./dist/site",
  vite: { plugins: [facts, scores, races, llms] },
  // Compressed, a line's break before a link was dropped with the space it stood for.
  compressHTML: false,
  // The guide starts at its first section, unless it has none: docs/ is then its only page.
  redirects: guidePages[0].id === "docs" ? {} : { "/docs": `${BASE}${guidePages[0].id}/` },
  integrations: [
    starlight({
      title: "swf2es",
      description:
        "Play SWF files in the browser: swf2es compiles their ActionScript to JavaScript.",
      logo: { src: "./static/icon.svg" },
      favicon: "/icon.svg",
      head: [
        { tag: "link", attrs: { rel: "icon", href: `${BASE}favicon.ico`, sizes: "48x48" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: `${BASE}apple-touch-icon.png` } },
      ],
      social: [{ icon: "github", label: "GitHub", href: REPOSITORY }],
      // Set in Inter and JetBrains Mono, which the site serves itself (their licences are on the licences page).
      customCss: [
        "@fontsource-variable/inter",
        "@fontsource-variable/jetbrains-mono",
        "./astro/styles/site.css",
      ],
      // astro/pages/404.astro, which needs no entry in the docs collection.
      disable404Route: true,
      // The site's header everywhere. The rest change only the page with a hero, the home
      // page, which takes the whole width for its own sections and footer.
      components: {
        Header: "./astro/components/Header.astro",
        Sidebar: "./astro/components/Sidebar.astro",
        PageTitle: "./astro/components/PageTitle.astro",
        Hero: "./astro/components/home/Hero.astro",
        ContentPanel: "./astro/components/ContentPanel.astro",
        MarkdownContent: "./astro/components/MarkdownContent.astro",
        Footer: "./astro/components/Footer.astro",
      },
      sidebar: [
        { slug: "docs/overview", label: "Overview" },
        { slug: "docs/install", label: "Install" },
        {
          label: "Browser player",
          items: [
            { slug: "docs/from-a-cdn", label: "From a CDN" },
            { slug: "docs/embed-a-swf-in-a-page", label: "Embed a SWF" },
            { slug: "docs/the-element-and-its-options", label: "Player options" },
            {
              slug: "docs/replace-the-flash-tags-on-an-existing-page",
              label: "Replace Flash embeds",
            },
            { slug: "docs/play-an-air-application-in-a-page", label: "AIR in the browser" },
          ],
        },
        {
          label: "Integration",
          items: [
            { slug: "docs/scripting-a-movie", label: "Scripting a movie" },
            { slug: "docs/externalinterface", label: "ExternalInterface" },
            { slug: "docs/sockets-and-files", label: "Sockets and files" },
            { slug: "docs/workers", label: "Workers" },
            { slug: "docs/webassembly-and-csp", label: "Security and CSP" },
          ],
        },
        {
          label: "Desktop player",
          items: [
            { slug: "docs/play-a-swf-on-the-desktop", label: "Getting started" },
            { slug: "docs/desktop-playback-and-settings", label: "Playback and settings" },
            { slug: "docs/desktop-command-line-options", label: "Command line options" },
            {
              slug: "docs/desktop-networking-and-permissions",
              label: "Networking and permissions",
            },
            { slug: "docs/desktop-troubleshooting", label: "Troubleshooting" },
          ],
        },
        {
          label: "Tools",
          items: [
            { slug: "docs/compile-ahead-of-time", label: "Compile ahead of time" },
            { slug: "docs/run-a-swf-headless-in-node", label: "Headless Node" },
            { slug: "docs/declarations-of-a-swfs-classes", label: "TypeScript declarations" },
          ],
        },
        {
          label: "Reference",
          items: [
            { slug: "docs/libraries", label: "ActionScript libraries" },
            { label: "Compatibility", link: "/compatibility/" },
            { label: "Architecture", link: `${REPOSITORY}/blob/main/docs/architecture.md` },
            { label: "Licences", link: "/notices/" },
          ],
        },
      ],
    }),
  ],
});
