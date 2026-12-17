// Week 4 check: does the agent's traffic really go through Nym, and what does it cost in time?
//
// Runs the same read-only calls twice in one process, first direct, then through Nym's mixnet:
//   1. ask an IP echo service which address it sees
//   2. read BNB Smart Chain's latest block from the public RPC
//   3. sign in to Hinkal with a brand-new, never-funded wallet and read today's USDT fee
//   4. read the demo vault on BNB Chain testnet as the agent does before a payout (no key)
//   5. download speed for Hinkal's proof files: direct, the whole of one circuit; through Nym,
//      as many bytes of the same file as arrive in two minutes (the whole set takes far longer)
// Detection: every TCP connection the process opens is logged, by host. In the Nym phase, a
// connection straight to an RPC, to Hinkal or to the IP echo service is a leak, and so is a
// connection to any host that isn't part of Nym itself (one the tunnel didn't open while coming
// up, or a nymtech.net host). Either fails the run.
// Prevention: the Nym phase runs with the agent's bypass guard on (guard.ts), and the check makes
// one deliberate direct call to the RPC, which the guard must stop before it connects.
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
import { DEFAULT_BSC_RPC, DEMO_VAULT_TESTNET, USDT_BSC } from "../src/config.ts";
import { agentHosts, guardDirect } from "../src/guard.ts";
import { connect, readiness } from "../src/hinkal.ts";
import { CircuitCache, hinkalCircuitUrls } from "../src/circuits.ts";
import { nymSettingsFromEnv, routeTraffic, startNym, type FetchFn } from "../src/nym.ts";
import { formatAmount } from "../src/plan.ts";

const { ethers } = createRequire(import.meta.url)("ethers") as typeof EthersNs;

const RPC = process.env.BSC_RPC_URL || DEFAULT_BSC_RPC;
const IP_ECHO = "https://api.ipify.org?format=json";
const RPC_HOST = new URL(RPC).hostname;
const agentWatched = agentHosts([RPC, DEFAULT_BSC_RPC, DEMO_VAULT_TESTNET.rpc]);
/** Hosts that must never be reached directly while Nym is on. */
const watched = (host: string) => agentWatched(host) || host === "api.ipify.org";
const VAULT_READ_ABI = [
  "function paused() view returns (bool)",
  "function privateRecipientsRoot() view returns (bytes32)",
] as const;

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

const SAMPLE_MS = 120_000;
const kbps = (bytes: number, ms: number) => `${Math.round(bytes / 1000 / Math.max(ms / 1000, 0.001))} KB/s`;

/** Reads the circuit's .zkey for up to two minutes and reports the speed. Keeps nothing. */
async function sampleSpeed(fetchFn: FetchFn): Promise<string> {
  const url = hinkalCircuitUrls()[`mainEVMCircuit${CIRCUIT}v4Zkey`];
  const stop = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => stop.abort(), SAMPLE_MS);
  let bytes = 0;
  try {
    const r = await fetchFn(url, { signal: stop.signal });
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
    }
  } catch (e) {
    if (!stop.signal.aborted) throw e;
  } finally {
    clearTimeout(timer);
  }
  if (bytes === 0) throw new Error("no bytes arrived in two minutes");
  const ms = Date.now() - t0;
  const fullMin = (40.7e6 / (bytes / (ms / 1000))) / 60;
  return `${(bytes / 1e6).toFixed(1)} MB in ${(ms / 1000).toFixed(0)} s, ${kbps(bytes, ms)} (the 40.7 MB set would take ~${Math.round(fullMin)} min)`;
}

