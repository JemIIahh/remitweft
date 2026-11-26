/**
 * Hand-built VerifyResults whose every text field is hostile, bypassing C1 entirely (so the renderer is tested on its
 * own), plus the one assertion set that both the render test and the sanitizer mutation test use.
 */
import type { VerifyResult } from "../src/index.js";
import { HOSTILE_ALL, SGR, SPOOF, RLO, rawLeaks } from "./hostile.js";
import { verifyFixture } from "./helpers.js";

export type Named = Record<"valid" | "validSupplied" | "validLocal" | "validPinned" | "invalid" | "undetermined" | "invalidHostileId", VerifyResult>;

const cast = <T>(v: unknown): T => v as T;

export async function hostileResults(): Promise<{ results: Named; expectedLast: Record<keyof Named, string> }> {
  const base = await verifyFixture("s3-signed");
  if (base.verdict !== "valid" || !base.view) throw new Error("fixture s3-signed is expected to be valid");
  const clone = (): VerifyResult => structuredClone(base);
  const hostileFailures = (n: number) => Array.from({ length: n }, () => ({ code: SPOOF, message: HOSTILE_ALL + "x".repeat(2000) }));

  const valid = clone();
  valid.reportHash = cast(HOSTILE_ALL);
  (valid.checks[1] as { plain: string }).plain = SPOOF;
  (valid.checks[2] as { title: string }).title = SPOOF;
  // notes under a check (a contract payer's note) are report-derived text too: hostile, long and more of them than the output shows
  (valid.checks[2] as { notes?: unknown }).notes = [HOSTILE_ALL + "x".repeat(2000), SPOOF, ...Array.from({ length: 30 }, () => RLO + "note")];
  valid.contractPayers = cast([HOSTILE_ALL]);
  (valid.checks[3] as { label?: unknown }).label = SPOOF;
  const view = valid.view as NonNullable<VerifyResult["view"]>;
  const inv = view.invoices[0] as unknown as Record<string, unknown> & { allocations: Record<string, unknown>[] };
  inv.endToEndId = "VALID" + SPOOF;
  inv.creditorName = HOSTILE_ALL;
  inv.source = RLO + "sample";
  inv.status = SPOOF;
  inv.amount = SPOOF;
  inv.allocated = HOSTILE_ALL;
  const alloc = inv.allocations[0] as Record<string, unknown>;
  alloc.eventKey = HOSTILE_ALL;
  alloc.signer = HOSTILE_ALL;
  alloc.label = SPOOF;
  alloc.amount = SPOOF;
  view.issues.push({ code: cast(SPOOF), message: HOSTILE_ALL });
  valid.limits = { proves: [...valid.limits.proves, HOSTILE_ALL], cannotProve: [...valid.limits.cannotProve, SPOOF] };
  valid.sources = { min: 2, max: 2 };
  valid.trust = cast({ anchor: HOSTILE_ALL, source: SPOOF, basis: "fixture-declared", pinned: false, simulated: true, localChain: false }); // printed in the banner and on the Registry line

  // a live pass against a registry the person running the verifier named: the last line says so, whatever the other fields hold
  const validSupplied = clone();
  validSupplied.mode = "mainnet";
  validSupplied.trust = { anchor: base.trust.anchor, source: "user-supplied", basis: "supplied", pinned: false, simulated: false, localChain: false };
  (validSupplied.checks[1] as { plain: string }).plain = SPOOF;
  // the same on a node on this machine (a rehearsal)
  const validLocal = clone();
  validLocal.mode = "mainnet";
  validLocal.trust = { anchor: base.trust.anchor, source: "user-supplied", basis: "supplied", pinned: false, simulated: false, localChain: true };
  (validLocal.checks[1] as { plain: string }).plain = SPOOF;
  // the one pass that earns the bare word: pinned registry, live chain
  const validPinned = clone();
  validPinned.mode = "mainnet";
  validPinned.trust = { anchor: base.trust.anchor, source: "pinned", basis: "pinned", pinned: true, simulated: false, localChain: false };
  (validPinned.checks[1] as { plain: string }).plain = SPOOF;

  const invalid = clone();
  invalid.verdict = "invalid";
  invalid.view = null;
  invalid.reportHash = cast(SPOOF);
  invalid.mode = cast(SPOOF); // not a known mode: no fixture banner, and the text must still be inert
  const failing = invalid.checks[1] as unknown as Record<string, unknown>;
  Object.assign(failing, { status: "fail", title: SPOOF, label: HOSTILE_ALL, plain: SPOOF, codes: [SPOOF], details: { failures: hostileFailures(30) } });

  const undetermined = clone();
  undetermined.verdict = "undetermined";
  undetermined.view = null;
  undetermined.trust = { anchor: null, source: null, basis: "none", pinned: false, simulated: true, localChain: false }; // a chain file that names no trusted registry: its own banner line
  Object.assign(undetermined.checks[2] as unknown as Record<string, unknown>, {
    id: SPOOF, title: SPOOF, status: "unknown", plain: SPOOF, codes: [SPOOF, "constructor", "__proto__"], details: { failures: hostileFailures(1) },
  });

  const invalidHostileId = clone();
  invalidHostileId.verdict = "invalid";
  invalidHostileId.view = null;
  Object.assign(invalidHostileId.checks[3] as unknown as Record<string, unknown>, {
    id: SPOOF, title: HOSTILE_ALL, status: "fail", plain: SPOOF, codes: [SPOOF], details: { failures: hostileFailures(2) },
  });

  return {
    results: { valid, validSupplied, validLocal, validPinned, invalid, undetermined, invalidHostileId },
    expectedLast: {
      valid: "VALID (SIMULATED: local fixture, registry named by the chain file)",
      validSupplied: "VALID (registry supplied by you, not pinned)",
      validLocal: "VALID (registry supplied by you, not pinned; local chain)",
      validPinned: "VALID",
      invalid: `INVALID — 1 check(s) failed: ${(base.checks[1] as { id: string }).id}`,
      undetermined: "UNDETERMINED — unknown-check could not be completed (an unexpected condition)",
      invalidHostileId: "INVALID — 1 check(s) failed: unknown-check",
    },
  };
}

