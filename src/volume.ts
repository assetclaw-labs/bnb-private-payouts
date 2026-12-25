// Payout volume: totals the owner can share, with no wallet addresses in them.
//
// Totals are per chain, token and UTC day: payouts, wallets paid, amount the wallets got, what it
// cost with Hinkal's fee, and how much came from the vault. Hinkal hides who gets paid, so the
// totals never list recipients. A payout is counted once, on the chain where its recipients are
// paid (chainId); a payout funded from another chain would still count only there.

import { BSC_CHAIN_ID } from "./config.ts";
import { formatAmount, parseAmount } from "./plan.ts";
import type { PayoutRecord } from "./payout.ts";

export interface VolumeRow {
  chainId: number;
  token: string;
  /** UTC day, YYYY-MM-DD; "all" in the totals. */
  day: string;
  payouts: number;
  walletsPaid: number;
  paid: string;
  costWithFees: string;
  fees: string;
  fromVault: string;
}

/** Like parseAmount, but "0" is a valid total here. */
const units = (v: string, d: number) => (/^0+(\.0*)?$/.test(v.trim()) ? 0n : parseAmount(v, d));

interface Acc {
  chainId: number;
  token: string;
  day: string;
  payouts: number;
  walletsPaid: number;
  paid: bigint;
  gross: bigint;
  vault: bigint;
}

/** Totals over all days and per day, newest day first. `decimals` gives each token's decimals. */
export function volumeTotals(
  records: PayoutRecord[],
  decimals: (token: string) => number,
): { totals: VolumeRow[]; byDay: VolumeRow[] } {
  const totals = new Map<string, Acc>();
  const days = new Map<string, Acc>();
  const seen = new Set<string>();
  const add = (map: Map<string, Acc>, key: string, base: Omit<Acc, "payouts" | "walletsPaid" | "paid" | "gross" | "vault">, r: PayoutRecord, d: number) => {
    const a = map.get(key) ?? { ...base, payouts: 0, walletsPaid: 0, paid: 0n, gross: 0n, vault: 0n };
    a.payouts += 1;
    a.walletsPaid += r.payments.length;
    a.paid += units(r.total, d);
    a.gross += units(r.gross, d);
    a.vault += units(r.fundedFromVault, d);
    map.set(key, a);
  };
  for (const r of records) {
    // Only payouts Hinkal confirmed count; older records have no state and were confirmed.
    if (r.state && r.state !== "sent") continue;
    const chainId = r.chainId ?? BSC_CHAIN_ID;
    const id = `${chainId}:${r.orderId}`;
    if (seen.has(id)) continue; // the same payout recorded twice counts once
    seen.add(id);
    const token = r.token.toLowerCase();
    const day = r.createdAt.slice(0, 10);
    const d = decimals(token);
    add(totals, `${chainId}:${token}`, { chainId, token, day: "all" }, r, d);
    add(days, `${chainId}:${token}:${day}`, { chainId, token, day }, r, d);
  }
  const rows = (m: Map<string, Acc>) =>
    [...m.values()].map((a): VolumeRow => {
      const d = decimals(a.token);
      return {
        chainId: a.chainId,
        token: a.token,
        day: a.day,
        payouts: a.payouts,
        walletsPaid: a.walletsPaid,
        paid: formatAmount(a.paid, d),
        costWithFees: formatAmount(a.gross, d),
        fees: formatAmount(a.gross - a.paid, d),
        fromVault: formatAmount(a.vault, d),
      };
    });
  return { totals: rows(totals), byDay: rows(days).sort((x, y) => y.day.localeCompare(x.day)) };
}
