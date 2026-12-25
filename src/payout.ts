// A private payout from the owner's vault, paid through Hinkal on BNB Smart Chain.
//
// 1. Every recipient must be on the owner's private list, and that list must hash to the
//    vault's privateRecipientsRoot. Nothing is paid otherwise.
// 2. The vault pays the agent's own wallet what the batch costs, minus any USDT the agent
//    already holds. The vault enforces the agent's caps and only pays wallets on its
//    on-chain list, so the agent wallet itself must be on that list.
// 3. The agent deposits once into Hinkal, and Hinkal's relayer pays each recipient from the
//    pool, by a deadline if one is set. On-chain, the deposit can't be linked to the payouts.
//
// If the agent machine were compromised, the most that could reach unlisted wallets is
// what the vault lets the agent take in a day.

import { createRequire } from "node:module";
import type * as EthersNs from "ethers";
import { BSC_CHAIN_ID, MAX_PAYOUT_RECIPIENTS, MAX_SPREAD_MINUTES, MIN_GAS_WEI } from "./config.ts";
import { formatAmount, grossFor, parseAmount } from "./plan.ts";
import { type RecipientList, rootOf, unlisted } from "./recipients.ts";
import type { Budget, VaultPort } from "./vault.ts";

const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;

export interface Fee {
  flatFee: bigint;
  /** Basis points: 25 = 0.25%. */
  variableRate: bigint;
}

/** What the payout flow needs from Hinkal and the agent wallet. Tests replace it with a fake. */
export interface HinkalPort {
  agentAddress: string;
  fee(): Promise<Fee>;
  agentTokenBalance(): Promise<bigint>;
  agentGasBalance(): Promise<bigint>;
  /** One deposit, then Hinkal's relayer pays each recipient its net amount. */
  depositAndPay(amounts: bigint[], recipients: string[], completeBy?: number): Promise<{ depositTxHash: string; scheduleId: string }>;
  status(scheduleId: string): Promise<unknown>;
}

export interface PayoutRecord {
  orderId: string;
  /** "sending" while Hinkal's deposit is under way, "unknown" if it failed without a clear answer
   *  (it may still have gone through), "sent" once Hinkal confirmed it. Older records have none
   *  and count as sent. */
  state?: "sending" | "unknown" | "sent";
  /** Why the result is unknown, when it is. */
  error?: string;
  /** Chain where the recipients are paid (56, BNB Smart Chain). Volume counts a payout only here. */
  chainId?: number;
  /** keccak256(orderId, recipientsRoot), the same ref the vault's other payouts use. */
  ref: string;
  recipientsRoot: string;
  createdAt: string;
  token: string;
  payments: { to: string; amount: string }[];
  total: string;
  gross: string;
  fundedFromVault: string;
  fundingTxHash?: string;
  depositTxHash?: string;
  scheduleId?: string;
  completeBy?: string;
  /** Milliseconds each step took: checks, vault funding, Hinkal deposit, and the whole call. */
  timings?: { checksMs: number; vaultFundingMs: number; hinkalDepositMs: number; totalMs: number };
}

/** A payout Hinkal confirmed, as payPrivately returns it. */
export type SentPayout = PayoutRecord & { state: "sent"; depositTxHash: string; scheduleId: string };

/** Where payouts are kept for payout_status and the owner's later check. */
export interface PayoutStore {
  /** Adds the record, or replaces the one with the same orderId. */
  save(record: PayoutRecord): Promise<void>;
  get(orderIdOrScheduleId: string): Promise<PayoutRecord | undefined>;
  all(): Promise<PayoutRecord[]>;
}

export interface PayoutDeps {
  vault: VaultPort;
  hinkal: HinkalPort;
  list: RecipientList;
  store: PayoutStore;
  token: { address: string; symbol: string; decimals: number };
  now?: () => number;
}

export interface PayoutRequest {
  payments: { to: string; amount: string }[];
  orderId?: string;
  /** Let Hinkal's relayer spread the payouts over this many minutes. */
  spreadMinutes?: number;
}

export class PayoutError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join(" "));
    this.problems = problems;
    this.name = "PayoutError";
  }
}