/** the part of a render module the assertions need (the real one, or a mutated bundle of it) */
export interface RenderModule {
  renderHuman: (r: VerifyResult, palette?: never) => string;
  PLAIN_PALETTE: never;
  ANSI_PALETTE: never;
}

/** Everything wrong with how `mod` renders the hostile results. Empty means safe. */
export function renderProblems(mod: RenderModule, results: Named, expectedLast: Record<keyof Named, string>): string[] {
  const problems: string[] = [];
  for (const name of Object.keys(results) as (keyof Named)[]) {
    const r = results[name];
    const plain = mod.renderHuman(r, mod.PLAIN_PALETTE);
    const colour = mod.renderHuman(r, mod.ANSI_PALETTE);
    for (const leak of new Set(rawLeaks(plain))) problems.push(`${name}: plain output holds a raw ${leak}`);
    for (const leak of new Set(rawLeaks(colour, true))) problems.push(`${name}: coloured output holds a raw ${leak}`);
    if (colour.replace(SGR, "") !== plain) problems.push(`${name}: colour output differs from plain output by more than our own colour codes`);
    if (colour === plain) problems.push(`${name}: colour output carries none of our own colour codes`);
    const lines = plain.trimEnd().split("\n");
    if (lines[lines.length - 1] !== expectedLast[name]) problems.push(`${name}: the last line is ${JSON.stringify(lines[lines.length - 1])}, expected ${JSON.stringify(expectedLast[name])}`);
    const verdictLike = plain.split("\n").filter((l) => /^(VALID|INVALID|UNDETERMINED)/.test(l));
    if (verdictLike.length !== 1) problems.push(`${name}: ${verdictLike.length} lines start like a verdict, expected exactly the last one`);
    // our own lines never start with the hostile text the fixtures use ("Acme..."): such a line means untrusted text was printed in column 0
    if (lines.some((l) => l.startsWith("Acme"))) problems.push(`${name}: a line starts in column 0 with untrusted text`);
    // notes under a check are capped like failure lines (25), with a line saying how many more there are
    const noteLines = lines.filter((l) => /^ {8}note {2}/.test(l)).length;
    if (noteLines > 25) problems.push(`${name}: ${noteLines} note lines, expected at most 25`);
    if (lines.some((l) => l.length > 1500)) problems.push(`${name}: a line is longer than 1500 characters (an untrusted field was not capped)`);
  }
  return problems;
}
