// Reads and pays from AssetClaw's AgentBudgetVault with the agent's own key.
// The vault is the same contract as in assetclaw-labs/agent-budget-vault; only the
// functions this payout flow needs are listed here.

import { createRequire } from "node:module";
import type * as EthersNs from "ethers";

const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;

export const VAULT_ABI = [
  "function agents(address agent) view returns (bool active, uint64 expiry)",
  "function limits(address agent, address token) view returns (uint128 perPayment, uint128 perDay)",
  "function available(address agent, address token) view returns (uint256)",
  "function paused() view returns (bool)",
  "function allowedRecipients(address recipient) view returns (bool)",
  "function privateRecipientsRoot() view returns (bytes32)",
  "function pay(address token, address to, uint256 amount)",
] as const;

const ERC20_ABI = ["function balanceOf(address) view returns (uint256)"] as const;

export interface Budget {
  active: boolean;
  /** Unix seconds. */
  expiresAt: number;
  expired: boolean;
  paused: boolean;
  perPayment: bigint;
  perDay: bigint;
  /** What the agent may spend now; refills over 24 hours. */
  available: bigint;
  vaultBalance: bigint;
}

/** What the payout flow needs from the vault. Tests replace it with a fake. */
export interface VaultPort {
  address: string;
  budget(agent: string, token: string): Promise<Budget>;
  isAllowedRecipient(wallet: string): Promise<boolean>;
  privateRecipientsRoot(): Promise<string>;
  /** Pays `to` from the vault and waits for the receipt. Returns the transaction hash. */
  pay(token: string, to: string, amount: bigint): Promise<string>;
}

export function ethersVault(vaultAddress: string, signer: EthersNs.Wallet): VaultPort {
  const provider = signer.provider;
  if (!provider) throw new Error("The agent wallet needs a provider.");
  const address = ethers.getAddress(vaultAddress);
  const vault = new ethers.Contract(address, VAULT_ABI, signer);
  return {
    address,
    async budget(agent, token) {
      const erc20 = new ethers.Contract(token, ERC20_ABI, provider);
      const [a, l, available, paused, vaultBalance, block] = await Promise.all([
        vault.agents(agent),
        vault.limits(agent, token),
        vault.available(agent, token),
        vault.paused(),
        erc20.balanceOf(address),
        provider.getBlock("latest"),
      ]);
      const expiresAt = Number(a[1]);
      return {
        active: Boolean(a[0]),
        expiresAt,
        expired: BigInt(expiresAt) <= BigInt(block?.timestamp ?? 0),
        paused: Boolean(paused),
        perPayment: BigInt(l[0]),
        perDay: BigInt(l[1]),
        available: BigInt(available),
        vaultBalance: BigInt(vaultBalance),
      };
    },
    async isAllowedRecipient(wallet) {
      return Boolean(await vault.allowedRecipients(wallet));
    },
    async privateRecipientsRoot() {
      return String(await vault.privateRecipientsRoot()).toLowerCase();
    },
    async pay(token, to, amount) {
      const tx = await vault.pay(token, to, amount);
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) throw new Error(`The vault payment ${tx.hash} failed on-chain.`);
      return tx.hash as string;
    },
  };
}
