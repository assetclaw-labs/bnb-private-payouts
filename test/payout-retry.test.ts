// Dec 25 audit: if Hinkal takes the deposit but its answer is lost, a retry must not pay twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { type HinkalPort, type PayoutDeps, PayoutError, payPrivately } from "../src/payout.ts";
import { parseList, rootOf } from "../src/recipients.ts";
import { memoryStore } from "../src/store.ts";
import { volumeTotals } from "../src/volume.ts";
import type { VaultPort } from "../src/vault.ts";

const AGENT = "0xA6E0000000000000000000000000000000000001";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const ALICE = "0x1111111111111111111111111111111111111111";
const E18 = 10n ** 18n;
const list = parseList({ recipients: [{ address: ALICE, salt: `0x${"1".padStart(64, "0")}` }] });

function setup(depositFails: () => boolean) {
  let deposits = 0;
  const vault: VaultPort = {
    address: "0xFA17000000000000000000000000000000000002",
    budget: async () => ({ active: true, expiresAt: 2_000_000_000, expired: false, paused: false, perPayment: 50n * E18, perDay: 100n * E18, available: 100n * E18, vaultBalance: 500n * E18 }),
    isAllowedRecipient: async (w) => w === AGENT,
    privateRecipientsRoot: async () => rootOf(list),
    pay: async () => "0xfund",
  };
  const hinkal: HinkalPort = {
    agentAddress: AGENT,
    fee: async () => ({ flatFee: E18 / 10n, variableRate: 25n }),
    agentTokenBalance: async () => 0n,
    agentGasBalance: async () => E18 / 100n,
    depositAndPay: async () => {
      deposits++; // Hinkal takes the money either way
      if (depositFails()) throw new Error("socket hang up");
      return { depositTxHash: "0xdeposit", scheduleId: `sched-${deposits}` };
    },
    status: async () => ({ status: "completed" }),
  };
  const deps: PayoutDeps = { vault, hinkal, list, store: memoryStore(), token: { address: USDT, symbol: "USDT", decimals: 18 }, now: () => 1_800_000_000 };
  return { deps, deposits: () => deposits };
}

test("a lost answer from Hinkal leaves the order saved, and retrying it pays nothing more", async () => {
  let fail = true;
  const { deps, deposits } = setup(() => fail);
  const req = { orderId: "dec-salaries", payments: [{ to: ALICE, amount: "10" }] };
  await assert.rejects(payPrivately(deps, req), (e: PayoutError) => e.problems.some((p) => /may still have gone through/.test(p)));
  const saved = await deps.store.get("dec-salaries");
  assert.equal(saved?.state, "unknown");
  fail = false;
  await assert.rejects(payPrivately(deps, req), (e: PayoutError) => e.problems.some((p) => /may already have been paid/.test(p)));
  assert.equal(deposits(), 1);
});

test("the same payout retried without an order id on the same day is caught too", async () => {
  let fail = true;
  const { deps, deposits } = setup(() => fail);
  const req = { payments: [{ to: ALICE, amount: "10" }] };
  await assert.rejects(payPrivately(deps, req), PayoutError);
  fail = false;
  await assert.rejects(payPrivately(deps, req), PayoutError);
  assert.equal(deposits(), 1);
  // A different payout still goes ahead.
  const other = await payPrivately(deps, { payments: [{ to: ALICE, amount: "7" }] });
  assert.equal(other.state, "sent");
  assert.equal(deposits(), 2);
});

test("a confirmed payout replaces its sending record, and only confirmed ones count in volume", async () => {
  const { deps } = setup(() => false);
  const r = await payPrivately(deps, { orderId: "ok-1", payments: [{ to: ALICE, amount: "10" }] });
  assert.equal(r.state, "sent");
  assert.equal((await deps.store.all()).length, 1);
  const unknown = { ...r, orderId: "lost-1", state: "unknown" as const, scheduleId: undefined, depositTxHash: undefined };
  await deps.store.save(unknown);
  const v = volumeTotals(await deps.store.all(), () => 18);
  assert.equal(v.totals[0].payouts, 1);
});
