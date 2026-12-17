# Routing report: the AssetClaw payout agent on Nym

The AssetClaw payout agent pays a team in USDT on BNB Chain through Hinkal, from a vault with
spending caps. With `NYM=on`, every network call the agent makes at run time goes through Nym's
mixnet, so the BNB Chain RPC node and Hinkal's servers never see the agent's address. Nym is off
by default because it adds a few seconds per call (section 4).

Evidence comes from the **Nym routing check** workflow (Actions > Nym routing check). It needs no
secrets and sends no money. Runs 1 to 3 were on December 16, 2026 and run 4 on December 17, all on a
GitHub runner with Nym's cover traffic on. Run 4 added the agent's vault read and the
bypass-prevention test, and passed: every call went through Nym.

## 1. Every outbound flow, mixnet or clearnet

| Flow | When | With `NYM=on` | How, or why it's an exception |
| --- | --- | --- | --- |
| BNB Chain JSON-RPC: balances, gas, the agent's transactions | Every payout | Mixnet | ethers' transport is replaced with Nym's `mixGetUrl` for the whole process, covering our calls and the Hinkal SDK's (one shared copy of ethers). |
| Vault reads and the vault's payment to the agent | Every payout | Mixnet | The same RPC path. |
| Hinkal API: sign-in, fee, pool data, relayer, the payout schedule | Every payout | Mixnet | The SDK's shared HTTP client and its axios defaults are replaced with Nym's `mixFetch`. |
| Hinkal proof files while proving | Every payout | No network | Read from the local cache. A missing file is fetched through Nym. |
| AI client to agent | Every request | No network | MCP over stdio on the same machine. |
| Nym directory (`validator.nymtech.net`) | Tunnel start | Clearnet | Needed to find the mixnet before it can be used. It shows only that this machine uses Nym. |
| Nym entry gateway | While the tunnel is up | Clearnet | The mixnet's first hop. It sees this machine's address, but not where the traffic goes or what it says. |
| Hinkal proof files, first download | Once, at setup | Clearnet | 40.7 MB per circuit. Through Nym one didn't finish in 15 minutes (run 2), and no bytes arrived in 2 minutes (runs 3 and 4), against about 3 s direct. The files are public and the same for every user, so the download shows only that some address installed them, not when or what the agent pays. |
| npm packages | Once, at install | Clearnet | Installing the software, not the agent at run time. |

Out of scope: the demo page is a static site that reads public chain data in the visitor's
browser, and stays out of Nym by choice. Hiding who paid whom on-chain is Hinkal's part of the
project, not this track's.

## 2. Source IP with and without Nym

The check asks an IP echo service (`api.ipify.org`) for the caller's address, once direct and
once through Nym, in the same process.

| Run | Direct | Through Nym |
| --- | --- | --- |
| 1 | 40.80.212.252 (the GitHub runner) | 138.226.252.54 (a Nym exit) |
| 4 | 172.170.189.164 (the GitHub runner) | 128.127.180.169 (a Nym exit) |

Runs 2 and 3 also saw a Nym exit, not the runner.

## 3. Catching and preventing a bypass

**Detection.** The check logs every TCP connection the process opens (Node's
`net.client.socket` diagnostics channel). While Nym is on, it fails if any connection goes straight
to an RPC, to Hinkal or to the IP echo service, or to any host that isn't part of Nym itself.
In runs 1 to 4 the only direct connections while Nym was on were to Nym's directory and gateway
(in run 4, `validator.nymtech.net` and `gateway10.petroff-staking.space`).

**Prevention.** With `NYM=on` the agent installs a guard ([src/guard.ts](src/guard.ts)). It
watches the same channel and destroys any connection to the RPC or to Hinkal right after the DNS
lookup, before a packet is sent, so a call that misses the routing fails instead of leaking the
address. A unit test shows the server never sees the connection. In run 4 of the check, a
deliberate plain `fetch()` to `bsc-rpc.publicnode.com` that skips Nym was stopped by the guard
before it connected, and the guard stopped no other call during the run. If the tunnel can't come up, the agent
stops rather than fall back to direct connections.

The guard covers the agent's main thread. Hinkal's proof worker thread is kept off the network by
the local proof-file cache.

## 4. Latency, direct and through Nym

| Flow | Direct | Through Nym |
| --- | --- | --- |
| Bring up the Nym tunnel (once, when the agent starts) | none | 5.5 to 8.4 s |
| IP echo | 0.1 s | 4.1 to 5.8 s (runs 3 and 4) |
| BNB Chain latest block | 0.1 to 0.2 s | 4.6 to 7.7 s |
| Hinkal sign-in and fee read | 1.5 to 1.8 s | 5.8 to 10.4 s |
| Agent reads its vault (BNB Chain testnet, two calls) | 0.1 s | 10.2 s (run 4) |

To keep payouts fast with Nym on, the agent connects to Nym and signs in to Hinkal as soon as it
starts, and `NYM_FAST=on` drops cover traffic for lower latency and less protection. A full payout
through Nym on BNB Chain mainnet comes with the funded test run (the Hinkal BNB test workflow has a
`nym` switch).

## 5. BNB Chain stack used

- BNB Smart Chain mainnet (chain 56) for payouts in BEP-20 USDT, through Hinkal's contract there.
- BNB Smart Chain testnet (chain 97) for the demo vault the agent reads. Since December 17, 2026 that is
  `0xF593DA8DDC851C442E3b411F0128011be5865B11`, from the new agent-budget-vault factory
  (`0x25BB3532FbA14B1733a21aD6e64F22fc3BB1B03F`). Runs 1 to 4 read the earlier demo vault from the
  retired factory; the reads are the same calls.
- Public BSC JSON-RPC nodes, reached only through Nym when it's on.
- BscScan for the contracts and transactions.

## Reproduce it

```
npm ci
npm run nym-check     # Node.js 22 or later; writes nym-check.json
```

Or Actions > Nym routing check > Run workflow, which keeps `nym-check.json` as an artifact.
