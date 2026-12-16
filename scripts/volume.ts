// Prints payout volume from the agent's payout file, with no wallet addresses: for the README,
// the demo page or a post.
//
//   npm run volume                     reads ./payouts.json (or PAYOUT_STORE)
//   npm run volume -- --json           the same as JSON

import { fileStore } from "../src/store.ts";
import { USDT_BSC } from "../src/config.ts";
import { volumeTotals } from "../src/volume.ts";

const path = process.env.PAYOUT_STORE || "payouts.json";
const v = volumeTotals(await fileStore(path).all(), () => USDT_BSC.decimals);
const name = (t: string) => (t === USDT_BSC.address.toLowerCase() ? USDT_BSC.symbol : t);
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(v, null, 2));
} else if (v.totals.length === 0) {
  console.log(`No payouts in ${path} yet.`);
} else {
  for (const t of v.totals)
    console.log(
      `Chain ${t.chainId}, ${name(t.token)}: ${t.payouts} payouts to ${t.walletsPaid} wallets, ` +
        `${t.paid} paid, ${t.fees} in fees, ${t.fromVault} from the vault.`,
    );
  console.log("\nDay        | Payouts | Wallets | Paid");
  for (const d of v.byDay) console.log(`${d.day} | ${String(d.payouts).padStart(7)} | ${String(d.walletsPaid).padStart(7)} | ${d.paid} ${name(d.token)}`);
}
