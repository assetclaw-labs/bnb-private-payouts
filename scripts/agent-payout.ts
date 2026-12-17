// The full agent payout on BNB Chain mainnet: the owner's vault pays the agent within its caps,
// the agent puts the total into Hinkal's shielded pool, and Hinkal's relayer pays each wallet.
// This is the same code the MCP server runs for pay_privately (src/payout.ts).
//
//   MODE=check  reads the vault, the list and Hinkal's fee and says what a payout would do. Sends nothing.
//   MODE=pay    makes the payout. Needs CONFIRM=SEND.
//
// Env: AGENT_PRIVATE_KEY, VAULT_ADDRESS, RECIPIENT_LIST (path to the owner's list file with salts),
// AMOUNT_EACH (one USDT amount for every wallet on the list, or one per wallet in list order),
// SPREAD_MINUTES (optional), NYM, PROVE_LOCALLY, BSC_RPC_URL, CONFIRM.
//
// The key is never printed. Neither are the wallets on the list: they are the private part. The
// payout transactions themselves are public on BscScan, as every Hinkal payout is.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import type * as EthersNs from "ethers";
import { MAX_TEST_TOTAL_USDT, USDT_BSC } from "../src/config.ts";
import { depsFromEnv } from "../src/mcp.ts";
import { PayoutError, payPrivately, quotePayout, type PayoutRequest } from "../src/payout.ts";
import { formatAmount, parseAmount } from "../src/plan.ts";
import { parseList } from "../src/recipients.ts";

const { ethers } = createRequire(import.meta.url)("ethers") as typeof EthersNs;
const SCAN = "https://bscscan.com";

const lines: string[] = [];
const timings: [string, number][] = [];
function log(line = "") {
  console.log(line);
  lines.push(line);
}
function finish(summary: Record<string, unknown>, code: number): never {
  if (timings.length) {
    log("");
    log("| Step | Time |");
    log("|---|---|");
    for (const [name, ms] of timings) log(`| ${name} | ${(ms / 1000).toFixed(1)} s |`);
  }
  writeFileSync(
    "run-summary.json",
    JSON.stringify({ ...summary, timingsMs: Object.fromEntries(timings) }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2),
  );
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  process.exit(code);
}

/** One amount for every wallet, or one per wallet in list order. */
export function amountsFor(raw: string | undefined, count: number): string[] {
  const parts = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) throw new PayoutError(["Give an amount in AMOUNT_EACH."]);
  if (parts.length !== 1 && parts.length !== count)
    throw new PayoutError([`Give one amount, or one per wallet on the list (${count}); got ${parts.length}.`]);
  const amounts = parts.length === 1 ? Array(count).fill(parts[0]) : parts;
  let total = 0n;
  for (const a of amounts) total += parseAmount(a, USDT_BSC.decimals);
  if (total > parseAmount(String(MAX_TEST_TOTAL_USDT), USDT_BSC.decimals))
    throw new PayoutError([`This test pays at most ${MAX_TEST_TOTAL_USDT} USDT in total.`]);
  return amounts;
}

