import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keccak256, toBytes } from "viem";
import { afterEach } from "vitest";
import { ChainError, fixtureReader, normalizeReceipt, normalizeTx, syntheticFixture, type ChainFixture, type PayerLedgerRead } from "@remitweft/chain";
import { PAYER, SUPPLIER, TEST_VERIFIER, TREASURY, usdc } from "@remitweft/core/testkit";
import { QUSDC, allocationDigest, allocationMessage, ledgerIdOf, type Address, type Hex32 } from "@remitweft/core";
import { getConfig } from "@remitweft/core";
import { run } from "../src/cli.js";
import type { CliReader, Deps } from "../src/context.js";
import { readWorkspace } from "../src/workspace.js";
import { formatQusdc, parseQusdc } from "../src/amount.js";

import { TEST_ROOT_ENV } from "./global-setup.js";

export { PAYER, SUPPLIER, TEST_VERIFIER, TREASURY, usdc };

const perTest = new Set<string>();

/** File-level fixtures clean up in afterAll. The run teardown checks both lifetimes. */
export function tempDir(prefix: string, opts: { perTest?: boolean } = {}): string {
  const root = process.env[TEST_ROOT_ENV];
  if (!root) throw new Error("CLI test run has no temporary directory");
  const dir = mkdtempSync(join(root, prefix));
  if (opts.perTest !== false) perTest.add(dir);
  return dir;
}

afterEach(() => {
  for (const dir of perTest) rmSync(dir, { recursive: true, force: true });
  perTest.clear();
});

