// Bypass prevention for NYM=on. Nym only covers calls made through its own fetch; a library
// that opens its own connection would go straight to the server and show it this machine's
// address. The guard watches every TCP connection the process opens (node:diagnostics_channel)
// and destroys one to a watched host right after its DNS lookup, before the connection is made,
// so the server never sees a packet from this machine. The failed call surfaces as an error,
// and the agent stops rather than pay over a direct connection.
//
// It covers this thread. Hinkal's proof worker thread is kept off the network by the local
// proof-file cache (see circuits.ts).

import diagnostics from "node:diagnostics_channel";
import type { Socket } from "node:net";

export interface Blocked {
  host: string;
  at: string;
}

export interface Guard {
  blocked: Blocked[];
  stop(): void;
}

/** Hosts the agent must never reach directly while NYM is on: its RPCs and Hinkal. */
export function agentHosts(rpcUrls: string[]): (host: string) => boolean {
  const rpcHosts = new Set(rpcUrls.filter(Boolean).map((u) => new URL(u).hostname.toLowerCase()));
  return (host) => {
    const h = host.toLowerCase();
    return rpcHosts.has(h) || h === "hinkal.io" || h.endsWith(".hinkal.io");
  };
}

export function guardDirect(watched: (host: string) => boolean): Guard {
  const blocked: Blocked[] = [];
  const onSocket = (msg: unknown) => {
    const socket = (msg as { socket: Socket }).socket;
    socket.once("lookup", (_err: Error | null, _address: string, _family: unknown, host: string) => {
      if (host && watched(host)) {
        blocked.push({ host, at: new Date().toISOString() });
        socket.destroy(new Error(`Blocked a direct connection to ${host}: NYM is on, so this call must go through Nym.`));
      }
    });
  };
  diagnostics.subscribe("net.client.socket", onSocket);
  return { blocked, stop: () => diagnostics.unsubscribe("net.client.socket", onSocket) };
}
