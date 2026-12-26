# Routing report: the AssetClaw payout agent on Nym

The AssetClaw payout agent pays a team in USDT on BNB Chain through Hinkal, from a vault with
spending caps. With `NYM=on`, every network call the agent makes at run time goes through Nym's
mixnet, so the BNB Chain RPC node and Hinkal's servers never see the agent's address. Nym is off
by default because it adds a few seconds per call (section 4).

Evidence comes from the **Nym routing check** workflow (Actions > Nym routing check). It needs no
secrets and sends no money. Runs 1 to 3 were on December 16, 2026 and runs 4 to 6 on December 17,
all on a GitHub runner, and run 7 on the evening of December 17 after the DNS-lookup guard. Run 4 added the agent's vault read and the bypass-prevention test. Runs 5
and 6 read the new demo vault (section 5); run 6 used `NYM_FAST=on` (no cover traffic), the others
had cover traffic on. Runs 4 to 7 passed: every call went through Nym. Run 8, on December 26, checked the current code (the December 25 payout fix and the pool snapshot saved at setup) and passed the same way, with all 50 unit tests. A real payout through Nym
on BNB Chain mainnet followed on December 17 (run 10 of the Hinkal BNB test, end of this report).

## How this report covers the Nym track's rules

| Track rule | Where | Result |
| --- | --- | --- |
| List each outbound flow as mixnet or clearnet, and explain every clearnet exception | Section 1 | 11 flows: 6 through the mixnet or with no network, 5 clearnet exceptions, each explained |
| Compare the source IP an echo service sees with and without the mixnet | Section 2 | The runner's address direct, a Nym exit through Nym, in all 8 runs |
| Show the check that detects or prevents an accidental bypass | Section 3 | Detection in check runs 1 to 8; a deliberate bypass stopped before it connected in runs 4 to 6, and before its DNS lookup in runs 7 and 8 |
| Compare latency for at least three real flows with and without the mixnet | Section 4 | Four flows, plus a whole mainnet payout step by step (run 10) |
| End-to-end on BNB Chain | Run 10 | USDT paid to two wallets on BNB Chain mainnet through Hinkal, with every RPC and Hinkal API call through Nym (the public pool snapshot and proof files came directly, before the tunnel, as section 1 explains) |
| Use of the BNB stack | Section 5 | BSC mainnet and testnet, BEP-20 USDT, public BSC RPC nodes, BscScan |

## 1. Every outbound flow, mixnet or clearnet

| Flow | When | With `NYM=on` | How, or why it's an exception |
| --- | --- | --- | --- |
| BNB Chain JSON-RPC: balances, gas, the agent's transactions | Every payout | Mixnet | ethers' transport is replaced with Nym's `mixGetUrl` for the whole process, covering our calls and the Hinkal SDK's (one shared copy of ethers). |
| Vault reads and the vault's payment to the agent | Every payout | Mixnet | The same RPC path. |
| Hinkal API: sign-in, fee, pool data, relayer, the payout schedule, and the SDK's background event poll (every 5 s) | Every payout | Mixnet | The SDK's shared HTTP client and its axios defaults are replaced with Nym's `mixFetch`. Run 10 logged 41 RPC and Hinkal calls, all through Nym. |
| DNS for every host above | Every call through Nym | Mixnet | Names are resolved inside the Nym tunnel (its own DNS-over-HTTPS), not by the machine's resolver. The check saw no direct connection to any DNS-over-HTTPS server. |
| Hinkal proof files while proving | Every payout | No network | Read from the local cache. With local proving, every file a payout can use (main circuits 1x2x1, 1x2x2, 1x6x1, 1x6x2, 2x2x1, Min0 and commitment calculators 1x2 and 1x6) is checked on disk when the agent starts, and any missing one is fetched directly then, before the tunnel. `HINKAL_PROOFS_DIRECT=off` turns this off, and a missing file is then fetched through Nym. |
| Hinkal's pool snapshot for BNB Chain (public: every deposit and spent note, a few MB) | At setup (`npm run fetch-circuits`), before the agent starts; read from disk when it starts | Clearnet, at setup; no network at start | Since December 26 the snapshot is saved to disk at setup like the proof files, and with `NYM=on` the agent loads it from disk when it starts, so the agent process makes no direct call for it. Through Nym the download stalls and the sign-in never finishes. The request carries no wallet, key or payout data, only that this machine uses Hinkal on BNB Chain. Newer pool events still come from the RPC through Nym. If the saved copy is missing or older than `HINKAL_SNAPSHOT_MAX_AGE_HOURS` (default 24), the agent downloads it directly before the tunnel, as runs 1 to 7 did; `HINKAL_SNAPSHOT_DIRECT=off` turns that fallback off. |
| AI client to agent | Every request | No network | MCP over stdio on the same machine. |
| Nym directory (`validator.nymtech.net`) and the DNS lookups for it and the gateway | Tunnel start | Clearnet | Needed to find the mixnet before it can be used. These lookups go to the machine's own resolver and show only that this machine uses Nym. |
| Nym entry gateway | While the tunnel is up | Clearnet | The mixnet's first hop. It sees this machine's address, but not where the traffic goes or what it says. |
| Hinkal proof files, first download | Once, at setup, or at start if one is missing | Clearnet | 40.7 MB per circuit. Through Nym one didn't finish in 15 minutes (run 2), and no bytes arrived in 2 minutes (runs 3 to 6), against about 3 s direct. The files are public and the same for every user, so the download shows only that some address installed them, not when or what the agent pays. |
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
| 5 | 3.42.157.116 (the GitHub runner) | 195.35.9.142 (a Nym exit) |
| 6 | 20.120.252.248 (the GitHub runner) | 91.226.227.196 (a Nym exit) |
| 7 | 4.236.173.18 (the GitHub runner) | 157.254.54.45 (a Nym exit) |
| 8 | 20.64.19.165 (the GitHub runner) | 179.48.250.68 (a Nym exit) |

