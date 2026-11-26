import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getAddress, keccak256, toBytes } from "viem";
import { ChainError, syntheticFixture, syntheticTx } from "@remitweft/chain";
import { accounts } from "@remitweft/core/testkit";
import { checkReportRules, hashReport, parseReport, serializeReport, type Hex32 } from "@remitweft/core";
import { cliReader, digestOfRequest, makeEnv, txh, usdc, PAYER, SUPPLIER, TEST_VERIFIER, TREASURY, TWO_EQUAL, ONE_P, UETR_P, type Env } from "./helpers.js";

const H1 = keccak256(toBytes("report one")) as Hex32;
const H2 = keccak256(toBytes("report two")) as Hex32;
const NONCE = keccak256(toBytes("nonce")) as Hex32;

const txs = () => [
  syntheticTx({ txHash: txh("plain"), from: PAYER, to: SUPPLIER, value: usdc(5), blockNumber: 100 }),
  syntheticTx({ txHash: txh("ref1"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 101, uetr: UETR_P }),
  syntheticTx({ txHash: txh("ref2"), from: PAYER, to: SUPPLIER, value: usdc("2.50"), blockNumber: 102, uetr: UETR_P }),
];

/** the full rehearsal scenario in the workspace: A signed, B open, P settled by chain reference */
async function built(anchors?: { latestSeq: number; hashes: Record<string, Hex32> }): Promise<{ env: Env; ledgerId: Hex32 }> {
  const env = makeEnv({ fixture: syntheticFixture({ headBlock: 1000, transactions: txs() }) });
  const init = (await env.init(["--json"])).json();
  const ledgerId = init.ledgerId as Hex32;
  env.setReader(
    cliReader(
      syntheticFixture({
        headBlock: 1000,
        transactions: txs(),
        anchors: [{ verifier: TEST_VERIFIER, ledgerId, hashes: anchors?.hashes ?? {}, latestSeq: anchors?.latestSeq ?? 0 }],
      }),
    ),
  );
  env.write("two.xml", TWO_EQUAL);
  env.write("p.xml", ONE_P);
  await env.run(["import", "two.xml", "--source", "sample"]);
  await env.run(["import", "p.xml", "--source", "sample"]);
  for (const t of ["plain", "ref1", "ref2"]) await env.run(["event", "add", txh(t)]);
  await env.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "a.json"]);
  const j = JSON.parse(env.read("a.json"));
  const sig = await accounts.treasury.signTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
  expect((await env.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(env.read("a.json")), "--signature", sig])).code).toBe(0);
  return { env, ledgerId };
}

