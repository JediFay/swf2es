// Runs only in the sandbox. Each Run gets a fresh frame, so the previous
// movie, its JS callbacks and any changes to globals all go away together.
import { readDoAbc, tags } from "@swf2es/format";
import { configure, type Swf2esPlayerElement, scripting } from "@swf2es/web";
import { type RenderChoices, renderConfiguration } from "../render-switches.js";

export interface Preview {
  swf: Blob;
  codegen: Blob;
  declarations: boolean;
  script?: string;
  /** The page's switches as the run starts. */
  choices: RenderChoices;
}

/** What the page tells a running preview: Smooth Animation turned, which takes effect at once. */
export interface Control {
  interpolate: boolean;
}

export interface Definitions {
  abcs: Uint8Array[];
  root: string;
}

export type Output =
  | { kind: "starting" }
  | { kind: "failed"; text: string }
  | { kind: "ready"; vm: "avm1" | "avm2"; definitions?: Definitions }
  | { kind: "log" | "error"; text: string };

function format(value: unknown): string {
  if (typeof value === "object" && value !== null && !(value instanceof Error)) {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      // A circular object can still have a useful toString.
    }
  }

  return String(value);
}

async function start(
  { swf, codegen, script, declarations, choices }: Preview,
  port: MessagePort,
): Promise<void> {
  const post: (message: Output) => void = port.postMessage.bind(port);
  post({ kind: "starting" });
  port.onmessage = ({ data }: MessageEvent<Control>) => {
    if (typeof data?.interpolate === "boolean") {
      configure({ interpolate: data.interpolate });
    }
  };

  // A trace in a tight loop should not queue a message per call forever.
  let lines = 0;
  setInterval(() => {
    lines = 0;
  }, 1000);

  for (const kind of ["log", "warn", "error"] as const) {
    console[kind] = (...values: unknown[]) => {
      if (++lines <= 100) {
        post({
          kind: kind === "error" ? "error" : "log",
          text: values.map(format).join(" ").slice(0, 2000),
        });
      } else if (lines === 101) {
        post({ kind: "log", text: "More output suppressed…" });
      }
    };
  }

  window.addEventListener("error", (event) => console.error(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => console.error(event.reason));

  try {
    configure({
      codegen: URL.createObjectURL(codegen),
      cache: false,
      workers: false,
      allowCapture: false,
      autoAirWebSockets: false,
      // Stage3D's backend is in this one script, as the sandbox loads no other.
      ...renderConfiguration(choices),
    });
    const element = document.createElement("swf2es-player") as Swf2esPlayerElement;
    element.setAttribute("preloadas3", "true");
    element.setAttribute("preloadavm1", "true");
    element.setAttribute("allownetworking", "none");
    element.setAttribute("allowscriptaccess", "never");
    element.style.cssText = "display:block;width:100vw;height:100vh";
    document.body.append(element);
    await element.load(await swf.arrayBuffer());
    const avm1 = element.player?.avm1;
    const as3 = avm1 ? null : scripting(element);
    const movie = as3 ?? scripting(element, "avm1");
    const ready: Output = { kind: "ready", vm: avm1 ? "avm1" : "avm2" };
    if (declarations && as3 && element.player) {
      try {
        // Transfer just the linked ABCs. The player still owns the SWF.
        const { bytes, tags: records } = element.player.swf;
        const abcs = records
          .filter((tag) => tag.code === tags.DoABC || tag.code === tags.DoABC2)
          .map((tag) => readDoAbc(bytes, tag).abc.slice());
        ready.definitions = { abcs, root: as3.describe(as3.root).name };
      } catch {
        console.warn("Could not read the movie's classes. Using the general scripting types.");
      }
    }

    port.postMessage(ready, ready.definitions?.abcs.map((abc) => abc.buffer) ?? []);
    if (script !== undefined) {
      // Only code emitted for an explicit Run or an unedited bundled sample.
      new Function("movie", script)(movie);
    }
  } catch (reason) {
    post({ kind: "failed", text: String(reason).slice(0, 2000) });
  }
}

window.addEventListener("message", function init(event: MessageEvent<Preview>) {
  if (event.source === parent && event.ports[0]) {
    window.removeEventListener("message", init);
    void start(event.data, event.ports[0]);
  }
});
document.querySelector("meta[http-equiv]")?.remove();
document.currentScript?.remove();
