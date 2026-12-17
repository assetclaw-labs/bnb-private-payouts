// Hinkal's proof files, fetched through the agent's own transport and kept on disk.
//
// To make a zero-knowledge proof on this machine, Hinkal's SDK needs two files per circuit (a
// .wasm and a .zkey). They are the same public files for every user. Left alone, the SDK has a
// worker thread download them from Hinkal each time it proves, with its own HTTP client, so with
// Nym on those downloads would still go direct and show Hinkal the agent's address right before a
// payment. This module downloads each file once, through the transport it is given (Nym when
// NYM=on), saves it in a folder, and hands the worker the local copy instead.
//
// It wraps performTaskWithWorker in @hinkal/common 0.4.1 (pinned), which the SDK looks up at call
// time; a test checks that this still holds.

import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FetchFn } from "./nym.ts";

const require = createRequire(import.meta.url);

/** Default folder for the proof files. Override with HINKAL_CIRCUITS_DIR. */
export const DEFAULT_CIRCUITS_DIR = "hinkal-circuits";

function sdkModule<T>(relPath: string): T {
  const sdkDir = dirname(require.resolve("@hinkal/common"));
  return createRequire(join(sdkDir, "index.cjs"))(join(sdkDir, relPath)) as T;
}

/** Hinkal's list of production proof files: name to https URL. */
export function hinkalCircuitUrls(): Record<string, string> {
  const mod = sdkModule<{ prodVerifiers?: Record<string, string> }>("common/src/functions/snarkjs/constant.cjs");
  if (!mod.prodVerifiers) throw new Error("Hinkal's SDK changed: its list of proof files wasn't found.");
  return mod.prodVerifiers;
}

/** The EVM circuits (BNB Chain uses these), e.g. "1x2x1", "2x6x1", "Min0". */
export function evmCircuitNames(): string[] {
  const names = new Set<string>();
  for (const key of Object.keys(hinkalCircuitUrls())) {
    const m = /^mainEVMCircuit(.+)v4(Wasm|Zkey)$/.exec(key);
    if (m) names.add(m[1]);
  }
  return [...names];
}

/**
 * Every proof circuit a one-token payout on BNB Chain can use. The deposit and each payment are
 * proved with a main circuit (1 token, 2 or 6 notes in, 1 or 2 out, or Min0), and each payment
 * also proves the note it spends with a commitment calculator. Before December 17 only 1x2x1 and
 * 2x2x1 were downloaded ahead, so a payout through Nym fetched the rest through the mixnet and
 * stalled for minutes.
 */
export const PAYOUT_CIRCUITS = [
  "1x2x1",
  "1x2x2",
  "1x6x1",
  "1x6x2",
  "2x2x1",
  "Min0",
  "commitmentCalculator1x2",
  "commitmentCalculator1x6",
];

/** The .wasm and .zkey URLs of a circuit: a main EVM circuit ("1x2x1") or a full name ("commitmentCalculator1x2"). */
export function circuitFileUrls(name: string): [string, string] {
  const urls = hinkalCircuitUrls();
  const base = /^[0-9]+x[0-9]+x[0-9]+$|^Min0$/.test(name) ? `mainEVMCircuit${name}` : name;
  const pair: [string, string] = [urls[`${base}v4Wasm`], urls[`${base}v4Zkey`]];
  if (!pair[0] || !pair[1]) throw new Error(`Hinkal has no EVM circuit named ${name}.`);
  return pair;
}

/** Only Hinkal's own https proof files, never anything else a caller passes in. */
export function isHinkalProofFile(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const host = u.hostname;
  return (
    u.protocol === "https:" &&
    (host === "hinkal.io" || host.endsWith(".hinkal.io")) &&
    /^[A-Za-z0-9_.-]+\.(wasm|zkey)$/.test(basename(u.pathname)) &&
    !u.search &&
    !u.hash
  );
}

export class CircuitCache {
  readonly dir: string;
  readonly downloads: { file: string; bytes: number; ms: number }[] = [];
  private pending = new Map<string, Promise<string>>();

