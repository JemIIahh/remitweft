import { describe, expect, it } from "vitest";
import { Pain001Error, parsePain001, type RejectCode } from "@remitweft/core";
import { CHAIN_PLAIN, INPUT_PLAIN, PAIN001_PLAIN, REJECT_PLAIN, REPORT_CODE_PLAIN, chainPlain, describeReportCode, pain001Plain, rejectPlain, type RejectCtx } from "./messages";
import { s1 } from "./fixtures";
import { SAMPLE_PAIN001 } from "./sample-pain001";

const LEDGER_ID_FOR_TESTS = s1().state.cfg.ledger.id;

const REJECT_CODES = Object.keys(REJECT_PLAIN) as RejectCode[];

const ctx: RejectCtx = {
  invoice: { name: "INV-A", amount: "50000000", allocated: "20000000", creditorName: "Kestrel Textiles Ltd", creditorWallet: "0x4be2f9a1c7d3058e6a1b9c4d72f0e3a5b8d61c9e" },
  event: { name: "0xabc123", value: "50000000", allocated: "30000000", from: "0x7a1c5e0b2d94f3a86b05c1e7d2f4a9b3c8e61d05", to: "0x2f90c4d7a1e8b36f5d02c9a47be1038d6f5a2c71", holders: ["INV-B"] },
  amount: "30000000",
  existing: "50000000",
  signer: "0xc3e5a7f19b2d4608e3a5c7f19b2d4608e3a5c7f1",
  mode: "local-fixture",
};

describe("every engine reject code has a plain sentence", () => {
  it("covers all 12 codes in SPEC §6", () => {
    expect([...REJECT_CODES].sort()).toEqual(
      ["bad_signature", "counterparty_mismatch", "duplicate_pair_conflict", "event_overallocated", "instruction_conflict", "instruction_hash_mismatch", "invoice_overallocated", "unauthorized_signer", "unknown_event", "unknown_invoice", "wrong_ledger", "zero_amount"].sort(),
    );
  });

  it.each(REJECT_CODES)("%s: a sentence with and without context, never raw base units, never the code itself", (code) => {
    for (const c of [{}, ctx]) {
      const s = rejectPlain(code, c);
      expect(s.length).toBeGreaterThan(15);
      expect(s).toMatch(/[.!?]$/);
      expect(s).not.toMatch(/\d{7,}/);
      expect(s).not.toContain(code);
    }
  });

  it("formats amounts as QUSDC", () => {
    expect(rejectPlain("event_overallocated", ctx)).toBe(
      "This transfer moved 50.00 QUSDC and 30.00 QUSDC of it is already assigned to INV-B. Assigning 30.00 QUSDC more would count 60.00 QUSDC. A payment can only be counted once.",
    );
    expect(rejectPlain("invoice_overallocated", ctx)).toBe("INV-A is for 50.00 QUSDC and 20.00 QUSDC is already assigned, leaving 30.00 QUSDC. Assigning 30.00 QUSDC would overpay it.");
    expect(rejectPlain("duplicate_pair_conflict", ctx)).toContain("(50.00 QUSDC) is already signed for INV-A");
  });

  it("tells a wrong recipient from a wrong payer", () => {
    expect(rejectPlain("counterparty_mismatch", ctx)).toContain("went to 0x2f90c4…2c71, but INV-A is owed to Kestrel Textiles Ltd (0x4be2f9…1c9e)");
    expect(rejectPlain("counterparty_mismatch", { ...ctx, event: { ...ctx.event!, to: ctx.invoice!.creditorWallet } })).toContain("isn't one of this ledger's payers");
  });

  it("suggests the demo signer only on a local fixture", () => {
    expect(rejectPlain("unauthorized_signer", ctx)).toContain("Use the demo signer.");
    expect(rejectPlain("unauthorized_signer", { ...ctx, mode: "mainnet" })).not.toContain("demo");
  });
});

