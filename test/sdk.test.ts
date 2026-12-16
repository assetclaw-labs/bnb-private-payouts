import assert from "node:assert/strict";
import { test } from "node:test";

// Loads Hinkal's SDK the way the script does, with no network call.
import { createRequire } from "node:module";
import type * as HinkalNs from "@hinkal/common";

const require = createRequire(import.meta.url);

test("Hinkal SDK loads and has what the script uses", () => {
  const sdk = require("@hinkal/common") as typeof HinkalNs;
  const { prepareEthersHinkal } = require("@hinkal/common/providers/prepareEthersHinkal");
  assert.equal(typeof prepareEthersHinkal, "function");
  assert.equal(sdk.ExternalActionId.Transact, "Transact");
  const proto = sdk.Hinkal.prototype as unknown as Record<string, unknown>;
  for (const m of ["depositAndWithdraw", "deposit", "withdraw", "getFeeStructure", "getTotalBalances", "checkSendTransactionStatus", "isReceiveVaultSupported"]) {
    assert.equal(typeof proto[m], "function", m);
  }
});
