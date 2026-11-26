import { describe, expect, it } from "vitest";
import { fixtureReader, type ChainFixture } from "@remitweft/chain";
import type { Report } from "@remitweft/core";
import { buildFixtureData } from "../scripts/fixtures-lib.js";
import { verifyReport } from "../src/index.js";
import { loadChain, loadReport, selfAnchoredReader } from "./helpers.js";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Path = (string | number)[];

interface Mutation {
  /** where, e.g. allocations[0].amount */
  where: string;
  kind: "char" | "plus1" | "minus1" | "delete-element" | "duplicate-element" | "delete-key";
  apply: (doc: Json) => Json;
}

const fmt = (p: Path) => p.reduce<string>((s, k) => (typeof k === "number" ? `${s}[${k}]` : s ? `${s}.${k}` : k), "");
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const at = (doc: Json, path: Path): Json => path.reduce<Json>((n, k) => (n as never)[k], doc);

/** change exactly one character of a string (never to the same character) */
export function mutateString(s: string): string {
  if (s.length === 0) return "x";
  const i = Math.floor(s.length / 2);
  return s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
}

/** every single-point mutation of every leaf and every array element / key of a JSON document */
export function mutations(doc: Json): Mutation[] {
  const out: Mutation[] = [];
  const edit = (path: Path, f: (parent: any, key: string | number) => void) => (d: Json): Json => {
    const c = clone(d);
    const parent = at(c, path.slice(0, -1)) as any;
    f(parent, path[path.length - 1] as string | number);
    return c;
  };
  const walk = (node: Json, path: Path) => {
    const where = fmt(path) || "$";
    if (typeof node === "string") {
      out.push({ where, kind: "char", apply: edit(path, (p, k) => { p[k] = mutateString(node); }) });
    } else if (typeof node === "number") {
      out.push({ where, kind: "plus1", apply: edit(path, (p, k) => { p[k] = node + 1; }) });
      out.push({ where, kind: "minus1", apply: edit(path, (p, k) => { p[k] = node - 1; }) });
    } else if (Array.isArray(node)) {
      node.forEach((child, i) => {
        const cp = [...path, i];
        out.push({ where: fmt(cp), kind: "delete-element", apply: edit(cp, (p, k) => { p.splice(k as number, 1); }) });
        out.push({ where: fmt(cp), kind: "duplicate-element", apply: edit(cp, (p, k) => { p.splice(k as number, 0, clone(child)); }) });
        walk(child, cp);
      });
    } else if (node !== null && typeof node === "object") {
      for (const key of Object.keys(node)) {
        const cp = [...path, key];
        out.push({ where: fmt(cp), kind: "delete-key", apply: edit(cp, (p, k) => { delete p[k]; }) });
        walk(node[key] as Json, cp);
      }
    }
  };
  walk(doc, []);
  return out;
}

const verdictOf = async (mutated: unknown, chain: ChainFixture, anchorMutated: boolean) => {
  const reader = anchorMutated ? selfAnchoredReader(chain, mutated as Report) : fixtureReader(chain);
  return (await verifyReport(mutated, { reader })).verdict;
};

