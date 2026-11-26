/**
 * "Make a sample file" for the live ledger: builds a pain.001 for invoices the person describes, so they can see the
 * whole flow without hunting for a file. The file is labeled `sample` on the ledger and is IMPORTED data like any other:
 * nothing about it is checked against the chain.
 */
import type { Address } from "@remitweft/core";
import { parseQusdc } from "../lib/format";
import { buildPain001 } from "../engine/sample-pain001";

export interface LiveSampleInput {
  supplierName: string;
  supplierWallet: string;
  /** the ledger's payer the invoices are to be paid from */
  debtorWallet: Address;
  /** one per row: an id like INV-2041 and an amount like 25.00 */
  lines: Array<{ id: string; amount: string }>;
  now: Date;
  uuid(): string;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function randomUuid(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const b = random(16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function buildLiveSample(a: LiveSampleInput): { ok: true; xml: string } | { ok: false; plain: string } {
  const name = a.supplierName.trim();
  if (!name) return { ok: false, plain: "Name the supplier." };
  if (!ADDRESS.test(a.supplierWallet.trim())) return { ok: false, plain: "The supplier's wallet must be 0x followed by 40 hex characters." };
  const rows = a.lines.filter((l) => l.id.trim() !== "" || l.amount.trim() !== "");
  if (rows.length === 0) return { ok: false, plain: "Add at least one invoice." };
  const seen = new Set<string>();
  const out = [];
  for (const [i, r] of rows.entries()) {
    const id = r.id.trim();
    if (!id) return { ok: false, plain: `Invoice ${i + 1} needs an id, like INV-2041.` };
    if (id.length > 35) return { ok: false, plain: `"${id.slice(0, 12)}…" is too long. Invoice ids are at most 35 characters.` };
    if (seen.has(id)) return { ok: false, plain: `${id} appears twice. Each invoice needs its own id.` };
    seen.add(id);
    const amt = parseQusdc(r.amount);
    if (!amt.ok) return { ok: false, plain: `${id}: ${amt.error}` };
    if (amt.units <= 0n) return { ok: false, plain: `${id}: the amount must be above zero.` };
    out.push({ pmtInfId: "PMT-1", endToEndId: id, uetr: a.uuid(), creditorName: name, creditorWallet: a.supplierWallet.trim().toLowerCase(), amount: amt.units });
  }
  const stamp = a.now.toISOString();
  const msgId = `RW-${stamp.slice(0, 19).replace(/[-:T]/g, "")}`;
  return {
    ok: true,
    xml: buildPain001({ msgId, debtorName: "Your treasury", debtorWallet: a.debtorWallet, createdAt: stamp.replace(/\.\d+Z$/, "Z"), groups: [{ pmtInfId: "PMT-1", rows: out }] }),
  };
}
