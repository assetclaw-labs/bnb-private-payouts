// Week 1 test: can a self-custodied wallet pay a few people privately through Hinkal on
// BNB Smart Chain mainnet?
//
//   MODE=check            read-only: sign in to Hinkal, show balances and today's fee. Sends nothing.
//   MODE=send             Path A: one deposit, Hinkal's relayer pays each recipient on a schedule.
//   MODE=shield-withdraw  Path B: shield into this wallet's private balance, then one withdrawal each.
//
// Env: BSC_TEST_KEY (required, a throwaway wallet), BSC_RPC_URL, RECIPIENTS, AMOUNT_EACH (USDT),
// PROVE_LOCALLY (default true), CONFIRM (must be "SEND" for either send mode),
// NYM (on or off, default off: on sends the RPC and Hinkal API calls through Nym's mixnet).
// The key is never printed or written anywhere.

import { appendFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import type * as EthersNs from "ethers";
import { BSC_CHAIN_ID, DEFAULT_BSC_RPC, HINKAL_BSC, USDT_BSC } from "../src/config.ts";
import {
  connect,
  privateUsdtBalance,
  publicBalances,
  readiness,
  scheduleStatus,
  sendViaSchedule,
  sendViaShield,
  type SendResult,
} from "../src/hinkal.ts";
import { formatAmount, grossNeeded, makePlan, PlanError } from "../src/plan.ts";
import { useNymIfOn } from "../src/nym.ts";

const { ethers } = createRequire(import.meta.url)("ethers") as typeof EthersNs;

const MIN_BNB_FOR_GAS = ethers.parseEther("0.0005");
const SCAN = "https://bscscan.com/tx/";

const lines: string[] = [];
// How long each step took, in milliseconds, shown at the end and kept in run-summary.json.
const timings: [string, number][] = [];
async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    return await work();
  } finally {
    timings.push([name, Date.now() - t0]);
  }
}
/** Stops waiting after `minutes` with a plain message, instead of hanging until the job's own limit. */
function withLimit<T>(work: Promise<T>, minutes: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), minutes * 60_000);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
function logTimings() {
  if (!timings.length) return;
  log("");
  log("| Step | Time |");
  log("|---|---|");
  for (const [name, ms] of timings) log(`| ${name} | ${(ms / 1000).toFixed(1)} s |`);
}
function log(line = "") {
  console.log(line);
  lines.push(line);
}

