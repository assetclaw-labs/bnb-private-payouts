// Downloads Hinkal's proof files ahead of time, so the agent's first payout doesn't wait for them.
//
//   npm run fetch-circuits                 every circuit a payout can use (PAYOUT_CIRCUITS)
//   npm run fetch-circuits -- all          every EVM circuit
//   npm run fetch-circuits -- 1x6x1 2x6x1  the ones named
//
// Run it once with NYM=off. The files are public and the same for everyone, like the SDK that
// npm install downloads. Through Nym's mixnet they are very slow: 40 MB took over 15 minutes in our
// check. NYM=on still works if you'd rather wait.
// They go in HINKAL_CIRCUITS_DIR (default ./hinkal-circuits). Files already there are kept.
//
// It also saves Hinkal's public pool snapshot for BNB Chain in the same folder, fetched fresh each
// time, so an agent started with NYM=on in the next HINKAL_SNAPSHOT_MAX_AGE_HOURS (default 24)
// reads it from disk and makes no direct call at start (see src/snapshots.ts). SNAPSHOT=off skips it.

import { CircuitCache, evmCircuitNames, PAYOUT_CIRCUITS } from "../src/circuits.ts";
import { nymSettingsFromEnv, useNymIfOn } from "../src/nym.ts";
import { downloadSnapshot, saveSnapshot } from "../src/snapshots.ts";

const args = process.argv.slice(2);
const names = args[0] === "all" ? "all" : args.length ? args : PAYOUT_CIRCUITS;

try {
  const settings = nymSettingsFromEnv();
  const tunnel = await useNymIfOn();
  console.log(
    tunnel
      ? `Through Nym (tunnel up in ${(tunnel.setupMs / 1000).toFixed(1)} s). This is slow: expect well over 15 minutes per circuit.`
      : "Direct (NYM is off).",
  );
  const cache = tunnel?.circuits ?? new CircuitCache(fetch, settings.circuitsDir);
  const files = await cache.prefetch(names);
  for (const d of cache.downloads) console.log(`Downloaded ${d.file}: ${(d.bytes / 1e6).toFixed(1)} MB in ${(d.ms / 1000).toFixed(1)} s`);
  console.log(`${files.length} files ready in ${cache.dir} (${names === "all" ? evmCircuitNames().length : names.length} circuits).`);
  if ((process.env.SNAPSHOT ?? "on").toLowerCase() !== "off") {
    if (tunnel) {
      console.log("Pool snapshot skipped: run this with NYM=off to save it, since it doesn't come through Nym.");
    } else {
      const { snapshot, ms } = await downloadSnapshot();
      const saved = saveSnapshot(settings.circuitsDir, snapshot);
      console.log(`Saved Hinkal's pool snapshot for BNB Chain: ${(saved.bytes / 1e6).toFixed(1)} MB in ${(ms / 1000).toFixed(1)} s, to ${saved.path}.`);
    }
  }
  process.exit(0);
} catch (e) {
  console.error(`Stopped: ${(e as Error).message}`);
  process.exit(1);
}
