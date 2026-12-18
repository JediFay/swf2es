import type { Control, Definitions, Output, Preview } from "./preview.js";

interface Listener {
  loaded(vm: "avm1" | "avm2", definitions?: Definitions): void;
  failed(message: string): void;
  log(message: string, error: boolean): void;
}

/** A run's frame: closed with it, and told of what changes as it runs. */
export interface Sandbox {
  close(): void;
  control(message: Control): void;
}

/** One opaque origin and private channel per run. Neither the file name
 * nor the editor text is interpolated into the frame's document. */
export function sandbox(
  stage: HTMLElement,
  base: string,
  preview: Preview,
  listener: Listener,
): Sandbox {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.title = "SWF preview";
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  frame.srcdoc = `<!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none';
      script-src 'nonce-${nonce}' 'unsafe-eval'; style-src 'unsafe-inline';
      connect-src blob:; img-src blob: data:; media-src blob: data:;
      base-uri 'none'; form-action 'none'">
    <body style="margin:0;overflow:hidden;background:#080a10">
    <script nonce="${nonce}" src="${base}app/preview.js"></script>`;
  const { port1, port2 } = new MessageChannel();
  let active = true;
  let ready = false;
  function close(): void {
    active = false;
    clearTimeout(boot);
    port1.close();
    frame.remove();
  }

  // A frame fires load even if its script failed to download. Time out
  // only the bootstrap, before the player starts parsing the SWF.
  const boot = window.setTimeout(() => {
    close();
    listener.failed("The preview could not start. Press Run to retry.");
  }, 20000);

  port1.onmessage = ({ data }: MessageEvent<Output>) => {
    if (!active || !data || typeof data !== "object") {
      return;
    }

    switch (data.kind) {
      case "starting":
        clearTimeout(boot);
        break;
      case "ready":
        if (!ready && (data.vm === "avm1" || data.vm === "avm2")) {
          ready = true;
          const d = data.definitions;
          if (
            preview.declarations &&
            data.vm === "avm2" &&
            d &&
            typeof d.root === "string" &&
            Array.isArray(d.abcs) &&
            d.abcs.every((bytes) => bytes instanceof Uint8Array)
          ) {
            listener.loaded(data.vm, d);
          } else {
            listener.loaded(data.vm);
          }
        }
        break;
      case "failed":
      case "log":
      case "error":
        if (typeof data.text !== "string" || data.text.length > 2000) {
          return;
        }

        if (data.kind === "failed") {
          listener.failed(data.text);
        } else {
          listener.log(data.text, data.kind === "error");
        }
        break;
    }
  };
  frame.addEventListener(
    "load",
    () => {
      if (active) {
        frame.contentWindow?.postMessage(preview, "*", [port2]);
      }
    },
    { once: true },
  );
  stage.replaceChildren(frame);

  return {
    close,
    // Queued on the channel till the frame takes its end, so none is lost as it starts.
    control: (message) => {
      if (active) {
        port1.postMessage(message);
      }
    },
  };
}
