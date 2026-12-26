import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSavedSnapshot, saveSnapshot, snapshotMaxAgeHours, SNAPSHOT_FILE } from "../src/snapshots.ts";

const HOUR = 3_600_000;
const snap = { commitments: { chainId: 56, latestBlockNumber: 1 }, nullifiers: { chainId: 56 } };

test("a snapshot saved at setup is read back from disk while it is recent", () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-"));
  try {
    const now = Date.now();
    saveSnapshot(dir, snap, 56, now - 2 * HOUR);
    const read = readSavedSnapshot(dir, 24, 56, now);
    assert.ok("ageHours" in read);
    assert.deepEqual(read.snapshot, snap);
    assert.ok(Math.abs(read.ageHours - 2) < 0.01);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an old, missing, broken or other-chain snapshot is not used", () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-"));
  try {
    const now = Date.now();
    assert.equal(readSavedSnapshot(dir, 24, 56, now).snapshot, null);
    saveSnapshot(dir, snap, 56, now - 25 * HOUR);
    const old = readSavedSnapshot(dir, 24, 56, now);
    assert.equal(old.snapshot, null);
    assert.match("reason" in old ? old.reason : "", /over the 24 h limit/);
    saveSnapshot(dir, snap, 97, now);
    assert.equal(readSavedSnapshot(dir, 24, 56, now).snapshot, null);
    writeFileSync(join(dir, SNAPSHOT_FILE), "{not json");
    assert.equal(readSavedSnapshot(dir, 24, 56, now).snapshot, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the snapshot age limit defaults to 24 hours", () => {
  assert.equal(snapshotMaxAgeHours({}), 24);
  assert.equal(snapshotMaxAgeHours({ HINKAL_SNAPSHOT_MAX_AGE_HOURS: "6" }), 6);
  assert.equal(snapshotMaxAgeHours({ HINKAL_SNAPSHOT_MAX_AGE_HOURS: "nope" }), 24);
});
