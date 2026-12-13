// Socket's TCP and SecureSocket's TLS connections, made here for the page, which has
// no network of its own beyond fetch, and carried over IPC. Each page's
// connections (connections.ts) close as it navigates, reloads or goes, or
// its process does (page-end.ts), and their events go to it gathered, a
// message a millisecond at most (relay.ts).

import { validCertificate } from "@swf2es/player-hosts/node";
import type { IpcMain, IpcMainEvent, WebContents } from "electron";
import type { SocketEvent } from "../shared/api.js";
import {
  type ConnectionOptions,
  Connections,
  secureOptions,
  validEndpoint,
} from "./connections.ts";
import { POLICY_IGNORED, socketDataLine, socketLine } from "./netlog.ts";
import { onPageEnd } from "./page-end.ts";
import { Relay } from "./relay.ts";

const dataEvent = (bytes: Uint8Array): SocketEvent => ({ type: "data", bytes });

/**
 * Carry socket messages from pages that `trusted` accepts, each connection
 * made only as `permit` allows it, to the address it gives where it gives
 * one; null refuses it. `log`, where given, is told each connection asked
 * for, opened, refused, failed and closed (--log-network), and with
 * `data` what each sends and receives too (--log-sockets). With
 * `options.proxy`, each goes through that proxy (--proxy).
 */
export function bridgeSockets(
  trusted: (event: IpcMainEvent) => boolean,
  permit: (
    host: string,
    port: number,
  ) => Promise<{ address?: string; policyIgnored?: boolean } | null>,
  ipcMain: Pick<IpcMain, "on">,
  log: ((line: string) => void) | null = null,
  data = false,
  options: ConnectionOptions = {},
): () => void {
  const pages = new Map<WebContents, { connections: Connections; relay: Relay<SocketEvent> }>();

  const connectionsOf = (contents: WebContents): Connections => {
    const known = pages.get(contents);
    if (known) {
      return known.connections;
    }

    const relay = new Relay<SocketEvent>((batch) => {
      // Never to a page whose process is gone, which its frame shows before render-process-gone
      // comes: Electron would say so for each batch.
      if (!contents.isDestroyed() && !contents.isCrashed()) {
        contents.send("socket:events", batch);
      }
    });
    const connections = new Connections((id, event) => {
      if (log && event.type !== "data") {
        log(socketLine(id, event.type === "error" ? `error: ${event.message}` : event.type));
      } else if (log && data && event.type === "data") {
        log(socketDataLine(id, false, event.bytes));
      }

      if (event.type === "data") {
        relay.bytes(id, event.bytes, dataEvent);
      } else {
        relay.push(id, event);
      }
    }, options);
    pages.set(contents, { connections, relay });
    // A crashed page's too: its server would otherwise keep talking to no one, for hours.
    onPageEnd(contents, (how) => {
      connections.closeAll();
      relay.drop();
      if (how === "destroyed") {
        pages.delete(contents);
      }
    });
    return connections;
  };

  ipcMain.on(
    "socket:connect",
    (event, id: unknown, host: unknown, port: unknown, asked: unknown, tls: unknown) => {
      if (!trusted(event) || typeof id !== "number") {
        return;
      }

      // At once unless the SWF set tcpNoDelay to false (connections.ts).
      const noDelay = asked !== false;
      const connections = connectionsOf(event.sender);
      if (!validEndpoint(host, port)) {
        connections.refuse(id);
        return;
      }

      const secure = tls === undefined ? undefined : secureOptions(tls);
      if (secure === null) {
        connections.refuse(id);
        return;
      }

      const reserved = connections.reserve(id);
      if (!reserved) {
        return;
      }

      const generation = connections.generation;
      void permit(host, port as number)
        .catch(() => null)
        .then((allowed) => {
          // The page that asked may have gone while the user was asked.
          if (connections.generation !== generation || !reserved()) {
            return;
          }

          const via = allowed && options.proxy ? " via proxy" : "";
          const ignored = allowed?.policyIgnored ? ` ${POLICY_IGNORED}` : "";
          log?.(
            socketLine(
              id,
              `${allowed ? "connecting to" : "refused"} ${host}:${port}${ignored}${via}`,
            ),
          );
          if (allowed) {
            connections.connect(id, host, port, allowed.address, noDelay, secure);
          } else {
            connections.refuse(id);
          }
        });
    },
  );

  ipcMain.on("socket:is-certificate", (event, bytes: unknown) => {
    event.returnValue = trusted(event) && bytes instanceof Uint8Array && validCertificate(bytes);
  });

  ipcMain.on("socket:certificate", (event, id: unknown, accepted: unknown) => {
    if (trusted(event) && typeof id === "number") {
      pages.get(event.sender)?.connections.certificate(id, accepted === true);
    }
  });

  ipcMain.on("socket:send", (event, id: unknown, bytes: unknown) => {
    if (trusted(event) && typeof id === "number" && bytes instanceof Uint8Array) {
      if (log && data) {
        log(socketDataLine(id, true, bytes));
      }

      pages.get(event.sender)?.connections.send(id, bytes);
    }
  });

  ipcMain.on("socket:close", (event, id: unknown) => {
    if (trusted(event) && typeof id === "number") {
      pages.get(event.sender)?.connections.close(id);
    }
  });

  return () => {
    for (const { connections, relay } of pages.values()) {
      const closed = connections.closeAll();
      relay.drop();
      for (const id of closed) {
        relay.push(id, { type: "close" });
      }
    }
  };
}
