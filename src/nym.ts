// Optional: send the agent's own network traffic through the Nym mixnet.
//
// With NYM=on, every call the agent makes to the BNB Chain RPC and to Hinkal's API goes through
// Nym's mixnet, so neither the RPC node nor Hinkal's servers see the agent's IP address or can
// tie its requests together by address. NYM=off (the default) uses direct connections.
//
// How it is wired:
// - ethers (ours and the Hinkal SDK's, one shared CommonJS copy): FetchRequest.registerGetUrl,
//   so every JSON-RPC call in the process goes through Nym.
// - Hinkal's SDK sends its API calls through one shared HTTP client that the SDK lets callers
//   replace (httpClient.setHttpClient). It isn't exported from the package root, so it is
//   loaded by its file path in @hinkal/common 0.4.1 (pinned). A test checks the path still holds.
// - The SDK's copy of axios also gets Nym as its default, for the few calls that use axios directly.
//
// - Hinkal's proof files, which the SDK would otherwise download in a worker thread with its own
//   HTTP client, are fetched through the same transport and kept on disk (see circuits.ts).
// - Bypass prevention: a guard (guard.ts) refuses any direct connection to the RPC or to Hinkal
//   before it is made, so a call that misses the routing fails instead of leaking the address.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as EthersNs from "ethers";
import { CircuitCache, DEFAULT_CIRCUITS_DIR, PAYOUT_CIRCUITS, useCircuitCache } from "./circuits.ts";
import { DEFAULT_BSC_RPC } from "./config.ts";
import { agentHosts, guardDirect, type Guard } from "./guard.ts";
import { preloadSnapshot, snapshotMaxAgeHours, type SnapshotPreload } from "./snapshots.ts";

const require = createRequire(import.meta.url);
const { FetchRequest } = require("ethers") as typeof EthersNs;

/** Same signature as fetch(). */
export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** An ethers v6 getUrlFunc. */
export type GetUrlFn = Parameters<typeof FetchRequest.registerGetUrl>[0];

export interface NymSettings {
  enabled: boolean;
  /** Pin one Nym exit (IPR) by its address. Otherwise Nym picks one. */
  preferredIpr?: string;
  /** Lower latency, less protection against traffic analysis. Off by default. */
  fast: boolean;
  /** How long to wait for the tunnel to come up, in milliseconds. */
  setupTimeoutMs: number;
  /** Folder for Hinkal's proof files. */
  circuitsDir: string;
}

const ON = new Set(["on", "true", "1", "yes"]);
const OFF = new Set(["", "off", "false", "0", "no"]);

/** Reads NYM (on or off, default off), NYM_IPR, NYM_FAST, NYM_SETUP_TIMEOUT_MS and HINKAL_CIRCUITS_DIR. */
export function nymSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): NymSettings {
  const raw = (env.NYM ?? "").trim().toLowerCase();
  if (!ON.has(raw) && !OFF.has(raw)) throw new Error(`NYM must be on or off, not "${env.NYM}".`);
  const fast = (env.NYM_FAST ?? "").trim().toLowerCase();
  const timeout = Number(env.NYM_SETUP_TIMEOUT_MS || 120_000);
  if (!Number.isFinite(timeout) || timeout < 1000) throw new Error("NYM_SETUP_TIMEOUT_MS must be at least 1000.");
  return {
    enabled: ON.has(raw),
    preferredIpr: env.NYM_IPR?.trim() || undefined,
    fast: ON.has(fast),
    setupTimeoutMs: timeout,
    circuitsDir: env.HINKAL_CIRCUITS_DIR?.trim() || DEFAULT_CIRCUITS_DIR,
  };
}