async function runCalls(fetchFn: FetchFn, circuits?: CircuitCache) {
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
  const vault = await measure(async () => {
    const p = new ethers.JsonRpcProvider(DEMO_VAULT_TESTNET.rpc, DEMO_VAULT_TESTNET.chainId, { staticNetwork: true });
    try {
      const v = new ethers.Contract(DEMO_VAULT_TESTNET.address, VAULT_READ_ABI, p);
      const [paused, root] = await Promise.all([v.paused(), v.privateRecipientsRoot()]);
      return `${paused ? "paused" : "active"}, ${/^0x0+$/.test(root) ? "no private list set" : "private list set"}`;
    } finally {
      p.destroy();
    }
  });
  const proofFiles = await measure(async () => {
    if (circuits) {
      await circuits.prefetch([CIRCUIT]);
      const bytes = circuits.downloads.reduce((n, d) => n + d.bytes, 0);
      const ms = circuits.downloads.reduce((n, d) => n + d.ms, 0);
      return `${circuits.downloads.length} files, ${(bytes / 1e6).toFixed(1)} MB, ${kbps(bytes, ms)}`;
    }
    return sampleSpeed(fetchFn);
  });
  return { ip, block, hinkal, vault, proofFiles };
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
  // The same guard the agent installs with NYM=on (useNymIfOn), plus the testnet RPC and the IP echo.
  const guard = guardDirect(watched);

  phase = "nym";
  const viaNym = await runCalls(tunnel.value.fetch);

  // Prevention test: a plain fetch() to the RPC, which skips Nym on purpose. The guard must stop it.
  const before = guard.blocked.length;
  const bypass = await measure(async () => {
    await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' });
    return "reached the RPC directly";
  });
  const bypassBlocked = guard.blocked.length > before && !!bypass.error;
  const accidental = guard.blocked.slice(0, before);
  guard.stop();

  const tunnelHosts = new Set(connections.filter((c) => c.phase === "tunnel").map((c) => c.host));
  const isNym = (host: string) => tunnelHosts.has(host) || host === "nymtech.net" || host.endsWith(".nymtech.net");
  const leaks = connections.filter((c) => c.phase === "nym" && watched(c.host));
  const unexplained = [...new Set(connections.filter((c) => c.phase === "nym" && !watched(c.host) && !isNym(c.host)).map((c) => c.host))];
  const nymHosts = [...new Set(connections.filter((c) => c.phase !== "direct").map((c) => c.host))];
  const differentIp = !!direct.ip.value && !!viaNym.ip.value && direct.ip.value !== viaNym.ip.value;
  // The proof-file sample is information only: the agent downloads those files directly at setup.
  const allWorked = !viaNym.ip.error && !viaNym.block.error && !viaNym.hinkal.error && !viaNym.vault.error;

  log("");
  log("| Call | Direct | Through Nym |");
  log("|---|---|---|");
  log(`| Address the other side sees | ${show(direct.ip)} | ${show(viaNym.ip)} |`);
  log(`| BNB Chain latest block | ${show(direct.block)} | ${show(viaNym.block)} |`);
  log(`| Hinkal sign-in and fee | ${show(direct.hinkal)} | ${show(viaNym.hinkal)} |`);
  log(`| Agent reads its vault (BNB testnet) | ${show(direct.vault)} | ${show(viaNym.vault)} |`);
  log(`| Hinkal proof file download (circuit ${CIRCUIT}) | ${show(direct.proofFiles)} | ${show(viaNym.proofFiles)} |`);
  log("");
  log(`- Nym tunnel up in ${secs(tunnel.ms)}${settings.fast ? " (fast mode: no cover traffic)" : ""}.`);
  log(`- The address seen through Nym ${differentIp ? "is a Nym exit, not this machine" : "was NOT different from this machine's"}.`);
  log(`- Direct connections while Nym was on: ${nymHosts.length ? nymHosts.join(", ") : "none"} (Nym's own gateways and directory).`);
  log(`- Direct connections to the RPC, Hinkal or the IP service while Nym was on: ${leaks.length ? leaks.map((l) => l.host).join(", ") : "none"}.`);
  log(`- Direct connections to any other host that isn't Nym: ${unexplained.length ? unexplained.join(", ") : "none"}.`);
  log(`- Direct calls the guard stopped during the run: ${accidental.length ? accidental.map((b) => b.host).join(", ") : "none"}.`);
  log(`- Bypass test: a plain fetch() to ${RPC_HOST} that skips Nym on purpose was ${bypassBlocked ? "stopped by the guard before its DNS lookup" : `NOT stopped (${show(bypass)})`}.`);
  log("- The proof-file row is for information only: the agent downloads those files directly, once, at setup.");

  const ok = allWorked && differentIp && leaks.length === 0 && unexplained.length === 0 && accidental.length === 0 && bypassBlocked;
  log("");
  log(ok ? "Passed: every call went through Nym." : "Failed: see the lines above.");
  await tunnel.value.stop().catch(() => undefined);
  finish({ settings, tunnelMs: tunnel.ms, direct, viaNym, differentIp, leaks, unexplained, guardBlocked: guard.blocked, bypass, bypassBlocked, ok }, ok ? 0 : 1);
}

main().catch((e) => {
  log(`Stopped: ${(e as Error).message}`);
  finish({ error: (e as Error).message }, 1);
});
