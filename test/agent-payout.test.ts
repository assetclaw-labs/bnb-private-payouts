import { test } from "node:test";
import assert from "node:assert/strict";
import { amountsFor } from "../scripts/agent-payout.ts";

test("one amount pays every wallet on the list", () => {
  assert.deepEqual(amountsFor("0.2", 3), ["0.2", "0.2", "0.2"]);
});

test("one amount per wallet keeps list order", () => {
  assert.deepEqual(amountsFor("0.1, 0.3", 2), ["0.1", "0.3"]);
});

test("a count that matches neither is refused", () => {
  assert.throws(() => amountsFor("0.1,0.2", 3), /one per wallet/);
});

test("the test total stays capped", () => {
  assert.throws(() => amountsFor("6", 2), /at most 10 USDT/);
});
