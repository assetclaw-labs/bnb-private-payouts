// Thin wrapper around Hinkal's TypeScript SDK (@hinkal/common) for BNB Smart Chain.
//
// Custody: the Hinkal account is derived from a signature by the wallet's own key, made on
// this machine. ethers signs deterministically, so the plain sign-in is used and no
// signature is stored with Hinkal's enclave sign-in service.

import { createRequire } from "node:module";
import type * as EthersNs from "ethers";
import type * as HinkalNs from "@hinkal/common";
import type * as PrepareNs from "@hinkal/common/providers/prepareEthersHinkal";
import { BSC_CHAIN_ID, USDT_BSC } from "./config.ts";
import { grossNeeded, type PayoutPlan } from "./plan.ts";

// @hinkal/common 0.4.1's ES module build doesn't load in Node (it imports a named export
// that @coral-xyz/anchor only has on its CommonJS default). Its CommonJS build works, so
// load it, and ethers, through require: one copy of ethers for us and the SDK.
const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;
const { ExternalActionId } = require("@hinkal/common") as typeof HinkalNs;
const { prepareEthersHinkal } = require("@hinkal/common/providers/prepareEthersHinkal") as typeof PrepareNs;
type Hinkal<T> = HinkalNs.Hinkal<T>;

export interface Session {
  hinkal: Hinkal<unknown>;
  wallet: EthersNs.Wallet;
  provider: EthersNs.JsonRpcProvider;
}

export interface ConnectOptions {
  rpcUrl: string;
  privateKey: string;
  /**
   * False makes the zero-knowledge proofs on this machine with snarkjs, so Hinkal's
   * proving server never sees the inputs. True (the SDK default) proves in Hinkal's enclave.
   */
  proveRemotely: boolean;
}

export async function connect(opts: ConnectOptions): Promise<Session> {
  const provider = new ethers.JsonRpcProvider(opts.rpcUrl, BSC_CHAIN_ID, { staticNetwork: true });
  const net = await provider.getNetwork();
  if (net.chainId !== BigInt(BSC_CHAIN_ID)) {
    throw new Error(`The RPC is on chain ${net.chainId}, not BNB Smart Chain (56). Stopping.`);
  }
  const wallet = new ethers.Wallet(opts.privateKey, provider);
  // The SDK's types point at ethers' CommonJS build and ours at its ESM build; at run time
  // both are ethers 6.17.0, so the cast is only for the type checker.
  // With local proving, the SDK's sign-in rebuilds Hinkal's Merkle trees (the public list of
  // deposits a proof refers to) for every EVM chain it supports, about ten of them. Direct
  // that's quick; through Nym it's hundreds of slow requests and the sign-in never finishes.
  // So sign in with tree updates off, then turn them back on and build BNB Chain's tree only.
  const hinkal = await prepareEthersHinkal(wallet as unknown as Parameters<typeof prepareEthersHinkal>[0], {
    disableCaching: true,
    generateProofRemotely: opts.proveRemotely,
    disableMerkleTreeUpdates: !opts.proveRemotely,
  });
  if (!opts.proveRemotely) {
    // The wrapper the SDK returns keeps the core object private and doesn't pass this switch
    // through, so reach it at run time (checked, with the old behaviour as a fallback).
    const core = (hinkal as unknown as { hinkalCommon?: { updateMerkleTreeUpdates?: (on: boolean) => void } }).hinkalCommon;
    if (typeof core?.updateMerkleTreeUpdates === "function") {
      core.updateMerkleTreeUpdates(false);
      await hinkal.resetMerkle([BSC_CHAIN_ID]);
    } else {
      await hinkal.resetMerkle();
    }
  }
  return { hinkal, wallet, provider };
}

const erc20 = new ethers.Interface(["function balanceOf(address) view returns (uint256)"]);

export async function publicBalances(s: Session) {
  const [bnb, usdtRaw] = await Promise.all([
    s.provider.getBalance(s.wallet.address),
    s.provider.call({ to: USDT_BSC.address, data: erc20.encodeFunctionData("balanceOf", [s.wallet.address]) }),
  ]);
  return { bnb, usdt: BigInt(usdtRaw) };
}

export async function privateUsdtBalance(s: Session): Promise<bigint> {
  const balances = await s.hinkal.getTotalBalances([BSC_CHAIN_ID], true, true);
  const list = balances.get(BSC_CHAIN_ID) ?? [];
  const row = list.find((b) => b.erc20Address.toLowerCase() === USDT_BSC.address.toLowerCase());
  return row?.balance ?? 0n;
}