Runs 2 and 3 also saw a Nym exit, not the runner.

## 3. Catching and preventing a bypass

**Detection.** The check logs every TCP connection the process opens (Node's
`net.client.socket` diagnostics channel). While Nym is on, it fails if any connection goes straight
to an RPC, to Hinkal or to the IP echo service, or to any host that isn't part of Nym itself.
In runs 1 to 8 the only direct connections while Nym was on were to Nym's directory and gateway
(`validator.nymtech.net`, plus `gateway10.petroff-staking.space` in run 4,
`nym-exit.ro-17.lunardao.net` in run 5, `node-15.privacymeow.fyi` in run 6 and
`node-28.privacymeow.fyi` in run 7 and `nym-exit.nl-9.silentriver.foo` in run 8).

**Prevention.** With `NYM=on` the agent installs a guard ([src/guard.ts](src/guard.ts)) with two
layers. First, it refuses the DNS lookup for the RPC and Hinkal hosts, so a call that misses the
routing fails before the machine's resolver is even asked. Second, it watches the same channel and
destroys any connection to those hosts right after its lookup, before a packet is sent. Either way
the call fails instead of leaking the address. Unit tests show the lookup is refused and the server
never sees a connection. In runs 4, 5 and 6 of the
check, a deliberate plain `fetch()` to `bsc-rpc.publicnode.com` that skips Nym was stopped by the
guard before it connected, and the guard stopped no other call during the run. If the tunnel can't come up, the agent
stops rather than fall back to direct connections.

The guard covers the agent's main thread. Hinkal's proof worker thread is kept off the network by
the local proof-file cache.

Limits, stated plainly: detection watches TCP connections, and the guard covers the RPC and Hinkal
hosts. Our code opens no UDP sockets. The DNS-lookup layer was added on December 17 after runs 1 to
6 and the payout of run 10; those used the connection layer alone, which let a stray call's DNS
lookup reach the machine's resolver before stopping it. In runs 7 and 8 the deliberate bypass was
stopped before its DNS lookup, and the guard stopped no other call.

## 4. Latency, direct and through Nym

With cover traffic on (runs 1 to 5):

| Flow | Direct | Through Nym |
| --- | --- | --- |
| Bring up the Nym tunnel (once, when the agent starts) | none | 5.5 to 9.2 s |
| IP echo | 0.1 s | 4.1 to 5.8 s (runs 3 to 5) |
| BNB Chain latest block | 0.1 to 0.2 s | 4.6 to 7.7 s |
| Hinkal sign-in and fee read | 1.4 to 1.8 s | 5.8 to 10.4 s |
| Agent reads its vault (BNB Chain testnet, two calls) | 0.1 to 0.2 s | 10.2 to 11.7 s (runs 4 and 5) |

Run 7 (cover traffic on, after the DNS-lookup guard): tunnel 4.1 s, IP echo 0.3 s direct and 7.6 s
through Nym, latest block 0.0 s and 15.1 s, Hinkal 2.1 s and 7.3 s, vault read 0.1 s and 12.4 s.

