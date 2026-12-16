import { test } from "node:test";
import assert from "node:assert/strict";
import {
  leafOf,
  makeList,
  parseList,
  proofOf,
  rootOf,
  rootOfLeaves,
  unlisted,
  verifyProof,
} from "../src/recipients.ts";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const C = "0x3333333333333333333333333333333333333333";
const salt = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

test("the root doesn't depend on list order, and changes with any salt", () => {
  const one = parseList({ recipients: [{ address: A, salt: salt(1) }, { address: B, salt: salt(2) }, { address: C, salt: salt(3) }] });
  const two = parseList({ recipients: [{ address: C, salt: salt(3) }, { address: A, salt: salt(1) }, { address: B, salt: salt(2) }] });
  assert.equal(rootOf(one), rootOf(two));
  const salted = parseList({ recipients: [{ address: A, salt: salt(9) }, { address: B, salt: salt(2) }, { address: C, salt: salt(3) }] });
  assert.notEqual(rootOf(one), rootOf(salted));
});

test("a one-wallet list's root is its leaf", () => {
  assert.equal(rootOfLeaves([leafOf(A, salt(1))]), leafOf(A, salt(1)));
});

test("every wallet on a list of any size has a proof that checks against the root", () => {
  for (let n = 1; n <= 9; n++) {
    const leaves = Array.from({ length: n }, (_, i) => leafOf(`0x${(i + 1).toString(16).padStart(40, "0")}`, salt(i + 7)));
    const root = rootOfLeaves(leaves);
    for (const leaf of leaves) assert.ok(verifyProof(root, leaf, proofOf(leaves, leaf)), `n=${n}`);
    assert.ok(!verifyProof(root, leafOf(A, salt(999)), proofOf(leaves, leaves[0])));
  }
});

test("bad lists are refused", () => {
  assert.throws(() => parseList({ recipients: [] }), /non-empty/);
  assert.throws(() => parseList({ recipients: [{ address: "0x12", salt: salt(1) }] }), /valid address/);
  assert.throws(() => parseList({ recipients: [{ address: A, salt: "0x1234" }] }), /32-byte salt/);
  assert.throws(
    () => parseList({ recipients: [{ address: A, salt: salt(1) }, { address: A.toUpperCase().replace("0X", "0x"), salt: salt(2) }] }),
    /twice/,
  );
});

test("makeList gives each wallet its own salt and unlisted finds strangers", () => {
  const list = makeList([{ address: A, label: "Alice" }, { address: B }]);
  assert.equal(list.recipients.length, 2);
  assert.notEqual(list.recipients[0].salt, list.recipients[1].salt);
  assert.equal(list.recipients[0].label, "Alice");
  assert.deepEqual(unlisted(list, [A, C, "nonsense"]), [C, "nonsense"]);
});
