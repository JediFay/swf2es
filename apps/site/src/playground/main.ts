import { scriptEditor } from "./editor.js";
import { hero, saucer, starter } from "./samples.js";
import { sandbox } from "./sandbox.js";

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const app = byId("playground");
const base = app.dataset.base as string;
const file = byId<HTMLInputElement>("swf-file");
const selection = byId<HTMLSelectElement>("sample");
const run = byId<HTMLButtonElement>("run-script");
const reset = byId<HTMLButtonElement>("reset-script");
const stage = byId("preview");
const vm = byId("vm");
const output = byId("output");
const status = byId("status");
const editor = scriptEditor(byId("editor"), `${base}app/`, () => void execute());

let close: (() => void) | undefined;
let current: Blob | undefined;
let original = "";
let localVersion: number | undefined;
let generation = 0;
let flush = 0;
const pending: HTMLElement[] = [];

async function getBlob(path: string): Promise<Blob> {
  const response = await fetch(base + path);
  if (!response.ok) {
    throw new Error(`Could not load ${path}.`);
  }

  return response.blob();
}

function log(text: string, error = false): void {
  const line = document.createElement("div");
  line.textContent = text;
  if (error) {
    line.className = "error";
  }

  if (pending.length === 100) {
    pending.shift();
  }

  pending.push(line);
  if (!flush) {
    flush = requestAnimationFrame(() => {
      flush = 0;
      output.append(...pending);
      pending.length = 0;

      while (output.childElementCount > 100) {
        output.firstChild?.remove();
      }

      output.scrollTop = output.scrollHeight;
    });
  }
}

function fail(error: unknown): void {
  status.textContent = "Error";
  log(String(error), true);
}

function busy(value: boolean): void {
  run.disabled = value || !current;
  reset.disabled = value || !current || !original;
}

function clearLog(): void {
  pending.length = 0;
  output.replaceChildren();
}

function clear(): void {
  close?.();
  close = undefined;
  clearLog();
}

let codegen: Promise<Blob> | undefined;

async function preview(id: number, swf: Blob, script?: string): Promise<void> {
  codegen ??= getBlob("player/codegen.wasm").catch((error) => {
    codegen = undefined;
    throw error;
  });
  const data = { swf, codegen: await codegen, script };
  if (id !== generation) {
    return;
  }

  close = sandbox(stage, base, data, {
    log,
    failed(message) {
      busy(false);
      fail(message);
    },
    loaded(machine) {
      vm.textContent = machine.toUpperCase();
      // The first successful load can be a retry. Preserve edits made
      // while the player was starting or before the user tried again.
      if (localVersion !== undefined) {
        editor.types(machine === "avm1");
        original = starter(machine === "avm1");
        if (localVersion === editor.model.getVersionId()) {
          editor.model.setValue(original);
        }

        localVersion = undefined;
        if (script === undefined) {
          log("Movie loaded. Press Run to try the script.");
        }
      }

      status.textContent = "Running";
      busy(false);
    },
  });
}

async function execute(): Promise<void> {
  if (run.disabled || !current) {
    return;
  }

  const id = ++generation;
  const version = editor.model.getVersionId();
  busy(true);
  status.textContent = "Compiling…";
  clear();
  try {
    const code = localVersion === version ? undefined : await editor.compile();
    if (id !== generation) {
      return;
    }

    if (version !== editor.model.getVersionId()) {
      throw new Error("Script changed while compiling. Press Run again.");
    }

    status.textContent = "Loading…";
    await preview(id, current, code);
  } catch (error) {
    if (id === generation) {
      busy(false);
      fail(error);
    }
  }
}

async function openMovie(local?: File): Promise<void> {
  const id = ++generation;
  clear();
  busy(true);
  current = undefined;
  vm.textContent = "";
  status.textContent = "Loading…";
  const as2 = selection.value === "saucer";
  const name = as2 ? "saucer.swf" : "hero.swf";
  byId("filename").textContent = local?.name ?? name;
  const sample = as2 ? saucer : hero;
  original = local ? "" : sample;
  editor.model.setValue(original);
  const version = editor.model.getVersionId();
  localVersion = local ? version : undefined;
  try {
    if (local) {
      selection.value = "local";
      current = local;
      await preview(id, local);
      return;
    }

    editor.types(as2);
    const swf = await getBlob(`demos/${name}`);
    if (id === generation) {
      current = swf;
      busy(false);
      if (version === editor.model.getVersionId()) {
        await execute();
      } else {
        status.textContent = "Ready";
      }
    }
  } catch (error) {
    if (id === generation) {
      busy(false);
      fail(error);
    }
  }
}

file.addEventListener("change", () => {
  if (file.files?.[0]) {
    void openMovie(file.files[0]);
    file.value = "";
  }
});
selection.addEventListener("change", () => void openMovie());
run.addEventListener("click", () => void execute());
reset.addEventListener("click", () => {
  editor.model.setValue(original);
  void execute();
});
byId("clear-output").addEventListener("click", clearLog);

for (const type of ["dragenter", "dragover"] as const) {
  window.addEventListener(
    type,
    (event) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        app.classList.add("dragging");
      }
    },
    true,
  );
}

window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) {
    app.classList.remove("dragging");
  }
});
window.addEventListener(
  "drop",
  (event) => {
    app.classList.remove("dragging");
    const dropped = event.dataTransfer?.files[0];
    if (dropped) {
      event.preventDefault();
      event.stopPropagation();
      void openMovie(dropped);
    }
  },
  true,
);

void openMovie();