  private fetchFn: FetchFn;
  private timeoutMs: number;

  constructor(fetchFn: FetchFn, dir = DEFAULT_CIRCUITS_DIR, timeoutMs = 30 * 60_000) {
    this.fetchFn = fetchFn;
    this.dir = resolve(dir);
    this.timeoutMs = timeoutMs;
  }

  /** Local path of the file at this URL, downloading it first if it isn't in the folder yet. */
  local(url: string): Promise<string> {
    if (!isHinkalProofFile(url)) return Promise.reject(new Error(`Not one of Hinkal's proof files: ${url}`));
    const file = join(this.dir, basename(new URL(url).pathname));
    if (existsSync(file) && statSync(file).size > 0) return Promise.resolve(file);
    let p = this.pending.get(file);
    if (!p) {
      p = this.download(url, file).finally(() => this.pending.delete(file));
      this.pending.set(file, p);
    }
    return p;
  }

  private async download(url: string, file: string): Promise<string> {
    mkdirSync(this.dir, { recursive: true });
    console.log(`[proof file] downloading ${basename(file)}`);
    const t0 = Date.now();
    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok || !res.body) throw new Error(`Downloading ${basename(file)} failed: HTTP ${res.status}`);
    const tmp = `${file}.part`;
    try {
      await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
      if (statSync(tmp).size === 0) throw new Error(`Downloading ${basename(file)} gave an empty file.`);
      renameSync(tmp, file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    this.downloads.push({ file: basename(file), bytes: statSync(file).size, ms: Date.now() - t0 });
    return file;
  }

  /** The named circuits whose two files aren't in the folder yet. Downloads nothing. */
  missing(names: string[] | "all"): string[] {
    const wanted = names === "all" ? evmCircuitNames() : names;
    return wanted.filter((n) => {
      let pair: [string, string];
      try {
        pair = circuitFileUrls(n);
      } catch {
        return true;
      }
      return pair.some((u) => {
        const file = join(this.dir, basename(new URL(u).pathname));
        return !(existsSync(file) && statSync(file).size > 0);
      });
    });
  }

  /** Downloads both files of each named circuit ahead of time ("all" for every main EVM circuit). */
  async prefetch(names: string[] | "all"): Promise<string[]> {
    const wanted = names === "all" ? evmCircuitNames() : names;
    const pairs = wanted.map((n) => circuitFileUrls(n)); // an unknown name stops before any download
    const out: string[] = [];
    for (const pair of pairs) for (const u of pair) out.push(await this.local(u));
    return out;
  }
}

type Task = { payload?: { data?: Record<string, unknown> } } & Record<string, unknown>;
type PerformModule = { performTaskWithWorker: (task: Task) => Promise<unknown> };
const WRAPPED = Symbol.for("assetclaw.hinkalCircuitCache");

/**
 * From now on, when Hinkal's SDK proves on this machine, its proof files come from the cache
 * (downloaded through the cache's transport if missing), not from a direct download.
 */
export function useCircuitCache(cache: CircuitCache) {
  const mod = sdkModule<PerformModule & { [WRAPPED]?: CircuitCache }>("common/src/webworker/performTaskWithWorker.cjs");
  if (typeof mod.performTaskWithWorker !== "function") {
    throw new Error("Hinkal's SDK changed: its proof worker can't be wrapped.");
  }
  if (mod[WRAPPED]) {
    mod[WRAPPED] = cache;
    return;
  }
  const original = mod.performTaskWithWorker;
  mod[WRAPPED] = cache;
  mod.performTaskWithWorker = async (task: Task) => {
    const data = task?.payload?.data;
    const current = mod[WRAPPED]!;
    if (data && typeof data.wasmFilePath === "string" && typeof data.zKeyFilePath === "string" && data.wasmFilePath.startsWith("https://")) {
      const [wasmFilePath, zKeyFilePath] = await Promise.all([current.local(data.wasmFilePath), current.local(data.zKeyFilePath)]);
      task = { ...task, payload: { ...task.payload, data: { ...data, wasmFilePath, zKeyFilePath } } };
    }
    return original(task);
  };
}
