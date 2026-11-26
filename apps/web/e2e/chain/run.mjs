#!/usr/bin/env node
/**
 * Browser end-to-end against a LOCAL chain (never a real network, never real funds):  pnpm --filter @remitweft/web e2e:chain
 *
 * What runs:
 *   - anvil (chain id 1990) with MockQUSDC at the pinned QUSDC address and a freshly deployed ReportAnchor, exactly as
 *     scripts/rehearsal/run.sh sets them up. anvil's PUBLIC dev accounts are the only keys: account 0 is the treasury (owner,
 *     payer and signer), account 1 the supplier.
 *   - the Vite dev server for this app, pointed at the local node with VITE_RPC_URLS and at the new ReportAnchor with
 *     VITE_ANCHOR_ADDRESS (a "configured" trusted anchor).
 *   - headless Chromium with a minimal EIP-1193 `window.ethereum` shim that forwards to anvil. anvil signs for its dev account,
 *     so eth_sendTransaction and eth_signTypedData_v4 work. The shim stands in for a wallet and logs every request.
 *   - the real `useWorkspace()` actions, driven through the harness page (e2e/chain/harness.html):
 *       connect -> create ledger -> import sample -> (report refused: payer not bound) -> bind payer -> pay with reference ->
 *       the transfer is CHAIN-referenced -> pay plain -> sign an allocation -> build report -> anchor -> verify VALID.
 *     Then the report the browser built is checked by the separate read-only verifier program (VALID; tampered copy INVALID;
 *     wrong trusted registry INVALID).
 *
 * Needs: anvil, cast, forge on PATH, Node 22+, and a Chromium that playwright-core can launch (E2E_CHROMIUM=/path/to/chrome to
 * choose one). Processes started here are stopped by exact PID, and only after checking the PID is still ours.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "../..");
const ROOT = resolve(APP, "../..");
const QUSDC = "0x3F43DA82eC9A4f5285F10FaF1F26EcA7319E5DA5";
const lc = (s) => s.toLowerCase();

let passed = 0;
const say = (s = "") => console.log(s);
const step = (s) => say(`\n==> ${s}`);
const ok = (s) => {
  passed += 1;
  say(`    ok: ${s}`);
};
const check = (cond, name, detail) => {
  if (!cond) throw new Error(`CHECK FAILED: ${name}${detail === undefined ? "" : `\n      ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  ok(name);
};
const eq = (actual, expected, name) => {
  try {
    assert.deepEqual(actual, expected);
  } catch {
    throw new Error(`CHECK FAILED: ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`);
  }
  ok(`${name}`);
};

const sh = (cmd, args, opts = {}) => (execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }) ?? "").trim();

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function rpcCall(url, method, params = []) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

async function until(fn, what, ms = 30_000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ---- process bookkeeping: exact PIDs only -------------------------------------------------------------------------
const started = []; // { name, child, mustContain }
function stopAll() {
  for (const { name, child, mustContain } of started.splice(0).reverse()) {
    const pid = child.pid;
    if (!pid) continue;
    let cmd = "";
    try {
      cmd = sh("ps", ["-p", String(pid), "-o", "command="]);
    } catch {
      continue; // already gone
    }
    if (mustContain.every((s) => cmd.includes(s))) {
      try {
        process.kill(pid);
        say(`stopped ${name} (pid ${pid})`);
      } catch {
        /* gone */
      }
    } else {
      say(`NOT stopping pid ${pid}: it is no longer the ${name} this script started`);
    }
  }
}
process.on("exit", stopAll);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

// ---- the wallet shim (runs in the page before any app code) --------------------------------------------------------
function shimSource(rpc, account) {
  return `(() => {
  const RPC = ${JSON.stringify(rpc)};
  const NODE_CHAIN = "0x7c6";
  let id = 0;
  // what the "wallet" currently has selected: the runner can move it (a person picking another account or network)
  let account = ${JSON.stringify(account)};
  let chainHex = null; // null = the node's own chain
  const handlers = {};
  const fire = (event) => (handlers[event] || []).slice().forEach((h) => h());
  window.__walletLog = [];
  const call = async (method, params) => {
    const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    const j = await res.json();
    if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; throw e; }
    return j.result;
  };
  // the page-side handle of the runner: pick another account or network, with or without telling the page (a real wallet announces it
  // with accountsChanged / chainChanged; the page must also cope with a change it never heard about)
  window.__e2eWallet = {
    switchAccount(a, emit) { account = a; if (emit !== false) fire("accountsChanged"); },
    switchChain(hex, emit) { chainHex = hex; if (emit !== false) fire("chainChanged"); },
  };
  window.ethereum = {
    isE2EShim: true,
    async request({ method, params = [] }) {
      window.__walletLog.push(method === "eth_sendTransaction" ? { method, params: params[0] } : { method });
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [account];
        case "eth_chainId":
          return chainHex ?? call(method, params);
        case "wallet_switchEthereumChain":
          chainHex = null;
          return null;
        case "wallet_addEthereumChain":
          return null;
        case "eth_sendTransaction": {
          // what a real EIP-1193 wallet does: refuse a request for another chain or for an account it has not selected
          const { chainId, ...tx } = params[0];
          if (chainId !== undefined && chainId.toLowerCase() !== (chainHex ?? NODE_CHAIN)) { const e = new Error("the transaction's chainId does not match the wallet's network"); e.code = -32603; throw e; }
          if (tx.from.toLowerCase() !== account.toLowerCase()) { const e = new Error("the requested account has not been authorized by the user"); e.code = 4100; throw e; }
          return call(method, [tx]);
        }
        case "eth_signTypedData_v4": {
          const [from, data] = params;
          return call(method, [from, typeof data === "string" ? JSON.parse(data) : data]);
        }
        default:
          return call(method, params);
      }
    },
    on(event, handler) { (handlers[event] ||= []).push(handler); },
    removeListener(event, handler) { handlers[event] = (handlers[event] || []).filter((h) => h !== handler); },
  };
})();`;
}

