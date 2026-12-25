#!/usr/bin/env node
// MCP server that lets an AI agent pay a list of wallets privately on BNB Smart Chain, from
// the owner's AgentBudgetVault, through Hinkal.
//
// Configuration comes from the environment:
//   AGENT_PRIVATE_KEY  the agent's own key, not the owner's; the vault caps what it can take
//   VAULT_ADDRESS      the owner's vault on BNB Smart Chain
//   RECIPIENT_LIST     path to the owner's private recipient list (JSON with salts)
//   PAYOUT_STORE       where finished payouts are recorded (default ./payouts.json)
//   BSC_RPC_URL        optional; a public BSC RPC by default
//   PROVE_LOCALLY      "false" to let Hinkal's server make the proofs; local by default
//   NYM                "on" sends the agent's RPC and Hinkal calls through Nym's mixnet; off by default
//   HINKAL_PREFETCH    proof circuits checked at startup when proving locally with Nym on
//                      (default "1x2x1,2x2x1"; "all", or "none" to skip)
//
// Warm start: the server connects to Nym and signs in to Hinkal as soon as it starts, so the
// first payout doesn't wait for either. It also checks that Hinkal's proof files are on disk.
//
// The server can't change the vault's limits, its recipient lists or withdraw from it.

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type * as EthersNs from "ethers";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DEFAULT_BSC_RPC, MAX_PAYOUT_RECIPIENTS, MAX_SPREAD_MINUTES, USDT_BSC } from "./config.ts";
import { PAYOUT_CIRCUITS } from "./circuits.ts";
import { connect, hinkalPort } from "./hinkal.ts";
import { type PayoutDeps, PayoutError, payPrivately, quotePayout } from "./payout.ts";
import { formatAmount } from "./plan.ts";
import { parseList, RecipientListError } from "./recipients.ts";
import { fileStore } from "./store.ts";
import { ethersVault } from "./vault.ts";
import { nymSettingsFromEnv, useNymIfOn } from "./nym.ts";
import { type VolumeRow, volumeTotals } from "./volume.ts";

const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an 0x address");
const amount = z.string().regex(/^\d+(\.\d+)?$/, "an amount like 12.5");

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const failure = (s: string) => ({ content: [{ type: "text" as const, text: s }], isError: true });

async function guarded(fn: () => Promise<string>) {
  try {
    return text(await fn());
  } catch (e) {
    if (e instanceof PayoutError) return failure(`Not paid: ${e.message}`);
    if (e instanceof RecipientListError) return failure(`Recipient list problem: ${e.message}`);
    const msg = e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message : String(e);
    return failure(`Failed: ${msg}`);
  }
}

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

