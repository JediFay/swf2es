// The application menu, built again as what plays and the settings change.
import { app, Menu, type MenuItemConstructorOptions, nativeTheme } from "electron";
import { capturing, stopCapture } from "./capture.ts";
import { chooseLibrary, refuse, resetLibrary, showOpenDialog, showUrlDialog } from "./dialogs.ts";
import { closeMovie, current, openEntry, reloadMovie } from "./open.ts";
import { httpCache, settings, window } from "./state.ts";
import {
  bitmapResolutionChosen,
  bitmapResolutionOverride,
  interpolate,
  network,
  setInterpolation,
} from "./switches.ts";
import { type Theme, themeMenu } from "./theme.ts";

/** View › Theme's choice: the look from now on, over --theme's, and kept for the next run. */
function chooseTheme(theme: Theme): void {
  nativeTheme.themeSource = theme;
  if (!settings.setTheme(theme)) {
    refuse("The settings could not be saved.", "The theme holds until you quit.");
  }
}

export function buildMenu(): void {
  const recent = settings.settings.recent;
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "&File",
      submenu: [
        { label: "&Open…", accelerator: "CmdOrCtrl+O", click: () => void showOpenDialog() },
        { label: "Open &URL…", accelerator: "CmdOrCtrl+L", click: showUrlDialog },
        {
          label: "Open &Recent",
          submenu: [
            ...recent.map((entry) => ({ label: entry, click: () => void openEntry(entry) })),
            ...(recent.length > 0 ? [{ type: "separator" as const }] : []),
            {
              label: "Clear Recent",
              enabled: recent.length > 0,
              click: () => {
                settings.clearRecent();
                app.clearRecentDocuments();
                buildMenu();
              },
            },
          ],
        },
        {
          id: "close-movie",
          label: "&Close Movie",
          accelerator: "CmdOrCtrl+W",
          enabled: !!current,
          click: closeMovie,
        },
        { type: "separator" },
        { label: "Choose playerglobal.abc…", click: () => void chooseLibrary("playerglobal") },
        {
          label: "Use the App's playerglobal",
          enabled: !!settings.settings.playerglobal,
          click: () => resetLibrary("playerglobal"),
        },
        { type: "separator" },
        {
          id: "http-cache",
          label: "HTTP Cache",
          type: "checkbox",
          // Off for the run under --no-http-cache, which opened none.
          enabled: !!httpCache,
          checked: !!httpCache && settings.httpCache,
          click: (item) => {
            if (!settings.setHttpCache(item.checked)) {
              refuse(
                "The settings could not be saved.",
                "The HTTP cache choice holds until you quit.",
              );
            }

            network.cache = item.checked ? httpCache : null;
          },
        },
        {
          id: "clear-http-cache",
          label: "Clear HTTP Cache",
          enabled: !!httpCache,
          click: () => {
            void httpCache?.clear().catch((error) => {
              refuse("The HTTP cache could not be cleared.", String(error));
            });
          },
        },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "&View",
      submenu: [
        {
          id: "reload-movie",
          label: "&Reload Movie",
          accelerator: "CmdOrCtrl+R",
          enabled: !!current,
          click: () => void reloadMovie(),
        },
        {
          id: "stop-capture",
          label: "Stop Camera and Microphone",
          enabled: capturing(),
          click: stopCapture,
        },
        { role: "togglefullscreen", accelerator: "F11" },
        themeMenu(nativeTheme.themeSource, chooseTheme),
        { type: "separator" },
        {
          id: "stage3d",
          label: "Stage3D",
          type: "checkbox",
          checked: settings.stage3D,
          click: (item) => {
            if (!settings.setStage3D(item.checked)) {
              refuse(
                "The settings could not be saved.",
                "The Stage3D choice holds until you quit.",
              );
            }

            window?.webContents.reload();
          },
        },
        {
          id: "sharp-bitmaps",
          label: "Sharp &Bitmaps",
          type: "checkbox",
          checked: (bitmapResolutionOverride ?? settings.bitmapResolution) === "display",
          click: (item) => {
            bitmapResolutionChosen();
            if (!settings.setSharpBitmaps(item.checked)) {
              refuse(
                "The settings could not be saved.",
                "The Sharp Bitmaps choice holds until you quit.",
              );
            }

            window?.webContents.reload();
          },
        },
        {
          id: "interpolate",
          label: "Smooth Animation (2×)",
          toolTip:
            "Generates intermediate frames for smoother motion without changing the original playback speed. Frame-by-frame artwork remains unchanged.",
          type: "checkbox",
          checked: interpolate,
          click: (item) => {
            setInterpolation(item.checked);
            window?.webContents.send("desktop:interpolate", item.checked);
          },
        },
        {
          id: "fit-movie",
          label: "Fit Fixed-Size Movie to Window",
          type: "checkbox",
          enabled: !current?.movie.air,
          checked: !current?.movie.air && settings.fitMovie,
          click: (item) => {
            if (!settings.setFitMovie(item.checked)) {
              refuse(
                "The settings could not be saved.",
                "The movie fit choice holds until you quit.",
              );
            }

            window?.webContents.send("desktop:fit-movie", item.checked);
          },
        },
        { type: "separator" },
        { role: "toggleDevTools" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
