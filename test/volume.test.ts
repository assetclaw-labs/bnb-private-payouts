import { test } from "node:test";
import assert from "node:assert/strict";
import type { PayoutRecord } from "../src/payout.ts";
import { volumeTotals } from "../src/volume.ts";

const USDT = "0x55d398326f99059fF775485246999027B3197955";
const rec = (orderId: string, createdAt: string, payments: string[], gross: string, vault: string, chainId?: number): PayoutRecord => ({
  orderId,
  ...(chainId ? { chainId } : {}),
  ref: "0x",
  recipientsRoot: "0x",
  createdAt,
  token: USDT,
  payments: payments.map((amount, i) => ({ to: `0x${String(i + 1).padStart(40, "0")}`, amount })),
  total: payments.reduce((s, a) => s + Number(a), 0).toString(),
  gross,
  fundedFromVault: vault,
  depositTxHash: "0x",
  scheduleId: orderId,
});

test("volume totals per chain, token and day, with no addresses", () => {
  const v = volumeTotals(
    [
      rec("a", "2027-01-02T10:00:00.000Z", ["1", "2"], "3.04", "3.04", 56),
      rec("b", "2027-01-02T23:00:00.000Z", ["5"], "5.02", "0"),
      rec("c", "2027-01-03T01:00:00.000Z", ["1.5"], "1.52", "1.52", 56),
      rec("a", "2027-01-02T10:00:00.000Z", ["1", "2"], "3.04", "3.04", 56), // recorded twice
    ],
    () => 18,
  );
  assert.equal(v.totals.length, 1);
  assert.deepEqual(v.totals[0], {
    chainId: 56,
    token: USDT.toLowerCase(),
    day: "all",
    payouts: 3,
    walletsPaid: 4,
    paid: "9.5",
    costWithFees: "9.58",
    fees: "0.08",
    fromVault: "4.56",
  });
  assert.deepEqual(v.byDay.map((d) => [d.day, d.payouts, d.paid]), [
    ["2027-01-03", 1, "1.5"],
    ["2027-01-02", 2, "8"],
  ]);
  assert.ok(!JSON.stringify(v).includes("0000000001"));
});

test("a payout on another chain is counted there, not twice", () => {
  const v = volumeTotals(
    [rec("x", "2027-01-02T10:00:00.000Z", ["1"], "1.02", "1", 56), rec("x", "2027-01-02T10:00:00.000Z", ["1"], "1.02", "1", 42161)],
    () => 18,
  );
  assert.deepEqual(v.totals.map((t) => [t.chainId, t.payouts]), [
    [56, 1],
    [42161, 1],
  ]);
});
