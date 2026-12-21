// The hosts' Sockets and WebSockets, each kept from its connect till
// either end closes it, so that Scripting.destroy closes those still open.

import type { Scripting } from "../scripting.js";

/**
 * A host's connection kept among `connections` from its connect till
 * either end closes it: `connect` is given `events` with a close that
 * forgets it, and the transport it returns is wrapped likewise.
 */
export function trackConnection<
  E extends { close(...args: never[]): void; error(...args: never[]): void },
  T extends { send(data: never): void; close(code?: number): void },
>(s: Scripting, events: E, connect: (events: E) => T): T {
  let open = true;
  const entry = { close: () => {} };
  const forget = () => {
    open = false;
    s.connections.delete(entry);
  };
  const transport = connect({
    ...events,
    close: (...args: never[]) => {
      forget();
      events.close(...args);
    },
    // Refused or failed: a host need not close it after, nor destroy.
    error: (...args: never[]) => {
      forget();
      events.error(...args);
    },
  });
  entry.close = () => {
    forget();
    transport.close();
  };
  if (open) {
    s.connections.add(entry);
  }

  // A WebSocket host's frames, where it sends them (WebSocketTransport.frame): a close frame
  // ends the connection as close does.
  const frame = (transport as { frame?: (opcode: number, payload: Uint8Array) => void }).frame;
  return {
    send: (data: never) => transport.send(data),
    close: (code?: number) => {
      forget();
      transport.close(code);
    },
    ...(frame && {
      frame: (opcode: number, payload: Uint8Array) => {
        if (opcode === 8) {
          forget();
        }

        frame.call(transport, opcode, payload);
      },
    }),
  } as T;
}
