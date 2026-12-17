import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAmount, grossNeeded, makePlan, parseAmount, parseRecipients, PlanError } from "../src/plan.ts";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const SELF = "0x3333333333333333333333333333333333333333";

test("amounts parse without floating point", () => {
  assert.equal(parseAmount("2.5", 18), 2_500_000_000_000_000_000n);
  assert.equal(parseAmount("1", 6), 1_000_000n);
  assert.equal(formatAmount(2_500_000_000_000_000_000n, 18), "2.5");
  assert.throws(() => parseAmount("0", 18), PlanError);
  assert.throws(() => parseAmount("-1", 18), PlanError);
  assert.throws(() => parseAmount("1e3", 18), PlanError);
  assert.throws(() => parseAmount("0.1234567", 6), PlanError);
});

test("recipients are checked", () => {
  assert.deepEqual(parseRecipients(`${A}, ${B}`), [A, B]);
  assert.throws(() => parseRecipients(`${A},${A.toUpperCase().replace("0X", "0x")}`), /twice/);
  assert.throws(() => parseRecipients("0x123"), /not an EVM address/);
  assert.throws(() => parseRecipients(`${SELF}`, SELF), /test wallet itself/);
  assert.throws(() => parseRecipients("0x0000000000000000000000000000000000000000"), /zero address/);
});

test("check mode needs no recipients", () => {
  const p = makePlan({ mode: "check", decimals: 18 });
  assert.equal(p.mode, "check");
  assert.equal(p.total, 0n);
});

test("send plan totals and the test ceiling", () => {
  const p = makePlan({ mode: "send", recipients: `${A} ${B}`, amountEach: "2.5", decimals: 18, self: SELF });
  assert.equal(p.total, 5_000_000_000_000_000_000n);
  assert.throws(
    () => makePlan({ mode: "send", recipients: `${A} ${B}`, amountEach: "5.01", decimals: 18 }),
    /ceiling/,
  );
  assert.throws(() => makePlan({ mode: "send", recipients: "", amountEach: "1", decimals: 18 }), /at least one/);
  assert.throws(() => makePlan({ mode: "pay-everyone", decimals: 18 }), /Unknown mode/);
  const six = Array.from({ length: 6 }, (_, i) => `0x${(i + 1).toString().repeat(40)}`).join(",");
  assert.throws(() => makePlan({ mode: "send", recipients: six, amountEach: "1", decimals: 18 }), /At most 5/);
});

test("one amount per recipient, or one for all", () => {
  const p = makePlan({ mode: "send", recipients: `${A},${B}`, amountEach: "0.4, 0.6", decimals: 18, self: SELF });
  assert.deepEqual(p.amounts, [400_000_000_000_000_000n, 600_000_000_000_000_000n]);
  assert.equal(p.total, 1_000_000_000_000_000_000n);
  const same = makePlan({ mode: "send", recipients: `${A},${B}`, amountEach: "0.5", decimals: 18 });
  assert.deepEqual(same.amounts, [500_000_000_000_000_000n, 500_000_000_000_000_000n]);
  assert.throws(() => makePlan({ mode: "send", recipients: `${A},${B}`, amountEach: "1,2,3", decimals: 18 }), /2 recipients but 3 amounts/);
  assert.throws(() => makePlan({ mode: "send", recipients: `${A},${B}`, amountEach: "6,5", decimals: 18 }), /ceiling/);
  const fee = { flatFee: 20_000_000_000_000_000n, variableRate: 0n };
  assert.equal(grossNeeded(p, fee), 1_040_000_000_000_000_000n);
});

test("gross-up matches the SDK's rounding", () => {
  const p = makePlan({ mode: "send", recipients: `${A} ${B}`, amountEach: "2.5", decimals: 18 });
  // 25 bps grossed up: ceil(2.5e18 * 25 / 9975) per recipient, plus the flat fee.
  const variable = (2_500_000_000_000_000_000n * 25n + 9_974n) / 9_975n;
  const flat = 100_000_000_000_000_000n; // 0.1 USDT
  assert.equal(grossNeeded(p, { flatFee: flat, variableRate: 25n }), (2_500_000_000_000_000_000n + variable + flat) * 2n);
  assert.equal(grossNeeded(p, { flatFee: 0n, variableRate: 0n }), p.total);
  assert.throws(() => grossNeeded(p, { flatFee: 0n, variableRate: 10_000n }), PlanError);
});
