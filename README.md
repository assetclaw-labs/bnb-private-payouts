# AssetClaw private payouts on BNB Chain

AssetClaw's entry to the BNB Chain Privacy Hackathon, Hinkal and Nym tracks. An AI agent pays a
short list of people in USDT on BNB Chain through Hinkal's shielded pool, so the payer's wallet and
the recipients aren't linked on-chain, and it can send its own network traffic through Nym's
mixnet, so the RPC node and Hinkal don't see where it runs. The agent's spending rules come from
AssetClaw's [agent budget vault](https://github.com/assetclaw-labs/agent-budget-vault).

- Demo page: https://assetclaw-labs.github.io/bnb-private-payouts/
- Nym routing report: [ROUTING_REPORT.md](ROUTING_REPORT.md)
- Demo video (1:37): https://youtu.be/xbc4ogn6bJw
- X post introducing it: https://x.com/assetclaw_/status/2133797398379892817
- Try it yourself without funds: [Try it as a judge](#try-it-as-a-judge-no-funds)

So far: a small script that proves Hinkal works on BNB with a few dollars (week 1), the payout
module and agent tools that pay from the vault (week 2), the vault on BNB Chain's test network
(week 3, in the vault repo), an on/off setting that sends the agent's own traffic through
Nym's mixnet (week 4), payout timing and volume, and a demo page.

## Proof on BNB Chain

On December 17, 2026 the agent made a whole payout on BNB Chain mainnet, with Nym on: its budget
vault paid it within the vault's caps (1 USDT per payment, 2 USDT a day), it put the total into
Hinkal's pool, and Hinkal's relayer paid 0.2 USDT to each of two wallets on the owner's private
list. It cost about 0.442 USDT with Hinkal's fee, plus gas. The vault holds only the list's
fingerprint; neither payment shows the agent or the vault.

- Vault: [0xBfc6…AeD3](https://bscscan.com/address/0xBfc6215bC8d4e8063C4B8BEDa25D17ff5eb4AeD3)
- Vault pays the agent: [0x1790…6ab5](https://bscscan.com/tx/0x17906e226ac2aafd772aea5e42531da516ee99d6bdd4c9813cd927da34426ab5)
- Agent puts the total into Hinkal's pool: [0xcc08…854b](https://bscscan.com/tx/0xcc08034be761daa64b964aea545687b32ce526b15dbd23338e2033dcee02854b)
- Hinkal's relayer pays wallet 1: [0xa702…0ec1](https://bscscan.com/tx/0xa7022f548a6d8f55e2b957c2f42b258ee58f87a53336b8359af9a89260fe0ec1)
- Hinkal's relayer pays wallet 2: [0x984f…d095](https://bscscan.com/tx/0x984f7279845f82c3563569560aeb9103c2fda045e07254bc2d3b90eb4dc8d095)

Time per step: Nym and Hinkal sign-in 25.4 s, checks 1.8 s, vault pays the agent 4.6 s, deposit
67.7 s, then 6.8 s and 12.7 s for the relayer to pay each wallet. (An earlier try that evening
stopped before the deposit about 0.001 USDT short, because the quote left out the 0.25% rate
Hinkal's `depositAndWithdraw` adds; the vault's payment from that try stayed in the agent wallet
and was used first here, so the vault topped it up by 0.001 USDT.)

Over the cap, it pays nothing. Later that evening the same two wallets were asked for 0.6 USDT
each, which needed about 1.24 USDT from the vault against its 1 USDT cap per payment. The agent
stopped at its checks and sent nothing:
[agent payout run 6](https://github.com/assetclaw-labs/bnb-private-payouts/actions/runs/50181662793)
("It needs 1.24388681695548949 USDT from the vault, over the 1 USDT cap per payment").

### Earlier test payouts

On December 17, 2026 the Hinkal BNB test paid two wallets 0.4 and 0.6 USDT on BNB Chain mainnet
through Hinkal, with proofs made on the runner and Nym off. It cost about 1.0405 USDT with Hinkal's
fee (a flat 0.0202 USDT per wallet), plus gas. The test script sent it from the agent's test
wallet, so the vault funding step isn't part of this run.

- Deposit into Hinkal's pool, from the test wallet: [0x4430…d4fd](https://bscscan.com/tx/0x443037bcad801f8ba1b7915e301cae3eaa836eb7dd7563d9994c53a3a052d4fd)
- Hinkal's relayer pays wallet 1: [0xc558…db9c](https://bscscan.com/tx/0xc5585cc6864655a2721e7e782924d76d08c9606302c524a6cb74be93db57db9c)
- Hinkal's relayer pays wallet 2: [0xda1a…0ee6](https://bscscan.com/tx/0xda1a6d2985d8611fb787200e2feb000aca4e24f8d864255f5d348a4a67f80ee6)

Nothing on-chain links the deposit to the two payouts. Time per step: sign-in 2.0 s, balances
and fee 4.0 s, deposit 44.9 s, then 5.3 s for the relayer to pay each wallet.

The same evening a second run paid the same two wallets 0.2 USDT each with Nym on: every RPC call
and every call to Hinkal's servers went through Nym's mixnet, and proofs were again made on the
runner. It cost about 0.4411 USDT with Hinkal's fee (0.0205 USDT per wallet), plus gas.

- Deposit into Hinkal's pool, from the test wallet: [0xfb63…60e2](https://bscscan.com/tx/0xfb63edb15fa46d0f8ef7f424f8472dcd1dc75f144ee82bcba36c4a7d8bb560e2)
- Hinkal's relayer pays wallet 1: [0x1ba9…d712](https://bscscan.com/tx/0x1ba9b58eef4bdc7f15145388c42e69c9e0b2eb66bf3111166fcb0ac97265d712)
- Hinkal's relayer pays wallet 2: [0x990d…53a8](https://bscscan.com/tx/0x990d7b396977adcd6f1506e756651cd055d1fce73b5761e9eccea46ae21353a8)

| Step | Nym off | Nym on |
|---|---|---|
| Connect to Nym | none | 8.0 s |
| Sign in to Hinkal | 2.0 s | 20.7 s |
| Read balances and Hinkal's fee | 4.0 s | 6.4 s |
| Deposit (proofs made on the runner) | 44.9 s | 47.8 s |
| Relayer pays each wallet, after the deposit | 5.3 s | 8.3 s |
| Total | about 56 s | about 91 s |

Most of the extra time is the first calls through a new tunnel (5.9 s and 8.7 s); later calls took
about a second each. The agent server connects to Nym and signs in when it starts, so a payout
it makes later skips the first two rows.

## How the money moves

1. The owner's budget vault pays the agent's own wallet the batch total, inside the vault's daily cap.
2. The agent checks each recipient against the vault's allow-list.
3. The agent sends through Hinkal (`depositAndWithdraw`, or deposit then one withdraw per recipient).
4. Recipients get USDT from Hinkal's pool, not from the agent's wallet.

Why not pay into Hinkal straight from the vault contract: Hinkal's SDK binds a deposit to the
wallet that signs it, so the agent's own wallet is the signer. The worst case if the agent goes
wrong is one day of the vault's cap.

## Demo page

`site/` is the entry's app website, published to GitHub Pages by the Demo page workflow. It
explains how a payout works and what stays private, reads live data from BNB Chain in the browser
(the latest block, the USDT held by Hinkal's contract, and the demo vault on mainnet), and
has two tools that run only in the browser: a payout cost calculator using Hinkal's fee, and a
maker for the owner's private recipient list that gives the same fingerprint (`rootOf`) the agent
checks. It also shows the payout volume from `site/volume.json`; to update it, run
`npm run volume -- --json > site/volume.json` and commit. That file has totals only, no addresses.

To look at it locally: `mkdir -p site/vendor && cp node_modules/ethers/dist/ethers.min.js site/vendor/`,
then serve `site/` with any static server.

## Agent tools

`npm run mcp` starts an MCP server with three tools:

| Tool | What it does |
| --- | --- |
| `pay_privately` | Pays up to 20 wallets on the owner's private list. Each wallet gets exactly its amount and Hinkal's fee is added on top. `dry_run: true` shows the cost and any rule that would stop it, and sends nothing. `spread_minutes` lets Hinkal's relayer pay the wallets at different times. |
| `payout_status` | Shows a payout by its order id or schedule id, and how far Hinkal has got. |
| `payout_volume` | Totals of the agent's payouts, overall and per day: payouts, wallets paid, amount paid, fees and what came from the vault. Lists no wallet addresses. |

Before any money moves, the payout is refused unless all of these hold:

- Every wallet is on the owner's private recipient list, and that list hashes to the vault's
  `privateRecipientsRoot`. No recipient address is stored on-chain.
- What the vault must pay the agent is within the agent's cap per payment, what is left of its
  daily cap, and the vault's balance. The vault is not paused and the agent hasn't expired.
- The agent's own wallet is on the vault's on-chain list, since the vault pays it first.
- The agent wallet holds at least 0.0005 BNB for gas.

Settings come from the environment: `AGENT_PRIVATE_KEY` (the agent's key, never the owner's),
`VAULT_ADDRESS`, `RECIPIENT_LIST`, and optionally `PAYOUT_STORE`, `BSC_RPC_URL`, `PROVE_LOCALLY`
and `NYM` (see below).

### The owner's recipient list

```
npm run make-list -- recipients.json 0xWallet1:Alice 0xWallet2:Bob
```

This gives each wallet a random salt, writes the list for the agent, and prints the root. The
owner sets that root on the vault with `setPrivateRecipientsRoot`, an owner action that waits 48
hours like the vault's other list changes. Keep `recipients.json` and `payouts.json` private:
together they show who was paid. Each payout record keeps `keccak256(orderId, recipientsRoot)`,
so the owner can check later, with the salts, that every payout went to listed wallets.

### Retries can't pay twice

A payout is saved as "sending" before the agent deposits into Hinkal. If the deposit call fails
without a clear answer, the record stays as "unknown", because Hinkal may still have taken the
money, and the same order is never paid again. Without an `order_id`, the same payout asked for
again on the same UTC day gets the same id, so a retry is caught too. To pay an unknown order
after checking BscScan that nothing went out, use a new `order_id`. Volume counts only payouts
Hinkal confirmed.

Leaf: `keccak256(abi.encode(address, bytes32 salt))`. Leaves are sorted, each parent hashes its
two children smaller first, and an odd node moves up unchanged.

## Volume

Each payout is recorded in the agent's payout file (`PAYOUT_STORE`, default `payouts.json`).
`payout_volume` and `npm run volume` total that file per chain, token and UTC day. The totals
never list recipients, since hiding them is the point. A payout counts once, on the chain where
its recipients are paid, and an order recorded twice counts once.

```
npm run volume            # totals and a line per day
npm run volume -- --json  # the same as JSON
```

So far: the agent's whole-flow payout above (1 payout, 2 wallets, 0.4 USDT). The earlier test
payouts were sent by the test script, which doesn't write the agent's payout file.

## What stays private and what doesn't

- On-chain, nobody can link the paying wallet to the recipients.
- Timing and amounts are the limit. When the payouts come seconds after the deposit and add up to
  it, as in the December 17 tests, an observer can guess they belong together. The agent's payout
  tool takes `spread_minutes` (up to 24 hours) so Hinkal's relayer pays the wallets at different
  times.
- Hinkal's relayer submits the withdraws, so it sees who gets paid. The schedule path (`send`
  mode) hands it the whole list at once; `shield-withdraw` sends one withdraw per recipient.
- With `PROVE_LOCALLY=true` (the default) the zero-knowledge proofs are made on the machine running
  the script, not on Hinkal's server.
- How busy Hinkal's pool is limits the privacy too: a payment hides among everyone else's
  deposits. Hinkal's BNB Chain contract held about 270 USDT on December 26, 2026, so the crowd is
  small for now. The demo page reads the live figure.
- Hinkal screens deposit addresses (Merkle Science). There is no KYC.
- Hinkal's fee for a USDT payout on BNB Chain, read between December 17 and 26, 2026: a flat 0.0200
  to 0.0214 USDT per wallet, plus 0.25% of each amount when `depositAndWithdraw` pays a list in one
  go, plus gas. The SDK reads the current fee before each payout.
- Hinkal's own BNB contract is `0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4`, read from the SDK.

Custody: this uses Hinkal's SDK, so the key stays with whoever runs the script. Hinkal's MCP server
and wallet-as-a-service are custodial and aren't used here.

## Nym: hiding the agent's own address (optional)

Hinkal hides who paid whom on-chain. It doesn't hide the agent's internet address: the RPC node
and Hinkal's servers see every request the agent makes, from one IP, and could tie them together.
With `NYM=on`, the agent sends those requests through [Nym's mixnet](https://nym.com) instead:

| `NYM` | Who can see what |
| --- | --- |
| `off` (default) | Chain observers can't link payer and recipients. The RPC node and Hinkal's servers see the agent's IP address. |
| `on` | The same, and the RPC node and Hinkal's servers see a Nym exit, not the agent's address or where it connects from. |

What goes through Nym when it's on: every JSON-RPC call (the agent's own ethers calls and the
Hinkal SDK's, which share one copy of ethers), every call to Hinkal's API and relayer,
including the call that hands the relayer the payout schedule. It uses Nym's
[`@nymproject/mix-fetch`](https://www.npmjs.com/package/@nymproject/mix-fetch) 3.1.2 (Node.js 22
or later). If the tunnel can't come up, the agent stops rather than fall back to direct connections.

Other settings: `NYM_FAST=on` turns off cover traffic for lower latency and less protection
against traffic analysis; `NYM_IPR` pins one Nym exit; `NYM_SETUP_TIMEOUT_MS` (default 120000).

Hinkal's proof files: to prove a payment on its own machine (`PROVE_LOCALLY`, the default),
Hinkal's SDK needs two large public files per circuit, the same for every user. Left alone, it
downloads them from Hinkal in a separate worker thread that Nym can't reach, right before a
payment, which would show Hinkal the agent's address at that moment. With `NYM=on`, the agent
keeps them in `HINKAL_CIRCUITS_DIR` (default `./hinkal-circuits`) and hands the SDK the local
copies, so no proof file is fetched at payment time.

The files are a one-time setup download, done directly, the same way `npm ci` downloads the SDK.
Through Nym they don't work in practice: one circuit (40.7 MB) took about 3 s direct, didn't finish
in 15 minutes through Nym, and in a later run no bytes arrived in two minutes. Downloading them at setup tells Hinkal only that some address installed
its files, not when or what the agent pays.

```
NYM=off npm run fetch-circuits            # every circuit a payout can use, and the pool snapshot
NYM=off npm run fetch-circuits -- all     # every EVM circuit, and the pool snapshot
```

Hinkal's pool snapshot: to prove locally, the SDK also loads a public snapshot of Hinkal's pool on
BNB Chain (a few MB), which stalls through Nym like the proof files. `fetch-circuits` saves a fresh
copy next to the proof files, and with `NYM=on` the agent reads it from disk when it starts, with no
network call, then reads newer pool events from the RPC through Nym. A copy older than
`HINKAL_SNAPSHOT_MAX_AGE_HOURS` (default 24) isn't used, since every block since then would have to
be read through Nym; the agent then downloads a fresh one directly before the tunnel, unless
`HINKAL_SNAPSHOT_DIRECT=off`. A running agent keeps its copy in memory and follows new events
through Nym, so this only matters when it starts: run `fetch-circuits` again before a restart more
than a day after setup.

A payout uses more circuits than the deposit's: each payment also proves the note it spends with a
commitment calculator. With `NYM=on` and local proving, the agent checks every circuit a payout can
use when it starts and downloads any missing one directly then, before the tunnel
(`HINKAL_PROOFS_DIRECT=off` turns this off, and a missing file is then fetched through Nym, very
slowly). The files hold no user or payment data and don't go in any database.

### Speed

Nym adds a few seconds to each call (see the first check run below), so it's off unless the owner
turns it on. To keep payouts fast with it on:

- Warm start: the agent server connects to Nym and signs in to Hinkal as soon as it starts, so
  the first payout doesn't wait for either. It also checks that the proof files are on disk and
  says which are missing. `HINKAL_PREFETCH` picks which circuits to check (default: every circuit a
  payout can use; `all`, or `none`).
- `NYM_FAST=on` drops Nym's cover traffic: lower latency, less protection against traffic analysis.
- Every payout records how long each step took (`timings` in the payout record: checks, vault
  funding, Hinkal deposit, total). The Hinkal BNB test prints a timing table for every run, including
  how long Hinkal's relayer took to pay each wallet, so the same run can be compared with Nym off,
  on, and in fast mode. Check mode times the sign-in and fee read and costs nothing.

### Checking that it works

Actions > Nym routing check > Run workflow. It needs no secrets and sends nothing. It runs the
agent's read-only calls twice in one process, first direct and then through Nym: an IP echo, BNB
Chain's latest block, and a Hinkal sign-in with a brand-new empty wallet that reads today's fee. It also
reads the demo vault on BNB Chain's test network as the agent does before a payout, and measures
proof-file download speed: one whole circuit direct, and two minutes of the same file through Nym.
It logs every direct connection the process opens, and fails if, while Nym is on, any call reaches
an RPC, Hinkal or the IP service directly, or the process connects to any host that isn't part of
Nym. With Nym on, the agent also runs a guard ([src/guard.ts](src/guard.ts)) that stops a direct
connection to the RPC or Hinkal before it is made; the check makes one deliberate direct call to
the RPC and fails unless the guard stops it. The run summary has the timings side by side, and
`nym-check.json` keeps the full log. The [routing report](ROUTING_REPORT.md) lists every flow,
the clearnet exceptions and the results.

First run, December 16, 2026 (run 1, before the proof-file download was added): passed. The IP
service saw the GitHub runner's address direct and a Nym exit through Nym. BNB Chain's latest
block took 0.2 s direct and 4.7 s through Nym; Hinkal's sign-in and fee read took 1.5 s and
6.3 s. The tunnel came up in 5.5 s. The only direct connections while Nym was on were to Nym's own
directory and gateway.

Run 2 (with the proof-file download): every call went through Nym and nothing leaked, but the
proof files didn't finish through Nym in 15 minutes (3.3 s direct), so the check failed. That is
why they are now a direct setup download.

Run 3: the same, and through Nym no bytes of a proof file arrived in two minutes (3.0 s direct for
both files). The proof-file row is now for information only and doesn't fail the check; every
other call went through Nym with no leaks.

The Hinkal BNB test workflow also has a `nym` switch, so a real payout can run through Nym. Its
first run downloads the proof files directly before the test, and later runs reuse them.

## Run it

Use a new wallet that only ever holds a few dollars. Never a main wallet.

1. Fund the test wallet with about $5 to $20 of BNB-chain USDT and about $2 of BNB for gas.
2. In the repo's Settings, add its private key as the Actions secret `BSC_TEST_KEY`.
   Optionally set an Actions variable `BSC_RPC_URL` (defaults to a public BNB RPC).
3. Actions > Hinkal BNB test > Run workflow, with mode `check`. It prints balances, whether Hinkal
   supports BNB, and its fee, and sends nothing.
4. To send, pick `send` or `shield-withdraw`, add up to 5 recipient addresses and an amount each
   (total capped at 10 USDT), and type `SEND` in confirm.

The key is only read from the secret and is never printed. Each run uploads `run-summary.json`
with the transaction links.

Locally:

```
npm ci --ignore-scripts
npm run typecheck
npm test
BSC_TEST_KEY=... MODE=check npm run spike
NYM=on BSC_TEST_KEY=... MODE=check npm run spike
npm run nym-check
```

## Try it as a judge (no funds)

The demo page's two tools run in your browser with nothing to install: the payout cost calculator
and the recipient-list maker, which gives the same fingerprint the agent checks.

To see the agent's own checks from an AI client, without any money:

1. `npm ci --ignore-scripts` (Node.js 22.18 or later).
2. Make a list with any two wallets: `npm run make-list -- recipients.json 0xWallet1 0xWallet2`.
3. Add the server to an MCP client (Claude Desktop, for example), with a brand-new key that holds
   nothing, and the mainnet demo vault:

   ```json
   {
     "mcpServers": {
       "assetclaw-payouts": {
         "command": "node",
         "args": ["/path/to/bnb-private-payouts/src/mcp.ts"],
         "env": {
           "AGENT_PRIVATE_KEY": "0x... a new, empty key",
           "VAULT_ADDRESS": "0xBfc6215bC8d4e8063C4B8BEDa25D17ff5eb4AeD3",
           "RECIPIENT_LIST": "/path/to/recipients.json"
         }
       }
     }
   }
   ```

4. Ask: "Do a dry run paying 0.2 USDT to each wallet on my list."

The dry run signs in to Hinkal, reads the vault and Hinkal's fee, prices the payout, and lists
every rule that stops it. With your own key and list, it says the list doesn't match the one the
owner set on the vault and that your key isn't an agent of the vault, and it sends nothing. With
the owner's list and the vault's agent key, the same request pays, as in the mainnet run above.

## Next

- A public Dune query of the agent's Hinkal deposits on BNB Chain (Dune has BNB mainnet).

MIT licensed.
