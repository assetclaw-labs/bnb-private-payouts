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

import { CircuitCache, evmCircuitNames, PAYOUT_CIRCUITS } from "../src/circuits.ts";
import { nymSettingsFromEnv, useNymIfOn } from "../src/nym.ts";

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
  process.exit(0);
} catch (e) {
  console.error(`Stopped: ${(e as Error).message}`);
  process.exit(1);
}
