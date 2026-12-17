import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CircuitCache, circuitFileUrls, evmCircuitNames, hinkalCircuitUrls, isHinkalProofFile, PAYOUT_CIRCUITS, useCircuitCache } from "../src/circuits.ts";
import type { FetchFn } from "../src/nym.ts";

const require = createRequire(import.meta.url);

function fakeFetch(calls: string[]): FetchFn {
  return async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    await new Promise((r) => setTimeout(r, 5));
    return new Response(`file:${url.split("/").pop()}`);
  };
}

test("Hinkal's SDK lists its EVM proof files on its own https host", () => {
  const names = evmCircuitNames();
  assert.ok(names.includes("1x2x1") && names.includes("2x6x1") && names.includes("Min0"), names.join(","));
  for (const [key, url] of Object.entries(hinkalCircuitUrls())) {
    if (key.startsWith("mainEVMCircuit")) assert.ok(isHinkalProofFile(url), url);
  }
});

test("only Hinkal's own proof files are fetched", () => {
  assert.equal(isHinkalProofFile("https://wallet-prodv12.hinkal.io/verifiers-v4/mainEVMCircuit1x2x1-4.wasm"), true);
  assert.equal(isHinkalProofFile("http://wallet-prodv12.hinkal.io/verifiers-v4/a.wasm"), false);
  assert.equal(isHinkalProofFile("https://hinkal.io.evil.com/a.zkey"), false);
  assert.equal(isHinkalProofFile("https://wallet-prodv12.hinkal.io/a.zkey?x=1"), false);
  assert.equal(isHinkalProofFile("https://wallet-prodv12.hinkal.io/a.js"), false);
});

test("each file is downloaded once, then read from the folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "circuits-"));
  try {
    const calls: string[] = [];
    const cache = new CircuitCache(fakeFetch(calls), dir);
    const url = hinkalCircuitUrls().mainEVMCircuit1x2x1v4Wasm;
    const [a, b] = await Promise.all([cache.local(url), cache.local(url)]);
    assert.equal(a, b);
    assert.equal(await cache.local(url), a);
    assert.equal(calls.length, 1);
    assert.equal(readFileSync(a, "utf8"), "file:mainEVMCircuit1x2x1-4.wasm");
    await cache.prefetch(["1x2x1"]);
    assert.equal(calls.length, 2); // the .zkey
    await assert.rejects(cache.local("https://example.com/x.wasm"), /Not one of Hinkal's proof files/);
    await assert.rejects(cache.prefetch(["9x9x9"]), /no EVM circuit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("when Hinkal's SDK proves locally, its worker gets the local files, not a download link", async () => {
  const dir = mkdtempSync(join(tmpdir(), "circuits-"));
  try {
    const sdkDir = dirname(require.resolve("@hinkal/common"));
    const sdkRequire = createRequire(join(sdkDir, "index.cjs"));
    const perform = sdkRequire(join(sdkDir, "common/src/webworker/performTaskWithWorker.cjs"));
    // Stand in for the real worker, so no proof is made and nothing leaves the machine.
    const given: Record<string, unknown>[] = [];
    perform.performTaskWithWorker = async (task: { payload: { data: Record<string, unknown> } }) => {
      given.push(task.payload.data);
      return { publicSignals: [], zkCallData: [] };
    };
    const calls: string[] = [];
    useCircuitCache(new CircuitCache(fakeFetch(calls), dir));

    const { generateZkProofSelf } = sdkRequire(join(sdkDir, "common/src/functions/snarkjs/generateZkProofSelf.cjs"));
    await generateZkProofSelf(56, "mainEVMCircuit1x2x1", { any: "input" });

    assert.equal(calls.length, 2);
    assert.equal(given.length, 1);
    assert.equal(given[0].wasmFilePath, join(dir, "mainEVMCircuit1x2x1-4.wasm"));
    assert.equal(given[0].zKeyFilePath, join(dir, "mainEVMCircuit1x2x1_final-4.zkey"));
    assert.deepEqual(given[0].input, { any: "input" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("every proof circuit a payout can use is one of Hinkal's files, commitment calculators included", async () => {
  for (const name of PAYOUT_CIRCUITS) {
    const [wasm, zkey] = circuitFileUrls(name);
    assert.ok(isHinkalProofFile(wasm) && wasm.endsWith(".wasm"), name);
    assert.ok(isHinkalProofFile(zkey) && zkey.endsWith(".zkey"), name);
  }
  assert.ok(PAYOUT_CIRCUITS.includes("commitmentCalculator1x2"));
  const dir = mkdtempSync(join(tmpdir(), "circuits-"));
  try {
    const calls: string[] = [];
    const cache = new CircuitCache(fakeFetch(calls), dir);
    assert.deepEqual(cache.missing(["commitmentCalculator1x2"]), ["commitmentCalculator1x2"]);
    await cache.prefetch(["commitmentCalculator1x2"]);
    assert.equal(calls.length, 2);
    assert.deepEqual(cache.missing(["commitmentCalculator1x2", "1x2x1"]), ["1x2x1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
