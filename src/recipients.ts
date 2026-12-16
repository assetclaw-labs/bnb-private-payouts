// The owner's private list of wallets the agent may pay, kept off-chain.
//
// The vault stores only a salted Merkle root of this list (privateRecipientsRoot), so no
// recipient address appears on-chain. The agent holds the list with its salts, checks every
// payout against it, and refuses to pay if the list doesn't hash to the vault's root. The
// owner, who also holds the salts, can check any payout record against the root later.
//
// Leaf:  keccak256(abi.encode(address recipient, bytes32 salt))
// Tree:  leaves sorted ascending; each parent is keccak256 of its two children, smaller
//        first (so a proof needs no left/right flags); an odd node moves up unchanged.

import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import type * as EthersNs from "ethers";

const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;

export interface ListedRecipient {
  address: string;
  /** 32 random bytes as 0x hex. Without it nobody can test an address against the root. */
  salt: string;
  /** The owner's own name for the wallet. Never sent anywhere. */
  label?: string;
}

export interface RecipientList {
  recipients: ListedRecipient[];
}

export class RecipientListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipientListError";
  }
}

const coder = ethers.AbiCoder.defaultAbiCoder();
const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

export function leafOf(address: string, salt: string): string {
  return ethers.keccak256(coder.encode(["address", "bytes32"], [ethers.getAddress(address), salt]));
}

function hashPair(a: string, b: string): string {
  return BigInt(a) <= BigInt(b) ? ethers.keccak256(ethers.concat([a, b])) : ethers.keccak256(ethers.concat([b, a]));
}

function sortLeaves(leaves: string[]): string[] {
  return [...leaves].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
}

export function rootOfLeaves(leaves: string[]): string {
  if (leaves.length === 0) throw new RecipientListError("The recipient list is empty.");
  let level = sortLeaves(leaves);
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}

/** The proof that one leaf is in the tree: the sibling hashes from the leaf up to the root. */
export function proofOf(leaves: string[], leaf: string): string[] {
  let level = sortLeaves(leaves);
  let index = level.indexOf(leaf);
  if (index < 0) throw new RecipientListError("That wallet is not on the list.");
  const proof: string[] = [];
  while (level.length > 1) {
    const sibling = index ^ 1;
    if (sibling < level.length) proof.push(level[sibling]);
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
    level = next;
    index = Math.floor(index / 2);
  }
  return proof;
}

export function verifyProof(root: string, leaf: string, proof: string[]): boolean {
  return proof.reduce((h, sibling) => hashPair(h, sibling), leaf) === root;
}

/** Checks the shape of a list read from a file and returns it with checksummed addresses. */
export function parseList(raw: unknown): RecipientList {
  const list = raw as RecipientList;
  if (!list || !Array.isArray(list.recipients) || list.recipients.length === 0)
    throw new RecipientListError('The recipient list needs a non-empty "recipients" array.');
  const seen = new Set<string>();
  const recipients = list.recipients.map((r, i) => {
    if (!r || typeof r.address !== "string" || !ethers.isAddress(r.address))
      throw new RecipientListError(`Entry ${i + 1} has no valid address.`);
    if (typeof r.salt !== "string" || !BYTES32.test(r.salt))
      throw new RecipientListError(`Entry ${i + 1} needs a 32-byte salt (0x and 64 hex digits).`);
    const address = ethers.getAddress(r.address);
    if (seen.has(address)) throw new RecipientListError(`${address} is on the list twice.`);
    seen.add(address);
    return { address, salt: r.salt.toLowerCase(), ...(r.label ? { label: String(r.label) } : {}) };
  });
  return { recipients };
}

export function rootOf(list: RecipientList): string {
  return rootOfLeaves(list.recipients.map((r) => leafOf(r.address, r.salt)));
}

/** Makes a new list with a fresh random salt for each wallet. */
export function makeList(entries: { address: string; label?: string }[]): RecipientList {
  return parseList({
    recipients: entries.map((e) => ({
      address: e.address,
      salt: ethers.hexlify(randomBytes(32)),
      ...(e.label ? { label: e.label } : {}),
    })),
  });
}

/** Returns the addresses that are not on the list, in the order given. */
export function unlisted(list: RecipientList, addresses: string[]): string[] {
  const listed = new Set(list.recipients.map((r) => r.address));
  return addresses.filter((a) => !ethers.isAddress(a) || !listed.has(ethers.getAddress(a)));
}
