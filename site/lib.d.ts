export function makeLib(ethers: unknown): {
  leafOf(address: string, salt: string): string;
  rootOfLeaves(leaves: string[]): string;
  parseLines(text: string): { address: string; label?: string }[];
  makeList(
    entries: { address: string; label?: string }[],
    randomBytes32: () => Uint8Array,
  ): { recipients: { address: string; salt: string; label?: string }[]; root: string };
  parseAmount(raw: string, decimals: number): bigint;
  formatAmount(units: bigint, decimals: number): string;
  grossFor(amount: bigint, fee: { flatFee: bigint; variableRate: bigint }): bigint;
  cost(
    amounts: string[],
    fee: { flatFee: bigint; variableRate: bigint },
    decimals: number,
  ): { wallets: number; total: string; fees: string; gross: string };
};