// Minimal shapes of the axios that ships inside Hinkal's SDK (not a direct dependency of ours).
type AxiosRequestConfig = Record<string, unknown>;
interface AxiosLike {
  create(config: Record<string, unknown>): {
    get(url: string, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
    post(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
    put(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
    patch(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
    delete(url: string, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
  };
  defaults: { adapter?: unknown; env?: Record<string, unknown> };
}

interface HinkalHttpClient {
  get(url: string, config?: AxiosRequestConfig): Promise<unknown>;
  post(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<unknown>;
  put(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<unknown>;
  patch(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<unknown>;
  delete(url: string, config?: AxiosRequestConfig): Promise<unknown>;
}

/** Hinkal's swappable HTTP client and its copy of axios, loaded from @hinkal/common 0.4.1. */
export function hinkalHttp() {
  const sdkDir = dirname(require.resolve("@hinkal/common"));
  const sdkRequire = createRequire(join(sdkDir, "index.cjs"));
  const mod = sdkRequire(join(sdkDir, "common/src/data-structures/http/HttpClient.cjs")) as {
    httpClient?: { setHttpClient(c: HinkalHttpClient): void };
  };
  if (typeof mod.httpClient?.setHttpClient !== "function") {
    throw new Error("Hinkal's SDK changed: its HTTP client can't be replaced, so Nym can't carry its calls.");
  }
  return { httpClient: mod.httpClient, axios: sdkRequire("axios") as AxiosLike };
}

/** Hex strings of 20 bytes or more (addresses, hashes) are cut from logged paths. */
export function redactPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/0x[0-9a-fA-F]{40,}/g, "0x…")}`;
  } catch {
    return "?";
  }
}

let callNo = 0;
function logCall(what: string, t0: number, outcome: string) {
  console.log(`[nym call ${++callNo}] ${what} · ${((Date.now() - t0) / 1000).toFixed(1)} s · ${outcome}`);
}

/** Logs each Hinkal API call through Nym: host and path (addresses cut), time, status, size. */
function loggedFetch(fetchFn: FetchFn): FetchFn {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const what = `${(init?.method ?? "GET").toUpperCase()} ${redactPath(url)}`;
    const t0 = Date.now();
    try {
      const res = await fetchFn(input, init);
      const len = res.headers.get("content-length");
      logCall(what, t0, `${res.status}${len ? `, ${len} bytes` : ""}`);
      return res;
    } catch (e) {
      logCall(what, t0, `failed: ${(e as Error).message}`);
      throw e;
    }
  };
}

/** Logs each JSON-RPC call through Nym by method name only (no parameters), with time and outcome. */
function loggedGetUrl(getUrl: GetUrlFn): GetUrlFn {
  return async (req, signal) => {
    let methods = "?";
    try {
      const body = JSON.parse(new TextDecoder().decode(req.body ?? new Uint8Array()));
      methods = (Array.isArray(body) ? body : [body]).map((b: { method?: string }) => b.method ?? "?").join(",");
    } catch {
      // not JSON-RPC
    }
    const what = `RPC ${methods}`;
    const t0 = Date.now();
    try {
      const res = await getUrl(req, signal);
      logCall(what, t0, `${res.statusCode}, ${res.body?.length ?? 0} bytes`);
      return res;
    } catch (e) {
      logCall(what, t0, `failed: ${(e as Error).message}`);
      throw e;
    }
  };
}

/**
 * Sends every ethers JSON-RPC call, every Hinkal SDK API call and every download of Hinkal's proof
 * files in this process through the given functions. Call it before the first network call; it can
 * run before or after the SDK loads. Returns the proof-file cache.
 */
export function routeTraffic(fetchFn: FetchFn, getUrl: GetUrlFn, circuitsDir = DEFAULT_CIRCUITS_DIR, logCalls = false): CircuitCache {
  if (logCalls) {
    fetchFn = loggedFetch(fetchFn);
    getUrl = loggedGetUrl(getUrl);
  }
  FetchRequest.registerGetUrl(getUrl);
  const { httpClient, axios } = hinkalHttp();
  const env = { fetch: fetchFn, Request, Response };
  const viaNym = axios.create({ adapter: "fetch", env });
  httpClient.setHttpClient({
    get: async (url, config) => (await viaNym.get(url, config)).data,
    post: async (url, data, config) => (await viaNym.post(url, data, config)).data,
    put: async (url, data, config) => (await viaNym.put(url, data, config)).data,
    patch: async (url, data, config) => (await viaNym.patch(url, data, config)).data,
    delete: async (url, config) => (await viaNym.delete(url, config)).data,
  });
  axios.defaults.adapter = "fetch";
  axios.defaults.env = { ...axios.defaults.env, ...env };
  const cache = new CircuitCache(fetchFn, circuitsDir);
  useCircuitCache(cache);
  return cache;
}

export interface NymTunnel {
  fetch: FetchFn;
  getUrl: GetUrlFn;
  /** Milliseconds the tunnel took to come up. */
  setupMs: number;
  /** Hinkal's proof files, fetched through Nym. Set once traffic is routed. */
  circuits?: CircuitCache;
  /** Refuses direct connections to the RPC and Hinkal. Set once traffic is routed. */
  guard?: Guard;
  /** Hinkal's public pool snapshot when proofs are made locally: from disk if saved at setup, else fetched directly before the tunnel. */
  snapshot?: SnapshotPreload;
  /** Hinkal's proof files for a payout: how many were already on disk, and which were fetched directly before the tunnel. */
  proofFiles?: ProofFilesPreload;
  stop(): Promise<void>;
}

export interface ProofFilesPreload {
  /** Files a payout can use. */
  total: number;
  /** Files that weren't on disk and were downloaded directly, before the tunnel. */
  downloaded: { file: string; bytes: number; ms: number }[];
}

/**
 * Makes sure every proof file a payout can use is on disk, downloading any missing one directly.
 * Like the pool snapshot, these are public files, the same for every Hinkal user, and the request
 * carries nothing about the agent. Through Nym a 40 MB file took over 15 minutes, so a payout that
 * found one missing stalled in its deposit step.
 */
export async function preloadProofFiles(dir: string, names = PAYOUT_CIRCUITS): Promise<ProofFilesPreload> {
  const direct = new CircuitCache(fetch, dir);
  const files = await direct.prefetch(names);
  return { total: files.length, downloaded: direct.downloads };
}

/** Brings up the Nym tunnel. Node.js 22 or later. One tunnel per process. */
export async function startNym(s: NymSettings): Promise<NymTunnel> {
  const nym = await import("@nymproject/mix-fetch");
  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Nym's tunnel didn't come up within ${s.setupTimeoutMs / 1000} s.`)), s.setupTimeoutMs);
  });
  try {
    await Promise.race([
      nym.setupMixTunnel({
        preferredIpr: s.preferredIpr,
        disablePoissonTraffic: s.fast,
        disableCoverTraffic: s.fast,
      }),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
  return {
    fetch: nym.mixFetch as FetchFn,
    getUrl: nym.mixGetUrl as unknown as GetUrlFn,
    setupMs: Date.now() - t0,
    stop: () => nym.disconnectMixTunnel(),
  };
}

/**
 * The on/off switch. With NYM=on it brings the tunnel up and routes the agent's traffic through
 * it, and fails rather than fall back to direct connections. With NYM=off it does nothing.
 */
export async function useNymIfOn(env: NodeJS.ProcessEnv = process.env): Promise<NymTunnel | null> {
  const s = nymSettingsFromEnv(env);
  if (!s.enabled) return null;
  // Proving locally needs Hinkal's pool snapshot, which stalls through Nym (see snapshots.ts).
  const provingLocally = (env.PROVE_LOCALLY ?? "true").toLowerCase() !== "false";
  // The copy saved at setup (npm run fetch-circuits) is used when recent; otherwise it is fetched
  // directly here, before the tunnel, unless HINKAL_SNAPSHOT_DIRECT=off.
  const snapshot = provingLocally
    ? await preloadSnapshot(s.circuitsDir, {
        maxAgeHours: snapshotMaxAgeHours(env),
        allowDirect: (env.HINKAL_SNAPSHOT_DIRECT ?? "on").toLowerCase() !== "off",
      })
    : undefined;
  // The same for the proof files a payout needs (see preloadProofFiles).
  const proofFiles =
    provingLocally && (env.HINKAL_PROOFS_DIRECT ?? "on").toLowerCase() !== "off" ? await preloadProofFiles(s.circuitsDir) : undefined;
  const tunnel = await startNym(s);
  tunnel.snapshot = snapshot;
  tunnel.proofFiles = proofFiles;
  tunnel.circuits = routeTraffic(tunnel.fetch, tunnel.getUrl, s.circuitsDir, ON.has((env.NYM_LOG ?? "").trim().toLowerCase()));
  const guard = guardDirect(agentHosts([env.BSC_RPC_URL ?? "", DEFAULT_BSC_RPC]));
  tunnel.guard = guard;
  const stop = tunnel.stop;
  tunnel.stop = async () => {
    guard.stop();
    await stop();
  };
  return tunnel;
}