export function createServer(getDeps: () => Promise<PayoutDeps>): McpServer {
  const server = new McpServer({ name: "bnb-private-payouts", version: "0.5.0" });

  server.registerTool(
    "pay_privately",
    {
      title: "Pay wallets privately",
      description:
        `Pays up to ${MAX_PAYOUT_RECIPIENTS} wallets on the owner's private list in USDT on BNB Smart Chain, from the owner's vault, through Hinkal's shielded pool, so the payer and the recipients aren't linked on-chain. ` +
        "Amounts are whole USDT (for example 12.5), and each wallet gets exactly its amount; Hinkal's fee is added on top. " +
        "Use dry_run first: it shows the cost and any rule that would stop the payout, and sends nothing.",
      inputSchema: {
        payments: z
          .array(z.object({ to: address, amount }))
          .min(1)
          .max(MAX_PAYOUT_RECIPIENTS),
        order_id: z.string().min(1).max(100).optional().describe("Your own id for this payout; one payout per id"),
        spread_minutes: z
          .number()
          .int()
          .min(1)
          .max(MAX_SPREAD_MINUTES)
          .optional()
          .describe("Let Hinkal pay the wallets at different times within this many minutes"),
        dry_run: z.boolean().default(false).describe("True: check and price only, send nothing"),
      },
      annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    ({ payments, order_id, spread_minutes, dry_run }) =>
      guarded(async () => {
        const deps = await getDeps();
        const req = { payments, orderId: order_id, spreadMinutes: spread_minutes };
        const d = deps.token.decimals;
        const f = (v: bigint) => `${formatAmount(v, d)} ${deps.token.symbol}`;
        if (dry_run) {
          const q = await quotePayout(deps, req);
          return json({
            ok: q.problems.length === 0,
            problems: q.problems,
            orderId: q.orderId,
            wallets: q.payments.length,
            recipientsGet: f(q.total),
            costWithFees: f(q.gross),
            agentAlreadyHolds: f(q.agentBalance),
            takenFromVault: f(q.pullFromVault),
            leftInVaultToday: f(q.budget.available),
            hinkalFee: { flatPerWallet: f(q.fee.flatFee), percent: Number(q.fee.variableRate) / 100 },
          });
        }
        const r = await payPrivately(deps, req);
        return json({ paid: true, ...r, bscscan: `https://bscscan.com/tx/${r.depositTxHash}` });
      }),
  );

  server.registerTool(
    "payout_status",
    {
      title: "Check a private payout",
      description: "Shows a payout made with pay_privately and how far Hinkal's relayer has got paying it.",
      inputSchema: { id: z.string().min(1).describe("The order id, or the schedule id pay_privately returned") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ id }) =>
      guarded(async () => {
        const deps = await getDeps();
        const r = await deps.store.get(id);
        if (!r) return `No payout found for ${id}.`;
        if (!r.scheduleId) return json({ ...r, note: "Hinkal never confirmed this payout's deposit, so it may or may not have gone out. Check the agent wallet on BscScan." });
        const status = await deps.hinkal.status(r.scheduleId);
        return json({ ...r, hinkal: status });
      }),
  );

  server.registerTool(
    "payout_volume",
    {
      title: "Payout volume",
      description:
        "Totals of the payouts this agent has made: how many, how many wallets, the amount paid and the fees, overall and per day. " +
        "Lists no wallet addresses, so the totals can be shared.",
      inputSchema: { days: z.number().int().min(1).max(366).default(30).describe("How many recent days to list one by one") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ days }) =>
      guarded(async () => {
        const deps = await getDeps();
        const v = volumeTotals(await deps.store.all(), () => deps.token.decimals);
        const name = (t: string) => (t === deps.token.address.toLowerCase() ? deps.token.symbol : t);
        const show = (r: VolumeRow) => ({ ...r, token: name(r.token) });
        return json({ totals: v.totals.map(show), byDay: v.byDay.slice(0, days).map(show) });
      }),
  );

  return server;
}

/** Builds the real dependencies once, on the first tool call, so the server starts fast. */
export function depsFromEnv(env = process.env): () => Promise<PayoutDeps> {
  let pending: Promise<PayoutDeps> | undefined;
  return () =>
    (pending ??= (async () => {
      const { AGENT_PRIVATE_KEY, VAULT_ADDRESS, RECIPIENT_LIST } = env;
      if (!AGENT_PRIVATE_KEY || !VAULT_ADDRESS || !RECIPIENT_LIST)
        throw new Error("Set AGENT_PRIVATE_KEY, VAULT_ADDRESS and RECIPIENT_LIST.");
      if (!ethers.isAddress(VAULT_ADDRESS)) throw new Error("VAULT_ADDRESS is not an address.");
      const list = parseList(JSON.parse(await readFile(RECIPIENT_LIST, "utf8")));
      // NYM=on: the agent's RPC and Hinkal calls go through Nym's mixnet. It fails rather than go direct.
      const tunnel = await useNymIfOn(env);
      const proveRemotely = (env.PROVE_LOCALLY ?? "true").toLowerCase() === "false";
      const session = await connect({
        rpcUrl: env.BSC_RPC_URL || DEFAULT_BSC_RPC,
        privateKey: AGENT_PRIVATE_KEY,
        proveRemotely,
      });
      // Proof files: Nym's mixnet is far too slow for them (40 MB took over 15 minutes in our check),
      // so they are a one-time setup download (npm run fetch-circuits with NYM=off). At start the
      // agent checks they are on disk and says which are missing, instead of a slow download.
      const expected = prefetchList(env.HINKAL_PREFETCH);
      if (tunnel?.circuits && !proveRemotely && expected.length) {
        const missing = tunnel.circuits.missing(expected);
        if (missing.length)
          console.error(
            `Hinkal's proof files for ${missing.join(", ")} aren't in ${tunnel.circuits.dir}. A payout that needs one ` +
              `will download it through Nym, which is very slow. Run "NYM=off npm run fetch-circuits" once first.`,
          );
      }
      return {
        vault: ethersVault(VAULT_ADDRESS, session.wallet),
        hinkal: hinkalPort(session),
        list,
        store: fileStore(env.PAYOUT_STORE || "payouts.json"),
        token: { address: USDT_BSC.address, symbol: USDT_BSC.symbol, decimals: USDT_BSC.decimals },
      };
    })().catch((e) => {
      pending = undefined;
      throw e;
    }));
}

/** Proof circuits checked at start: every circuit a payout can use by default; "all"; "none"; or a list. */
export function prefetchList(raw: string | undefined): string[] | "all" {
  if (raw === undefined) return [...PAYOUT_CIRCUITS];
  const v = raw.trim();
  if (v === "all") return "all";
  if (v === "" || v === "none") return [];
  return v.split(/[\s,]+/).filter(Boolean);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // stdout carries the MCP protocol, and Nym's tunnel writes its own log lines with console.log.
  console.log = console.info = console.debug = console.error;
  nymSettingsFromEnv(); // a bad NYM value stops the server here, before it starts
  const getDeps = depsFromEnv();
  const t0 = Date.now();
  getDeps().then(
    () => console.error(`Ready in ${((Date.now() - t0) / 1000).toFixed(1)} s.`),
    (e) => console.error(`Warm start failed; it will be retried on the first tool call: ${(e as Error).message}`),
  );
  const server = createServer(getDeps);
  await server.connect(new StdioServerTransport());
}
