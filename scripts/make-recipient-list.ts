// Makes the owner's private recipient list and prints the root to set on the vault.
//
//   node scripts/make-recipient-list.ts out.json 0xWallet1 0xWallet2:Alice ...
//
// Each wallet gets a fresh random salt. Keep out.json private: give it to the agent only.
// Only the printed root goes on-chain (the vault's setPrivateRecipientsRoot, an owner action).

import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { makeList, rootOf } from "../src/recipients.ts";

const [out, ...args] = process.argv.slice(2);
if (!out || args.length === 0) {
  console.error("Usage: node scripts/make-recipient-list.ts out.json 0xWallet[:label] ...");
  process.exit(1);
}
if (existsSync(out)) {
  console.error(`${out} already exists. Pick a new name so an old list's salts aren't lost.`);
  process.exit(1);
}
const list = makeList(
  args.map((a) => {
    const [address, ...label] = a.split(":");
    return { address, label: label.join(":") || undefined };
  }),
);
await writeFile(out, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
console.log(`Wrote ${list.recipients.length} wallets to ${out}.`);
console.log(`Root to set on the vault: ${rootOf(list)}`);
