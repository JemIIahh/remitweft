/**
 * Human-readable output of a VerifyResult. Pure string functions (isomorphic); the CLI only adds colour and I/O.
 */
import type { InvoiceView } from "@remitweft/core";
import { describeCode, type Check, type CheckFailure, type VerifyResult } from "./verify.js";

export const FIXTURE_BANNER = "LOCAL FIXTURE — chain facts below come from a recorded/synthetic file, not QIE mainnet.";

/** 50000000 -> "50.00", 25500000 -> "25.50", 50000 -> "0.05", 1 -> "0.000001" (QUSDC has 6 decimals) */
export function formatQusdc(baseUnits: string): string {
  if (!/^\d+$/.test(baseUnits)) return baseUnits;
  const padded = baseUnits.padStart(7, "0");
  const whole = padded.slice(0, -6).replace(/^0+(?=\d)/, "");
  const frac = padded.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

export interface Palette {
  pass: (s: string) => string;
  fail: (s: string) => string;
  warn: (s: string) => string;
  dim: (s: string) => string;
  bold: (s: string) => string;
}

const id = (s: string) => s;
export const PLAIN_PALETTE: Palette = { pass: id, fail: id, warn: id, dim: id, bold: id };
const ansi = (code: string) => (s: string) => `\u001b[${code}m${s}\u001b[0m`;
export const ANSI_PALETTE: Palette = { pass: ansi("32"), fail: ansi("31;1"), warn: ansi("33"), dim: ansi("2"), bold: ansi("1") };

/**
 * A report is untrusted input and its text (invoice ids, supplier names, even unknown field names) ends up in a terminal.
 * Control characters, line breaks and bidi/zero-width marks are shown as visible \\uXXXX escapes, so a name can neither
 * recolour or clear the screen nor fake a "PASS" / "VALID" line.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;
export const clean = (s: string): string => s.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const STATUS_WORD: Record<Check["status"], string> = { pass: "PASS", fail: "FAIL", skip: "SKIP", unknown: "????" };

const shortKey = (eventKey: string): string => {
  const [, , tx, idx] = eventKey.split(":");
  return tx && idx !== undefined ? `tx ${tx.slice(0, 10)}…${tx.slice(-4)} #${idx}` : eventKey;
};
const shortAddr = (a: string) => `${a.slice(0, 8)}…${a.slice(-4)}`;

function failuresOf(c: Check): CheckFailure[] {
  const d = c.details as { failures?: CheckFailure[] } | undefined;
  return d?.failures ?? [];
}

/** The last line: VALID, INVALID — n check(s) failed: ids, or UNDETERMINED — why. */
export function verdictLine(r: VerifyResult): string {
  if (r.verdict === "valid") return "VALID";
  if (r.verdict === "invalid") {
    const failed = r.checks.filter((c) => c.status === "fail").map((c) => c.id);
    return `INVALID — ${failed.length} check(s) failed: ${failed.join(", ")}`;
  }
  const open = r.checks.filter((c) => c.status === "unknown");
  if (open.length === 0) return "UNDETERMINED — some checks could not be completed";
  const reasons = [...new Set(open.flatMap((c) => c.codes.map(describeCode)))];
  return `UNDETERMINED — ${open.map((c) => c.id).join(", ")} could not be completed${reasons.length > 0 ? ` (${clean(reasons.join("; "))})` : ""}`;
}

function invoiceTable(rows: InvoiceView[], pal: Palette): string[] {
  const head = ["Invoice", "Supplier", "Due", "Allocated", "Status", "Evidence"];
  const evidence = (i: InvoiceView) => ["IMPORTED", ...[...new Set(i.allocations.map((a) => a.label))]].join(" + ");
  const body = rows.map((i) => [clean(i.endToEndId), clean(i.creditorName), formatQusdc(i.amount), formatQusdc(i.allocated), i.status, evidence(i)]);
  const widths = head.map((h, c) => Math.max(h.length, ...body.map((r) => (r[c] as string).length)));
  const line = (cells: string[]) =>
    cells.map((cell, c) => (c >= 2 && c <= 3 ? cell.padStart(widths[c] as number) : cell.padEnd(widths[c] as number))).join("  ").trimEnd();
  const out = [pal.bold(line(head))];
  rows.forEach((i, n) => {
    out.push(line(body[n] as string[]));
    for (const a of i.allocations) {
      const how = a.label === "SIGNER" && a.signer ? `signed by ${shortAddr(a.signer)}` : "reference carried in the payment's calldata";
      out.push(pal.dim(clean(`    ${a.label.padEnd(6)} ${formatQusdc(a.amount).padStart(10)}  from ${shortKey(a.eventKey)}, ${how}`)));
    }
    if (i.allocations.length === 0) {
      out.push(pal.dim(i.candidateEvents.length > 0 ? `    ${i.candidateEvents.length} transfer(s) could match but nothing ties them to this invoice` : "    no allocation and no transfer that could match"));
    }
  });
  const sources = clean([...new Set(rows.map((i) => i.source))].join(", "));
  out.push("", pal.dim(`IMPORTED = invoice ids, suppliers and amounts come from the ${sources} pain.001 file; the chain was never asked about them.`));
  out.push(pal.dim("CHAIN = re-read from QIE (a transfer, or a reference in its calldata). SIGNER = an allocation signed by an authorized treasury signer."));
  return out;
}

export function renderHuman(r: VerifyResult, palette: Palette = PLAIN_PALETTE): string {
  const pal = palette;
  const out: string[] = [];
  if (r.mode === "local-fixture") {
    const bar = "=".repeat(FIXTURE_BANNER.length);
    out.push(pal.warn(bar), pal.warn(pal.bold(FIXTURE_BANNER)), pal.warn(bar), "");
  }
  out.push(`Report hash  ${r.reportHash ?? "(not computed: the report is not well-formed)"}`);
  out.push(`Mode         ${r.mode ?? "(unknown)"}`);
  out.push("");
  for (const c of r.checks) {
    const word = STATUS_WORD[c.status];
    const painted = c.status === "pass" ? pal.pass(word) : c.status === "fail" ? pal.fail(word) : pal.warn(word);
    const label = c.label ? ` [${c.label}]` : "";
    out.push(`${painted}  ${c.title}${label} — ${clean(c.plain)}`);
    if (c.status === "fail" || c.status === "unknown") {
      for (const f of failuresOf(c)) out.push(`        ${pal.dim(clean(f.code))}  ${clean(f.message)}`);
    }
  }
  if (r.sources) {
    const s = r.sources;
    out.push("", pal.dim(`Independent RPC sources behind chain reads: ${s.min === s.max ? s.min : `${s.min} to ${s.max}`}.`));
  }
  if (r.view) {
    out.push("", pal.bold("Invoices"), ...invoiceTable(r.view.invoices, pal));
    const t = r.view.totals;
    out.push("", `Due ${formatQusdc(t.due)}  allocated ${formatQusdc(t.allocated)}  outstanding ${formatQusdc(t.outstanding)}  transferred ${formatQusdc(t.transferred)}  unallocated on chain ${formatQusdc(t.unallocatedOnChain)}  (QUSDC)`);
    for (const issue of r.view.issues) out.push(pal.warn(clean(`Note: ${issue.code}: ${issue.message}`)));
  }
  out.push("", pal.bold("What this verification proves:"), ...r.limits.proves.map((p) => `  - ${p}`));
  out.push(pal.bold("What it cannot prove:"), ...r.limits.cannotProve.map((p) => `  - ${p}`));
  const line = verdictLine(r);
  if (r.mode === "local-fixture") out.push("", pal.warn("Local fixture: this verdict is not a statement about QIE mainnet."));
  out.push("", r.verdict === "valid" ? pal.pass(pal.bold(line)) : r.verdict === "invalid" ? pal.fail(pal.bold(line)) : pal.warn(pal.bold(line)));
  return out.join("\n") + "\n";
}
