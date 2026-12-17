import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PAYOUT_CIRCUITS } from "../src/circuits.ts";
import { createServer, prefetchList } from "../src/mcp.ts";
import type { PayoutDeps } from "../src/payout.ts";
import { parseList, rootOf } from "../src/recipients.ts";
import { memoryStore } from "../src/store.ts";

const AGENT = "0xA6E0000000000000000000000000000000000001";
const ALICE = "0x1111111111111111111111111111111111111111";
const E18 = 10n ** 18n;

function deps(sent: unknown[]): PayoutDeps {
  const list = parseList({ recipients: [{ address: ALICE, salt: `0x${"1".padStart(64, "0")}` }] });
  return {
    list,
    store: memoryStore(),
    token: { address: "0x55d398326f99059fF775485246999027B3197955", symbol: "USDT", decimals: 18 },
    now: () => 1_800_000_000,
    vault: {
      address: "0xFA17000000000000000000000000000000000002",
      budget: async () => ({
        active: true,
        expiresAt: 2_000_000_000,
        expired: false,
        paused: false,
        perPayment: 50n * E18,
        perDay: 100n * E18,
        available: 100n * E18,
        vaultBalance: 100n * E18,
      }),
      isAllowedRecipient: async () => true,
      privateRecipientsRoot: async () => rootOf(list),
      pay: async (...a) => {
        sent.push(["vault", ...a]);
        return "0xfund";
      },
    },
    hinkal: {
      agentAddress: AGENT,
      fee: async () => ({ flatFee: 0n, variableRate: 25n }),
      agentTokenBalance: async () => 0n,
      agentGasBalance: async () => E18,
      depositAndPay: async (...a) => {
        sent.push(["hinkal", ...a]);
        return { depositTxHash: "0xdeposit", scheduleId: "sched-9" };
      },
      status: async () => ({ status: "completed" }),
    },
  };
}

async function connected(sent: unknown[]) {
  const d = deps(sent);
  const server = createServer(async () => d);
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const body = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as { text: string }[])[0].text;

test("the agent sees exactly three tools", async () => {
  const client = await connected([]);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["pay_privately", "payout_status", "payout_volume"]);
});

test("a dry run prices the payout and sends nothing", async () => {
  const sent: unknown[] = [];
  const client = await connected(sent);
  const r = await client.callTool({ name: "pay_privately", arguments: { payments: [{ to: ALICE, amount: "4" }], dry_run: true } });
  const q = JSON.parse(body(r));
  assert.equal(q.ok, true);
  assert.equal(q.recipientsGet, "4 USDT");
  assert.equal(q.costWithFees, "4.010025062656641605 USDT");
  assert.equal(sent.length, 0);
});

test("a payout runs, can be looked up, and a stranger is refused with a reason", async () => {
  const sent: unknown[] = [];
  const client = await connected(sent);
  const paid = await client.callTool({ name: "pay_privately", arguments: { order_id: "o1", payments: [{ to: ALICE, amount: "4" }] } });
  assert.equal(paid.isError, undefined);
  assert.equal(JSON.parse(body(paid)).scheduleId, "sched-9");
  assert.equal(sent.length, 2);

  const status = JSON.parse(body(await client.callTool({ name: "payout_status", arguments: { id: "o1" } })));
  assert.equal(status.hinkal.status, "completed");

  const refused = await client.callTool({
    name: "pay_privately",
    arguments: { payments: [{ to: "0x3333333333333333333333333333333333333333", amount: "1" }] },
  });
  assert.equal(refused.isError, true);
  assert.match(body(refused), /^Not paid: Not on the owner's list/);
  assert.equal(sent.length, 2);

  const vol = body(await client.callTool({ name: "payout_volume", arguments: {} }));
  const v = JSON.parse(vol);
  assert.equal(v.totals[0].payouts, 1);
  assert.equal(v.totals[0].walletsPaid, 1);
  assert.equal(v.totals[0].paid, "4");
  assert.equal(v.totals[0].token, "USDT");
  assert.equal(v.totals[0].chainId, 56);
  assert.ok(!vol.toLowerCase().includes(ALICE.toLowerCase().slice(2)), "volume must not list recipients");
});

test("proof circuits to load at startup", () => {
  assert.deepEqual(prefetchList(undefined), PAYOUT_CIRCUITS);
  assert.deepEqual(prefetchList("none"), []);
  assert.equal(prefetchList("all"), "all");
  assert.deepEqual(prefetchList("1x6x1, 2x6x1"), ["1x6x1", "2x6x1"]);
});