export interface Result {
  code: number;
  out: string;
  err: string;
  /** stdout parsed as JSON (for --json runs) */
  json: <T = any>() => T; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export const FIXED_NOW = "2026-11-26T12:00:00.000Z";

export interface PainItem {
  e2e: string;
  /** QUSDC decimal string */
  amount: string;
  creditor?: Address;
  name?: string;
  /** null = no UETR element (the parser derives one) */
  uetr?: string | null;
  instrId?: string;
}

/** A pain.001.001.09 file in the shape of fixtures/sample/*.xml (labeled SAMPLE, never "gateway processed"). */
export function painXml(o: { msgId: string; pmtInfId?: string; debtor?: Address; items: PainItem[] }): string {
  const total = o.items.reduce((s, i) => s + parseQusdc(i.amount), 0n);
  const sum = formatQusdc(total);
  const txs = o.items
    .map(
      (i) => `      <CdtTrfTxInf>
        <PmtId>
          ${i.instrId ? `<InstrId>${i.instrId}</InstrId>` : ""}
          <EndToEndId>${i.e2e}</EndToEndId>
          ${i.uetr === null ? "" : `<UETR>${i.uetr ?? "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10"}</UETR>`}
        </PmtId>
        <Amt><InstdAmt Ccy="QUSDC">${i.amount}</InstdAmt></Amt>
        <Cdtr><Nm>${i.name ?? "Acme Supplies Ltd"}</Nm></Cdtr>
        <CdtrAcct><Id><Othr><Id>${i.creditor ?? SUPPLIER}</Id></Othr></Id></CdtrAcct>
      </CdtTrfTxInf>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- SAMPLE instruction file for RemitWeft tests. NOT processed by the QIE ISO 20022 gateway. -->
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr><MsgId>${o.msgId}</MsgId><NbOfTxs>${o.items.length}</NbOfTxs><CtrlSum>${sum}</CtrlSum></GrpHdr>
    <PmtInf>
      <PmtInfId>${o.pmtInfId ?? "PMT-1"}</PmtInfId>
      <NbOfTxs>${o.items.length}</NbOfTxs><CtrlSum>${sum}</CtrlSum>
      <DbtrAcct><Id><Othr><Id>${o.debtor ?? PAYER}</Id></Othr></Id></DbtrAcct>
${txs}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
}

/** two equal 5.00 invoices (INV-A, INV-B) to SUPPLIER */
export const TWO_EQUAL = painXml({
  msgId: "MSG-1",
  items: [
    { e2e: "INV-A", amount: "5.00", uetr: "3f1b6a52-8c0e-4d7a-9b21-5e4c7d0a1f10" },
    { e2e: "INV-B", amount: "5.00", uetr: "9d2e4c71-1a6b-4f38-8e05-7b3a2c9d4e21" },
  ],
});
/** one 5.00 invoice INV-P */
export const ONE_P = painXml({ msgId: "MSG-2", items: [{ e2e: "INV-P", amount: "5.00", uetr: "c4a7e815-6f2d-4b90-a3c8-0d1e9f7b6a32" }] });
export const UETR_P = "0xc4a7e8156f2d4b90a3c80d1e9f7b6a32" as const;

export const txh = (label: string): Hex32 => keccak256(toBytes(`remitweft-cli-test/tx/${label}`));

/** The salt `env.init()` uses, and so the ledger id every standard test ledger gets. */
export const STD_SALT = keccak256(toBytes("salt"));
export const STD_LEDGER_ID = ledgerIdOf(TREASURY, STD_SALT);

/** What the contract says for one payer: `Hex32` = bound to that ledger, `null` = unbound, "no-code" = no contract. */
export type PayerAnswer = Hex32 | null | "no-code" | "rpc-down";
export type PayerLedgerFn = (payer: Address) => PayerAnswer;
/** By default the standard test payer is bound to the standard test ledger, like a ledger that has done `payer bind`. */
export const defaultPayerLedger: PayerLedgerFn = (p) => (p.toLowerCase() === PAYER.toLowerCase() ? STD_LEDGER_ID : null);

/** A fixture reader that also offers `fetchRaw` (as the live reader does) so `event add <txHash>` can find the log, and `readPayerLedger`. */
export function cliReader(fx: ChainFixture, payerLedger: PayerLedgerFn = defaultPayerLedger, opts: { contractPayers?: Address[] } = {}): CliReader {
  const base = fixtureReader(fx);
  const byHash = new Map(fx.transactions.map((t) => [t.txHash.toLowerCase(), t]));
  return {
    ...base,
    async readPayerLedger(_verifier, payer): Promise<PayerLedgerRead> {
      const a = payerLedger(payer);
      if (a === "rpc-down") throw new ChainError("rpc_unavailable", "every RPC refused");
      const payerHasCode = (opts.contractPayers ?? []).some((c) => c.toLowerCase() === payer.toLowerCase());
      return { hasCode: a !== "no-code", ledgerId: a === "no-code" ? null : a, payerHasCode, sources: 2, atBlock: fx.headBlock };
    },
    async fetchRaw(txHash) {
      const rec = byHash.get(txHash.toLowerCase());
      if (!rec) return { ok: false, code: "tx_not_found", detail: `no recorded receipt for ${txHash}` };
      return { ok: true, receipt: normalizeReceipt(rec.receipt), tx: normalizeTx(rec.tx), head: fx.headBlock, sources: 1 };
    },
  };
}

/** the rehearsal banner every `--local-fixture` command prints first; tests that look at the first line of output skip it */
export const stripBanner = (out: string): string => out.replace(/^LOCAL FIXTURE MODE:[^\n]*\n/, "");

export const LOOPBACK_RPC = "http://127.0.0.1:8545";
const NODE_COMMANDS = new Set(["pay", "payer", "event", "status", "report"]);

/** The flags an operator rehearsing against a local node adds; nothing for a mainnet workspace. */
function operatorArgs(dir: string, args: string[]): string[] {
  const name = args[0];
  if (name === undefined || args.includes("--help") || args.includes("--local-fixture")) return args;
  let fixture = false;
  if (name === "init") {
    const i = args.lastIndexOf("--mode");
    fixture = i >= 0 && args[i + 1] === "local-fixture";
  } else {
    const lf = args.find((a) => a.startsWith("--ledger-file="))?.slice("--ledger-file=".length) ?? (args.includes("--ledger-file") ? args[args.indexOf("--ledger-file") + 1] : undefined);
    try {
      fixture = getConfig(readWorkspace(join(dir, lf ?? "remitweft.ledger.json"))).mode === "local-fixture";
    } catch {
      fixture = false;
    }
  }
  if (!fixture) return args;
  const withRpc = NODE_COMMANDS.has(name) && !args.some((a) => a === "--rpc" || a.startsWith("--rpc="));
  return [...args, "--local-fixture", ...(withRpc ? [`--rpc=${LOOPBACK_RPC}`] : [])];
}

export interface EnvOptions {
  fixture?: ChainFixture;
  now?: string;
  /** the ReportAnchor address pinned in the build (default null: not pinned yet, like today's @remitweft/core) */
  reportAnchor?: Address | null;
}

export interface Env {
  dir: string;
  deps: Deps;
  /** swap what the chain says between commands */
  setReader: (r: CliReader) => void;
  /**
   * Runs one command the way an operator rehearsing against a local node types it: for a local-fixture workspace it adds
   * `--local-fixture` and (for commands that talk to a node) `--rpc=http://127.0.0.1:8545` unless the test gave its own.
   * A mainnet workspace gets nothing added.
   */
  run: (args: string[]) => Promise<Result>;
  /** Runs EXACTLY these arguments (the tests of the mode guard use this: nothing is added for the operator). */
  runRaw: (args: string[]) => Promise<Result>;
  path: (name: string) => string;
  write: (name: string, text: string) => string;
  read: (name: string) => string;
  /** args that init a standard test ledger: owner TREASURY, payer PAYER, signer TREASURY */
  init: (extra?: string[]) => Promise<Result>;
}

export function makeEnv(opts: EnvOptions = {}): Env {
  const dir = tempDir("remitweft-cli-test-");
  let reader: CliReader = cliReader(opts.fixture ?? syntheticFixture({ headBlock: 1000, transactions: [] }));
  let counter = 0;
  let out = "";
  let err = "";
  const deps: Deps = {
    cwd: dir,
    stdout: (t) => void (out += t),
    stderr: (t) => void (err += t),
    makeReader: () => reader,
    now: () => new Date(opts.now ?? FIXED_NOW),
    randomHex32: () => keccak256(toBytes(`remitweft-cli-test/random/${counter++}`)),
    reportAnchor: opts.reportAnchor ?? null,
  };
  const env: Env = {
    dir,
    deps,
    setReader: (r) => void (reader = r),
    async runRaw(args) {
      out = "";
      err = "";
      const code = await run(args, deps);
      const o = out;
      return { code, out: o, err, json: () => JSON.parse(o) };
    },
    async run(args) {
      return env.runRaw(operatorArgs(dir, args));
    },
    path: (name) => join(dir, name),
    write: (name, text) => {
      writeFileSync(join(dir, name), text);
      return join(dir, name);
    },
    read: (name) => readFileSync(join(dir, name), "utf8"),
    init: (extra = []) =>
      env.run(["init", "--owner", TREASURY, "--payer", PAYER, "--signer", TREASURY, "--verifier", TEST_VERIFIER, "--mode", "local-fixture", "--salt", STD_SALT, ...extra]),
  };
  return env;
}

/**
 * The EIP-712 digest `allocate request` prints, recomputed from a request file's text (what `allocate add --digest` takes).
 * Tolerant on purpose: a malformed request file gets an all-zero digest, so the CLI's own "not a valid request" refusal is what a test sees.
 */
export function digestOfRequest(text: string): Hex32 {
  try {
    const j = JSON.parse(text);
    const m = j.message;
    return allocationDigest(j.domain.verifyingContract as Address, allocationMessage({
      ledgerId: m.ledgerId.toLowerCase(), invoiceKey: m.invoiceKey.toLowerCase(), instructionHash: m.instructionHash.toLowerCase(), token: QUSDC,
      txHash: m.txHash.toLowerCase(), logIndex: m.logIndex, amount: BigInt(m.amount), basis: m.basis,
    }));
  } catch {
    return ("0x" + "00".repeat(32)) as Hex32;
  }
}
