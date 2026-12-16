# AssetClaw private payouts on BNB Chain

AssetClaw's entry to the BNB Chain Privacy Hackathon (Hinkal track). An AI agent pays a short
list of people in USDT on BNB Chain through Hinkal's shielded pool, so the payer's wallet and the
recipients aren't linked on-chain. The agent's spending rules come from AssetClaw's
[agent budget vault](https://github.com/assetclaw-labs/agent-budget-vault).

This folder is week 1: a small script that proves Hinkal works on BNB with a few dollars.

## How the money moves

1. The owner's budget vault pays the agent's own wallet the batch total, inside the vault's daily cap.
2. The agent checks each recipient against the vault's allow-list.
3. The agent sends through Hinkal (`depositAndWithdraw`, or deposit then one withdraw per recipient).
4. Recipients get USDT from Hinkal's pool, not from the agent's wallet.

Why not pay into Hinkal straight from the vault contract: Hinkal's SDK binds a deposit to the
wallet that signs it, so the agent's own wallet is the signer. The worst case if the agent goes
wrong is one day of the vault's cap.

## What stays private and what doesn't

- On-chain, nobody can link the paying wallet to the recipients.
- Hinkal's relayer submits the withdraws, so it sees who gets paid. The schedule path (`send`
  mode) hands it the whole list at once; `shield-withdraw` sends one withdraw per recipient.
- With `PROVE_LOCALLY=true` (the default) the zero-knowledge proofs are made on the machine running
  the script, not on Hinkal's server.
- Hinkal screens deposit addresses (Merkle Science). There is no KYC.
- Hinkal charges 0.25% on withdrawals and payouts, plus gas. Deposits are free.
- Hinkal's own BNB contract is `0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4`, read from the SDK.

Custody: this uses Hinkal's SDK, so the key stays with whoever runs the script. Hinkal's MCP server
and wallet-as-a-service are custodial and aren't used here.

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
```

## Next

- Week 2: payout module and agent tools (`pay_privately`, `payout_status`).
- Week 3: vault deploy on BNB and a real run paying 3 to 5 wallets.
- Stretch: route the agent's own network traffic through Nym, with an on/off setting.

MIT licensed.
