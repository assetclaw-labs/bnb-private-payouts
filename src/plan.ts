// Pure planning for a private payout: parse and check the inputs, before any network call.
// Nothing here signs or sends anything.

import { MAX_RECIPIENTS, MAX_TEST_TOTAL_USDT } from "./config.ts";

export type Mode = "check" | "send" | "shield-withdraw";

export interface PayoutPlan {
  mode: Mode;
  recipients: `0x${string}`[];
  /** What each recipient receives, in the token's smallest unit, in recipient order. */
  amounts: bigint[];
  /** What the recipients receive in total, before Hinkal's fees. */
  total: bigint;
  decimals: number;
}

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function parseMode(raw: string | undefined): Mode {
  const m = (raw ?? "check").trim();
  if (m === "check" || m === "send" || m === "shield-withdraw") return m;
  throw new PlanError(`Unknown mode "${m}". Use check, send or shield-withdraw.`);
}

/** Turns "1.5" into smallest units without floating point. */
export function parseAmount(raw: string, decimals: number): bigint {
  const s = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new PlanError(`"${raw}" is not a plain positive number.`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) throw new PlanError(`"${raw}" has more than ${decimals} decimals.`);
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  if (units === 0n) throw new PlanError("The amount must be more than zero.");
  return units;
}

export function formatAmount(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function parseRecipients(raw: string | undefined, self?: string): `0x${string}`[] {
  const list = (raw ?? "")
    .split(/[\s,]+/)
    .map((a) => a.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: `0x${string}`[] = [];
  for (const a of list) {
    if (!ADDRESS.test(a)) throw new PlanError(`"${a}" is not an EVM address.`);
    const key = a.toLowerCase();
    if (key === "0x0000000000000000000000000000000000000000") throw new PlanError("The zero address can't be paid.");
    if (self && key === self.toLowerCase()) throw new PlanError("A recipient is the test wallet itself.");
    if (seen.has(key)) throw new PlanError(`${a} is listed twice.`);
    seen.add(key);
    out.push(a as `0x${string}`);
  }
  return out;
}

export interface PlanInput {
  mode?: string;
  recipients?: string;
  amountEach?: string;
  decimals: number;
  self?: string;
}

export function makePlan(input: PlanInput): PayoutPlan {
  const mode = parseMode(input.mode);
  if (mode === "check") {
    return { mode, recipients: [], amounts: [], total: 0n, decimals: input.decimals };
  }
  const recipients = parseRecipients(input.recipients, input.self);
  if (recipients.length === 0) throw new PlanError("Give at least one recipient address.");
  if (recipients.length > MAX_RECIPIENTS) throw new PlanError(`At most ${MAX_RECIPIENTS} recipients per test run.`);
  const amounts = parseAmounts(input.amountEach, recipients.length, input.decimals);
  const total = amounts.reduce((s, a) => s + a, 0n);
  const ceiling = BigInt(MAX_TEST_TOTAL_USDT) * 10n ** BigInt(input.decimals);
  if (total > ceiling) {
    throw new PlanError(
      `That is ${formatAmount(total, input.decimals)} in total, over this test's ceiling of ${MAX_TEST_TOTAL_USDT}.`,
    );
  }
  return { mode, recipients, amounts, total, decimals: input.decimals };
}

/**
 * One amount for every recipient ("1"), or one amount per recipient in the same order
 * ("0.4, 0.6"), so a test can pay different amounts the way the agent does.
 */
export function parseAmounts(raw: string | undefined, count: number, decimals: number): bigint[] {
  const parts = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) throw new PlanError("Give an amount, for example 1.");
  if (parts.length === 1) return Array.from({ length: count }, () => parseAmount(parts[0], decimals));
  if (parts.length !== count) {
    throw new PlanError(`There are ${count} recipients but ${parts.length} amounts. Give one amount, or one per recipient.`);
  }
  return parts.map((p) => parseAmount(p, decimals));
}

const BPS = 10_000n;

function ceilDiv(a: bigint, b: bigint): bigint {
  return a % b === 0n ? a / b : a / b + 1n;
}

/**
 * What one payout costs so its recipient gets exactly `amount`: the same gross-up the Hinkal
 * SDK uses (calculateGrossUtxoAmounts in @hinkal/common 0.4.1). variableRate is in basis
 * points (25 = 0.25%); flatFee is per payout, in the sent token.
 */
export function grossFor(amount: bigint, fee: { flatFee: bigint; variableRate: bigint }): bigint {
  if (fee.variableRate < 0n || fee.variableRate >= BPS) throw new PlanError("Fee rate out of range.");
  if (fee.flatFee < 0n) throw new PlanError("Flat fee out of range.");
  const variable = amount > 0n && fee.variableRate > 0n ? ceilDiv(amount * fee.variableRate, BPS - fee.variableRate) : 0n;
  return amount + variable + fee.flatFee;
}

/** What the wallet needs so each recipient of the plan gets exactly its amount. */
export function grossNeeded(plan: PayoutPlan, fee: { flatFee: bigint; variableRate: bigint }): bigint {
  return plan.amounts.reduce((s, a) => s + grossFor(a, fee), 0n);
}
