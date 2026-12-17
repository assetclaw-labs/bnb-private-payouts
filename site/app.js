// The demo page. Reads public BNB Chain data in the browser and runs the two tools on the page.
// It signs nothing and sends nothing anywhere except read-only calls to public BNB Chain nodes.

import { ethers } from "./vendor/ethers.min.js";
import { makeLib } from "./lib.js?v=2";

const lib = makeLib(ethers);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const MAINNET_RPC = "https://bsc-rpc.publicnode.com";
const USDT = "0x55d398326f99059fF775485246999027B3197955";
const HINKAL = "0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4";
const DEMO_VAULT = "0xBfc6215bC8d4e8063C4B8BEDa25D17ff5eb4AeD3";
const DECIMALS = 18;

const fmtUsd = (units) =>
  Number(ethers.formatUnits(units, DECIMALS)).toLocaleString("en-US", { maximumFractionDigits: 0 });

async function live() {
  const main = new ethers.JsonRpcProvider(MAINNET_RPC, 56, { staticNetwork: true });
  const usdt = new ethers.Contract(USDT, ["function balanceOf(address) view returns (uint256)"], main);
  const vault = new ethers.Contract(
    DEMO_VAULT,
    ["function paused() view returns (bool)", "function privateRecipientsRoot() view returns (bytes32)"],
    main,
  );
  const show = (id, p, ok) =>
    p.then(ok, () => {
      $(id).textContent = "couldn't read";
      $(id).classList.add("bad");
    });
  show("live-block", main.getBlockNumber(), (n) => ($("live-block").textContent = n.toLocaleString("en-US")));
  show("live-pool", usdt.balanceOf(HINKAL), (b) => ($("live-pool").textContent = `${fmtUsd(b)} USDT`));
  show("live-vault", Promise.all([main.getCode(DEMO_VAULT), vault.paused(), vault.privateRecipientsRoot()]), ([code, paused, root]) => {
    if (code === "0x") {
      $("live-vault").textContent = "not found";
      return;
    }
    $("live-vault").innerHTML = paused ? '<span class="bad">Paused</span>' : '<span class="good">Active</span>';
    const set = /^0x0+$/.test(root) ? "no private list set yet" : `private list fingerprint ${root.slice(0, 10)}…`;
    $("live-root").insertAdjacentText("afterbegin", `${set} · `);
  });
}

/** Like lib.parseAmount, but an empty box or 0 means zero. */
const orZero = (raw, decimals) => (/^\s*0*(\.0*)?\s*$/.test(raw) ? 0n : lib.parseAmount(raw, decimals));

function costTool() {
  const run = () => {
    const out = $("cost-out");
    try {
      const amounts = $("amounts").value.split(/[\s,;]+/).filter(Boolean);
      if (amounts.length === 0) throw new Error("Add at least one amount.");
      if (amounts.length > 20) throw new Error("At most 20 wallets per payout.");
      // A percent with up to 2 decimals is a whole number of basis points: 0.25% = 25.
      const bps = orZero($("fee-pct").value, 2);
      if (bps >= 10000n) throw new Error("The percent fee must be under 100.");
      const flatFee = orZero($("fee-flat").value, DECIMALS);
      const c = lib.cost(amounts, { flatFee, variableRate: bps }, DECIMALS);
      out.innerHTML = `<dl><dt>Wallets</dt><dd>${c.wallets}</dd><dt>They get</dt><dd>${esc(short(c.total))} USDT</dd><dt>Hinkal's fee</dt><dd>${esc(short(c.fees))} USDT</dd><dt>Taken from the vault</dt><dd>${esc(short(c.gross))} USDT</dd></dl>`;
    } catch (e) {
      out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  };
  for (const id of ["amounts", "fee-flat", "fee-pct"]) $(id).addEventListener("input", run);
  run();
}

function listTool() {
  let url;
  $("make-list").addEventListener("click", () => {
    const out = $("list-out");
    try {
      const entries = lib.parseLines($("wallets").value);
      const { recipients, root } = lib.makeList(entries, () => crypto.getRandomValues(new Uint8Array(32)));
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(new Blob([JSON.stringify({ fingerprint: root, recipients }, null, 2) + "\n"], { type: "application/json" }));
      out.innerHTML =
        `<p>${recipients.length} wallet${recipients.length === 1 ? "" : "s"}. The fingerprint to set on your vault. Paste it in when you create the vault and it applies at once; changing it later is an owner action that waits 48 hours:</p>` +
        `<p class="mono" id="list-root">${esc(root)}</p>` +
        `<p class="links"><button type="button" class="button ghost" id="copy-root">Copy fingerprint</button> <a class="button" download="recipients.json" href="${url}">Download recipients.json</a></p>` +
        `<p class="muted">The fingerprint and the file go together: each tap of Make the list gives new ones, so use the fingerprint and the file from the same tap. The file also holds the fingerprint.</p>` +
        `<p class="muted">Keep this file private and give it to your agent as RECIPIENT_LIST. It holds the salts; anyone with it can check which wallets are on your list.</p>`;
      $("copy-root").addEventListener("click", async (e) => {
        const b = e.currentTarget;
        try {
          await navigator.clipboard.writeText(root);
          b.textContent = "Copied";
        } catch {
          const r = document.createRange();
          r.selectNodeContents($("list-root"));
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
          b.textContent = "Selected: copy it now";
        }
      });
    } catch (e) {
      out.innerHTML = `<p class="err">${esc(e.message)}</p>`;
    }
  });
}

const short = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });

async function volume() {
  const box = $("volume-out");
  try {
    const r = await fetch("volume.json", { cache: "no-store" });
    const v = await r.json();
    const t = (v.totals || []).filter((x) => x.chainId === 56);
    if (t.length === 0) {
      box.innerHTML = "<p class=\"big\">No agent payouts yet</p><p class=\"muted\">The test payouts above were sent by the test script, which doesn't count toward the agent's volume.</p>";
      return;
    }
    box.innerHTML =
      '<div class="cards">' +
      t
        .map(
          (x) =>
            `<div class="card"><h3>${esc(x.token.toLowerCase() === USDT.toLowerCase() ? "USDT" : x.token)} on BNB Chain</h3>` +
            `<p class="big">${esc(short(x.paid))}</p><p class="muted">paid in ${esc(x.payouts)} ${x.payouts === 1 ? "payout" : "payouts"} to ${esc(x.walletsPaid)} wallets, ${esc(short(x.fees))} in fees</p></div>`,
        )
        .join("") +
      "</div>";
  } catch {
    box.innerHTML = '<p class="muted">Couldn\'t load the totals.</p>';
  }
}

costTool();
listTool();
volume();
live();