describe("every pain.001 parser code has a plain sentence", () => {
  const SAMPLE = SAMPLE_PAIN001;
  const swap = (a: string | RegExp, b: string) => SAMPLE.replace(a, b);
  const parse = (xml: string) => {
    try {
      parsePain001(xml, { ledgerId: LEDGER_ID_FOR_TESTS, source: "uploaded" });
    } catch (e) {
      if (e instanceof Pain001Error) return e;
      throw e;
    }
    throw new Error("expected the parser to refuse this file");
  };

  const bad: Array<[string, string]> = [
    ["xml_malformed", "<Document"],
    ["doctype_forbidden", `<!DOCTYPE d [<!ENTITY x "y">]>${SAMPLE}`],
    ["unsupported_version", swap("pain.001.001.09", "pain.001.001.03")],
    ["wrong_namespace", swap("urn:iso:std:iso:20022:tech:xsd:pain.001.001.09", "urn:example")],
    ["missing_element", swap(/<MsgId>.*<\/MsgId>/, "")],
    ["amount_invalid", swap('Ccy="QUSDC">50.00', 'Ccy="QUSDC">fifty')],
    ["amount_precision", swap('Ccy="QUSDC">50.00', 'Ccy="QUSDC">50.1234567')],
    ["amount_zero", swap('Ccy="QUSDC">50.00', 'Ccy="QUSDC">0')],
    ["currency_unsupported", swap('Ccy="QUSDC">50.00', 'Ccy="EUR">50.00')],
    ["wallet_invalid", swap(/<CdtrAcct><Id><Othr><Id>0x[0-9a-fA-F]{40}/, "<CdtrAcct><Id><Othr><Id>0x1234")],
    ["uetr_invalid", swap(/<UETR>[^<]*<\/UETR>/, "<UETR>not-a-uuid</UETR>")],
    ["count_mismatch", swap("<NbOfTxs>3</NbOfTxs>", "<NbOfTxs>9</NbOfTxs>")],
    ["no_instructions", swap(/<PmtInf>[\s\S]*<\/PmtInf>/, "")],
  ];

  it.each(bad)("%s", (code, xml) => {
    const e = parse(xml);
    expect(e.code).toBe(code);
    const plain = pain001Plain(e);
    expect(plain.startsWith(PAIN001_PLAIN[e.code])).toBe(true);
    expect(plain.length).toBeGreaterThan(30);
  });

  it("has a sentence for every code the parser can throw, the codes it cannot easily be made to throw here included", () => {
    for (const [code, sentence] of Object.entries(PAIN001_PLAIN)) {
      expect(sentence.length, code).toBeGreaterThan(15);
      expect(sentence, code).toMatch(/[.!?]$/);
    }
    expect(Object.keys(PAIN001_PLAIN)).toHaveLength(28);
  });

  it("keeps long parser detail short", () => {
    const e = new Pain001Error("xml_malformed", "x".repeat(900));
    expect(pain001Plain(e).length).toBeLessThan(400);
  });
});

describe("chain, input and report codes", () => {
  it.each(Object.keys(CHAIN_PLAIN))("chain code %s", (code) => {
    expect(chainPlain(code).length).toBeGreaterThan(15);
  });
  it("the retryable one says to retry", () => {
    expect(chainPlain("not_enough_confirmations")).toContain("Try again");
    expect(chainPlain("rpc_unavailable")).toContain("Try again");
  });
  it("an unknown chain code still reads as a sentence", () => {
    expect(chainPlain("something_new")).toBe("QIE returned something_new.");
  });
  it("ledger input codes", () => {
    expect(Object.keys(INPUT_PLAIN).sort()).toEqual(["allocation_invalid", "batch_invalid", "event_conflict", "event_invalid", "instruction_invalid", "ledger_invalid", "report_invalid"]);
    for (const [code, plain] of Object.entries(INPUT_PLAIN)) expect(plain.length, code).toBeGreaterThan(20);
  });
  it("report-level codes the verifier adds", () => {
    for (const c of ["ledger_id_mismatch", "invoice_key_mismatch", "digest_mismatch", "references_mismatch", "duplicate_event", "malformed_report", "report_hash_mismatch", "event_mismatch"]) {
      expect(REPORT_CODE_PLAIN[c], c).toBeTruthy();
      expect(describeReportCode(c)).not.toBe(c);
    }
    // the verifier's newer codes (trust, payer binding, displaced references) read as sentences too
    for (const c of ["wrong_verifier", "no_trusted_anchor", "reader_not_fixture", "payer_not_bound", "reference_displaced", "duplicate_uetr"]) expect(describeReportCode(c), c).not.toBe(c);
    expect(describeReportCode("brand_new")).toBe("brand_new");
  });
});
