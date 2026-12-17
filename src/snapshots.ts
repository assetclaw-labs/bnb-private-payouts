// Hinkal's public pool snapshot for BNB Chain, fetched once, directly, before Nym starts.
//
// To make proofs on this machine, the Hinkal SDK first loads a snapshot of the pool (every deposit
// and spent note on BNB Chain, a few MB) from Hinkal's snapshot server, then reads newer events
// from the RPC. Through Nym the big snapshot download stalls, as Hinkal's proof files do, and the
// sign-in never finishes. The snapshot is public pool data and the request carries nothing about
// the agent, so, like the proof files, it is fetched once directly and served from memory after.
// Newer events still come from the RPC, through Nym.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { BSC_CHAIN_ID } from "./config.ts";

const require = createRequire(import.meta.url);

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
}

/**
 * Downloads BNB Chain's pool snapshot now, with the SDK's own code and direct connections, and
 * makes the SDK use that copy from then on. Call it before Nym routes traffic.
 */
export async function preloadSnapshot(chainId = BSC_CHAIN_ID): Promise<SnapshotPreload> {
  const mod = snapshotModule();
  const original = mod.fetchSnapshots;
  const t0 = Date.now();
  const snapshot = await original(chainId);
  const ms = Date.now() - t0;
  mod.fetchSnapshots = async (id: number) => (id === chainId ? snapshot : original(id));
  return { bytes: JSON.stringify(snapshot).length, ms };
}