export interface Readiness {
  chainSupported: boolean;
  receiveAddressSupported: boolean;
  fee: { flatFee: bigint; variableRate: bigint; feeToken: string } | null;
  feeError?: string;
}

/** Read-only checks: is BNB supported, and what does a USDT payout cost right now. */
export async function readiness(s: Session): Promise<Readiness> {
  const chainSupported = s.hinkal.getSupportedChains().includes(BSC_CHAIN_ID);
  const receiveAddressSupported = s.hinkal.isReceiveVaultSupported(BSC_CHAIN_ID);
  try {
    const f = await s.hinkal.getFeeStructure(BSC_CHAIN_ID, USDT_BSC.address, [USDT_BSC.address], ExternalActionId.Transact, [], DEPOSIT_AND_PAY_RATE);
    return { chainSupported, receiveAddressSupported, fee: { flatFee: f.flatFee, variableRate: f.variableRate, feeToken: f.feeToken } };
  } catch (e) {
    return { chainSupported, receiveAddressSupported, fee: null, feeError: (e as Error).message };
  }
}

/**
 * depositAndWithdraw in @hinkal/common 0.4.1 fetches its own fee with a 0.25% variable rate
 * (getFeeStructure(..., [], 25n) in hinkalDepositAndWithdraw). Quote with the same rate, or the
 * vault pays the agent slightly less than the deposit needs ("transfer amount exceeds balance").
 */
export const DEPOSIT_AND_PAY_RATE = 25n;

export interface SendResult {
  path: "depositAndWithdraw" | "shield-withdraw";
  depositTxHash: string;
  scheduleId?: string;
  withdrawTxHashes: string[];
}

/**
 * Path A: one deposit from the public wallet, then Hinkal's relayer pays each recipient from
 * the pool on a schedule. Public observers can't link the deposit to the payouts; Hinkal's
 * relayer is given the payout list to run the schedule.
 */
export async function sendViaSchedule(s: Session, plan: PayoutPlan): Promise<SendResult> {
  const r = await s.hinkal.depositAndWithdraw(BSC_CHAIN_ID, USDT_BSC.address, plan.amounts, plan.recipients);
  return { path: "depositAndWithdraw", depositTxHash: r.depositTxHash, scheduleId: r.scheduleId, withdrawTxHashes: [] };
}

/**
 * Path B: shield the gross amount into this wallet's own private balance, then withdraw to
 * each recipient through the relayer, paying its fee in USDT from the private balance.
 */
export async function sendViaShield(
  s: Session,
  plan: PayoutPlan,
  fee: { flatFee: bigint; variableRate: bigint },
): Promise<SendResult> {
  const gross = grossNeeded(plan, fee);
  const dep = await s.hinkal.deposit(BSC_CHAIN_ID, [USDT_BSC.address], [gross]);
  const depositTxHash = typeof dep === "string" ? dep : "hash" in dep && typeof dep.hash === "string" ? dep.hash : "";
  if (typeof dep !== "string" && "wait" in dep && typeof dep.wait === "function") await dep.wait();
  const withdrawTxHashes: string[] = [];
  for (const [i, to] of plan.recipients.entries()) {
    const w = await s.hinkal.withdraw(BSC_CHAIN_ID, [USDT_BSC.address], [-plan.amounts[i]], to, false, USDT_BSC.address);
    withdrawTxHashes.push(typeof w === "string" ? w : w.hash);
  }
  return { path: "shield-withdraw", depositTxHash, withdrawTxHashes };
}

export async function scheduleStatus(s: Session, scheduleId: string) {
  return s.hinkal.checkSendTransactionStatus(scheduleId);
}

/** The payout flow's view of Hinkal and the agent wallet (see payout.ts). */
export function hinkalPort(s: Session) {
  return {
    agentAddress: s.wallet.address,
    async fee() {
      const f = await s.hinkal.getFeeStructure(BSC_CHAIN_ID, USDT_BSC.address, [USDT_BSC.address], ExternalActionId.Transact, [], DEPOSIT_AND_PAY_RATE);
      return { flatFee: f.flatFee, variableRate: f.variableRate };
    },
    async agentTokenBalance() {
      return (await publicBalances(s)).usdt;
    },
    async agentGasBalance() {
      return s.provider.getBalance(s.wallet.address);
    },
    async depositAndPay(amounts: bigint[], recipients: string[], completeBy?: number) {
      const r = await s.hinkal.depositAndWithdraw(BSC_CHAIN_ID, USDT_BSC.address, amounts, recipients, completeBy);
      return { depositTxHash: r.depositTxHash, scheduleId: r.scheduleId };
    },
    async status(scheduleId: string) {
      return s.hinkal.checkSendTransactionStatus(scheduleId);
    },
  };
}
