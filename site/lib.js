// The demo page's logic, with no page or network code, so tests can run it against the agent's
// own code. Pass in ethers (v6). Everything here runs in the browser; nothing is sent anywhere.

export function makeLib(ethers) {
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const BPS = 10000n;

  // Same leaf and tree as src/recipients.ts, so the root here is the one the agent checks.
  function leafOf(address, salt) {
    return ethers.keccak256(coder.encode(["address", "bytes32"], [ethers.getAddress(address), salt]));
  }
  function hashPair(a, b) {
    return BigInt(a) <= BigInt(b) ? ethers.keccak256(ethers.concat([a, b])) : ethers.keccak256(ethers.concat([b, a]));
  }
  function rootOfLeaves(leaves) {
    if (leaves.length === 0) throw new Error("Add at least one wallet.");
    let level = [...leaves].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    while (level.length > 1) {
      const next = [];
      for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
      level = next;
    }
    return level[0];
  }

  /** Reads "0xabc… optional label" lines. Returns the entries or throws with the line number. */
  function parseLines(text) {
    const seen = new Set();
    const out = [];
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const [addr, ...rest] = line.split(/[\s,;]+/);
      if (!ethers.isAddress(addr)) throw new Error(`Line ${i + 1}: "${addr}" is not a wallet address.`);
      const address = ethers.getAddress(addr);
      if (seen.has(address)) throw new Error(`Line ${i + 1}: ${address} is on the list twice.`);
      seen.add(address);
      const label = rest.join(" ").trim();
      out.push(label ? { address, label } : { address });
    });
    if (out.length === 0) throw new Error("Add at least one wallet.");
    return out;
  }

  /** A new private list: a random salt for each wallet, in the agent's file format. */
  function makeList(entries, randomBytes32) {
    const recipients = entries.map((e) => ({ address: e.address, salt: ethers.hexlify(randomBytes32()).toLowerCase(), ...(e.label ? { label: e.label } : {}) }));
    return { recipients, root: rootOfLeaves(recipients.map((r) => leafOf(r.address, r.salt))) };
  }

  function parseAmount(raw, decimals) {
    const s = String(raw).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`"${raw}" is not a plain positive number.`);
    const [whole, frac = ""] = s.split(".");
    if (frac.length > decimals) throw new Error(`"${raw}" has more than ${decimals} decimals.`);
    return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  }
  function formatAmount(units, decimals) {
    const base = 10n ** BigInt(decimals);
    const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
    return frac ? `${units / base}.${frac}` : `${units / base}`;
  }

  /** Same rule as src/plan.ts grossFor: what to send so the wallet gets exactly `amount`. */
  function grossFor(amount, fee) {
    const variable = amount > 0n && fee.variableRate > 0n ? (amount * fee.variableRate + (BPS - fee.variableRate) - 1n) / (BPS - fee.variableRate) : 0n;
    return amount + variable + fee.flatFee;
  }

  /** The cost of paying these amounts privately, with Hinkal's fee on top. */
  function cost(amounts, fee, decimals) {
    const units = amounts.map((a) => parseAmount(a, decimals));
    if (units.some((u) => u === 0n)) throw new Error("Every amount must be more than zero.");
    const total = units.reduce((s, u) => s + u, 0n);
    const gross = units.reduce((s, u) => s + grossFor(u, fee), 0n);
    return { wallets: units.length, total: formatAmount(total, decimals), fees: formatAmount(gross - total, decimals), gross: formatAmount(gross, decimals) };
  }

  return { leafOf, rootOfLeaves, parseLines, makeList, parseAmount, formatAmount, grossFor, cost };
}
