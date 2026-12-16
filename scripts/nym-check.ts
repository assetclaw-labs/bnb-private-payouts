// Week 4 check: does the agent's traffic really go through Nym, and what does it cost in time?
//
// Runs the same read-only calls twice in one process, first direct, then through Nym's mixnet:
//   1. ask an IP echo service which address it sees
//   2. read BNB Smart Chain's latest block from the public RPC
//   3. sign in to Hinkal with a brand-new, never-funded wallet and read today's USDT fee
//   4. download one of Hinkal's proof circuits (its .wasm and .zkey), as the agent does before
//      it proves a payment on its own machine
// Every TCP connection the process opens is logged, by host. In the Nym phase, a connection
// straight to the RPC, to Hinkal or to the IP echo service counts as a leak and fails the run.
//
// Needs no secrets and sends nothing. Writes nym-check.json and a run summary.
// Env: BSC_RPC_URL, NYM_IPR, NYM_FAST, NYM_SETUP_TIMEOUT_MS.

import diagnostics from "node:diagnostics_channel";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { Socket } from "node:net";
import type * as EthersNs from "ethers";
import { DEFAULT_BSC_RPC, USDT_BSC } from "../src/config.ts";
import { connect, readiness } from "../src/hinkal.ts";
import { CircuitCache } from "../src/circuits.ts";
import { nymSettingsFromEnv, routeTraffic, startNym, type FetchFn } from "../src/nym.ts";
import { formatAmount } from "../src/plan.ts";

const { ethers } = createRequire(import.meta.url)("ethers") as typeof EthersNs;

const RPC = process.env.BSC_RPC_URL || DEFAULT_BSC_RPC;
const IP_ECHO = "https://api.ipify.org?format=json";
const RPC_HOST = new URL(RPC).hostname;
/** Hosts that must never be reached directly while Nym is on. */
const watched = (host: string) => host === RPC_HOST || host === "api.ipify.org" || host === "hinkal.io" || host.endsWith(".hinkal.io");

// Every outgoing TCP connection, by the host it was opened for.
let phase = "setup";
const connections: { phase: string; host: string; port?: number }[] = [];
diagnostics.subscribe("net.client.socket", (msg) => {
  const socket = (msg as { socket: Socket & { _host?: string } }).socket;
  const record = () => connections.push({ phase, host: socket._host || socket.remoteAddress || "?", port: socket.remotePort });
  socket.once("connect", record);
});

const lines: string[] = [];
function log(line = "") {
  console.log(line);
  lines.push(line);
}

async function measure<T>(work: () => Promise<T>) {
  const t0 = Date.now();
  try {
    const value = await work();
    return { ms: Date.now() - t0, value };
  } catch (e) {
    return { ms: Date.now() - t0, error: (e as Error).message };
  }
}

const CIRCUIT = "1x2x1";