describe("mutation sweep", () => {
  it("the mutation generator itself: one change per mutation, never the identity", () => {
    const doc = { a: "xyz", b: 5, c: [1, "q"], d: { e: "0" } } as Json;
    const ms = mutations(doc);
    expect(ms.map((m) => `${m.kind}@${m.where}`)).toEqual([
      "delete-key@a", "char@a", "delete-key@b", "plus1@b", "minus1@b", "delete-key@c", "delete-element@c[0]", "duplicate-element@c[0]",
      "plus1@c[0]", "minus1@c[0]", "delete-element@c[1]", "duplicate-element@c[1]", "char@c[1]", "delete-key@d", "delete-key@d.e", "char@d.e",
    ]);
    for (const m of ms) expect(JSON.stringify(m.apply(doc)), `${m.kind}@${m.where}`).not.toBe(JSON.stringify(doc));
    expect(doc).toEqual({ a: "xyz", b: 5, c: [1, "q"], d: { e: "0" } });
  });

  // every valid, anchored report we have: the anchor says "this exact report"
  const bases = async (): Promise<[string, Report, ChainFixture][]> => {
    const { s6Base } = await buildFixtureData();
    return [
      ...(["s1-ambiguous", "s3-signed", "s4-partial-referenced", "superseded"] as const).map((n): [string, Report, ChainFixture] => [n, loadReport(n), loadChain(n)]),
      ["s6-base", s6Base.report, s6Base.chain],
    ];
  };

  it("no single mutation of a valid, anchored report is ever VALID (at least 300, over every leaf, array element and key)", async () => {
    let total = 0;
    const survivors: string[] = [];
    for (const [name, report, chain] of await bases()) {
      expect(await verdictOf(report, chain, false), `${name} unmodified`).toBe("valid");
      for (const m of mutations(report as unknown as Json)) {
        total++;
        const v = await verdictOf(m.apply(report as unknown as Json), chain, false);
        if (v === "valid") survivors.push(`${name}: ${m.kind} ${m.where}`);
      }
    }
    expect(total).toBeGreaterThanOrEqual(300);
    expect(survivors).toEqual([]);
    console.log(`mutation sweep: ${total} single mutations, 0 valid`);
  });

  it("the same, when the attacker ALSO anchors the tampered report: only informational fields and honest omissions can survive", async () => {
    // The anchor check is bypassed here on purpose (readAnchor answers with the mutated report's own hash), so every mutation
    // has to be caught by the schema, the chain reads, the signatures or the accounting rules themselves.
    const survivors: string[] = [];
    let total = 0;
    for (const [name, report, chain] of await bases()) {
      for (const m of mutations(report as unknown as Json)) {
        total++;
        const v = await verdictOf(m.apply(report as unknown as Json), chain, true);
        if (v === "valid") survivors.push(`${name}: ${m.kind} ${m.where}`);
      }
    }
    // Pin the survivors so any new hole shows up as a diff. Each is a mutation that yields ANOTHER well-formed, internally
    // consistent report: a different timestamp/nonce, or a report that simply discloses less or more of what is true.
    const isInformational = (s: string) => /(createdAt|nonce)$/.test(s);
    const unexplained = survivors.filter((s) => !isInformational(s));
    console.log(`self-anchored sweep: ${total} mutations, ${survivors.length} still valid, ${unexplained.length} to explain`);
    for (const u of unexplained) console.log("  ", u);
    expect(unexplained).toEqual(EXPLAINED_SURVIVORS);
  });
});

/**
 * Mutations that still verify as VALID even when the attacker anchors the edited report. None of them is a hole: each yields
 * a different, internally consistent, fully chain-backed report that the owner is free to disclose and anchor.
 *
 * (1) Omissions. Dropping a whole batch, transfer or signed allocation leaves a smaller consistent report: the invoice just
 *     shows less evidence (unresolved/outstanding). SPEC section 8: the verifier "cannot prove that the treasury disclosed
 *     every invoice it owes", nor that a later report still holds what an earlier one disclosed. Only the anchor ties a
 *     report to what the owner committed to.
 * (2) Ledger configuration nothing in the report depends on. In a report that signs nothing the signer list is never
 *     consulted, and in a report that also references nothing (s1) the only payer can be dropped: with no payer listed
 *     there is simply no wallet whose binding has to be checked, and no transfer can count for any invoice.
 *
 * No longer survivors since the registry pin and the payer binding (REVIEW R1, R2): any edit of `verifier` (the payer
 * bindings and anchors are looked up at the address the report names, and a mainnet report must name the trusted one) and any
 * edit of a payer address (the edited wallet is not bound to the ledger). They used to be "unbound configuration".
 */
const EXPLAINED_SURVIVORS: string[] = [
  // (2) nothing signed, nothing referenced
  "s1-ambiguous: delete-element ledger.payers[0]",
  "s1-ambiguous: delete-element ledger.signers[0]",
  "s1-ambiguous: char ledger.signers[0]",
  // (1) omissions
  "s1-ambiguous: delete-element batches[0]",
  "s1-ambiguous: delete-element events[0]",
  "s3-signed: delete-element allocations[0]",
  // (2) a referenced-only report never consults the signer list
  "s4-partial-referenced: delete-element ledger.signers[0]",
  "s4-partial-referenced: char ledger.signers[0]",
  // (1)
  "superseded: delete-element allocations[0]",
  "s6-base: delete-element events[3]",
  "s6-base: delete-element allocations[0]",
  "s6-base: delete-element allocations[1]",
];
