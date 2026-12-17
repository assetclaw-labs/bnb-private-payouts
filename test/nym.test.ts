import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as EthersNs from "ethers";
import { hinkalHttp, nymSettingsFromEnv, redactPath, routeTraffic, type FetchFn, type GetUrlFn } from "../src/nym.ts";

const require = createRequire(import.meta.url);
const { ethers } = require("ethers") as typeof EthersNs;

test("Nym is off unless NYM says on", () => {
  assert.equal(nymSettingsFromEnv({}).enabled, false);
  assert.equal(nymSettingsFromEnv({ NYM: "off" }).enabled, false);
  assert.equal(nymSettingsFromEnv({ NYM: "ON" }).enabled, true);
  assert.equal(nymSettingsFromEnv({ NYM: "true" }).enabled, true);
  assert.throws(() => nymSettingsFromEnv({ NYM: "maybe" }), /on or off/);
  const s = nymSettingsFromEnv({ NYM: "on", NYM_IPR: " abc ", NYM_FAST: "yes", NYM_SETUP_TIMEOUT_MS: "5000", HINKAL_CIRCUITS_DIR: "/tmp/c" });
  assert.deepEqual(s, { enabled: true, preferredIpr: "abc", fast: true, setupTimeoutMs: 5000, circuitsDir: "/tmp/c" });
  assert.equal(nymSettingsFromEnv({}).circuitsDir, "hinkal-circuits");
  assert.throws(() => nymSettingsFromEnv({ NYM: "on", NYM_SETUP_TIMEOUT_MS: "10" }), /at least 1000/);
});

test("with routing on, RPC calls and Hinkal's API calls all go through the given transport", async () => {
  const seen: string[] = [];
  const fakeFetch: FetchFn = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    seen.push(`fetch ${req.method} ${new URL(req.url).host}`);
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
  };
  const fakeGetUrl: GetUrlFn = async (req) => {
    const body = JSON.parse(new TextDecoder().decode(req.body!));
    seen.push(`rpc ${new URL(req.url).host} ${body.method}`);
    const reply = { jsonrpc: "2.0", id: body.id, result: body.method === "eth_chainId" ? "0x38" : "0x2a" };
    return { statusCode: 200, statusMessage: "OK", headers: { "content-type": "application/json" }, body: new TextEncoder().encode(JSON.stringify(reply)) };
  };

  // Load the SDK first, as the agent does, so routing has to work after the SDK's client exists.
  require("@hinkal/common");
  routeTraffic(fakeFetch, fakeGetUrl);

  // ethers, as used by our code and by Hinkal's SDK.
  const provider = new ethers.JsonRpcProvider("https://bsc-rpc.publicnode.com", 56, { staticNetwork: true });
  assert.equal(await provider.getBlockNumber(), 42);
  provider.destroy();

  // Hinkal's relayer call that carries a payout schedule.
  const sdkDir = dirname(require.resolve("@hinkal/common"));
  const relayer = createRequire(join(sdkDir, "index.cjs"))(join(sdkDir, "common/src/API/callRelayer.cjs"));
  assert.deepEqual(await relayer.callRelayerScheduleTransactionsAPI({ test: 1 }), { ok: true });

  // A direct axios call inside the SDK.
  const { axios } = hinkalHttp();
  await (axios as unknown as { get(u: string): Promise<unknown> }).get("https://api.hinkal.io/x");

  assert.deepEqual(seen, [
    "rpc bsc-rpc.publicnode.com eth_blockNumber",
    "fetch POST enclave-server.hinkal.io",
    "fetch GET api.hinkal.io",
  ]);
});

test("logged paths keep the host and route but cut addresses and queries", () => {
  assert.equal(
    redactPath("https://api.example.io/v1/balances/0xac20f5c82C94e6cB49980B18c38c0cAF0C11B5B6?key=secret"),
    "api.example.io/v1/balances/0x…",
  );
  assert.equal(redactPath("not a url"), "?");
});
