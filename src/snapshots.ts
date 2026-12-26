// Hinkal's public pool snapshot for BNB Chain, kept on disk and never fetched through Nym.
//
// To make proofs on this machine, the Hinkal SDK first loads a snapshot of the pool (every deposit
// and spent note on BNB Chain, a few MB) from Hinkal's snapshot server, then reads newer events
// from the RPC. Through Nym the big snapshot download stalls, as Hinkal's proof files do, and the
// sign-in never finishes. The snapshot is public pool data and the request carries nothing about
// the agent.
//
// So it is handled like the proof files: `npm run fetch-circuits` saves it to disk at setup, with
// NYM=off, and with NYM=on the agent loads that file when it starts, with no network call. The SDK
// then reads the pool's newer events from the RPC, through Nym. A file older than
// HINKAL_SNAPSHOT_MAX_AGE_HOURS (default 24) is not used, because every block since it was saved
// would have to be read through Nym; the agent then downloads a fresh copy directly before the
// tunnel, as it did before, unless HINKAL_SNAPSHOT_DIRECT=off.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { BSC_CHAIN_ID } from "./config.ts";

const require = createRequire(import.meta.url);

/** File name of the saved snapshot, inside HINKAL_CIRCUITS_DIR. */
export const SNAPSHOT_FILE = "bsc-pool-snapshot.json";
export const DEFAULT_SNAPSHOT_MAX_AGE_HOURS = 24;

type FetchSnapshots = (chainId: number) => Promise<unknown>;

function snapshotModule(): { fetchSnapshots: FetchSnapshots } {
  const sdkDir = dirname(require.resolve("@hinkal/common"));
  const sdkRequire = createRequire(join(sdkDir, "index.cjs"));
  const mod = sdkRequire(join(sdkDir, "common/src/API/fetchCommitmentsCache.cjs")) as { fetchSnapshots?: FetchSnapshots };
  if (typeof mod.fetchSnapshots !== "function") {
    throw new Error("Hinkal's SDK changed: its pool snapshot download can't be loaded ahead of Nym.");
  }
  return mod as { fetchSnapshots: FetchSnapshots };
}

export interface SnapshotPreload {
  /** Size of the snapshot as JSON, in bytes. */
  bytes: number;
  ms: number;
  /** "disk": the file saved at setup, no network call. "direct": downloaded before the tunnel. */
  source: "disk" | "direct";
  /** With source "disk": how old the file was, in hours. */
  ageHours?: number;
}

interface SavedSnapshot {
  chainId: number;
  savedAt: number;
  snapshot: unknown;
}

/** Makes the SDK use this copy of the snapshot for chainId from now on. */
function useSnapshot(mod: { fetchSnapshots: FetchSnapshots }, chainId: number, snapshot: unknown): void {
  const original = mod.fetchSnapshots;
  mod.fetchSnapshots = async (id: number) => (id === chainId ? snapshot : original(id));
}

/** Downloads BNB Chain's pool snapshot with the SDK's own code and direct connections. */
export async function downloadSnapshot(chainId = BSC_CHAIN_ID): Promise<{ snapshot: unknown; ms: number }> {
  const t0 = Date.now();
  const snapshot = await snapshotModule().fetchSnapshots(chainId);
  return { snapshot, ms: Date.now() - t0 };
}

/** Writes the snapshot into dir, replacing any older copy in one step. Returns its path and size. */
export function saveSnapshot(dir: string, snapshot: unknown, chainId = BSC_CHAIN_ID, now = Date.now()): { path: string; bytes: number } {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, SNAPSHOT_FILE);
  const saved: SavedSnapshot = { chainId, savedAt: now, snapshot };
  const body = JSON.stringify(saved);
  writeFileSync(`${path}.part`, body);
  renameSync(`${path}.part`, path);
  return { path, bytes: body.length };
}

export type SavedSnapshotRead = { snapshot: unknown; ageHours: number; bytes: number } | { snapshot: null; reason: string };

/** Reads the snapshot saved in dir, if there is one for chainId younger than maxAgeHours; otherwise null and why. */
export function readSavedSnapshot(dir: string, maxAgeHours: number, chainId = BSC_CHAIN_ID, now = Date.now()): SavedSnapshotRead {
  const path = join(dir, SNAPSHOT_FILE);
  if (!existsSync(path)) return { snapshot: null, reason: "no saved snapshot" };
  let saved: Partial<SavedSnapshot>;
  try {
    saved = JSON.parse(readFileSync(path, "utf8")) as Partial<SavedSnapshot>;
  } catch {
    return { snapshot: null, reason: "the saved snapshot can't be read" };
  }
  if (saved.chainId !== chainId || typeof saved.savedAt !== "number" || saved.snapshot == null) {
    return { snapshot: null, reason: "the saved snapshot is for another chain or incomplete" };
  }
  const ageHours = (now - saved.savedAt) / 3_600_000;
  if (ageHours < 0 || ageHours > maxAgeHours) {
    return { snapshot: null, reason: `the saved snapshot is ${ageHours.toFixed(1)} h old, over the ${maxAgeHours} h limit` };
  }
  return { snapshot: saved.snapshot, ageHours, bytes: statSync(path).size };
}

/** HINKAL_SNAPSHOT_MAX_AGE_HOURS, default 24. */
export function snapshotMaxAgeHours(env: NodeJS.ProcessEnv = process.env): number {
  const v = Number(env.HINKAL_SNAPSHOT_MAX_AGE_HOURS);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_SNAPSHOT_MAX_AGE_HOURS;
}

/**
 * Gives the SDK BNB Chain's pool snapshot before Nym routes traffic: the copy saved in dir at setup
 * if it is recent enough, with no network call; otherwise, if allowDirect, a fresh download over a
 * direct connection. Returns undefined when neither applies; the SDK then fetches it through Nym.
 */
export async function preloadSnapshot(
  dir: string,
  opts: { maxAgeHours?: number; allowDirect?: boolean; chainId?: number } = {},
): Promise<SnapshotPreload | undefined> {
  const chainId = opts.chainId ?? BSC_CHAIN_ID;
  const mod = snapshotModule();
  const t0 = Date.now();
  const saved = readSavedSnapshot(dir, opts.maxAgeHours ?? DEFAULT_SNAPSHOT_MAX_AGE_HOURS, chainId);
  if ("ageHours" in saved) {
    useSnapshot(mod, chainId, saved.snapshot);
    return { bytes: saved.bytes, ms: Date.now() - t0, source: "disk", ageHours: saved.ageHours };
  }
  if (opts.allowDirect === false) return undefined;
  const { snapshot, ms } = await downloadSnapshot(chainId);
  useSnapshot(mod, chainId, snapshot);
  return { bytes: JSON.stringify(snapshot).length, ms, source: "direct" };
}