async function main() {
  const mode = (process.env.MODE ?? "check").trim();
  if (mode !== "check" && mode !== "pay") throw new PayoutError(['MODE must be "check" or "pay".']);
  if (mode === "pay" && process.env.CONFIRM !== "SEND") throw new PayoutError(["A payout needs CONFIRM set to SEND. Run check first."]);
  const vaultAddress = process.env.VAULT_ADDRESS?.trim() ?? "";
  if (!ethers.isAddress(vaultAddress)) throw new PayoutError(["VAULT_ADDRESS is not a wallet address."]);
  if (!process.env.RECIPIENT_LIST) throw new PayoutError(["The RECIPIENT_LIST secret is empty."]);

  let list;
  const listText = readFileSync(process.env.RECIPIENT_LIST, "utf8").trim();
  if (/^0x[0-9a-fA-F]*$/.test(listText))
    throw new PayoutError([
      "The RECIPIENT_LIST secret holds the fingerprint, not the list. Paste the whole recipients.json file there instead (it starts with {). The fingerprint goes on the vault page.",
    ]);
  try {
    list = parseList(JSON.parse(listText));
  } catch (e) {
    throw new PayoutError([`The RECIPIENT_LIST secret isn't a recipient list the demo page made. (${(e as Error).message})`]);
  }
  const amounts = amountsFor(process.env.AMOUNT_EACH, list.recipients.length);
  const spread = process.env.SPREAD_MINUTES?.trim();
  const req: PayoutRequest = {
    payments: list.recipients.map((r, i) => ({ to: r.address, amount: amounts[i] })),
    ...(spread && spread !== "0" ? { spreadMinutes: Number(spread) } : {}),
  };

  const nymOn = (process.env.NYM ?? "off").toLowerCase() === "on";
  log(`## Agent payout on BNB Chain: ${mode}`);
  log(`- Vault: ${SCAN}/address/${ethers.getAddress(vaultAddress)}`);
  log(`- Wallets on the private list: ${list.recipients.length} (not shown here)`);
  log(`- Network: ${nymOn ? "through Nym's mixnet" : "direct"}`);

  let t = Date.now();
  const deps = await depsFromEnv({ ...process.env, VAULT_ADDRESS: vaultAddress })();
  timings.push([nymOn ? "Connect to Nym and sign in to Hinkal" : "Sign in to Hinkal", Date.now() - t]);
  log(`- Agent wallet: ${SCAN}/address/${deps.hinkal.agentAddress}`);

  t = Date.now();
  let q;
  try {
    q = await quotePayout(deps, req);
  } catch (e) {
    if (e instanceof PayoutError) throw e;
    throw new PayoutError([`Couldn't read the vault on BNB Chain mainnet. Check the vault address. (${(e as Error).message})`]);
  }
  timings.push(["Check the list, the vault's caps and Hinkal's fee", Date.now() - t]);
  const f = (v: bigint) => `${formatAmount(v, USDT_BSC.decimals)} USDT`;
  log(`- Paying ${f(q.total)} to ${q.payments.length} wallet(s); ${f(q.gross)} with Hinkal's fee`);
  log(`- The agent wallet holds ${f(q.agentBalance)}; the vault would pay it ${f(q.pullFromVault)}`);
  log(`- Vault: ${f(q.budget.vaultBalance)} held, ${f(q.budget.perPayment)} cap per payment, ${f(q.budget.available)} left today`);

  const problems = [...q.problems];
  if (q.pullFromVault === 0n)
    problems.push(
      "The agent wallet already holds enough USDT, so the vault wouldn't be used. Move the agent wallet's USDT into the vault first, so the payout comes from the vault.",
    );
  const summary: Record<string, unknown> = {
    mode,
    chainId: 56,
    vault: vaultAddress,
    agent: deps.hinkal.agentAddress,
    wallets: q.payments.length,
    total: formatAmount(q.total, USDT_BSC.decimals),
    gross: formatAmount(q.gross, USDT_BSC.decimals),
    fromVault: formatAmount(q.pullFromVault, USDT_BSC.decimals),
    problems,
  };
  if (problems.length) {
    log("");
    log("It can't pay yet:");
    for (const p of problems) log(`- ${p}`);
    finish(summary, 1);
  }
  if (mode === "check") {
    log("");
    log("Every check passed. Nothing was sent. Run it again with mode pay to make the payout.");
    finish(summary, 0);
  }

  log("");
  const record = await payPrivately(deps, req);
  if (record.timings) {
    timings.push(["Vault pays the agent", record.timings.vaultFundingMs]);
    timings.push(["Agent puts the total into Hinkal", record.timings.hinkalDepositMs]);
  }
  if (record.fundingTxHash) log(`- Vault pays the agent: ${SCAN}/tx/${record.fundingTxHash}`);
  log(`- Agent puts the total into Hinkal's pool: ${SCAN}/tx/${record.depositTxHash}`);
  summary.fundingTxHash = record.fundingTxHash;
  summary.depositTxHash = record.depositTxHash;
  summary.scheduleId = record.scheduleId;

  const sentAt = Date.now();
  // Waits up to 20 minutes for Hinkal's relayer. With a longer spread it stops waiting and Hinkal pays later.
  const deadline = Math.min(q.completeBy ? q.completeBy * 1000 + 5 * 60_000 : sentAt + 15 * 60_000, sentAt + 20 * 60_000);
  const doneAt = new Map<number, number>();
  const done = (x: string) => x === "completed" || x === "failed" || x === "deposit_failed";
  while (Date.now() < deadline) {
    const st = (await deps.hinkal.status(record.scheduleId)) as { transactions: { status: string; txHash?: string }[] };
    st.transactions.forEach((x, i) => {
      if (done(x.status) && !doneAt.has(i)) doneAt.set(i, Date.now() - sentAt);
    });
    if (st.transactions.every((x) => done(x.status))) {
      st.transactions.forEach((_x, i) => timings.push([`Hinkal's relayer pays wallet ${i + 1} (after the deposit)`, doneAt.get(i) ?? 0]));
      st.transactions.forEach((x, i) =>
        log(`- Hinkal's relayer pays wallet ${i + 1}, ${x.status}: ${x.txHash ? `${SCAN}/tx/${x.txHash}` : "no transaction"}`),
      );
      summary.payoutTxHashes = st.transactions.map((x) => x.txHash ?? null);
      finish(summary, st.transactions.every((x) => x.status === "completed") ? 0 : 1);
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  log("- Hinkal hasn't finished paying yet. It may pay later; check the deposit on BscScan.");
  finish(summary, 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    const msg = e instanceof PayoutError ? e.message : `Stopped: ${(e as Error).message}`;
    log(msg);
    if (!(e instanceof PayoutError))
      log("If it stopped after the vault paid the agent, that USDT is in the agent wallet. Check BscScan before running again.");
    finish({ error: msg }, 1);
  });
}