export interface Quote {
  orderId: string;
  ref: string;
  recipientsRoot: string;
  payments: { to: string; amount: bigint }[];
  total: bigint;
  fee: Fee;
  gross: bigint;
  agentBalance: bigint;
  pullFromVault: bigint;
  budget: Budget;
  completeBy?: number;
  /** Empty when the payout may go ahead. */
  problems: string[];
}

const ZERO_ROOT = `0x${"0".repeat(64)}`;

export function payoutRef(orderId: string, recipientsRoot: string): string {
  const id = /^0x[0-9a-fA-F]{64}$/.test(orderId) ? orderId : ethers.keccak256(ethers.toUtf8Bytes(orderId));
  return ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32"], [id, recipientsRoot]));
}

function parsePayments(req: PayoutRequest, decimals: number, self: string): { to: string; amount: bigint }[] {
  if (!Array.isArray(req.payments) || req.payments.length === 0) throw new PayoutError(["Give at least one payment."]);
  if (req.payments.length > MAX_PAYOUT_RECIPIENTS)
    throw new PayoutError([`At most ${MAX_PAYOUT_RECIPIENTS} wallets per payout.`]);
  const seen = new Set<string>();
  return req.payments.map((p) => {
    if (!ethers.isAddress(p.to)) throw new PayoutError([`"${p.to}" is not a wallet address.`]);
    const to = ethers.getAddress(p.to);
    if (seen.has(to)) throw new PayoutError([`${to} is in this payout twice.`]);
    if (to === ethers.getAddress(self)) throw new PayoutError(["The agent can't pay its own wallet."]);
    seen.add(to);
    let amount: bigint;
    try {
      amount = parseAmount(String(p.amount), decimals);
    } catch (e) {
      throw new PayoutError([`${to}: ${(e as Error).message}`]);
    }
    return { to, amount };
  });
}

/** Works out the cost and checks every rule. Reads only; signs and sends nothing. */
export async function quotePayout(deps: PayoutDeps, req: PayoutRequest): Promise<Quote> {
  const { vault, hinkal, list, token } = deps;
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const payments = parsePayments(req, token.decimals, hinkal.agentAddress);
  const problems: string[] = [];
  const f = (v: bigint) => `${formatAmount(v, token.decimals)} ${token.symbol}`;

  let completeBy: number | undefined;
  if (req.spreadMinutes !== undefined) {
    if (!Number.isInteger(req.spreadMinutes) || req.spreadMinutes < 1 || req.spreadMinutes > MAX_SPREAD_MINUTES)
      throw new PayoutError([`Spread must be a whole number of minutes from 1 to ${MAX_SPREAD_MINUTES}.`]);
    completeBy = now() + req.spreadMinutes * 60;
  }

  const listRoot = rootOf(list).toLowerCase();
  const [vaultRoot, agentListed, budget, fee, agentBalance, gas] = await Promise.all([
    vault.privateRecipientsRoot(),
    vault.isAllowedRecipient(hinkal.agentAddress),
    vault.budget(hinkal.agentAddress, token.address),
    hinkal.fee(),
    hinkal.agentTokenBalance(),
    hinkal.agentGasBalance(),
  ]);

  if (vaultRoot.toLowerCase() === ZERO_ROOT)
    problems.push("The owner hasn't set a private recipient list on the vault yet.");
  else if (vaultRoot.toLowerCase() !== listRoot)
    problems.push("The agent's recipient list doesn't match the one the owner set on the vault.");
  const missing = unlisted(list, payments.map((p) => p.to));
  if (missing.length) problems.push(`Not on the owner's list: ${missing.join(", ")}.`);

  const total = payments.reduce((s, p) => s + p.amount, 0n);
  const gross = payments.reduce((s, p) => s + grossFor(p.amount, fee), 0n);
  const pullFromVault = gross > agentBalance ? gross - agentBalance : 0n;

  if (pullFromVault > 0n) {
    if (!agentListed) problems.push("The agent's own wallet isn't on the vault's list, so the vault can't fund it.");
    if (budget.paused) problems.push("The owner has paused the vault.");
    if (!budget.active) problems.push("This key isn't an active agent on the vault.");
    else if (budget.expired) problems.push("This agent's access to the vault has expired.");
    if (budget.perDay === 0n) problems.push(`${token.symbol} isn't on this agent's list.`);
    if (pullFromVault > budget.perPayment)
      problems.push(`It needs ${f(pullFromVault)} from the vault, over the ${f(budget.perPayment)} cap per payment.`);
    if (pullFromVault > budget.available)
      problems.push(`It needs ${f(pullFromVault)} from the vault, and only ${f(budget.available)} is left today.`);
    if (pullFromVault > budget.vaultBalance) problems.push(`The vault holds only ${f(budget.vaultBalance)}.`);
  }
  if (gas < MIN_GAS_WEI) problems.push("The agent wallet needs at least 0.0005 BNB for gas.");

  // Without an order id, the same payout asked for again on the same UTC day gets the same id,
  // so an agent retrying after an error can't pay twice.
  const day = new Date(now() * 1000).toISOString().slice(0, 10);
  const orderId =
    req.orderId?.trim() ||
    `payout-${day}-${ethers
      .keccak256(ethers.toUtf8Bytes(JSON.stringify([listRoot.toLowerCase(), payments.map((p) => [p.to.toLowerCase(), p.amount.toString()])])))
      .slice(2, 14)}`;
  return {
    orderId,
    ref: payoutRef(orderId, listRoot),
    recipientsRoot: listRoot,
    payments,
    total,
    fee,
    gross,
    agentBalance,
    pullFromVault,
    budget,
    completeBy,
    problems,
  };
}

