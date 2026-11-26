import { CHAIN_ID, PAIN001_VERSION, QUSDC, REPORT_SCHEMA, type Report } from "@remitweft/core";
import { firstForbiddenChar } from "./sanitize.js";

/**
 * C1: is this untrusted JSON a well-formed `remitweft.report/v1`? (docs/SPEC.md section 4.)
 *
 * Deliberately stricter than the engine: unknown fields are rejected at EVERY level (a stray `"status":"settled"`
 * next to an invoice would be read by a human but ignored by the rules), hex must be lowercase and of exact length,
 * amounts must be canonical decimal strings, numbers must be safe integers, and free-text fields may not contain control,
 * line-break, bidirectional or invisible characters (they could forge what a terminal shows). Isomorphic: no Node APIs.
 */

export interface SchemaIssue {
  path: string;
  message: string;
}

const ADDR = /^0x[0-9a-f]{40}$/;
const HEX32 = /^0x[0-9a-f]{64}$/;
const HEX16 = /^0x[0-9a-f]{32}$/;
const SIGNATURE = /^0x[0-9a-f]{130}$/;
const REF_SUFFIX = /^0x[0-9a-f]{40}$/;
const UINT = /^(0|[1-9][0-9]*)$/;
const POSITIVE = /^[1-9][0-9]*$/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_ISSUES = 60;

const isObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v) as unknown;
  return p === Object.prototype || p === null;
};

class Check {
  readonly issues: SchemaIssue[] = [];
  private dropped = 0;

  add(path: string, message: string): void {
    if (this.issues.length < MAX_ISSUES) this.issues.push({ path, message });
    else this.dropped++;
  }

  finish(): SchemaIssue[] {
    if (this.dropped > 0) this.issues.push({ path: "$", message: `${this.dropped} further problem(s) not listed` });
    return this.issues;
  }

  /** An object with exactly these keys (all of `required`, any of `optional`, nothing else). */
  object(v: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> | null {
    if (!isObject(v)) {
      this.add(path, "must be an object");
      return null;
    }
    const allowed = new Set([...required, ...optional]);
    for (const k of Object.keys(v)) if (!allowed.has(k)) this.add(`${path}.${k}`, "unknown field: a report may contain only the fields of remitweft.report/v1");
    for (const k of required) if (!Object.hasOwn(v, k)) this.add(`${path}.${k}`, "missing");
    return v;
  }

  array(v: unknown, path: string): unknown[] | null {
    if (!Array.isArray(v)) {
      this.add(path, "must be an array");
      return null;
    }
    return v;
  }

  literal(v: unknown, path: string, want: string | number): void {
    if (v !== want) this.add(path, `must be ${JSON.stringify(want)}`);
  }

  oneOf(v: unknown, path: string, allowed: readonly string[]): void {
    if (typeof v !== "string" || !allowed.includes(v)) this.add(path, `must be one of ${allowed.map((a) => JSON.stringify(a)).join(", ")}`);
  }

  text(v: unknown, path: string, opts: { nonEmpty?: boolean } = {}): void {
    if (typeof v !== "string") {
      this.add(path, "must be a string");
      return;
    }
    if (opts.nonEmpty && v.length === 0) this.add(path, "must not be empty");
    const bad = firstForbiddenChar(v);
    if (bad !== null) this.add(path, `contains a forbidden character (${bad}): control, line-break, bidirectional and invisible characters are not allowed in report text`);
  }

  hex(v: unknown, path: string, re: RegExp, what: string): void {
    if (typeof v !== "string") this.add(path, `must be a string (${what})`);
    else if (!re.test(v)) this.add(path, `must be ${what}, lowercase`);
  }

  amount(v: unknown, path: string, opts: { positive: boolean }): void {
    if (typeof v !== "string") {
      this.add(path, "must be a decimal string of integer base units, never a JSON number");
      return;
    }
    if (!(opts.positive ? POSITIVE : UINT).test(v) || BigInt(v) > MAX_UINT256) {
      this.add(path, `must be a ${opts.positive ? "positive" : "non-negative"} whole number in base units, written in decimal without sign, spaces, leading zeros or exponent`);
    }
  }

  int(v: unknown, path: string, min: number, max: number = Number.MAX_SAFE_INTEGER): void {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) this.add(path, `must be an integer between ${min} and ${max}`);
  }

