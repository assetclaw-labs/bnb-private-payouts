// BNB Smart Chain settings for the Hinkal payout test.
//
// Hinkal's own contract addresses come from its SDK (@hinkal/common 0.4.1,
// deploy-data-bnbMainnet). They are copied here only so the run summary can name them.

export const BSC_CHAIN_ID = 56;

/** Public BSC RPC that Hinkal's SDK itself uses. Override with BSC_RPC_URL. */
export const DEFAULT_BSC_RPC = "https://bsc-rpc.publicnode.com";

/** Binance-Peg USDT on BSC. Note: 18 decimals on BSC, not 6. */
export const USDT_BSC = {
  address: "0x55d398326f99059fF775485246999027B3197955",
  symbol: "USDT",
  decimals: 18,
} as const;

export const HINKAL_BSC = {
  hinkal: "0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4",
  receiveVaultFactory: "0xB2445b1f2fB462F4cF4EAdb90584ce19DBB0acfd",
} as const;

/**
 * Hard ceiling for this test, in whole USDT, whatever the inputs say.
 * The test wallet should only ever hold a few dollars.
 */
export const MAX_TEST_TOTAL_USDT = 10;

/** Most recipients one test run may pay. */
export const MAX_RECIPIENTS = 5;

/** Most wallets one private payout may pay (the vault's design allows up to 20 per payout). */
export const MAX_PAYOUT_RECIPIENTS = 20;

/** BNB the agent wallet should hold for gas before a payout: 0.0005 BNB, in wei. */
export const MIN_GAS_WEI = 500_000_000_000_000n;

/** Longest a payout may be spread over, so Hinkal's relayer pays recipients at different times. */
export const MAX_SPREAD_MINUTES = 24 * 60;

/**
 * The demo vault on BNB Chain testnet (chain 97), from agent-budget-vault deployments/bsc-testnet.json.
 * The Nym check reads it as the agent would, with no key.
 */
export const DEMO_VAULT_TESTNET = {
  chainId: 97,
  address: "0x2499D3eb3dDC09eDD0D895CBcA26756EF6Fa7485",
  rpc: "https://bsc-testnet-rpc.publicnode.com",
} as const;
