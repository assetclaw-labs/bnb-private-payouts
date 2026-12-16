import { test } from "node:test";
import assert from "node:assert/strict";
import { type HinkalPort, type PayoutDeps, PayoutError, payPrivately, payoutRef, quotePayout } from "../src/payout.ts";
import { parseList, rootOf } from "../src/recipients.ts";
import { memoryStore } from "../src/store.ts";
import type { Budget, VaultPort } from "../src/vault.ts";

const AGENT = "0xA6E0000000000000000000000000000000000001";
const VAULT = "0xFA17000000000000000000000000000000000002";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const EVE = "0x3333333333333333333333333333333333333333";
const E18 = 10n ** 18n;
const salt = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

const list = parseList({ recipients: [{ address: ALICE, salt: salt(1) }, { address: BOB, salt: salt(2) }] });

interface Calls {
  vaultPays: { token: string; to: string; amount: bigint }[];
  hinkal: { amounts: bigint[]; recipients: string[]; completeBy?: number }[];
}

function setup(over: { budget?: Partial<Budget>; root?: string; agentListed?: boolean; agentUsdt?: bigint; gas?: bigint; fee?: { flatFee: bigint; variableRate: bigint } } = {}) {
  const calls: Calls = { vaultPays: [], hinkal: [] };
  const budget: Budget = {
    active: true,
    expiresAt: 2_000_000_000,
    expired: false,
    paused: false,
    perPayment: 50n * E18,
    perDay: 100n * E18,
    available: 100n * E18,
    vaultBalance: 500n * E18,
    ...over.budget,
  };
  const vault: VaultPort = {
    address: VAULT,
    budget: async () => budget,
    isAllowedRecipient: async (w) => w === AGENT && (over.agentListed ?? true),
    privateRecipientsRoot: async () => over.root ?? rootOf(list),
    pay: async (token, to, amount) => {
      calls.vaultPays.push({ token, to, amount });
      return "0xfund";
    },
  };
  const hinkal: HinkalPort = {
    agentAddress: AGENT,
    fee: async () => over.fee ?? { flatFee: E18 / 10n, variableRate: 25n },
    agentTokenBalance: async () => over.agentUsdt ?? 0n,
    agentGasBalance: async () => over.gas ?? E18 / 100n,
    depositAndPay: async (amounts, recipients, completeBy) => {
      calls.hinkal.push({ amounts, recipients, completeBy });
      return { depositTxHash: "0xdeposit", scheduleId: "sched-1" };
    },
    status: async () => ({ status: "completed" }),
  };
  const deps: PayoutDeps = {
    vault,
    hinkal,
    list,
    store: memoryStore(),
    token: { address: USDT, symbol: "USDT", decimals: 18 },
    now: () => 1_800_000_000,
  };
  return { deps, calls };
}

// 10 USDT at 0.25% + 0.1 flat: 10 + ceil(10e18*25/9975) + 0.1e18
const GROSS_10 = 10n * E18 + (10n * E18 * 25n + 9974n) / 9975n + E18 / 10n;
const GROSS_5 = 5n * E18 + (5n * E18 * 25n + 9974n) / 9975n + E18 / 10n;

test("a good payout is funded from the vault, then paid once through Hinkal", async () => {
  const { deps, calls } = setup();
  const r = await payPrivately(deps, {
    orderId: "dec-salaries",
    payments: [{ to: ALICE, amount: "10" }, { to: BOB.toLowerCase(), amount: "5" }],
    spreadMinutes: 30,
  });
  assert.deepEqual(calls.vaultPays, [{ token: USDT, to: AGENT, amount: GROSS_10 + GROSS_5 }]);
  assert.equal(calls.hinkal.length, 1);
  assert.deepEqual(calls.hinkal[0].amounts, [10n * E18, 5n * E18]);
  assert.deepEqual(calls.hinkal[0].recipients, [ALICE, BOB]);
  assert.equal(calls.hinkal[0].completeBy, 1_800_000_000 + 30 * 60);
  assert.equal(r.total, "15");
  assert.equal(r.fundingTxHash, "0xfund");
  assert.equal(r.scheduleId, "sched-1");
  assert.equal(r.ref, payoutRef("dec-salaries", rootOf(list).toLowerCase()));
  assert.deepEqual(await deps.store.get("sched-1"), r);
  const t = r.timings!;
  assert.ok(t.totalMs >= t.checksMs + t.vaultFundingMs + t.hinkalDepositMs - 1, JSON.stringify(t));
});