function finish(summary: Record<string, unknown>, code: number): never {
  logTimings();
  summary = { ...summary, timingsMs: Object.fromEntries(timings) };
  writeFileSync("run-summary.json", JSON.stringify(summary, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  process.exit(code);
}

async function main() {
  const key = process.env.BSC_TEST_KEY?.trim();
  if (!key) throw new PlanError("BSC_TEST_KEY is not set. Add it as a GitHub secret for the test wallet.");
  const address = new ethers.Wallet(key).address;

  const plan = makePlan({
    mode: process.env.MODE,
    recipients: process.env.RECIPIENTS,
    amountEach: process.env.AMOUNT_EACH,
    decimals: USDT_BSC.decimals,
    self: address,
  });
  if (plan.mode !== "check" && process.env.CONFIRM !== "SEND") {
    throw new PlanError('A send needs CONFIRM set to SEND. Run MODE=check first.');
  }

  const proveRemotely = (process.env.PROVE_LOCALLY ?? "true").toLowerCase() === "false";
  const fmt = (v: bigint) => formatAmount(v, USDT_BSC.decimals);

  log(`## Hinkal on BNB Chain: ${plan.mode}`);
  log(`- Test wallet: ${address}`);
  log(`- Hinkal contract (from the SDK): ${HINKAL_BSC.hinkal}`);
  log(`- Proofs made: ${proveRemotely ? "in Hinkal's enclave" : "on this machine"}`);

  const tunnel = await step("Connect to Nym", () => useNymIfOn());
  if (!tunnel) timings.pop();
  const fastNym = (process.env.NYM_FAST ?? "").toLowerCase();
  log(`- Network: ${tunnel ? `through Nym's mixnet${["on", "true", "1", "yes"].includes(fastNym) ? ", fast mode" : ""}` : "direct"}`);
  if (tunnel?.snapshot) {
    const { bytes, ms, source, ageHours } = tunnel.snapshot;
    log(
      source === "disk"
        ? `- Hinkal's public pool snapshot for BNB Chain: ${(bytes / 1e6).toFixed(1)} MB, read from disk (saved ${(ageHours ?? 0).toFixed(1)} h ago at setup), no network call`
        : `- Hinkal's public pool snapshot for BNB Chain: ${(bytes / 1e6).toFixed(1)} MB, fetched directly before Nym in ${(ms / 1000).toFixed(1)} s`,
    );
  }
  if (tunnel?.proofFiles) {
    const { total, downloaded } = tunnel.proofFiles;
    const mb = downloaded.reduce((a, d) => a + d.bytes, 0) / 1e6;
    const secs = downloaded.reduce((a, d) => a + d.ms, 0) / 1000;
    log(
      downloaded.length
        ? `- Hinkal's proof files for a payout: ${total} on disk; ${downloaded.length} were missing and fetched directly before Nym (${mb.toFixed(1)} MB in ${secs.toFixed(1)} s)`
        : `- Hinkal's proof files for a payout: all ${total} already on disk`,
    );
  }

  const signInLimitMin = Number(process.env.SIGN_IN_LIMIT_MIN || 8);
  const s = await step("Sign in to Hinkal", () =>
    withLimit(
      connect({ rpcUrl: process.env.BSC_RPC_URL || DEFAULT_BSC_RPC, privateKey: key, proveRemotely }),
      signInLimitMin,
      `Signing in to Hinkal took over ${signInLimitMin} minutes${tunnel ? " through Nym" : ""}, so the run stopped. ` +
        `Nothing was sent.${tunnel ? " Run it again with Nym off to make the payout." : ""}`,
    ),
  );
  const [pub, priv, ready] = await step("Read balances and Hinkal's fee", () =>
    Promise.all([publicBalances(s), privateUsdtBalance(s), readiness(s)]),
  );

  log(`- Hinkal supports BNB Chain: ${ready.chainSupported ? "yes" : "no"}`);
  log(`- Receive addresses on BNB Chain: ${ready.receiveAddressSupported ? "yes" : "no"}`);
  log(`- Public balance: ${ethers.formatEther(pub.bnb)} BNB, ${fmt(pub.usdt)} USDT`);
  log(`- Private (Hinkal) balance: ${fmt(priv)} USDT`);
  if (ready.fee) {
    log(`- Fee today: flat ${fmt(ready.fee.flatFee)} USDT per payout + ${Number(ready.fee.variableRate) / 100}%`);
  } else {
    log(`- Fee lookup failed: ${ready.feeError}`);
  }

  const summary: Record<string, unknown> = { mode: plan.mode, wallet: address, chainId: BSC_CHAIN_ID, publicBalances: pub, privateUsdt: priv, readiness: ready };

  if (plan.mode === "check") {
    log("");
    log("Nothing was sent.");
    finish(summary, ready.chainSupported ? 0 : 1);
  }

  if (!ready.chainSupported) throw new Error("Hinkal does not list BNB Chain for this wallet. Nothing was sent.");
  if (!ready.fee) throw new Error("Couldn't read Hinkal's fee, so nothing was sent.");
  const gross = grossNeeded(plan, ready.fee);
  log("");
  const same = plan.amounts.every((a) => a === plan.amounts[0]);
  log(
    same
      ? `Paying ${plan.recipients.length} wallet(s) ${fmt(plan.amounts[0])} USDT each; about ${fmt(gross)} USDT with fees.`
      : `Paying ${plan.recipients.length} wallets ${plan.amounts.map(fmt).join(", ")} USDT, in recipient order; about ${fmt(gross)} USDT with fees.`,
  );
  if (pub.bnb < MIN_BNB_FOR_GAS) throw new Error(`The wallet needs at least ${ethers.formatEther(MIN_BNB_FOR_GAS)} BNB for gas. Nothing was sent.`);
  // Small margin for a fee that moves between quote and send.
  if (pub.usdt < gross + gross / 50n) throw new Error(`The wallet needs about ${fmt(gross + gross / 50n)} USDT. Nothing was sent.`);

  let result: SendResult;
  try {
    result = await step(plan.mode === "send" ? "Hinkal deposit (sent by the agent)" : "Hinkal deposit and withdrawals", () =>
      plan.mode === "send" ? sendViaSchedule(s, plan) : sendViaShield(s, plan, ready.fee!),
    );
    const files = tunnel?.circuits?.downloads ?? [];
    if (files.length) log(`- Proof files downloaded through Nym this run: ${files.map((f) => f.file).join(", ")}`);
  } catch (e) {
    log(`The send failed: ${(e as Error).message}`);
    log("Check the wallet on BscScan before running again; a deposit may have gone through.");
    finish({ ...summary, error: (e as Error).message }, 1);
  }
  summary.result = result;
  log(`- Deposit: ${SCAN}${result.depositTxHash}`);
  for (const h of result.withdrawTxHashes) log(`- Payout: ${SCAN}${h}`);

  if (result.scheduleId) {
    log(`- Hinkal schedule: ${result.scheduleId}`);
    const deadline = Date.now() + 15 * 60_000;
    const sentAt = Date.now();
    const doneAt = new Map<number, number>();
    let last = "";
    while (Date.now() < deadline) {
      const st = await scheduleStatus(s, result.scheduleId);
      const states = st.transactions.map((t) => t.status);
      states.forEach((x, i) => {
        if ((x === "completed" || x === "failed" || x === "deposit_failed") && !doneAt.has(i)) doneAt.set(i, Date.now() - sentAt);
      });
      last = states.join(", ");
      if (states.every((x) => x === "completed" || x === "failed" || x === "deposit_failed")) {
        st.transactions.forEach((_t, i) => timings.push([`Hinkal's relayer pays wallet ${i + 1} (after the deposit, checked every 5 s)`, doneAt.get(i) ?? 0]));
        for (const t of st.transactions) log(`- Payout ${t.status}: ${t.txHash ? SCAN + t.txHash : "no transaction"}`);
        summary.schedule = st;
        finish(summary, states.every((x) => x === "completed") ? 0 : 1);
      }
      await new Promise((r) => setTimeout(r, 5_000));
    }
    log(`- Still running after 15 minutes: ${last}. Hinkal may pay later; check BscScan.`);
  }
  finish(summary, 0);
}

main().catch((e) => {
  const msg = e instanceof PlanError ? e.message : `Stopped: ${(e as Error).message}`;
  log(msg);
  finish({ error: msg }, 1);
});
