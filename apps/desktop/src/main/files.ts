// A dialog grants an opaque capability, never a renderer-supplied path.
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import type {
  BrowserWindow,
  Dialog,
  IpcMain,
  IpcMainEvent,
  IpcMainInvokeEvent,
  WebContents,
} from "electron";
import { onPageEnd } from "./page-end.ts";

type Event = IpcMainEvent | IpcMainInvokeEvent;
type FileBridgeHost = {
  ipcMain: Pick<IpcMain, "handle" | "on">;
  dialog: Pick<Dialog, "showOpenDialog" | "showSaveDialog">;
};

export function bridgeFiles(
  trusted: (event: Event) => boolean,
  window: () => BrowserWindow | null,
  gesture: () => boolean,
  { ipcMain, dialog }: FileBridgeHost,
): () => void {
  const grants = new Map<number, { path: string; write: boolean }>();
  let next = 1;
  let dialogOpen = false;
  let generation = 0;
  const revoke = () => {
    generation++;
    grants.clear();
  };
  const watched = new WeakSet<WebContents>();
  const watch = (owner: BrowserWindow) => {
    const contents = owner.webContents;
    if (watched.has(contents)) {
      return;
    }

    watched.add(contents);
    onPageEnd(contents, revoke);
  };
  ipcMain.on("files:release", (event, id: unknown) => {
    if (trusted(event) && typeof id === "number") {
      grants.delete(id);
    }
  });
  const check = (event: Event, id: unknown, write: boolean): string => {
    const grant = typeof id === "number" ? grants.get(id) : undefined;
    if (!trusted(event) || !grant || grant.write !== write) {
      throw new Error("invalid file capability");
    }
    return grant.path;
  };
  ipcMain.handle("files:read", (event, id: unknown) => readFile(check(event, id, false)));
  ipcMain.handle("files:write", async (event, id: unknown, bytes: unknown) => {
    const path = check(event, id, true);
    if (!(bytes instanceof Uint8Array)) {
      throw new Error("invalid file bytes");
    }
    grants.delete(id as number);
    await writeFile(path, bytes);
  });
  ipcMain.handle("files:browse", async (event, filters: unknown, multiple: unknown) => {
    const owner = window();
    if (!trusted(event) || !owner || dialogOpen || !gesture()) {
      return [];
    }

    watch(owner);
    const opened = generation;
    const current = () => trusted(event) && owner === window() && generation === opened;
    dialogOpen = true;
    try {
      const result = await dialog.showOpenDialog(owner, {
        properties: multiple === true ? ["openFile", "multiSelections"] : ["openFile"],
        filters: Array.isArray(filters)
          ? filters.slice(0, 100).flatMap((filter) => {
              if (
                typeof filter?.description !== "string" ||
                typeof filter?.extension !== "string"
              ) {
                return [];
              }
              const extensions = filter.extension
                .split(";")
                .map((ext: string) => ext.trim().replace(/^\*\./, ""))
                .filter((ext: string) => /^[\w-]+$/.test(ext));
              return extensions.length ? [{ name: filter.description, extensions }] : [];
            })
          : [],
      });
      if (result.canceled || !current()) {
        return [];
      }

      const selected = await Promise.all(
        result.filePaths.map(async (path) => ({ path, info: await stat(path) })),
      );
      if (!current()) {
        return [];
      }

      return selected.map(({ path, info }) => {
        const id = next++;
        grants.set(id, { path, write: false });
        return {
          id,
          name: basename(path),
          size: info.size,
          modificationDate: info.mtimeMs,
          creationDate: info.birthtimeMs,
        };
      });
    } finally {
      dialogOpen = false;
    }
  });
  ipcMain.handle("files:save", async (event, name: unknown) => {
    const owner = window();
    if (!trusted(event) || !owner || typeof name !== "string" || dialogOpen || !gesture()) {
      return null;
    }

    watch(owner);
    const opened = generation;
    const current = () => trusted(event) && owner === window() && generation === opened;
    dialogOpen = true;
    try {
      const result = await dialog.showSaveDialog(owner, { defaultPath: basename(name) });
      if (result.canceled || !result.filePath || !current()) {
        return null;
      }

      const id = next++;
      grants.set(id, { path: result.filePath, write: true });
      return { id, name: basename(result.filePath) };
    } finally {
      dialogOpen = false;
    }
  });

  return revoke;
}
