// Runs only in the sandbox. Each Run gets a fresh frame, so the previous
// movie, its JS callbacks and any changes to globals all go away together.
import { configure, type Swf2esPlayerElement, scripting } from "@swf2es/web";

export interface Preview {
  swf: Blob;
  codegen: Blob;
  script?: string;
}

export type Output =
  | { kind: "starting" }
  | { kind: "failed"; text: string }
  | { kind: "ready"; vm: "avm1" | "avm2" }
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

async function start({ swf, codegen, script }: Preview, port: MessagePort): Promise<void> {
  const post: (message: Output) => void = port.postMessage.bind(port);
  post({ kind: "starting" });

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
    const movie = avm1 ? scripting(element, "avm1") : scripting(element);
    post({ kind: "ready", vm: avm1 ? "avm1" : "avm2" });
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