/** Checks everything, funds the agent from the vault if needed, then pays through Hinkal. */
export async function payPrivately(deps: PayoutDeps, req: PayoutRequest): Promise<SentPayout> {
  const t0 = Date.now();
  const q = await quotePayout(deps, req);
  if (q.problems.length) throw new PayoutError(q.problems);
  const earlier = await deps.store.get(q.orderId);
  if (earlier) {
    if (earlier.state === "sending" || earlier.state === "unknown")
      throw new PayoutError([
        `Order ${q.orderId} was started before and its result is unknown, so it may already have been paid. Check the agent wallet's deposits into Hinkal on BscScan before paying it again, and if nothing went out, pay it under a new order id.`,
      ]);
    throw new PayoutError([`Order ${q.orderId} was already paid.`]);
  }

  const { token } = deps;
  let fundingTxHash: string | undefined;
  const t1 = Date.now();
  if (q.pullFromVault > 0n) fundingTxHash = await deps.vault.pay(token.address, deps.hinkal.agentAddress, q.pullFromVault);

  const base: PayoutRecord = {
    orderId: q.orderId,
    state: "sending",
    chainId: BSC_CHAIN_ID,
    ref: q.ref,
    recipientsRoot: q.recipientsRoot,
    createdAt: new Date((deps.now?.() ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    token: token.address,
    payments: q.payments.map((p) => ({ to: p.to, amount: formatAmount(p.amount, token.decimals) })),
    total: formatAmount(q.total, token.decimals),
    gross: formatAmount(q.gross, token.decimals),
    fundedFromVault: formatAmount(q.pullFromVault, token.decimals),
    ...(fundingTxHash ? { fundingTxHash } : {}),
    ...(q.completeBy ? { completeBy: new Date(q.completeBy * 1000).toISOString() } : {}),
  };
  // Saved before the deposit: if Hinkal takes it but its answer is lost, a retry of the same
  // order is refused instead of paying twice.
  await deps.store.save(base);

  const t2 = Date.now();
  let sent: { depositTxHash: string; scheduleId: string };
  try {
    sent = await deps.hinkal.depositAndPay(
      q.payments.map((p) => p.amount),
      q.payments.map((p) => p.to),
      q.completeBy,
    );
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await deps.store.save({ ...base, state: "unknown", error: error.slice(0, 300) });
    throw new PayoutError([
      `Hinkal's deposit for order ${q.orderId} failed without a clear answer (${error.slice(0, 200)}), so it may still have gone through. It is saved as unknown and won't be paid again under this order id. Check BscScan before paying it under a new one.`,
    ]);
  }
  const t3 = Date.now();
  const record: SentPayout = {
    ...base,
    state: "sent",
    depositTxHash: sent.depositTxHash,
    scheduleId: sent.scheduleId,
    timings: { checksMs: t1 - t0, vaultFundingMs: t2 - t1, hinkalDepositMs: t3 - t2, totalMs: t3 - t0 },
  };
  await deps.store.save(record);
  return record;
}
