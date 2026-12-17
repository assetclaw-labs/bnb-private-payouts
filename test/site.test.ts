import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import type * as EthersNs from "ethers";
import { makeLib } from "../site/lib.js";
import { parseList, rootOf } from "../src/recipients.ts";
import { grossFor } from "../src/plan.ts";

const { ethers } = createRequire(import.meta.url)("ethers") as typeof EthersNs;
const lib = makeLib(ethers);

test("the demo page makes the same fingerprint the agent checks", () => {
  for (const n of [1, 2, 3, 5, 8]) {
    const entries = lib.parseLines(
      Array.from({ length: n }, (_, i) => `${ethers.Wallet.createRandom().address}${i % 2 ? " Name " + i : ""}`).join("\n"),
    );
    const { recipients, root } = lib.makeList(entries, () => randomBytes(32));
    assert.equal(root, rootOf(parseList({ recipients })), `n=${n}`);
    assert.equal(recipients[1]?.label ?? "", n > 1 ? "Name 1" : "");
  }
});

test("the demo page refuses bad and repeated wallets", () => {
  assert.throws(() => lib.parseLines("0x123 Ada"), /Line 1: "0x123" is not a wallet address/);
  const a = ethers.Wallet.createRandom().address;
  assert.throws(() => lib.parseLines(`${a}\n\n${a.toLowerCase()}`), /Line 3: .* twice/);
  assert.throws(() => lib.parseLines("  \n"), /at least one/);
});

test("the demo page's cost matches the agent's fee rule", () => {
  const fee = { flatFee: 19767348319825735n, variableRate: 25n };
  const c = lib.cost(["25", "40", "12.5"], fee, 18);
  const gross = ["25", "40", "12.5"].reduce((s, a) => s + grossFor(lib.parseAmount(a, 18), fee), 0n);
  assert.equal(c.gross, lib.formatAmount(gross, 18));
  assert.equal(c.total, "77.5");
  assert.equal(c.wallets, 3);
  assert.throws(() => lib.cost(["0"], fee, 18), /more than zero/);
});

test("every script the demo page loads parses as a module", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const dir = new URL("../site/", import.meta.url);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-parse-"));
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    const copy = path.join(tmp, f.replace(/\.js$/, ".mjs"));
    fs.copyFileSync(new URL(f, dir), copy);
    const r = spawnSync(process.execPath, ["--check", copy], { encoding: "utf8" });
    assert.equal(r.status, 0, `site/${f} has a syntax error:\n${r.stderr}`);
  }
});
