/**
 * Human-readable output of a VerifyResult. Pure functions (isomorphic); the CLI only adds colour and I/O.
 *
 * Every line is a `SafeText` built with `ui```: report and RPC text can enter a line only through `sanitize()` (see
 * sanitize.ts), so it cannot carry escape sequences, line breaks or bidi controls. The last line is the verdict, built
 * from constants alone.
 */
import type { InvoiceView } from "@remitweft/core";
import { FIELD_MAX, MESSAGE_MAX, SafeText, joinSafe, own, sanitize, style, ui } from "./sanitize.js";
import { CHECK_IDS, CODE_PLAIN, TRUST_SOURCE_PLAIN, isPinnedResult, type Check, type CheckFailure, type TrustSource, type VerifyResult } from "./verify.js";

export { sanitize, firstForbiddenChar, hasForbiddenChar, isForbiddenCodePoint, SafeText } from "./sanitize.js";

export const FIXTURE_BANNER = "LOCAL FIXTURE — chain facts below come from a recorded/synthetic file, not QIE mainnet.";

/** 50000000 -> "50.00", 25500000 -> "25.50", 50000 -> "0.05", 1 -> "0.000001" (QUSDC has 6 decimals) */
export function formatQusdc(baseUnits: string): string {
  if (!/^\d+$/.test(baseUnits)) return baseUnits;
  const padded = baseUnits.padStart(7, "0");
  const whole = padded.slice(0, -6).replace(/^0+(?=\d)/, "");
  const frac = padded.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

/** Style functions: they wrap already-safe text in our own codes and can add nothing else. */
export interface Palette {
  pass: (s: SafeText) => SafeText;
  fail: (s: SafeText) => SafeText;
  warn: (s: SafeText) => SafeText;
  dim: (s: SafeText) => SafeText;
  bold: (s: SafeText) => SafeText;
}

const id = (s: SafeText) => s;
export const PLAIN_PALETTE: Palette = { pass: id, fail: id, warn: id, dim: id, bold: id };
const ansi = (code: string) => (s: SafeText) => style(s, `\u001b[${code}m`, "\u001b[0m");
export const ANSI_PALETTE: Palette = { pass: ansi("32"), fail: ansi("31;1"), warn: ansi("33"), dim: ansi("2"), bold: ansi("1") };

const STATUS_WORD: Record<Check["status"], string> = { pass: "PASS", fail: "FAIL", skip: "SKIP", unknown: "????" };

/** at most this many failure lines per check are printed; the rest are counted (--json has them all) */
const MAX_FAILURE_LINES = 25;

const shortKey = (eventKey: string): string => {
  const [, , tx, idx] = eventKey.split(":");
  return tx && idx !== undefined ? `tx ${tx.slice(0, 10)}…${tx.slice(-4)} #${idx}` : eventKey;
};
const shortAddr = (a: string) => `${a.slice(0, 8)}…${a.slice(-4)}`;

function failuresOf(c: Check): CheckFailure[] {
  const d = c.details as { failures?: CheckFailure[] } | undefined;
  return Array.isArray(d?.failures) ? d.failures : [];
}

const KNOWN_IDS: ReadonlySet<string> = new Set(CHECK_IDS);

/** the part of a VALID line that says what the pass rests on (constants only); empty for the one kind of pass that needs no qualifier */
function validBasisText(r: VerifyResult): string {
  if (isPinnedResult(r)) return "";
  const src = sourceOf(r.trust);
  if (r.mode === "local-fixture" || r.trust?.simulated === true) {
    const registry = src === "user-supplied" ? "supplied by you" : src === "configured" ? "configured for this deployment" : src === "pinned" ? "the address pinned in this build" : "named by the chain file";
    return ` (SIMULATED: local fixture, registry ${registry})`;
  }
  const isLocal = r.trust?.localChain === true; // every RPC was a node on this machine: not QIE mainnet either
  const local = isLocal ? "; local chain" : "";
  if (src === "pinned" && isLocal) return " (pinned registry, but read from a local chain, not QIE mainnet)"; // a local node can fake the pinned address
  if (src === "user-supplied") return ` (registry supplied by you, not pinned${local})`;
  if (src === "configured") return ` (registry configured for this deployment, not pinned${local})`;
  return ` (registry not pinned${local})`;
}

/**
 * The last line: VALID, INVALID — n check(s) failed: ids, or UNDETERMINED — which checks, and why.
 * Built from constants only: check ids come from the fixed list and reasons from the fixed code table, never from
 * the report or an RPC. A VALID that does not rest on the pinned registry and the live chain says so on the same line
 * (`VALID (SIMULATED: …)`, `VALID (registry supplied by you, not pinned)`): only a bare `VALID` is the strongest pass.
 * The process exit code (0 valid and pinned, 3 valid but not pinned or simulated, 1 invalid, 2 undetermined) is the
 * machine-readable verdict.
 */
export function verdictLine(r: VerifyResult): string {
  if (r.verdict === "valid") return `VALID${validBasisText(r)}`;
  const ids = (status: Check["status"]) => r.checks.filter((c) => c.status === status).map((c) => (KNOWN_IDS.has(c.id) ? c.id : "unknown-check"));
  if (r.verdict === "invalid") {
    const failed = ids("fail");
    return `INVALID — ${failed.length} check(s) failed: ${failed.join(", ")}`;
  }
  const open = r.checks.filter((c) => c.status === "unknown");
  if (open.length === 0) return "UNDETERMINED — some checks could not be completed";
  const reasons = [...new Set(open.flatMap((c) => c.codes.map((code) => (Object.hasOwn(CODE_PLAIN, code) ? (CODE_PLAIN[code] as string) : "an unexpected condition"))))];
  return `UNDETERMINED — ${ids("unknown").join(", ")} could not be completed${reasons.length > 0 ? ` (${reasons.join("; ")})` : ""}`;
}

function invoiceTable(rows: InvoiceView[], pal: Palette): SafeText[] {
  const head = ["Invoice", "Supplier", "Due", "Allocated", "Status", "Evidence"];
  const evidence = (i: InvoiceView) => ["IMPORTED", ...[...new Set(i.allocations.map((a) => a.label))]].join(" + ");
  // every cell of the view is report-derived, so every cell goes through sanitize(); only the header is ours
  const body = rows.map((i) => [i.endToEndId, i.creditorName, formatQusdc(i.amount), formatQusdc(i.allocated), i.status, evidence(i)].map((v) => sanitize(v).text));
  const widths = head.map((h, c) => Math.max(h.length, ...body.map((r) => (r[c] as string).length)));
  // two spaces of indent: no line of the table can start in column 0, where only our own text may start
  const cells = (row: string[]) =>
    own("  " + row.map((cell, c) => (c >= 2 && c <= 3 ? cell.padStart(widths[c] as number) : cell.padEnd(widths[c] as number))).join("  ").trimEnd());
  const out: SafeText[] = [pal.bold(cells(head))];
  rows.forEach((i, n) => {
    out.push(cells(body[n] as string[]));
    for (const a of i.allocations) {
      const how = a.label === "SIGNER" && a.signer ? `signed by ${shortAddr(a.signer)}` : "reference carried in the payment's calldata";
      const detail = sanitize(`${formatQusdc(a.amount).padStart(10)}  from ${shortKey(a.eventKey)}, ${how}`, MESSAGE_MAX);
      out.push(pal.dim(ui`    ${sanitize(a.label)} ${detail}`));
    }
    if (i.allocations.length === 0) {
      out.push(pal.dim(own(i.candidateEvents.length > 0 ? `    ${i.candidateEvents.length} transfer(s) could match but nothing ties them to this invoice` : "    no allocation and no transfer that could match")));
    }
  });
  const sources = sanitize([...new Set(rows.map((i) => i.source))].join(", "));
  out.push(own(""));
  out.push(pal.dim(ui`IMPORTED = invoice ids, suppliers and amounts come from the ${sources} pain.001 file; the chain was never asked about them.`));
  out.push(pal.dim(own("CHAIN = re-read from QIE (a transfer, or a reference in its calldata). SIGNER = an allocation signed by an authorized treasury signer.")));
  return out;
}

/** the source of a trusted address, whichever field of an (older or hand-built) result carries it; only the known words count */
const sourceOf = (t: VerifyResult["trust"]): TrustSource | null => {
  const raw: unknown = t.source ?? (t.basis === "pinned" ? "pinned" : t.basis === "supplied" ? "user-supplied" : null);
  return typeof raw === "string" && Object.hasOwn(TRUST_SOURCE_PLAIN, raw) ? (raw as TrustSource) : null;
};

/** why a registry address was trusted (constants only) */
const basisText = (t: VerifyResult["trust"]): string => {
  const src = sourceOf(t);
  if (src !== null) return TRUST_SOURCE_PLAIN[src];
  return t.basis === "fixture-declared" ? "named by the chain file as the registry it trusts: simulated, not a pinned registry" : "basis unknown";
};

/** the registry contract this run trusted, and why (constants for the reason; the address is sanitized) */
function registryText(t: VerifyResult["trust"], mode: VerifyResult["mode"]): SafeText {
  if (t.anchor === null) {
    return mode === "local-fixture"
      ? own("(none: this chain file names no trusted registry; pass --anchor <address> to name one)")
      : own("(none given: a mainnet report cannot be checked without a trusted ReportAnchor address)");
  }
  return ui`${sanitize(t.anchor)}  ${own(basisText(t))}`;
}

/** short form of where a simulated registry came from, for the banner (constants only) */
const BANNER_HOW: Record<TrustSource, string> = {
  pinned: "pinned in this build",
  configured: "configured by whoever deployed this copy of the verifier",
  "user-supplied": "supplied by the person running this verifier",
};

/** the second banner line: which SIMULATED registry this run trusts (the address is a validated 20-byte hex string, still sanitized) */
function fixtureRegistryLine(t: VerifyResult["trust"]): SafeText {
  if (t.anchor === null) return own("No registry is trusted for this run: the chain file names none, so nothing can be read from one.");
  const src = sourceOf(t);
  const how = src !== null ? BANNER_HOW[src] : "named by the chain file";
  return ui`The registry trusted here is a SIMULATED contract, ${sanitize(t.anchor)} (${own(how)}).`;
}

/** All lines of the human output, each one SafeText. */
export function renderLines(r: VerifyResult, palette: Palette = PLAIN_PALETTE): SafeText[] {
  const pal = palette;
  const out: SafeText[] = [];
  if (r.mode === "local-fixture") {
    const second = fixtureRegistryLine(r.trust);
    const bar = own("=".repeat(Math.max(FIXTURE_BANNER.length, second.text.length)));
    out.push(pal.warn(bar), pal.warn(pal.bold(own(FIXTURE_BANNER))), pal.warn(pal.bold(second)), pal.warn(bar), own(""));
  }
  out.push(ui`Report hash  ${r.reportHash === null ? own("(not computed: the report is not well-formed)") : sanitize(r.reportHash)}`);
  out.push(ui`Mode         ${sanitize(r.mode ?? "(unknown)")}`);
  out.push(ui`Registry     ${registryText(r.trust, r.mode)}`);
  out.push(own(""));
  for (const c of r.checks) {
    const word = own(STATUS_WORD[c.status] ?? "????");
    const painted = c.status === "pass" ? pal.pass(word) : c.status === "fail" ? pal.fail(word) : pal.warn(word);
    const label = c.label ? ui` [${sanitize(c.label)}]` : own("");
    out.push(ui`${painted}  ${sanitize(c.title)}${label} — ${sanitize(c.plain, MESSAGE_MAX)}`);
    // notes do not change the status; they sit under the line they belong to (indented: no line starts in column 0 with untrusted text)
    const notes: unknown[] = Array.isArray(c.notes) ? c.notes : [];
    for (const note of notes.slice(0, MAX_FAILURE_LINES)) out.push(pal.dim(ui`        note  ${sanitize(note, MESSAGE_MAX)}`));
    if (notes.length > MAX_FAILURE_LINES) out.push(pal.dim(ui`        … and ${notes.length - MAX_FAILURE_LINES} more notes (the --json output lists them all)`));
    if (c.status === "fail" || c.status === "unknown") {
      const failures = failuresOf(c);
      for (const f of failures.slice(0, MAX_FAILURE_LINES)) out.push(ui`        ${pal.dim(sanitize(f.code, FIELD_MAX))}  ${sanitize(f.message, MESSAGE_MAX)}`);
      if (failures.length > MAX_FAILURE_LINES) out.push(pal.dim(ui`        … and ${failures.length - MAX_FAILURE_LINES} more (the --json output lists them all)`));
    }
  }
  if (r.sources) {
    const s = r.sources;
    out.push(own(""), pal.dim(ui`Independent RPC sources behind chain reads: ${s.min === s.max ? ui`${s.min}` : ui`${s.min} to ${s.max}`}.`));
  }
  if (r.view) {
    out.push(own(""), pal.bold(own("Invoices")), ...invoiceTable(r.view.invoices, pal));
    const t = r.view.totals;
    out.push(own(""), ui`Due ${sanitize(formatQusdc(t.due))}  allocated ${sanitize(formatQusdc(t.allocated))}  outstanding ${sanitize(formatQusdc(t.outstanding))}  transferred ${sanitize(formatQusdc(t.transferred))}  unallocated on chain ${sanitize(formatQusdc(t.unallocatedOnChain))}  (QUSDC)`);
    for (const issue of r.view.issues) out.push(pal.warn(ui`Note: ${sanitize(issue.code)}: ${sanitize(issue.message, MESSAGE_MAX)}`));
  }
  out.push(own(""), pal.bold(own("What this verification proves:")));
  for (const p of r.limits.proves) out.push(ui`  - ${sanitize(p, MESSAGE_MAX)}`);
  out.push(pal.bold(own("What it cannot prove:")));
  for (const p of r.limits.cannotProve) out.push(ui`  - ${sanitize(p, MESSAGE_MAX)}`);
  if (r.mode === "local-fixture") out.push(own(""), pal.warn(own("Local fixture: this verdict is not a statement about QIE mainnet.")));
  // the verdict is last, and is made of constants only
  const line = own(verdictLine(r));
  out.push(own(""), r.verdict === "valid" ? pal.pass(pal.bold(line)) : r.verdict === "invalid" ? pal.fail(pal.bold(line)) : pal.warn(pal.bold(line)));
  return out;
}

export function renderHuman(r: VerifyResult, palette: Palette = PLAIN_PALETTE): string {
  return joinSafe(renderLines(r, palette), "\n").text + "\n";
}