  addresses(v: unknown, path: string): void {
    const xs = this.array(v, path);
    if (!xs) return;
    const seen = new Set<string>();
    xs.forEach((x, i) => {
      this.hex(x, `${path}[${i}]`, ADDR, "a 20-byte address");
      if (typeof x === "string") {
        if (seen.has(x)) this.add(`${path}[${i}]`, "duplicate address");
        seen.add(x);
      }
    });
  }
}

export function validateReportShape(input: unknown): SchemaIssue[] {
  const c = new Check();
  const r = c.object(input, "report", [
    "schema", "mode", "chainId", "token", "verifier", "ledger", "seq", "prevReportHash", "nonce", "createdAt", "batches", "events", "references", "allocations",
  ]);
  if (!r) return c.finish();

  c.literal(r.schema, "report.schema", REPORT_SCHEMA);
  c.oneOf(r.mode, "report.mode", ["mainnet", "local-fixture"]);
  c.literal(r.chainId, "report.chainId", CHAIN_ID);
  c.literal(r.token, "report.token", QUSDC);
  c.hex(r.verifier, "report.verifier", ADDR, "a 20-byte address");
  c.int(r.seq, "report.seq", 1);
  if (r.prevReportHash !== null) c.hex(r.prevReportHash, "report.prevReportHash", HEX32, "a 32-byte hash or null");
  c.hex(r.nonce, "report.nonce", HEX32, "a 32-byte value");
  const badCreated = typeof r.createdAt === "string" ? firstForbiddenChar(r.createdAt) : null;
  if (badCreated !== null) {
    c.add("report.createdAt", `contains a forbidden character (${badCreated}): control, line-break, bidirectional and invisible characters are not allowed in report text`);
  } else if (typeof r.createdAt !== "string" || !ISO_8601.test(r.createdAt) || Number.isNaN(Date.parse(r.createdAt))) {
    c.add("report.createdAt", "must be an ISO 8601 timestamp such as 2026-11-26T00:00:00.000Z");
  }

  const ledger = c.object(r.ledger, "report.ledger", ["id", "owner", "salt", "payers", "signers"]);
  if (ledger) {
    c.hex(ledger.id, "report.ledger.id", HEX32, "a 32-byte ledger id");
    c.hex(ledger.owner, "report.ledger.owner", ADDR, "a 20-byte address");
    c.hex(ledger.salt, "report.ledger.salt", HEX32, "a 32-byte salt");
    c.addresses(ledger.payers, "report.ledger.payers");
    c.addresses(ledger.signers, "report.ledger.signers");
  }

  c.array(r.batches, "report.batches")?.forEach((b, bi) => {
    const bp = `report.batches[${bi}]`;
    const batch = c.object(b, bp, ["batchId", "msgId", "version", "source", "instructions"], ["gatewayRecordId"]);
    if (!batch) return;
    c.hex(batch.batchId, `${bp}.batchId`, HEX32, "a 32-byte batch id");
    c.text(batch.msgId, `${bp}.msgId`, { nonEmpty: true });
    c.literal(batch.version, `${bp}.version`, PAIN001_VERSION);
    c.oneOf(batch.source, `${bp}.source`, ["sample", "uploaded", "gateway"]);
    if (batch.source === "gateway") {
      if (typeof batch.gatewayRecordId !== "string" || batch.gatewayRecordId.length === 0) c.add(`${bp}.gatewayRecordId`, 'required (a real gateway record id) when source is "gateway"');
      else c.text(batch.gatewayRecordId, `${bp}.gatewayRecordId`);
    } else if (Object.hasOwn(batch, "gatewayRecordId")) {
      c.add(`${bp}.gatewayRecordId`, 'only allowed when source is "gateway"');
    }
    c.array(batch.instructions, `${bp}.instructions`)?.forEach((ins, ii) => {
      const ip = `${bp}.instructions[${ii}]`;
      const i = c.object(
        ins, ip,
        ["invoiceKey", "instructionHash", "msgId", "pmtInfId", "endToEndId", "uetr", "uetrOrigin", "debtorWallet", "creditorWallet", "creditorName", "currency", "amount"],
        ["instrId"],
      );
      if (!i) return;
      c.hex(i.invoiceKey, `${ip}.invoiceKey`, HEX32, "a 32-byte invoice key");
      c.hex(i.instructionHash, `${ip}.instructionHash`, HEX32, "a 32-byte hash");
      for (const k of ["msgId", "pmtInfId", "endToEndId", "creditorName"] as const) c.text(i[k], `${ip}.${k}`, { nonEmpty: true });
      if (Object.hasOwn(i, "instrId")) c.text(i.instrId, `${ip}.instrId`);
      c.hex(i.uetr, `${ip}.uetr`, HEX16, "a 16-byte UETR");
      c.oneOf(i.uetrOrigin, `${ip}.uetrOrigin`, ["file", "derived"]);
      c.hex(i.debtorWallet, `${ip}.debtorWallet`, ADDR, "a 20-byte address");
      c.hex(i.creditorWallet, `${ip}.creditorWallet`, ADDR, "a 20-byte address");
      c.literal(i.currency, `${ip}.currency`, "QUSDC");
      c.amount(i.amount, `${ip}.amount`, { positive: true });
    });
  });

  c.array(r.events, "report.events")?.forEach((e, ei) => {
    const ep = `report.events[${ei}]`;
    const ev = c.object(e, ep, ["chainId", "token", "txHash", "logIndex", "blockNumber", "blockHash", "from", "to", "value"], ["refSuffix"]);
    if (!ev) return;
    c.literal(ev.chainId, `${ep}.chainId`, CHAIN_ID);
    c.literal(ev.token, `${ep}.token`, QUSDC);
    c.hex(ev.txHash, `${ep}.txHash`, HEX32, "a 32-byte transaction hash");
    c.int(ev.logIndex, `${ep}.logIndex`, 0, 0xffffffff);
    c.int(ev.blockNumber, `${ep}.blockNumber`, 0);
    c.hex(ev.blockHash, `${ep}.blockHash`, HEX32, "a 32-byte block hash");
    c.hex(ev.from, `${ep}.from`, ADDR, "a 20-byte address");
    c.hex(ev.to, `${ep}.to`, ADDR, "a 20-byte address");
    c.amount(ev.value, `${ep}.value`, { positive: false });
    if (Object.hasOwn(ev, "refSuffix")) c.hex(ev.refSuffix, `${ep}.refSuffix`, REF_SUFFIX, "the 20 trailing calldata bytes (RWFT tag + UETR)");
  });

  c.array(r.references, "report.references")?.forEach((x, xi) => {
    const xp = `report.references[${xi}]`;
    const ref = c.object(x, xp, ["invoiceKey", "txHash", "logIndex", "amount"]);
    if (!ref) return;
    c.hex(ref.invoiceKey, `${xp}.invoiceKey`, HEX32, "a 32-byte invoice key");
    c.hex(ref.txHash, `${xp}.txHash`, HEX32, "a 32-byte transaction hash");
    c.int(ref.logIndex, `${xp}.logIndex`, 0, 0xffffffff);
    c.amount(ref.amount, `${xp}.amount`, { positive: true });
  });

  c.array(r.allocations, "report.allocations")?.forEach((x, xi) => {
    const xp = `report.allocations[${xi}]`;
    const a = c.object(x, xp, ["invoiceKey", "instructionHash", "txHash", "logIndex", "amount", "basis", "signer", "signature", "digest"]);
    if (!a) return;
    c.hex(a.invoiceKey, `${xp}.invoiceKey`, HEX32, "a 32-byte invoice key");
    c.hex(a.instructionHash, `${xp}.instructionHash`, HEX32, "a 32-byte hash");
    c.hex(a.txHash, `${xp}.txHash`, HEX32, "a 32-byte transaction hash");
    c.int(a.logIndex, `${xp}.logIndex`, 0, 0xffffffff);
    c.amount(a.amount, `${xp}.amount`, { positive: true });
    c.literal(a.basis, `${xp}.basis`, "treasury-decision");
    c.hex(a.signer, `${xp}.signer`, ADDR, "a 20-byte address");
    c.hex(a.signature, `${xp}.signature`, SIGNATURE, "a 65-byte signature");
    c.hex(a.digest, `${xp}.digest`, HEX32, "a 32-byte EIP-712 digest");
  });

  return c.finish();
}

/** Type guard used after `validateReportShape` returned no issues. */
export const asReport = (input: unknown): Report => input as Report;