// ---- main ---------------------------------------------------------------------------------------------------------
async function main() {
  for (const tool of ["anvil", "cast", "forge"]) {
    try {
      sh("which", [tool]);
    } catch {
      throw new Error(`missing tool: ${tool}`);
    }
  }
  const work = mkdtempSync(join(tmpdir(), "remitweft-e2e-chain."));
  say("RemitWeft browser E2E against a LOCAL chain (nothing real is touched)");
  say(`  work directory: ${work}`);

  // 1. anvil
  const anvilPort = await freePort();
  const RPC = `http://127.0.0.1:${anvilPort}`;
  step(`start anvil (chain id 1990) on ${RPC}`);
  const anvil = spawn("anvil", ["--chain-id", "1990", "--hardfork", "paris", "--port", String(anvilPort), "--host", "127.0.0.1", "--silent"], { stdio: ["ignore", "ignore", "ignore"] });
  started.push({ name: "anvil", child: anvil, mustContain: ["anvil", `--port ${anvilPort}`] });
  await until(async () => (await rpcCall(RPC, "eth_chainId")) === "0x7c6", "anvil", 20_000);
  const [TREASURY, SUPPLIER, OTHER, THIRD] = (await rpcCall(RPC, "eth_accounts")).map(lc);
  ok(`anvil answers chain 1990; treasury ${TREASURY}, supplier ${SUPPLIER} (public dev accounts)`);

  // 2. MockQUSDC at the pinned address, ReportAnchor
  step("put MockQUSDC at the pinned QUSDC address, fund the treasury, deploy ReportAnchor");
  const forgeEnv = { ...process.env, FOUNDRY_OUT: join(work, "forge-out"), FOUNDRY_CACHE_PATH: join(work, "forge-cache") };
  sh("forge", ["build"], { cwd: join(ROOT, "contracts"), env: forgeEnv });
  const runtime = JSON.parse(readFileSync(join(work, "forge-out/MockQUSDC.sol/MockQUSDC.json"), "utf8")).deployedBytecode.object;
  await rpcCall(RPC, "anvil_setCode", [QUSDC, runtime]);
  sh("cast", ["send", QUSDC, "mint(address,uint256)", TREASURY, "100000000", "--rpc-url", RPC, "--unlocked", "--from", TREASURY]);
  const deployOut = sh("forge", ["script", "script/Deploy.s.sol:Deploy", "--rpc-url", RPC, "--broadcast", "--unlocked", "--sender", TREASURY], { cwd: join(ROOT, "contracts"), env: forgeEnv });
  const anchorMatch = deployOut.match(/^\s*ReportAnchor\s*:\s*(0x[0-9a-fA-F]{40})/m);
  if (!anchorMatch) throw new Error(`could not read the ReportAnchor address from the deploy output:\n${deployOut}`);
  const ANCHOR = lc(anchorMatch[1]);
  eq(sh("cast", ["call", ANCHOR, "VERSION()(string)", "--rpc-url", RPC]), '"remitweft.anchor/v1"', "ReportAnchor VERSION()");
  eq(sh("cast", ["call", QUSDC, "balanceOf(address)(uint256)", TREASURY, "--rpc-url", RPC]).split(" ")[0], "100000000", "treasury QUSDC balance (base units)");
  // blocks every second from here on, so a transaction really waits for its 2 confirmations
  await rpcCall(RPC, "evm_setIntervalMining", [1]);
  ok("blocks now arrive every second (confirmations are real waits)");

  // 3. the app
  const appPort = await freePort();
  const APP_URL = `http://127.0.0.1:${appPort}`;
  step(`start the web app (Vite dev server) on ${APP_URL} with VITE_RPC_URLS=${RPC} and VITE_ANCHOR_ADDRESS=${ANCHOR}`);
  const viteBin = join(dirname(createRequire(join(APP, "package.json")).resolve("vite/package.json")), "bin/vite.js");
  const viteLog = join(work, "vite.log");
  const logFd = (await import("node:fs")).openSync(viteLog, "w");
  const vite = spawn(process.execPath, [viteBin, "--port", String(appPort), "--strictPort", "--host", "127.0.0.1"], {
    cwd: APP,
    env: { ...process.env, VITE_RPC_URLS: RPC, VITE_ANCHOR_ADDRESS: ANCHOR },
    stdio: ["ignore", logFd, logFd],
  });
  started.push({ name: "vite", child: vite, mustContain: ["vite.js", `--port ${appPort}`] });
  await until(async () => (await fetch(`${APP_URL}/e2e/chain/harness.html`)).ok, "the dev server", 30_000);
  ok("dev server is up");

  // 4. the browser
  step("open the harness page in headless Chromium with the wallet shim");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true, ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}) });
  try {
    const context = await browser.newContext();
    await context.addInitScript({ content: shimSource(RPC, TREASURY) });
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") problems.push(`console.error: ${m.text()}`);
    });
    await page.goto(`${APP_URL}/e2e/chain/harness.html`);
    await page.waitForFunction(() => Boolean(window.__e2e));
    const act = (name, ...args) => page.evaluate(([n, a]) => window.__e2e.act(n, ...a), [name, args]);
    const state = () => page.evaluate(() => window.__e2e.state());
    const walletLog = () => page.evaluate(() => window.__walletLog);
    const count = async (method) => (await walletLog()).filter((x) => x.method === method).length;
    const invoice = (s, id) => s.view.invoices.find((i) => i.endToEndId === id);
    ok("the harness page loaded");

    // ---- connect
    step("connect the wallet");
    eq(await act("connect"), { ok: true, account: TREASURY }, "connect() returns the treasury account");
    let s = await state();
    check(s.wallet.status === "connected" && s.wallet.chainOk === true && s.wallet.chainId === 1990, "the wallet is connected on chain 1990", s.wallet);
    check(s.trustedAnchor.address === ANCHOR && s.trustedAnchor.trust === "configured" && s.trustedAnchor.canSupplyManually === false, "the trusted anchor is the configured one", s.trustedAnchor);

    // ---- create ledger and import
    step("create the ledger and import a sample");
    const created = await act("createLedger");
    check(created.ok === true, "createLedger() ok", created);
    s = await state();
    check(s.ledger.verifier === ANCHOR && s.ledger.anchorTrust === "configured" && s.ledger.owner === TREASURY, "the ledger anchors to the configured ReportAnchor", s.ledger);
    eq([s.ledger.payers, s.ledger.signers], [[TREASURY], [TREASURY]], "the connected wallet is the payer and the signer");
    const imported = await act("useSample", { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-E2E-1", amount: "2.50" }, { id: "INV-E2E-2", amount: "5.00" }] });
    check(imported.ok === true && imported.summary.added === 2, "two invoices imported from the sample", imported);
    s = await state();
    eq(s.view.invoices.map((i) => [i.endToEndId, i.source, i.status, i.amount]), [["INV-E2E-1", "sample", "outstanding", "2500000"], ["INV-E2E-2", "sample", "outstanding", "5000000"]], "invoices are IMPORTED (source sample) and outstanding");

    // ---- binding gate
    step("a report can't be built until the paying wallet binds itself");
    check((await act("refreshPayerBindings")).ok === true, "refreshPayerBindings() ok");
    s = await state();
    eq(s.payerBindings, { [TREASURY]: "unbound" }, "the payer reads as unbound on chain");
    check(s.gates.buildReport.ok === false && s.gates.buildReport.code === "payer_not_bound", "the buildReport gate says payer_not_bound", s.gates.buildReport);
    const refused = await act("buildReport");
    check(refused.ok === false && refused.code === "payer_not_bound", "buildReport() is refused with payer_not_bound", refused);
    eq(await count("eth_sendTransaction"), 0, "no transaction has been sent yet");

    // ---- bind
    step("bind the payer (one permanent transaction)");
    const bq = await act("quoteBindPayer");
    check(bq.ok && bq.quote.permanent === true && /PERMANENT/.test(bq.quote.lines.join(" ")) && /only this ledger/.test(bq.quote.lines.join(" ")), "the confirm text says PERMANENT and that the wallet serves only this ledger", bq.quote?.lines);
    const unquoted = await act("bindPayer", { confirmed: true });
    check(unquoted.ok === false && unquoted.code === "quote_required" && (await count("eth_sendTransaction")) === 0, "bindPayer() without the quote it was shown is refused (quote_required), nothing sent", unquoted);
    const bound = await act("bindPayer", { confirmed: true, quote: bq.quote });
    check(bound.ok === true, "bindPayer({ confirmed: true, quote }) ok", bound);
    s = await state();
    eq(s.payerBindings, { [TREASURY]: "bound-here" }, "the payer is bound-here");
    eq(sh("cast", ["call", ANCHOR, "ledgerOfPayer(address)(bytes32)", TREASURY, "--rpc-url", RPC]), s.ledger.ledgerId, "the chain agrees: ledgerOfPayer(treasury) is this ledger");
    check(s.gates.buildReport.ok === true, "the buildReport gate is open now", s.gates.buildReport);

    // ---- pay with reference
    step("pay INV-E2E-1 with the invoice reference");
    const pq = await act("quotePay", invoice(s, "INV-E2E-1").invoiceKey, { withReference: true });
    check(pq.ok && pq.quote.realFunds === true && /real QUSDC/.test(pq.quote.lines[0]) && pq.quote.amount === "2500000", "the quote says real QUSDC and 2.50", pq.quote?.lines);
    const paid1 = await act("payWithReference", invoice(s, "INV-E2E-1").invoiceKey, { confirmed: true, amount: pq.quote.amount, quote: pq.quote });
    check(paid1.ok === true && paid1.settledByReference === true, "payWithReference() ok, settled by reference", paid1);
    s = await state();
    const inv1 = invoice(s, "INV-E2E-1");
    check(inv1.status === "settled" && inv1.allocations.length === 1 && inv1.allocations[0].label === "CHAIN", "INV-E2E-1 is settled by a CHAIN reference with no signature", inv1);
    const tx1 = s.view.events.find((e) => e.txHash === paid1.txHash);
    check(tx1 && tx1.referencedInvoice === inv1.invoiceKey && tx1.status !== "unallocated", "the transfer appears in the ledger as referencing INV-E2E-1", tx1);
    eq((sh("cast", ["tx", paid1.txHash, "input", "--rpc-url", RPC]).length - 2) / 2, 88, "on chain the payment's calldata is 88 bytes (transfer + RWFT tag + UETR)");
    eq(sh("cast", ["call", QUSDC, "balanceOf(address)(uint256)", SUPPLIER, "--rpc-url", RPC]).split(" ")[0], "2500000", "the supplier holds 2.50 QUSDC");

    // ---- pay plain
    step("pay INV-E2E-2 plainly (no reference): it is only a hint until signed");
    const pq2 = await act("quotePay", invoice(s, "INV-E2E-2").invoiceKey, { withReference: false, amount: "5000000" });
    check(pq2.ok && pq2.quote.withReference === false && pq2.quote.reference === null && /no invoice reference/.test(pq2.quote.lines.join(" ")), "the plain quote says it carries no reference", pq2.quote?.lines);
    const paid2 = await act("payPlain", invoice(s, "INV-E2E-2").invoiceKey, "5000000", { confirmed: true, quote: pq2.quote });
    check(paid2.ok === true, "payPlain() ok", paid2);
    s = await state();
    check(invoice(s, "INV-E2E-2").status !== "settled", "INV-E2E-2 is NOT settled by a plain transfer", invoice(s, "INV-E2E-2"));
    eq((sh("cast", ["tx", paid2.txHash, "input", "--rpc-url", RPC]).length - 2) / 2, 68, "on chain the plain payment's calldata is 68 bytes (no reference)");
    eq(sh("cast", ["call", QUSDC, "balanceOf(address)(uint256)", SUPPLIER, "--rpc-url", RPC]).split(" ")[0], "7500000", "the supplier holds 7.50 QUSDC");

    // ---- sign
    step("sign an allocation of the plain transfer to INV-E2E-2 (EIP-712 through the wallet)");
    const ev2 = s.view.events.find((e) => e.txHash === paid2.txHash);
    const inv2 = invoice(s, "INV-E2E-2");
    const pre = await act("precheck", inv2.invoiceKey, ev2.eventKey, "5000000");
    check(pre.ok === true, "precheck() accepts it without signing", pre);
    eq(await count("eth_signTypedData_v4"), 0, "nothing has been signed yet");
    const signed = await act("allocate", inv2.invoiceKey, ev2.eventKey, "5000000");
    check(signed.ok === true, "allocate() ok", signed);
    eq(await count("eth_signTypedData_v4"), 1, "the wallet was asked for exactly one typed-data signature so far");
    s = await state();
    const inv2b = invoice(s, "INV-E2E-2");
    check(inv2b.status === "settled" && inv2b.allocations.length === 1 && inv2b.allocations[0].label === "SIGNER" && inv2b.allocations[0].signer === TREASURY, "INV-E2E-2 is settled by a SIGNER allocation from the treasury", inv2b);

    // ---- a signature displaced by a payment's own reference (SPEC 6.2)
    step("a signature that a payment's own reference displaces: signed first, then the referenced invoice is imported");
    const UUID3 = "33333333-3333-4333-8333-333333333333"; // INV-E2E-3's own reference (never paid)
    const UUID4 = "44444444-4444-4444-8444-444444444444"; // INV-E2E-4's reference: the payment below carries it before INV-E2E-4 exists here
    const importThird = await page.evaluate((a) => window.__e2e.pain001(a), { msgId: "E2E-3", debtor: TREASURY, creditor: SUPPLIER, rows: [{ id: "INV-E2E-3", uetr: UUID3, amount: "4000000" }] });
    check((await act("importXml", importThird)).ok === true, "INV-E2E-3 (4.00) imported");
    // a payment of 4.00 that carries INV-E2E-4's reference: sent straight to the token from the treasury, as another tool could
    const pad = (h) => h.replace(/^0x/, "").padStart(64, "0");
    const refData = "0xa9059cbb" + pad(SUPPLIER) + pad((4_000_000n).toString(16)) + "52574654" + UUID4.replace(/-/g, "");
    const refHash = await rpcCall(RPC, "eth_sendTransaction", [{ from: TREASURY, to: QUSDC, data: refData }]);
    eq((refData.length - 2) / 2, 88, "the hand-built payment carries a 16-byte reference (88-byte calldata)");
    // blocks arrive every second: wait until it is mined and has its 2 confirmations before asking the app to read it
    await until(async () => {
      const rc = await rpcCall(RPC, "eth_getTransactionReceipt", [refHash]);
      return rc && Number(BigInt(await rpcCall(RPC, "eth_blockNumber"))) - Number(BigInt(rc.blockNumber)) + 1 >= 2;
    }, "the hand-built payment to be confirmed", 30_000);
    const added3 = await act("addTransfer", refHash);
    check(added3.ok === true && added3.added === true, "addTransfer(hash) records it, read back from the chain", added3);
    s = await state();
    const evRef = s.view.events.find((e) => e.txHash === lc(refHash));
    check(evRef && evRef.referencedInvoice === undefined, "nothing is referenced yet: INV-E2E-4 isn't on the ledger", evRef);
    const inv3 = invoice(s, "INV-E2E-3");
    const sig3 = await act("allocate", inv3.invoiceKey, evRef.eventKey, "4000000");
    check(sig3.ok === true, "the treasury signs the payment to INV-E2E-3", sig3);
    s = await state();
    check(invoice(s, "INV-E2E-3").status === "settled" && s.displaced.length === 0, "INV-E2E-3 is settled by SIGNER and nothing is displaced yet");
    // now INV-E2E-4, whose UETR the payment carries, is imported
    const importFourth = await page.evaluate((a) => window.__e2e.pain001(a), { msgId: "E2E-4", debtor: TREASURY, creditor: SUPPLIER, rows: [{ id: "INV-E2E-4", uetr: UUID4, amount: "4000000" }] });
    check((await act("importXml", importFourth)).ok === true, "INV-E2E-4 (4.00, the referenced invoice) imported");
    s = await state();
    check(invoice(s, "INV-E2E-4").status === "settled" && invoice(s, "INV-E2E-4").allocations[0].label === "CHAIN", "the reference wins: INV-E2E-4 is settled by CHAIN", invoice(s, "INV-E2E-4"));
    check(invoice(s, "INV-E2E-3").status !== "settled", "INV-E2E-3 is no longer settled", invoice(s, "INV-E2E-3"));
    check(s.displaced.length === 1 && s.displaced[0].reason === "reference_displaced" && /priority for that money/.test(s.displaced[0].plain), "state.displaced lists the signature, with its reason and sentence", s.displaced);
    check(s.gates.buildReport.ok === false && s.gates.buildReport.code === "allocation_displaced", "the buildReport gate is closed: allocation_displaced", s.gates.buildReport);
    const refusedBuild = await act("buildReport");
    check(refusedBuild.ok === false && refusedBuild.code === "allocation_displaced", "buildReport() is refused with allocation_displaced", refusedBuild);
    const invalid = await act("verify");
    check(invalid.ok === true && invalid.result.verdict === "invalid" && invalid.result.checks.some((c) => (c.codes ?? []).includes("reference_displaced")), "verify() says INVALID, naming reference_displaced", { verdict: invalid.result?.verdict, codes: invalid.result?.checks?.flatMap((c) => c.codes ?? []) });
    const withdrawn = await act("withdrawAllocation", s.displaced[0].digest);
    check(withdrawn.ok === true, "withdrawAllocation(digest) ok", withdrawn);
    s = await state();
    check(s.displaced.length === 0 && s.gates.buildReport.ok === true, "nothing is displaced and the buildReport gate is open again");

    // ---- build, anchor, verify
    step("build the report, anchor it, and verify it live");
    // anchoring needs a report that was built and shown: with none, nothing is built behind the person's back and nothing is sent
    s = await state();
    const sendsBefore = await count("eth_sendTransaction");
    check(s.reportDraft === null && s.gates.anchor.ok === false && s.gates.anchor.code === "not_built", "no report is built: the anchor gate is closed (not_built)", s.gates.anchor);
    const noDraft = await act("anchor", { confirmed: true });
    check(noDraft.ok === false && noDraft.code === "not_built", "anchor({ confirmed: true }) with no built report is refused (not_built)", noDraft);
    const noDraftQuote = await act("quoteAnchor");
    check(noDraftQuote.ok === false && noDraftQuote.code === "not_built", "quoteAnchor() with no built report is refused (not_built)", noDraftQuote);
    eq([(await count("eth_sendTransaction")) === sendsBefore, (await state()).reportDraft === null], [true, true], "nothing was sent and no report was built on the side");
    const built = await act("buildReport");
    check(built.ok === true && built.draft.seq === 1 && built.draft.prevReportHash === null && built.draft.invoices === 4 && built.draft.transfers === 3, "buildReport() ok: seq 1, 4 invoices, 3 transfers", built);
    const aq = await act("quoteAnchor");
    check(aq.ok && aq.quote.reportHash === built.draft.hash && aq.quote.seq === 1 && aq.quote.contract === ANCHOR && aq.quote.account === TREASURY && aq.quote.chainId === 1990 && aq.quote.lines.join(" ").includes(built.draft.hash.slice(0, 10)), "the anchor quote names the built report's hash, its position, the registry, the account and the chain", aq.quote);
    const anchorNoQuote = await act("anchor", { confirmed: true });
    check(anchorNoQuote.ok === false && anchorNoQuote.code === "quote_required", "anchor({ confirmed: true }) without the quote is refused (quote_required)", anchorNoQuote);
    const anchored = await act("anchor", { confirmed: true, quote: aq.quote });
    check(anchored.ok === true, "anchor({ confirmed: true, quote }) ok", anchored);
    s = await state();
    check(s.anchoring.status === "anchored" && s.anchoring.records.length === 1, "the workspace says anchored", s.anchoring);
    eq(sh("cast", ["call", ANCHOR, "anchorOf(bytes32,uint64)(bytes32)", s.ledger.ledgerId, "1", "--rpc-url", RPC]), built.draft.hash, "the chain stores the report hash at seq 1");
    check(s.verification.status === "done" && s.verification.result.verdict === "valid" && s.verification.result.trust.pinned === false && s.verification.result.trust.simulated === false && s.verification.result.trust.source === "configured", "the in-browser verification is VALID, and says it rests on a configured registry (not pinned, not simulated)", { verdict: s.verification.result?.verdict, checks: s.verification.result?.checks?.map((c) => `${c.id}:${c.status}`) });
    eq(s.verification.result.trust.localChain, true, "the browser identifies its loopback RPC as a local chain");
    eq(s.verification.result.statuses.map((x) => [x.invoice, x.status, x.label]).sort((a, b) => a[0].localeCompare(b[0])), [["INV-E2E-1", "settled", "CHAIN"], ["INV-E2E-2", "settled", "SIGNER"], ["INV-E2E-3", "outstanding", "IMPORTED"], ["INV-E2E-4", "settled", "CHAIN"]], "result: E2E-1 CHAIN, E2E-2 SIGNER, E2E-3 still outstanding (its signature was withdrawn), E2E-4 CHAIN by reference");
    eq(s.rpcSources.used >= 1 && s.rpcSources.total >= 1, true, "the page reports which RPC sources it used");

    // ---- operation phases
    step("the operations walked their phases");
    const phases = await page.evaluate(() => window.__e2e.phases);
    const seq = (kind) => phases.filter((p) => p.split(":")[1] === kind).map((p) => p.split(":")[2]);
    for (const kind of ["bind-payer", "pay", "anchor"]) {
      const got = seq(kind);
      // an anchor is re-verified after it confirms (verifying); a payment or binding is re-read (reading-chain)
      const want = ["working", "confirming-in-wallet", "broadcast", "waiting-confirmations", kind === "anchor" ? "verifying" : "reading-chain"];
      check(want.every((p) => got.includes(p)) && got.at(-1) === "done", `${kind}: ${got.join(" > ")}`, got);
    }
    eq(await count("eth_sendTransaction"), 4, "the wallet was asked to send exactly 4 transactions (bind, pay, pay, anchor)");
    const sentRequests = (await walletLog()).filter((x) => x.method === "eth_sendTransaction").map((x) => x.params);
    check(sentRequests.every((p) => p.chainId === "0x7c6" && lc(p.from) === TREASURY && p.value === "0x0"), "every transaction request pinned chainId 0x7c6, from the quoted account", sentRequests);
    eq(await count("eth_signTypedData_v4"), 2, "and for exactly 2 typed-data signatures (INV-E2E-2, and the one later displaced)");

    // ---- the separate verifier program
    step("the report built in the browser, checked by the separate read-only verifier");
    const text = await page.evaluate(() => window.__e2e.reportText());
    check(typeof text === "string" && text.length > 100, "the page produced the report text");
    const reportFile = join(work, "report.json");
    writeFileSync(reportFile, text);
    sh("pnpm", ["--filter", "remitweft-verify", "--silent", "build"], { cwd: ROOT });
    const verifier = join(ROOT, "packages/verify/dist/cli.mjs");
    const runVerifier = (file, anchor) => {
      try {
        return { code: 0, out: sh("node", [verifier, file, "--rpc", RPC, "--anchor", anchor, "--no-color"]) };
      } catch (e) {
        return { code: e.status, out: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() };
      }
    };
    // this run trusts a registry named with --anchor (nothing is pinned) and reads a node on this machine (anvil is not QIE mainnet), so
    // the strongest pass is not available: the verifier says VALID with its basis on the same line and exits 3, not 0 (0 is only for the
    // pinned registry on the live chain)
    const good = runVerifier(reportFile, ANCHOR);
    check(good.code === 3 && good.out.split("\n").at(-1) === "VALID (registry supplied by you, not pinned; local chain)", "verifier: VALID (registry supplied by you, not pinned; local chain), exit 3 (never 0)", { code: good.code, last: good.out.split("\n").at(-1) });
    const tampered = JSON.parse(text);
    tampered.batches[0].instructions[0].amount = "1";
    writeFileSync(join(work, "tampered.json"), JSON.stringify(tampered, null, 2));
    const bad = runVerifier(join(work, "tampered.json"), ANCHOR);
    check(bad.code === 1 && /\bINVALID\b/.test(bad.out.split("\n").at(-1)), "verifier: a tampered copy is INVALID, exit 1", bad);
    const wrongRegistry = runVerifier(reportFile, "0x00000000000000000000000000000000000000ee");
    check(wrongRegistry.code === 1 && /wrong_verifier/.test(wrongRegistry.out), "verifier: trusting a different registry fails with wrong_verifier, exit 1", wrongRegistry);

    // ---- a fixture session's downloads, through the real CLI
    step("a judge-path session's downloaded report and chain file, checked by the real CLI (--fixture)");
    for (const id of ["S1", "S2", "S3", "S4", "S5", "S6"]) {
      const j = await page.evaluate((x) => window.__e2e.judge(x), id);
      check(typeof j.chainText === "string" && j.chainText.length > 100, `${id}: the session offers its chain file`);
      const rf = join(work, `${id}.report.json`);
      const cf = join(work, `${id}.chain.json`);
      writeFileSync(rf, j.reportText);
      writeFileSync(cf, j.chainText);
      let code = 0;
      let out = "";
      try {
        out = sh("node", [verifier, rf, "--fixture", cf, "--no-color"]);
      } catch (e) {
        code = e.status;
        out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
      }
      // a pass on a recorded chain file is never the strongest kind: exit 3 and the last line says SIMULATED
      const want = j.verdict === "valid" ? 3 : j.verdict === "invalid" ? 1 : 2;
      const last = out.split("\n").at(-1);
      check(code === want && /LOCAL FIXTURE/.test(out) && (j.verdict !== "valid" || /^VALID \(SIMULATED/.test(last)), `${id}: the CLI agrees with the session (${j.verdict}, exit ${want}${j.verdict === "valid" ? ", SIMULATED" : ""})`, { verdict: j.verdict, code, tail: out.split("\n").slice(-2) });
    }

    // ---- a page reload: the saved draft is re-read from the chain, not trusted
    step("reload the page: the saved draft comes back, and each saved transfer is re-read from the chain by its hash before it counts");
    const stateBefore = await state();
    const reportBefore = JSON.parse(await page.evaluate(() => window.__e2e.reportText()));
    const statusesOf = (st) => st.view.invoices.map((i) => [i.endToEndId, i.status, (i.allocations ?? []).map((a) => a.label).sort().join("+")]).sort((a, b) => a[0].localeCompare(b[0]));
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__e2e));
    const restored = await until(async () => {
      const st = await state();
      return st.draft.restored && st.view && st.view.events.length === stateBefore.view.events.length && st.unverifiedTransfers.length === 0 ? st : null;
    }, "the saved transfers to be re-read from the chain", 30_000);
    check(restored.draft.problem === null && restored.draft.notes.length === 0, "the draft was restored with nothing to report", restored.draft);
    eq(restored.view.events.length, 3, "all 3 saved transfers were read back from the chain and are on the ledger again");
    eq(statusesOf(restored), statusesOf(stateBefore), "the invoices show the same statuses and labels (CHAIN / SIGNER / IMPORTED) as before the reload");
    check(restored.anchoring.status === "anchored" && restored.anchoring.records.length === 1 && Number.isSafeInteger(restored.anchoring.records[0].blockNumber), "the anchor record came back whole", restored.anchoring);
    eq(JSON.parse(await page.evaluate(() => window.__e2e.reportText())), reportBefore, "the restored ledger's report is exactly the one that was anchored (same position, nonce, hash)");

    // ---- the wallet moves between the confirm sheet and the click
    step("the wallet moves between the confirm sheet and the click: the action is refused (quote_stale) and nothing is sent");
    await act("reset");
    const pick = (a, emit) => page.evaluate(([x, e]) => window.__e2eWallet.switchAccount(x, e), [a, emit]);
    const pickChain = (h, emit) => page.evaluate(([x, e]) => window.__e2eWallet.switchChain(x, e), [h, emit]);
    const followAccount = (a) => until(async () => (await state()).wallet.account === a, `the page to follow the wallet to ${a}`, 10_000);
    const sends = () => count("eth_sendTransaction");
    await pick(OTHER, true);
    await followAccount(OTHER);
    check((await act("createLedger", { payers: [OTHER, THIRD], signers: [OTHER] })).ok === true, "a second ledger with two paying wallets (the connected one and another)");
    check((await act("useSample", { supplierName: "Kestrel Textiles Ltd", supplierWallet: SUPPLIER, lines: [{ id: "INV-W-1", amount: "1.00" }, { id: "INV-W-2", amount: "2.00" }] })).ok === true, "two invoices imported");
    check((await act("refreshPayerBindings")).ok === true, "bindings read");
    const supplierBefore = sh("cast", ["call", QUSDC, "balanceOf(address)(uint256)", SUPPLIER, "--rpc-url", RPC]);

    // bind: the sheet names OTHER; the wallet is switched to THIRD without the page being told
    const wq = await act("quoteBindPayer");
    check(wq.ok && wq.quote.account === OTHER, "the bind sheet names the connected wallet (OTHER)", wq.quote);
    await pick(THIRD, false);
    let n = await sends();
    check((await state()).wallet.account === OTHER, "the page still believes the wallet is OTHER (it was never told)");
    const staleBind = await act("bindPayer", { confirmed: true, quote: wq.quote });
    check(staleBind.ok === false && staleBind.code === "quote_stale" && /Nothing was sent/.test(staleBind.plain), "bindPayer() with that quote is refused: quote_stale", staleBind);
    eq(await sends(), n, "the wallet was not asked to send anything");
    eq(sh("cast", ["call", ANCHOR, "ledgerOfPayer(address)(bytes32)", THIRD, "--rpc-url", RPC]), "0x" + "00".repeat(32), "on chain THIRD is not bound to anything");
    // the refusal re-read the wallet, so the page can quote again for the account the wallet really has (otherwise the person is stuck)
    check((await state()).wallet.account === THIRD, "the refusal re-read the wallet: the page now shows THIRD, the account it really has");
    const wq2 = await act("quoteBindPayer");
    check(wq2.ok && wq2.quote.account === THIRD && wq2.quote.id !== wq.quote.id, "the next bind sheet is quoted for THIRD", wq2.quote);

    // pay: the page IS told (accountsChanged) between the sheet and the click
    await pick(OTHER, true);
    await followAccount(OTHER);
    const k1 = invoice(await state(), "INV-W-1").invoiceKey;
    const pa = await act("quotePay", k1, { withReference: true });
    check(pa.ok && pa.quote.from === OTHER && pa.quote.chainId === 1990, "the pay sheet says 'from OTHER' on chain 1990", pa.quote);
    await pick(THIRD, true);
    await followAccount(THIRD);
    n = await sends();
    const stalePay = await act("payWithReference", k1, { confirmed: true, amount: pa.quote.amount, quote: pa.quote });
    check(stalePay.ok === false && stalePay.code === "quote_stale" && /account or network changed/.test(stalePay.plain), "payWithReference() is refused: quote_stale (the wallet announced the change)", stalePay);
    eq(await sends(), n, "the wallet was not asked to send anything");

    // pay: the same, when the page is NOT told
    await pick(OTHER, true);
    await followAccount(OTHER);
    const pb = await act("quotePay", k1, { withReference: true });
    await pick(THIRD, false);
    n = await sends();
    const stalePay2 = await act("payWithReference", k1, { confirmed: true, amount: pb.quote.amount, quote: pb.quote });
    check(stalePay2.ok === false && stalePay2.code === "quote_stale", "payWithReference() is refused: quote_stale (nobody told the page)", stalePay2);
    eq(await sends(), n, "the wallet was not asked to send anything");

    // pay: the network changes instead of the account
    await pick(OTHER, true);
    await followAccount(OTHER);
    const pc = await act("quotePay", k1, { withReference: true });
    await pickChain("0x1", false);
    n = await sends();
    const stalePay3 = await act("payWithReference", k1, { confirmed: true, amount: pc.quote.amount, quote: pc.quote });
    check(stalePay3.ok === false && stalePay3.code === "quote_stale", "payWithReference() is refused: quote_stale (the wallet moved to another network)", stalePay3);
    eq(await sends(), n, "the wallet was not asked to send anything");
    check((await state()).wallet.chainOk === false && (await state()).wallet.chainId === 1, "the refusal re-read the wallet: the page now says it is on another network (chain 1)", (await state()).wallet);
    await pickChain("0x7c6", false);
    eq(sh("cast", ["call", QUSDC, "balanceOf(address)(uint256)", SUPPLIER, "--rpc-url", RPC]), supplierBefore, "the supplier's QUSDC balance never changed");

    // ---- no uncaught errors in the page
    step("the page raised no uncaught errors");
    check(problems.length === 0, "no page errors or console errors", problems);
  } finally {
    await browser.close();
  }

  say("");
  say("================================================================================");
  say(`E2E PASS: ${passed} checks (local anvil, chain id 1990; nothing real was touched)`);
  say(`  ReportAnchor  ${ANCHOR}`);
  say(`  work files    ${work}`);
}

main().then(
  () => process.exit(0),
  (e) => {
    say("");
    say(`E2E FAIL: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