async function runCalls(fetchFn: FetchFn, circuits: CircuitCache) {
  const ip = await measure(async () => {
    const r = await fetchFn(IP_ECHO, { signal: AbortSignal.timeout(90_000) });
    return ((await r.json()) as { ip: string }).ip;
  });
  const block = await measure(async () => {
    const p = new ethers.JsonRpcProvider(RPC, 56, { staticNetwork: true });
    try {
      return await p.getBlockNumber();
    } finally {
      p.destroy();
    }
  });
  const hinkal = await measure(async () => {
    // A fresh wallet made for this run only. It holds nothing and its key is thrown away.
    const s = await connect({ rpcUrl: RPC, privateKey: ethers.Wallet.createRandom().privateKey, proveRemotely: true });
    const r = await readiness(s);
    s.provider.destroy();
    if (!r.fee) throw new Error(r.feeError ?? "no fee");
    return `flat ${Number(formatAmount(r.fee.flatFee, USDT_BSC.decimals)).toFixed(4)} USDT + ${Number(r.fee.variableRate) / 100}%`;
  });
  const proofFiles = await measure(async () => {
    await circuits.prefetch([CIRCUIT]);
    const mb = circuits.downloads.reduce((n, d) => n + d.bytes, 0) / 1e6;
    return `${circuits.downloads.length} files, ${mb.toFixed(1)} MB`;
  });
  return { ip, block, hinkal, proofFiles };
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const show = (r: { ms: number; value?: unknown; error?: string }) =>
  r.error ? `failed after ${secs(r.ms)}: ${r.error}` : `${String(r.value)} (${secs(r.ms)})`;

function finish(summary: Record<string, unknown>, code: number): never {
  writeFileSync("nym-check.json", JSON.stringify({ ...summary, connections }, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  process.exit(code);
}

async function main() {
  const settings = nymSettingsFromEnv({ ...process.env, NYM: "on" });
  log("## Nym check: the agent's traffic, direct and through Nym");
  log(`- RPC: ${RPC_HOST}. Hinkal sign-in uses a new empty wallet. Nothing is sent.`);

  const scratch = mkdtempSync(join(tmpdir(), "nym-check-"));
  phase = "direct";
  const direct = await runCalls(fetch, new CircuitCache(fetch, join(scratch, "direct"), 15 * 60_000));

  phase = "tunnel";
  const tunnel = await measure(() => startNym(settings));
  if (tunnel.error || !tunnel.value) {
    log(`- Nym's tunnel didn't come up: ${tunnel.error}`);
    finish({ direct, tunnelError: tunnel.error }, 1);
  }
  routeTraffic(tunnel.value.fetch, tunnel.value.getUrl, join(scratch, "nym"));

  phase = "nym";
  // The same cache class the agent uses, with its own empty folder, so the files really download.
  const viaNym = await runCalls(tunnel.value.fetch, new CircuitCache(tunnel.value.fetch, join(scratch, "nym"), 15 * 60_000));

  const leaks = connections.filter((c) => c.phase === "nym" && watched(c.host));
  const nymHosts = [...new Set(connections.filter((c) => c.phase !== "direct").map((c) => c.host))];
  const differentIp = !!direct.ip.value && !!viaNym.ip.value && direct.ip.value !== viaNym.ip.value;
  const allWorked = !viaNym.ip.error && !viaNym.block.error && !viaNym.hinkal.error && !viaNym.proofFiles.error;

  log("");
  log("| Call | Direct | Through Nym |");
  log("|---|---|---|");
  log(`| Address the other side sees | ${show(direct.ip)} | ${show(viaNym.ip)} |`);
  log(`| BNB Chain latest block | ${show(direct.block)} | ${show(viaNym.block)} |`);
  log(`| Hinkal sign-in and fee | ${show(direct.hinkal)} | ${show(viaNym.hinkal)} |`);
  log(`| Hinkal proof files (circuit ${CIRCUIT}) | ${show(direct.proofFiles)} | ${show(viaNym.proofFiles)} |`);
  log("");
  log(`- Nym tunnel up in ${secs(tunnel.ms)}${settings.fast ? " (fast mode: no cover traffic)" : ""}.`);
  log(`- The address seen through Nym ${differentIp ? "is a Nym exit, not this machine" : "was NOT different from this machine's"}.`);
  log(`- Direct connections while Nym was on: ${nymHosts.length ? nymHosts.join(", ") : "none"} (Nym's own gateways and directory).`);
  log(`- Direct connections to the RPC, Hinkal or the IP service while Nym was on: ${leaks.length ? leaks.map((l) => l.host).join(", ") : "none"}.`);

  const ok = allWorked && differentIp && leaks.length === 0;
  log("");
  log(ok ? "Passed: every call went through Nym." : "Failed: see the lines above.");
  await tunnel.value.stop().catch(() => undefined);
  finish({ settings, tunnelMs: tunnel.ms, direct, viaNym, differentIp, leaks, ok }, ok ? 0 : 1);
}

main().catch((e) => {
  log(`Stopped: ${(e as Error).message}`);
  finish({ error: (e as Error).message }, 1);
});