Run 8 (December 26, cover traffic on, [run log](https://github.com/assetclaw-labs/bnb-private-payouts/actions/runs/51915525138)):
tunnel 6.2 s, IP echo 0.1 s direct and 16.5 s through Nym, latest block 0.2 s and 9.2 s, Hinkal
1.7 s and 13.1 s, vault read 0.2 s and 18.3 s. Through Nym, the first calls on a new tunnel are the
slow ones.

With `NYM_FAST=on` (run 6, one run): tunnel 7.0 s, IP echo 5.0 s, latest block 12.3 s, Hinkal
6.0 s, vault read 9.1 s. One run shows no clear gain over cover traffic on, so the default stays
with cover traffic.

To keep payouts fast with Nym on, the agent connects to Nym and signs in to Hinkal as soon as it
starts, and `NYM_FAST=on` drops cover traffic for lower latency and less protection. The first mainnet
payout (December 17, 2026, two wallets, Nym off) took about 56 s in all. The same payout with Nym on
(run 10) took about 91 s; the step-by-step comparison is at the end of this report. Most of the extra
time is the first calls through a new tunnel, which the agent makes when it starts.

## 5. BNB Chain stack used

- BNB Smart Chain mainnet (chain 56) for payouts in BEP-20 USDT, through Hinkal's contract there.
- BNB Smart Chain testnet (chain 97) for the demo vault the agent reads. Since December 17, 2026 (runs 5 and 6) that is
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

### December 17: why the Nym payout stalled in its deposit step

Hinkal BNB test runs 7 and 9 (not the Nym check runs above) signed in through Nym in about 15 s, then sat in the deposit step for over 8 minutes. The per-call log of run 9 shows every Hinkal and RPC call through Nym answering in about 1 s; after the last root-hash read, the only traffic was Hinkal's background event poll every 5 s. The stall was a proof-file download: each payment also proves the note it spends with the `commitmentCalculator1x2` circuit, which the setup step never downloaded (it fetched only 1x2x1 and 2x2x1). With Nym on, the cache fetched it through the mixnet, which doesn't finish large files (Hinkal test run 7 ended with the tunnel's "error reading a body from connection"). Nym off downloads it directly in seconds, which is why run 5 paid in 45 s. The fix downloads every proof file a payout can use ahead, directly, as for the pool snapshot, and logs any proof-file download when it starts.

### December 17: first payout with Nym on (run 10)

With every proof file on disk, the same payout ran through Nym: 0.2 USDT each to the two wallets of run 5, proofs on the runner, every RPC call and every Hinkal API call through the mixnet (41 calls, logged by method or path). Deposit [0xfb63…60e2](https://bscscan.com/tx/0xfb63edb15fa46d0f8ef7f424f8472dcd1dc75f144ee82bcba36c4a7d8bb560e2), payouts [0x1ba9…d712](https://bscscan.com/tx/0x1ba9b58eef4bdc7f15145388c42e69c9e0b2eb66bf3111166fcb0ac97265d712) and [0x990d…53a8](https://bscscan.com/tx/0x990d7b396977adcd6f1506e756651cd055d1fce73b5761e9eccea46ae21353a8).

| Step | Nym off (run 5) | Nym on (run 10) |
|---|---|---|
| Connect to Nym | none | 8.0 s |
| Pool snapshot, fetched directly before Nym | none | 0.5 s |
| Sign in to Hinkal | 2.0 s | 20.7 s |
| Read balances and Hinkal's fee | 4.0 s | 6.4 s |
| Deposit (2 proofs made on the runner, then the deposit transaction) | 44.9 s | 47.8 s |
| Relayer pays each wallet, after the deposit | 5.3 s | 8.3 s |
| Total | about 56 s | about 91 s |

The first two calls through the new tunnel took 5.9 s and 8.7 s; most later calls took 0.5 to 2.5 s. Proving makes no network calls, so the deposit step barely changes. The agent server connects to Nym and signs in at start, so a later payout pays only the read, deposit and relayer rows.

### December 17: the whole flow from the vault, Nym on (agent payout run 5)

The agent's own payout path ran end to end on mainnet with Nym on: it read its vault, the vault paid it within its caps ([0x1790…6ab5](https://bscscan.com/tx/0x17906e226ac2aafd772aea5e42531da516ee99d6bdd4c9813cd927da34426ab5)), it put the total into Hinkal's pool ([0xcc08…854b](https://bscscan.com/tx/0xcc08034be761daa64b964aea545687b32ce526b15dbd23338e2033dcee02854b)), and Hinkal's relayer paid the two wallets ([0xa702…0ec1](https://bscscan.com/tx/0xa7022f548a6d8f55e2b957c2f42b258ee58f87a53336b8359af9a89260fe0ec1), [0x984f…d095](https://bscscan.com/tx/0x984f7279845f82c3563569560aeb9103c2fda045e07254bc2d3b90eb4dc8d095)). Every RPC call and every Hinkal API call went through the mixnet and is in the run's call log. The first attempt of this run stopped in its first seconds because the Nym gateway it picked closed the connection; nothing had been sent, and the re-run picked another gateway.

| Step | Time |
|---|---|
| Connect to Nym and sign in to Hinkal | 25.4 s |
| Check the list, the vault's caps and Hinkal's fee | 1.8 s |
| Vault pays the agent | 4.6 s |
| Agent puts the total into Hinkal | 67.7 s |
| Relayer pays wallet 1, after the deposit | 6.8 s |
| Relayer pays wallet 2, after the deposit | 12.7 s |