describe("report build", () => {
  it("first report: seq 1, no predecessor, hash = keccak256 of the file's exact bytes, and the anchor command", async () => {
    const { env, ledgerId } = await built();
    const r = await env.run(["report", "build", "--nonce", NONCE, "--out", "report.json", "--json"]);
    expect(r.code).toBe(0);
    const j = r.json();
    expect(j).toMatchObject({ ok: true, seq: 1, prevReportHash: null, mode: "local-fixture", ledgerId, nonce: NONCE });
    const text = env.read("report.json");
    expect(keccak256(toBytes(text))).toBe(j.hash);
    expect(text.endsWith("\n")).toBe(false); // the file IS the committed bytes
    const rep = parseReport(text);
    expect(hashReport(rep)).toBe(j.hash);
    expect(serializeReport(rep)).toBe(text);
    expect(rep).toMatchObject({ schema: "remitweft.report/v1", mode: "local-fixture", seq: 1, prevReportHash: null, nonce: NONCE, createdAt: "2026-11-26T12:00:00.000Z" });
    expect((await checkReportRules(rep)).ok).toBe(true);
    expect(rep.allocations).toHaveLength(1);
    expect(rep.references).toHaveLength(2);
    expect(rep.events).toHaveLength(3);
    // the exact anchor command, salt first
    expect(j.anchorCommand).toBe(
      `cast send ${getAddress(TEST_VERIFIER)} "anchor(bytes32,bytes32,uint64)" ${rep.ledger.salt} ${j.hash} 1 --rpc-url https://rpc1mainnet.qie.digital --from ${getAddress(TREASURY)} --account <keystore>`,
    );
    expect(j.readBackCommand).toContain(`cast call ${getAddress(TEST_VERIFIER)} "anchorOf(bytes32,uint64)(bytes32)" ${ledgerId} 1`);
    expect(j.invoices).toEqual(["INV-A settled", "INV-B outstanding", "INV-P settled"]);
  });

  it("is deterministic: same ledger, nonce, seq and clock give byte-identical files and the same hash", async () => {
    const { env } = await built();
    const a = (await env.run(["report", "build", "--nonce", NONCE, "--out", "r1.json", "--json"])).json();
    const b = (await env.run(["report", "build", "--nonce", NONCE, "--out", "r2.json", "--json"])).json();
    expect(env.read("r1.json")).toBe(env.read("r2.json"));
    expect(a.hash).toBe(b.hash);
    // a different nonce changes the hash (the nonce is what makes the anchored hash unguessable)
    const c = (await env.run(["report", "build", "--nonce", keccak256(toBytes("other")), "--out", "r3.json", "--json"])).json();
    expect(c.hash).not.toBe(a.hash);
    // without --nonce a random one comes from the injected source: fixed in tests too
    const d1 = (await env.run(["report", "build", "--out", "r4.json", "--json"])).json();
    const d2 = (await env.run(["report", "build", "--out", "r5.json", "--json"])).json();
    expect(d1.nonce).not.toBe(d2.nonce);
  });

  it("the order things were imported in does not change the report", async () => {
    const a = await built();
    const b = makeEnv({ fixture: syntheticFixture({ headBlock: 1000, transactions: txs() }) });
    await b.init();
    b.setReader(a.env.deps.makeReader(undefined));
    b.write("two.xml", TWO_EQUAL);
    b.write("p.xml", ONE_P);
    await b.run(["import", "p.xml", "--source", "sample"]);
    await b.run(["import", "two.xml", "--source", "sample"]);
    for (const t of ["ref2", "plain", "ref1"]) await b.run(["event", "add", txh(t)]);
    await b.run(["allocate", "request", "--invoice", "INV-A", "--event", `${txh("plain")}:0`, "--amount", "5", "--out", "a.json"]);
    const j = JSON.parse(b.read("a.json"));
    const sig = await accounts.treasury.signTypedData({ domain: j.domain, types: j.types, primaryType: j.primaryType, message: { ...j.message, amount: BigInt(j.message.amount) } });
    await b.run(["allocate", "add", "--request", "a.json", "--digest", digestOfRequest(b.read("a.json")), "--signature", sig]);
    const x = (await a.env.run(["report", "build", "--nonce", NONCE, "--out", "x.json", "--json"])).json();
    const y = (await b.run(["report", "build", "--nonce", NONCE, "--out", "y.json", "--json"])).json();
    expect(y.hash).toBe(x.hash);
  });

  it("picks seq = latestSeq + 1 and prevReportHash = the previous anchored hash", async () => {
    const { env } = await built({ latestSeq: 2, hashes: { "1": H1, "2": H2 } });
    const j = (await env.run(["report", "build", "--out", "r.json", "--json"])).json();
    expect(j).toMatchObject({ seq: 3, prevReportHash: H2 });
    expect(j.seqSource).toMatch(/read from the contract at block 999 \(1 RPC\): latestSeq 2/);
    expect(j.anchorCommand).toContain(` ${j.hash} 3 `);
    const rep = parseReport(env.read("r.json"));
    expect(rep.seq).toBe(3);
    expect(rep.prevReportHash).toBe(H2);
  });

  it("with latestSeq 1 the predecessor is the hash at seq 1", async () => {
    const { env } = await built({ latestSeq: 1, hashes: { "1": H1 } });
    expect((await env.run(["report", "build", "--out", "r.json", "--json"])).json()).toMatchObject({ seq: 2, prevReportHash: H1 });
  });

  it("refuses when there is no ReportAnchor at the verifier address", async () => {
    const env = makeEnv({ fixture: syntheticFixture({ headBlock: 1000, transactions: txs() }) });
    await env.init();
    const r = await env.run(["report", "build"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`there is no contract at ${getAddress(TEST_VERIFIER)}`);
    expect(() => env.read("report.json")).toThrow();
  });

  it("refuses when the chain cannot be read, unless --seq (and --prev) are given", async () => {
    const { env } = await built();
    const base = cliReader(syntheticFixture({ headBlock: 1000, transactions: txs() })); // the cited transfers still read fine; only the anchor chain does not
    env.setReader({ ...base, readLatestSeq: async () => { throw new ChainError("rpc_unavailable", "both RPCs timed out"); } });
    const r = await env.run(["report", "build", "--out", "r.json"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("cannot read the anchor chain");
    expect(r.err).toContain("both RPCs timed out");
    expect(r.err).toContain("pass --seq");
    expect(() => env.read("r.json")).toThrow();

    const one = await env.run(["report", "build", "--seq", "1", "--out", "r1.json", "--nonce", NONCE, "--json"]);
    expect(one.code).toBe(0);
    expect(one.json()).toMatchObject({ seq: 1, prevReportHash: null });
    expect(one.json().seqSource).toContain("NOT checked against the chain");
    const three = await env.run(["report", "build", "--seq", "3", "--prev", H2, "--out", "r3.json", "--json"]);
    expect(three.json()).toMatchObject({ seq: 3, prevReportHash: H2 });
  });

  it.each([
    [["--seq", "0"], /positive integer/],
    [["--seq", "x"], /positive integer/],
    [["--seq", "2"], /--prev is required/],
    [["--seq", "2", "--prev", "0x12"], /32-byte hex/],
    [["--seq", "1", "--prev", H1], /must not be given for seq 1/],
    [["--prev", H1], /needs --seq/],
    [["--nonce", "0x12", "--seq", "1"], /32 bytes/],
  ])("validates %j", async (args, why) => {
    const { env } = await built();
    const r = await env.run(["report", "build", ...args]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(why);
  });

  it("will not overwrite an existing report file without --force", async () => {
    const { env } = await built();
    await env.run(["report", "build", "--out", "r.json"]);
    const first = env.read("r.json");
    const again = await env.run(["report", "build", "--out", "r.json"]);
    expect(again.code).toBe(1);
    expect(again.err).toContain("already exists");
    expect(env.read("r.json")).toBe(first);
    expect((await env.run(["report", "build", "--out", "r.json", "--force"])).code).toBe(0);
  });

  it("refuses to anchor a ledger that fails the engine's own rules", async () => {
    const { env } = await built();
    const f = JSON.parse(env.read("remitweft.ledger.json"));
    f.report.allocations[0].amount = "9999999999"; // tamper with the workspace by hand
    env.write("remitweft.ledger.json", JSON.stringify(f));
    const r = await env.run(["report", "build"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("fails the engine's own consistency rules");
    expect(r.err).toMatch(/bad_signature|wrong_ledger|digest|overallocated/);
    const s = await env.run(["status"]);
    expect(s.code).toBe(1);
    expect(s.out).toMatch(/ISSUES\s+\d+ issues?/);
  });

  it("prints the signer's responsibility (the owner anchors) and the operator's signer flags", async () => {
    const { env } = await built();
    const r = await env.run(["report", "build", "--account", "qie-treasury", "--legacy", "--rpc", "http://127.0.0.1:8545"]);
    expect(r.out).toContain(`Anchor it FROM the ledger owner ${getAddress(TREASURY)}`);
    expect(r.out).toContain(`--from ${getAddress(TREASURY)}`);
    expect(r.out).toMatch(/--rpc-url http:\/\/127\.0\.0\.1:8545 --from 0x[0-9a-fA-F]{40} --account qie-treasury --legacy/);
    expect(r.out).toContain("This spends gas");
    expect(r.out).toContain("LOCAL FIXTURE MODE");
    expect(r.out).toContain("pnpm verify report.json");
  });

  it("the report never claims gateway processing: every batch is sample or uploaded", async () => {
    const { env } = await built();
    await env.run(["report", "build", "--out", "r.json"]);
    const rep = parseReport(env.read("r.json"));
    expect(rep.batches.map((b) => b.source)).toEqual(["sample", "sample"]);
    expect(env.read("r.json")).not.toMatch(/gateway/);
  });
});

describe("the CLI router", () => {
  it("prints help, version, and exits 2 on a wrong command line", async () => {
    const env = makeEnv();
    expect((await env.run(["--help"])).out).toContain("It never sends a transaction and never holds a key");
    expect((await env.run(["help", "pay"])).out).toContain("remitweft pay <endToEndId>");
    expect((await env.run(["--version"])).out.trim()).toBe(JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../package.json"), "utf8")).version);
    expect((await env.run([])).code).toBe(2);
    const bad = await env.run(["frobnicate"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('unknown command "frobnicate"');
    const opt = await env.run(["status", "--nope"]);
    expect(opt.code).toBe(2);
    expect(opt.err).toMatch(/Unknown option '--nope'/);
    expect((await env.run(["event", "remove"])).code).toBe(2);
    expect((await env.run(["allocate", "frob"])).code).toBe(2);
    expect((await env.run(["report", "frob"])).code).toBe(2);
  });

  it("--json turns every failure into {ok:false,error:{code,message}} on stdout", async () => {
    const env = makeEnv();
    const r = await env.run(["status", "--json"]);
    expect(r.code).toBe(1);
    expect(r.err).toBe("");
    expect(r.json()).toMatchObject({ ok: false, error: { code: "no_workspace" } });
  });

  it("each command has --help", async () => {
    const env = makeEnv();
    for (const c of [["init"], ["import"], ["pay"], ["event", "add"], ["status"], ["allocate", "request"], ["allocate", "add"], ["report", "build"]]) {
      const r = await env.run([...c, "--help"]);
      expect(r.code, c.join(" ")).toBe(0);
      expect(r.out.length).toBeGreaterThan(40);
    }
  });
});

/** The CLI must be unable to spend or hold anything: no transaction-sending code, no key handling, only printing. */
describe("RemitWeft never sends and never holds a key", () => {
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? files(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));
  const source = files(srcDir).map((f) => [f, readFileSync(f, "utf8")] as const);

  it.each([
    ["eth_sendTransaction", /eth_sendTransaction/],
    ["eth_sendRawTransaction", /eth_sendRawTransaction/],
    ["sendTransaction / sendRawTransaction / writeContract", /\b(sendTransaction|sendRawTransaction|writeContract|walletClient|createWalletClient)\b/],
    ["reading the environment (keys come from the operator's signer, never from here)", /process\.env/],
    ["mnemonic / HD key handling", /\b(mnemonicToAccount|hdKeyToAccount|english|wordlists)\b/],
    ["a hard-coded private key", /0x[0-9a-fA-F]{64}["'`]/],
  ])("source has no %s", (_name, pattern) => {
    for (const [file, text] of source) expect(text, file).not.toMatch(pattern);
  });

  it("no key is created, derived or loaded anywhere in the program (not even a throwaway)", () => {
    for (const [file, text] of source) {
      expect(text, file).not.toMatch(/generatePrivateKey|privateKeyToAccount|privateKeyToAddress|\bsignMessage\b|\bsignTypedData\b|signAllocation|viem\/accounts/);
    }
  });

  it("printed cast commands are never executed by the program", () => {
    for (const [file, text] of source) {
      expect(text, file).not.toMatch(/child_process|\bexecSync\b|\bexecFile(Sync)?\b|\bspawn(Sync)?\b/);
    }
  });

  it("the chain reader the CLI is given has no way to write: reads only", async () => {
    const env = makeEnv();
    const reader = env.deps.makeReader(undefined);
    const entries = Object.entries(reader);
    // every callable member is a read, by name: a new method (a send, a sign, a write) would fail here until someone looks at it
    expect(entries.filter(([, v]) => typeof v === "function").map(([k]) => k).sort()).toEqual(["chainId", "fetchRaw", "headBlock", "readAnchor", "readLatestSeq", "readPayerLedger", "readTransferEvent"]);
    // the rest is plain data that cannot act: which kind of reader this is, and the registry a fixture declares as pinned (null on a live reader)
    const data = Object.fromEntries(entries.filter(([, v]) => typeof v !== "function"));
    expect(Object.keys(data).sort()).toEqual(["kind", "trustedAnchor"]);
    expect(["live", "fixture"]).toContain(data.kind);
    expect(data.trustedAnchor === null || (typeof data.trustedAnchor === "string" && /^0x[0-9a-f]{40}$/.test(data.trustedAnchor))).toBe(true);
  });
});

