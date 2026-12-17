// Bypass prevention for NYM=on. Nym only covers calls made through its own fetch; a library
// that opens its own connection would go straight to the server and show it this machine's
// address. The guard refuses the DNS lookup for a watched host (node:dns lookup), so the call
// fails before the machine's resolver is asked and before any connection is made. As a second
// layer it watches every TCP connection the process opens (node:diagnostics_channel) and destroys
// one to a watched host right after its lookup, before a packet reaches the server. The failed
// call surfaces as an error, and the agent stops rather than pay over a direct connection.
//
// It covers this thread. Hinkal's proof worker thread is kept off the network by the local
// proof-file cache (see circuits.ts).

import diagnostics from "node:diagnostics_channel";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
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
  const refuse = (host: string) => {
    blocked.push({ host, at: new Date().toISOString() });
    const err = new Error(`Blocked a direct connection to ${host}: NYM is on, so this call must go through Nym.`) as NodeJS.ErrnoException;
    err.code = "ENYMGUARD";
    return err;
  };

  // Layer 1: refuse the lookup itself, so the resolver never hears the host name.
  const origLookup = dns.lookup;
  const origPromiseLookup = dns.promises.lookup;
  const lookup = function (this: unknown, host: string, ...rest: unknown[]) {
    if (typeof host === "string" && watched(host)) {
      const cb = rest[rest.length - 1];
      const err = refuse(host);
      if (typeof cb === "function") process.nextTick(() => (cb as (e: Error) => void)(err));
      return {};
    }
    return (origLookup as (...a: unknown[]) => unknown).call(this, host, ...rest);
  };
  (dns as { lookup: unknown }).lookup = lookup;
  (dns.promises as { lookup: unknown }).lookup = function (this: unknown, host: string, ...rest: unknown[]) {
    if (typeof host === "string" && watched(host)) return Promise.reject(refuse(host));
    return (origPromiseLookup as (...a: unknown[]) => Promise<unknown>).call(this, host, ...rest);
  };
  syncBuiltinESMExports(); // so `import { lookup } from "node:dns"` sees the guarded lookup too

  // Layer 2: a socket that resolved a watched host some other way is destroyed before it connects.
  const onSocket = (msg: unknown) => {
    const socket = (msg as { socket: Socket }).socket;
    socket.once("lookup", (err: Error | null, _address: string, _family: unknown, host: string) => {
      if (!err && host && watched(host)) socket.destroy(refuse(host));
    });
  };
  diagnostics.subscribe("net.client.socket", onSocket);
  return {
    blocked,
    stop: () => {
      diagnostics.unsubscribe("net.client.socket", onSocket);
      if (dns.lookup === lookup) (dns as { lookup: unknown }).lookup = origLookup;
      (dns.promises as { lookup: unknown }).lookup = origPromiseLookup;
      syncBuiltinESMExports();
    },
  };
}