test("USDT the agent already holds is used first", async () => {
  const { deps, calls } = setup({ agentUsdt: 3n * E18 });
  await payPrivately(deps, { payments: [{ to: ALICE, amount: "10" }] });
  assert.equal(calls.vaultPays[0].amount, GROSS_10 - 3n * E18);

  const covered = setup({ agentUsdt: 20n * E18 });
  const r = await payPrivately(covered.deps, { payments: [{ to: ALICE, amount: "10" }] });
  assert.equal(covered.calls.vaultPays.length, 0);
  assert.equal(r.fundingTxHash, undefined);
});

test("a wallet that isn't on the owner's list stops the whole payout", async () => {
  const { deps, calls } = setup();
  await assert.rejects(
    payPrivately(deps, { payments: [{ to: ALICE, amount: "1" }, { to: EVE, amount: "1" }] }),
    (e: PayoutError) => e.problems.some((p) => p.includes(EVE)),
  );
  assert.equal(calls.vaultPays.length + calls.hinkal.length, 0);
});

test("a list that doesn't match the vault's root, or no root at all, pays nothing", async () => {
  for (const root of [salt(42), `0x${"0".repeat(64)}`]) {
    const { deps, calls } = setup({ root });
    await assert.rejects(payPrivately(deps, { payments: [{ to: ALICE, amount: "1" }] }), PayoutError);
    assert.equal(calls.vaultPays.length + calls.hinkal.length, 0);
  }
});

test("vault caps, pause, expiry and an unlisted agent wallet each stop it", async () => {
  const cases: [Parameters<typeof setup>[0], RegExp][] = [
    [{ budget: { perPayment: E18 } }, /cap per payment/],
    [{ budget: { available: E18 } }, /left today/],
    [{ budget: { vaultBalance: E18 } }, /vault holds only/],
    [{ budget: { paused: true } }, /paused/],
    [{ budget: { expired: true } }, /expired/],
    [{ budget: { active: false } }, /active agent/],
    [{ budget: { perDay: 0n } }, /isn't on this agent's list/],
    [{ agentListed: false }, /agent's own wallet/],
    [{ gas: 0n }, /BNB for gas/],
  ];
  for (const [over, why] of cases) {
    const { deps, calls } = setup(over);
    await assert.rejects(payPrivately(deps, { payments: [{ to: ALICE, amount: "10" }] }), (e: PayoutError) =>
      e.problems.some((p) => why.test(p)),
    );
    assert.equal(calls.vaultPays.length + calls.hinkal.length, 0, String(why));
  }
});

test("a quote reads only, and bad input is refused before any read", async () => {
  const { deps, calls } = setup({ budget: { available: E18 } });
  const q = await quotePayout(deps, { payments: [{ to: ALICE, amount: "10" }] });
  assert.equal(q.gross, GROSS_10);
  assert.ok(q.problems.length > 0);
  assert.equal(calls.vaultPays.length + calls.hinkal.length, 0);

  const bad: [unknown, RegExp][] = [
    [[], /at least one/],
    [[{ to: "0x12", amount: "1" }], /not a wallet/],
    [[{ to: ALICE, amount: "0" }], /more than zero/],
    [[{ to: ALICE, amount: "1" }, { to: ALICE, amount: "2" }], /twice/],
    [[{ to: AGENT, amount: "1" }], /own wallet/],
    [Array.from({ length: 21 }, (_, i) => ({ to: `0x${(i + 1).toString(16).padStart(40, "0")}`, amount: "1" })), /At most 20/],
  ];
  for (const [payments, why] of bad) {
    await assert.rejects(quotePayout(deps, { payments } as never), why);
  }
  await assert.rejects(quotePayout(deps, { payments: [{ to: ALICE, amount: "1" }], spreadMinutes: 0 }), /Spread/);
});

test("the same order id can't be paid twice", async () => {
  const { deps, calls } = setup();
  await payPrivately(deps, { orderId: "once", payments: [{ to: ALICE, amount: "1" }] });
  await assert.rejects(payPrivately(deps, { orderId: "once", payments: [{ to: ALICE, amount: "1" }] }), /already paid/);
  assert.equal(calls.hinkal.length, 1);
});

